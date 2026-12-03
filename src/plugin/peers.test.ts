import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  findPeers,
  lockDir,
  parseLockPids,
  parseProcessList,
  peersFromProcesses,
  peersFromRunLocks,
  isProcessAlive,
} from './peers.js';

const dirs: string[] = [];

function makeHome(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-peers-'));
  dirs.push(dir);
  return dir;
}

/** Write one engine run lock: `~/.mirroir-mcp/run/<pid>/mirroir-mcp`. */
function lock(home: string, pid: number): void {
  const dir = path.join(lockDir(home), String(pid));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'mirroir-mcp'), 'engine');
}

const OWN = '/Users/me/plugins/dsh-iphone-mirroring/vendor/mirroir-mcp';

const PS = [
  '  PID COMMAND',
  '  111 /usr/libexec/something-else',
  `  222 ${OWN}`,
  '  333 /Users/me/.local/bin/mirroir-mcp',
  '  444 /Users/me/.local/bin/mirroir-mcp doctor',
  '  555 node /Users/me/.npm/_npx/abc/node_modules/mirroir-mcp/bin/mirroir-mcp',
  '  666 mirroir-mcp',
  'garbage line',
].join('\n');

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('parseProcessList', () => {
  it('keeps pid and command from `ps -axo pid=,command=`', () => {
    const processes = parseProcessList(PS);
    expect(processes.map((entry) => entry.pid)).toEqual([111, 222, 333, 444, 555, 666]);
    expect(processes[1]?.command).toBe(OWN);
    expect(processes[0]?.command).toBe('/usr/libexec/something-else');
  });

  it('drops lines that are not a pid followed by a command', () => {
    expect(parseProcessList('no pid here\n   \n  0 nothing')).toEqual([]);
  });
});

describe('peersFromProcesses', () => {
  it('finds engine processes and marks the same install', () => {
    const peers = peersFromProcesses(parseProcessList(PS), { ownBinary: OWN, ownPid: 222 });
    expect(peers).toEqual([
      { pid: 333, path: '/Users/me/.local/bin/mirroir-mcp', sameInstall: false },
      { pid: 666 },
    ]);
  });

  it('skips a one-shot doctor run and the process it is running inside', () => {
    const peers = peersFromProcesses(parseProcessList(PS), { ownBinary: OWN });
    expect(peers.map((peer) => peer.pid)).toEqual([222, 333, 666]);
  });

  it('leaves the install comparison open when our own path is unknown', () => {
    const [first] = peersFromProcesses(parseProcessList('  9 /opt/bin/mirroir-mcp'), {});
    expect(first).toEqual({ pid: 9, path: '/opt/bin/mirroir-mcp' });
  });

  it('reports nothing for a process table without engines', () => {
    expect(peersFromProcesses(parseProcessList('  1 /sbin/launchd'))).toEqual([]);
  });
});

describe('run locks', () => {
  it('reads numeric directory names as pids', () => {
    expect(parseLockPids(['63147', '42', 'activity', '0', '-3', '9.5', ''])).toEqual([63147, 42]);
  });

  it('reports live engines and ignores the directories a killed one leaves', () => {
    const home = makeHome();
    lock(home, 111);
    lock(home, 222);
    expect(peersFromRunLocks({ home, ownPid: 222, alive: (pid) => pid !== 999 })).toEqual([
      { pid: 111 },
    ]);
    expect(peersFromRunLocks({ home, alive: () => false })).toEqual([]);
  });

  it('reads a missing run directory as no peers', () => {
    expect(peersFromRunLocks({ home: makeHome(), alive: () => true })).toEqual([]);
  });
});

describe('isProcessAlive', () => {
  it('sees this process and not an impossible pid', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    // Above the platform pid ceiling on macOS and Linux: cannot exist.
    expect(isProcessAlive(4_194_304)).toBe(false);
  });
});

describe('findPeers', () => {
  it('prefers the process table', async () => {
    const home = makeHome();
    lock(home, 111);
    const peers = await findPeers({ home, ownBinary: OWN, listing: PS, alive: () => true });
    expect(peers.map((peer) => peer.pid)).toEqual([222, 333, 666]);
  });

  it('falls back to the run locks when the process table cannot be read', async () => {
    const home = makeHome();
    lock(home, 111);
    const peers = await findPeers({ home, listing: null, alive: () => true });
    expect(peers).toEqual([{ pid: 111 }]);
  });
});
