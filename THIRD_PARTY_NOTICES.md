# Third-party notices

This package is MIT-licensed (see [LICENSE](LICENSE)). It **depends on** and **drives** the following
third-party software at runtime; none of it is redistributed inside this package.

## mirroir-mcp

- Project: <https://github.com/jfarcand/mirroir-mcp>
- Licence: Apache License 2.0
- Role: the native engine this plugin spawns over stdio JSON-RPC. It provides screen capture, OCR,
  accessibility-driven input and the device-specific behaviour; this plugin does not ship, modify or
  relicense any part of it.
- The plugin's skill text and tool descriptions are original prose written for this plugin; they are
  not copies of the upstream manual.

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
