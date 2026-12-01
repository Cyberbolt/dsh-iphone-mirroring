#!/usr/bin/env node
/**
 * Live, read-only check against the real engine, through both layers.
 *
 * Requires `pnpm build` (it imports dist/) and a Mac with iPhone Mirroring
 * connected. The engine comes from the same lookup the plugin uses, so the copy
 * bundled in `vendor/` is what runs here — unless `--bin` names another one. The
 * engine layer checks the binary, the catalogue and the raw calls; the tool layer
 * runs the same definitions the host registers, so a broken read-back (a failed
 * screen read reported as an empty screen, a stale frame reported as "no change")
 * shows up here too.
 *
 * It never taps or types unless `--act` is passed, which performs a single
 * `iphone_home` through the tool layer and prints the surface block it returns.
 *
 * Usage: node scripts/e2e.mjs [--act] [--bin /path/to/mirroir-mcp]
 */

const argv = process.argv.slice(2);
const act = argv.includes('--act');
const binIndex = argv.indexOf('--bin');
const explicitBin = binIndex >= 0 ? argv[binIndex + 1] : undefined;

let modules;
try {
  modules = {
    bin: await import('../dist/engine/bin.js'),
    bundled: await import('../dist/engine/bundled.js'),
    engine: await import('../dist/engine/engine.js'),
    result: await import('../dist/engine/result.js'),
    build: await import('../dist/tools/build.js'),
    surface: await import('../dist/tools/surface.js'),
    target: await import('../dist/tools/target.js'),
    platform: await import('../dist/engine/platform.js'),
    log: await import('../dist/util/log.js'),
  };
} catch (error) {
  console.error(`e2e: dist/ is missing (run \`pnpm build\` first): ${error.message}`);
  process.exit(1);
}

const { installHints, isAtLeast, lookupBin, MINIMUM_VERSION, probeVersion } = modules.bin;
const { inspectBundledEngine } = modules.bundled;
const { Engine } = modules.engine;
const { readResult } = modules.result;
const { buildToolDefinitions } = modules.build;
const { classifyScreen } = modules.surface;
const { TargetGuard } = modules.target;
const { createLogger } = modules.log;
const { hostSupport, unsupportedSentence } = modules.platform;

// The plugin supports Apple Silicon Macs only, and so does this check: the
// bundled engine is an arm64 build and the host gate would register no tools.
const support = hostSupport();
if (!support.supported) {
  console.error(`e2e: ${unsupportedSentence(support)}`);
  process.exit(1);
}

const problems = [];
/**
 * Record one check. A failed check can carry the fix, which is the difference
 * between "the plugin is broken" and "this process is not allowed to look".
 */
const check = (condition, message, hint) => {
  console.log(`${condition ? '✓' : '✗'} ${message}`);
  if (!condition) problems.push(hint === undefined ? message : `${message}\n  → ${hint}`);
  return condition;
};

const CAPTURE_HINT =
  'this process cannot capture the screen. Grant Screen Recording to the app that runs the engine ' +
  '(System Settings → Privacy & Security → Screen & System Audio Recording) and keep the iPhone ' +
  'Mirroring window visible: the fallback path can only read the front window.';

const lookup =
  explicitBin === undefined
    ? lookupBin(undefined)
    : { status: 'found', bin: { path: explicitBin, source: 'config' } };
if (lookup.status !== 'found') {
  console.error(
    'e2e: no engine available. Run `pnpm vendor:engine`, or install mirroir-mcp with: ' +
      installHints().join(' or '),
  );
  process.exit(1);
}
const bin = lookup.bin.path;
console.log(`engine: ${bin} (${lookup.bin.source})`);

const bundled = inspectBundledEngine();
console.log(
  `bundled: ${bundled.state}${bundled.version === undefined ? '' : ` · mirroir ${bundled.version}`}` +
    `${bundled.reason === undefined ? '' : ` (${bundled.reason})`}`,
);
if (lookup.bin.source === 'bundled') {
  check(
    bundled.state === 'present' && bundled.path === bin,
    'the engine ran from the bundled copy',
  );
}

const probe = await probeVersion(bin);
check(probe.version !== undefined, `--version reports ${probe.version ?? '(unknown)'}`);
if (probe.version !== undefined) {
  check(isAtLeast(probe.version), `version is at least ${MINIMUM_VERSION}`);
}

const logger = createLogger('e2e', () => undefined);
const engine = new Engine({
  binConfig: bin,
  clientVersion: '0.0.0',
  requestTimeoutMs: 120_000,
  startTimeoutMs: 20_000,
  maxRestarts: 1,
  logger,
});

try {
  const tools = await engine.catalog();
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

  // The additions the plugin's newer parameters map onto.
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
      'get_orientation',
    ]) {
      check(names.has(required), `upstream has ${required}`);
    }
  }

  // Every parameter the curated tools forward must exist on the installed
  // engine, or a newer release is needed.
  const supported = (tool, parameter) => {
    const schema = tools.find((entry) => entry.name === tool)?.inputSchema;
    return Object.prototype.hasOwnProperty.call(schema?.properties ?? {}, parameter);
  };
  for (const [tool, parameter] of [
    ['describe_screen', 'at'],
    ['describe_screen', 'settle_ms'],
    ['tap', 'cursor_mode'],
    ['swipe', 'cursor_mode'],
    ['long_press', 'cursor_mode'],
    ['tap', 'index'],
    ['tap', 'expect_change'],
  ]) {
    check(supported(tool, parameter), `${tool} accepts ${parameter}`);
  }

  const readOnly = (name) => tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint;
  check(readOnly('describe_screen') === true, 'describe_screen is annotated read-only');
  check(readOnly('tap') === false, 'tap is annotated as changing the phone');

  const status = readResult(await engine.call('status', {}));
  check(status.text.length > 0, `status: ${status.text.split('\n')[0]?.slice(0, 80)}`);

  const health = readResult(await engine.call('check_health', {}));
  check(
    !health.text.toLowerCase().includes('failed') || health.text.includes('passed'),
    `check_health: ${health.text.split('\n')[0]}`,
  );

  const screenReply = await engine.call('describe_screen', {
    omit_screenshot: true,
    text_only: true,
    settle_ms: 0,
  });
  const screen = classifyScreen(readResult(screenReply).text, screenReply.isError);
  if (screen.status === 'failed') {
    check(false, 'describe_screen could not read the screen', CAPTURE_HINT);
  } else {
    check(screen.elements.length > 0, `describe_screen read ${screen.elements.length} elements`);
    console.log(`  first: ${screen.elements.slice(0, 3).join(' · ') || '(none)'}`);
  }

  const shot = readResult(await engine.call('screenshot', { scale: 0.2 }));
  if (
    !check(shot.images.length === 1, `screenshot returned ${shot.images.length} image block(s)`)
  ) {
    console.log(`  → ${CAPTURE_HINT}`);
    if (shot.text.length > 0) console.log(`  engine said: ${shot.text.split('\n')[0]}`);
  }
  if (shot.images[0] !== undefined) {
    console.log(`  image: ${shot.images[0].mediaType}, ${shot.images[0].data.byteLength} bytes`);
  }

  // ── tool layer: the definitions the host really registers ────────────────
  const definitions = new Map(
    buildToolDefinitions({
      engine,
      targets: new TargetGuard(),
      language: 'en',
      surface: 'delta',
      screenChars: 400,
      deltaMax: 8,
      advancedTools: true,
      logger,
      ...(bundled.state === 'present' && bundled.manifest?.binarySha256 !== undefined
        ? {
            bundledEngine: {
              version: bundled.version,
              sha256: bundled.manifest.binarySha256,
            },
          }
        : {}),
    }).map((definition) => [definition.name, definition]),
  );
  check(definitions.size === 24, `tool layer registered ${definitions.size} tools`);

  const signal = new AbortController().signal;
  /** Run one tool definition; a tool error is reported, never thrown at the script. */
  const runTool = async (name, args = {}) => {
    const definition = definitions.get(name);
    if (definition === undefined) return { text: '', error: `no tool named ${name}` };
    try {
      const value = await definition.execute(args, { signal });
      return { text: typeof value?.text === 'string' ? value.text : '', error: undefined };
    } catch (error) {
      return { text: '', error: String(error?.message ?? error) };
    }
  };
  /** The first line of a tool error, for one-line check output. */
  const briefly = (error) =>
    String(error ?? '')
      .split('\n')[0]
      ?.slice(0, 160) ?? '';

  const statusText = await runTool('iphone_status');
  check(
    statusText.text.length > 0,
    `iphone_status: ${briefly(statusText.text)}`,
    briefly(statusText.error),
  );

  check(
    /Engine: mirroir \d+\.\d+\.\d+/.test(statusText.text),
    `iphone_status names the engine: ${/Engine:[^\n]*/.exec(statusText.text)?.[0] ?? '(none)'}`,
  );

  const orientation = await runTool('iphone_status', { orientation: true });
  check(
    /portrait|landscape/i.test(orientation.text),
    `iphone_status orientation: ${briefly(orientation.text)}`,
    briefly(orientation.error),
  );

  const screenRead = await runTool('iphone_screen', { text_only: true });
  if (screenRead.error === undefined) {
    check(screenRead.text.length > 0, 'iphone_screen answered');
  } else {
    check(
      false,
      'iphone_screen could not read the screen',
      `${CAPTURE_HINT}\n     engine said: ${briefly(screenRead.error)}`,
    );
  }

  if (act) {
    const home = await runTool('iphone_home');
    check(
      home.text.includes('<surface>'),
      'iphone_home answered with a <surface> block',
      briefly(home.error),
    );
    if (home.text.length > 0) console.log(home.text);
  }
} finally {
  await engine.close();
}

if (problems.length > 0) {
  console.error(`\ne2e: ${problems.length} check(s) failed`);
  for (const problem of problems) console.error(`  ✗ ${problem}`);
  process.exit(1);
}
console.log('\ne2e: ok');
