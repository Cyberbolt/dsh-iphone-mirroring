/**
 * Other mirroir clients on this Mac.
 *
 * The engine's own "another process runs <path>" warning only fires for the
 * *same* path, which is the case this plugin cares about least now that it ships
 * its own copy: a bundled engine and the user's Homebrew install are two paths,
 * so neither notices the other and both can drive the phone. Finding those
 * means looking at the process table: `ps -axo pid=,command=` names every engine
 * process and its path, which is exactly what the warning cannot see.
 *
 * Two fallbacks keep it honest. If the process table cannot be read (a sandboxed
 * host answers EPERM), the engine's run locks (`~/.mirroir-mcp/run/<pid>`) are
 * consulted instead: they are only populated when upstream isolates a copy, so
 * they see less, never more. If neither can be read, the answer is "no peers",
 * because a false alarm is worse than a missed one. This is a hint for the
 * panel, not a lock.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Bin names the upstream package installs (`mirroir` is its alias). */
const ENGINE_NAMES = new Set(['mirroir-mcp', 'mirroir']);

const PS_TIMEOUT_MS = 5_000;

export interface PeerEngine {
  readonly pid: number;
  /** The path the peer runs, when the process table named it. */
  readonly path?: string;
  /** Whether it runs the very binary this plugin spawned; absent when unknown. */
  readonly sameInstall?: boolean;
}

export interface ListedProcess {
  readonly pid: number;
  /** The command line, argv[0] first. */
  readonly command: string;
}

export interface PeerOptions {
  /** This plugin's own engine child, which must never count as a peer. */
  readonly ownPid?: number;
  /** The engine this plugin is running, to tell the same install apart. */
  readonly ownBinary?: string;
  readonly home?: string;
  /**
   * Injected by tests: `ps` output, `null` when it cannot be read, or omitted to
   * read it. (`undefined` cannot mean "unavailable" because it also means "not
   * provided".)
   */
  readonly listing?: string | null;
  /** Injected by tests: liveness, for the run-lock fallback. */
  readonly alive?: (pid: number) => boolean;
}

/** Parse `ps -axo pid=,command=` output. Lines that are not a pid are dropped. */
export function parseProcessList(output: string): readonly ListedProcess[] {
  const list: ListedProcess[] = [];
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\S.*)$/.exec(line.trimEnd());
    if (match === null) continue;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    list.push({ pid, command: String(match[2]) });
  }
  return list;
}

/** argv[0] of a command line, unquoted, with a leading "exec " style prefix removed. */
function executableOf(command: string): string | undefined {
  const trimmed = command.trim();
  if (trimmed === '') return undefined;
  const first = /^"([^"]+)"|^(\S+)/.exec(trimmed);
  const token = first?.[1] ?? first?.[2];
  return token === undefined ? undefined : token;
}

function isEnginePath(file: string): boolean {
  return ENGINE_NAMES.has(path.basename(file));
}

/** Resolve symlinks when possible, so `/tmp/...` and `/private/tmp/...` compare equal. */
function samePath(left: string, right: string): boolean {
  if (left === right) return true;
  try {
    return fs.realpathSync(left) === fs.realpathSync(right);
  } catch {
    return path.resolve(left) === path.resolve(right);
  }
}

/**
 * Engines in a parsed process table, other than this plugin's own child.
 * `ownBinary` decides `sameInstall`: a peer running another path is another
 * install, even when it happens to be the same release.
 */
export function peersFromProcesses(
  processes: readonly ListedProcess[],
  options: PeerOptions = {},
): readonly PeerEngine[] {
  const peers: PeerEngine[] = [];
  for (const process of processes) {
    if (options.ownPid !== undefined && process.pid === options.ownPid) continue;
    const executable = executableOf(process.command);
    if (executable === undefined || !isEnginePath(executable)) continue;
    // `mirroir-mcp doctor` is a one-shot diagnostic, not a client holding the phone.
    if (/\s(doctor|update)\b/.test(process.command)) continue;
    const absolute = path.isAbsolute(executable);
    // A bare `mirroir-mcp` came through PATH: which file that is cannot be told
    // from the process table, so the comparison stays open instead of guessing.
    const sameInstall =
      absolute && options.ownBinary !== undefined
        ? samePath(executable, options.ownBinary)
        : undefined;
    peers.push({
      pid: process.pid,
      ...(absolute ? { path: executable } : {}),
      ...(sameInstall === undefined ? {} : { sameInstall }),
    });
  }
  return peers;
}

/** `~/.mirroir-mcp/run`: one directory per engine that isolated a copy, named by PID. */
export function lockDir(home: string = os.homedir()): string {
  return path.join(home, '.mirroir-mcp', 'run');
}

/** The numeric entries of the run directory, as pids, in listing order. */
export function parseLockPids(entries: readonly string[]): readonly number[] {
  const pids: number[] = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (Number.isSafeInteger(pid) && pid > 0) pids.push(pid);
  }
  return pids;
}

/**
 * Liveness probe. `process.kill(pid, 0)` sends nothing; ESRCH means gone, and a
 * sandbox that refuses to answer also lands here — unverifiable reads as "not a
 * peer" rather than as a warning.
 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Peers from the engine's run locks: pids only, and only those upstream isolated. */
export function peersFromRunLocks(options: PeerOptions = {}): readonly PeerEngine[] {
  const home = options.home ?? os.homedir();
  const alive = options.alive ?? isProcessAlive;
  const root = lockDir(home);
  let entries: string[];
  try {
    entries = fs.readdirSync(root);
  } catch {
    return [];
  }
  const peers: PeerEngine[] = [];
  for (const pid of parseLockPids(entries)) {
    if (options.ownPid !== undefined && pid === options.ownPid) continue;
    if (!alive(pid)) continue;
    peers.push({ pid });
  }
  return peers;
}

/** Read the process table; `undefined` when the host will not let us look. */
export function listProcesses(): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      execFile(
        '/bin/ps',
        ['-axo', 'pid=,command='],
        { timeout: PS_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 },
        (error, stdout) => {
          const text = String(stdout ?? '');
          resolve(error !== null && text.trim() === '' ? undefined : text);
        },
      );
    } catch {
      // A sandbox can refuse to spawn `ps` at all (EPERM before any child exists),
      // which leaves the run locks as the only source.
      resolve(undefined);
    }
  });
}

/**
 * Running engine processes other than this plugin's own child, from the process
 * table when it is readable and from the engine's run locks when it is not.
 */
export async function findPeers(options: PeerOptions = {}): Promise<readonly PeerEngine[]> {
  const listing = options.listing === undefined ? await listProcesses() : options.listing;
  if (listing === null || listing === undefined) return peersFromRunLocks(options);
  return peersFromProcesses(parseProcessList(listing), options);
}
