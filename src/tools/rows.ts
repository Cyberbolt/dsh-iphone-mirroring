/**
 * The lines a screen shares.
 *
 * A list or an inbox draws several things on one line: an account's name on the
 * left, the time it was received on the right, both at the same `y`. A plain
 * element listing loses that: the name and the time arrive as two entries among
 * forty, and which card the time belongs to is no longer visible. A measured
 * acceptance run spent a screenshot on exactly this — "2 hours ago" read as
 * belonging to the wrong account.
 *
 * So a read that finds lines sharing a row says so, beside the listing rather
 * than instead of it: the points stay where they are for taps, and the rows say
 * what belongs with what.
 *
 * Two measured details decide whether this block is trustworthy:
 *
 * - Rows are clustered by distance, not by `floor(y / 8)`. A name at y=173 and
 *   its time at y=170 are one line, but they rounded into different buckets and
 *   the pair was dropped — five real pairs on one WeChat screen, measured.
 * - The same text may appear on several lines ("14:31" twice in a chat list), so
 *   the listing has to be read without its usual per-text dedupe.
 */

import { parseElements } from './surface.js';

/** How far apart two elements may sit and still be one line of the screen. */
const ROW_TOLERANCE_PT = 8;

/**
 * Above this a line belongs to the status bar or the app's own chrome.
 *
 * The clock, the battery and the signal share a row for the same reason a card's
 * name and its time do; reporting them would be the one row nobody asked about.
 */
export const CHROME_MAX_Y_PT = 110;

/**
 * Below this is content, above it is the tab bar.
 *
 * A tab bar is a row of evenly spaced names, which looks exactly like a grid row
 * and would otherwise suppress a list page's block: the measured chat list ends
 * with 微信 · 通讯录 · 发现 · 我 at y=699.
 */
const TAB_BAR_MIN_Y_PT = 660;

/** The engine announces a tab bar it detected; its row is chrome, not content. */
const TAB_BAR_HINT_RE = /^-\s*Tab bar:/m;

/** Most rows worth reporting; a screen has a handful, a page has none. */
const MAX_ROWS = 12;

/**
 * How alike the gaps of a grid row have to be, and how many such rows make a
 * screen a grid rather than a list.
 *
 * A Home Screen draws apps on a line at an even pitch; the things on that line
 * are neighbours, not one item's parts, so there is no line to keep together.
 */
const GRID_GAP_TOLERANCE = 0.2;
const GRID_MIN_PARTS = 3;
const GRID_MIN_ROWS = 2;
/** Below this, two parts are words of one label, not the ends of a line. */
const MIN_GRID_GAP_PT = 20;

/** One line of the screen, as the read found it. */
export interface ScreenRow {
  /** The row's `y`, in window points: the mean of the texts that make it up. */
  readonly y: number;
  /** Everything on that line, left to right. */
  readonly parts: readonly string[];
}

/** An element with the point the listing carried. */
interface Positioned {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

/** One line while it is being built: where its elements sit, and how far up. */
interface GrowingRow {
  /** The `y` the row started at; later elements join while they are near it. */
  readonly top: number;
  readonly ys: number[];
  readonly parts: { readonly text: string; readonly x: number }[];
}

/** Group elements into the lines of the screen. */
function clusterRows(
  positioned: readonly Positioned[],
): { y: number; parts: GrowingRow['parts'] }[] {
  const rows: GrowingRow[] = [];
  for (const element of [...positioned].sort((a, b) => a.y - b.y)) {
    const row = rows[rows.length - 1];
    if (row !== undefined && element.y - row.top <= ROW_TOLERANCE_PT) {
      row.ys.push(element.y);
      row.parts.push({ text: element.text, x: element.x });
    } else {
      rows.push({ top: element.y, ys: [element.y], parts: [{ text: element.text, x: element.x }] });
    }
  }
  return rows.map((row) => ({
    y: Math.round(row.ys.reduce((sum, y) => sum + y, 0) / row.ys.length),
    parts: row.parts,
  }));
}

/** The gaps between a row's parts, left to right. */
function gapsOf(parts: readonly { readonly x: number }[]): number[] {
  const xs = [...parts].sort((a, b) => a.x - b.x).map((part) => part.x);
  const gaps: number[] = [];
  for (let index = 1; index < xs.length; index += 1) {
    gaps.push((xs[index] ?? 0) - (xs[index - 1] ?? 0));
  }
  return gaps;
}

/**
 * Whether a row is one slot of a grid: three or more parts, evenly spaced.
 *
 * The points are what makes this decidable — a list gives a label and a value at
 * the two ends of a line, and a grid gives its slots at the same pitch.
 */
function isGridRow(parts: readonly { readonly x: number }[]): boolean {
  if (parts.length < GRID_MIN_PARTS) return false;
  const gaps = gapsOf(parts);
  const pitch = gaps[0];
  if (pitch === undefined || pitch < MIN_GRID_GAP_PT) return false;
  return gaps.every((gap) => Math.abs(gap - pitch) <= pitch * GRID_GAP_TOLERANCE);
}

/**
 * The rows that hold more than one thing, top to bottom.
 *
 * A row of one is not a row worth reporting — it is just an element, and the
 * listing already says where it is. Rows of a grid (a row of apps, a row of tabs)
 * are dropped for the same reason: their slots are neighbours, not one item's
 * parts. A screen that is mostly grid — a Home Screen — reports nothing at all,
 * since the only rows left there are OCR fragments of icons.
 */
export function sharedRows(listing: string): ScreenRow[] {
  const positioned = parseElements(listing, { unique: false }).filter(
    (element): element is Positioned =>
      element.x !== undefined && element.y !== undefined && element.y >= CHROME_MAX_Y_PT,
  );
  const rows = clusterRows(positioned).filter((row) => row.parts.length > 1);
  // The tab bar is chrome: it is a grid row by geometry, so it must not count
  // toward "this screen is a grid".
  const grid = rows.filter((row) => row.y < TAB_BAR_MIN_Y_PT && isGridRow(row.parts));
  if (grid.length >= GRID_MIN_ROWS) return [];
  const kept = rows.filter((row) => !isGridRow(row.parts)).sort((a, b) => a.y - b.y);
  // The engine announces a tab bar it detected, and it is the bottom row of the
  // band: its names are sections, not labels with a time beside them.
  const last = kept[kept.length - 1];
  const withoutTabBar =
    TAB_BAR_HINT_RE.test(listing) && last !== undefined && last.y >= TAB_BAR_MIN_Y_PT
      ? kept.slice(0, -1)
      : kept;
  return withoutTabBar.slice(0, MAX_ROWS).map((row) => ({
    y: row.y,
    parts: [...row.parts].sort((a, b) => a.x - b.x).map((part) => part.text),
  }));
}

/**
 * Render the shared rows as a block to put under a listing, or undefined when
 * the screen has nothing on one line (an article, a dialog, a settings list) —
 * or when its lines are a grid, where nothing on one line belongs together.
 */
export function formatSharedRows(listing: string): string | undefined {
  const rows = sharedRows(listing);
  if (rows.length < 2) return undefined;
  const lines = rows.map((row) => `  ${row.y}: ${row.parts.join(' · ')}`);
  return ['Lines that hold more than one thing (y: what is on that line):', ...lines].join('\n');
}
