/**
 * The iPhone's paste-permission prompt.
 *
 * When the Mac's pasteboard is pasted into an iOS app (Universal Clipboard, or
 * the engine's Cmd+V for text with no Mac key), iOS covers the app with a
 * system alert — `"App" wants to paste from "Mac"` with an allow and a deny
 * button — and the paste does not happen until someone answers it. Nothing in
 * the engine knows about that alert: `type_text` pastes, polls the screen for
 * the pasted run, and reports a failure whose explanation blames Universal
 * Clipboard and Handoff. A model that only sees that error concludes the phone
 * cannot paste non-Latin text at all.
 *
 * This module recognises the alert from a `describe_screen` listing so the
 * plugin can answer it. Matching is deliberately conservative:
 *
 * - the allow button must match a known label **whole** (never a fragment, so
 *   `不允许粘贴` is not read as `允许粘贴`);
 * - the same screen must corroborate it with a deny button or a title fragment,
 *   so an unrelated permission alert is never answered;
 * - a deny label is only ever evidence, never a tap target.
 *
 * A phone in a language this table does not know falls back to reporting the
 * prompt instead of guessing.
 */

import { parseElements } from './surface.js';

/** Whole labels of the alert's allow button, in the languages this plugin knows. */
const ALLOW_LABELS: readonly string[] = [
  '允许粘贴', // zh-Hans
  '允許貼上', // zh-Hant
  'Allow Paste', // en
  'ペーストを許可', // ja
  '붙여넣기 허용', // ko
  'Autoriser le collage', // fr
  'Einfügen erlauben', // de
  'Permitir pegar', // es
];

/** Whole labels of the deny button. Used as corroboration only; never tapped. */
const DENY_LABELS: readonly string[] = [
  '不允许粘贴',
  '不允許貼上',
  "Don't Allow",
  'Do Not Allow',
  '許可しない',
  '허용 안 함',
  'Ne pas autoriser',
  'Nicht erlauben',
  'No permitir',
];

/** Fragments of the alert's title/message ("… wants to paste from …"). */
const TITLE_FRAGMENT = /粘贴|貼上|paste|coller|einfügen|pegar|ペースト|붙여넣/iu;

/** One recognised paste-permission prompt. */
export interface PastePrompt {
  /** The allow button's label exactly as the screen shows it. */
  readonly allow: string;
  /** The deny button's label, when the same screen shows one. */
  readonly deny: string | undefined;
  /** The allow button's tap point, when the listing carried coordinates. */
  readonly point: { readonly x: number; readonly y: number } | undefined;
}

/** Whether the text contains a pictograph the engine can never OCR-verify. */
export function isPictographic(value: string): boolean {
  return /\p{Extended_Pictographic}/u.test(value);
}

/**
 * Strip what OCR adds around a label (stray quotes, trailing punctuation,
 * collapsed whitespace) without changing the label itself.
 */
function clean(value: string): string {
  return value
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^["“”'‘’「」『』]+/u, '')
    .replace(/["“”'‘’「」『』。.,，!！?？:：]+$/u, '')
    .trim();
}

function isLabel(text: string, labels: readonly string[]): boolean {
  const value = clean(text).toLowerCase();
  if (value === '') return false;
  return labels.some((label) => label.toLowerCase() === value);
}

/**
 * Find the paste-permission prompt in one screen listing, or `undefined`.
 *
 * Coordinates are optional: a `text_only` listing still identifies the prompt,
 * and the caller falls back to tapping by text.
 */
export function findPastePrompt(listing: string): PastePrompt | undefined {
  const elements = parseElements(listing);
  const allow = elements.find((element) => isLabel(element.text, ALLOW_LABELS));
  if (allow === undefined) return undefined;
  const deny = elements.find((element) => isLabel(element.text, DENY_LABELS));
  const titled = elements.some(
    (element) => element !== allow && TITLE_FRAGMENT.test(clean(element.text)),
  );
  // One button alone is not enough evidence: every iOS permission alert has a
  // pair, and the paste one names the paste in its title or deny label.
  if (deny === undefined && !titled) return undefined;
  return {
    allow: allow.text,
    deny: deny?.text,
    point: allow.x === undefined || allow.y === undefined ? undefined : { x: allow.x, y: allow.y },
  };
}

/** Whether this call can put Mac pasteboard content on the phone. */
export function mayTriggerPaste(specName: string, args: Record<string, unknown>): boolean {
  switch (specName) {
    case 'iphone_type':
      return true;
    case 'iphone_launch':
      return typeof args['app'] === 'string' && args['app'].trim() !== '';
    case 'iphone_run':
      return stepsMayPaste(args['steps']);
    case 'iphone_raw':
      return args['tool'] === 'type_text' || args['tool'] === 'run_steps';
    case 'iphone_key':
      return isPasteChord(args);
    default:
      return false;
  }
}

/** Whether `run_steps` carries a `type:` step, the grammar's paste path. */
function stepsMayPaste(steps: unknown): boolean {
  if (!Array.isArray(steps)) return false;
  return steps.some((step) => typeof step === 'string' && /type:/iu.test(step));
}

/** Whether the call is Cmd+V, the chord that makes iOS ask for permission. */
function isPasteChord(args: Record<string, unknown>): boolean {
  const key = typeof args['key'] === 'string' ? args['key'].trim().toLowerCase() : '';
  if (key !== 'v') return false;
  const modifiers = Array.isArray(args['modifiers']) ? args['modifiers'] : [];
  return modifiers.some(
    (modifier) => typeof modifier === 'string' && modifier.toLowerCase() === 'command',
  );
}

/** How much of the expected text the screen now shows. */
export type TextPresence = 'full' | 'partial' | 'none';

/**
 * Compare text against screen elements, ignoring the whitespace OCR inserts.
 *
 * OCR splits CJK runs across elements, so the whole field is compared both as
 * one joined string and element by element. `partial` means at least two
 * leading characters landed — enough to know the paste started, not enough to
 * claim it finished.
 */
export function textAppears(target: string, elements: readonly string[]): TextPresence {
  const want = squash(target);
  if (want === '') return 'none';
  if (squash(elements.join('')).includes(want)) return 'full';
  const threshold = Math.min(2, want.length);
  let best = 0;
  for (const element of elements) {
    const seen = squash(element);
    if (seen.includes(want)) return 'full';
    best = Math.max(best, commonPrefix(seen, want));
  }
  return best >= threshold ? 'partial' : 'none';
}

/** Length of the longest common prefix of two strings. */
function commonPrefix(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return index;
}

function squash(value: string): string {
  return value.replace(/\s+/gu, '').toLowerCase();
}

/** Note for a call whose prompt was answered and whose paste then landed. */
export const CONSENT_LANDED =
  'The iPhone asked for paste permission; this call tapped the allow button and the paste landed.';

/**
 * Note for a launch finished from the result an answered paste produced.
 *
 * Answering the prompt only lets the paste through: the text lands in Spotlight
 * and the results appear, but nothing opens the app. The engine has already
 * reported its version of the call by then, so the plugin taps the result — which
 * is the launch the caller asked for.
 */
export const LAUNCH_FINISHED =
  'The prompt only let the paste through and the app was still on the search screen, so this call tapped the result and the screen changed.';

/** Note for a call whose prompt was answered but only part of the text arrived. */
export const CONSENT_PARTIAL =
  'The iPhone asked for paste permission; this call tapped the allow button and the field now shows part of the text. Read the field before relying on it.';

/** Note for a call whose paste cannot be verified because of emoji/pictographs. */
export const CONSENT_UNVERIFIABLE =
  'The iPhone asked for paste permission; this call tapped the allow button. The text contains emoji or pictographs, which OCR cannot read back, so check the screen before relying on it.';

/** Note for a call that answered the prompt but saw no evidence of the paste. */
export const CONSENT_UNSEEN =
  'The iPhone asked for paste permission and this call tapped the allow button, but the screen does not show the pasted text.';

/**
 * Note for a call that answered the prompt but cannot verify the outcome: the
 * action had no target text and no before-read to compare against.
 */
export const CONSENT_UNVERIFIED =
  'The iPhone asked for paste permission; this call tapped the allow button. Read the surface below before relying on the result.';

/**
 * Note for a run that stopped on the step that pasted text. Replaying the whole
 * run would redo the steps before it, so the run reports instead.
 */
export const RUN_STOPPED =
  'The run stopped at the step that pasted text. This call answered the paste prompt; continue from the next step instead of replaying the whole run.';

/**
 * Note for a call whose paste did not land and was retried once. The engine's
 * first paste after a clipboard write sometimes misses (the phone has not
 * received the text yet); the second attempt usually lands.
 */
export const PASTE_RETRY = 'The first paste did not land; this call retried the typing.';

/**
 * Note for a paste the engine could not verify but the screen clearly shows.
 * The engine confirms by OCR, and its own read can miss text that did land.
 */
export const PASTE_SEEN = 'The engine could not verify the paste, but the screen shows the text.';

/** Note for a field holding only part of the text; retyping would duplicate it. */
export const PASTE_PARTIAL_SEEN =
  'The field shows part of the text. Read it before retyping, so the rest is not duplicated.';

/**
 * Note for a URL the plugin opened after the engine could not.
 *
 * `open_url` launches Safari through Spotlight before it touches the address bar,
 * and that lookup asks for the app by the English name "Safari". An iPhone that
 * draws "Safari浏览器" answers with nothing, so the URL is never typed. The plugin
 * opens the browser, selects the address bar with Cmd+L, types the URL and
 * presses Return.
 */
export const OPENED_URL_BY_HAND =
  'Opening a URL makes the engine launch Safari through Spotlight first, and this iPhone lists the app as "Safari浏览器", so that lookup failed before the URL was typed. This call opened Safari itself, typed the URL, pressed Return, and the screen changed.';

/**
 * Note for a URL whose navigation could not be confirmed.
 *
 * The plugin typed the URL and pressed Return, and the screen changed — but the
 * page's own address is nowhere on it, so "changed" is not evidence that the page
 * loaded. Measured: a call reported the URL opened while the phone was on the App
 * Store's Safari page.
 */
export const URL_UNCONFIRMED =
  'This call tried to open the browser and type the URL, but nothing on the screen carries the page address, so the navigation is unconfirmed. Read the screen before typing again — and if it is still the search results, open the browser from its own icon first.';

/** Note for a call that found the prompt but was configured not to answer it. */
export function consentUnanswered(prompt: PastePrompt): string {
  return `The iPhone is showing its paste-permission prompt ("${prompt.allow}"). Nothing can be pasted until it is answered.`;
}
