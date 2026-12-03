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

- "Open WeChat on the iPhone and send Xiaoming a 50-word reflection."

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

Gestures and specialised tools, registered the same way:

| Tool             | What it does                                                             |
| ---------------- | ------------------------------------------------------------------------ |
| `iphone_gesture` | long press, double tap, drag, pinch, rotate, shake                       |
| `iphone_touch`   | one finger held across calls: `begin`, `move`, `end`, `cancel`           |
| `iphone_hold`    | keyboard keys (and an optional mouse drag) held for a duration           |
| `iphone_record`  | record the mirrored screen to a `.mov`: `start`, later `stop`            |
| `iphone_measure` | time a transition: run an action, wait for text, report how long it took |
| `iphone_target`  | list automation targets, or switch which one the tools drive             |
| `iphone_notes`   | one-line notes per app, read back in a later session                     |
| `iphone_listen`  | transcribe what the phone is playing                                     |
| `iphone_network` | airplane, Wi-Fi and cellular toggles                                     |

All 24 tools register on every activation; `iphone_raw` stays for whatever the engine grows next.

The plugin also ships an `iphone-mirroring` skill: it teaches the model to read the screen first, make
one move at a time, read what changed, and follow the language the screen shows.

Typing, and launching an app by name (it types into Spotlight), can go through the Mac pasteboard, so
iOS may cover the app with an **Allow Paste** alert. The plugin answers that alert and re-reads the
screen before deciding the paste landed. To stop the alert for good, allow pastes per app once: iPhone
Settings → Apps → _the app_ → Paste from Other Apps → Allow.

## Configure

One setting belongs to a user, and the plugin page edits it (Plugins → iPhone Mirroring → the row's
configure control):

| Setting     | Default     | Meaning                                                                     |
| ----------- | ----------- | --------------------------------------------------------------------------- |
| `approvals` | `sensitive` | which actions pause for a DSH approval prompt: `sensitive` / `all` / `none` |

The other overrides (`bin`, `surface`, `screenChars`, `deltaMax`, `pasteConsent`, `inputPath`,
timeouts, `maxRestarts`) stay in `cordis.patch.yml` for a developer who needs to escape a default.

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

Start on the plugin card: it names the engine in use, runs the health checks, and every failing line
carries its own fix. These three are the ones the card cannot carry out for you.

<details>
<summary>The card reports a missing macOS permission</summary>

Both permissions belong to **DeepSeek Harness**, not to the engine binary: macOS attributes them to the
app that spawns the engine. Grant them in System Settings → Privacy & Security, restart DeepSeek
Harness, then run the health checks again — a grant made to an earlier copy of the app does not follow
the new one.

</details>

<details>
<summary>The panel says another client is driving the phone</summary>

The `mirroir` MCP row and this plugin both spawn an engine, and two clients on one phone fight over
focus. Keep one writer: turn the other engine off — the `mirroir` row in `cordis.patch.yml`, or the
other MCP client — and retry.

</details>

<details>
<summary>"bundled engine: missing"</summary>

The engine ships inside the plugin, so an installed copy that lost it is restored by reinstalling or
updating the plugin. A source checkout builds the copy with `pnpm vendor:engine`; either way `bin` can
point at your own `mirroir-mcp`, and [docs/contributing.md](docs/contributing.md) has the pin and the
fallbacks. The binary is deliberately not committed.

</details>

Still stuck? Open [an issue](https://github.com/Cyberbolt/dsh-iphone-mirroring/issues) with the
health-check output from the plugin card.

## Limits

- Apple Silicon macOS only: iPhone Mirroring has no other host, and the engine is an arm64 build.
- macOS window targets are reachable only through `iphone_target` and `iphone_raw`; the curated tools
  refuse with `target-mismatch` while another target is active.
- `iphone_clipboard` needs Handoff on both devices and overwrites the clipboard on both sides.
- iPhone Mirroring pauses while the phone is in use or the Mac is locked; the reply says so and the
  model is told to wait for you instead of retrying. Leave the phone idle (or lock it) and the next
  call resumes.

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
