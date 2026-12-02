/**
 * Screen text parsing, the "what changed" surface, and the read-state
 * classification that keeps a failed read from looking like an empty screen.
 *
 * The upstream `describe_screen` returns lines such as
 * `- "Settings" at (115, 218)` (or `- "Settings"` in text-only mode), plus
 * marker lines instead of a listing when the frame could not be read: the
 * capture failed, text recognition did not run, the device is mid-transition,
 * or the mirroring session is paused. After an action, comparing the two
 * element lists lets one tool call answer "did it work, and what is on screen
 * now" — which is the round trip this plugin exists to remove. Answering it
 * wrongly is worse than not answering, so every state is classified instead of
 * being flattened into "no elements".
 */

/** One screen line: `- "text" at (x, y)` or `- "text"`. */
const ELEMENT_RE =
  /^-\s+"([\s\S]*)"(?:\s+at\s+\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\))?\s*$/;

/** Marker lines the engine writes instead of (or beside) an element listing. */
const BLANK_MARKER = 'screen blank';
const PAUSED_MARKER = 'is paused, so this frame shows the';
const OCR_FAILED_MARKERS = ['ocr failed', 'ocr_status=failed'] as const;

/** Elements below this many letters (CJK included) carry no signal. */
const WEAK_SIGNAL_CHARS = 2;

/** Collapse whitespace and bound one element's text for display. */
export function normalizeElement(text: string, limit = 60): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

/** One screen element: its text and, when the listing carried them, its tap point. */
export interface ScreenElement {
  readonly text: string;
  readonly x?: number;
  readonly y?: number;
}

/** How a listing is read into elements. */
export interface ParseOptions {
  /**
   * Drop repeat occurrences of one text; on by default.
   *
   * The listing itself repeats text all the time — two chats both show "14:31" —
   * and a caller that groups elements by their line has to see both occurrences,
   * because each one belongs to a different line.
   */
  readonly unique?: boolean;
}

/**
 * Extract screen elements in screen order, keeping the tap point when the
 * listing has one. The point matters to callers that must *act* on an element
 * they did not choose themselves — the paste-permission prompt is answered by
 * text first and by coordinate second, and `text_only` listings have no point.
 */
export function parseElements(text: string, options: ParseOptions = {}): ScreenElement[] {
  const unique = options.unique ?? true;
  const seen = new Set<string>();
  const elements: ScreenElement[] = [];
  for (const raw of text.split('\n')) {
    const match = ELEMENT_RE.exec(raw.trim());
    if (match === null) continue;
    const value = normalizeElement(match[1] ?? '');
    if (value === '' || (unique && seen.has(value))) continue;
    seen.add(value);
    const x = match[2] === undefined ? undefined : Number(match[2]);
    const y = match[3] === undefined ? undefined : Number(match[3]);
    elements.push(x === undefined || y === undefined ? { text: value } : { text: value, x, y });
  }
  return elements;
}

/**
 * Extract distinct element texts from a screen listing, in screen order.
 * Anything that is not a listing line (a status line, an error, a header) is
 * ignored, so a failed read simply yields a shorter list — which is why the
 * status has to be classified separately, see `classifyScreen`.
 */
export function parseScreen(text: string): string[] {
  return parseElements(text).map((element) => element.text);
}

/**
 * How a screen read ended.
 *
 * - `ok`: the listing is the screen.
 * - `blank`: a uniform fill with no text or icons; the device is transitioning.
 * - `failed`: the capture or text recognition did not run; the screen is
 *   unknown, not empty.
 * - `paused`: iPhone Mirroring is paused, so the frame shows the interruption
 *   overlay rather than the app.
 */
export type ScreenStatus = 'ok' | 'blank' | 'failed' | 'paused';

export interface ScreenRead {
  readonly status: ScreenStatus;
  readonly elements: readonly string[];
}

/**
 * Classify one `describe_screen` reply.
 *
 * `failed` is the transport's own verdict (the call came back as an error), and
 * wins over any text: an error message is not a screen description.
 */
export function classifyScreen(text: string, failed = false): ScreenRead {
  const elements = parseScreen(text);
  const lower = text.toLowerCase();
  if (failed || OCR_FAILED_MARKERS.some((marker) => lower.includes(marker))) {
    return { status: 'failed', elements };
  }
  if (lower.includes(BLANK_MARKER)) return { status: 'blank', elements };
  if (lower.includes(PAUSED_MARKER)) return { status: 'paused', elements };
  return { status: 'ok', elements };
}

/**
 * Whether an element is too short or too numeric to be evidence.
 *
 * The status-bar clock, battery percentages, badge counters, bullets and OCR'd
 * glyph fragments ("•", "G", "⑦", "12:41") appear and disappear between two
 * reads of the same screen; reporting them as changes buries the real ones.
 * Upstream's own change detector ignores the clock, counters and badges for the
 * same reason; a number that changes on its own is not evidence that an action
 * landed.
 */
function isWeak(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  return letters.length < WEAK_SIGNAL_CHARS;
}

/** Levenshtein distance over two rolling rows. */
function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  let previous: number[] = [];
  let current: number[] = [];
  for (let j = 0; j <= b.length; j += 1) previous[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      const deletion = (previous[j] ?? 0) + 1;
      const insertion = (current[j - 1] ?? 0) + 1;
      const substitution = (previous[j - 1] ?? 0) + cost;
      current[j] = Math.min(deletion, insertion, substitution);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/**
 * Whether two strings are the same element read differently by OCR, rather
 * than a real replacement. Short strings need one edit (a single misread glyph,
 * "淘營" vs "淘宝"); longer ones may drift further provided most of the text
 * still agrees.
 */
function resemble(a: string, b: string): boolean {
  const longest = Math.max(a.length, b.length);
  if (longest === 0 || Math.abs(a.length - b.length) > 2) return false;
  const distance = editDistance(a, b);
  if (longest <= 4) return distance <= 1;
  return 1 - distance / longest >= 0.8;
}

export interface ScreenDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly addedMore: number;
  readonly removedMore: number;
  /** Whether anything survived the noise filters. */
  readonly changed: boolean;
}

/**
 * Set difference over element texts, keeping screen order.
 *
 * Two filters keep the answer honest: elements too short to mean anything are
 * left out of the difference (they still show up in the visible line), and an
 * addition that only differs from a removal by an OCR-grade edit is treated as
 * the same element rather than as a change.
 */
export function diffScreen(
  before: readonly string[],
  after: readonly string[],
  max: number,
): ScreenDiff {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const addedAll = after.filter((item) => !beforeSet.has(item));
  const removedAll = before.filter((item) => !afterSet.has(item));

  const paired = new Array<boolean>(removedAll.length).fill(false);
  const added: string[] = [];
  for (const candidate of addedAll) {
    if (isWeak(candidate)) continue;
    const match = removedAll.findIndex(
      (other, index) => !paired[index] && !isWeak(other) && resemble(candidate, other),
    );
    if (match >= 0) {
      paired[match] = true;
      continue;
    }
    added.push(candidate);
  }
  const removed = removedAll.filter((item, index) => !paired[index] && !isWeak(item));

  const limit = Math.max(1, max);
  return {
    added: added.slice(0, limit),
    removed: removed.slice(0, limit),
    addedMore: Math.max(0, added.length - limit),
    removedMore: Math.max(0, removed.length - limit),
    changed: added.length + removed.length > 0,
  };
}

export interface SurfaceInput {
  /** The screen before the action, or null when no before-read ran. */
  readonly before: ScreenRead | null;
  /** The screen after the action, or null when it could not be read at all. */
  readonly after: ScreenRead | null;
  readonly screenChars: number;
  readonly deltaMax: number;
}

/** Wrap one block of surface lines, so every reply has the same shape. */
function surfaceBlock(lines: readonly string[]): string {
  return `<surface>\n${lines.join('\n')}\n</surface>`;
}

/**
 * Render the `<surface>` block appended to an action's reply.
 *
 * Every "I could not look" state says so in one line instead of pretending the
 * screen is empty: a read that failed must never be reported as "everything
 * disappeared". When there is nothing honest to say, the block still says the
 * action's own result stands unverified.
 */
export function formatSurface(input: SurfaceInput): string {
  const after = input.after;
  if (after === null) {
    return surfaceBlock(["Screen: could not be read; the action's own result stands."]);
  }
  if (after.status === 'failed') {
    return surfaceBlock([
      "Screen: could not be read (capture or text recognition failed); the action's own result stands.",
    ]);
  }
  if (after.status === 'paused') {
    return surfaceBlock([
      'Screen: iPhone Mirroring is paused; this frame shows the interruption, not the app.',
      'Wait for the user to resume it.',
    ]);
  }
  if (after.status === 'blank') {
    return surfaceBlock([
      'Screen: blank — the device is transitioning; read again once it has drawn.',
    ]);
  }

  const lines: string[] = [];
  const count = after.elements.length;
  const before = input.before !== null && input.before.status === 'ok' ? input.before : null;

  if (before === null) {
    lines.push(`Screen: ${count} elements.`);
  } else {
    const diff = diffScreen(before.elements, after.elements, input.deltaMax);
    const parts: string[] = [`Screen: ${count} elements`];
    if (diff.added.length > 0) {
      parts.push(
        `new: ${diff.added.join(', ')}${diff.addedMore > 0 ? ` (+${diff.addedMore} more)` : ''}`,
      );
    }
    if (diff.removed.length > 0) {
      parts.push(
        `gone: ${diff.removed.join(', ')}${diff.removedMore > 0 ? ` (+${diff.removedMore} more)` : ''}`,
      );
    }
    lines.push(`${parts.join('; ')}${diff.changed ? '' : '; no text change'}.`);
  }

  if (count > 0) {
    const visible = after.elements.join(' · ');
    const limit = Math.max(80, input.screenChars);
    lines.push(
      visible.length > limit
        ? `Visible: ${visible.slice(0, limit - 1)}… (${visible.length - limit + 1} more characters)`
        : `Visible: ${visible}`,
    );
  }

  return surfaceBlock(lines);
}
