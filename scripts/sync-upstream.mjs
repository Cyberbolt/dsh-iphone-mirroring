#!/usr/bin/env node
/**
 * Refresh docs/upstream-tools.json from an installed mirroir-mcp.
 *
 * The file is the plugin's compatibility baseline: unit tests fail when a
 * curated tool calls an upstream tool, or passes a parameter, that the
 * baseline does not list. Only factual metadata is stored (tool names,
 * parameter names, required flags, description length) — not upstream prose,
 * which stays in the upstream package.
 *
 * Self-contained on purpose: it must run before a build, without dist/.
 *
 * Usage: node scripts/sync-upstream.mjs [--bin /path/to/mirroir-mcp]
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const root = fileURLToPath(new URL('../', import.meta.url));
const OUTPUT = path.join(root, 'docs', 'upstream-tools.json');

function candidateBin(explicit) {
  if (explicit) return explicit;
  if (process.env['MIRROIR_BIN']) return process.env['MIRROIR_BIN'];
  if (process.env['DSH_MIRROIR_BIN']) return process.env['DSH_MIRROIR_BIN'];
  const local = path.join(os.homedir(), '.local', 'bin', 'mirroir-mcp');
  if (fs.existsSync(local)) return local;
  for (const dir of String(process.env['PATH'] ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, 'mirroir-mcp');
    if (fs.existsSync(file)) return file;
  }
  return 'mirroir-mcp';
}

const explicitIndex = process.argv.indexOf('--bin');
const bin = candidateBin(explicitIndex > 0 ? process.argv[explicitIndex + 1] : undefined);

const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
const lines = createInterface({ input: child.stdout });
const pending = new Map();
let nextId = 1;
let stderr = '';
child.stderr.on('data', (chunk) => {
  stderr += String(chunk);
});

lines.on('line', (line) => {
  const trimmed = line.trim();
  if (trimmed === '') return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return;
  }
  const waiting = pending.get(message.id);
  if (waiting === undefined) return;
  pending.delete(message.id);
  if (message.error) waiting.reject(new Error(message.error.message));
  else waiting.resolve(message.result);
});

function send(method, params) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      reject(new Error(`${method} timed out`));
    }, 30_000).unref?.();
  });
}

function fail(message) {
  process.stderr.write(`sync-upstream: ${message}\n`);
  child.kill('SIGKILL');
  process.exit(1);
}

child.on('error', (error) => fail(`cannot start ${bin}: ${error.message}`));

try {
  const init = await send('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'dsh-iphone-mirroring-sync', version: '0.0.0' },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await send('tools/list', {});

  const tools = list.tools.map((tool) => {
    const schema = tool.inputSchema ?? {};
    const properties = schema.properties ?? {};
    return {
      name: tool.name,
      parameters: Object.keys(properties).sort(),
      required: Array.isArray(schema.required) ? [...schema.required].sort() : [],
      descriptionLength: typeof tool.description === 'string' ? tool.description.length : 0,
    };
  });

  const baseline = {
    generatedBy: 'scripts/sync-upstream.mjs',
    generatedAt: new Date().toISOString(),
    server: {
      name: init.serverInfo?.name ?? 'mirroir-mcp',
      version: init.serverInfo?.version ?? null,
      protocolVersion: init.protocolVersion ?? null,
    },
    toolCount: tools.length,
    tools,
  };
  fs.writeFileSync(OUTPUT, JSON.stringify(baseline, null, 2) + '\n');
  console.log(
    `wrote ${path.relative(root, OUTPUT)}: ${tools.length} tools from mirroir-mcp ${baseline.server.version ?? '?'} (${baseline.server.protocolVersion ?? '?'})`,
  );
  if (stderr.trim() !== '') console.log(`engine stderr: ${stderr.trim().split('\n')[0]}`);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  child.kill('SIGTERM');
}
