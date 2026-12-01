/**
 * Turn authored specs into registered tool definitions.
 *
 * One execution pattern serves every tool: check the call against the engine's
 * own catalogue, read the screen first when the surface mode asks for a delta,
 * run the upstream call, read the screen again, and answer with the upstream
 * text plus the surface block. Failures become thrown `EngineError`s, which the
 * pipeline renders as an error result without ending the turn.
 */

import type {
  ContentBlock,
  ImageAttachmentRef,
  JsonSchemaNode,
  JsonValue,
  ToolDefinition,
  ToolRunContext,
} from '../dsh/contracts.js';
import type { Engine } from '../engine/engine.js';
import { EngineError, hintFor } from '../engine/errors.js';
import { describeError, readResult } from '../engine/result.js';
import type { Logger } from '../util/log.js';
import { boundText, joinSections, toModelError } from './format.js';
import { paramsToSchema } from './params.js';
import { upstreamFor, selectSpecs, type ToolLanguage, type ToolSpec } from './specs.js';
import { classifyScreen, diffScreen, formatSurface, type ScreenRead } from './surface.js';
import type { TargetGuard } from './target.js';

/** Upstream call used to read the screen around an action. */
const SCREEN_TOOL = 'describe_screen';
const SCREEN_TIMEOUT_MS = 60_000;
/** The before-read is a baseline: the pre-action frame is exactly what it wants. */
const BEFORE_SETTLE_MS = 0;
/** The after-read waits for a steady frame: the mirror lags the device. */
const AFTER_SETTLE_MS = 300;
/** When nothing changed, a longer wait separates a stale frame from a real no-op. */
const AFTER_RETRY_SETTLE_MS = 700;
const AFTER_RETRY_DELAY_MS = 150;

/**
 * The canonical value of an admitted image, mirroring the host's own
 * `IMAGE_VALUE_SCHEMA`: the attachment reference is an object, and the host
 * rejects a value whose declared schema does not accept what `execute` returns.
 */
const IMAGE_VALUE_SCHEMA: JsonSchemaNode = {
  type: 'object',
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string' },
    mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
    bytes: { type: 'integer' },
    width: { type: 'integer' },
    height: { type: 'integer' },
    name: { type: 'string' },
    originalDimensions: {
      type: 'object',
      additionalProperties: false,
      properties: {
        width: { type: 'integer' },
        height: { type: 'integer' },
      },
      required: ['width', 'height'],
    },
  },
  required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
};

/** Canonical output: the text always, the attachment reference when present. */
const OUTPUT_SCHEMA: JsonSchemaNode = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string' },
    image: IMAGE_VALUE_SCHEMA,
  },
  required: ['text'],
};

type SurfaceConfig = 'delta' | 'after' | 'none';

export interface ToolDeps {
  readonly engine: Engine;
  /** Which target the engine drives, so curated tools never act on a macOS window. */
  readonly targets: TargetGuard;
  readonly language: ToolLanguage;
  readonly surface: SurfaceConfig;
  readonly screenChars: number;
  readonly deltaMax: number;
  readonly advancedTools: boolean;
  readonly logger: Logger;
  /** Provenance of the bundled engine, when this plugin is running it. */
  readonly bundledEngine?: { readonly version: string; readonly sha256?: string };
  /** Admit one decoded image and return its durable attachment reference. */
  readonly saveImage?: (
    bytes: Uint8Array,
    mediaType: string,
  ) => Promise<ImageAttachmentRef | undefined>;
}

export interface ToolOutcome {
  readonly text: string;
  readonly image?: ImageAttachmentRef;
}

/** Build every tool definition for one configuration. */
export function buildToolDefinitions(deps: ToolDeps): ToolDefinition[] {
  return selectSpecs(deps.advancedTools).map((spec) => makeDefinition(spec, deps));
}

function renderBlock(value: JsonValue): ContentBlock[] {
  const record =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const text = typeof record['text'] === 'string' ? record['text'] : '';
  const attachment = asImageRef(record['image']);
  const blocks: ContentBlock[] = [{ type: 'text', text }];
  if (attachment !== undefined) blocks.push({ type: 'image', attachment });
  return blocks;
}

/** Whether a canonical value carries a usable attachment reference. */
function asImageRef(value: unknown): ImageAttachmentRef | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const ref = value as Partial<ImageAttachmentRef>;
  return typeof ref.attachmentId === 'string' ? (ref as ImageAttachmentRef) : undefined;
}

function makeDefinition(spec: ToolSpec, deps: ToolDeps): ToolDefinition {
  return {
    name: spec.name,
    description: spec.describe[deps.language],
    parameters: paramsToSchema(spec.params),
    timeoutMs: spec.timeoutMs,
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => renderBlock(value),
    },
    execute: async (rawArgs: unknown, exec: ToolRunContext): Promise<JsonValue> => {
      const args =
        typeof rawArgs === 'object' && rawArgs !== null ? (rawArgs as Record<string, unknown>) : {};
      const outcome = await runSpec(spec, args, deps, exec);
      return outcome.image === undefined
        ? { text: outcome.text }
        : { text: outcome.text, image: outcome.image as unknown as JsonValue };
    },
  };
}

async function runSpec(
  spec: ToolSpec,
  args: Record<string, unknown>,
  deps: ToolDeps,
  exec: ToolRunContext,
): Promise<ToolOutcome> {
  // Argument rules first: a malformed call must never reach the phone.
  const upstream = upstreamFor(spec, args);
  const upstreamArgs = spec.build(args);
  await assertUpstreamSupports(upstream, upstreamArgs, deps, exec);
  assertCuratedTarget(spec, deps);

  const plan = surfacePlan(spec, args, deps);
  const before = plan.before ? await readScreen(deps, exec, BEFORE_SETTLE_MS) : null;

  let result;
  try {
    result = await deps.engine.call(upstream, upstreamArgs, {
      signal: exec.signal,
      timeoutMs: spec.timeoutMs,
    });
  } catch (error) {
    throw toModelError(error);
  }

  const payload = readResult(result);
  if (result.isError) {
    const text = payload.text || `${upstream} reported a failure.`;
    const hint = hintFor(text);
    throw toModelError(new EngineError('upstream', text, hint === undefined ? {} : { hint }));
  }

  deps.targets.record(upstream, upstreamArgs, payload.text, deps.engine.snapshot());

  const after = plan.after
    ? await confirmAfter(before, await readScreen(deps, exec, AFTER_SETTLE_MS), deps, exec)
    : null;
  const surface = plan.after
    ? formatSurface({ before, after, screenChars: deps.screenChars, deltaMax: deps.deltaMax })
    : '';

  const image = payload.images[0];
  let imageRef: ImageAttachmentRef | undefined;
  let imageNote: string | undefined;
  if (image !== undefined) {
    imageRef = await admitImage(deps, image);
    if (imageRef === undefined) imageNote = '(The screenshot could not be attached to this reply.)';
  }

  return {
    text: joinSections(
      boundText(payload.text),
      engineNote(spec, deps),
      targetNote(spec, deps),
      surface,
      imageNote,
    ),
    ...(imageRef === undefined ? {} : { image: imageRef }),
  };
}

type SurfacePlan = { readonly before: boolean; readonly after: boolean };

/**
 * Decide how much of the screen this action reads back. An explicit `expect`
 * makes the upstream call wait for the target text, so a before-read adds
 * little; everything else in `delta` mode reads both sides.
 */
function surfacePlan(spec: ToolSpec, args: Record<string, unknown>, deps: ToolDeps): SurfacePlan {
  const configured = deps.surface;
  if (configured === 'none' || spec.surface === 'none') return { before: false, after: false };
  if (spec.surface === 'after' || configured === 'after') return { before: false, after: true };
  const hasExpect = typeof args['expect'] === 'string' && (args['expect'] as string).trim() !== '';
  return { before: !hasExpect, after: true };
}

/**
 * Read the screen, or `null` when the engine could not answer at all.
 *
 * The reply is classified rather than reduced to an element list: a capture
 * that failed, a frame that is mid-transition and a paused mirroring session
 * all produce few or no elements, and none of them mean "the screen is empty".
 */
async function readScreen(
  deps: ToolDeps,
  exec: ToolRunContext,
  settleMs: number,
): Promise<ScreenRead | null> {
  try {
    const result = await deps.engine.call(
      SCREEN_TOOL,
      { omit_screenshot: true, text_only: true, settle_ms: settleMs },
      { signal: exec.signal, timeoutMs: SCREEN_TIMEOUT_MS },
    );
    return classifyScreen(readResult(result).text, result.isError === true);
  } catch {
    // A failed read degrades the surface block, never the action's own result.
    return null;
  }
}

/**
 * Re-read once when the action appears to have changed nothing.
 *
 * A single read right after an action can return the pre-action frame, which
 * would tell the model "no text change" about a tap that did land. One extra
 * read with a longer settle separates a stale frame from a real no-op, and it
 * costs anything only on calls that look like no-ops.
 */
async function confirmAfter(
  before: ScreenRead | null,
  after: ScreenRead | null,
  deps: ToolDeps,
  exec: ToolRunContext,
): Promise<ScreenRead | null> {
  if (after === null || after.status !== 'ok') return after;
  if (before === null || before.status !== 'ok') return after;
  if (diffScreen(before.elements, after.elements, deps.deltaMax).changed) return after;
  await delay(AFTER_RETRY_DELAY_MS, exec);
  return (await readScreen(deps, exec, AFTER_RETRY_SETTLE_MS)) ?? after;
}

/** Wait, unless the call was already cancelled. */
function delay(ms: number, exec: ToolRunContext): Promise<void> {
  if (exec.signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      exec.signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    exec.signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function admitImage(
  deps: ToolDeps,
  image: { mediaType: string; data: Uint8Array },
): Promise<ImageAttachmentRef | undefined> {
  if (deps.saveImage === undefined) return undefined;
  try {
    return await deps.saveImage(image.data, image.mediaType);
  } catch (error) {
    deps.logger.warn(`screenshot could not be attached: ${describeError(error)}`);
    return undefined;
  }
}

/**
 * Tools the guard leaves alone: `iphone_status` reports where the engine is,
 * `iphone_target` is how a target is chosen, and `iphone_raw` is the explicit
 * escape hatch for whatever the curated surface does not cover.
 */
const TARGET_FREE_TOOLS = new Set(['iphone_status', 'iphone_target', 'iphone_raw']);

function assertCuratedTarget(spec: ToolSpec, deps: ToolDeps): void {
  if (TARGET_FREE_TOOLS.has(spec.name)) return;
  try {
    deps.targets.assertIphone(deps.engine.snapshot());
  } catch (error) {
    // The model sees the message, not the hint field, so fold the hint in.
    throw toModelError(error);
  }
}

/**
 * Which engine answered, for `iphone_status` only.
 *
 * The plugin usually runs the copy it ships, and that changes what an upgrade
 * answer means: a parameter the engine does not know is fixed by updating the
 * plugin, not by `brew upgrade`. Naming the source once here keeps those later
 * answers honest without putting a path into every reply.
 */
function engineNote(spec: ToolSpec, deps: ToolDeps): string | undefined {
  if (spec.name !== 'iphone_status') return undefined;
  const bin = deps.engine.snapshot().bin;
  if (bin === undefined) return undefined;
  const version = bin.version ?? 'unknown version';
  if (bin.source !== 'bundled') return `Engine: mirroir ${version} from ${bin.source}.`;
  const sha = deps.bundledEngine?.sha256;
  const digest = sha === undefined ? '' : `, sha256 ${sha.slice(0, 12)}…`;
  return `Engine: mirroir ${version} bundled with this plugin${digest}. It updates with the plugin, not on its own.`;
}

/** Tell the model when it is talking to a target other than the iPhone. */
function targetNote(spec: ToolSpec, deps: ToolDeps): string | undefined {
  if (spec.name !== 'iphone_status') return undefined;
  const active = deps.targets.activeTarget;
  if (active === 'iphone') return undefined;
  return `Active target: "${active}". Curated iphone_* tools are paused until you switch back to "iphone".`;
}

/**
 * Check the call against the installed engine's own catalogue before sending it.
 *
 * Two failures this turns into a sentence instead of an upstream mystery: a
 * tool the engine does not have, and a parameter an older engine does not
 * accept (the 0.53-only `index`, `expect_change`, `read_clipboard`,
 * `scroll_to_top`). The catalogue is cached by the client, so this costs one
 * lookup per engine process. `target` is a registry-level argument every tool
 * accepts, so it is always allowed.
 */
async function assertUpstreamSupports(
  upstream: string,
  args: Record<string, unknown>,
  deps: ToolDeps,
  exec: ToolRunContext,
): Promise<void> {
  const tools = await deps.engine.catalog({ signal: exec.signal });
  const tool = tools.find((entry) => entry.name === upstream);
  if (tool === undefined) {
    const names = tools.map((entry) => entry.name);
    throw toModelError(
      new EngineError('tool-not-found', `No upstream tool named "${upstream}".`, {
        hint:
          names.length === 0
            ? 'The engine reported no tools; call `iphone_status` with `deep: true`.'
            : `Available: ${names.join(', ')}`,
      }),
    );
  }
  const properties = schemaProperties(tool.inputSchema);
  if (properties === undefined) return;
  const allowed = new Set([...properties, 'target']);
  const unsupported = Object.keys(args).filter((key) => !allowed.has(key));
  if (unsupported.length === 0) return;
  throw toModelError(
    new EngineError(
      'param-unsupported',
      `The installed mirroir-mcp does not accept ${unsupported.map((key) => `\`${key}\``).join(', ')} on \`${upstream}\`.`,
      {
        hint: upgradeHint([...allowed], deps),
      },
    ),
  );
}

/**
 * Where to get an engine that knows a newer parameter. The shipped copy cannot
 * be upgraded on its own — `mirroir-mcp update` cannot tell its install channel
 * from a vendored path — so that case points at the plugin instead.
 */
function upgradeHint(allowed: readonly string[], deps: ToolDeps): string {
  const supported = `Supported: ${allowed.join(', ')}.`;
  if (deps.engine.snapshot().bin?.source === 'bundled') {
    return `${supported} Upgrade with a newer dsh-iphone-mirroring release, which brings a newer bundled engine.`;
  }
  return `${supported} Upgrade with \`brew upgrade mirroir-mcp\` or \`npm install -g mirroir-mcp@latest\` for newer parameters.`;
}

/** The declared parameter names of an upstream tool, when it declares any. */
function schemaProperties(schema: unknown): readonly string[] | undefined {
  if (typeof schema !== 'object' || schema === null) return undefined;
  const properties = (schema as { properties?: unknown }).properties;
  if (typeof properties !== 'object' || properties === null) return undefined;
  return Object.keys(properties as Record<string, unknown>);
}
