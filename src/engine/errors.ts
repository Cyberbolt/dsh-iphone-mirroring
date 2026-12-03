/**
 * Engine failures. Every error the plugin hands to the model carries an action:
 * the message states what failed, `hint` states what the user (or the model)
 * can do about it. Upstream text is never swallowed, only annotated.
 */

import { missingEngineHint } from './bin.js';

export type EngineErrorCode =
  | 'binary-missing'
  | 'binary-unusable'
  | 'start-failed'
  | 'handshake-failed'
  | 'crashed'
  | 'timeout'
  | 'aborted'
  | 'protocol'
  | 'tool-not-found'
  | 'param-unsupported'
  | 'target-mismatch'
  | 'upstream'
  | 'closed'
  | 'cooling-down';

export interface EngineErrorOptions {
  readonly hint?: string;
  readonly detail?: string;
  readonly cause?: unknown;
}

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  readonly hint: string | undefined;
  readonly detail: string | undefined;

  constructor(code: EngineErrorCode, message: string, options: EngineErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'EngineError';
    this.code = code;
    this.hint = options.hint;
    this.detail = options.detail;
  }
}

export function isEngineError(error: unknown): error is EngineError {
  return error instanceof EngineError;
}

export function abortedError(message = 'The call was cancelled.'): EngineError {
  return new EngineError('aborted', message, {
    hint: 'Cancellation was requested. Nothing more was sent to the phone.',
  });
}

export function timeoutError(what: string, timeoutMs: number): EngineError {
  return new EngineError('timeout', `${what} did not answer within ${timeoutMs} ms.`, {
    hint: 'The engine is restarted after a timeout so a half-sent action cannot be repeated. Call again, or raise `timeoutMs` in the plugin config for a slow task.',
  });
}

/**
 * Map text the upstream engine is known to produce onto the action a user can
 * take. Matching is deliberately narrow: a wrong hint is worse than none.
 */
export function hintFor(text: string): string | undefined {
  const value = text.toLowerCase();
  if (value.includes('another process runs')) {
    return 'Another mirroir client is running (for example a `mcp-mirroir` row or a second DeepSeek Harness window). A client that runs a *different* engine copy does not share this lock, so check the plugin panel too: both can drive this phone, so keep one writer.';
  }
  if (/iphone.{0,20}(paused|in use|ended)|因iphone被使用|锁定iphone/i.test(text)) {
    return 'iPhone Mirroring is paused because the phone is being used or is locked. Keep the iPhone locked and idle, then retry once.';
  }
  if (/screen recording|accessibility|not permitted|operation not permitted|tcc/i.test(text)) {
    return "macOS permission is missing. Run the plugin panel's health checks, then grant Screen Recording / Accessibility to the app that runs the engine (DeepSeek Harness, including when it runs the bundled copy).";
  }
  if (/permissions\.json|not enabled in the allow list/i.test(text)) {
    return 'The installed mirroir-mcp hides that tool. Add it to `allow` in ~/.mirroir-mcp/permissions.json, or use an iphone_* tool that is already allowed.';
  }
  if (
    /pasted with cmd\+v|cmd\+v paste failed|could not read the screen before pasting/i.test(value)
  ) {
    return 'The paste did not reach the field. Two causes cover it: the phone had not received the Mac clipboard yet (retry once — a second attempt usually lands), or iOS is showing its paste-permission prompt ("Allow Paste" / "允许粘贴"), which blocks the paste until it is answered. Read the screen: with the prompt showing, tap its allow button (never the deny one); with no prompt, retry once. If it keeps failing, check Handoff on both devices (Bluetooth, Wi-Fi, same iCloud account).';
  }
  if (/unknown tool/i.test(value)) {
    return 'That upstream tool does not exist in this mirroir version. Call `iphone_status` with `deep: true`, or use a name listed by the installed engine.';
  }
  if (/no (element|match)|did not find|nothing (was )?found/i.test(value)) {
    return 'Nothing on screen matched. Read the screen with `iphone_screen` and tap what is actually there instead of guessing.';
  }
  if (/not installed|command not found|enoent/i.test(value)) {
    return `The engine (or something it needs) is not installed. ${missingEngineHint()}`;
  }
  return undefined;
}
