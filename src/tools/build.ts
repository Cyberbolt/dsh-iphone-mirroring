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
import type { McpCallResult } from '../engine/client.js';
import type { Engine } from '../engine/engine.js';
import { EngineError, hintFor } from '../engine/errors.js';
import { describeError, readResult } from '../engine/result.js';
import type { Logger } from '../util/log.js';
import {
  CONSENT_LANDED,
  CONSENT_PARTIAL,
  CONSENT_UNSEEN,
  CONSENT_UNVERIFIED,
  CONSENT_UNVERIFIABLE,
  RUN_STOPPED,
  consentUnanswered,
  findPastePrompt,
  isPictographic,
  mayTriggerPaste,
  PASTE_PARTIAL_SEEN,
  PASTE_RETRY,
  PASTE_SEEN,
  textAppears,
  type PastePrompt,
  type TextPresence,
} from './consent.js';
import { controlPointFor, tappedLabel } from './controls.js';
import { boundRead, boundText, joinSections, toModelError } from './format.js';
import { paramsToSchema } from './params.js';
import { upstreamFor, selectSpecs, type ToolLanguage, type ToolSpec } from './specs.js';
import { classifyScreen, diffScreen, formatSurface, type ScreenRead } from './surface.js';
import type { TargetGuard } from './target.js';

/** Upstream call used to read the screen around an action. */
const SCREEN_TOOL = 'describe_screen';
const SCREEN_TIMEOUT_MS = 60_000;
/** Upstream call used to answer a screen the phone put in the way. */
const TAP_TOOL = 'tap';
const TAP_TIMEOUT_MS = 30_000;
/** How often the paste-permission prompt is re-read before deciding it stayed. */
const CONSENT_POLL_ATTEMPTS = 3;
const CONSENT_POLL_DELAY_MS = 400;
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
  /**
   * Whether the plugin answers the iPhone's paste-permission prompt itself.
   * `off` leaves the prompt alone and reports it instead.
   */
  readonly pasteConsent: 'auto' | 'off';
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

/** One call, as the paste-consent recovery path needs to see it. */
interface CallState {
  readonly spec: ToolSpec;
  readonly deps: ToolDeps;
  readonly exec: ToolRunContext;
  readonly upstream: string;
  readonly upstreamArgs: Record<string, unknown>;
  /** The text this call is supposed to put on the phone, when it knows it. */
  readonly target: string | undefined;
  /** Whether this call can put Mac pasteboard content on the phone. */
  readonly mayPaste: boolean;
}

/** A screen read plus the raw listing, which prompt detection needs. */
interface ScreenDetail {
  readonly text: string;
  readonly read: ScreenRead;
}

/** What the recovery path decided about a failed call. */
type Recovery =
  | { readonly kind: 'success'; readonly note: string; readonly after: ScreenRead | null }
  | { readonly kind: 'retry'; readonly note: string }
  | { readonly kind: 'fail'; readonly error: EngineError };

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

  const state: CallState = {
    spec,
    deps,
    exec,
    upstream,
    upstreamArgs,
    target: expectedText(upstream, upstreamArgs),
    mayPaste: mayTriggerPaste(spec.name, args),
  };

  const plan = surfacePlan(spec, args, deps);
  let note: string | undefined;
  let before: ScreenRead | null = null;
  if (plan.before) {
    const detail = await readScreenDetail(deps, exec, BEFORE_SETTLE_MS, state.mayPaste);
    before = detail?.read ?? null;
    // A prompt left over from an earlier paste covers the app. Answer it first,
    // or this action lands on the alert instead of on the app.
    const prompt = detail === null ? undefined : findPastePrompt(detail.text);
    if (prompt !== undefined && state.mayPaste && deps.pasteConsent === 'auto') {
      if (await answerPastePrompt(prompt, state)) {
        const settled = await pollAfterConsent(state, false);
        before = settled?.read ?? before;
        note = joinSections(
          note,
          'The iPhone was already showing a paste-permission prompt; this call tapped the allow button before acting.',
        );
      }
    }
  }

  let result: McpCallResult;
  try {
    result = await callUpstream(state);
  } catch (error) {
    throw modelError(spec, error);
  }

  let retried = false;
  while (result.isError) {
    const recovery = await recover(state, result, retried, before);
    if (recovery.kind === 'success') {
      return {
        text: joinSections(
          recovery.note,
          formatSurface({
            before,
            after: recovery.after,
            screenChars: deps.screenChars,
            deltaMax: deps.deltaMax,
          }),
        ),
      };
    }
    if (recovery.kind === 'retry') {
      retried = true;
      note = joinSections(note, recovery.note);
      try {
        result = await callUpstream(state);
      } catch (error) {
        throw modelError(spec, error);
      }
      continue;
    }
    throw modelError(spec, recovery.error);
  }

  const payload = readResult(result);
  deps.targets.record(upstream, upstreamArgs, payload.text, deps.engine.snapshot());

  let after: ScreenRead | null = null;
  if (plan.after) {
    const detail = await readScreenDetail(deps, exec, AFTER_SETTLE_MS, state.mayPaste);
    const prompt = detail === null ? undefined : findPastePrompt(detail.text);
    // Cmd+V is delivered as a keystroke, so the call succeeds even while iOS
    // holds the paste behind its prompt. Answer it, then read the result again.
    if (prompt !== undefined && state.mayPaste && deps.pasteConsent === 'auto') {
      if (await answerPastePrompt(prompt, state)) {
        const settled = await pollAfterConsent(state, state.target !== undefined);
        note = joinSections(note, CONSENT_LANDED);
        after = settled?.read ?? detail?.read ?? null;
      } else {
        after = detail?.read ?? null;
        note = joinSections(note, consentUnanswered(prompt));
      }
    } else {
      after = detail?.read ?? null;
    }
    after = await confirmAfter(before, after, deps, exec);
  } else if (state.mayPaste && deps.pasteConsent === 'auto') {
    // `surface: none` still gets one look, because a held paste would otherwise
    // read as a success. The note reports it; the surface block stays off.
    const detail = await readScreenDetail(deps, exec, AFTER_SETTLE_MS, true);
    const prompt = detail === null ? undefined : findPastePrompt(detail.text);
    if (prompt !== undefined) {
      note = joinSections(
        note,
        (await answerPastePrompt(prompt, state)) ? CONSENT_LANDED : consentUnanswered(prompt),
      );
    }
  }

  // A tap that matched a name and changed nothing is the classic dead tap: iOS
  // draws the control above its name. Try the control once before the reply
  // calls the tap a no-op.
  let controlNote: string | undefined;
  const label = spec.name === 'iphone_tap' ? tappedLabel(upstreamArgs) : undefined;
  if (
    label !== undefined &&
    before !== null &&
    before.status === 'ok' &&
    after !== null &&
    after.status === 'ok' &&
    !diffScreen(before.elements, after.elements, deps.deltaMax).changed
  ) {
    const retried = await tapControl(state, label);
    if (
      retried !== null &&
      retried.status === 'ok' &&
      diffScreen(before.elements, retried.elements, deps.deltaMax).changed
    ) {
      after = retried;
      controlNote = `"${label}" is the name drawn under a control, and the name itself does not respond: this call tapped the control above it, and the screen changed.`;
    }
  }

  // `to_top` jumps by tapping the status bar, which an app has to opt into. When
  // the taps were ignored the reply still says "At the top", so the plugin
  // scrolls up itself rather than leaving the model on a page it never left.
  let topNote: string | undefined;
  let topMoved = false;
  if (
    spec.name === 'iphone_scroll_to' &&
    args['to_top'] === true &&
    /taps changed nothing|did not move/.test(payload.text)
  ) {
    const fallback = await scrollToTopByHand(state, upstreamArgs['max_taps']);
    if (fallback !== undefined) {
      topNote = fallback.note;
      topMoved = fallback.moved;
      if (fallback.moved) after = fallback.after;
    }
  }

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
      readBody(spec, args, payload.text),
      note,
      controlNote,
      topNote,
      // The page moved this time, so the "use another primitive" note is stale.
      topMoved ? undefined : gestureNote(spec, payload.text, surface),
      engineNote(spec, deps),
      targetNote(spec, deps),
      surface,
      imageNote,
    ),
    ...(imageRef === undefined ? {} : { image: imageRef }),
  };
}

/**
 * The text a read returns.
 *
 * A screen read is a glance and keeps `REPLY_LIMIT`. A page read (`scroll: true`)
 * gets `READ_LIMIT`, because the whole point of that call is the text: at the
 * glance limit a single article was cut after its first few paragraphs, and a
 * model that cannot see the rest scrolls after it — the run this bound exists to
 * prevent. The lines keep the order the engine collected them in, which is
 * screen position per viewport; see the note in `docs/architecture.md` before
 * trying to reorder them.
 */
function readBody(spec: ToolSpec, args: Record<string, unknown>, text: string): string {
  if (spec.upstream !== SCREEN_TOOL || args['scroll'] !== true) return boundText(text);
  return boundRead(text);
}

/**
 * What to do instead, when a gesture or a launch just failed in a way that has a
 * known cause.
 *
 * Each of these cost a run its whole budget once, because the engine's own
 * message reads as an error to retry rather than as a door to another tool:
 * six swipes in a row that each reported "did not move", a `to_top` that tapped
 * a status bar that ignores taps, and a launch whose paste never landed while
 * the app sat on the screen the whole time. Naming the working primitive is the
 * difference between one failed call and a wrong plan.
 */
function gestureNote(spec: ToolSpec, text: string, surface = ''): string | undefined {
  if (
    spec.name === 'iphone_swipe' &&
    /did not move|gesture is not reaching|did not lead to another screen/.test(text)
  ) {
    return 'A swipe reaches the phone as a drag, and content follows a drag at roughly 140 points per second, so a slow swipe crosses a third of the screen and a web view can ignore it completely: sending it again will not work. To cross a long page, `iphone_screen` with `scroll: true` reads several screens in one call; to land on text you know, `iphone_scroll_to`; to page a feed, flick — at most 150 ms over most of the screen height.';
  }
  if (spec.name === 'iphone_scroll_to' && /taps changed nothing/.test(text)) {
    return 'The status-bar tap that jumps to the top is a behaviour an app has to opt into, and this one ignored it, so the page is still where it was. Scroll up with `iphone_scroll_to` and `direction: "up"` instead of asking for the top.';
  }
  if (spec.name === 'iphone_launch' && /were not seen on screen|paste did not reach/i.test(text)) {
    return 'Launching by name pastes the name into Spotlight, and that paste is what failed — retrying it fails the same way. If the app is already on the screen as a suggestion or an icon, `iphone_tap` it; otherwise swipe through the Home Screen pages and tap its icon.';
  }
  if (
    spec.name === 'iphone_tap' &&
    /did not reach the iPhone|the screen read the same before and after|no text change/.test(
      `${text}\n${surface}`,
    )
  ) {
    return "A tap that matched but changed nothing often landed on an icon's *label*: an app, folder or Spotlight suggestion is drawn above its name, and tapping the name does nothing. Read the screen, take the point of that label, and tap about 30 points above it — where the icon is.";
  }
  return undefined;
}

/** Turn an engine failure into the reply the model reads, adding what to do next. */
function modelError(spec: ToolSpec, error: unknown): EngineError {
  const base = toModelError(error);
  const extra = gestureNote(spec, base.message);
  if (extra === undefined) return base;
  return new EngineError(base.code, `${base.message}\n\n${extra}`, {
    ...(base.hint === undefined ? {} : { hint: base.hint }),
    ...(base.detail === undefined ? {} : { detail: base.detail }),
  });
}

/** Swipes a `to_top` fallback may spend, and the slice of the screen each one drags. */
const TOP_FALLBACK_MAX_SWIPES = 6;
const TOP_FALLBACK_FROM_FRACTION = 0.3;
const TOP_FALLBACK_TO_FRACTION = 0.92;
const TOP_FALLBACK_DURATION_MS = 300;

/**
 * Scroll a page to its top by hand, one screen at a time.
 *
 * Returns undefined when the window size cannot be read (so no honest swipe can
 * be aimed) and otherwise says how far it got: `moved` is false when even one
 * swipe changed nothing, which is also what an app already at the top looks like.
 */
async function scrollToTopByHand(
  state: CallState,
  maxTaps: unknown,
): Promise<{ note: string; after: ScreenRead | null; moved: boolean } | undefined> {
  const size = await windowSize(state);
  if (size === undefined) return undefined;
  const budget =
    typeof maxTaps === 'number' && maxTaps > 0
      ? Math.min(maxTaps, TOP_FALLBACK_MAX_SWIPES)
      : TOP_FALLBACK_MAX_SWIPES;

  let previous = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS);
  if (previous === null) return undefined;
  let moved = false;
  for (let attempt = 0; attempt < budget; attempt += 1) {
    try {
      const result = await state.deps.engine.call(
        'swipe',
        {
          from_x: Math.round(size.width / 2),
          from_y: Math.round(size.height * TOP_FALLBACK_FROM_FRACTION),
          to_x: Math.round(size.width / 2),
          to_y: Math.round(size.height * TOP_FALLBACK_TO_FRACTION),
          duration_ms: TOP_FALLBACK_DURATION_MS,
        },
        { signal: state.exec.signal, timeoutMs: TAP_TIMEOUT_MS },
      );
      if (result.isError === true) break;
    } catch {
      break;
    }
    const next = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS);
    if (next === null || next.read.status !== 'ok') break;
    if (!diffScreen(previous.read.elements, next.read.elements, state.deps.deltaMax).changed) {
      previous = next;
      break;
    }
    moved = true;
    previous = next;
  }

  if (!moved) {
    return {
      moved: false,
      after: previous.read,
      note: 'The status-bar tap that jumps to the top was ignored, and scrolling up changed nothing, so this screen is already at its top.',
    };
  }
  return {
    moved: true,
    after: previous.read,
    note: `The status-bar tap that jumps to the top was ignored; this call scrolled up instead, and the page stopped moving — what is on screen now is its top.`,
  };
}

/** The mirrored window in points, from the engine's own orientation report. */
async function windowSize(
  state: CallState,
): Promise<{ width: number; height: number } | undefined> {
  try {
    const result = await state.deps.engine.call(
      'get_orientation',
      {},
      { signal: state.exec.signal, timeoutMs: TAP_TIMEOUT_MS },
    );
    const match = /(\d+)\s*x\s*(\d+)/.exec(readResult(result).text);
    if (match === null) return undefined;
    const width = Number(match[1]);
    const height = Number(match[2]);
    return width > 0 && height > 0 ? { width, height } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Tap the control a label names, and read the screen it led to.
 *
 * Returns null when the screen gives no control to tap: no matching label, a row
 * that does not look like a row of controls, or a point that would land in the
 * status bar. Nothing is sent in that case.
 */
async function tapControl(state: CallState, label: string): Promise<ScreenRead | null> {
  const detail = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS, true);
  if (detail === null) return null;
  const point = controlPointFor(detail.text, label);
  if (point === undefined) return null;
  try {
    const result = await state.deps.engine.call(
      TAP_TOOL,
      { x: point.x, y: point.y },
      {
        signal: state.exec.signal,
        timeoutMs: TAP_TIMEOUT_MS,
      },
    );
    if (result.isError === true) return null;
  } catch {
    return null;
  }
  const settled = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS);
  return settled?.read ?? null;
}

/** The text a call is supposed to put on the phone, for paste verification. */
function expectedText(upstream: string, args: Record<string, unknown>): string | undefined {
  if (upstream !== 'type_text') return undefined;
  const text = args['text'];
  return typeof text === 'string' && text.trim() !== '' ? text : undefined;
}

function callUpstream(state: CallState): Promise<McpCallResult> {
  return state.deps.engine.call(state.upstream, state.upstreamArgs, {
    signal: state.exec.signal,
    timeoutMs: state.spec.timeoutMs,
  });
}

/**
 * Decide what a failed call means, answering the iPhone's paste-permission
 * prompt when that is what stopped it.
 *
 * The engine reports a blocked paste as "characters were pasted with Cmd+V but
 * were not seen on screen" and blames Universal Clipboard/Handoff. The real
 * blocker is often the system alert, so the failure path reads the screen —
 * the evidence the old code threw away — and answers the alert before deciding.
 */
async function recover(
  state: CallState,
  result: McpCallResult,
  retried: boolean,
  before: ScreenRead | null,
): Promise<Recovery> {
  const payload = readResult(result);
  const text = payload.text || `${state.upstream} reported a failure.`;
  const hint = hintFor(text);
  const detail = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS, state.mayPaste);
  const prompt = detail === null ? undefined : findPastePrompt(detail.text);

  if (prompt !== undefined && state.mayPaste && state.deps.pasteConsent === 'auto') {
    if (await answerPastePrompt(prompt, state)) {
      const settled = await pollAfterConsent(state, state.target !== undefined);
      const after = settled?.read ?? null;
      const stillShowing = settled !== null && findPastePrompt(settled.text) !== undefined;
      if (!stillShowing && after !== null) {
        // A run stopped on the step that pasted. Its earlier steps already
        // happened, so it is reported rather than replayed.
        if (state.upstream === 'run_steps') {
          return {
            kind: 'fail',
            error: failureError({ text, hint, before, after, note: RUN_STOPPED, deps: state.deps }),
          };
        }
        const evidence = consentEvidence(state, before, after);
        if (evidence === 'full') return { kind: 'success', note: CONSENT_LANDED, after };
        if (evidence === 'partial') return { kind: 'success', note: CONSENT_PARTIAL, after };
        if (evidence === 'unknown') return { kind: 'success', note: CONSENT_UNVERIFIED, after };
        if (state.target !== undefined && isPictographic(state.target)) {
          return { kind: 'success', note: CONSENT_UNVERIFIABLE, after };
        }
        // Typing can be replayed once: nothing landed, so nothing duplicates.
        if (state.upstream === 'type_text' && !retried) {
          return { kind: 'retry', note: CONSENT_LANDED };
        }
      }
      return {
        kind: 'fail',
        error: failureError({
          text,
          hint,
          before,
          after,
          note: stillShowing ? consentUnanswered(prompt) : CONSENT_UNSEEN,
          deps: state.deps,
        }),
      };
    }
  }

  const after = detail?.read ?? null;

  // A launch pastes the app name into Spotlight, and that paste can fail while
  // the app is on the screen the whole time. Tap the app instead of reporting a
  // dead end: this is the second-most expensive trap in the surface, because the
  // retry the reply asks for fails the same way.
  if (
    state.upstream === 'launch_app' &&
    /were not seen on screen|paste did not reach/i.test(text)
  ) {
    const name = state.upstreamArgs['name'];
    if (typeof name === 'string' && name.trim() !== '') {
      const retried = await tapControl(state, name.trim());
      if (
        retried !== null &&
        retried.status === 'ok' &&
        (after === null ||
          after.status !== 'ok' ||
          diffScreen(after.elements, retried.elements, state.deps.deltaMax).changed)
      ) {
        return {
          kind: 'success',
          note: `Launching "${name.trim()}" pastes the name into Spotlight, and that paste did not land; this call tapped the app on the screen instead, and the screen changed.`,
          after: retried,
        };
      }
    }
  }

  const seen =
    state.target !== undefined && after !== null && after.status === 'ok'
      ? textAppears(state.target, after.elements)
      : 'none';

  // The engine confirms a paste by OCR, and its own read can miss text that did
  // land. A screen that shows the text is better evidence than its verdict.
  if (seen === 'full') return { kind: 'success', note: PASTE_SEEN, after };

  // No prompt and nothing on screen: the paste itself did not land. Retry typing
  // once, but only when the screen shows no change at all, so the retry cannot
  // duplicate text that arrived somewhere OCR does not read.
  if (
    prompt === undefined &&
    !retried &&
    state.upstream === 'type_text' &&
    state.target !== undefined &&
    !isPictographic(state.target) &&
    seen === 'none' &&
    before !== null &&
    before.status === 'ok' &&
    after !== null &&
    after.status === 'ok' &&
    !diffScreen(before.elements, after.elements, state.deps.deltaMax).changed
  ) {
    return { kind: 'retry', note: PASTE_RETRY };
  }

  return {
    kind: 'fail',
    error: failureError({
      text,
      hint,
      before,
      after,
      note:
        prompt !== undefined
          ? consentUnanswered(prompt)
          : seen === 'partial'
            ? PASTE_PARTIAL_SEEN
            : undefined,
      deps: state.deps,
    }),
  };
}

/**
 * How much evidence the screen now holds that the call did what it should.
 *
 * `unknown` is a real answer: a call with no target text and no before-read
 * (a launch, in `surface: after` mode) leaves nothing to compare, and claiming
 * either success or failure there would be a guess.
 */
function consentEvidence(
  state: CallState,
  before: ScreenRead | null,
  after: ScreenRead,
): TextPresence | 'unknown' {
  if (state.target !== undefined) return textAppears(state.target, after.elements);
  if (before === null || before.status !== 'ok') return 'unknown';
  // Without a known target, a *new* element is the only evidence; the alert
  // disappearing is a removal, which proves nothing about the action.
  return diffScreen(before.elements, after.elements, state.deps.deltaMax).added.length > 0
    ? 'full'
    : 'none';
}

/** Answer the prompt: by its label first, then by the point the listing carried. */
async function answerPastePrompt(prompt: PastePrompt, state: CallState): Promise<boolean> {
  const forms: Record<string, unknown>[] = [{ text: prompt.allow }];
  if (prompt.point !== undefined) forms.push({ x: prompt.point.x, y: prompt.point.y });
  for (const args of forms) {
    try {
      const result = await state.deps.engine.call(TAP_TOOL, args, {
        signal: state.exec.signal,
        timeoutMs: TAP_TIMEOUT_MS,
      });
      if (result.isError !== true) return true;
    } catch {
      // Fall through to the next form; a failed tap is reported, never retried
      // forever, because the alert is still there for the model to see.
    }
  }
  return false;
}

/**
 * Re-read until the prompt is gone (and, when the target text is known, until
 * it shows). The paste draws after the alert is dismissed, so one read is too
 * early; the loop is bounded so a stuck phone cannot hang the call.
 */
async function pollAfterConsent(
  state: CallState,
  waitForText: boolean,
): Promise<ScreenDetail | null> {
  let detail: ScreenDetail | null = null;
  for (let attempt = 0; attempt < CONSENT_POLL_ATTEMPTS; attempt += 1) {
    detail = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS, true);
    if (detail !== null && findPastePrompt(detail.text) === undefined) {
      if (!waitForText || state.target === undefined) return detail;
      if (textAppears(state.target, detail.read.elements) !== 'none') return detail;
      if (attempt === CONSENT_POLL_ATTEMPTS - 1) return detail;
    }
    await delay(CONSENT_POLL_DELAY_MS, state.exec);
  }
  return detail;
}

/**
 * The error a failed action throws: the upstream text, what the recovery path
 * learned, and the screen it saw.
 *
 * A failure used to carry no screen at all, which left the model guessing — and
 * it guessed "this phone cannot paste CJK". The surface block is the evidence
 * that makes the next decision possible.
 */
function failureError(input: {
  readonly text: string;
  readonly hint: string | undefined;
  readonly before: ScreenRead | null;
  readonly after: ScreenRead | null;
  readonly note: string | undefined;
  readonly deps: ToolDeps;
}): EngineError {
  const surface = formatSurface({
    before: input.before,
    after: input.after,
    screenChars: input.deps.screenChars,
    deltaMax: input.deps.deltaMax,
  });
  return new EngineError(
    'upstream',
    joinSections(input.text, input.note, surface),
    input.hint === undefined ? {} : { hint: input.hint },
  );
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
  const detail = await readScreenDetail(deps, exec, settleMs);
  return detail?.read ?? null;
}

/**
 * Read the screen and keep the raw listing.
 *
 * Prompt detection needs the listing itself, and its coordinate form: answering
 * the paste alert falls back to a tap point when the engine cannot match the
 * button's text. `withPoints` asks for that form; it is only requested for
 * calls that could put pasteboard content on the phone.
 */
async function readScreenDetail(
  deps: ToolDeps,
  exec: ToolRunContext,
  settleMs: number,
  withPoints = false,
): Promise<ScreenDetail | null> {
  try {
    const result = await deps.engine.call(
      SCREEN_TOOL,
      { omit_screenshot: true, text_only: !withPoints, settle_ms: settleMs },
      { signal: exec.signal, timeoutMs: SCREEN_TIMEOUT_MS },
    );
    const text = readResult(result).text;
    return { text, read: classifyScreen(text, result.isError === true) };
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
