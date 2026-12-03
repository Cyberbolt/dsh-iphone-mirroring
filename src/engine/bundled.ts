/**
 * The engine that ships inside this package.
 *
 * `vendor/mirroir-mcp` is an unmodified copy of a pinned upstream release
 * (`engine.pin.json`), fetched by `scripts/vendor-engine.mjs` and verified by
 * its SHA-256 before it is written. Shipping it means a fresh plugin install
 * needs no second install step, while an explicit `bin` still wins.
 *
 * The copy is an Apple Silicon build, and so is the only host the plugin
 * supports (`src/engine/platform.ts`): on any other host this tree reads as
 * `unsupported-arch`, and the plugin registers no tools at all.
 *
 * Nothing here throws: this runs on the plugin's startup path, so a broken or
 * absent vendor tree has to become a state the panel can explain, not a crash.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPPORTED_ARCH, SUPPORTED_PLATFORM } from './platform.js';

/**
 * Upstream release vendored into this package.
 *
 * Kept in step with `engine.pin.json` and `docs/upstream-tools.json` by
 * `test/engine-pin.test.ts`, and with the manifest next to the binary.
 */
export const BUNDLED_VERSION = '0.53.0';

export interface BundledManifest {
  readonly name: string;
  readonly version: string;
  readonly release?: string;
  readonly platform?: string;
  readonly arch?: string;
  readonly asset?: string;
  readonly url?: string;
  readonly binarySha256?: string;
  readonly bytes?: number;
  readonly license?: { readonly spdx?: string; readonly file?: string };
}

export type BundledState = 'present' | 'missing' | 'unusable' | 'unsupported-arch';

/** What the panel shows about the bundled engine, present or not. */
export interface BundledStatus {
  readonly state: BundledState;
  /** Where the binary would be (or is). */
  readonly path: string;
  /** The version on disk, or this plugin's pinned version when there is no manifest. */
  readonly version: string;
  /** The version this plugin pins (`BUNDLED_VERSION`), for the panel's comparison. */
  readonly expected: string;
  /** The manifest on disk names a different version than this plugin expects. */
  readonly stale: boolean;
  readonly manifest?: BundledManifest;
  /** Why it cannot be used, when `state` is not `present`. */
  readonly reason?: string;
}

/** A usable bundled binary, as the resolution chain sees it. */
export interface BundledEngine {
  readonly path: string;
  readonly version: string;
}

export interface BundledOptions {
  /** Injected by tests; defaults to the host platform. */
  readonly platform?: string;
  /** Injected by tests; defaults to the host architecture. */
  readonly arch?: string;
  /** Directory holding the binary and its manifest; defaults to `<package>/vendor`. */
  readonly dir?: string;
}

/** The plugin package root, two levels up from `dist/engine/bundled.js`. */
export function packageRoot(): string {
  return fileURLToPath(new URL('../../', import.meta.url));
}

export function bundledDir(): string {
  return path.join(packageRoot(), 'vendor');
}

/** The binary path the package expects, whether or not it is there. */
export function bundledBinary(dir: string = bundledDir()): string {
  return path.join(dir, 'mirroir-mcp');
}

type MutableManifest = { -readonly [Key in keyof BundledManifest]: BundledManifest[Key] };

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function readLicense(value: unknown): BundledManifest['license'] | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const spdx = readString(record, 'spdx');
  const file = readString(record, 'file');
  if (spdx === undefined && file === undefined) return undefined;
  return { ...(spdx === undefined ? {} : { spdx }), ...(file === undefined ? {} : { file }) };
}

/**
 * Read `engine.json` next to the binary. A missing or malformed manifest only
 * costs provenance, never use: the binary is hashed and probed on its own.
 */
export function readBundledManifest(dir: string = bundledDir()): BundledManifest | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(dir, 'engine.json'), 'utf8');
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  const name = readString(record, 'name');
  const version = readString(record, 'version');
  if (name === undefined || version === undefined) return undefined;

  const manifest: MutableManifest = { name, version };
  const release = readString(record, 'release');
  if (release !== undefined) manifest.release = release;
  const platform = readString(record, 'platform');
  if (platform !== undefined) manifest.platform = platform;
  const arch = readString(record, 'arch');
  if (arch !== undefined) manifest.arch = arch;
  const asset = readString(record, 'asset');
  if (asset !== undefined) manifest.asset = asset;
  const url = readString(record, 'url');
  if (url !== undefined) manifest.url = url;
  const binarySha256 = readString(record, 'binarySha256');
  if (binarySha256 !== undefined) manifest.binarySha256 = binarySha256;
  const bytes = record['bytes'];
  if (typeof bytes === 'number' && Number.isFinite(bytes)) manifest.bytes = bytes;
  const license = readLicense(record['license']);
  if (license !== undefined) manifest.license = license;
  return manifest;
}

/** True when the file is a regular file with any execute bit set. */
function isExecutable(file: string): boolean {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/**
 * Give the binary its execute bit back when the package manager dropped it
 * (an archive extraction that normalizes modes). Best effort: a read-only store
 * cannot be repaired, and that has to read as `unusable`, not as a crash.
 */
function repairExecuteBit(file: string): { ok: boolean; error?: string } {
  try {
    fs.chmodSync(file, 0o755);
    return { ok: isExecutable(file) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Inspect the vendored engine: usable, or why not. */
export function inspectBundledEngine(options: BundledOptions = {}): BundledStatus {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const dir = options.dir ?? bundledDir();
  const binary = bundledBinary(dir);
  const manifest = readBundledManifest(dir);
  const version = manifest?.version ?? BUNDLED_VERSION;
  const stale = version !== BUNDLED_VERSION;
  const base = {
    path: binary,
    version,
    expected: BUNDLED_VERSION,
    stale,
    ...(manifest === undefined ? {} : { manifest }),
  };

  if (platform !== SUPPORTED_PLATFORM) {
    return {
      ...base,
      state: 'unsupported-arch',
      reason: 'the bundled engine runs on macOS only',
    };
  }
  if (arch !== SUPPORTED_ARCH) {
    return {
      ...base,
      state: 'unsupported-arch',
      reason: `the pinned release ships an Apple Silicon (${SUPPORTED_ARCH}) build only`,
    };
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(binary);
  } catch {
    return {
      ...base,
      state: 'missing',
      reason:
        'this install has no vendored engine (a development checkout that never ran `pnpm vendor:engine`)',
    };
  }
  if (!stat.isFile()) {
    return { ...base, state: 'unusable', reason: `${binary} is not a regular file` };
  }
  if (manifest?.bytes !== undefined && manifest.bytes !== stat.size) {
    return {
      ...base,
      state: 'unusable',
      reason: `it is ${stat.size} bytes but the manifest says ${manifest.bytes}`,
    };
  }
  if (!isExecutable(binary)) {
    const repaired = repairExecuteBit(binary);
    if (!repaired.ok) {
      return {
        ...base,
        state: 'unusable',
        reason:
          repaired.error === undefined
            ? 'the binary is not executable'
            : `the binary is not executable and could not be repaired: ${repaired.error}`,
      };
    }
  }
  return { ...base, state: 'present' };
}

/** The bundled engine when it can be run, otherwise `undefined`. */
export function detectBundledEngine(options: BundledOptions = {}): BundledEngine | undefined {
  const status = inspectBundledEngine(options);
  if (status.state !== 'present') return undefined;
  return { path: status.path, version: status.version };
}
