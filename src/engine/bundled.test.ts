import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUNDLED_VERSION,
  bundledBinary,
  detectBundledEngine,
  inspectBundledEngine,
  readBundledManifest,
} from './bundled.js';

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-bundled-'));
  dirs.push(dir);
  return dir;
}

/** A directory that looks like a complete vendor tree. */
function vendored(
  options: { mode?: number; bytes?: string; manifest?: Record<string, unknown> | string } = {},
): string {
  const dir = makeDir();
  const file = bundledBinary(dir);
  writeFileSync(file, options.bytes ?? 'not a real engine');
  chmodSync(file, options.mode ?? 0o755);
  if (options.manifest !== undefined) {
    const text =
      typeof options.manifest === 'string' ? options.manifest : JSON.stringify(options.manifest);
    writeFileSync(path.join(dir, 'engine.json'), text);
  }
  return dir;
}

function manifestFor(bytes: string, version = BUNDLED_VERSION): Record<string, unknown> {
  return {
    name: 'mirroir-mcp',
    version,
    url: `https://example.invalid/mirroir-mcp-${version}.tar.gz`,
    binarySha256: 'a'.repeat(64),
    bytes: Buffer.byteLength(bytes),
    license: { spdx: 'Apache-2.0', file: 'vendor/LICENSE.mirroir-mcp' },
  };
}

/** The host platform is not the pinned one; tests always state their target. */
const DARWIN_ARM = { platform: 'darwin', arch: 'arm64' } as const;

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('readBundledManifest', () => {
  it('keeps the fields the panel shows and ignores the rest', () => {
    const dir = vendored({ manifest: { ...manifestFor('x'), vendoredAt: 'now', extra: 1 } });
    const manifest = readBundledManifest(dir);
    expect(manifest?.version).toBe(BUNDLED_VERSION);
    expect(manifest?.url).toContain('mirroir-mcp-');
    expect(manifest?.bytes).toBe(1);
    expect(manifest?.license?.spdx).toBe('Apache-2.0');
    expect(manifest).not.toHaveProperty('vendoredAt');
  });

  it('reports nothing for a missing or malformed manifest', () => {
    expect(readBundledManifest(makeDir())).toBeUndefined();
    expect(readBundledManifest(vendored({ manifest: '{ not json' }))).toBeUndefined();
    expect(readBundledManifest(vendored({ manifest: { name: 'mirroir-mcp' } }))).toBeUndefined();
  });
});

describe('inspectBundledEngine', () => {
  it('reports a complete tree as present', () => {
    const bytes = 'engine bytes';
    const dir = vendored({ bytes, manifest: manifestFor(bytes) });
    const status = inspectBundledEngine({ ...DARWIN_ARM, dir });
    expect(status.state).toBe('present');
    expect(status.path).toBe(path.join(dir, 'mirroir-mcp'));
    expect(status.version).toBe(BUNDLED_VERSION);
    expect(status.expected).toBe(BUNDLED_VERSION);
    expect(status.stale).toBe(false);
    expect(status.reason).toBeUndefined();
  });

  it('flags a manifest from another release as stale but still usable', () => {
    const bytes = 'engine bytes';
    const dir = vendored({ bytes, manifest: manifestFor(bytes, '0.52.0') });
    const status = inspectBundledEngine({ ...DARWIN_ARM, dir });
    expect(status.state).toBe('present');
    expect(status.version).toBe('0.52.0');
    expect(status.expected).toBe(BUNDLED_VERSION);
    expect(status.stale).toBe(true);
  });

  it('explains a missing tree instead of throwing', () => {
    const status = inspectBundledEngine({ ...DARWIN_ARM, dir: makeDir() });
    expect(status.state).toBe('missing');
    expect(status.reason).toContain('vendor:engine');
    expect(detectBundledEngine({ ...DARWIN_ARM, dir: makeDir() })).toBeUndefined();
  });

  it('refuses a payload that does not match its own manifest', () => {
    const dir = vendored({ bytes: 'longer than the manifest says', manifest: manifestFor('x') });
    const status = inspectBundledEngine({ ...DARWIN_ARM, dir });
    expect(status.state).toBe('unusable');
    expect(status.reason).toContain('bytes');
  });

  it('gives an extracted binary its execute bit back', () => {
    const dir = vendored({ mode: 0o644 });
    const status = inspectBundledEngine({ ...DARWIN_ARM, dir });
    expect(status.state).toBe('present');
    expect(statSync(path.join(dir, 'mirroir-mcp')).mode & 0o111).not.toBe(0);
  });

  it('skips the copy on a platform the release was not built for', () => {
    const bytes = 'engine bytes';
    const dir = vendored({ bytes, manifest: manifestFor(bytes) });
    const intel = inspectBundledEngine({ platform: 'darwin', arch: 'x64', dir });
    expect(intel.state).toBe('unsupported-arch');
    expect(intel.reason).toContain('Apple Silicon');
    const linux = inspectBundledEngine({ platform: 'linux', arch: 'arm64', dir });
    expect(linux.state).toBe('unsupported-arch');
    expect(linux.reason).toContain('macOS');
  });
});

describe('detectBundledEngine', () => {
  it('returns the path only when the tree is usable', () => {
    const bytes = 'engine bytes';
    const dir = vendored({ bytes, manifest: manifestFor(bytes) });
    expect(detectBundledEngine({ ...DARWIN_ARM, dir })).toEqual({
      path: path.join(dir, 'mirroir-mcp'),
      version: BUNDLED_VERSION,
    });
    expect(detectBundledEngine({ platform: 'darwin', arch: 'x64', dir })).toBeUndefined();
  });

  it('hands the manifest through for the panel to render', () => {
    const bytes = 'engine bytes';
    const dir = vendored({ bytes, manifest: manifestFor(bytes) });
    const status = inspectBundledEngine({ ...DARWIN_ARM, dir });
    expect(status.manifest?.name).toBe('mirroir-mcp');
    expect(status.manifest?.license?.spdx).toBe('Apache-2.0');
  });
});
