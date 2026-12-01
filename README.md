# dsh-iphone-mirroring

A DeepSeek Harness plugin that drives a real iPhone through macOS **iPhone Mirroring**: it reads the
screen, taps by text, types, swipes, launches apps and tells you what changed — with DSH approvals
before risky actions, screenshots as images, and a health panel in the plugin page.

English | [中文](README.zh.md)

```text
DSH  ─┬─ iphone_* tools (15 + 9 opt-in) ← this plugin: tool surface, approvals, skill, panel
      └─ Engine (stdio JSON-RPC)  ──► mirroir-mcp (Swift, installed separately)
                                        └─ ScreenCaptureKit · Vision OCR · Accessibility · CGEvent
```

The plugin **does not bundle** the native engine. It spawns the `mirroir-mcp` you already installed,
so the macOS permissions (Screen Recording, Accessibility) keep belonging to the app that runs it.

## Why a plugin instead of the MCP row

|                        | mirroir MCP row                          | this plugin                                                                        |
| ---------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------- |
| Tools in every request | 45                                       | 15 (+9 behind `advancedTools`)                                                     |
| Tool schema cost       | 46,063 chars ≈ **11.5k tokens**          | 10,674 chars ≈ **2.7k tokens**                                                     |
| Names / descriptions   | `mcp__mirroir__describe_screen`, English | `iphone_screen`, English or Chinese (`language`)                                   |
| Risky actions          | upstream `permissions.json` only         | + DSH approval prompts per tool class (`ask` / `never`, audited)                   |
| After an action        | you must read the screen again           | the reply carries a `<surface>` block: screen now, what appeared, what disappeared |
| Panel                  | separate MCP panel                       | plugin card: binary, engine, `mirroir-mcp doctor`, restart                         |
| Skill                  | upstream manual only                     | an `iphone-mirroring` skill registered through `ctx.skills`                        |
| Upstream changes       | schemas move under you between releases  | catalogue preflight + `pnpm check:upstream` name the drift before a call fails     |

Measured with `mirroir-mcp 0.53.0` on both sides (name + description + parameter schema); the schema
budget is asserted by a unit test, so it cannot drift silently.

## Requirements

- macOS 15+ with iPhone Mirroring connected (System Settings → Desktop & Dock → iPhone Mirroring)
- [`mirroir-mcp`](https://github.com/jfarcand/mirroir-mcp) ≥ 0.52.0:
  `brew install jfarcand/tap/mirroir-mcp` or `npm install -g mirroir-mcp`. `tap.index`,
  `expect_change`, `scroll_to.to_top` and `iphone_clipboard` need 0.53.0; on an older engine those
  calls fail with the upgrade command instead of an upstream error.
- Screen Recording and Accessibility granted to the app that runs the engine (DeepSeek Harness or
  your terminal). `mirroir-mcp doctor` names every missing prerequisite and its fix.
- DSH 0.2.2-rc.5 or a compatible release.

## Install

1. Install the engine (above) and run `mirroir-mcp doctor` once until every line passes.
2. Install this plugin: **Plugins → Add plugin** with the package/directory, or
   `dsh plugin install dsh-iphone-mirroring`. A plugin row named `iphone-mirroring` appears.
3. Open the plugin page: the card shows the binary it found and lets you run the health checks.

The row inserts with default configuration; override any key under the same `id` in your profile's
`cordis.patch.yml`.

## Tools

| Tool                          | What it does                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `iphone_status`               | connection state; `deep: true` runs the full health check, `orientation: true` reports the window    |
| `iphone_screen`               | screen text with tap points (`query`, `scroll`, `at`, `settle_ms`, `text_only`, `image`)             |
| `iphone_screenshot`           | the screen as a PNG image (`region`, `scale`)                                                        |
| `iphone_tap`                  | tap text (OCR-matched) or a point; `index` for duplicate labels, `cursor_mode`; reports what changed |
| `iphone_type`                 | type into the focused field (`clear`, `keyboard_layout`)                                             |
| `iphone_key`                  | return/escape/tab/delete/arrows or one character, with modifiers                                     |
| `iphone_swipe`                | swipe between two window points (`expect`, `expect_change`, `cursor_mode`)                           |
| `iphone_scroll_to`            | scroll until a label shows, or `to_top: true` back to the top                                        |
| `iphone_home` / `iphone_back` | Home Screen / back chevron                                                                           |
| `iphone_launch`               | launch an app by name, or open a URL in Safari                                                       |
| `iphone_app`                  | app switcher, Spotlight, force-quit an app (`reset`), restart mirroring                              |
| `iphone_clipboard`            | exact text off the phone through Universal Clipboard                                                 |
| `iphone_run`                  | replay a multi-step flow in one call                                                                 |
| `iphone_raw`                  | escape hatch: any upstream tool by name, validated against the installed engine                      |

`advancedTools: true` adds `iphone_gesture` (long press, double tap, drag, pinch, rotate, shake),
`iphone_touch` (a finger held across calls), `iphone_hold` (keys, and mouse drag, held), `iphone_record`,
`iphone_measure`, `iphone_target`, `iphone_notes`, `iphone_listen` and `iphone_network`.

## How an action answers

With `surface: delta` (default) an action reads the screen before and after itself and appends:

```text
<surface>
Screen: 12 elements; new: 知乎, 小红书; gone: 设置.
Visible: 社交网络 · 知乎 · 微信 · QQ · …
</surface>
```

One call instead of "tap, then read the screen, then decide". `after` reads only the final screen;
`none` returns the engine's own text. An explicit `expect` makes the engine wait for a label, so the
before-read is skipped.

The read-back never guesses. A screen that could not be read, a frame that is mid-transition and a
paused mirroring session each get their own line — "could not be read … the action's own result
stands", "blank … the device is transitioning", "paused …" — and none of them renders a difference, so
a failed read can never look like the screen was wiped. When the comparison finds no change, one more
read with a longer settle (700 ms) confirms it, so a stale frame is not reported as "no text change".
Icon-area and status-bar jitter (bullets, badges, counters, the clock, one-glyph OCR flips) is filtered
out of the difference.

## Approvals

Actions are classified and answered through the `tools/pre-execute` waterfall, so the session policy
applies: `ask` sends a prompt (and fails closed when no answerer exists), `never` rejects
deterministically, and both outcomes are audited by the host.

| `approvals`           | Asks for                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sensitive` (default) | `iphone_run`, `iphone_raw` (anything that changes the phone), `iphone_app` reset/restart, `iphone_record`, target switches, network changes, gestures, note writes |
| `all`                 | every action that changes the phone                                                                                                                                |
| `none`                | nothing; the engine's own `permissions.json` remains the only gate                                                                                                 |

A raw call to a tool the engine annotates read-only (`describe_screen`, `status`, `get_notes`, …) never
asks; screen recording does, because it writes a file on the Mac.

The plugin never passes `--dangerously-skip-permissions`/`--yolo`; upstream `deny`, `blockedApps`,
`perApp` and `driving` rules stay enforced.

## Configuration

| Key              | Default     | Meaning                                                               |
| ---------------- | ----------- | --------------------------------------------------------------------- |
| `bin`            | —           | absolute path or command name of `mirroir-mcp`                        |
| `language`       | `en`        | tool description language: `en` / `zh` (chosen once, at registration) |
| `surface`        | `delta`     | screen read-back: `delta` / `after` / `none`                          |
| `screenChars`    | `800`       | cap for the visible-text line                                         |
| `deltaMax`       | `8`         | cap for added/removed entries                                         |
| `approvals`      | `sensitive` | `sensitive` / `all` / `none`                                          |
| `advancedTools`  | `false`     | add the nine advanced tools                                           |
| `timeoutMs`      | `120000`    | one upstream call                                                     |
| `startTimeoutMs` | `20000`     | handshake                                                             |
| `maxRestarts`    | `3`         | restarts per minute before the engine stops trying                    |

Unknown keys warn; invalid values fail activation with the supported list.

Binary lookup order: `bin` → `MIRROIR_BIN` → `DSH_MIRROIR_BIN` → `~/.local/bin/mirroir-mcp` → `PATH`.

## Replacing the MCP row

Both surfaces can run at once (the engine is not single-instance), but two writers can fight over one
phone and you would pay both schema costs. After the plugin works, comment out the `mcp-mirroir`
insert in your profile's `cordis.patch.yml`:

```yaml
# - insert:
#     - id: mcp-mirroir
#       name: '@deepseek-ai/dsh-mcp-client'
#       config: { serverName: mirroir, command: /Users/you/.local/bin/mirroir-mcp }
```

The plugin's panel warns when it sees another mirroir client.

## Safety

- The phone is real: messages send, orders place, files delete. The bundled skill and tool
  descriptions tell the model to look before acting and to ask before anything irreversible.
- Never type a password, PIN or one-time code; the tools will not stop you, the instructions do.
- The plugin adds no network surface beyond the local DSH web server; the panel route accepts
  loopback requests only and never renders HTML.
- Unloading the plugin stops the engine child process, removes the tools, the skill and the route.

## Architecture

Design notes, the engine lifecycle and the read-back algorithm: [docs/architecture.md](docs/architecture.md).

- `src/engine/` — NDJSON JSON-RPC client, serialized queue, lazy start, restart backoff, cancellation
  that poisons the child instead of replaying an action.
- `src/tools/` — authored specs, argument mapping, screen delta, tool definitions.
- `src/plugin/` — row config, approval guard, skill manual, `doctor` parsing, panel route, wiring.
- `client/client.js` — the plugin-page card.
- `src/dsh/contracts.ts` — the host contracts this plugin uses, verified against DSH 0.2.2-rc.5. The
  plugin has **no runtime dependencies**, so a linked checkout needs no `node_modules`.

## Development

```sh
pnpm install
pnpm typecheck && pnpm lint && pnpm test    # or: pnpm check
pnpm build                                  # emits dist/ (what the plugin row loads)
pnpm sync:upstream                          # refresh docs/upstream-tools.json from the engine
pnpm e2e                                    # read-only live check against the real engine
```

`docs/upstream-tools.json` is the compatibility baseline: a unit test fails when a curated tool
references an upstream tool or parameter that the baseline no longer has, so upstream drift is caught
by `pnpm test` instead of by a broken tap.

`pnpm check:upstream` probes the installed engine and fails on added or removed tools, parameters,
required flags, the read-only annotation or a new engine version; `.github/workflows/upstream.yml` runs
it weekly against the latest release. Independently, every tool call is checked against the installed
engine's own catalogue before it is sent: a parameter that engine does not declare comes back as
"upgrade mirroir-mcp", never as a half-understood upstream error.

## Targets

The engine can drive macOS windows too. `iphone_target` (advanced) lists those targets and switches
between them, but the curated tools are iPhone-shaped: while another target is active they refuse with a
`target-mismatch` error, and `iphone_status` names the target that is active. `iphone_raw` still reaches
it. A new engine process (crash restart, the panel's restart button) starts on the iPhone again.

## Limitations

- macOS only (iPhone Mirroring has no other host).
- The upstream exploration pipeline (`list_skills`, `generate_skill`, `classify_screen`,
  `calibrate_component`, compiled replay) is deliberately not surfaced: this plugin ships a DSH skill
  instead. `iphone_raw` can still call those tools for an existing skill repository.
- The engine's behaviour (OCR accuracy, settle heuristics, keyboard-layout handling) belongs to the
  upstream binary; this plugin cannot change it.
- Changing the binary path can require granting macOS permissions again; the panel explains why.
- `iphone_clipboard` needs Handoff on both devices, and overwrites the clipboard on both sides.
- iPhone Mirroring pauses while the phone is in use or the Mac is locked; the reply says so and the
  model is told to wait for the user instead of retrying.

## Licence

MIT. The engine (`mirroir-mcp`) is a separate Apache-2.0 project and is not distributed with this
plugin; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
