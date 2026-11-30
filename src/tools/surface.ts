/**
 * Screen text parsing and the "what changed" surface.
 *
 * The upstream `describe_screen` returns lines such as
 * `- "Settings" at (115, 218)` (or `- "Settings"` in text-only mode). After an
 * action, comparing the two element lists lets one tool call answer "did it
 * work, and what is on screen now", which is the round trip this plugin exists
 * to remove.
 */

/** One screen line: `- "text" at (x, y)` or `- "text"`. */
const ELEMENT_RE =
  /^-\s+"([\s\S]*)"(?:\s+at\s+\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\))?\s*$/;

/** Collapse whitespace and bound one element's text for display. */
export function normalizeElement(text: string, limit = 60): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

/**
 * Extract distinct element texts from a screen listing, in screen order.
 * Anything that is not a listing line (a status line, an error, a header) is
 * ignored, so a failed read simply yields a shorter list.
 */
export function parseScreen(text: string): string[] {
  const seen = new Set<string>();
  const elements: string[] = [];
  for (const raw of text.split('\n')) {
    const match = ELEMENT_RE.exec(raw.trim());
    if (match === null) continue;
    const value = normalizeElement(match[1] ?? '');
    if (value === '' || seen.has(value)) continue;
    seen.add(value);
    elements.push(value);
  }
  return elements;
}

export interface ScreenDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly addedMore: number;
  readonly removedMore: number;
}

/** Set difference over element texts, keeping screen order. */
export function diffScreen(
  before: readonly string[],
  after: readonly string[],
  max: number,
): ScreenDiff {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const added = after.filter((item) => !beforeSet.has(item));
  const removed = before.filter((item) => !afterSet.has(item));
  const limit = Math.max(1, max);
  return {
    added: added.slice(0, limit),
    removed: removed.slice(0, limit),
    addedMore: Math.max(0, added.length - limit),
    removedMore: Math.max(0, removed.length - limit),
  };
}

export interface SurfaceInput {
  /** Elements before the action, or null when no before-read ran. */
  readonly before: readonly string[] | null;
  /** Elements after the action, or null when the after-read failed. */
  readonly after: readonly string[] | null;
  readonly screenChars: number;
  readonly deltaMax: number;
}

/**
 * Render the `<surface>` block appended to an action's reply. Returns an empty
 * string when nothing could be read, so a failed read never edits the action's
 * own result.
 */
export function formatSurface(input: SurfaceInput): string {
  const after = input.after;
  if (after === null) return '';
  const lines: string[] = [];
  const count = after.length;

  if (input.before === null) {
    lines.push(`Screen: ${count} elements.`);
  } else {
    const diff = diffScreen(input.before, after, input.deltaMax);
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
    lines.push(
      `${parts.join('; ')}${diff.added.length === 0 && diff.removed.length === 0 ? '; no text change' : ''}.`,
    );
  }

  if (count > 0) {
    const visible = after.join(' · ');
    const limit = Math.max(80, input.screenChars);
    lines.push(
      visible.length > limit
        ? `Visible: ${visible.slice(0, limit - 1)}… (${visible.length - limit + 1} more characters)`
        : `Visible: ${visible}`,
    );
  }

  return `<surface>\n${lines.join('\n')}\n</surface>`;
}
