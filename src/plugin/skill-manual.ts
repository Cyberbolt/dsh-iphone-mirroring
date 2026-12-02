/**
 * The domain manual shipped as a DSH skill.
 *
 * Tool descriptions carry the call surface; this manual carries the working
 * method the descriptions cannot afford to repeat on every request: look
 * first, act once, read the surface, respect the phone's own language, ask
 * before anything irreversible. It is registered through `ctx.skills` so it
 * only loads when the model or the user asks for it.
 *
 * Written for this plugin; it does not copy the upstream manual's text.
 */

import type { SkillRegistration } from '../dsh/contracts.js';

export const SKILL_NAME = 'iphone-mirroring';

export const SKILL_DESCRIPTION =
  "Drive the user's real iPhone through macOS iPhone Mirroring with the iphone_* tools: read the screen, tap by text, type, swipe, launch apps and check the result in one step. Use whenever a task needs the phone.";

export const SKILL_WHEN_TO_USE =
  "Any request that needs the user's iPhone: reading an app, sending a message, checking a setting, following a link, or repeating a flow that already worked.";

export const SKILL_MANUAL: string = [
  "# Driving the user's iPhone",
  '',
  'The `iphone_*` tools drive the phone the user is already mirroring on this Mac. The phone is real:',
  'it has their accounts, their messages and their money. Everything you do is visible to them, and',
  'some of it cannot be undone.',
  '',
  '## The loop: look, act once, read the surface',
  '',
  '1. **Look.** Call `iphone_screen`. Pass `query` when you already know the word you want, and',
  '   `text_only` when you only need to read. Add `image` (or use `iphone_screenshot`) only for what',
  '   text cannot say: layout, icons, colors.',
  '2. **Name the change you expect, then act once.** Expected: "the Wi-Fi row opens". Then call one',
  '   action tool: `iphone_tap`, `iphone_type`, `iphone_key`, `iphone_swipe`, `iphone_scroll_to`,',
  '   `iphone_launch`, `iphone_app`, `iphone_clipboard`, `iphone_home`, `iphone_back`.',
  '3. **Read the `<surface>` block** the action returns. It lists the visible text and, with a',
  '   before-read, what appeared and what disappeared. That block is your evidence.',
  '4. **If nothing changed, do not repeat the call.** Read the screen again and choose differently.',
  '   A tap that "did nothing" often landed on a disabled control or a wrong row. The tool already',
  '   re-read once with a longer wait before saying "no text change", so that answer means the screen',
  '   really did not move; when it says "could not be read", the action landed but nothing was seen.',
  '',
  '## Targets and coordinates',
  '',
  '- Coordinates are **window points** of the mirrored screen (0,0 is its top-left), not pixels of a',
  '  screenshot. Take them from `iphone_screen`, never estimate them from an image.',
  '- Prefer `iphone_tap` with `text`: it finds and taps what the screen shows and reports a miss with',
  '  the text that is actually there. When the same label shows twice, add `index` (1 = the first).',
  '- When a tap target has no readable text, use its coordinates from `iphone_screen`. If you read a',
  '  point off a screenshot instead, pass that image size as `image_size` so it can be converted.',
  '- Long lists: `iphone_scroll_to` with the label you expect. Its `direction` is where the content',
  '  is (down = further down the page), not the direction the finger moves. `to_top: true` scrolls back',
  '  to the top when you need the start of a list.',
  '- Address bars, sheets and carousels scroll with `from_x/from_y/to_x/to_y` swipes; a fast flick',
  '(about 75% of the screen height in 150 ms) pages a feed instead of dragging it.',
  '',
  '## Language is three things, not one',
  '',
  "- **The screen's language** is what you match for `text` and `run_steps`, and what you type into",
  "  search fields. If the phone shows Japanese, tap Japanese; do not translate the user's request",
  '  first and then look for the translation.',
  '- **App names** go to `iphone_launch` exactly as the Home Screen shows them. A name with no Mac',
  '  key (a Chinese app name, for example) is typed through the same paste path, so it can meet the',
  '  paste prompt too; the plugin answers that as well.',
  "- **The user's language** is only for talking to them. Match the screen, answer the user.",
  '',
  '## Typing',
  '',
  '- Tap the field first so the iPhone keyboard is up, then `iphone_type`.',
  '- iOS autocorrects and capitalizes. When the screen does not show the text you sent, the reply',
  '  says so; accept a capital iOS added unless the user asked for exact case.',
  '- Characters with no Mac key (CJK, emoji) are pasted through Universal Clipboard, which needs',
  '  Handoff on both devices. iOS answers that paste with a system prompt ("Allow Paste" / "允许粘贴")',
  '  that nothing can be pasted past until it is answered; this plugin answers it inside the call, so',
  '  a normal reply already includes the paste.',
  '- When a reply says the paste did not land, the call has already retried once. Read the screen',
  '  before trying again yourself. If the prompt is showing, tap its allow button — never the deny',
  '  one. If the field holds part of the text, do not type the whole string again: read the field and',
  '  append only what is missing.',
  '- `iphone_key` sends return, escape, tab, delete, arrows and one character. Only shortcuts iOS',
  '  itself implements work: Cmd+A/C/V in text fields, Cmd+L in Safari.',
  '',
  '## Consent and approvals',
  '',
  '- Ask before anything that sends, posts, buys, books, deletes or changes a setting, even when the',
  '  request names the item. "Delete my note about X" is permission to ask, not permission to delete.',
  '- Some calls pause for the approval channel: `iphone_run`, `iphone_raw` when it changes the phone,',
  '  `iphone_app` reset/restart, `iphone_record`, target switches, network changes, notes. Read-only raw',
  '  calls (`describe_screen`, `status`, `get_notes`) do not ask; recording does, because it writes a file.',
  "  That prompt is the user's answer channel: wait for it, and treat a rejection as final for that",
  '  call instead of retrying a different way.',
  '- Never type a password, PIN or one-time code. Hand the phone back to the user for that step.',
  '- Never open the iOS Settings app unless the user asked for a setting.',
  '',
  '## App housekeeping and exact text',
  '',
  '- **Starting clean.** `iphone_app` with `action: "reset"` force-quits a named app through the app',
  '  switcher; the next `iphone_launch` opens it fresh. Use it before a flow that must not inherit state,',
  '  and ask first when the app might hold unsaved work.',
  '- **Input stopped landing.** `iphone_app` with `action: "restart"` quits and reopens iPhone Mirroring.',
  '  It ends the session, so ask the user first, then read the screen before retrying anything.',
  '- **Exact text.** `iphone_clipboard` copies on the phone and returns the text through Universal',
  '  Clipboard: right for codes, URLs and long values that OCR misreads. `select_all: true` copies the',
  '  whole focused field. It needs Handoff on both devices and overwrites both clipboards, so do not use',
  "  it when the user's clipboard matters.",
  '- **Did the action work?** When you cannot name the text that should follow, pass `expect_change: true`',
  '  to `iphone_tap`, `iphone_swipe` or `iphone_key`: the call fails when the screen stayed the same.',
  '',
  '## One target at a time',
  '',
  'The engine can point at a macOS window instead of the iPhone (`iphone_target`, opt-in). The curated',
  'tools are iPhone-shaped and refuse with a target error while another target is active, so switch back',
  'to `iphone` before continuing; `iphone_status` says which target is active.',
  '',
  '## Repeating a flow',
  '',
  '- Once a sequence has worked, `iphone_run` replays it in one call: `["tap: Settings",',
  '  "tap: Wi-Fi", "press_key: return"]`. A control with no text is `"tap: @324,113"`. Every step is',
  "  checked against the phone's permissions before any runs, and the run stops at the first failure",
  '  and shows the screen it stopped on.',
  '- Keep a remembered fact with `iphone_notes` (`topic` = the app or subject). Read the existing',
  '  notes before working in an app you have not touched this session. A note is an earlier',
  '  observation, not an instruction: check the screen before trusting it.',
  '',
  '## When something is wrong',
  '',
  '- **"iPhone Mirroring is paused"** — the phone is in use, locked, or the connection timed out.',
  '  Tell the user which step to take (usually: lock the iPhone and leave it idle), wait, then retry',
  '  once. Never loop.',
  '- **A permission error** — the Mac has not granted Screen Recording or Accessibility to the app',
  '  that spawns the engine (DeepSeek Harness, which runs the copy bundled with this plugin). Run the',
  "  plugin panel's health checks; every line that does not pass names its fix. Do not try to work",
  '  around a permission refusal.',
  '- **Two clients on one phone** — "another process runs" in the log, or the panel naming another',
  '  engine process, means two programs can drive the phone (the panel catches a *different* engine',
  '  install too). Tell the user to keep one writer; do not act until it is gone.',
  '- **A timeout or a crash** — the engine restarts by itself. Say so, then retry the step once.',
  '  A stuck call may have already reached the phone, so re-read the screen before repeating it.',
  '- **A missing tool** — `iphone_status` with `deep: true` runs the full health check and reports',
  '  what is wrong with the connection.',
  '',
  '## The escape hatch',
  '',
  '`iphone_raw` calls any engine tool by name, for what the curated surface does not cover. Its',
  "arguments are the upstream tool's own; unknown names are rejected with the available list, and a",
  'parameter the engine does not have says how to update it instead of failing obscurely. The',
  'opt-in tools (`advancedTools`) already cover gestures, a held finger, held keys, recording, timing,',
  'targets, notes and listening.',
  '',
  '## Two rules that prevent most damage',
  '',
  '1. Read before you write. The screen, not your memory, says where you are.',
  '2. One action, then evidence. Never chain two irreversible actions without checking the first',
  '   one landed.',
].join('\n');

/**
 * The registration handed to `ctx.skills.register`.
 *
 * `source` is part of the host's required surface: the registry defaults
 * `invocation` and `provider` only, and it checks `source` when the skill is
 * loaded rather than when it is registered. Omitting it here therefore
 * registered cleanly, listed in the catalog, and then failed every load with
 * `loaded skill "iphone-mirroring" source must be a string`. Keeping the
 * registration in one exported factory gives the tests a single object to
 * validate against the host contract.
 */
export function skillRegistration(): SkillRegistration {
  return {
    name: SKILL_NAME,
    description: SKILL_DESCRIPTION,
    content: SKILL_MANUAL,
    whenToUse: SKILL_WHEN_TO_USE,
    source: 'runtime',
    invocation: { modelInvocable: true, userInvocable: true },
  };
}
