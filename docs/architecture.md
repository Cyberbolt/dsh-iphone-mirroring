# Architecture

The plugin is three layers over one child process. Each layer has one job, and only the lowest one talks
to the native engine.

```text
DSH host
└─ plugin row `iphone-mirroring`          src/index.ts · src/plugin/apply.ts
   ├─ tools (24)                          src/tools/specs.ts → build.ts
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
| Tools in every request | 45                                       | 24, ≈4.5k tokens of schema instead of ≈11.5k                                   |
| Names / descriptions   | `mcp__mirroir__describe_screen`, English | `iphone_screen`, English (model-facing prose has one language)                 |
| Risk gate              | upstream `permissions.json` only         | + DSH approval prompts per tool class (`ask` / `never`, audited)               |
| After an action        | read the screen again                    | the reply carries `<surface>`: the screen now, what appeared, what disappeared |

The numbers were measured with `mirroir-mcp 0.53.0` on both sides (name + description + parameter
schema; 4 chars per token): the 24 curated tools total 17,883 characters, ≈4.5k tokens. Every spec is
authored here and every spec registers, so the surface is fixed; `src/tools/specs.test.ts` asserts the
budget, so it cannot drift silently. The curated surface is what a model actually needs to work a
phone; the rest stays reachable through `iphone_raw`. The plugin used to gate nine of the 24 behind an
`advancedTools` setting and dropped that gate in 0.7.0: it saved ≈1.4k tokens per request while hiding
`long_press` and `drag`, which are everyday iOS actions, and a default-off switch is a capability the
model does not know exists. This reasoning is for maintainers — the README states the benefit without the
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

Every tool is authored in `src/tools/specs.ts`: name, description, parameter schema,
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

### How a page read is walked

The engine can walk a page for you (`describe_screen` with `scroll`), and it reports that walk in
screen order: the lines of one viewport and the lines of the next already share the same `y` range, so
they interleave, and reading order cannot be recovered afterwards. Measured on a real WeChat article
(`scroll_count=2`, `total_offset=555`): the first viewport's lines ran from y=127 to y=681, the second's
from y=425 to y=681, all in one ascending list. Sorting by `y` is what the engine already did; there is
no page offset to sort by.

So `scroll: true` is walked by the plugin instead, and the engine's walk is kept as the fallback for
surfaces where a drag does not scroll:

1. The engine is asked for **one** screen, with points. That first read is the read the call already
   pays for, so the walk costs nothing extra to start.
2. The plugin drags most of the window and reads the next screen, then keeps only the lines the
   previous screen did not show. Measured on a WeChat article: a drag from 85% to 12% of the window
   (559 points of finger travel, 400 ms) moved the page 476 points, 62% of the window — against the
   390 points, 51%, that a 400-point drag by hand produced, and without the momentum a flick adds.
   The screens overlap on purpose — the overlap is what keeps a line from falling between two reads,
   and it is also the check on the join: a screen that shares nothing with the one before it means the
   drag outran the read, so the walk stops and the reply says lines may be missing at that join
   instead of presenting a page with a silent hole.
3. The status bar is dropped from every screen. Its clock ticks between screens, which would read as
   new text on every step and defeat both the end check and the overlap.
4. The read after each drag repeats until two reads agree. A walk keeps its points even when the caller
   asked for `text_only`: without each line's `y` nothing can be seen to move. Measured: with `text_only`
   passed through, every line lost its points, the walk declined on its first step, and the reply fell
   back to the engine's own page listing. The page the walk answers with carries no points either way, so
   the caller gets the text it asked for; the engine's listing, when it is the fallback, is stripped of
   its points to honour the same request. Content follows a drag at about 140 points
   per second, so a drag across most of the window can still be moving a second later, and a mid-scroll
   frame stitched into the page would be worse than a slow read.
5. A screen only counts if the page **moved**: a line the previous screen also showed has to be higher
   up now. "Anything new on screen?" is not the test, because a carousel banner, a clock and a live
   widget all change while the page stands still. Measured on Safari: the banner rotated on every read,
   so a walk that asked only for new text reported three screens without ever scrolling one — the
   reply said `screens=3` and the page never left its top.
6. The walk has a budget (40 seconds) and stops inside it with what it has. The tool's own timeout is
   90 seconds, and a measured `max_scrolls: 8` walk ran into it and returned nothing at all — every
   screen it had paid for was lost with the error.

When the first drag moves nothing there is no join to make, and the walk asks whether the surface or the
_input path_ is what refused. Measured on macOS 26.6.1 with engine 0.53.0: the engine's default
window-records path lands taps, typing, launching and Home-Screen paging, but a scroll into a Safari page
or into the App Library moved nothing at all — under a drag, a flick, a slow `drag`, the space key, the
engine's own `scroll_to` (nine scrolls) and its own walk alike — while the very same gesture with the
engine on HID input scrolled at once. So the walk retries itself once on HID input before giving up: the
switch costs an engine restart and brings iPhone Mirroring to the front for the call, and the reply says
both. Only when HID moves nothing either does the engine's own walk answer instead — bounded at 40
seconds, because it can be just as slow. That answer is only taken when the engine says it _measured_ the
page move: its `_meta` carries `total_offset`, and `total_offset=0` is how it reports a walk
that revealed nothing — filed under `stop_reason=end_of_content`, the same word it uses for a page that is
really over. Measured on Safari: the engine walked, moved nothing, and reported `scroll_count=1
stop_reason=end_of_content total_offset=0` with every line still at the point it already had; handing that
back reads as a page that ended when the page never left its top. So a zero offset is treated as no walk at
all, and the screen the call already paid for is what comes back, in the plugin's own shape with
`stopped=no-move` so a short page is not mistaken for a walk that was cut. That reply now means what it
says: on this Mac it is what a page really at its end answers, since a page that could be scrolled was
walked on HID input a moment earlier. The engine's walk also de-duplicates by text, and a list repeats text
across its lines (three chats showing `16:37`), so when its answer holds nothing the screen did not
already have, the screen itself is what the reply carries. The reply carries the page as text plus a `_meta:` line saying how many
screens it took, and whether the caller's bound or the budget is what ended the walk (`stopped=`) — so
a short page is never confused with a walk that was cut. The points are deliberately left out: every screen after the first was read after the
page moved, so the points of the page's own lines are gone, and a tap needs the screen in front of it —
which is a plain read away.

A page read is bounded by `READ_LIMIT` (12,000 characters) instead of the 4,000 a glance gets: at the
glance limit a single article was cut after its opening, and the model went scrolling after text that
had already arrived.

### A line of the screen, not just an element

A list or an inbox draws an account's name and the time it was received on one line, at the same `y`.
An element listing flattens that: the name and the time arrive as two entries among forty, and which
card the time belongs to is gone. A measured acceptance run lost a screenshot to exactly this.

So a screen read keeps the listing as the engine gave it — points included, because taps need them —
and adds `Lines that hold more than one thing` under it: every row that carries more than one element,
its `y`, and what is on it from left to right. Rows above `CHROME_MAX_Y_PT` are left out, since the
status bar is the one row nobody is asking about, and a screen with one thing per line (an article, a
dialog, a settings list) adds nothing at all.

Two measured details decide whether that block can be trusted. Rows are joined by distance, not by
`floor(y / 8)`: a chat's name sits at y=173 and its time at y=170, which rounded into different buckets,
and five real pairs on one WeChat screen went missing that way. And the listing is read without its
usual per-text dedupe, because the same text is on several lines — two chats both showed "14:31", so
the second one lost its time.

A row of a grid is not one thing on a line. The Home Screen draws four apps at one `y`, at an even
pitch, and those slots are neighbours rather than parts of one item; grouping them reported twelve
lines of OCR fragments. So a row whose parts are evenly spaced is left out, and a screen that is mostly
grid (the Home Screen, the App Library) adds nothing at all. The tab bar at the bottom is the same
shape, and the engine announces it ("`Tab bar:`" in its hints), so that row is dropped as chrome
rather than reported as a line holding four sections.

### The input path, and the scroll that never arrived

The engine can put input into iPhone Mirroring two ways, and the difference decided a whole day of debugging.

- **Window records** (the engine's default on macOS 26): events are posted to the mirroring process stamped
  with its window, so the user's front app stays in front and their pointer never moves.
- **HID input**: the real pointer is warped into the window and the events go in at the system HID tap —
  the path every macOS delivers, at the cost of iPhone Mirroring coming to the front for the call. The
  engine restores the pointer afterwards; it does not hand the front app back.

Measured on macOS 26.6.1 with engine 0.53.0, window records land taps, typing, launching and Home-Screen
paging, and a scroll into a **Safari page or the App Library** moves nothing at all. The same gesture on
HID scrolls at once. Every "the page did not move" measurement in this document — a drag at three speeds,
a flick, a slow `drag`, the space key, nine `scroll_to` scrolls, the engine's own walk reporting
`total_offset=0` — was taken on window records, and read at the time as "this iPhone cannot scroll a web
page". It can. The path never delivered the scroll.

So the plugin's `inputPath` setting decides (`auto` by default):

- **`auto`** keeps window records, and moves the engine to HID for the calls that must scroll — a swipe
  whose reply says the screen did not move, `iphone_scroll_to`, and a `scroll: true` read whose first
  drag moved nothing — then moves it back. Each switch restarts the engine (the setting is read once per
  process) and is reported in the reply, so the caller can see why iPhone Mirroring came to the front.
- **`hid`** starts on HID: scrolling always works, and every call pays the focus cost.
- **`window`** never leaves window records: the front app is untouched and scrolling silently cannot work.

### A gesture that cannot work says which one can

Some failures have a known cause and a known next move. A swipe is a drag, and content follows a drag at
about 140 points per second, so a slow one crosses a third of the screen and a web view can ignore it
entirely; `to_top` jumps by tapping the status bar, which an app has to opt into and WeChat does not;
`iphone_launch` pastes a name that has no Mac key, and that paste can fail with the app sitting on the
screen. Each of those replies ends with the primitive that does work, so one failed call does not become
a plan built on a gesture that never lands.

And when no primitive works, the reply says so instead of naming another. That is what a page read that
moved nothing answers: `stopped=no-move`, with the measurement named, and a sentence telling the caller
not to send the swipe again. An answer that admits it cannot reach the rest of the page is worth more
than a smooth-looking page that is one screen long. What it must not do is blame the phone when the
blame belongs to the input path — see _How a page read is walked_, where the same measurement first
read as "this device cannot scroll a web page" and was really the window-records path refusing the
scroll.

Three of them are retried rather than described, because the retry is the same act the user asked for:

- **A tap on an icon's name.** iOS draws the control above its name, and the name does not respond. When
  a tap by text matched and provably changed nothing, and the label's row looks like a row of controls
  (three or more short labels on one line, the same test the engine uses for its own icon rows), the
  plugin taps thirty points above the name once and reports whether that moved the screen. A word in a
  menu or a paragraph shares its row with prose, so it is never moved. The retry also runs when the
  no-op arrives as an engine _error_ rather than an answer — `expect_change` turns "the screen read the
  same" into a failure, which is exactly the call that needs the retry. Measured: a tap on a Home
  Screen folder's name with `expect_change` failed, and the folder opened only when the point was
  tapped by hand.
- **A URL that never reached the address bar.** `open_url` launches Safari through Spotlight
  before it touches the address bar, and that lookup asks for the app by the English name "Safari".
  A phone that draws "Safari浏览器" answers with nothing, so the call dies before the URL is typed —
  measured: every `iphone_launch({ url })` on this device failed that way, and the model went looking
  for Safari on the Home Screen that Spotlight had been showing. The plugin does the missing step
  itself: bring the browser to the front (the label on the screen, or Spotlight's answer to the typed
  name), tap the address bar itself, type the URL (ASCII, so it is typed rather than pasted), press
  Return, and report the screen the navigation left
  only when the page's own address is on it. A changed screen is not a loaded page: measured, one call
  reported the URL opened while the browser sat on a Google search page. The read also waits for the
  navigation to settle — the frame right after Return is still the previous page (measured: opencode's
  console page was on screen while the address bar already said zh.wikipedia.org), so the screen that
  is reported is one that changed from the page before Return and then stopped changing. A frame whose
  only difference is the address bar does not count as the arrival either: measured again, the reply's
  surface carried the previous page's results under the new address — two elements changed, the address
  and its reload glyph — while the page that did arrive replaced a dozen. Counting elements on their own
  was not enough a third time: the previous article came back under the new address because its rotating
  banner and its ticking clock supplied four changes by themselves. So a settled frame has to change 40%
  of the screen (never fewer than four elements), and when nothing proves the arrival inside the loop one
  last read is taken instead of handing back the frame that was only the address bar.
  The bar is found where it is drawn — in the bottom band of the screen, carrying the page's host
  ("opencode.ai") or the start page's placeholder — because Cmd+L does not reach it: measured on an
  iOS 26 mirroring session, Cmd+L answered "pressed command+l" and changed nothing, with no keyboard
  and no layout shift, and every character typed afterwards went nowhere. A browser already in front
  is used as it stands, since its address bar is the next tap's target anyway: measured, with Safari
  open on a page, the label search found no "Safari" (the page was drawn instead) and Spotlight's
  route came back empty, so the call answered with advice rather than typing the URL into the browser
  it was looking at.
  The label is matched as a _prefix_ and the **topmost** one wins: a measured Spotlight screen for
  "Safari" held the app as "Safari浏览器" at y=189, a Siri suggestion "Safari" at y=268 and two App
  Store rows below it ("App-Safari浏览器"). An exact-name match chose the suggestion, and the call
  landed in the App Store; the ranked answer is the app. What a top hit responds to is its _icon_:
  tapping the name of that measured hit opened the App Store's Safari page, and the icon thirty points
  above it opened Safari — so the icon is tried first there.
- **A launch Spotlight could not complete.** The paste may not land, or Spotlight may answer with
  something that is not the app ("Spotlight lists no app as its top result … the app may not be
  installed", which is a guess, not a fact — an app inside a folder is invisible to Spotlight). The
  plugin reads the screen the failure left behind and taps the app where it is already drawn, and
  only reports the failure when the app is nowhere to be seen. When the iPhone's own paste-permission
  prompt held the paste, answering it only lets the text through, and the app is still sitting
  unopened behind a search screen — a measured call reported "the paste landed" and left WeChat one tap
  away. So the call finishes the launch itself: Return first (the move the engine declined to make,
  because it could not confirm the top result), then a tap on the result the paste produced, and when
  neither moved the screen it says the app did not open instead of leaving a half-done call looking
  finished. The row decides the point: a result
  row in Spotlight is opened by its own text, a Home Screen icon by the control above its name, and
  when the row settles neither the other point is tried after a miss — one wasted tap is cheaper than
  sending the model to hunt for an icon that is already on the screen. A refusal from the engine's own
  permissions config is not retried this way: that one is policy, not a miss.
- **A `to_top` whose status-bar taps were ignored.** The engine still answers "At the top". The plugin
  reads the window size from the engine's own orientation report and scrolls up by hand, a screen at a
  time, until the content stops moving, then says how far it got.

### The paste alert the engine cannot see

Typing, `iphone_launch` by name, a `type:` step in `iphone_run` and Cmd+V all put Mac pasteboard content
on the phone, and iOS covers the app with its paste-permission alert until someone answers it. The
engine knows nothing about that alert: it polls the screen for the pasted run and reports a failure that
blames Universal Clipboard and Handoff. `src/tools/consent.ts` recognises the alert from a
`describe_screen` listing — a whole-label match on a known allow button (so `不允许粘贴` is never read
as `允许粘贴`), corroborated by a deny label or a title fragment on the same screen — and the call taps
the allow button by its label, falls back to its point, and re-reads the screen before deciding. A
prompt left over from an earlier call is answered before the action, so the action lands on the app and
not on the alert. A `type_text` that saw nothing is replayed once, because nothing landed and nothing
can duplicate; screen evidence outranks the engine's verdict. `pasteConsent: 'off'` turns the tapping
off, and the failure then carries the screen and names the button to press.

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

## Configuration surface

The row accepts ten keys, but only one is a decision a user has to make: `approvals` (what may pause for
a confirmation). It is the only key in the bundle patch and the only control on the plugin card. The
`advancedTools` key the row used to accept was removed in 0.7.0; a profile that still carries it gets one
warning at activation and the next save from the card drops it.

The other nine tune the engine process or the read-back (`bin`, `surface`, `screenChars`, `deltaMax`,
`pasteConsent`, `inputPath`, `timeoutMs`, `startTimeoutMs`, `maxRestarts`). They stay accepted so a
developer can escape a bad default, but they are not part of the product's configuration UI: as controls
they would move YAML complexity into a settings page without telling the user anything they need to run
the phone.

Writes go through the host's configuration editor — `ctx.get('configEditor').edit(entry, change)` with
`entry` from `ctx.fiber` — never through this plugin reading and rewriting the profile patch. Because the
bundle patch declares only the user key, a save writes that plus any advanced override the user set by
hand, so a later change to an internal default still reaches an install that used the card. A removed
key is the exception: the save drops it, because it no longer means anything.

## Approvals

The plugin does not prompt. It answers `tools/pre-execute` with `{ kind: 'ask' }` for the calls its
configuration marks as risky, and the host applies the session policy (`ask` → configured answerers,
fail closed when none exist; `never` → deterministic rejection), audits both outcomes, and renders the
prompt. `approvals: sensitive | all | none` decides which tools ask; read-only tools never do. It is set
on the plugin card, and a save restarts the row, which rebuilds the registration-time gate.

| `approvals`           | Asks for                                                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sensitive` (default) | `iphone_run`, `iphone_raw` (anything that changes the phone), `iphone_app` reset/restart, `iphone_record`, target switches, network changes, gestures, note reads and writes |
| `all`                 | every call that is not read-only, including `iphone_clipboard` and `iphone_target` list                                                                                      |
| `none`                | nothing; the engine's own `permissions.json` remains the only gate                                                                                                           |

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
the plugin card. Two fences run before anything else. The route's own comes first: it refuses anything
that is not a loopback peer with a loopback `Host` and a cross-site `Origin`, so a hostile page never
reaches the host's credential check. Then the Host's `ctx.connection.requestRejection` runs — the same
admission every DSH route asks for, adding Connection's Host/Origin fence and requiring an authenticated
browser session, so a caller without the login-token cookie is refused with 401 and a cross-site caller
with 403. A check that throws fails closed (403). The route is registered only where both `webServer` and
`connection` exist, which is why `engines.dsh` names the release that ships this API; a host without
them gets no panel and one warning, never an unauthenticated route. POST bodies must be JSON under 4 KiB.
Actions are limited to: run `doctor`, probe the connection, restart the engine, copy the install command,
and save the user setting. The save action validates the patch itself (only `approvals`), hands it to the
configuration editor, and returns the editor's refusal verbatim; it never writes the profile patch and
never reports success it did not get. The state it returns adds the bundled engine's status, the peer
scan and `configWritable` to what the engine reports.

## Host contracts

`src/dsh/contracts.ts` mirrors the DSH shapes this plugin uses (tool definitions, `tools/pre-execute`,
attachments, skills, web routes, `ctx.connection.requestRejection`, `ctx.fiber.entry`,
`configEditor.edit`, `ctx.effect`/`inject`/`get`/`on`), verified against DSH 0.2.2-rc.5. Keeping them
local is what makes the plugin dependency-free: a linked checkout installs and runs without
`node_modules`. `engines.dsh` is `>=0.2.2-rc.5` — the release that already ships `requestRejection` —
with no upper bound, so a newer DSH is admitted rather than blocked by a range that cannot know about
it; a breaking change shows up here, in the mirrored contracts, instead.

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
