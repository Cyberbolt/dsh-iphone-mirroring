# dsh-iphone-mirroring

A DeepSeek Harness plugin that drives a real iPhone through macOS **iPhone Mirroring**: it reads the
screen, taps by text, types, swipes, launches apps and tells you what changed — with DSH approvals
before risky actions, screenshots as images, and a health panel in the plugin page.

English | [中文](README.zh.md)

```text
DSH  ─┬─ iphone_* tools (15 + 9 opt-in) ← this plugin: tool surface, approvals, skill, panel
      └─ Engine (stdio JSON-RPC)  ──► mirroir-mcp (Swift, bundled with this plugin)
                                        └─ ScreenCaptureKit · Vision OCR · Accessibility · CGEvent
```

The plugin **ships** the native engine: a pinned, checksum-verified copy of
[`mirroir-mcp`](https://github.com/jfarcand/mirroir-mcp) in `vendor/` (Apple Silicon, Apache-2.0).
One install instead of two, at the version this plugin was validated against. An explicit `bin` /
`MIRROIR_BIN` / `DSH_MIRROIR_BIN` still overrides it with your own engine. The plugin supports Apple
Silicon Macs only: `package.json` declares `os: darwin` and `cpu: arm64`, so npm refuses an Intel
install, and a linked checkout registers no tools there.

## Why a plugin instead of the MCP row

|                        | mirroir MCP row                          | this plugin                                                                        |
| ---------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------- |
| Tools in every request | 45                                       | 15 (+9 behind `advancedTools`)                                                     |
| Tool schema cost       | 46,063 chars ≈ **11.5k tokens**          | 10,674 chars ≈ **2.7k tokens**                                                     |
| Names / descriptions   | `mcp__mirroir__describe_screen`, English | `iphone_screen`, English or Chinese (`language`)                                   |
| Risky actions          | upstream `permissions.json` only         | + DSH approval prompts per tool class (`ask` / `never`, audited)                   |
| After an action        | you must read the screen again           | the reply carries a `<surface>` block: screen now, what appeared, what disappeared |
| Panel                  | separate MCP panel                       | plugin card: engine (bundled or yours), health checks, restart, other clients      |
| Skill                  | upstream manual only                     | an `iphone-mirroring` skill registered through `ctx.skills`                        |
| Upstream changes       | schemas move under you between releases  | catalogue preflight + `pnpm check:upstream` name the drift before a call fails     |

Measured with `mirroir-mcp 0.53.0` on both sides (name + description + parameter schema); the schema
budget is asserted by a unit test, so it cannot drift silently.

## Requirements

- An Apple Silicon Mac running macOS 15+ with iPhone Mirroring connected (System Settings → Desktop &
  Dock → iPhone Mirroring). Intel Macs are not supported: the bundled engine is an arm64 build and the
  plugin registers no tools on any other architecture.
- If you prefer your own build, install
  [`mirroir-mcp`](https://github.com/jfarcand/mirroir-mcp) ≥ 0.52.0 with
  `brew install jfarcand/tap/mirroir-mcp` or `npm install -g mirroir-mcp` (or compile it from source)
  and point `bin` at it. The bundled 0.53.0 is what the tool surface is validated against
  (`tap.index`, `expect_change`, `scroll_to.to_top`, `iphone_clipboard`); an older engine fails those
  calls with an upgrade instruction instead of an upstream error.
- Screen Recording and Accessibility granted to the app that runs the engine (DeepSeek Harness,
  including when it spawns the bundled copy). The plugin panel's health checks name every missing
  prerequisite and its fix.
- DSH 0.2.2-rc.5 or a compatible release.

## Install

1. Install this plugin: **Plugins → Add plugin** with the package/directory, or
   `dsh plugin install dsh-iphone-mirroring`. A plugin row named `iphone-mirroring` appears and uses
   the engine that ships with it.
2. Open the plugin page: the card names the engine in use and runs the health checks, which walk
   through the macOS permissions the first time.

The row inserts with default configuration; override any key under the same `id` in your profile's
`cordis.patch.yml`.

## Bundled engine

`vendor/mirroir-mcp` is a byte-for-byte copy of the upstream release asset; nothing in it is patched.

|            |                                                                                                                         |
| ---------- | ----------------------------------------------------------------------------------------------------------------------- |
| Release    | `mirroir-mcp` 0.53.0 (tag `v0.53.0`), Apache-2.0                                                                        |
| Asset      | `mirroir-mcp-darwin-arm64.tar.gz` from the [release page](https://github.com/jfarcand/mirroir-mcp/releases/tag/v0.53.0) |
| Binary     | 8,208,888 bytes · SHA-256 `d57de1af8733ca71d62e8b3ffc33485924e23e73cc11f33182c41fc2f2ecb226`                            |
| Licence    | full text in `vendor/LICENSE.mirroir-mcp`; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)                         |
| Provenance | `engine.pin.json` ships in the package; the panel shows version, digest and source URL                                  |

Lookup order: `bin` → `MIRROIR_BIN` → `DSH_MIRROIR_BIN` → **the bundled copy** →
`~/.local/bin/mirroir-mcp` → `PATH`.

- **Apple Silicon only**: `package.json` declares `os: darwin` + `cpu: arm64`, so npm refuses to
  install the package on an Intel Mac. A linked checkout that bypasses that check registers no tools,
  and the panel names the requirement.
- **Permissions**: macOS grants Screen Recording and Accessibility to the app that spawns the engine,
  which is DeepSeek Harness — not to the binary's path. A copy inside the plugin therefore needs no
  second grant, and this binary is ad-hoc/linker-signed with no team identifier, so it has no
  signature identity to move anyway. If macOS did record the engine's own signature, a plugin update
  that replaces it can ask once more; the health checks say "quit and reopen DeepSeek Harness".
- **Updates** come with the plugin, not on their own: the engine infers its install channel from its
  own path, and a vendored path matches none of them, so `mirroir-mcp update` cannot work from
  `vendor/`. The panel rewrites that advice to "update the plugin" instead of sending you into a dead
  end.
- **Two clients**: the engine's "another process runs" lock is per binary path, so a bundled copy and
  a Homebrew install do not see each other. The panel scans the process table (`ps -axo pid=,command=`)
  and names every other engine process with its path, flagging one that belongs to another install. If
  the host will not let it look, it falls back to the engine's own run locks (`~/.mirroir-mcp/run/*`),
  which see less — never more — and reports nothing rather than raising a false alarm.
- **Development**: the binary is not committed. `pnpm vendor:engine` downloads the pinned release,
  verifies it against `engine.pin.json` and the release's `SHA256SUMS`, and writes
  `vendor/engine.json`; `pnpm check:engine` verifies an existing tree offline and `prepack` refuses to
  pack without it. A checkout that never ran it shows "bundled engine: missing" and falls back to an
  installed engine.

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

| Key              | Default     | Meaning                                                                   |
| ---------------- | ----------- | ------------------------------------------------------------------------- |
| `bin`            | —           | your own `mirroir-mcp` (path or command name); overrides the bundled copy |
| `language`       | `en`        | tool description language: `en` / `zh` (chosen once, at registration)     |
| `surface`        | `delta`     | screen read-back: `delta` / `after` / `none`                              |
| `screenChars`    | `800`       | cap for the visible-text line                                             |
| `deltaMax`       | `8`         | cap for added/removed entries                                             |
| `approvals`      | `sensitive` | `sensitive` / `all` / `none`                                              |
| `advancedTools`  | `false`     | add the nine advanced tools                                               |
| `timeoutMs`      | `120000`    | one upstream call                                                         |
| `startTimeoutMs` | `20000`     | handshake                                                                 |
| `maxRestarts`    | `3`         | restarts per minute before the engine stops trying                        |

Unknown keys warn; invalid values fail activation with the supported list.

Engine lookup order: `bin` → `MIRROIR_BIN` → `DSH_MIRROIR_BIN` → bundled → `~/.local/bin/mirroir-mcp` → `PATH`.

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

The plugin's panel warns when it sees another mirroir client — including one driving a different
copy of the engine, which the engine's own lock cannot detect (it scans the process table for that,
and falls back to the engine's run locks when it cannot).

## Safety

- The phone is real: messages send, orders place, files delete. The bundled skill and tool
  descriptions tell the model to look before acting and to ask before anything irreversible.
- Never type a password, PIN or one-time code; the tools will not stop you, the instructions do.
- The plugin adds no network surface beyond the local DSH web server; the panel route accepts
  loopback requests only and never renders HTML.
- Unloading the plugin stops the engine child process, removes the tools, the skill and the route.

## Architecture

Design notes, the engine lifecycle and the read-back algorithm: [docs/architecture.md](docs/architecture.md).

- `src/engine/` — engine lookup (bundled copy first), NDJSON JSON-RPC client, serialized queue, lazy
  start, restart backoff, cancellation that poisons the child instead of replaying an action.
- `src/tools/` — authored specs, argument mapping, screen delta, tool definitions.
- `src/plugin/` — row config, approval guard, skill manual, `doctor` parsing, panel route, wiring.
- `client/client.js` — the plugin-page card.
- `src/dsh/contracts.ts` — the host contracts this plugin uses, verified against DSH 0.2.2-rc.5. The
  plugin has **no runtime dependencies**, so a linked checkout needs no `node_modules`.

## Development

```sh
pnpm install
pnpm vendor:engine                          # fetch + verify the pinned engine into vendor/
pnpm typecheck && pnpm lint && pnpm test    # or: pnpm check
pnpm build                                  # emits dist/ (what the plugin row loads)
pnpm check:engine                           # verify vendor/ against engine.pin.json, offline
pnpm sync:upstream                          # refresh docs/upstream-tools.json from the engine
pnpm e2e                                    # read-only live check against the real engine
```

`docs/upstream-tools.json` is the compatibility baseline: a unit test fails when a curated tool
references an upstream tool or parameter that the baseline no longer has, so upstream drift is caught
by `pnpm test` instead of by a broken tap.

`pnpm check:upstream` probes the installed engine and fails on added or removed tools, parameters,
required flags, the read-only annotation or a new engine version. `.github/workflows/upstream.yml`
runs weekly: when upstream publishes a release, it re-pins the vendor tree, regenerates the baseline
and opens a pull request naming the drift instead of failing green-by-accident or red-without-context.
Independently, every tool call is checked against the installed engine's own catalogue before it is
sent: a parameter that engine does not declare comes back as "update the plugin" (bundled) or
"upgrade mirroir-mcp" (your own copy), never as a half-understood upstream error.

## Targets

The engine can drive macOS windows too. `iphone_target` (advanced) lists those targets and switches
between them, but the curated tools are iPhone-shaped: while another target is active they refuse with a
`target-mismatch` error, and `iphone_status` names the target that is active. `iphone_raw` still reaches
it. A new engine process (crash restart, the panel's restart button) starts on the iPhone again.

## Limitations

- Apple Silicon macOS only: iPhone Mirroring has no other host, the engine ships as an arm64 build,
  and Intel Macs are not supported.
- The upstream exploration pipeline (`list_skills`, `generate_skill`, `classify_screen`,
  `calibrate_component`, compiled replay) is deliberately not surfaced: this plugin ships a DSH skill
  instead. `iphone_raw` can still call those tools for an existing skill repository.
- The engine's behaviour (OCR accuracy, settle heuristics, keyboard-layout handling) belongs to the
  upstream binary; this plugin cannot change it.
- A plugin update that replaces the engine can make macOS ask for Screen Recording again, if it
  recorded the engine's own signature rather than DeepSeek Harness; the health checks say what to
  grant.
- `iphone_clipboard` needs Handoff on both devices, and overwrites the clipboard on both sides.
- iPhone Mirroring pauses while the phone is in use or the Mac is locked; the reply says so and the
  model is told to wait for the user instead of retrying.

## Licence

MIT for the plugin. The engine is an unmodified redistributed copy of `mirroir-mcp` 0.53.0, which is
Apache-2.0; its licence text ships in `vendor/LICENSE.mirroir-mcp` and the details are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
