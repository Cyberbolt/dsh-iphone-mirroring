/**
 * Stitching the screens of one page back into a page.
 *
 * A `scroll: true` read used to ask the engine to walk the page, and the engine
 * reports that walk in screen order: the lines of one viewport and the lines of
 * the next already share the same `y` range, so they interleave. Reading order
 * therefore cannot be recovered afterwards — the plugin walks the page itself
 * instead, one screenful at a time, and glues the screens together here.
 *
 * The screens overlap on purpose: moving a little less than a screenful is what
 * keeps a line of text from falling between two reads. The overlap is also the
 * check on the join. A screen that shares nothing with the one before it means
 * the drag moved further than the read assumed, so text between them is missing
 * and the caller is told, rather than being handed a smooth-looking page with a
 * hole in it.
 *
 * The overlap is also the only way to tell a scroll from a screen that merely
 * repainted itself: a carousel banner, a clock, a live widget. Text that was on
 * the previous screen and is still on this one, higher up, is a page that moved.
 * Text that changed while every surviving line stayed put is not progress, and
 * counting it as a screen — which "is there anything new?" does — is how a walk
 * reports three screens without ever scrolling one.
 */

/** One line of the page: its text, and where it sat on the screen it was read on. */
export interface PageLine {
  readonly text: string;
  readonly y: number;
}

/**
 * How far a surviving line has to move up before the drag counts as a scroll.
 *
 * Small enough for a short drag, large enough that a line which was re-wrapped
 * by one row of text does not look like a page that moved.
 */
const MOVED_MIN_PT = 20;

/** What one screen contributed to the page. */
export interface PageStep {
  /** Lines this screen added, in reading order. */
  readonly added: readonly PageLine[];
  /** How many of its lines the previous screen already showed. */
  readonly overlap: number;
  /** True when this screen shares nothing with the previous one. */
  readonly gap: boolean;
  /** True when a line the previous screen showed is now higher up the screen. */
  readonly moved: boolean;
}

/** The page so far. */
export interface PageText {
  /** Every line read so far, in reading order, without repeats. */
  readonly lines: readonly PageLine[];
  readonly steps: readonly PageStep[];
  /** How many joins looked broken, so a reply can say so instead of hiding it. */
  readonly gaps: number;
  /** The last screen as it was read, which is what the next one overlaps with. */
  readonly previous: readonly PageLine[];
}

/** Start a page from its first screen. */
export function startPage(screen: readonly PageLine[]): PageText {
  const lines = [...screen];
  return {
    lines,
    steps: [{ added: lines, overlap: 0, gap: false, moved: true }],
    gaps: 0,
    previous: lines,
  };
}

/**
 * Append one screen to the page, keeping only what the page does not have.
 *
 * A screen is joined by dropping the lines the previous screen already showed.
 * That holds because the same text renders the same way on both reads; it is
 * also why the overlap has to exist — with none, the two screens cannot be
 * ordered against each other at all, and the reply says so.
 */
export function appendPage(page: PageText, screen: readonly PageLine[]): PageText {
  const before = new Map(page.previous.map((line) => [line.text, line.y] as const));
  const added = screen.filter((line) => !before.has(line.text));
  const overlap = screen.length - added.length;
  const gap = page.previous.length > 0 && screen.length > 0 && overlap === 0;
  const moved = screen.some((line) => {
    const previousY = before.get(line.text);
    return previousY !== undefined && previousY - line.y >= MOVED_MIN_PT;
  });
  return {
    lines: [...page.lines, ...added],
    steps: [...page.steps, { added, overlap, gap, moved }],
    gaps: page.gaps + (gap ? 1 : 0),
    previous: [...screen],
  };
}
