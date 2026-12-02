/**
 * Finding the control a label names.
 *
 * iOS draws an app's name *below* its icon, and a folder's name below the
 * folder, and a Spotlight suggestion's name below the suggestion. The name is
 * not the control: a tap on it matches the text exactly, reports success, and
 * changes nothing. That is the single most expensive trap in the whole surface,
 * because "matched via exact" reads as "the tap landed" and the model keeps
 * going — a measured acceptance run spent four calls getting into WeChat this
 * way, after a Chinese app name failed the paste path.
 *
 * The engine measures the same gap for the icon rows it recognises; the offset
 * here is that measurement, applied by the plugin when a tap has provably done
 * nothing.
 */

import { parseElements } from './surface.js';

/** How far above a label its control is drawn. */
export const LABEL_TO_CONTROL_PT = 30;

/** How many short labels sharing a row mark that row as a row of controls. */
export const ICON_ROW_MIN_LABELS = 3;

/** Longest text still plausibly a control's name rather than a sentence. */
export const CONTROL_LABEL_MAX_CHARS = 12;

/** How far apart two labels may sit and still be on one row. */
export const ROW_TOLERANCE_PT = 8;

/** Below this the point would land in the status bar, not on a control. */
export const MIN_CONTROL_Y_PT = 40;

/** One named control's tap point. */
export interface ControlPoint {
  readonly x: number;
  readonly y: number;
}

/** Whether a text is shaped like a control's name. */
function looksLikeLabel(text: string): boolean {
  const label = text.trim();
  if (label === '' || label.length > CONTROL_LABEL_MAX_CHARS) return false;
  return !/\s/.test(label);
}

/**
 * The label a tap by text was aiming at, when the text could be a control name.
 *
 * A tap given a point (`x`/`y`) names nothing, a long sentence is a menu item or
 * a line of a document, and a label with spaces is usually a name iOS shows in
 * more than one word — none of them have a control drawn above them.
 */
export function tappedLabel(args: Record<string, unknown>): string | undefined {
  if (args['x'] !== undefined || args['y'] !== undefined) return undefined;
  const text = args['text'];
  if (typeof text !== 'string') return undefined;
  return looksLikeLabel(text) ? text.trim() : undefined;
}

/** The label a listing holds, and the short names that share its row. */
interface LabelRow {
  readonly own: { readonly text: string; readonly x: number; readonly y: number };
  readonly row: readonly { readonly text: string; readonly x: number; readonly y: number }[];
}

/** Find a label in a listing and the row it sits on, if it is there at all. */
function labelRow(listing: string, label: string): LabelRow | undefined {
  const positioned = parseElements(listing).filter(
    (element): element is { text: string; x: number; y: number } =>
      element.x !== undefined && element.y !== undefined,
  );
  if (positioned.length === 0) return undefined;

  // An exact name first: a prefix match would open "微信读书" for a launch of
  // "微信" whenever the longer name happens to be the first on the screen.
  const own =
    positioned.find((element) => element.text === label) ??
    positioned.find((element) => element.text.startsWith(label));
  if (own === undefined) return undefined;

  const row = positioned.filter(
    (element) => Math.abs(element.y - own.y) <= ROW_TOLERANCE_PT && looksLikeLabel(element.text),
  );
  return { own, row };
}

/**
 * Where to tap for the control that `label` names, or undefined when the listing
 * does not look like a row of controls.
 *
 * The row test is what keeps this honest: a word in a settings list, a paragraph
 * or a menu item shares its row with prose, not with a handful of short names.
 */
export function controlPointFor(listing: string, label: string): ControlPoint | undefined {
  const found = labelRow(listing, label);
  if (found === undefined || found.row.length < ICON_ROW_MIN_LABELS) return undefined;

  const y = found.own.y - LABEL_TO_CONTROL_PT;
  if (y < MIN_CONTROL_Y_PT) return undefined;
  return { x: found.own.x, y };
}

/**
 * The points an app named `label` can be opened from, best first.
 *
 * An app on a Home Screen is drawn above its name, so the icon is the target and
 * the name itself does nothing; a row of icons is what makes that reading safe.
 * A result row in Spotlight, or an app in a list, is the opposite: the row is the
 * control and the name is inside it, and a tap on the name opens it. A launch
 * recovery does not know which of the two it is looking at, so it tries the point
 * the row suggests first and the other one after a miss.
 */
export function tapPointsFor(listing: string, label: string): ControlPoint[] {
  const found = labelRow(listing, label);
  if (found === undefined) return [];
  const above = { x: found.own.x, y: found.own.y - LABEL_TO_CONTROL_PT };
  const own = { x: found.own.x, y: found.own.y };
  const ordered = found.row.length >= ICON_ROW_MIN_LABELS ? [above, own] : [own, above];
  return ordered.filter((point) => point.y >= MIN_CONTROL_Y_PT);
}
