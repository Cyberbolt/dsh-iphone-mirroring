#!/usr/bin/env node
/**
 * Live, read-only check against the real engine.
 *
 * Requires `pnpm build` (it imports dist/) and a Mac with mirroir-mcp installed
 * and iPhone Mirroring connected. It never taps or types unless `--act` is
 * passed, which performs a single `press_home` and reports the surface delta.
 *
 * Usage: node scripts/e2e.mjs [--act] [--bin /path/to/mirroir-mcp]
 */

const args = process.argv.slice(2);
const act = args.includes('--act');
const binIndex = args.indexOf('--bin');
const explicitBin = binIndex >= 0 ? args[binIndex + 1] : undefined;

let modules;
try {
  modules = {
    bin: await import('../dist/engine/bin.js'),
    client: await import('../dist/engine/client.js'),
    result: await import('../dist/engine/result.js'),
    surface: await import('../dist/tools/surface.js'),
  };
} catch (error) {
  console.error(`e2e: dist/ is missing (run \`pnpm build\` first): ${error.message}`);
  process.exit(1);
}

const { installHints, isAtLeast, lookupBin, MINIMUM_VERSION, probeVersion } = modules.bin;
const { McpStdioClient } = modules.client;
const { readResult } = modules.result;
const { parseScreen, formatSurface } = modules.surface;

const problems = [];
const check = (condition, message) => {
  console.log(`${condition ? '✓' : '✗'} ${message}`);
  if (!condition) problems.push(message);
};

const lookup =
  explicitBin === undefined
    ? lookupBin(undefined)
    : { status: 'found', bin: { path: explicitBin, source: 'config' } };
if (lookup.status !== 'found') {
  console.error(`e2e: mirroir-mcp not found. Install it with: ${installHints().join(' or ')}`);
  process.exit(1);
}
const bin = lookup.bin.path;
console.log(`engine: ${bin} (${lookup.bin.source})`);

const probe = await probeVersion(bin);
check(probe.version !== undefined, `--version reports ${probe.version ?? '(unknown)'}`);
if (probe.version !== undefined) {
  check(isAtLeast(probe.version), `version is at least ${MINIMUM_VERSION}`);
}

const client = await McpStdioClient.start({
  bin,
  clientName: 'dsh-iphone-mirroring-e2e',
  clientVersion: '0.0.0',
  startTimeoutMs: 20_000,
  requestTimeoutMs: 120_000,
});
console.log(`protocol: ${client.protocolVersion} · server ${client.serverInfo.version ?? '?'}`);

try {
  const tools = await client.listTools();
  check(tools.length >= 40, `tools/list returned ${tools.length} tools`);
  const names = new Set(tools.map((tool) => tool.name));
  for (const required of [
    'describe_screen',
    'tap',
    'type_text',
    'screenshot',
    'status',
    'run_steps',
  ]) {
    check(names.has(required), `upstream has ${required}`);
  }

  // The 0.53 additions the plugin's newer parameters map onto.
  if (probe.version !== undefined && isAtLeast(probe.version, '0.53.0')) {
    for (const required of [
      'scroll_to_top',
      'read_clipboard',
      'touch',
      'hold_keys',
      'measure',
      'start_recording',
      'stop_recording',
      'press_app_switcher',
      'spotlight',
      'reset_app',
      'restart_mirroring',
      'list_targets',
      'switch_target',
    ]) {
      check(names.has(required), `upstream has ${required}`);
    }
  }

  const readOnly = (name) => tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint;
  check(readOnly('describe_screen') === true, 'describe_screen is annotated read-only');
  check(readOnly('tap') === false, 'tap is annotated as changing the phone');

  const status = readResult(await client.callTool('status', {}));
  check(status.text.length > 0, `status: ${status.text.split('\n')[0]?.slice(0, 80)}`);

  const health = readResult(await client.callTool('check_health', {}));
  check(
    !health.text.toLowerCase().includes('failed') || health.text.includes('passed'),
    `check_health: ${health.text.split('\n')[0]}`,
  );

  const screen = readResult(
    await client.callTool('describe_screen', {
      omit_screenshot: true,
      text_only: true,
      settle_ms: 0,
    }),
  );
  const elements = parseScreen(screen.text);
  check(screen.text.length > 0, `describe_screen returned ${screen.text.length} characters`);
  console.log(
    `  parsed ${elements.length} elements, first: ${elements.slice(0, 3).join(' · ') || '(none)'}`,
  );

  const shot = readResult(await client.callTool('screenshot', { scale: 0.2 }));
  check(shot.images.length === 1, `screenshot returned ${shot.images.length} image block(s)`);
  if (shot.images[0] !== undefined) {
    console.log(`  image: ${shot.images[0].mediaType}, ${shot.images[0].data.byteLength} bytes`);
  }

  if (act) {
    const before = parseScreen(
      readResult(
        await client.callTool('describe_screen', {
          omit_screenshot: true,
          text_only: true,
          settle_ms: 0,
        }),
      ).text,
    );
    const home = readResult(await client.callTool('press_home', {}));
    const after = parseScreen(
      readResult(
        await client.callTool('describe_screen', {
          omit_screenshot: true,
          text_only: true,
          settle_ms: 0,
        }),
      ).text,
    );
    console.log(`action: press_home → ${home.text.split('\n')[0]}`);
    console.log(formatSurface({ before, after, screenChars: 400, deltaMax: 8 }));
  }
} finally {
  await client.close();
}

if (problems.length > 0) {
  console.error(`\ne2e: ${problems.length} check(s) failed`);
  process.exit(1);
}
console.log('\ne2e: ok');
