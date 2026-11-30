import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeBin, type FakeBin } from '../../test/helpers/fake-bin.js';
import {
  MINIMUM_VERSION,
  candidates,
  compareVersions,
  isAtLeast,
  lookupBin,
  parseVersion,
  probeVersion,
} from './bin.js';

const bins: FakeBin[] = [];
const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-iphone-bin-'));
  dirs.push(dir);
  return dir;
}

function makeExecutable(dir: string, name = 'mirroir-mcp'): string {
  const file = path.join(dir, name);
  writeFileSync(file, '#!/bin/sh\nexit 0\n');
  chmodSync(file, 0o755);
  return file;
}

afterEach(() => {
  for (const bin of bins.splice(0)) bin.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('candidates', () => {
  it('orders config, env overrides, ~/.local/bin and PATH', () => {
    const list = candidates(
      '/opt/config/mirroir-mcp',
      { MIRROIR_BIN: '/opt/env/m', PATH: '/usr/bin:/bin' },
      '/home/me',
    );
    expect(list.map((entry) => entry.source)).toEqual([
      'config',
      'env',
      'home-local-bin',
      'path',
      'path',
    ]);
    expect(list[2]?.path).toBe(path.join('/home/me', '.local', 'bin', 'mirroir-mcp'));
  });

  it('resolves a bare command name through PATH', () => {
    const dir = makeDir();
    makeExecutable(dir);
    const list = candidates('mirroir-mcp', { PATH: dir }, '/home/me');
    expect(list[0]).toEqual({ path: path.join(dir, 'mirroir-mcp'), source: 'config' });
  });
});

describe('lookupBin', () => {
  it('prefers ~/.local/bin over PATH', () => {
    const home = makeDir();
    const localBin = path.join(home, '.local', 'bin');
    mkdirSync(localBin, { recursive: true });
    const file = path.join(localBin, 'mirroir-mcp');
    writeFileSync(file, '#!/bin/sh\nexit 0\n');
    chmodSync(file, 0o755);
    expect(lookupBin(undefined, { PATH: '' }, home)).toEqual({
      status: 'found',
      bin: { path: file, source: 'home-local-bin' },
    });
  });

  it('reports nothing when no candidate is executable', () => {
    const home = makeDir();
    const file = path.join(home, '.local', 'bin');
    mkdirSync(file, { recursive: true });
    writeFileSync(path.join(file, 'mirroir-mcp'), 'not executable');
    expect(lookupBin(undefined, { PATH: '' }, home)).toEqual({ status: 'missing', explicit: null });
  });

  it('treats an explicit path as authoritative instead of falling back', () => {
    const home = makeDir();
    const localBin = path.join(home, '.local', 'bin');
    mkdirSync(localBin, { recursive: true });
    const file = path.join(localBin, 'mirroir-mcp');
    writeFileSync(file, '#!/bin/sh\nexit 0\n');
    chmodSync(file, 0o755);
    expect(lookupBin('/opt/missing/mirroir-mcp', { PATH: '' }, home)).toEqual({
      status: 'missing',
      explicit: { path: '/opt/missing/mirroir-mcp', source: 'config' },
    });
  });
});

describe('versions', () => {
  it('parses the version out of either stream', () => {
    expect(parseVersion('mirroir-mcp 0.52.0')).toBe('0.52.0');
    expect(parseVersion('[startup] noise\nmirroir-mcp 1.2.3-rc.1\n')).toBe('1.2.3-rc.1');
    expect(parseVersion('nothing here')).toBeUndefined();
  });

  it('compares dotted versions and prereleases', () => {
    expect(compareVersions('0.52.0', '0.52.0')).toBe(0);
    expect(compareVersions('0.52.1', '0.52.0')).toBe(1);
    expect(compareVersions('0.51.9', '0.52.0')).toBe(-1);
    expect(compareVersions('0.52.0-rc.1', '0.52.0')).toBe(-1);
    expect(compareVersions('0.52.0', '0.52.0-rc.1')).toBe(1);
    expect(isAtLeast('0.52.0')).toBe(true);
    expect(isAtLeast('0.51.0', MINIMUM_VERSION)).toBe(false);
  });

  it('probes a real executable for its version', async () => {
    const bin = createFakeBin();
    bins.push(bin);
    const probe = await probeVersion(bin.path);
    expect(probe.version).toBe('0.52.0');
  });

  it('reports no version when the binary cannot run', async () => {
    const probe = await probeVersion(path.join(makeDir(), 'missing'));
    expect(probe.version).toBeUndefined();
  });
});
