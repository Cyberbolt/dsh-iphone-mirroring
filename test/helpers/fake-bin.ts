/**
 * Test helpers: an executable wrapper around the fake MCP server.
 *
 * The engine spawns the binary path directly, so a test cannot point it at a
 * `.mjs` file. This helper writes a tiny shell script that exec's the current
 * Node runtime on the fixture, with the environment the test asks for.
 */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE = fileURLToPath(new URL('../fixtures/fake-mirroir-mcp.mjs', import.meta.url));

export interface FakeBin {
  readonly path: string;
  readonly dir: string;
  dispose(): void;
}

/**
 * Write an executable that runs the fake server with `env` applied as literal
 * shell exports, so the engine's own environment is irrelevant.
 */
export function createFakeBin(env: Record<string, string> = {}): FakeBin {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-iphone-fake-'));
  const script = path.join(dir, 'mirroir-mcp');
  const exports = Object.entries(env)
    .map(([key, value]) => `export ${key}=${JSON.stringify(value)}`)
    .join('\n');
  writeFileSync(
    script,
    [
      '#!/bin/sh',
      exports,
      `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(FIXTURE)} "$@"`,
      '',
    ].join('\n'),
    'utf8',
  );
  chmodSync(script, 0o755);
  return {
    path: script,
    dir,
    dispose: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Wait until `check` returns true or the timeout expires. */
export async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
