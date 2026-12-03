/**
 * Reply text helpers: bounding what the model sees, and turning an engine
 * failure into the message the model reads. Hints are folded into the message
 * because the tool pipeline shows only the message to the model.
 */

import { EngineError, isEngineError, hintFor } from '../engine/errors.js';
import { describeError } from '../engine/result.js';

/** Longest upstream text kept before the surface block. */
export const REPLY_LIMIT = 4000;

/**
 * Longest page kept when the caller asked a read to scroll through it.
 *
 * A screen read is a glance and gets `REPLY_LIMIT`; a page read is the whole
 * point of the call, so it gets enough room for an article. It stays bounded —
 * an unbounded read would crowd out everything the model needs to say about it —
 * and the note says how to continue when it is cut.
 */
export const READ_LIMIT = 12_000;

/** Bound a text and say how much was dropped, so the model can ask for a query instead. */
export function boundText(text: string, limit = REPLY_LIMIT): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  const dropped = trimmed.length - limit;
  return `${trimmed.slice(0, limit)}\n[…truncated ${dropped} characters; narrow the call (for example with \`query\`) instead of assuming.]`;
}

/**
 * Bound a page read.
 *
 * The same trimming as `boundText`, with a continuation hint that fits a page:
 * a page read already scrolled the screen, so the useful next move is to keep
 * only the topic (`query`) or to scroll to the part that matters and read again
 * — not to repeat the whole walk.
 */
export function boundRead(text: string, limit = READ_LIMIT): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  const dropped = trimmed.length - limit;
  return `${trimmed.slice(0, limit)}\n[…truncated ${dropped} characters of the page; keep one topic with \`query\`, or \`iphone_scroll_to\` the part you need and read again.]`;
}

/**
 * The error a tool body throws. Engine errors keep their code and gain their
 * hint in the visible message; anything else keeps its own text.
 */
export function toModelError(error: unknown): EngineError {
  if (isEngineError(error)) {
    if (error.hint === undefined || error.message.includes(error.hint)) return error;
    return new EngineError(error.code, `${error.message}\n\n${error.hint}`, {
      ...(error.hint === undefined ? {} : { hint: error.hint }),
      ...(error.detail === undefined ? {} : { detail: error.detail }),
    });
  }
  const text = describeError(error);
  const hint = hintFor(text);
  return new EngineError('upstream', text, hint === undefined ? {} : { hint });
}

/** Join non-empty sections with a blank line. */
export function joinSections(...sections: (string | undefined)[]): string {
  return sections
    .filter((part): part is string => part !== undefined && part.trim() !== '')
    .join('\n\n');
}
