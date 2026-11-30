# Architecture

The plugin is three layers over one child process. Each layer has one job, and only the lowest one talks
to the native engine.

```text
DSH host
└─ plugin row `iphone-mirroring`          src/index.ts · src/plugin/apply.ts
   ├─ tools (13, +4 advanced)             src/tools/specs.ts → build.ts
   ├─ approval guard                      src/plugin/approvals.ts   (tools/pre-execute)
   ├─ skill `iphone-mirroring`            src/plugin/skill-manual.ts
   ├─ panel route + doctor                src/plugin/panel.ts · doctor.ts
   └─ Engine                              src/engine/engine.ts
      └─ McpStdioClient                   src/engine/client.ts  (NDJSON JSON-RPC 2.0)
         └─ spawn `mirroir-mcp` (lazy, one child)
```

## Why the engine is a separate process

`mirroir-mcp` is a signed Swift executable whose macOS permissions (Screen Recording, Accessibility)
belong to the app that spawns it. Re-implementing that layer in the plugin would mean owning TCC
re-authorization, OCR heuristics and device behaviour. The plugin therefore only _finds_ the installed
binary and speaks its wire protocol. In return: no vendored binary, no second release pipeline, and the
user's existing permission grant keeps working.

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
  with that path instead of silently running another binary (which would move the permission grant).

## Tool surface

Every tool is authored in `src/tools/specs.ts`: name, both-language description, parameter schema,
which upstream tool it calls, how its arguments map, its approval class and its read-back mode.

One execution pattern serves all of them (`src/tools/build.ts`):

1. validate arguments and map them (`spec.build`), so a malformed call never reaches the phone;
2. read the screen first when the mode asks for a delta (skipped when `expect` already waits);
3. call the upstream tool;
4. read the screen again and append the `<surface>` block;
5. attach the first image block through `ctx.attachments` and return `{ text, image? }`.

`iphone_raw` resolves its upstream name at call time and validates it against the engine's
`tools/list`, so upstream additions are reachable without a plugin release, and a removed tool fails
with the available list instead of a JSON-RPC error.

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

## Approvals

The plugin does not prompt. It answers `tools/pre-execute` with `{ kind: 'ask' }` for the calls its
configuration marks as risky, and the host applies the session policy (`ask` → configured answerers,
fail closed when none exist; `never` → deterministic rejection), audits both outcomes, and renders the
prompt. `approvals: sensitive | all | none` decides which tools ask; read-only tools never do.

## Panel and its trust boundary

`webServer.register({ kind: 'exact', path: '/dsh-iphone-mirroring/panel', handler })` serves JSON to
the plugin card. The handler refuses anything that is not a loopback peer with a loopback `Host`, and
a cross-site `Origin`; POST bodies must be JSON under 4 KiB. Actions are limited to: run `doctor`,
probe the connection, restart the engine, copy the install command.

## Host contracts

`src/dsh/contracts.ts` mirrors the DSH shapes this plugin uses (tool definitions, `tools/pre-execute`,
attachments, skills, web routes, `ctx.effect`/`inject`/`get`/`on`), verified against DSH 0.2.2-rc.5.
Keeping them local is what makes the plugin dependency-free: a linked checkout installs and runs
without `node_modules`.

## Extending the engine

The tool layer depends on the `Engine` facade, not on MCP: `call`, `catalog`, `health`, `snapshot`,
`restart`, `close`. A future `HttpEngine` (the binary's `serve` mode with a bearer token) or a native
implementation can replace `McpStdioClient` without touching tools, approvals, the skill or the panel.
