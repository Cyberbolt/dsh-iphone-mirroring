# dsh-iphone-mirroring

**Let DeepSeek Harness use your iPhone.** A DSH plugin that drives the real phone mirrored on your Mac
through macOS iPhone Mirroring: it reads the screen, taps the text you name, types, swipes and launches
apps — and every action answers with what changed on screen, so one call is enough to know whether it
worked.

![The plugin card beside the mirrored phone: the engine in use, the health checks, and the screen-change chips an action returns](docs/preview.svg)

English | [中文](README.zh.md)

[![DSH 0.2.2-rc.5+](https://img.shields.io/badge/DSH-0.2.2--rc.5%2B-blue)](https://github.com/Cyberbolt/dsh-iphone-mirroring)
[![Apple Silicon](https://img.shields.io/badge/platform-Apple%20Silicon-lightgrey)](https://github.com/Cyberbolt/dsh-iphone-mirroring)
[![MIT + Apache-2.0](https://img.shields.io/badge/license-MIT%20%2B%20Apache--2.0-green)](THIRD_PARTY_NOTICES.md)

## What you can ask for

- "Order my usual at the coffee shop, pickup at 9."
- "The parcel says delivered — check the photo the courier left at the door."
- "Book the 07:00 train tomorrow, second class, window seat."
- "Find yesterday's beach photo and send it to Sam."
- "Turn on Do Not Disturb until 6, then tell me what I missed."

## What it gives the model

- **Eyes on a real screen.** `iphone_screen` returns the visible text with tap points in one call;
  `iphone_screenshot` returns an image to look at when only layout and icons will do.
- **Hands that hit the label.** `iphone_tap` finds text through OCR and taps it, and a miss reports the
  text that is actually there instead of a guessed coordinate. `index` picks between duplicate labels.
  Typing, keys, swipes, scrolling to a label, launching an app or a URL are one tool each.
- **An answer, not just an action.** With `surface: delta` (default) an action reads the screen before
  and after itself and appends what appeared and what disappeared. A read that failed, a screen
  mid-transition and a paused mirroring session each say so and none of them renders a difference, so
  "nothing happened" can be trusted instead of looking like a wiped screen.
- **A gate before anything irreversible.** `approvals` decides which calls ask for your permission
  through the DSH session policy: `sensitive` (default) covers flow replay, raw calls, force-quits,
  gestures and recording, and read-only calls never ask. Both outcomes are audited.
- **A manual for the phone.** An `iphone-mirroring` skill teaches the model the working loop — look
  first, act once, read the surface — and that the screen's own language is what it should match and
  type.
- **A page for when it isn't working.** The plugin card shows the engine in use, names every missing
  macOS permission with its fix, restarts the engine, and warns when another client is driving the same
  phone.
- **A small surface.** 15 tools, or 24 with `advancedTools`; the whole set costs about 2.9k tokens of
  schema (2.4k with Chinese descriptions); `language: en | zh` decides which version the model reads.
- **One install.** The native engine is bundled, version-pinned and checksum-verified; your own build
  still overrides it with `bin`.

## Requirements

- An Apple Silicon Mac on macOS 15+ with iPhone Mirroring connected (System Settings → Desktop & Dock →
  iPhone Mirroring). Intel Macs are not supported.
- Screen Recording and Accessibility granted to DeepSeek Harness — the app that spawns the engine. The
  health checks in the plugin page name every missing permission and its fix.
- DSH 0.2.2-rc.5 or a compatible release.

## Install

1. `dsh plugin install dsh-iphone-mirroring`, or **Plugins → Add plugin** with the package name.
2. Open the plugin page and run the health checks: they walk through the macOS permissions the first
   time and show which engine is in use.
3. Ask the session for something on the phone.

The row inserts with default configuration; override any key under the same `id` in your profile's
`cordis.patch.yml` (see [Configuration](#configuration)).

Already running the `mirroir` MCP server? Turn it off first: two clients on one phone fight over it, and
you would pay for both tool surfaces in every request.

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
changed, decide — no separate read after every tap.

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

`advancedTools: true` adds nine more: `iphone_gesture` (long press, double tap, drag, pinch, rotate,
shake), `iphone_touch` (a finger held across calls), `iphone_hold` (keys, and mouse drag, held),
`iphone_record`, `iphone_measure`, `iphone_target`, `iphone_notes`, `iphone_listen` and
`iphone_network`.

## Configuration

| Key              | Default     | Meaning                                                               |
| ---------------- | ----------- | --------------------------------------------------------------------- |
| `bin`            | —           | your own engine (path or command name); overrides the bundled copy    |
| `language`       | `en`        | tool description language: `en` / `zh` (chosen once, at registration) |
| `surface`        | `delta`     | screen read-back: `delta` / `after` / `none`                          |
| `screenChars`    | `800`       | cap for the visible-text line                                         |
| `deltaMax`       | `8`         | cap for added/removed entries                                         |
| `approvals`      | `sensitive` | `sensitive` / `all` / `none`                                          |
| `advancedTools`  | `false`     | add the nine advanced tools                                           |
| `timeoutMs`      | `120000`    | one engine call                                                       |
| `startTimeoutMs` | `20000`     | handshake                                                             |
| `maxRestarts`    | `3`         | restarts per minute before the engine stops trying                    |

Unknown keys warn; invalid values fail activation with the supported list. Engine lookup order:
`bin` → `MIRROIR_BIN` → `DSH_MIRROIR_BIN` → the bundled copy → `~/.local/bin/mirroir-mcp` → `PATH`.

## Safety

- The phone is real: messages send, orders place, files delete. The skill and the tool descriptions tell
  the model to look before acting and to ask before anything irreversible, and `approvals` can gate the
  risky calls on top of that.
- Never type a password, PIN or one-time code; the tools will not stop you, the instructions do.
- The plugin adds no network surface beyond the local DSH web server: the panel route accepts loopback
  requests only and never renders HTML.
- Unloading the plugin stops the engine child process and removes the tools, the skill and the route.

## Under the hood

- The engine is `mirroir-mcp` (Swift, Apache-2.0): ScreenCaptureKit, Vision OCR, accessibility and
  CGEvent. It ships unmodified in `vendor/`, pinned by version and digest in `engine.pin.json`, so one
  install is enough; an explicit `bin` or environment variable still wins, and a broken path fails
  loudly instead of silently falling back. The engine updates with the plugin, not on its own.
- One lazy child process, a serialized queue (the phone has one focus), cancellation that poisons the
  child rather than replaying a half-sent action, and restarts with backoff.
- Zero runtime dependencies: the host contracts are local, so a linked checkout needs no `node_modules`.
- Design notes, the read-back algorithm and the engine lifecycle: [docs/architecture.md](docs/architecture.md).

## Limitations

- Apple Silicon macOS only: iPhone Mirroring has no other host and the engine is an arm64 build.
- The upstream exploration pipeline (`list_skills`, `generate_skill`, `classify_screen`, compiled
  replay) is deliberately not surfaced — the DSH skill replaces it. `iphone_raw` can still call it.
- OCR accuracy, settle heuristics and keyboard-layout handling belong to the engine; this plugin cannot
  change them.
- macOS window targets are reachable only through `iphone_target` and `iphone_raw`; the curated tools
  refuse with `target-mismatch` while another target is active.
- `iphone_clipboard` needs Handoff on both devices and overwrites the clipboard on both sides.
- iPhone Mirroring pauses while the phone is in use or the Mac is locked; the reply says so and the
  model is told to wait for you instead of retrying.

## Development

```sh
pnpm install
pnpm vendor:engine                          # fetch + verify the pinned engine into vendor/
pnpm typecheck && pnpm lint && pnpm test    # or: pnpm check
pnpm build                                  # emits dist/ (what the plugin row loads)
pnpm check:engine                           # verify vendor/ against engine.pin.json, offline
pnpm e2e                                    # read-only live check against the real engine
```

The binary is not committed: `vendor:engine` downloads the pinned release, checks it against
`engine.pin.json` and the release's `SHA256SUMS`, and writes the manifest the panel reads. A checkout
that never ran it shows "bundled engine: missing" and falls back to an installed engine.

`docs/upstream-tools.json` is the compatibility baseline and `pnpm check:upstream` re-probes the
installed engine; between them, upstream drift is caught by a test or a weekly workflow instead of by a
broken tap.

## Licence

MIT for the plugin. The engine is an unmodified redistributed copy of `mirroir-mcp` 0.53.0, which is
Apache-2.0: its licence text ships in `vendor/LICENSE.mirroir-mcp` and the details are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
