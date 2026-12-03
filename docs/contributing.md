# Contributing

The plugin is three layers over one child process; [architecture.md](architecture.md) is the reading
guide for the design. This page is the working setup: what to run, where things live, and the two
workflows that need a version bumped in more than one place.

## Setup

Node.js 24 and pnpm. Nothing else is installed at runtime — the plugin ships with zero dependencies, so
a linked checkout needs no `node_modules` to activate.

```sh
pnpm install
pnpm vendor:engine   # downloads the pinned engine into vendor/ and verifies it
```

`vendor:engine` needs the network the first time. A checkout that never ran it still works: the plugin
falls back to `~/.local/bin/mirroir-mcp` or `PATH`, and `check:package` only notes the missing copy.

## Checks

| Command               | What it covers                                                                    |
| --------------------- | --------------------------------------------------------------------------------- |
| `pnpm check`          | build, typecheck, lint, unit tests, then the package shape in `check-package.mjs` |
| `pnpm check:publish`  | `check` with the engine required; a tarball without `vendor/` is not publishable  |
| `pnpm check:engine`   | re-verifies `vendor/` against `engine.pin.json`, offline                          |
| `pnpm check:upstream` | re-probes the installed engine against `docs/upstream-tools.json`                 |
| `pnpm e2e`            | read-only calls against the real engine (the phone must be mirroring)             |
| `pnpm format:check`   | prettier over everything not in `.prettierignore`                                 |

`check-package.mjs` is the file that enforces the shape of what we publish: manifest fields, the file
list, locale parity between `en.json` and `zh.json`, the detail document each locale names, the
icon, the bundle patch, the vendored engine, and the phrases this README has to keep (a tool name, the
engine, the patch file, Apple Silicon). When it fails, the message names the file it read.

## Layout

| Path          | What lives there                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| `src/engine/` | the child process: binary lookup, NDJSON JSON-RPC, restarts, result and error shapes                          |
| `src/tools/`  | the tool specs, the curated surface, read-back and the target guard                                           |
| `src/plugin/` | activation, config resolution and the settings write, approvals, the skill manual, the panel route and doctor |
| `client/`     | the browser bundle for the plugin card                                                                        |
| `locale/`     | `en.json` and `zh.json`; the two files must keep exactly the same keys                                        |
| `docs/`       | architecture and this page, each with a Chinese copy under `docs/zh/`                                         |
| `scripts/`    | vendoring, upstream sync, the package check, and the live e2e run                                             |

## The engine pin

`mirroir-mcp` is redistributed, not developed here. Three files have to agree:

- `engine.pin.json` — release tag, tarball URL, tarball digest, the member to extract, the binary's
  digest and size, and the Apache-2.0 text.
- `vendor/engine.json` — written by `vendor:engine`, read by the panel to show which engine is in use.
- `THIRD_PARTY_NOTICES.md` — the redistributed version and binary digest, for both the plugin notes and
  the Apache-2.0 text.

To move the engine: bump the pin, run `pnpm vendor:engine`, run `pnpm sync:upstream` so
`docs/upstream-tools.json` matches the new tool catalogue, then `pnpm check:publish`. The notices, the
README's engine badge and the `BUNDLED_VERSION` constant are the places that name the version by hand;
a test or the weekly `upstream.yml` run catches the ones that drift.

The binary itself is never committed. `.gitignore` keeps `vendor/` out of git; the publish workflow
vendors it before packing and asserts it is in the tarball.

## Publishing

`publish.yml` runs on every push to `main` and can be dispatched from `main`; its first step refuses any
other ref, because the job holds the token that writes the release. npm publishing goes through a
trusted publisher bound to this repository and that filename, so there is no token in the repo. It
publishes when the version in `package.json` is not on the registry yet, and refuses anything in the
`0.0.0-*` range the placeholder releases use.

The same job then tags that version and publishes the GitHub release for it:

- tag and title `v<version>`, with notes generated from the pull requests merged since the previous
  release;
- the tag is created through the Git References API and points at the commit npm recorded for that
  version (`gitHead`); right after a fresh publish the registry has not served that field yet, so it
  falls back to the workflow's own commit;
- a version with a suffix such as `0.8.0-rc.1` becomes a prerelease.

The tag is deliberately not created by `gh release create --target`. When the tagged commit's
`.github/workflows/` tree differs from the default branch tip, the Releases API asks for the `workflows`
scope, which a `GITHUB_TOKEN` cannot hold, and answers `HTTP 403: Resource not accessible by
integration`. A ref created through the API is not a receive-pack push, so `contents: write` is enough,
and the release then reuses that tag.

That step is idempotent and also runs when npm already had the version, so re-running the workflow
repairs a tag or release that was missed, and a merge that does not bump the version still guarantees
the release for the current version exists. A tag that exists at another commit fails the run instead of
being retagged.

The repository has to allow the write the job asks for: **Settings → Actions → General → Workflow
permissions** must be "Read and write". The `permissions:` block in the workflow can narrow that default
but not widen it, so under the read default every write — `gh release create`, `git/refs` — is refused
as `HTTP 403: Resource not accessible by integration` no matter what the file requests. A re-run keeps
the permission snapshot of the run it replays, so changing the setting only takes effect on the next
push to `main`.

A release is therefore: bump `package.json`, merge to `main`, watch the workflow. The run publishes the
version to npm and publishes `v<version>` on GitHub; re-running it changes nothing when both exist.

## Docs and style

- Documentation is written in English first, with a Chinese copy that keeps the same section order:
  `README.zh.md` for the README, `docs/zh/` for the rest.
- Tool descriptions, parameter descriptions and reply text are product surface, not documentation: the
  model reads them on every request, so they stay short and English-only. Chinese belongs to what a person
  reads: the `README.zh.md` and `docs/zh/` copies, `locale/`, and the panel.
- Prettier formats everything outside `.prettierignore`; `pnpm check` is the gate before a commit.
