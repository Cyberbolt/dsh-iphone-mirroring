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

The plugin exposes 24 `iphone_*` tools to DSH. In normal use DSH picks and combines them on its own —
you rarely need to name one. The list below is grouped by purpose so you can see what each tool does;
the full parameter reference lives in DSH's tool panel.

### Reading the screen

| Tool                | What it does                                                                                                                                              |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `iphone_status`     | Reports the connection state: connected, paused, or not running. `deep` runs the full health check, `orientation` reports the orientation and window size |
| `iphone_screen`     | Reads the current screen as a text list with tap points — the way to find and tap buttons. `scroll` walks a whole page for you                            |
| `iphone_screenshot` | Saves the screen as a PNG, for layout, colors and icons that text cannot describe. `region` crops, `scale` shrinks the image                              |
| `iphone_listen`     | Transcribes what the phone is playing (a reel, a voice message). Start playback first                                                                     |

### Tapping and typing

| Tool             | What it does                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `iphone_tap`     | Taps text it matches on screen, or raw coordinates. The reply reports what changed                                                |
| `iphone_type`    | Types into the focused field — tap the field first. `clear` empties it first; Chinese and emoji paste through Universal Clipboard |
| `iphone_key`     | Presses a key — return, backspace, tab, arrows or one character — optionally with command/shift and friends                       |
| `iphone_hold`    | Holds keyboard keys for a while, optionally with a mouse drag at the same time; the input some games need                         |
| `iphone_touch`   | Keeps one finger held across calls (`begin` / `move` / `end` / `cancel`), for a virtual joystick or a long drag                   |
| `iphone_gesture` | Long press, double tap, drag, pinch, rotate or shake: pick an action and give its coordinates                                     |

### Swiping and navigating

| Tool               | What it does                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `iphone_swipe`     | Swipes between two points. Flick for distance or to page a feed; a slow drag travels less                             |
| `iphone_scroll_to` | Scrolls until a given label shows up, to reach something far down a page; `to_top` jumps back to the top              |
| `iphone_home`      | Goes to the Home Screen                                                                                               |
| `iphone_back`      | Taps the back chevron to go back one screen                                                                           |
| `iphone_launch`    | Launches an app by name, or opens a URL in Safari                                                                     |
| `iphone_app`       | Opens the app switcher or Spotlight; `reset` force-quits an app, `restart` reopens mirroring when input stops landing |

### Copying, batching and recording

| Tool               | What it does                                                                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `iphone_clipboard` | Copies exact text off the phone through Universal Clipboard, for what OCR can misread. Needs Handoff on both devices and overwrites both clipboards |
| `iphone_run`       | Replays a list of steps that already worked, in one call                                                                                            |
| `iphone_raw`       | Escape hatch: calls any raw engine tool by name, for what the curated tools do not cover                                                            |
| `iphone_notes`     | Keeps one-line notes per app, read back in later sessions                                                                                           |
| `iphone_record`    | Records the mirrored screen to a `.mov`: `start`, later `stop`                                                                                      |
| `iphone_measure`   | Times a transition: run an action, wait for text, report how long it took                                                                           |

### Network and targets

| Tool             | What it does                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `iphone_network` | Toggles airplane mode, Wi-Fi and cellular. Turning airplane mode on or Wi-Fi off can end the mirroring session |
| `iphone_target`  | Lists the automation targets, or switches which one the tools drive (the phone, or a macOS window)             |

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
