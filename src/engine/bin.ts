/**
 * Locating the engine binary.
 *
 * The engine ships inside this package (`vendor/mirroir-mcp`, an unmodified copy
 * of a pinned upstream release) and that copy is the default. The earlier
 * decision to only *find* an installed binary was based on a wrong assumption:
 * macOS Screen Recording and Accessibility are granted to the app that spawns
 * the engine, not to the binary's path, and this binary is ad-hoc and
 * linker-signed with no team identifier, so it has no signature identity to
 * move anyway. What shipping it really costs is redistribution and keeping up
 * with upstream releases, which is why the version, URL and SHA-256 are pinned
 * in `engine.pin.json`, verified before packing, and shown in the panel.
 *
 * Resolution order: explicit configuration, then the bundled copy, then the
 * user's own install. An explicit path stays authoritative — a typo must fail
 * with that path rather than silently run a different engine.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectBundledEngine, type BundledEngine } from './bundled.js';

export { BUNDLED_VERSION, bundledDir } from './bundled.js';

export type BinSource = 'config' | 'env' | 'dsh-env' | 'bundled' | 'home-local-bin' | 'path';

export interface ResolvedBin {
  readonly path: string;
  readonly source: BinSource;
}

export interface BinCandidate {
  readonly path: string;
  readonly source: BinSource;
}

/** Lowest upstream release this plugin was validated against. */
export const MINIMUM_VERSION = '0.52.0';

export function installHints(): readonly string[] {
  return ['brew install jfarcand/tap/mirroir-mcp', 'npm install -g mirroir-mcp'];
}

/**
 * One sentence naming every way to get an engine, most likely first. Used where
 * an engine is missing entirely, so the panel and the model say the same thing.
 */
export function missingEngineHint(): string {
  const [brew = 'brew install jfarcand/tap/mirroir-mcp', npm = 'npm install -g mirroir-mcp'] =
    installHints();
  return `The engine ships with this plugin: reinstall or update it to restore the bundled copy (\`pnpm vendor:engine\` in a development checkout). You can also install it yourself with \`${brew}\` or \`${npm}\`, or point \`bin\` at an existing binary.`;
}

function executableFile(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Resolve a bare command name (no path separator) against `PATH`. */
function fromPath(command: string, env: NodeJS.ProcessEnv): string | undefined {
  if (command.includes(path.sep)) return undefined;
  for (const dir of String(env['PATH'] ?? '').split(path.delimiter)) {
    if (dir === '') continue;
    const candidate = path.join(dir, command);
    if (executableFile(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Candidate paths in priority order: explicit config, then environment
 * overrides, then the user's usual per-user bin directory, then `PATH`. The
 * bundled engine is not listed here: it is chosen explicitly in `lookupBin` so
 * a stale or foreign bundled copy can never outrank an explicit setting.
 */
export function candidates(
  configBin: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): readonly BinCandidate[] {
  const list: BinCandidate[] = [];
  const push = (value: string | undefined, source: BinSource): void => {
    if (value === undefined || value === '') return;
    const resolved = value.includes(path.sep) ? value : (fromPath(value, env) ?? value);
    list.push({ path: resolved, source });
  };
  push(configBin, 'config');
  push(env['MIRROIR_BIN'], 'env');
  push(env['DSH_MIRROIR_BIN'], 'dsh-env');
  push(path.join(home, '.local', 'bin', 'mirroir-mcp'), 'home-local-bin');
  for (const dir of String(env['PATH'] ?? '').split(path.delimiter)) {
    if (dir === '') continue;
    push(path.join(dir, 'mirroir-mcp'), 'path');
  }
  return list;
}

/** A binary lookup: either the chosen path, or what was explicitly configured and broken. */
export type BinLookup =
  | { readonly status: 'found'; readonly bin: ResolvedBin }
  | {
      readonly status: 'missing';
      /** Set when the user named a path or command that is not executable. */
      readonly explicit: { readonly path: string; readonly source: BinSource } | null;
    };

/**
 * Find the engine binary.
 *
 * An explicitly configured source (`bin`, `MIRROIR_BIN`, `DSH_MIRROIR_BIN`) is
 * authoritative: a typo there fails with that path instead of silently running
 * a different binary. Otherwise the bundled copy wins, then `~/.local/bin` and
 * `PATH`, which serve a development checkout that never vendored the engine and
 * anyone who keeps a system-wide install. The plugin itself only runs on an
 * Apple Silicon Mac (`src/engine/platform.ts`); this lookup is not the gate.
 */
export function lookupBin(
  configBin: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  bundled: BundledEngine | null | undefined = undefined,
): BinLookup {
  const engine = bundled === undefined ? (detectBundledEngine() ?? null) : bundled;
  const list = candidates(configBin, env, home);
  for (const source of ['config', 'env', 'dsh-env'] as const) {
    const entry = list.find((candidate) => candidate.source === source);
    if (entry === undefined) continue;
    if (executableFile(entry.path)) return { status: 'found', bin: { path: entry.path, source } };
    return { status: 'missing', explicit: { path: entry.path, source } };
  }
  if (engine !== null && executableFile(engine.path)) {
    return { status: 'found', bin: { path: engine.path, source: 'bundled' } };
  }
  const fallback = list.find(
    (candidate) =>
      (candidate.source === 'home-local-bin' || candidate.source === 'path') &&
      executableFile(candidate.path),
  );
  return fallback === undefined
    ? { status: 'missing', explicit: null }
    : { status: 'found', bin: { path: fallback.path, source: fallback.source } };
}

const VERSION_RE = /\bmirroir-mcp\s+v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/;

/** Parse `mirroir-mcp 0.52.0` out of `--version` output (stdout or stderr). */
export function parseVersion(raw: string): string | undefined {
  return VERSION_RE.exec(raw)?.[1];
}

export interface VersionProbe {
  readonly version: string | undefined;
  readonly raw: string;
}

/**
 * Ask the binary for its version. The binary also writes a startup banner to
 * stderr (for example a lock-file warning under a sandbox), so both streams
 * are inspected and the banner is kept for diagnostics.
 */
export function probeVersion(bin: string, timeoutMs = 15_000): Promise<VersionProbe> {
  return new Promise((resolve) => {
    execFile(
      bin,
      ['--version'],
      { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        const raw = `${String(stdout ?? '')}\n${String(stderr ?? '')}`.trim();
        const version = parseVersion(raw);
        if (error && version === undefined) {
          resolve({ version: undefined, raw: raw || String(error.message) });
          return;
        }
        resolve({ version, raw });
      },
    );
  });
}

/** Compare dotted versions, treating `0.52.0-rc.1` as lower than `0.52.0`. */
export function compareVersions(left: string, right: string): number {
  const split = (value: string): { nums: number[]; pre: string } => {
    const [main = '', pre = ''] = value.split('-', 2) as [string, string | undefined];
    return { nums: main.split('.').map((part) => Number(part)), pre };
  };
  const a = split(left);
  const b = split(right);
  const length = Math.max(a.nums.length, b.nums.length);
  for (let index = 0; index < length; index += 1) {
    const x = a.nums[index] ?? 0;
    const y = b.nums[index] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === '') return 1;
  if (b.pre === '') return -1;
  return a.pre < b.pre ? -1 : 1;
}

export function isAtLeast(version: string, minimum: string = MINIMUM_VERSION): boolean {
  return compareVersions(version, minimum) >= 0;
}
