#!/usr/bin/env node
/**
 * A fake MCP server used by the unit tests.
 *
 * It speaks the same newline-delimited JSON-RPC over stdio as mirroir-mcp but
 * does exactly what a test asks for:
 *
 *   --version            prints `mirroir-mcp 0.53.0` and exits
 *   FAKE_VERSION=<v>     version reported by `--version` and the handshake
 *   FAKE_BANNER=1        writes a startup banner to stderr (captured by the client)
 *   FAKE_JUNK=1          writes one unparsable stdout line
 *   FAKE_MODE=hang       never answers `initialize`
 *   FAKE_MODE=exit       exits immediately after spawning
 *   FAKE_DELAY_MS=<n>    delays every `tools/call` answer
 *   FAKE_PROTOCOL=<v>    protocol version reported in the handshake
 *
 * `tools/list` is generated from `docs/upstream-tools.json`, the same baseline
 * the plugin's unit tests check against, so the fake catalogue cannot drift
 * from what the plugin expects. A call answers with a canned text, or echoes
 * the call for tools a test only needs to see arrive.
 */

import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const VERSION = process.env['FAKE_VERSION'] ?? '0.53.0';

if (process.argv.includes('--version')) {
  process.stdout.write(`mirroir-mcp ${VERSION}\n`);
  process.exit(0);
}

const baseline = JSON.parse(
  readFileSync(new URL('../../docs/upstream-tools.json', import.meta.url), 'utf8'),
);

const banner = process.env['FAKE_BANNER'] === '1';
const junk = process.env['FAKE_JUNK'] === '1';
const mode = process.env['FAKE_MODE'] ?? 'ok';
const delayMs = Number(process.env['FAKE_DELAY_MS'] ?? '0');
const protocol = process.env['FAKE_PROTOCOL'] ?? '2025-11-25';

if (banner) process.stderr.write('[startup] fake mirroir ready\n');
if (mode === 'exit') process.exit(3);

const TOOLS = baseline.tools.map((tool) => ({
  name: tool.name,
  description: `Fake ${tool.name}`,
  inputSchema: {
    type: 'object',
    properties: Object.fromEntries(
      tool.parameters.map((parameter) => [parameter, { type: 'string' }]),
    ),
    ...(tool.required.length === 0 ? {} : { required: [...tool.required] }),
  },
  annotations: {
    readOnlyHint: tool.readOnly === true,
    openWorldHint: true,
  },
}));
const NAMES = new Set(TOOLS.map((tool) => tool.name));

const SCREEN_BEFORE = [
  'Screen elements (tap coordinates in points):',
  '- "社交网络" at (115, 218)',
  '- "设置" at (96, 304)',
  '- "知乎" at (249, 304)',
];

const SCREEN_AFTER = [
  'Screen elements (tap coordinates in points):',
  '- "社交网络" at (115, 218)',
  '- "知乎" at (249, 304)',
  '- "小红书" at (249, 390)',
  '- "知乎" at (249, 304)',
];

/** A 1x1 PNG, small enough to keep fixtures readable. */
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let describeCount = 0;

function text(value) {
  return { type: 'text', text: value };
}

function echo(name, args) {
  return { content: [text(`Called ${name} ${JSON.stringify(args)}`)] };
}

function answerFor(name, args) {
  switch (name) {
    case 'status':
      return {
        content: [
          text('Connected — mirroring active (window: 348x766 pt, pos=(972,43), portrait)'),
        ],
      };
    case 'check_health':
      return { content: [text('All checks passed')] };
    case 'describe_screen': {
      describeCount += 1;
      const listing = describeCount === 1 ? SCREEN_BEFORE : SCREEN_AFTER;
      return {
        content: [
          text(
            args && args.text_only
              ? listing.map((line) => line.replace(/ at \(.*\)$/, '')).join('\n')
              : listing.join('\n'),
          ),
        ],
      };
    }
    case 'screenshot':
      return {
        content: [
          text('The screenshot is 348x766 pt.'),
          { type: 'image', mimeType: 'image/png', data: PNG_1X1 },
        ],
      };
    case 'tap':
      if (args?.text === 'boom') return 'upstream-error';
      return { content: [text(`Tapped ${String(args?.text ?? 'point')}`)] };
    case 'type_text':
      return { content: [text(`Typed ${String(args?.text ?? '')}`)] };
    case 'press_key':
      return { content: [text(`Pressed ${String(args?.key ?? '')}`)] };
    case 'swipe':
      return { content: [text('Swiped')] };
    case 'scroll_to':
      return { content: [text(`Found ${String(args?.label ?? '')}`)] };
    case 'scroll_to_top':
      return { content: [text('List is at its top')] };
    case 'press_home':
      return { content: [text('Home screen')] };
    case 'press_back':
      return { content: [text('Went back')] };
    case 'press_app_switcher':
      return { content: [text('App switcher opened')] };
    case 'spotlight':
      return { content: [text('Spotlight opened')] };
    case 'reset_app':
      return { content: [text(`Reset ${String(args?.name ?? '')}`)] };
    case 'restart_mirroring':
      return { content: [text(`Mirroring restarted in ${String(args?.timeout ?? 60)} s`)] };
    case 'read_clipboard':
      return { content: [text('copied-text')] };
    case 'launch_app':
      return { content: [text(`Launched ${String(args?.name ?? '')}`)] };
    case 'open_url':
      return { content: [text(`Opened ${String(args?.url ?? '')}`)] };
    case 'run_steps': {
      const steps = Array.isArray(args?.steps) ? args.steps : [];
      return { content: [text(`Ran ${steps.length} steps. The screen shows the result.`)] };
    }
    case 'long_press':
      return { content: [text('Long pressed')] };
    case 'double_tap':
      return { content: [text('Double tapped')] };
    case 'shake':
      return { content: [text('Shook the phone')] };
    case 'touch':
      return { content: [text(`Touch ${String(args?.action ?? '')}`)] };
    case 'hold_keys':
      return { content: [text('Held the keys')] };
    case 'measure':
      return { content: [text(`measure ${String(args?.name ?? '')}: 420 ms`)] };
    case 'start_recording':
      return { content: [text(`Recording to ${String(args?.output_path ?? '/tmp/fake.mov')}`)] };
    case 'stop_recording':
      return { content: [text('Saved /tmp/fake.mov')] };
    case 'list_targets':
      return {
        content: [
          text(
            [
              '- iphone (active): connected (348x766) [iPhone Mirroring; every tool]',
              '- telegram: connected (1200x800) [macOS App; unsupported here: launch_app, press_home]',
            ].join('\n'),
          ),
        ],
      };
    case 'switch_target':
      return { content: [text(`Switched to ${String(args?.target ?? '')}`)] };
    case 'set_network':
      if (args?.mode === 'boom') {
        process.stderr.write('[fake] asked to crash\n');
        setTimeout(() => process.exit(9), 10);
        return null;
      }
      return { content: [text(`Network ${String(args?.mode ?? '')}`)] };
    default:
      return NAMES.has(name) ? echo(name, args) : undefined;
  }
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (trimmed === '') return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (message.method === 'notifications/initialized') return;
  if (message.method === 'notifications/cancelled') return;
  if (message.id === undefined) return;

  const reply = (payload) => {
    if (junk) process.stdout.write('not json at all\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...payload }) + '\n');
  };

  if (message.method === 'initialize') {
    if (mode === 'hang') return;
    reply({
      result: {
        protocolVersion: protocol,
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-mirroir', version: VERSION },
        instructions: 'fake instructions',
      },
    });
    return;
  }

  if (message.method === 'tools/list') {
    reply({ result: { tools: TOOLS } });
    return;
  }

  if (message.method === 'tools/call') {
    const name = message.params?.name;
    const args = message.params?.arguments ?? {};
    if (!NAMES.has(name)) {
      reply({ error: { code: -32602, message: `Unknown tool: ${name}` } });
      return;
    }
    const send = () => {
      const result = answerFor(name, args);
      if (result === null) return;
      if (result === 'upstream-error') {
        reply({ error: { code: -32000, message: 'upstream exploded' } });
        return;
      }
      reply({ result: { content: result.content, isError: false } });
    };
    if (delayMs > 0) setTimeout(send, delayMs);
    else send();
    return;
  }

  reply({ error: { code: -32601, message: `Method not found: ${message.method}` } });
});
