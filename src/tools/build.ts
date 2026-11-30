/**
 * Turn authored specs into registered tool definitions.
 *
 * One execution pattern serves every tool: read the screen first when the
 * surface mode asks for a delta, run the upstream call, read the screen again,
 * and answer with the upstream text plus the surface block. Failures become
 * thrown `EngineError`s, which the pipeline renders as an error result without
 * ending the turn.
 */

import type {
  ContentBlock,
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
import { formatSurface, parseScreen } from './surface.js';

/** Upstream calls used to read the screen around an action. */
const SCREEN_TOOL = 'describe_screen';
const SCREEN_ARGS = { omit_screenshot: true, text_only: true, settle_ms: 0 } as const;
const SCREEN_TIMEOUT_MS = 60_000;

/** Canonical output: the text always, the attachment reference when present. */
const OUTPUT_SCHEMA: JsonSchemaNode = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string' },
    image: { type: 'string' },
  },
  required: ['text'],
};

type SurfaceConfig = 'delta' | 'after' | 'none';

export interface ToolDeps {
  readonly engine: Engine;
  readonly language: ToolLanguage;
  readonly surface: SurfaceConfig;
  readonly screenChars: number;
  readonly deltaMax: number;
  readonly advancedTools: boolean;
  readonly logger: Logger;
  /** Admit one decoded image and return its durable attachment reference. */
  readonly saveImage?: (bytes: Uint8Array, mediaType: string) => Promise<string | undefined>;
}

export interface ToolOutcome {
  readonly text: string;
  readonly image?: string;
}

/** Build every tool definition for one configuration. */
export function buildToolDefinitions(deps: ToolDeps): ToolDefinition[] {
  return selectSpecs(deps.advancedTools).map((spec) => makeDefinition(spec, deps));
}

function renderBlock(value: JsonValue): ContentBlock[] {
  const record =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const text = typeof record['text'] === 'string' ? record['text'] : '';
  const image = typeof record['image'] === 'string' ? record['image'] : undefined;
  const blocks: ContentBlock[] = [{ type: 'text', text }];
  if (image !== undefined) blocks.push({ type: 'image', attachment: image });
  return blocks;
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
        : { text: outcome.text, image: outcome.image };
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
  if (spec.name === 'iphone_raw') await assertKnownTool(upstream, deps, exec);

  const plan = surfacePlan(spec, args, deps);
  const before = plan.before ? await readScreen(deps, exec).catch(() => null) : null;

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

  const after = plan.after ? await readScreen(deps, exec).catch(() => null) : null;
  const surface = plan.after
    ? formatSurface({ before, after, screenChars: deps.screenChars, deltaMax: deps.deltaMax })
    : '';

  const image = payload.images[0];
  let imageRef: string | undefined;
  let imageNote: string | undefined;
  if (image !== undefined) {
    imageRef = await admitImage(deps, image);
    if (imageRef === undefined) imageNote = '(The screenshot could not be attached to this reply.)';
  }

  return {
    text: joinSections(boundText(payload.text), surface, imageNote),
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

async function readScreen(deps: ToolDeps, exec: ToolRunContext): Promise<string[]> {
  const result = await deps.engine.call(
    SCREEN_TOOL,
    { ...SCREEN_ARGS },
    {
      signal: exec.signal,
      timeoutMs: SCREEN_TIMEOUT_MS,
    },
  );
  if (result.isError) return [];
  return parseScreen(readResult(result).text);
}

async function admitImage(
  deps: ToolDeps,
  image: { mediaType: string; data: Uint8Array },
): Promise<string | undefined> {
  if (deps.saveImage === undefined) return undefined;
  try {
    return await deps.saveImage(image.data, image.mediaType);
  } catch (error) {
    deps.logger.warn(`screenshot could not be attached: ${describeError(error)}`);
    return undefined;
  }
}

async function assertKnownTool(
  upstream: string,
  deps: ToolDeps,
  exec: ToolRunContext,
): Promise<void> {
  const tools = await deps.engine.catalog({ signal: exec.signal });
  if (tools.some((tool) => tool.name === upstream)) return;
  const names = tools.map((tool) => tool.name);
  throw new EngineError('tool-not-found', `No upstream tool named "${upstream}".`, {
    hint:
      names.length === 0
        ? 'The engine reported no tools; call `iphone_status` with `deep: true`.'
        : `Available: ${names.join(', ')}`,
  });
}
