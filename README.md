<p align="center"><img src="https://raw.githubusercontent.com/Cyberbolt/dsh-iphone-mirroring/main/icon.svg" width="96" height="96" alt="dsh-iphone-mirroring icon: a phone outline"></p>

# dsh-iphone-mirroring

**English** · [简体中文](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/README.zh.md)

[![npm](https://img.shields.io/npm/v/dsh-iphone-mirroring)](https://www.npmjs.com/package/dsh-iphone-mirroring)
[![stars](https://img.shields.io/github/stars/Cyberbolt/dsh-iphone-mirroring?logo=github&label=stars)](https://github.com/Cyberbolt/dsh-iphone-mirroring)
[![DSH 0.2.2-rc.5+](https://img.shields.io/badge/DSH-0.2.2--rc.5%2B-blue)](#install)
[![Apple Silicon](https://img.shields.io/badge/platform-Apple%20Silicon-lightgrey)](#install)
[![license MIT](https://img.shields.io/badge/license-MIT-2ea44f)](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/LICENSE)
[![engine mirroir-mcp 0.53.0](https://img.shields.io/badge/engine-mirroir--mcp%200.53.0-orange)](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/THIRD_PARTY_NOTICES.md)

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

![](https://raw.githubusercontent.com/Cyberbolt/dsh-iphone-mirroring/main/docs/plugin-card.png)

From the command line:

```sh
dsh plugin add dsh-iphone-mirroring --profile <profile>
```

The package is published on [npm](https://www.npmjs.com/package/dsh-iphone-mirroring); both routes
install it from the npm registry.

<details>
<summary>Install from a checkout or a tarball</summary>

```sh
pnpm install --ignore-scripts
pnpm pack
dsh plugin add "file:$PWD/dsh-iphone-mirroring-<version>.tgz" --profile <profile>
```

</details>

Uninstall: remove it on the Plugins page.

## What you can ask for

- "Open WeChat on the iPhone and send Xiaoming a 50-word reflection."

## Tools

| Tool                | What it does                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------- |
| `iphone_status`     | connection state; `deep: true` runs the full health check, `orientation: true` reports the window |
| `iphone_screen`     | screen text with tap points (`query`, `scroll`, `at`, `settle_ms`, `text_only`, `image`)          |
| `iphone_screenshot` | the screen as a PNG image (`region`, `scale`)                                                     |
| `iphone_tap`        | tap text (OCR-matched) or a point; `index` for duplicates, `expect_change`, what changed          |
| `iphone_type`       | type into the focused field (`clear`, `keyboard_layout`)                                          |
| `iphone_key`        | return/escape/tab/delete/arrows or one character, with modifiers                                  |
| `iphone_swipe`      | swipe between two window points (`expect`, `expect_change`, `cursor_mode`)                        |
| `iphone_scroll_to`  | scroll until a label shows, or `to_top: true` back to the top                                     |
| `iphone_home`       | Home Screen                                                                                       |
| `iphone_back`       | the back chevron                                                                                  |
| `iphone_launch`     | launch an app by name, or open a URL in Safari                                                    |
| `iphone_app`        | app switcher, Spotlight, force-quit an app (`reset`), restart mirroring                           |
| `iphone_clipboard`  | exact text off the phone through Universal Clipboard (needs Handoff)                              |
| `iphone_run`        | replay a multi-step flow in one call                                                              |
| `iphone_raw`        | escape hatch: any engine tool by name, validated against the installed engine                     |
| `iphone_gesture`    | long press, double tap, drag, pinch, rotate, shake                                                |
| `iphone_notes`      | one-line notes per app, read back in a later session                                              |
| `iphone_listen`     | transcribe what the phone is playing                                                              |
| `iphone_network`    | airplane, Wi-Fi and cellular toggles                                                              |
| `iphone_touch`      | one finger held across calls: `begin`, `move`, `end`, `cancel`                                    |
| `iphone_hold`       | keyboard keys (and an optional mouse drag) held for a duration                                    |
| `iphone_record`     | record the mirrored screen to a `.mov`: `start`, later `stop`                                     |
| `iphone_measure`    | time a transition: run an action, wait for text, report how long it took                          |
| `iphone_target`     | list automation targets, or switch which one the tools drive                                      |

The plugin also ships an `iphone-mirroring` skill.

## Configure

| Setting     | Default     | Meaning                                                                                                                                  |
| ----------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `approvals` | `sensitive` | `sensitive`: only ask about risky actions; `all`: ask about any call that changes the phone, taps and typing included; `none`: never ask |

## How it works

A call goes roughly like this:

```text
your request → calling an iphone_* tool → arguments checked → queue
             → the engine captures a frame and reads it → reply carries the screen change
```

## Troubleshooting

<details>
<summary>The card reports a missing macOS permission</summary>

Both permissions belong to **DeepSeek Harness**: grant them in System Settings → Privacy & Security,
restart DeepSeek Harness, then run the health checks again.

</details>

<details>
<summary>The panel says another client is driving the phone</summary>

The plugin lets only one client drive iPhone Mirroring at a time; close the other client.

</details>

For anything else, open [an issue](https://github.com/Cyberbolt/dsh-iphone-mirroring/issues).

## Limits

- Apple Silicon macOS only: no Intel Mac.
- `iphone_clipboard` needs Handoff on both devices and overwrites the clipboard on both sides.
- iPhone Mirroring pauses while the Mac is locked or the phone is in use, which stops the plugin from
  working at that point.

## Documentation

- [Architecture and reading guide](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/docs/architecture.md) · [中文](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/docs/zh/architecture.md)
- [Contributing](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/docs/contributing.md) · [中文](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/docs/zh/contributing.md)
- [Third-party notices](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/THIRD_PARTY_NOTICES.md)
- [Issues and feedback](https://github.com/Cyberbolt/dsh-iphone-mirroring/issues)

## Development

```sh
pnpm install
pnpm vendor:engine   # fetch and verify the pinned engine into vendor/
pnpm check           # build, typecheck, lint, unit tests, package shape
pnpm e2e             # read-only live check against the real engine
```

## License

MIT for the plugin. The engine is an unmodified redistributed copy of `mirroir-mcp` 0.53.0, which is
Apache-2.0: its licence text ships in `vendor/LICENSE.mirroir-mcp`, and the details are in
[THIRD_PARTY_NOTICES.md](https://github.com/Cyberbolt/dsh-iphone-mirroring/blob/main/THIRD_PARTY_NOTICES.md).
