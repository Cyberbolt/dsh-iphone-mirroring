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
  LAUNCH_FINISHED,
  OPENED_URL_BY_HAND,
  URL_UNCONFIRMED,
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
import {
  controlPointFor,
  tappedLabel,
  tapPointsFor,
  topmostTapPoints,
  type ControlPoint,
} from './controls.js';
import { appendPage, startPage, type PageLine, type PageText } from './page.js';
import { CHROME_MAX_Y_PT, formatSharedRows } from './rows.js';
import { boundRead, boundText, joinSections, toModelError } from './format.js';
import { paramsToSchema } from './params.js';
import { upstreamFor, selectSpecs, type ToolLanguage, type ToolSpec } from './specs.js';
import {
  classifyScreen,
  diffScreen,
  formatSurface,
  parseElements,
  type ScreenDiff,
  type ScreenRead,
} from './surface.js';
import type { HidInput } from '../engine/input-path.js';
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
  /**
   * The input path switch, when the configuration allows a scrolling call to
   * run on HID. Absent (or inert) when the plugin stays on window records.
   */
  readonly hidInput?: HidInput;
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
      const run = (): Promise<ToolOutcome> => runSpec(spec, args, deps, exec);
      // Scrolling by name is scrolling by intent: run it where a scroll lands,
      // rather than spending the call's scroll budget on gestures that never
      // reach the surface.
      const hid = deps.hidInput;
      const onHid = spec.name === 'iphone_scroll_to' && hid !== undefined && !hid.active;
      const outcome = onHid && hid !== undefined ? await hid.onHid(run) : await run();
      const text = onHid ? joinSections(outcome.text, HID_SCROLL_NOTE) : outcome.text;
      return outcome.image === undefined
        ? { text }
        : { text, image: outcome.image as unknown as JsonValue };
    },
  };
}

/**
 * What a reply says when a scroll had to move the engine to HID input.
 *
 * The switch is worth reporting: it restarts the engine and it brings iPhone
 * Mirroring to the front for the call, which is exactly the cost the default
 * window path exists to avoid.
 */
const HID_SCROLL_NOTE =
  'Scrolling needs HID input on this Mac: the engine was switched to it for this call, so iPhone Mirroring came to the front, and it is back on window records now. Set `inputPath: "hid"` to start there, or `"window"` to keep the front app untouched and lose scrolling.';

/** Whether a gesture's reply says the screen never moved. */
function reportsNoMovement(result: McpCallResult): boolean {
  return /did not move|does not scroll that way/i.test(readResult(result).text);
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
    throw modelError(spec, error, args);
  }

  // A swipe whose reply is "the screen did not move" is the measured signature of
  // a scroll that the window-server records never delivered. The same gesture on
  // HID input moves the page, so send it once more that way rather than handing
  // the caller a no-op.
  // The engine reports a swipe that moved nothing either as a failure or as an
  // answer whose text says so, so the text is the signal, not the flag.
  if (spec.name === 'iphone_swipe' && reportsNoMovement(result)) {
    const hid = deps.hidInput;
    if (hid !== undefined && !hid.active) {
      try {
        result = await hid.onHid(() => callUpstream(state));
        note = joinSections(note, HID_SCROLL_NOTE);
      } catch (error) {
        throw modelError(spec, error, args);
      }
    }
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
        throw modelError(spec, error, args);
      }
      continue;
    }
    throw modelError(spec, recovery.error, args);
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
        // The prompt only lets the paste through. A launch by name is still on
        // Spotlight's results at this point, with nothing opened, so it is
        // finished here rather than left for the caller to notice.
        const opened = await finishHeldLaunch(state, after);
        if (opened !== null) {
          note = joinSections(note, LAUNCH_FINISHED);
          after = opened;
        } else if (state.upstream === 'launch_app') {
          note = joinSections(
            note,
            'The app did not open: the phone is still on the search screen. Read it, and tap the result the paste produced.',
          );
        }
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
      controlNote = controlOpenedNote(label);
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

  // The retry that opened the control supersedes the engine's own sentence: the
  // engine said the tap changed nothing, and it did — one control higher up.
  const body =
    controlNote === undefined
      ? await readBody(state, spec, args, payload.text)
      : `${controlNote} The engine reported the tap on the name as no change, which it was.`;

  return {
    text: joinSections(
      body,
      note,
      topNote,
      // The page moved this time, so the "use another primitive" note is stale;
      // and a tap the plugin already retried needs no advice about retrying it.
      topMoved || controlNote !== undefined
        ? undefined
        : gestureNote(spec, payload.text, surface, args),
      engineNote(spec, deps),
      targetNote(spec, deps),
      surface,
      imageNote,
    ),
    ...(imageRef === undefined ? {} : { image: imageRef }),
  };
}

/** How much of the window one paging drag moves, and how long it takes to land. */
const PAGE_DRAG_FROM_FRACTION = 0.85;
const PAGE_DRAG_TO_FRACTION = 0.12;
const PAGE_DRAG_DURATION_MS = 400;
const PAGE_SETTLE_MS = 400;
/** How long one settling step waits, and how many it may take. */
const PAGE_SETTLE_DELAY_MS = 500;
const PAGE_SETTLE_ATTEMPTS = 4;
/** Screens one `scroll: true` read walks: the default, and the most it will do. */
const PAGE_DEFAULT_SCREENS = 3;
const PAGE_MAX_SCREENS = 8;
/**
 * How long a walk may take before it stops and answers with what it has.
 *
 * The tool's own timeout is 90 s, and a walk that runs into it returns nothing
 * at all: a measured `max_scrolls: 8` read died there, after the caller had
 * already paid for every screen it walked. The budget leaves room for the
 * engine's fallback walk after it.
 */
const PAGE_BUDGET_MS = 40_000;
/** How long the engine's own walk may take when the drag moved nothing. */
const ENGINE_WALK_TIMEOUT_MS = 40_000;

/**
 * The text a read returns.
 *
 * A screen read is a glance and keeps `REPLY_LIMIT`. A page read (`scroll: true`)
 * is walked by the plugin instead of the engine, and gets `READ_LIMIT`: the whole
 * point of that call is the text, and at the glance limit an article was cut
 * after its opening while the model scrolled after text that had already
 * arrived.
 */
async function readBody(
  state: CallState,
  spec: ToolSpec,
  args: Record<string, unknown>,
  engineText: string,
): Promise<string> {
  if (spec.upstream !== SCREEN_TOOL) return boundText(engineText);
  if (args['scroll'] !== true) {
    // A screen read of a list or an inbox draws several things per line; say
    // which, so a time is not read as belonging to the next card down.
    return joinSections(boundText(engineText), formatSharedRows(engineText));
  }
  const walked = await readPage(state, args, engineText);
  if (walked !== undefined) return boundRead(walked);
  // A drag that moves nothing is what a scroll looks like when the window-server
  // records never reach the surface — measured on a Safari page and on a list,
  // where the same gesture on HID input scrolled at once. Retry the walk there
  // before settling for the engine's own answer.
  const hid = state.deps.hidInput;
  if (hid !== undefined && !hid.active) {
    const retried = await hid.onHid(() => readPage(state, args, engineText));
    if (retried !== undefined) return boundRead(joinSections(retried, HID_SCROLL_NOTE));
  }
  // The walk declined: either a drag does not scroll this surface, or the page
  // is already at its end. The engine's own walk is the one other thing that can
  // move a page; when even it fails, the single screen this call already paid
  // for is the honest answer rather than an empty reply.
  const first = screenLines(engineText);
  const still = first === undefined ? undefined : formatPage(first, 1, 0, 'no-move');
  const fallback = await engineWalk(state, args);
  // An engine walk that reports moving nothing is not a page. On a surface a
  // drag does not scroll it answers with the same screen under its own
  // `end_of_content`, which a caller reads as a page that ended — measured on
  // Safari, where the walk said `total_offset=0` and every line sat at the point
  // it already had. The plugin's own answer says what happened instead.
  const listing = fallback === undefined ? undefined : honorTextOnly(fallback, args);
  const moved = listing === undefined ? undefined : engineWalkMoved(listing);
  if (moved === 0) return boundRead(still ?? listing ?? engineText);
  // The engine's walk de-duplicates by text, which loses a line that repeats —
  // two chats that both show "14:31" come back as one. When its answer has
  // nothing the screen in front of the caller did not already hold, the screen
  // itself is the better reply.
  if (listing !== undefined && addsNoText(listing, engineText))
    return boundRead(still ?? listing);
  return boundRead(listing ?? still ?? engineText);
}

/**
 * The engine's listing without its points, when the caller asked for text only.
 *
 * A page read does not carry points of its own, but the fallback hands back the
 * engine's walk as the engine wrote it — points included — so the caller's
 * `text_only` is honoured here rather than silently dropped.
 */
function honorTextOnly(listing: string, args: Record<string, unknown>): string {
  if (args['text_only'] !== true) return listing;
  return listing
    .split('\n')
    .map((line) => line.replace(/\s+at\s+\(\s*-?\d+\s*,\s*-?\d+\s*\)\s*$/, ''))
    .join('\n');
}

/**
 * How far the engine's own walk says the page moved, or undefined when its reply
 * does not say.
 *
 * `total_offset=0` is how the engine reports a walk that revealed nothing, and
 * it files that under `end_of_content` — the same word it uses for a page that
 * really is over. Reading it as movement is how a page that never moved arrives
 * as a page that ended.
 */
function engineWalkMoved(listing: string): number | undefined {
  const match = /\btotal_offset=(\d+(?:\.\d+)?)/.exec(listing);
  return match === null ? undefined : Number(match[1]);
}

/** Whether one listing holds no text the other does not already have. */
function addsNoText(listing: string, firstScreen: string): boolean {
  const shown = new Set(parseElements(firstScreen).map((element) => element.text));
  return parseElements(listing).every((element) => shown.has(element.text));
}

/**
 * Walk the current page one screenful at a time and answer with its text.
 *
 * Each step reads the screen after the drag has settled and keeps only the lines
 * the previous screen did not show: the reply then holds the page in order,
 * without the half-screen of already-read text that a per-swipe reply repeats.
 *
 * Returns undefined when this walk cannot answer — no window size, nothing below
 * the chrome on the first screen, or a first drag that moved nothing — and the
 * caller falls back to the engine's own walk.
 */
async function readPage(
  state: CallState,
  args: Record<string, unknown>,
  firstScreen: string,
): Promise<string | undefined> {
  const size = await windowSize(state);
  if (size === undefined) return undefined;
  const requested = args['max_scrolls'];
  const screens =
    typeof requested === 'number' && requested > 0
      ? Math.min(Math.floor(requested), PAGE_MAX_SCREENS)
      : PAGE_DEFAULT_SCREENS;
  const at = args['at'];
  const x = Array.isArray(at) && typeof at[0] === 'number' ? at[0] : Math.round(size.width / 2);

  // The first screen is the read this call already paid for: the engine was
  // asked for one screen, not for its own walk.
  const first = screenLines(firstScreen);
  if (first === undefined) return undefined;
  const deadline = Date.now() + PAGE_BUDGET_MS;
  let page: PageText = startPage(first);
  let walked = 0;
  // Why the walk stopped, when that is worth saying: the bound the caller set,
  // or the budget. Reaching the end of the page says nothing.
  let stopped: 'max' | 'budget' | undefined;

  for (let index = 1; index < screens; index += 1) {
    if (Date.now() >= deadline) {
      stopped = 'budget';
      break;
    }
    try {
      const result = await state.deps.engine.call(
        'swipe',
        {
          from_x: x,
          from_y: Math.round(size.height * PAGE_DRAG_FROM_FRACTION),
          to_x: x,
          to_y: Math.round(size.height * PAGE_DRAG_TO_FRACTION),
          duration_ms: PAGE_DRAG_DURATION_MS,
        },
        { signal: state.exec.signal, timeoutMs: TAP_TIMEOUT_MS },
      );
      if (result.isError === true) break;
    } catch {
      break;
    }
    const screen = await settledScreenLines(state, deadline);
    if (screen === undefined) break;
    const next = appendPage(page, screen);
    const step = next.steps[next.steps.length - 1];
    if (step === undefined) break;
    // No overlap at all means the drag outran the read and text is missing
    // between the two screens; keep what arrived and stop rather than stitch
    // over the hole.
    if (step.gap) {
      page = next;
      walked += 1;
      break;
    }
    // Nothing survived the drag higher up: the screen repainted (a carousel, a
    // clock, a live widget) but the page did not move. Counting that as a screen
    // is how a walk reports screens it never scrolled — measured on Safari.
    if (!step.moved) break;
    // A screen that moved but brought nothing new: the page is at its end.
    if (step.added.length === 0) break;
    page = next;
    walked += 1;
    if (index === screens - 1) stopped = 'max';
  }

  // A page whose first drag moved nothing is left to the engine's walk: only the
  // caller knows whether that is the end of the page or a surface that ignores a
  // drag, and the engine's scroll is the other way to find out. A caller who
  // asked for a single screen did not ask for a walk at all.
  if (walked === 0 && screens > 1) return undefined;

  return formatPage(page.lines, page.steps.length, page.gaps, stopped);
}

/**
 * The text of a page read: the lines in reading order, then the one line that
 * says what the reply is and how far it went.
 *
 * The points are deliberately not carried: every screen after the first was read
 * after the page moved, so the points of the page's own lines are gone, and a tap
 * needs the screen in front of it — which a plain read answers.
 */
function formatPage(
  lines: readonly PageLine[],
  screens: number,
  gaps: number,
  stopped?: 'max' | 'budget' | 'no-move',
): string {
  const meta = [
    `screens=${screens}`,
    gaps > 0 ? `gaps=${gaps}` : undefined,
    stopped === undefined ? undefined : `stopped=${stopped}`,
  ]
    .filter((part): part is string => part !== undefined)
    .join(' ');
  const notes = [
    gaps > 0
      ? 'a screen shared no text with the one before it, so lines may be missing at that join'
      : undefined,
    stopped === 'no-move'
      ? 'a drag did not move this page, and the engine\'s own walk did not move it either: it is at its end, or this surface ignores a drag — measured on this device, a Safari web page stayed exactly where it was under both. Sending the swipe again does not help; what is here is the page as it stands'
      : undefined,
  ].filter((part): part is string => part !== undefined);
  return [
    'Page text, one screen at a time (in reading order, text only; read the screen plainly for its points):',
    ...lines.map((line) => `- "${line.text}"`),
    notes.length === 0 ? `_meta: ${meta}` : `_meta: ${meta} — ${notes.join('; ')}.`,
  ].join('\n');
}

/**
 * The engine's own walk, for the surfaces where a drag does not scroll.
 *
 * Costs what it always cost — a few seconds per screenful — and reports its
 * lines in screen order rather than page order, which is why it is the fallback
 * and not the default. Returns undefined when the engine cannot walk either, so
 * the caller keeps the screen it already has instead of an empty page.
 */
async function engineWalk(
  state: CallState,
  args: Record<string, unknown>,
): Promise<string | undefined> {
  const request: Record<string, unknown> = { omit_screenshot: true, scroll: true };
  const max = args['max_scrolls'];
  if (typeof max === 'number' && max > 0) request['max_scrolls'] = max;
  try {
    const result = await state.deps.engine.call(SCREEN_TOOL, request, {
      signal: state.exec.signal,
      timeoutMs: ENGINE_WALK_TIMEOUT_MS,
    });
    const text = readResult(result).text;
    return text.trim() === '' ? undefined : text;
  } catch {
    return undefined;
  }
}

/**
 * One screen's text lines, in the order the engine listed them.
 *
 * The status bar is dropped. Its clock ticks between two screens of the same
 * page, which would read as new text on every step and defeat both the end check
 * and the overlap; the nav row above the page is the app's own chrome, not the
 * page. A page's own title sits below that.
 */
async function readScreenLines(
  state: CallState,
  settleMs: number,
): Promise<PageLine[] | undefined> {
  const detail = await readScreenDetail(state.deps, state.exec, settleMs, true);
  if (detail === null || detail.read.status !== 'ok') return undefined;
  return screenLines(detail.text);
}

/**
 * The next screen, read only once the scroll has landed.
 *
 * Content follows a drag at roughly 140 points per second, so a drag across most
 * of the window can still be moving a second after the gesture ends. Reading
 * mid-scroll would stitch a half-drawn screen into the page, so the read repeats
 * until two in a row agree.
 */
async function settledScreenLines(
  state: CallState,
  deadline: number,
): Promise<PageLine[] | undefined> {
  let previous = await readScreenLines(state, PAGE_SETTLE_MS);
  if (previous === undefined) return undefined;
  for (let attempt = 0; attempt < PAGE_SETTLE_ATTEMPTS; attempt += 1) {
    if (Date.now() >= deadline) return previous;
    await delay(PAGE_SETTLE_DELAY_MS, state.exec);
    const next = await readScreenLines(state, PAGE_SETTLE_MS);
    if (next === undefined) return previous;
    if (sameLines(previous, next)) return next;
    previous = next;
  }
  return previous;
}

/** Whether two reads of the same screen agree, text and position, in order. */
function sameLines(a: readonly PageLine[], b: readonly PageLine[]): boolean {
  return (
    a.length === b.length &&
    a.every((line, index) => line.text === b[index]?.text && line.y === b[index]?.y)
  );
}

/**
 * A listing's lines below the status bar and the app's chrome, in listed order.
 *
 * The positions come along: the next screen is judged by whether these lines
 * moved up, not by whether anything on the screen changed.
 */
function screenLines(listing: string): PageLine[] | undefined {
  const lines = parseElements(listing).filter(
    (element): element is { text: string; y: number } =>
      element.y !== undefined && element.y >= CHROME_MAX_Y_PT,
  );
  return lines.length === 0 ? undefined : lines.map((line) => ({ text: line.text, y: line.y }));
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
function gestureNote(
  spec: ToolSpec,
  text: string,
  surface = '',
  args: Record<string, unknown> = {},
): string | undefined {
  if (
    spec.name === 'iphone_swipe' &&
    /did not move|gesture is not reaching|did not lead to another screen/.test(text)
  ) {
    return 'A swipe reaches the phone as a drag, and content follows a drag at roughly 140 points per second, so a slow swipe crosses a third of the screen and a web view can ignore it completely: sending it again will not work. To cross a long page, `iphone_screen` with `scroll: true` reads several screens in one call; to land on text you know, `iphone_scroll_to`; to page a feed, flick — at most 150 ms over most of the screen height.';
  }
  if (spec.name === 'iphone_scroll_to' && /taps changed nothing/.test(text)) {
    return 'The status-bar tap that jumps to the top is a behaviour an app has to opt into, and this one ignored it, so the page is still where it was. Scroll up with `iphone_scroll_to` and `direction: "up"` instead of asking for the top.';
  }
  if (
    spec.name === 'iphone_launch' &&
    typeof args['url'] === 'string' &&
    /spotlight|lists no app|did not show|were not seen on screen/i.test(text)
  ) {
    return 'Opening a URL makes the engine launch Safari by name first, and it asks for the English "Safari" — this iPhone lists the app as "Safari浏览器", so that lookup can miss before the URL is typed. Open Safari from the screen (or from its folder) and type the URL into the address bar; `iphone_screen` reads the labels for you.';
  }
  if (
    spec.name === 'iphone_launch' &&
    /were not seen on screen|paste did not reach|spotlight (lists no app|did not show)/i.test(text)
  ) {
    return 'Launching by name goes through Spotlight, and that is what failed — retrying it fails the same way. "Not installed" is the engine\'s guess, not a fact: an app inside a folder, or on a later Home Screen page, is invisible to Spotlight. Swipe through the Home Screen pages (opening the likely folder) and tap its icon; `iphone_screen` reads the labels for you.';
  }
  // Only a tap by name can have landed on a name: a tap given a point was already
  // aimed at a place, and advice to move it thirty points up would be noise.
  if (
    spec.name === 'iphone_tap' &&
    tappedLabel(args) !== undefined &&
    /did not reach the iPhone|the screen read the same before and after|no text change/.test(
      `${text}\n${surface}`,
    )
  ) {
    return "A tap that matched but changed nothing often landed on an icon's *label*: an app, folder or Spotlight suggestion is drawn above its name, and tapping the name does nothing. Read the screen, take the point of that label, and tap about 30 points above it — where the icon is.";
  }
  return undefined;
}

/** Turn an engine failure into the reply the model reads, adding what to do next. */
function modelError(
  spec: ToolSpec,
  error: unknown,
  args: Record<string, unknown> = {},
): EngineError {
  const base = toModelError(error);
  const extra = gestureNote(spec, base.message, '', args);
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

/** The sentence a retried tap reports when the control above the name opened. */
function controlOpenedNote(label: string): string {
  return `"${label}" is the name drawn under a control, and the name itself does not respond: this call tapped the control above it, and the screen changed.`;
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

/**
 * Tap the app a launch could not open, wherever the screen draws it.
 *
 * A launch by name goes through Spotlight, and the app is often already on the
 * screen the failure left behind — as a suggestion, as a result row, as an icon.
 * `tapPointsFor` names the point the row implies (the name inside a result row,
 * the control above a Home Screen name), and the other point is tried after a
 * miss: one wasted tap is cheaper than telling the model to go hunting for an
 * icon that is already on the screen.
 *
 * Returns the read that changed, or null when neither point moved the screen.
 * Nothing is sent when the label is not on the screen at all.
 */
async function tapAppOnScreen(
  state: CallState,
  name: string,
  listing: string,
  before: ScreenRead | null,
): Promise<ScreenRead | null> {
  return tapUntilChanged(state, tapPointsFor(listing, name), before);
}

/**
 * Tap the first of these points that changes the screen, and read the result.
 *
 * A miss has to be proven before the next point is tried: a tap that did open the
 * app only looks like a miss while the mirror is still showing the old frame, and
 * the next point would land somewhere in the new screen.
 */
async function tapUntilChanged(
  state: CallState,
  points: readonly ControlPoint[],
  before: ScreenRead | null,
): Promise<ScreenRead | null> {
  for (const point of points) {
    try {
      const result = await state.deps.engine.call(
        TAP_TOOL,
        { x: point.x, y: point.y },
        { signal: state.exec.signal, timeoutMs: TAP_TIMEOUT_MS },
      );
      if (result.isError === true) return null;
    } catch {
      return null;
    }
    const settled = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS);
    if (settled === null) return null;
    // The miss has to be proven before the other point is tapped: a tap that did
    // open the app only looks like a miss while the mirror is still showing the
    // old frame, and the second point would land somewhere in the new screen.
    const confirmed = await confirmAfter(before, settled.read, state.deps, state.exec);
    if (confirmed === null || confirmed.status !== 'ok') return null;
    if (
      before === null ||
      before.status !== 'ok' ||
      diffScreen(before.elements, confirmed.elements, state.deps.deltaMax).changed
    ) {
      return confirmed;
    }
  }
  return null;
}

/**
 * The URL as Safari should be given it: only printable ASCII reaches the keyboard.
 *
 * A URL with CJK in it would otherwise go through Universal Clipboard — the path
 * that needs Handoff, can raise the paste prompt, and fails on this device — while
 * the same URL percent-encoded is plain typing.
 */
function keystrokeUrl(url: string): string {
  if (/^[\x20-\x7E]*$/.test(url)) return url;
  try {
    return encodeURI(url);
  } catch {
    return url;
  }
}

/** How long the keyboard takes to appear after the address bar is tapped. */
const PAGE_ADDRESS_SETTLE_MS = 400;
/** How long a typed URL gets to arrive, and how many looks it takes. */
const PAGE_NAVIGATION_ATTEMPTS = 7;
const PAGE_NAVIGATION_DELAY_MS = 600;

/**
 * Tap the browser's address bar, where the current page's address is drawn.
 *
 * The bar sits in the bottom band and carries the page's host ("opencode.ai") or,
 * on a start page, the placeholder ("搜索或输入网站名称"). Nothing is tapped when
 * the band holds nothing that reads like an address: a blind tap in a browser is
 * how a tab gets closed or a link opened.
 */
async function tapAddressBar(state: CallState): Promise<boolean> {
  const size = await windowSize(state);
  if (size === undefined) return false;
  const detail = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS, true);
  if (detail === null) return false;
  const element = addressBarIn(detail.text, size.height);
  if (element === undefined) return false;
  return callEngineTool(state, 'tap', { x: element.x, y: element.y });
}

/**
 * How much of the screen a navigation has to change before it counts as the next
 * page rather than the address bar alone.
 *
 * Safari draws the new address before the page. Measured: the reply's surface
 * carried the previous page's results under the new address — a difference of two
 * elements, the address and its reload glyph — while the page that did arrive
 * replaced most of the screen. Counting elements alone was not enough either: a
 * second measurement reported the previous article under the new address because
 * its rotating banner and its clock supplied four changes on their own, so the
 * bar is a share of the screen as well as a floor.
 */
const PAGE_ARRIVAL_MIN_CHANGED = 4;
const PAGE_ARRIVAL_SHARE = 0.4;

/** How many elements have to change for a frame to be the page that arrived. */
function arrivalChangedAtLeast(elements: number): number {
  return Math.max(PAGE_ARRIVAL_MIN_CHANGED, Math.ceil(elements * PAGE_ARRIVAL_SHARE));
}

/**
 * The screen a navigation left, read once it has both arrived and settled.
 *
 * The frame right after Return is the old page (measured: opencode's console page
 * was still on screen while the address bar already said zh.wikipedia.org), so a
 * single read reports the wrong page — and so does a frame whose only difference
 * from the page before Return is the address itself. The loop therefore waits for
 * a screen that changed by more than its address bar and then repeats itself; a
 * settled frame that only changed its address is kept as the fallback, since some
 * pages really do look alike.
 */
async function settledNavigation(
  state: CallState,
  beforeNavigation: ScreenRead | null,
): Promise<ScreenRead | null> {
  let previous: ScreenRead | null = null;
  for (let attempt = 0; attempt < PAGE_NAVIGATION_ATTEMPTS; attempt += 1) {
    await delay(PAGE_NAVIGATION_DELAY_MS, state.exec);
    const detail = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS);
    if (detail === null || detail.read.status !== 'ok') continue;
    const diff =
      beforeNavigation === null || beforeNavigation.status !== 'ok'
        ? undefined
        : diffScreen(beforeNavigation.elements, detail.read.elements, state.deps.deltaMax);
    if (diff !== undefined && !diff.changed) continue;
    if (previous !== null && sameScreen(previous, detail.read) && arrived(diff, detail.read)) {
      return detail.read;
    }
    previous = detail.read;
  }
  // Nothing proved the arrival inside the loop. Read once more, and accept that
  // read only if it is the next page: handing back a frame that moved a banner
  // and nothing else is how a navigation that never happened reports success —
  // measured, a same-host launch answered with the previous article while the
  // address bar's host matched either way.
  const last = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS);
  if (last === null || last.read.status !== 'ok') return null;
  const finalDiff =
    beforeNavigation === null || beforeNavigation.status !== 'ok'
      ? undefined
      : diffScreen(beforeNavigation.elements, last.read.elements, state.deps.deltaMax);
  return finalDiff === undefined || (finalDiff.changed && arrived(finalDiff, last.read))
    ? last.read
    : null;
}

/** Whether a diff is big enough to be the page the navigation left. */
function arrived(diff: ScreenDiff | undefined, read: ScreenRead): boolean {
  return diff === undefined || countChanged(diff) >= arrivalChangedAtLeast(read.elements.length);
}

/** How many elements a diff moved, the ones past the listed cap included. */
function countChanged(diff: ScreenDiff): number {
  return diff.added.length + diff.removed.length + diff.addedMore + diff.removedMore;
}

/** Whether two reads of a screen hold the same text, in order. */
function sameScreen(a: ScreenRead, b: ScreenRead): boolean {
  return (
    a.elements.length === b.elements.length &&
    a.elements.every((text, index) => text === b.elements[index])
  );
}

/** The element the bottom bar draws the page's address on, if there is one. */
function addressBarIn(
  listing: string,
  height: number,
): { readonly x: number; readonly y: number } | undefined {
  const band = Math.round(height * 0.85);
  const candidates = parseElements(listing)
    .filter(
      (element): element is { text: string; x: number; y: number } =>
        element.x !== undefined && element.y !== undefined && element.y >= band,
    )
    .sort((a, b) => b.y - a.y);
  return candidates.find((element) =>
    /[.:：/／]|搜索|输入|网址|search|enter|url/i.test(element.text),
  );
}

/** The English name the engine looks the browser up under. */
const BROWSER_NAME = 'Safari';

/** Run one engine tool for its side effect, or report that it was refused. */
async function callEngineTool(
  state: CallState,
  name: string,
  args: Record<string, unknown>,
): Promise<boolean> {
  try {
    const result = await state.deps.engine.call(name, args, {
      signal: state.exec.signal,
      timeoutMs: TAP_TIMEOUT_MS,
    });
    return result.isError !== true;
  } catch {
    return false;
  }
}

/**
 * Open a URL the engine could not start, by doing the engine's own steps.
 *
 * `open_url` launches Safari (through Spotlight, by the English app name), selects
 * the address bar, types the URL and navigates. Only the first step is what fails
 * on a phone that names the app differently, so the plugin does that step itself —
 * the browser is a label on the screen already, or Spotlight's answer to the typed
 * name — and then repeats the rest: the address bar by the one Safari shortcut
 * iOS implements (Cmd+L), the URL typed rather than pasted (it is ASCII), Return.
 *
 * Returns the screen the navigation left, or null when any step refused; the
 * failure then reports the engine's own text with the advice that fits.
 */
async function openUrlByHand(
  state: CallState,
  url: string,
  detail: ScreenDetail,
  before: ScreenRead | null,
): Promise<{ readonly read: ScreenRead; readonly verified: boolean } | null> {
  const size = await windowSize(state);
  // A browser already in front needs no launch: its address bar is the next tap's
  // target, and it is drawn in the same bottom band. Measured: with Safari open on
  // a page, the label search found no "Safari" (the page was drawn instead) and
  // Spotlight's route came back empty, so the call answered with advice instead of
  // typing the URL into the browser that was already there.
  const front = browserInFront(detail, size?.height)
    ? detail.read
    : await bringBrowserToFront(state, detail, before);
  if (front === null) return null;
  // The address bar is tapped, not reached with Cmd+L: measured on an iOS 26
  // mirroring session, Cmd+L reported "pressed" and changed nothing at all — no
  // keyboard, no layout shift — so every character that followed went nowhere.
  if (!(await tapAddressBar(state))) {
    if (!(await callEngineTool(state, 'press_key', { key: 'l', modifiers: ['command'] }))) {
      return null;
    }
  }
  // The keyboard slides up after the tap; typing into a view that is still
  // animating drops characters.
  await delay(PAGE_ADDRESS_SETTLE_MS, state.exec);
  if (!(await callEngineTool(state, 'type_text', { text: keystrokeUrl(url) }))) return null;
  if (!(await callEngineTool(state, 'press_key', { key: 'return' }))) return null;
  // A page takes a moment to arrive: measured, the frame right after Return was
  // still the previous page, and the article only appeared a second later. The
  // read waits for a screen that changed from the one before Return and then
  // stopped changing, so the surface shows the page the call left.
  const settled = await settledNavigation(state, front);
  if (settled === null) return null;
  if (
    before !== null &&
    before.status === 'ok' &&
    !diffScreen(before.elements, settled.elements, state.deps.deltaMax).changed
  ) {
    return null;
  }
  // A changed screen is not a loaded page: measured, one call reported the URL
  // opened while the browser sat on a Google search page. The address bar carries
  // the page's domain, and that is the evidence.
  return { read: settled, verified: showsHost(settled, url) };
}

/**
 * Whether the screen carries the domain of `url`, which the address bar shows.
 *
 * The last two labels are what survives: a bar can drop a subdomain or truncate
 * the start, but "wikipedia.org" is recognizable in "zh.m.wikipedia.org".
 */
function showsHost(read: ScreenRead, url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  const tail = host.split('.').slice(-2).join('.');
  if (tail === '') return false;
  return read.elements.some((element) => element.toLowerCase().includes(tail));
}

/**
 * Whether the screen already belongs to a browser.
 *
 * The page's host in the bottom band is the test, not "anything address-like": a
 * chat app draws `搜索` in that band too, and typing a URL into a search field
 * would be worse than failing. A browser on its start page carries a placeholder
 * rather than a host, so that case still goes the launch route.
 */
function browserInFront(detail: ScreenDetail, height: number | undefined): boolean {
  if (height === undefined || detail.read.status !== 'ok') return false;
  const band = Math.round(height * 0.85);
  return parseElements(detail.text).some(
    (element) =>
      element.y !== undefined &&
      element.y >= band &&
      /\b[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?\b/i.test(element.text),
  );
}

/**
 * Bring Safari to the front: where the screen already draws it, or through
 * Spotlight with the typed name.
 *
 * The name is matched as a prefix, so "Safari浏览器" answers a request for
 * "Safari" — which is exactly the match the engine's own lookup misses.
 */
async function bringBrowserToFront(
  state: CallState,
  detail: ScreenDetail,
  before: ScreenRead | null,
): Promise<ScreenRead | null> {
  const tapped = await tapUntilChanged(
    state,
    topmostTapPoints(detail.text, BROWSER_NAME, true),
    before,
  );
  if (tapped !== null) return tapped;
  if (!(await callEngineTool(state, 'spotlight', {}))) return null;
  // The name is ASCII, so typing it needs no clipboard and raises no prompt.
  if (!(await callEngineTool(state, 'type_text', { text: BROWSER_NAME, clear: true }))) return null;
  const results = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS, true);
  if (results === null) return null;
  return tapUntilChanged(state, topmostTapPoints(results.text, BROWSER_NAME, true), before);
}

/**
 * Finish a launch whose paste was held behind the iPhone's permission prompt.
 *
 * Answering the prompt only lets the paste through: the name lands in Spotlight
 * and its results appear, but no app opens. The engine has already given up (or
 * reported the call as done) by then, so the launch is finished here, by tapping
 * the result the paste produced — the same act the caller asked for.
 */
async function finishHeldLaunch(
  state: CallState,
  before: ScreenRead | null,
): Promise<ScreenRead | null> {
  if (state.upstream !== 'launch_app') return null;
  const name = state.upstreamArgs['name'];
  if (typeof name !== 'string' || name.trim() === '') return null;
  // Return is the move the engine declined to make ("pressing it would open a
  // web suggestion"), and with the app's name on the result list it is the move
  // that finishes the launch. Tapping the row is the second try: a measured
  // result list drew the name as an icon's label, where a tap on the text does
  // nothing and the icon above it does.
  const submitted = await pressReturn(state, before);
  if (submitted !== null) return submitted;
  const detail = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS, true);
  if (detail === null) return null;
  return tapAppOnScreen(state, name.trim(), detail.text, before);
}

/**
 * Press Return once and report the screen it led to, when it changed.
 *
 * Nothing is pressed when the screen before it could not be read: a keystroke
 * with no baseline cannot be shown to have opened anything.
 */
async function pressReturn(
  state: CallState,
  before: ScreenRead | null,
): Promise<ScreenRead | null> {
  if (before === null || before.status !== 'ok') return null;
  try {
    const result = await state.deps.engine.call(
      'press_key',
      { key: 'return' },
      { signal: state.exec.signal, timeoutMs: TAP_TIMEOUT_MS },
    );
    if (result.isError === true) return null;
  } catch {
    return null;
  }
  const settled = await readScreenDetail(state.deps, state.exec, AFTER_SETTLE_MS);
  if (settled === null) return null;
  const confirmed = await confirmAfter(before, settled.read, state.deps, state.exec);
  if (confirmed === null || confirmed.status !== 'ok') return null;
  return diffScreen(before.elements, confirmed.elements, state.deps.deltaMax).changed
    ? confirmed
    : null;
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

  // A launch works by pasting the name into Spotlight, and that path fails in
  // more than one way: the paste may not land, or Spotlight may answer with
  // something that is not the app. Either way the app is often already on the
  // screen — one measured run spent two calls and a screenshot getting into
  // WeChat after "Spotlight lists no app as its top result", which reads as "not
  // installed" and was not what happened. Tapping the app is the same act the
  // user asked for. A refusal from the engine's own permissions config is not:
  // that one is policy, and working around it is not this plugin's job.
  if (
    state.upstream === 'launch_app' &&
    !/blocked by|deny list|denylist|driving mode|allowed apps/i.test(text)
  ) {
    const name = state.upstreamArgs['name'];
    if (typeof name === 'string' && name.trim() !== '' && detail !== null) {
      const tapped = await tapAppOnScreen(state, name.trim(), detail.text, after);
      if (tapped !== null) {
        return {
          kind: 'success',
          note: `Launching "${name.trim()}" goes through Spotlight and that did not open it; this call tapped the app where it sits on the screen, and the screen changed.`,
          after: tapped,
        };
      }
    }
  }

  // `open_url` launches Safari through Spotlight before it touches the address
  // bar, and that lookup asks for the app by the English name "Safari". A phone
  // that draws "Safari浏览器" answers with nothing, so the URL is never typed —
  // measured: every `iphone_launch({ url })` on this device died there, and the
  // model then went hunting the Home Screen for an app Spotlight was showing.
  if (
    state.upstream === 'open_url' &&
    !/blocked by|deny list|denylist|driving mode|allowed apps/i.test(text)
  ) {
    const url = state.upstreamArgs['url'];
    if (typeof url === 'string' && /^https?:\/\//i.test(url) && detail !== null) {
      const opened = await openUrlByHand(state, url, detail, after);
      if (opened !== null && opened.verified) {
        return { kind: 'success', note: OPENED_URL_BY_HAND, after: opened.read };
      }
      return {
        kind: 'fail',
        error: failureError({
          text,
          hint,
          before,
          after: opened?.read ?? after,
          note: opened === null ? undefined : URL_UNCONFIRMED,
          deps: state.deps,
        }),
      };
    }
  }

  // `expect_change` turns a tap that changed nothing into an engine error, which
  // skips the success path where the dead-tap retry lives. So the retry has to
  // live here too — otherwise the one call that proves a tap's effect is the one
  // call that never gets the retry that makes it work. Measured: a tap on a
  // Home Screen folder's name reported "the screen read the same before and
  // after", and the folder opened only when the point was tapped by hand.
  if (state.upstream === 'tap') {
    const label = tappedLabel(state.upstreamArgs);
    if (label !== undefined && before !== null && before.status === 'ok' && after !== null) {
      if (
        after.status === 'ok' &&
        diffScreen(before.elements, after.elements, state.deps.deltaMax).changed
      ) {
        return {
          kind: 'success',
          note: `The engine read no change after tapping "${label}", but the screen had changed: this call reports the screen as it is.`,
          after,
        };
      }
      const retried = await tapControl(state, label);
      if (
        retried !== null &&
        retried.status === 'ok' &&
        diffScreen(before.elements, retried.elements, state.deps.deltaMax).changed
      ) {
        return { kind: 'success', note: controlOpenedNote(label), after: retried };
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
