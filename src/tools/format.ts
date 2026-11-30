/**
 * Reply text helpers: bounding what the model sees, and turning an engine
 * failure into the message the model reads. Hints are folded into the message
 * because the tool pipeline shows only the message to the model.
 */

import { EngineError, isEngineError, hintFor } from '../engine/errors.js';
import { describeError } from '../engine/result.js';

/** Longest upstream text kept before the surface block. */
export const REPLY_LIMIT = 4000;

/** Bound a text and say how much was dropped, so the model can ask for a query instead. */
export function boundText(text: string, limit = REPLY_LIMIT): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  const dropped = trimmed.length - limit;
  return `${trimmed.slice(0, limit)}\n[…truncated ${dropped} characters; narrow the call (for example with \`query\`) instead of assuming.]`;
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
