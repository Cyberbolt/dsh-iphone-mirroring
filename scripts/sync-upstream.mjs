#!/usr/bin/env node
/**
 * Refresh docs/upstream-tools.json from an installed mirroir-mcp.
 *
 * The file is the plugin's compatibility baseline: unit tests fail when a
 * curated tool calls an upstream tool, or passes a parameter, that the
 * baseline does not list. Only factual metadata is stored (tool names,
 * parameter names, required flags, read-only annotation, description length) —
 * not upstream prose, which stays in the upstream package.
 *
 * The engine is spawned with a throw-away HOME whose permissions.json allows
 * every tool, so the catalogue does not depend on the developer's own
 * `~/.mirroir-mcp/permissions.json` (upstream is fail-closed: without an allow
 * list only read-only tools appear). The child is only ever asked for
 * `tools/list`; nothing is sent to a phone.
 *
 * Self-contained on purpose: it must run before a build, without dist/.
 *
 * Usage:
 *   node scripts/sync-upstream.mjs                # rewrite the baseline
 *   node scripts/sync-upstream.mjs --check        # fail when it drifted
 *   node scripts/sync-upstream.mjs --bin /path    # probe another binary
 *
 * The binary defaults to `vendor/mirroir-mcp` when it exists: the baseline has
 * to describe the engine this package ships, not whatever is installed here.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const root = fileURLToPath(new URL('../', import.meta.url));
const OUTPUT = path.join(root, 'docs', 'upstream-tools.json');

const check = process.argv.includes('--check');

function candidateBin(explicit) {
  if (explicit) return explicit;
  if (process.env['MIRROIR_BIN']) return process.env['MIRROIR_BIN'];
  if (process.env['DSH_MIRROIR_BIN']) return process.env['DSH_MIRROIR_BIN'];
  // The baseline has to describe the engine this package ships, so the vendored
  // copy wins over whatever happens to be installed on this machine.
  const vendored = path.join(root, 'vendor', 'mirroir-mcp');
  if (fs.existsSync(vendored)) return vendored;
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

/** A HOME that lets every tool appear, so the list is not permission-shaped. */
const permissionsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mirroir-sync-home-'));
fs.mkdirSync(path.join(permissionsHome, '.mirroir-mcp'), { recursive: true });
fs.writeFileSync(
  path.join(permissionsHome, '.mirroir-mcp', 'permissions.json'),
  JSON.stringify({ allow: ['*'] }, null, 2) + '\n',
);

const child = spawn(bin, [], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, HOME: permissionsHome },
});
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

function cleanup() {
  child.kill('SIGKILL');
  fs.rmSync(permissionsHome, { recursive: true, force: true });
}

function fail(message) {
  process.stderr.write(`sync-upstream: ${message}\n`);
  cleanup();
  process.exit(1);
}

child.on('error', (error) => fail(`cannot start ${bin}: ${error.message}`));

/** Compare two baselines, ignoring the timestamp. */
function drift(previous, next) {
  const problems = [];
  const before = new Map((previous.tools ?? []).map((tool) => [tool.name, tool]));
  const after = new Map(next.tools.map((tool) => [tool.name, tool]));
  for (const name of after.keys()) {
    if (!before.has(name)) problems.push(`new upstream tool: ${name}`);
  }
  for (const name of before.keys()) {
    if (!after.has(name)) problems.push(`upstream tool removed: ${name}`);
  }
  for (const [name, tool] of after) {
    const old = before.get(name);
    if (old === undefined) continue;
    const oldParams = old.parameters ?? [];
    const addedParams = tool.parameters.filter((param) => !oldParams.includes(param));
    const removedParams = oldParams.filter((param) => !tool.parameters.includes(param));
    if (addedParams.length > 0) problems.push(`${name}: new parameters ${addedParams.join(', ')}`);
    if (removedParams.length > 0)
      problems.push(`${name}: removed parameters ${removedParams.join(', ')}`);
    if (JSON.stringify(tool.required) !== JSON.stringify(old.required)) {
      problems.push(`${name}: required changed to [${tool.required.join(', ')}]`);
    }
    if (Boolean(tool.readOnly) !== Boolean(old.readOnly)) {
      problems.push(`${name}: readOnly changed to ${String(tool.readOnly)}`);
    }
  }
  if (previous.server?.version !== next.server.version) {
    problems.push(`engine version ${previous.server?.version ?? '?'} → ${next.server.version}`);
  }
  if (previous.server?.protocolVersion !== next.server.protocolVersion) {
    problems.push(
      `protocol ${previous.server?.protocolVersion ?? '?'} → ${next.server.protocolVersion}`,
    );
  }
  return problems;
}

try {
  const init = await send('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'dsh-iphone-mirroring-sync', version: '0.0.0' },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await send('tools/list', {});

  const tools = list.tools
    .map((tool) => {
      const schema = tool.inputSchema ?? {};
      const properties = schema.properties ?? {};
      return {
        name: tool.name,
        parameters: Object.keys(properties).sort(),
        required: Array.isArray(schema.required) ? [...schema.required].sort() : [],
        readOnly: tool.annotations?.readOnlyHint === true,
        descriptionLength: typeof tool.description === 'string' ? tool.description.length : 0,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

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

  if (check) {
    if (!fs.existsSync(OUTPUT))
      fail(`${path.relative(root, OUTPUT)} is missing; run sync-upstream`);
    const previous = JSON.parse(fs.readFileSync(OUTPUT, 'utf8'));
    const problems = drift(previous, baseline);
    if (problems.length > 0) {
      process.stderr.write(`sync-upstream: upstream drifted from the baseline:\n`);
      for (const problem of problems) process.stderr.write(`  - ${problem}\n`);
      process.stderr.write(
        `sync-upstream: reviewed it? run \`pnpm sync:upstream\`, then \`pnpm check\`.\n`,
      );
      cleanup();
      process.exit(1);
    }
    console.log(
      `upstream is in sync with the baseline: ${tools.length} tools from mirroir-mcp ${baseline.server.version ?? '?'}`,
    );
  } else {
    fs.writeFileSync(OUTPUT, JSON.stringify(baseline, null, 2) + '\n');
    console.log(
      `wrote ${path.relative(root, OUTPUT)}: ${tools.length} tools from mirroir-mcp ${baseline.server.version ?? '?'} (${baseline.server.protocolVersion ?? '?'})`,
    );
    if (stderr.trim() !== '') console.log(`engine stderr: ${stderr.trim().split('\n')[0]}`);
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  cleanup();
}
