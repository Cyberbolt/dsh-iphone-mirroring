/**
 * The engine pin, the catalogue baseline and the vendored payload have to agree.
 *
 * Three places name the engine this plugin was validated against: `engine.pin.json`
 * (what is downloaded), `docs/upstream-tools.json` (the catalogue that was
 * generated from it) and `BUNDLED_VERSION` (what the runtime reports). If they
 * drift apart, "validated against 0.53.0" quietly means two different binaries,
 * so this test is the contract between them — and it reads only files, so it runs
 * on any platform and in a checkout that never vendored a binary.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUNDLED_VERSION } from '../src/engine/bundled.js';
import { SUPPORTED_ARCH, SUPPORTED_PLATFORM } from '../src/engine/platform.js';

const root = fileURLToPath(new URL('../', import.meta.url));

interface Pin {
  readonly name: string;
  readonly version: string;
  readonly repository: string;
  readonly release: string;
  readonly platform: string;
  readonly arch: string;
  readonly asset: string;
  readonly url: string;
  readonly tarballSha256: string;
  readonly member: string;
  readonly vendoredTo: string;
  readonly manifest: string;
  readonly binarySha256: string;
  readonly binaryBytes: number;
  readonly license: { readonly spdx: string; readonly file: string };
}

function readJson<T>(relative: string): T {
  return JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8')) as T;
}

const pin = readJson<Pin>('engine.pin.json');

describe('engine pin', () => {
  it('pins the version the catalogue baseline was generated from', () => {
    const baseline = readJson<{ server: { version: string } }>('docs/upstream-tools.json');
    expect(pin.version).toBe(baseline.server.version);
    expect(BUNDLED_VERSION).toBe(pin.version);
  });

  it('describes one release, one asset and one architecture', () => {
    expect(pin.release).toBe(`v${pin.version}`);
    expect(pin.asset).toBe(`${pin.name}-${pin.platform}-${pin.arch}.tar.gz`);
    expect(pin.url).toBe(`${pin.repository}/releases/download/${pin.release}/${pin.asset}`);
    expect(pin.member).toBe(pin.name);
    expect(pin.platform).toBe('darwin');
    expect(pin.arch).toBe('arm64');
  });

  it('ships for the only host the plugin supports', () => {
    const manifest = readJson<{ os?: string[]; cpu?: string[] }>('package.json');
    expect(manifest.os).toEqual([SUPPORTED_PLATFORM]);
    expect(manifest.cpu).toEqual([SUPPORTED_ARCH]);
    expect(pin.platform).toBe(SUPPORTED_PLATFORM);
    expect(pin.arch).toBe(SUPPORTED_ARCH);
  });

  it('carries digests that can actually be verified', () => {
    expect(pin.tarballSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pin.binarySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pin.binaryBytes).toBeGreaterThan(1_000_000);
    expect(pin.vendoredTo).toBe('vendor/mirroir-mcp');
    expect(pin.manifest).toBe('vendor/engine.json');
  });

  it('ships the licence text the pin names', () => {
    expect(pin.license.spdx).toBe('Apache-2.0');
    const text = fs.readFileSync(path.join(root, pin.license.file), 'utf8');
    expect(text).toContain('Apache License');
    expect(text).toContain('Version 2.0');
  });

  it('matches the vendored manifest and payload when they are present', () => {
    const manifestPath = path.join(root, pin.manifest);
    const binaryPath = path.join(root, pin.vendoredTo);
    if (!fs.existsSync(manifestPath) || !fs.existsSync(binaryPath)) {
      // A checkout that never ran `pnpm vendor:engine`; `check-package --require-vendor`
      // is what stops a package from shipping without the engine.
      return;
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      version: string;
      binarySha256: string;
      bytes: number;
      url: string;
    };
    expect(manifest.version).toBe(pin.version);
    expect(manifest.url).toBe(pin.url);
    expect(manifest.binarySha256).toBe(pin.binarySha256);
    expect(manifest.bytes).toBe(pin.binaryBytes);

    const bytes = fs.readFileSync(binaryPath);
    expect(bytes.length).toBe(pin.binaryBytes);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(pin.binarySha256);
  });
});
