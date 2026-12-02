# Architecture

The plugin is three layers over one child process. Each layer has one job, and only the lowest one talks
to the native engine.

```text
DSH host
└─ plugin row `iphone-mirroring`          src/index.ts · src/plugin/apply.ts
   ├─ tools (15, +9 advanced)             src/tools/specs.ts → build.ts
   ├─ approval guard                      src/plugin/approvals.ts   (tools/pre-execute)
   ├─ target guard                        src/tools/target.ts
   ├─ paste-permission prompt handling    src/tools/consent.ts
   ├─ skill `iphone-mirroring`            src/plugin/skill-manual.ts
   ├─ panel route + doctor                src/plugin/panel.ts · doctor.ts
   └─ Engine                              src/engine/engine.ts
      └─ McpStdioClient                   src/engine/client.ts  (NDJSON JSON-RPC 2.0)
         └─ spawn `mirroir-mcp` (bundled, lazy, one child)
```

## Why a plugin row, not the MCP server

The MCP row (`mcp-mirroir`) already reaches the same engine, so a plugin has to earn its place. It buys
four things the row cannot:

|                        | MCP row                                  | plugin row                                                                     |
| ---------------------- | ---------------------------------------- | ------------------------------------------------------------------------------ |
| Tools in every request | 45                                       | 15 (+9 behind `advancedTools`), ≈2.9k tokens of schema instead of ≈11.5k       |
| Names / descriptions   | `mcp__mirroir__describe_screen`, English | `iphone_screen`, English or Chinese (`language`)                               |
| Risk gate              | upstream `permissions.json` only         | + DSH approval prompts per tool class (`ask` / `never`, audited)               |
| After an action        | read the screen again                    | the reply carries `<surface>`: the screen now, what appeared, what disappeared |

The numbers were measured with `mirroir-mcp 0.53.0` on both sides (name + description + parameter
schema; 4 chars per token); `src/tools/specs.test.ts` asserts the budget, so it cannot drift silently.
The curated surface is what a model actually needs to work a phone; the rest stays reachable through
`iphone_raw`. This reasoning is for maintainers — the README states the benefit without the
comparison.

## Why the engine is a bundled child process

`mirroir-mcp` owns screen capture, Vision OCR, accessibility-driven input and the device behaviour.
Re-implementing that in TypeScript would mean owning TCC re-authorization and every OCR heuristic, so
the plugin keeps it as a child process and only speaks its wire protocol.

It **ships** that child: `vendor/mirroir-mcp` is an unmodified copy of a pinned upstream release
(`src/engine/bundled.ts`, `engine.pin.json`). The plugin used to locate an installed binary instead,
justified by the claim that a copy inside the package "would need re-authorization". That claim was
wrong on both counts: macOS attributes Screen Recording / Accessibility to the app that spawns the
engine — DeepSeek Harness — not to the binary's path, and this binary is ad-hoc and linker-signed with
`TeamIdentifier=not set`, so it has no signature identity to move. The real cost of shipping it is
redistribution, a second release cadence and ~3 MB in the tarball; `THIRD_PARTY_NOTICES.md` pays the
first, `scripts/vendor-engine.mjs` and `engine.pin.json` pay the second, and the tarball pays the third.

What shipping it buys: one install step, a version the tool surface was actually validated against, and
offline availability. What it must not cost: the ability to run your own engine — an explicit `bin`,
`MIRROIR_BIN` or `DSH_MIRROIR_BIN` still wins (and a broken one still fails loudly instead of silently
falling back). The plugin itself supports Apple Silicon Macs only (`src/engine/platform.ts`):
`hostSupport()` gates tool registration, the panel names the requirement on any other host, and
`package.json` declares `os: darwin` / `cpu: arm64` so npm refuses an Intel install.

MCP has no non-MCP transport worth inventing here. The plugin uses the stdio JSON-RPC that the binary
already exposes and never passes `--yolo`, so upstream `permissions.json` stays enforced.

## Engine lifecycle

- **Lazy**: nothing starts at activation. The first tool call spawns the child, probes `--version`,
  and completes the MCP handshake (`initialize` → `notifications/initialized`).
- **Serialized**: a single queue in front of the child. The phone has one focus, so overlapping calls
  would interleave two actions. A call cancelled while queued never touches the engine.
- **Cancellation poisons the child**: an aborted or timed-out call sends
  `notifications/cancelled`, then kills the process after a short grace period. The engine restarts
  on the next call. Replaying a half-sent action is worse than paying for a restart.
- **Restart with backoff**: a crashed child is replaced on demand (0.5 s, 1 s, 2 s, …, capped at 30 s).
  More than `maxRestarts` failed _starts_ in a minute moves the engine to `crash-loop`: it stops
  retrying and the panel's restart button becomes the way out.
- **Explicit binary wins**: `bin` / `MIRROIR_BIN` / `DSH_MIRROIR_BIN` are authoritative; a typo fails
  with that path instead of silently running another binary. Everything else falls back to the bundled
  copy, then `~/.local/bin`, then `PATH` (`src/engine/bin.ts`).

## Bundled engine

`vendor/` holds three things: the binary, `engine.json` (the manifest the panel reads: version, digest,
bytes, source URL, licence) and the upstream `LICENSE`. Only the licence text is committed; the binary
and the manifest are produced by `pnpm vendor:engine` from `engine.pin.json`.

| Step                             | What it guarantees                                                                             |
| -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `engine.pin.json`                | the release, asset, tarball SHA-256, binary SHA-256 and licence are pinned in review           |
| `scripts/vendor-engine.mjs`      | the download matches the pin _and_ the release's `SHA256SUMS` before a byte lands in `vendor/` |
| `check-package --require-vendor` | a package that would ship without the engine cannot be published                               |
| `prepack`                        | same check on every pack; a cache hit needs no network                                         |
| panel                            | version, digest and source URL of the copy in use, plus why it is unusable when it is          |
| `test/engine-pin.test.ts`        | `BUNDLED_VERSION` = pin version = the version the catalogue baseline was generated from        |

Resolution details ([src/engine/bundled.ts](../src/engine/bundled.ts)): a copy that is missing, the
wrong size for its manifest, not executable (repaired with `chmod 755` when the package store allows
it), or built for another platform reads as unusable. The host gate decides whether anything runs at
all: on a Mac that is not Apple Silicon the plugin registers no tools, and the resolution chain is never
consulted. It never throws: this runs on the startup path, so a broken vendor tree has to become a
state the panel can explain.

**The engine cannot update itself.** `mirroir-mcp update` infers the install channel from the binary's
own path (`/Cellar/…`, `/node_modules/mirroir-mcp/…`, `/Claude Extensions/…`); a vendored path matches
none of them and the command refuses. `doctor` still prints "run `mirroir-mcp update`" when a newer
release exists, so `adaptDoctorForBundled` rewrites that line to "update the plugin" and appends one
note saying the engine is replaced with the plugin (`src/plugin/doctor.ts`). The panel shows the same
fact on its own card.

## Tool surface

Every tool is authored in `src/tools/specs.ts`: name, both-language description, parameter schema,
which upstream tool it calls, how its arguments map, its approval class and its read-back mode.

One execution pattern serves all of them (`src/tools/build.ts`):

1. validate arguments and map them (`spec.build`), so a malformed call never reaches the phone;
2. check the call against the installed engine's catalogue (see below);
3. refuse curated tools while the engine drives something that is not the iPhone;
4. read the screen first when the mode asks for a delta (skipped when `expect` already waits);
5. call the upstream tool;
6. read the screen again and append the `<surface>` block;
7. record the target a successful call leaves behind;
8. attach the first image block through `ctx.attachments` and return `{ text, image? }`, where
   `image` is the durable `ImageAttachmentRef` object the service returned (`attachmentId`,
   `mediaType`, `bytes`, `width`, `height`) — the host validates the value against the declared
   output schema and then puts that same object into the `image` content block.

### Catalogue preflight

`engine.catalog()` (one `tools/list` per child process, cached by the client) is checked before every
call: the tool must exist, and every argument name must appear in that tool's `inputSchema.properties`
(`target` is a registry-level argument and is always allowed). A parameter added in a newer release —
`tap.index`, `expect_change`, `read_clipboard`, `scroll_to_top` — therefore fails on an older engine with
"upgrade mirroir-mcp", not with an opaque upstream error. `iphone_raw` gains the same check, so a typo in
its `args` is caught by the plugin, and a removed tool fails with the available list.

### Target guard

Upstream can switch the engine to a macOS window (`switch_target`). The curated tools are iPhone-shaped,
so `src/tools/target.ts` remembers the target the plugin itself switched to, refuses curated calls with
`target-mismatch` while it is not the iPhone, and lets `iphone_raw`, `iphone_target` and `iphone_status`
through. `iphone_status` names the active target in that state. The guard resets when the engine process
changes: `Engine.snapshot().generation` increments on every successful start and is compared on each call.

## Read-back (`surface`)

`describe_screen` returns lines such as `- "Settings" at (115, 218)`. The plugin parses those lines
into element texts, deduplicates them, and compares the before/after lists:

```text
<surface>
Screen: 26 elements; new: 设置, 通用; gone: 相机, 照片.
Visible: 设置 · 通用 · 无线局域网 · …
</surface>
```

`delta` reads both sides, `after` reads the final screen only, `none` returns the engine's own text.
`screenChars` and `deltaMax` bound the block; a failed read degrades the block, never the action's own
result.

### Every read is classified

`describe_screen` does not always return a listing: the engine writes a marker instead when the capture
failed, text recognition did not run, the frame is a uniform fill, or the mirroring session is paused.
`classifyScreen` turns the reply into `ok | blank | failed | paused`, and the surface says which one it
is:

- no answer or `failed` — "Screen: could not be read …; the action's own result stands."
- `blank` — "Screen: blank — the device is transitioning; read again once it has drawn."
- `paused` — "Screen: iPhone Mirroring is paused; this frame shows the interruption, not the app."

None of those renders a difference. An unclassified read used to yield an empty element list, which a
set difference can only explain as "gone: everything": the reply told the model the screen had been
wiped when in fact nothing had been read.

### A stale frame is not "no change"

The mirror lags the device, so a read taken right after an action can still show the pre-action frame.
The after-read therefore asks for a steady frame (`settle_ms: 300`), and when the comparison finds no
change it reads once more with a longer settle (700 ms) before the reply claims nothing happened. The
retry costs time only on calls that already look like no-ops.

### OCR jitter is not a change

Two reads of an unchanged screen disagree on icon-area text and on the status bar. The difference
ignores elements with fewer than two letters (bullets, badges, counters, the clock) and pairs an
addition with a removal that is one edit away ("淘寶" vs "淘宝"), so neither is reported. The cost is
that a label which really changed by one glyph reads as no change; the `Visible` line still shows the
new text.

### What a page read's order actually is

`scroll: true` reads a page the way a person would: viewport by viewport, collecting every line it
meets. It reports those lines sorted by their `y` — and that `y` is the point **in the viewport the line
was seen in**, not down the page: two viewports' worth of points land in the same 0-766 range. The
lines of screen one and screen two therefore interleave, and the listing reads as two texts shuffled
together.

That looks like a formatting bug, and sorting is not the fix because sorting by `y` is exactly what the
engine already did. Measured on a real WeChat article (`scroll_count=2`, `total_offset=555`): the first
viewport's lines ran from y=127 to y=681, the second viewport's from y=425 to y=681, and the whole
listing was in ascending `y`. The plugin hands the lines on in that order, and says what the order
means: a bag of lines, not flowing prose.

What the plugin does change is the room a page read gets. It is bounded by `READ_LIMIT` (12,000
characters) instead of the 4,000 a glance gets, because at the glance limit a single article was cut
after its opening and the model went scrolling after text that had already arrived.

Reading order comes from the unit rather than from the listing: one `describe_screen` is one viewport,
in order, top to bottom, and that holds after any scroll. A long article reads as read, swipe, read.

### A gesture that cannot work says which one can

Some failures have a known cause and a known next move. A swipe is a drag, and content follows a drag at
about 140 points per second, so a slow one crosses a third of the screen and a web view can ignore it
entirely; `to_top` jumps by tapping the status bar, which an app has to opt into and WeChat does not;
`iphone_launch` pastes a name that has no Mac key, and that paste can fail with the app sitting on the
screen. Each of those replies ends with the primitive that does work, so one failed call does not become
a plan built on a gesture that never lands.

Three of them are retried rather than described, because the retry is the same act the user asked for:

- **A tap on an icon's name.** iOS draws the control above its name, and the name does not respond. When
  a tap by text matched and provably changed nothing, and the label's row looks like a row of controls
  (three or more short labels on one line, the same test the engine uses for its own icon rows), the
  plugin taps thirty points above the name once and reports whether that moved the screen. A word in a
  menu or a paragraph shares its row with prose, so it is never moved.
- **A launch whose paste did not land.** The plugin reads the screen and taps the app where it is
  already drawn — a Spotlight suggestion, a Home Screen icon — and only reports the paste failure when
  the app is nowhere to be seen.
- **A `to_top` whose status-bar taps were ignored.** The engine still answers "At the top". The plugin
  reads the window size from the engine's own orientation report and scrolls up by hand, a screen at a
  time, until the content stops moving, then says how far it got.

### Measured: one article, three runs

The same request — "open WeChat, go to 公众号, read the first article it is showing and tell me what it
says" — was given to a fresh agent with no other context, before and after the changes above:

| run                          | tool calls | wall clock      | outcome                                                                                                                   |
| ---------------------------- | ---------- | --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| before                       | 41         | 11 min, aborted | no summary: eight swipes at a page that had already reached its end, then a fall back to driving the Mac's window by hand |
| read limit and guidance only | 17         | 6 min           | summary, with four of the calls spent getting into WeChat                                                                 |
| with the three retries       | 10         | 2.5 min         | summary; the launch healed itself in one call, and no call repeated a gesture that cannot work                            |

The last run's own complaint is worth keeping: on the 公众号 page, OCR mixes the row of followed
accounts at the top with the timestamps of the cards below it, so text alone did not say which card the
"2 hours ago" belonged to. It took one `iphone_screenshot` to settle that. Text recognition is the
remaining rough edge, and a screenshot is the answer this plugin already points at.

## Approvals

The plugin does not prompt. It answers `tools/pre-execute` with `{ kind: 'ask' }` for the calls its
configuration marks as risky, and the host applies the session policy (`ask` → configured answerers,
fail closed when none exist; `never` → deterministic rejection), audits both outcomes, and renders the
prompt. `approvals: sensitive | all | none` decides which tools ask; read-only tools never do.

| `approvals`           | Asks for                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sensitive` (default) | `iphone_run`, `iphone_raw` (anything that changes the phone), `iphone_app` reset/restart, `iphone_record`, target switches, network changes, gestures, note writes |
| `all`                 | every action that changes the phone                                                                                                                                |
| `none`                | nothing; the engine's own `permissions.json` remains the only gate                                                                                                 |

A spec may override its class per call (`resolveApproval`): `iphone_app` asks for `reset` and `restart`
but not for the app switcher, and `iphone_target` asks for `switch` but not for `list`. For
`iphone_raw`, the engine's own `annotations.readOnlyHint` decides: a read-only upstream tool never
prompts, so exploring with `iphone_raw` stays cheap. Recording is the deliberate exception — upstream
calls it read-only because it does not touch the phone, but it writes a `.mov` on the Mac, so
`start_recording`/`stop_recording` always ask. A catalogue that cannot be read fails closed (asks).

The plugin never passes `--dangerously-skip-permissions`/`--yolo`; upstream `deny`, `blockedApps`,
`perApp` and `driving` rules stay enforced.

## Two clients, one phone

The engine warns on stderr when another process runs _the same binary path_. Shipping the engine makes
the cross-path case ordinary: a bundled copy and the user's Homebrew install are two paths, so neither
side of that warning sees the other and both can drive the phone. `src/plugin/peers.ts` therefore reads
the process table (`/bin/ps -axo pid=,command=`): keep the lines whose argv[0] is named `mirroir-mcp`
(or its `mirroir` alias), drop one-shot `doctor`/`update` runs, drop this plugin's own child (its PID
lives in the engine snapshot), and compare the peer's path with ours to tell "this install" from
"another install". Two honest fallbacks: when `ps` cannot be spawned (a sandboxed host answers EPERM),
the engine's run locks (`~/.mirroir-mcp/run/<pid>`, which upstream populates when it isolates a copy)
are scanned instead — that can only see fewer peers; and when neither source works the answer is "no
peers". A false alarm is worse than a missed one here: this feeds a warning, not a lock. Results are
cached for a minute because the card polls every five seconds.

## Panel and its trust boundary

`webServer.register({ kind: 'exact', path: '/dsh-iphone-mirroring/panel', handler })` serves JSON to
the plugin card. The handler refuses anything that is not a loopback peer with a loopback `Host`, and
a cross-site `Origin`; POST bodies must be JSON under 4 KiB. Actions are limited to: run `doctor`,
probe the connection, restart the engine, copy the install command. The state it returns adds the
bundled engine's status and the peer scan to what the engine reports.

## Host contracts

`src/dsh/contracts.ts` mirrors the DSH shapes this plugin uses (tool definitions, `tools/pre-execute`,
attachments, skills, web routes, `ctx.effect`/`inject`/`get`/`on`), verified against DSH 0.2.2-rc.5.
Keeping them local is what makes the plugin dependency-free: a linked checkout installs and runs
without `node_modules`.

## Drift

`docs/upstream-tools.json` is generated from a real engine by `scripts/sync-upstream.mjs` (spawned with a
throw-away `HOME` whose `permissions.json` allows every tool, so the catalogue is not shaped by the
developer's own permissions). It records names, parameters, required flags, the read-only annotation and
the description length. `pnpm test` fails when a curated tool calls a tool or argument the baseline does
not list; `pnpm check:upstream` re-probes the installed engine and fails on added/removed tools, changed
parameters, required flags, annotations or engine version.

The baseline's `server.version` must equal `engine.pin.json`'s `version` and `BUNDLED_VERSION`
(`test/engine-pin.test.ts`, `scripts/check-package.mjs`), so "validated against" cannot quietly mean
two different engines. `.github/workflows/upstream.yml` runs weekly on an arm64 runner: when upstream
publishes a newer release it re-pins (`vendor-engine.mjs --bump`), regenerates the baseline, and opens
a pull request whose body lists the drift — a reviewed commit instead of a red build or a silent
green.

## Extending the engine

The tool layer depends on the `Engine` facade, not on MCP: `call`, `catalog`, `health`, `snapshot`,
`restart`, `close`. A future `HttpEngine` (the binary's `serve` mode with a bearer token) or a native
implementation can replace `McpStdioClient` without touching tools, approvals, the skill or the panel.
