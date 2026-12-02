<p align="center"><img src="https://raw.githubusercontent.com/Cyberbolt/dsh-iphone-mirroring/main/icon.svg" width="96" height="96" alt="dsh-iphone-mirroring icon: a phone outline"></p>

# dsh-iphone-mirroring

**English** · [简体中文](README.zh.md)

[![DSH 0.2.2-rc.5+](https://img.shields.io/badge/DSH-0.2.2--rc.5%2B-blue)](#install)
[![Apple Silicon](https://img.shields.io/badge/platform-Apple%20Silicon-lightgrey)](#install)
[![license MIT](https://img.shields.io/badge/license-MIT-2ea44f)](LICENSE)
[![engine mirroir-mcp 0.53.0](https://img.shields.io/badge/engine-mirroir--mcp%200.53.0-orange)](THIRD_PARTY_NOTICES.md)

**Let DeepSeek Harness drive your iPhone.**

![](https://raw.githubusercontent.com/Cyberbolt/dsh-iphone-mirroring/main/docs/preview.svg)

**Quick start:** **Plugins → Add plugin** → `dsh-iphone-mirroring` → run the health checks on the
plugin card (they walk you through the two macOS permissions) → tell DSH to work the iPhone.

## Install

Requires an Apple Silicon Mac, macOS 15+, an iPhone Mirroring session that is already connected, and
DSH 0.2.2-rc.5 or newer.

1. Open **Plugins → Add plugin** and install `dsh-iphone-mirroring`.
2. Open the plugin card and run the health checks. When macOS asks, grant **Screen Recording** and
   **Accessibility** to DeepSeek Harness.
3. Tell DSH to work the iPhone.

![The plugin card (Chinese-locale DSH): the engine in use and its protocol, the bundled copy with its digest, and the health checks](https://raw.githubusercontent.com/Cyberbolt/dsh-iphone-mirroring/main/docs/plugin-card.png)

From the command line:

```sh
dsh plugin add dsh-iphone-mirroring --profile <profile>
```

<details>
<summary>Install from a checkout or a tarball</summary>

```sh
pnpm install --ignore-scripts
pnpm pack
dsh plugin add "file:$PWD/dsh-iphone-mirroring-<version>.tgz" --profile <profile>
```

`pnpm pack` runs `prepack`, which builds `dist/` and puts the pinned engine into `vendor/`. A tarball
URL works the same way.

</details>

Uninstall: remove it on the Plugins page and the tools, the skill and the panel route go with it; the
engine child process exits too.

## What you can ask for

- "Order my usual at the coffee shop, pickup at 9."
- "The parcel says delivered — check the photo the courier left at the door."
- "Book the 07:00 train tomorrow, second class, window seat."
- "Find yesterday's beach photo and send it to Sam."
- "Turn on Do Not Disturb until 6, then tell me what I missed."

## A session, start to finish

```text
You: where is my 9:00 order?

iphone_launch(app: "Coffee")
  <surface>
  Screen: 14 elements; new: Menu, Orders, Cart.
  Visible: Menu · Orders · Cart · …
  </surface>

iphone_tap(text: "Orders")
  <surface>
  Screen: 9 elements; new: Preparing, Ready for pickup; gone: Menu, Cart.
  Visible: Orders · Preparing · Ready for pickup · …
  </surface>

iphone_screenshot()
  → PNG attachment the model can look at
```

The `Visible` line is trimmed here; the reply carries it whole. That is the shape: act once, read what
changed, decide — no separate screen read after every tap.

## Tools

| Tool                          | What it does                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------- |
| `iphone_status`               | connection state; `deep: true` runs the full health check, `orientation: true` reports the window |
| `iphone_screen`               | screen text with tap points (`query`, `scroll`, `at`, `settle_ms`, `text_only`, `image`)          |
| `iphone_screenshot`           | the screen as a PNG image (`region`, `scale`)                                                     |
| `iphone_tap`                  | tap text (OCR-matched) or a point; `index` for duplicates, `expect_change`, what changed          |
| `iphone_type`                 | type into the focused field (`clear`, `keyboard_layout`)                                          |
| `iphone_key`                  | return/escape/tab/delete/arrows or one character, with modifiers                                  |
| `iphone_swipe`                | swipe between two window points (`expect`, `expect_change`, `cursor_mode`)                        |
| `iphone_scroll_to`            | scroll until a label shows, or `to_top: true` back to the top                                     |
| `iphone_home` / `iphone_back` | Home Screen / back chevron                                                                        |
| `iphone_launch`               | launch an app by name, or open a URL in Safari                                                    |
| `iphone_app`                  | app switcher, Spotlight, force-quit an app (`reset`), restart mirroring                           |
| `iphone_clipboard`            | exact text off the phone through Universal Clipboard (needs Handoff)                              |
| `iphone_run`                  | replay a multi-step flow in one call                                                              |
| `iphone_raw`                  | escape hatch: any engine tool by name, validated against the installed engine                     |

<details>
<summary>The nine advanced tools</summary>

`iphone_gesture` (long press, double tap, drag, pinch, rotate, shake), `iphone_touch` (a finger held
across calls), `iphone_hold` (keys and mouse drags, held), `iphone_record`, `iphone_measure`,
`iphone_target`, `iphone_notes`, `iphone_listen`, `iphone_network`.

</details>

The plugin also ships an `iphone-mirroring` skill: it teaches the model the working loop — look first,
act once, read the surface, match the language the screen shows — and that this phone is real.

## Configure

The row inserts with default configuration. Override any key under the same `id` in your profile's
`cordis.patch.yml`:

| Key              | Default     | Meaning                                                                        |
| ---------------- | ----------- | ------------------------------------------------------------------------------ |
| `bin`            | —           | your own engine (path or command name), takes precedence over the bundled copy |
| `language`       | `en`        | tool description language: `en` / `zh` (chosen once, at registration)          |
| `surface`        | `delta`     | screen read-back: `delta` / `after` / `none`                                   |
| `screenChars`    | `800`       | cap for the visible-text line                                                  |
| `deltaMax`       | `8`         | cap for added/removed entries                                                  |
| `approvals`      | `sensitive` | `sensitive` / `all` / `none`                                                   |
| `advancedTools`  | `false`     | add the nine advanced tools                                                    |
| `pasteConsent`   | `auto`      | answer the iPhone's paste-permission prompt: `auto` / `off`                    |
| `inputPath`      | `auto`      | how input reaches the phone: `auto` / `window` / `hid` (see below)             |
| `timeoutMs`      | `120000`    | one engine call                                                                |
| `startTimeoutMs` | `20000`     | handshake                                                                      |
| `maxRestarts`    | `3`         | restarts per minute before the engine stops trying                             |

`inputPath` is the one setting with a visible cost. The engine can post input to iPhone Mirroring's
window by a private window-server record — the user's front app stays in front and their pointer never
moves — or send it as HID, the path every macOS delivers, which brings iPhone Mirroring to the front for
the call. Measured on macOS 26.6.1 with engine 0.53.0: the window path lands taps, typing, launching and
Home-Screen paging, but a scroll into a Safari page or a list moves nothing at all, while the same
gesture on HID scrolls it at once. So `auto` keeps the window path and switches the engine to HID for
the calls that scroll (`iphone_swipe` that reports no movement, `iphone_scroll_to`, a `scroll: true`
page read whose first drag moved nothing), then switches back. `hid` starts there and pays the focus
cost on every call; `window` never leaves the window path and loses scrolling. A reply that had to
switch says so.

Unknown keys only warn; an invalid value fails activation with the supported list. Engine lookup order:
`bin` → `MIRROIR_BIN` → `DSH_MIRROIR_BIN` → the bundled copy → `~/.local/bin/mirroir-mcp` → `PATH`.

## How it works

- The bundled engine is `mirroir-mcp` (Swift, Apache-2.0): ScreenCaptureKit for the frame, Vision for
  OCR, the accessibility tree and CGEvent for input. It ships unmodified in `vendor/`, pinned by
  version and digest in `engine.pin.json`, so one install is enough; an explicit `bin` still wins, and
  a broken path fails loudly instead of silently falling back.
- One lazy child process behind a serialized queue (the phone has one focus), cancellation that poisons
  the child rather than replaying a half-sent action, and restarts with backoff.
- Zero runtime dependencies. The read-back algorithm, the approval gate and the panel's trust boundary
  are in [docs/architecture.md](docs/architecture.md).

## Safety

- The phone is real: messages send, orders place, files delete. The skill tells the model to look
  before acting and to ask before anything irreversible, and `approvals` can gate the risky calls on
  top of that.
- Never type a password, PIN or one-time code. No tool stops you; the instructions do.
- The plugin adds no network surface beyond the local DSH web server: the panel route accepts loopback
  requests only and never renders HTML.

## Troubleshooting

Start on the plugin card. It names the engine in use (bundled or yours), runs the health checks with the
fix for each failure, restarts the engine, and warns when another client is driving the phone.

<details>
<summary>The card reports a missing macOS permission</summary>

Both permissions belong to **DeepSeek Harness**, not to the engine binary: macOS attributes them to the
app that spawns the engine. Grant them in System Settings → Privacy & Security, restart DeepSeek
Harness, then run the health checks again. A permission granted to an earlier copy of the app does not
follow the new one.

</details>

<details>
<summary>The screen is stuck, or the reply says mirroring is paused</summary>

iPhone Mirroring pauses while the phone is in use, while the Mac is locked, or after the session ended.
The health check reports `paused` with the banner's own wording and the fix it found. Put the phone
down (or lock it) so the session can resume, then retry. `iphone_status` with `deep: true` runs the
engine's health check from the session instead.

</details>

<details>
<summary>"bundled engine: missing"</summary>

A source checkout that never ran `pnpm vendor:engine`. Run it, or point `bin` at your own
`mirroir-mcp`. The binary is deliberately not committed.

</details>

<details>
<summary>A tap missed, or landed on the wrong row</summary>

`iphone_tap` matches OCR text, and a miss reports the text that is actually on the screen — usually the
answer (a translated label, an icon-only row, a row that scrolled away). Take coordinates from
`iphone_screen` for a target with no readable text, or pass `image_size` when you read a point off a
screenshot.

</details>

<details>
<summary>Another client is driving the phone</summary>

The `mirroir` MCP row and this plugin both spawn an engine, and two clients on one phone fight over
focus. The panel warns when it sees one. Turn the MCP row off in `cordis.patch.yml`.

</details>

<details>
<summary>The phone shows "Allow Paste" and nothing gets typed</summary>

Pasting from the Mac into an iOS app crosses device boundaries, so iOS covers the app with a system
alert (`"App" wants to paste from "Mac"` / `「App」想从「Mac」粘贴`) and blocks the paste until it is
answered. The engine pastes with Cmd+V and verifies by OCR, so an unanswered alert looks exactly like a
failed paste, and its error blames Universal Clipboard.

The plugin answers that alert itself: it reads the screen, taps the allow button (by its label, then by
its point), re-reads the screen, and only then decides whether the paste landed. The first paste after a
clipboard write can also miss while the phone catches up, so a typing call that sees nothing on screen
retries once, and a screen that shows the text wins over the engine's verdict. Set
`pasteConsent: 'off'` to keep it from tapping; the failure then carries the screen and names the button
to press. To stop the alert for good, allow pastes per app: iPhone Settings → Apps → _the app_ →
Paste from Other Apps → Allow.

</details>

## Limits

- Apple Silicon macOS only: iPhone Mirroring has no other host, and the engine is an arm64 build.
- OCR accuracy, settle heuristics and keyboard-layout handling belong to the engine; this plugin cannot
  change them.
- The upstream exploration pipeline (`list_skills`, `generate_skill`, `classify_screen`, compiled
  replay) is deliberately not surfaced — the DSH skill replaces it. `iphone_raw` can still call it.
- macOS window targets are reachable only through `iphone_target` and `iphone_raw`; the curated tools
  refuse with `target-mismatch` while another target is active.
- `iphone_clipboard` needs Handoff on both devices and overwrites the clipboard on both sides.
- iPhone Mirroring pauses while the phone is in use or the Mac is locked; the reply says so and the
  model is told to wait for you instead of retrying.

## Documentation

- [Architecture and reading guide](docs/architecture.md) · [中文](docs/zh/architecture.md)
- [Contributing](docs/contributing.md) · [中文](docs/zh/contributing.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)
- [Issues and feedback](https://github.com/Cyberbolt/dsh-iphone-mirroring/issues)

## Development

```sh
pnpm install
pnpm vendor:engine   # fetch and verify the pinned engine into vendor/
pnpm check           # build, typecheck, lint, unit tests, package shape
pnpm e2e             # read-only live check against the real engine
```

Setup, the engine pin and the publish workflow: [docs/contributing.md](docs/contributing.md).

## License

MIT for the plugin. The engine is an unmodified redistributed copy of `mirroir-mcp` 0.53.0, which is
Apache-2.0: its licence text ships in `vendor/LICENSE.mirroir-mcp`, and the details are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
