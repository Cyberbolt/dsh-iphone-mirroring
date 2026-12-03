# Third-party notices

This package is MIT-licensed (see [LICENSE](LICENSE)). It **redistributes one third-party binary**
inside `vendor/` and **drives** it at runtime.

## mirroir-mcp (redistributed)

- Project: <https://github.com/jfarcand/mirroir-mcp>
- Licence: Apache License 2.0; the full text ships as
  [vendor/LICENSE.mirroir-mcp](vendor/LICENSE.mirroir-mcp)
- Version: 0.53.0 (release tag `v0.53.0`)
- Asset: `mirroir-mcp-darwin-arm64.tar.gz` from
  <https://github.com/jfarcand/mirroir-mcp/releases/download/v0.53.0/mirroir-mcp-darwin-arm64.tar.gz>
- Binary: an **unmodified** copy of that release asset (`mirroir-mcp`, Apple Silicon), 8,208,888 bytes,
  SHA-256 `d57de1af8733ca71d62e8b3ffc33485924e23e73cc11f33182c41fc2f2ecb226`
- Tarball: SHA-256 `24b05b858b8ae919dd38b6ee41e676a0cbc900c925a6d42d5f204f00d846fcf3`, which is the
  digest the release publishes in its `SHA256SUMS`
- Role: the native engine this plugin spawns over stdio JSON-RPC. It provides screen capture, OCR,
  accessibility-driven input and the device-specific behaviour.
- Why it is shipped: so installing this plugin is one step instead of two. `engine.pin.json` pins the
  release and both checksums, `scripts/vendor-engine.mjs` verifies them before a pack, and the plugin
  panel shows the version, digest and source URL of the copy in use.
- Apache-2.0 §4 obligations, as this package meets them: the licence text travels with the binary
  (the release publishes no NOTICE file), the binary is unmodified so there are no changes to state,
  and no upstream trademark is used to endorse this package.
- Updates: the copy is replaced when this plugin is updated. `mirroir-mcp update` cannot work from
  `vendor/` — the engine infers its install channel from its own path — so the panel says to update
  the plugin instead.
- The plugin's tool descriptions, skill text and panel are original prose written for this plugin;
  they are not copies of the upstream manual.

## DeepSeek Harness

- Role: the host application whose plugin contracts (`ctx.tools`, `ctx.skills`, `ctx.webServer`,
  `ctx.attachments`, `tools/pre-execute`) this plugin implements against. DSH is a separate product
  distributed by its own terms; the shapes used are mirrored in `src/dsh/contracts.ts` and verified
  against the installed release.

## Development-only dependencies

`typescript`, `vitest`, `eslint`, `@eslint/js`, `typescript-eslint`, `prettier` and `@types/node` are
devDependencies used to build and test this repository. They are not shipped in the published
package and carry their own licences (MIT / Apache-2.0 / BSD-2-Clause respectively).

## Artwork

`icon.svg` and `docs/preview.svg` were drawn for this project and are distributed under the same MIT
licence as the package.
