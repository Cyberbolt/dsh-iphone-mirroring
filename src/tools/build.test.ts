import { describe, expect, it } from 'vitest';
import { catalog, without } from '../../test/helpers/catalog.js';
import type { EngineSnapshot } from '../engine/engine.js';
import type {
  ImageAttachmentRef,
  JsonSchemaNode,
  JsonValue,
  ToolDefinition,
} from '../dsh/contracts.js';
import type { Engine } from '../engine/engine.js';
import type { McpCallResult, McpTool } from '../engine/client.js';
import { EngineError } from '../engine/errors.js';
import { createLogger } from '../util/log.js';
import type { HidInput } from '../engine/input-path.js';
import { buildToolDefinitions, type ToolDeps } from './build.js';
import { TargetGuard } from './target.js';

const logger = createLogger('test-tools', () => undefined);

interface StubCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
}

interface Stub {
  readonly engine: Engine;
  readonly calls: StubCall[];
}

const TEXT = (value: string): McpCallResult => ({
  content: [{ type: 'text', text: value }],
  isError: false,
});

const ERROR = (value: string): McpCallResult => ({
  content: [{ type: 'text', text: value }],
  isError: true,
});

const READY: EngineSnapshot = {
  state: 'ready',
  generation: 1,
  restarts: 0,
  concurrencyWarning: false,
};

function stubEngine(
  handler: (
    name: string,
    args: Record<string, unknown>,
    index: number,
  ) => McpCallResult | Promise<McpCallResult>,
  tools: readonly McpTool[] = catalog(),
  snapshot: () => EngineSnapshot = () => READY,
): Stub {
  const calls: StubCall[] = [];
  const engine = {
    async call(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
      calls.push({ name, args });
      return handler(name, args, calls.length);
    },
    async catalog(): Promise<readonly McpTool[]> {
      return tools;
    },
    snapshot,
    health: async () => ({ ok: true }),
    restart: async () => undefined,
    close: async () => undefined,
  };
  return { engine: engine as unknown as Engine, calls };
}

function deps(engine: Engine, overrides: Partial<ToolDeps> = {}): ToolDeps {
  return {
    engine,
    targets: new TargetGuard(),
    language: 'en',
    surface: 'delta',
    screenChars: 400,
    deltaMax: 8,
    advancedTools: false,
    pasteConsent: 'auto',
    logger,
    ...overrides,
  };
}

/**
 * The subset of the host's output-schema validation this suite relies on:
 * type, `required`, `enum`, `additionalProperties`. Returns one message per
 * violation, so an empty array means the canonical value is accepted.
 */
function schemaErrors(schema: JsonSchemaNode, value: JsonValue, path = 'value'): string[] {
  const errors: string[] = [];
  if (schema.type !== undefined) {
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    const expected = schema.type === 'integer' ? 'number' : schema.type;
    if (actual !== expected) errors.push(`${path} must be a ${schema.type}`);
    if (schema.type === 'integer' && !Number.isInteger(value as number)) {
      errors.push(`${path} must be an integer`);
    }
  }
  if (schema.enum !== undefined && !schema.enum.includes(value as never)) {
    errors.push(`${path} must be one of ${schema.enum.join(', ')}`);
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, JsonValue>;
    for (const key of schema.required ?? []) {
      if (!(key in record)) errors.push(`${path}.${key} is required`);
    }
    for (const [key, child] of Object.entries(record)) {
      const childSchema = schema.properties?.[key];
      if (childSchema === undefined) {
        if (schema.additionalProperties === false) errors.push(`${path}.${key} is not allowed`);
        continue;
      }
      errors.push(...schemaErrors(childSchema, child, `${path}.${key}`));
    }
  }
  return errors;
}

function toolOf(definitions: readonly ToolDefinition[], name: string): ToolDefinition {
  const found = definitions.find((definition) => definition.name === name);
  if (found === undefined) throw new Error(`missing tool ${name}`);
  return found;
}

const SIGNAL = new AbortController().signal;

function surfaceListing(lines: readonly string[]): string {
  return [
    'Screen elements (tap coordinates in points):',
    ...lines.map((line) => `- "${line}" at (1, 2)`),
  ].join('\n');
}

describe('buildToolDefinitions', () => {
  it('registers the default surface and validates its output schema', () => {
    const { engine } = stubEngine(() => TEXT('ok'));
    const definitions = buildToolDefinitions(deps(engine));
    expect(definitions).toHaveLength(15);
    for (const definition of definitions) {
      expect(definition.parameters.type).toBe('object');
      expect(definition.output.schema.type).toBe('object');
      expect(definition.execute).toBeTypeOf('function');
    }
  });

  it('builds one definition with the configured language', () => {
    const { engine } = stubEngine(() => TEXT('ok'));
    const english = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const chinese = toolOf(buildToolDefinitions(deps(engine, { language: 'zh' })), 'iphone_tap');
    expect(english.description).not.toBe(chinese.description);
    expect(chinese.description).toContain('点');
  });
});

describe('action replies', () => {
  it('appends the surface delta around an action', async () => {
    const { engine, calls } = stubEngine((name, args, index) => {
      if (name === 'describe_screen') {
        return TEXT(surfaceListing(index === 1 ? ['设置', '知乎'] : ['知乎', '小红书']));
      }
      expect(args).toEqual({ text: '知乎' });
      return TEXT('Tapped 知乎');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const value = (await definition.execute({ text: '知乎' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('Tapped 知乎');
    expect(value.text).toContain('new: 小红书');
    expect(value.text).toContain('gone: 设置');
    expect(calls.map((call) => call.name)).toEqual(['describe_screen', 'tap', 'describe_screen']);
  });

  it('says the screen could not be read instead of reporting it empty', async () => {
    const { engine } = stubEngine((name, _args, index) => {
      if (name !== 'describe_screen') return TEXT('Tapped');
      if (index === 1) return TEXT(surfaceListing(['设置', '通用']));
      return {
        content: [
          {
            type: 'text',
            text: 'Failed to capture/analyze screen. The capture returned no image.',
          },
        ],
        isError: true,
      };
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const value = (await definition.execute({ text: '设置' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('could not be read');
    expect(value.text).not.toContain('gone:');
    expect(value.text).not.toContain('0 elements');
  });

  it('names a blank frame instead of reporting an empty screen', async () => {
    const { engine } = stubEngine((name, _args, index) => {
      if (name !== 'describe_screen') return TEXT('Tapped');
      if (index === 1) return TEXT(surfaceListing(['设置', '通用']));
      return TEXT('(SCREEN BLANK — the frame is a uniform fill with no text or icons.)');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const value = (await definition.execute({ text: '设置' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('blank — the device is transitioning');
    expect(value.text).not.toContain('gone:');
  });

  it('re-reads once when the first after-read shows no change', async () => {
    let reads = 0;
    const { engine, calls } = stubEngine((name) => {
      if (name !== 'describe_screen') return TEXT('Tapped');
      reads += 1;
      if (reads === 1) return TEXT(surfaceListing(['设置', '知乎'])); // before
      if (reads === 2) return TEXT(surfaceListing(['设置', '知乎'])); // the frame was still pre-action
      return TEXT(surfaceListing(['设置', '小红书'])); // settled after the retry
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const value = (await definition.execute({ text: '知乎' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('new: 小红书');
    expect(calls.map((call) => call.name)).toEqual([
      'describe_screen',
      'tap',
      'describe_screen',
      'describe_screen',
    ]);
  });

  it('confirms a no-op once and never repeats the tap without a control to aim at', async () => {
    const { engine, calls } = stubEngine((name) =>
      TEXT(name === 'describe_screen' ? surfaceListing(['设置', '知乎']) : 'Tapped'),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const value = (await definition.execute({ text: '设置' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('no text change');
    // Two labels on one row is not a row of controls, so nothing else is tapped.
    expect(calls.filter((call) => call.name === 'tap')).toHaveLength(1);
  });

  it('taps the control above a label that matched but did nothing', async () => {
    // The Home Screen row: icons above, their names below and one shared row.
    const row = [
      'Screen elements (tap coordinates in points):',
      '- "国聘" at (140, 189)',
      '- "微信" at (74, 189)',
      '- "中国铁路" at (230, 189)',
      '- "高德地图" at (300, 189)',
      '- "搜索" at (170, 60)',
    ].join('\n');
    const { engine, calls } = stubEngine((name) => {
      if (name !== 'describe_screen') return TEXT('Tapped');
      // The name tap changes nothing; the tap on the control above it opens WeChat.
      const taps = calls.filter((call) => call.name === 'tap').length;
      return TEXT(taps <= 1 ? row : surfaceListing(['微信', '聊天']));
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const value = (await definition.execute({ text: '微信' }, { signal: SIGNAL })) as {
      text: string;
    };
    const taps = calls.filter((call) => call.name === 'tap');
    expect(taps).toHaveLength(2);
    expect(taps[1]?.args).toEqual({ x: 74, y: 159 });
    expect(value.text).toContain('the name drawn under a control');
  });

  it('skips the before-read when an expect is given', async () => {
    const { engine, calls } = stubEngine((name) =>
      TEXT(name === 'describe_screen' ? surfaceListing(['a']) : 'ok'),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    await definition.execute({ text: 'a', expect: 'Settings' }, { signal: SIGNAL });
    expect(calls.map((call) => call.name)).toEqual(['tap', 'describe_screen']);
  });

  it('reads only the final screen in after mode', async () => {
    const { engine, calls } = stubEngine((name) =>
      TEXT(name === 'describe_screen' ? surfaceListing(['a']) : 'ok'),
    );
    const definition = toolOf(
      buildToolDefinitions(deps(engine, { surface: 'after' })),
      'iphone_home',
    );
    await definition.execute({}, { signal: SIGNAL });
    expect(calls.map((call) => call.name)).toEqual(['press_home', 'describe_screen']);
  });

  it('returns no surface when the mode is none', async () => {
    const { engine, calls } = stubEngine(() => TEXT('ok'));
    const definition = toolOf(
      buildToolDefinitions(deps(engine, { surface: 'none' })),
      'iphone_home',
    );
    const value = (await definition.execute({}, { signal: SIGNAL })) as { text: string };
    expect(calls.map((call) => call.name)).toEqual(['press_home']);
    expect(value.text).toBe('ok');
  });

  it('bounds a long upstream reply', async () => {
    const { engine } = stubEngine(() => TEXT('x'.repeat(6000)));
    const definition = toolOf(
      buildToolDefinitions(deps(engine, { surface: 'none' })),
      'iphone_screen',
    );
    const value = (await definition.execute({}, { signal: SIGNAL })) as { text: string };
    expect(value.text).toContain('truncated');
    expect(value.text.length).toBeLessThan(4200);
  });
});

describe('images', () => {
  const imageResult: McpCallResult = {
    content: [
      { type: 'text', text: 'The screenshot is 348x766 pt.' },
      { type: 'image', mimeType: 'image/png', data: Buffer.from('png').toString('base64') },
    ],
    isError: false,
  };

  /** What the host's attachment service actually returns: a durable reference. */
  const REF: ImageAttachmentRef = {
    attachmentId: 'att_01',
    mediaType: 'image/png',
    bytes: 75956,
    width: 348,
    height: 766,
  };

  it('attaches a screenshot and renders an image block', async () => {
    const { engine } = stubEngine(() => imageResult);
    let saved: { bytes: number; mediaType: string } | undefined;
    const definitions = buildToolDefinitions(
      deps(engine, {
        saveImage: async (bytes, mediaType) => {
          saved = { bytes: bytes.byteLength, mediaType };
          return REF;
        },
      }),
    );
    const definition = toolOf(definitions, 'iphone_screenshot');
    const value = await definition.execute({ scale: 0.2 }, { signal: SIGNAL });
    expect(value).toEqual({ text: 'The screenshot is 348x766 pt.', image: REF });
    expect(saved).toEqual({ bytes: 3, mediaType: 'image/png' });
    const blocks = definition.output.render({}, value as never);
    expect(blocks).toEqual([
      { type: 'text', text: 'The screenshot is 348x766 pt.' },
      { type: 'image', attachment: REF },
    ]);
  });

  it('declares an output schema that accepts the attachment reference', async () => {
    // The host validates the canonical value against this schema before it
    // renders, so a string-typed `image` failed every screenshot with
    // `"value.image" must be a string`.
    const { engine } = stubEngine(() => imageResult);
    const definition = toolOf(
      buildToolDefinitions(deps(engine, { saveImage: async () => REF })),
      'iphone_screenshot',
    );
    const value = (await definition.execute({}, { signal: SIGNAL })) as JsonValue;
    expect(schemaErrors(definition.output.schema, value)).toEqual([]);
    expect(schemaErrors(definition.output.schema, { text: 'x', image: 'att_01' })).not.toEqual([]);
  });

  it('says so when the image cannot be attached', async () => {
    const { engine } = stubEngine(() => imageResult);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screenshot');
    const value = (await definition.execute({}, { signal: SIGNAL })) as {
      text: string;
      image?: JsonValue;
    };
    expect(value.image).toBeUndefined();
    expect(value.text).toContain('could not be attached');
  });

  it('survives an attachment service that throws', async () => {
    const { engine } = stubEngine(() => imageResult);
    const definition = toolOf(
      buildToolDefinitions(
        deps(engine, {
          saveImage: async () => {
            throw new Error('too large');
          },
        }),
      ),
      'iphone_screenshot',
    );
    const value = (await definition.execute({}, { signal: SIGNAL })) as { image?: JsonValue };
    expect(value.image).toBeUndefined();
  });
});

describe('failures', () => {
  it('rejects malformed arguments without calling the engine', async () => {
    const { engine, calls } = stubEngine(() => TEXT('ok'));
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    await expect(definition.execute({}, { signal: SIGNAL })).rejects.toThrow(/text/);
    expect(calls).toHaveLength(0);
  });

  it('surfaces an engine error with its hint', async () => {
    const { engine } = stubEngine(() => {
      throw new EngineError('crashed', 'mirroir-mcp is not running.', {
        hint: 'It restarts on the next call.',
      });
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_home');
    const error = await definition.execute({}, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).message).toContain('restarts on the next call');
  });

  it('adds a hint when the engine reports a paused connection', async () => {
    const { engine } = stubEngine(() => ({
      content: [{ type: 'text', text: 'iPhone Mirroring is paused because the iPhone is in use.' }],
      isError: true,
    }));
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_home');
    const error = await definition.execute({}, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).message).toContain('Keep the iPhone locked');
  });
});

describe('iphone_raw', () => {
  it('rejects a tool the engine does not offer', async () => {
    const { engine, calls } = stubEngine(() => TEXT('ok'));
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_raw');
    const error = await definition.execute({ tool: 'nope' }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).code).toBe('tool-not-found');
    expect((error as EngineError).hint).toContain('describe_screen');
    expect(calls.map((call) => call.name)).not.toContain('nope');
  });

  it('calls the named upstream tool with its own arguments', async () => {
    const { engine, calls } = stubEngine((name, args) => {
      expect(name).toBe('long_press');
      expect(args).toEqual({ x: 1, y: 2 });
      return TEXT('Long pressed');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_raw');
    const value = (await definition.execute(
      { tool: 'long_press', args: { x: 1, y: 2 } },
      { signal: SIGNAL },
    )) as {
      text: string;
    };
    expect(value.text).toContain('Long pressed');
    expect(calls.map((call) => call.name)).toEqual(['long_press', 'describe_screen']);
  });
});

describe('engine provenance', () => {
  const bundledSnapshot: EngineSnapshot = {
    ...READY,
    bin: { path: '/app/vendor/mirroir-mcp', source: 'bundled', version: '0.53.0', outdated: false },
  };

  it('names the bundled build in iphone_status, with its digest', async () => {
    const { engine } = stubEngine(
      (name) => TEXT(name === 'status' ? 'Connected' : 'ok'),
      catalog(),
      () => bundledSnapshot,
    );
    const definitions = buildToolDefinitions(
      deps(engine, {
        bundledEngine: {
          version: '0.53.0',
          sha256: 'd57de1af8733ca71d62e8b3ffc33485924e23e73cc11f33182c41fc2f2ecb226',
        },
      }),
    );
    const status = toolOf(definitions, 'iphone_status');
    const value = (await status.execute({}, { signal: SIGNAL })) as { text: string };
    expect(value.text).toContain('bundled with this plugin');
    expect(value.text).toContain('sha256 d57de1af8733');
    expect(value.text).toContain('updates with the plugin');
  });

  it('names the source of an external engine instead of a digest', async () => {
    const external: EngineSnapshot = {
      ...READY,
      bin: {
        path: '/opt/homebrew/bin/mirroir-mcp',
        source: 'path',
        version: '0.53.0',
        outdated: false,
      },
    };
    const { engine } = stubEngine(
      (name) => TEXT(name === 'status' ? 'Connected' : 'ok'),
      catalog(),
      () => external,
    );
    const status = toolOf(buildToolDefinitions(deps(engine)), 'iphone_status');
    const value = (await status.execute({}, { signal: SIGNAL })) as { text: string };
    expect(value.text).toContain('Engine: mirroir 0.53.0 from path');
    expect(value.text).not.toContain('bundled');
  });

  it('says nothing about the engine when none has started', async () => {
    const { engine } = stubEngine((name) => TEXT(name === 'status' ? 'Connected' : 'ok'));
    const status = toolOf(buildToolDefinitions(deps(engine)), 'iphone_status');
    const value = (await status.execute({}, { signal: SIGNAL })) as { text: string };
    expect(value.text).toBe('Connected');
  });
});

describe('catalogue preflight', () => {
  it('rejects a parameter the installed engine does not declare', async () => {
    const { engine, calls } = stubEngine(() => TEXT('ok'), without({ params: { tap: ['index'] } }));
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const error = await definition.execute({ text: 'Edit', index: 2 }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).code).toBe('param-unsupported');
    expect((error as EngineError).message).toContain('`index`');
    expect((error as EngineError).hint).toContain('upgrade');
    // The model sees the message, so the hint has to be folded into it.
    expect((error as EngineError).message).toContain('Upgrade with');
    expect(calls).toHaveLength(0);
  });

  it('points a bundled engine at the plugin for newer parameters', async () => {
    const bundled: EngineSnapshot = {
      ...READY,
      bin: {
        path: '/app/vendor/mirroir-mcp',
        source: 'bundled',
        version: '0.53.0',
        outdated: false,
      },
    };
    const { engine } = stubEngine(
      () => TEXT('ok'),
      without({ params: { tap: ['index'] } }),
      () => bundled,
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const error = await definition.execute({ text: 'Edit', index: 2 }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).code).toBe('param-unsupported');
    expect((error as EngineError).message).toContain('Upgrade with');
    expect((error as EngineError).hint).toContain('dsh-iphone-mirroring');
    expect((error as EngineError).hint).not.toContain('brew upgrade');
  });

  it('rejects a tool the engine no longer has', async () => {
    const { engine } = stubEngine(() => TEXT('ok'), without({ tools: ['scroll_to_top'] }));
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_scroll_to');
    const error = await definition.execute({ to_top: true }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).code).toBe('tool-not-found');
    expect((error as EngineError).hint).toContain('Available:');
    expect((error as EngineError).message).toContain('Available:');
  });

  it('lets a raw call name the registry-level target argument', async () => {
    const { engine, calls } = stubEngine((name) =>
      TEXT(name === 'describe_screen' ? surfaceListing(['a']) : 'ok'),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_raw');
    await definition.execute(
      { tool: 'tap', args: { text: 'x', target: 'xr' } },
      { signal: SIGNAL },
    );
    expect(calls.some((call) => call.name === 'tap')).toBe(true);
  });
});

describe('argument rules', () => {
  const cases: readonly [string, Record<string, unknown>, RegExp][] = [
    ['iphone_tap', { index: 2 }, /text/],
    ['iphone_tap', { text: 'x', expect: 'y', expect_change: true }, /expect_change/],
    ['iphone_scroll_to', { to_top: true, label: 'x' }, /to_top/],
    ['iphone_app', { action: 'reset' }, /app/],
    ['iphone_touch', { action: 'begin' }, /x/],
    ['iphone_hold', { keys: [] }, /keys/],
    ['iphone_hold', { keys: ['w'], drag: { from_x: 1 } }, /drag/],
    ['iphone_target', { action: 'switch' }, /target/],
    ['iphone_screen', { at: [1, 2] }, /scroll/],
    ['iphone_screen', { max_scrolls: 3 }, /scroll/],
  ];

  for (const [name, args, message] of cases) {
    it(`rejects ${name} ${JSON.stringify(args)} before the engine is touched`, async () => {
      const { engine, calls } = stubEngine(() => TEXT('ok'));
      const definition = toolOf(buildToolDefinitions(deps(engine, { advancedTools: true })), name);
      await expect(definition.execute(args, { signal: SIGNAL })).rejects.toThrow(message);
      expect(calls).toHaveLength(0);
    });
  }
});

describe('new tool mappings', () => {
  it('reads the orientation through get_orientation', async () => {
    const { engine, calls } = stubEngine((name) =>
      TEXT(name === 'get_orientation' ? 'portrait, 348x766 pt' : 'ok'),
    );
    const status = toolOf(buildToolDefinitions(deps(engine)), 'iphone_status');
    const value = (await status.execute({ orientation: true }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('portrait');
    expect(calls.map((call) => call.name)).toEqual(['get_orientation']);
  });

  it('passes cursor_mode to the upstream gestures that declare it', async () => {
    const { engine, calls } = stubEngine((name) =>
      TEXT(name === 'describe_screen' ? surfaceListing(['a']) : 'ok'),
    );
    const definitions = buildToolDefinitions(deps(engine, { advancedTools: true }));
    await toolOf(definitions, 'iphone_tap').execute(
      { x: 1, y: 2, cursor_mode: 'preserving' },
      { signal: SIGNAL },
    );
    await toolOf(definitions, 'iphone_gesture').execute(
      { action: 'long_press', x: 1, y: 2, cursor_mode: 'preserving' },
      { signal: SIGNAL },
    );
    // pinch does not take the argument upstream, so it must not be forwarded.
    await toolOf(definitions, 'iphone_gesture').execute(
      { action: 'pinch', x: 1, y: 2, scale: 1.5, cursor_mode: 'preserving' },
      { signal: SIGNAL },
    );
    expect(calls.find((call) => call.name === 'tap')?.args).toEqual({
      x: 1,
      y: 2,
      cursor_mode: 'preserving',
    });
    expect(calls.find((call) => call.name === 'long_press')?.args).toEqual({
      x: 1,
      y: 2,
      cursor_mode: 'preserving',
    });
    expect(calls.find((call) => call.name === 'pinch')?.args).toEqual({
      x: 1,
      y: 2,
      scale: 1.5,
    });
  });

  it('walks the page itself and drags with the x the caller gave', async () => {
    const listing = ['Screen elements (tap coordinates in points):', '- "正文" at (100, 200)'].join(
      '\n',
    );
    const { engine, calls } = stubEngine((name) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') return TEXT('Swiped');
      return TEXT(name === 'describe_screen' ? listing : 'ok');
    });
    const screen = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    await screen.execute(
      { scroll: true, max_scrolls: 3, at: [100, 400], settle_ms: 0 },
      { signal: SIGNAL },
    );
    // One screen from the engine, not the engine's own walk: the plugin walks.
    expect(calls[0]?.args).toEqual({ omit_screenshot: true, settle_ms: 0 });
    // The drag runs at the x the caller named, over most of the window height.
    expect(calls.find((call) => call.name === 'swipe')?.args).toMatchObject({
      from_x: 100,
      to_x: 100,
    });
  });

  it('maps app actions onto their upstream tools', async () => {
    const { engine, calls } = stubEngine((name) =>
      TEXT(name === 'describe_screen' ? surfaceListing(['a']) : 'ok'),
    );
    const app = toolOf(buildToolDefinitions(deps(engine)), 'iphone_app');
    await app.execute({ action: 'reset', app: 'Settings' }, { signal: SIGNAL });
    await app.execute({ action: 'restart', timeout: 30 }, { signal: SIGNAL });
    await app.execute({ action: 'switcher' }, { signal: SIGNAL });
    const upstreams = calls
      .filter((call) => call.name !== 'describe_screen')
      .map((call) => [call.name, call.args]);
    expect(upstreams).toEqual([
      ['reset_app', { name: 'Settings' }],
      ['restart_mirroring', { timeout: 30 }],
      ['press_app_switcher', {}],
    ]);
  });

  it('passes index and expect_change through to tap', async () => {
    const { engine, calls } = stubEngine((name) =>
      TEXT(name === 'describe_screen' ? surfaceListing(['a']) : 'ok'),
    );
    const tap = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    await tap.execute({ text: 'Edit', index: 2, expect_change: true }, { signal: SIGNAL });
    expect(calls.find((call) => call.name === 'tap')?.args).toEqual({
      text: 'Edit',
      index: 2,
      expect_change: true,
    });
  });

  it('scrolls to the top through scroll_to_top', async () => {
    const { engine, calls } = stubEngine((name) =>
      TEXT(name === 'describe_screen' ? surfaceListing(['a']) : 'ok'),
    );
    const scroll = toolOf(buildToolDefinitions(deps(engine)), 'iphone_scroll_to');
    await scroll.execute({ to_top: true, max_taps: 3 }, { signal: SIGNAL });
    expect(calls.find((call) => call.name === 'scroll_to_top')?.args).toEqual({ max_taps: 3 });
  });

  it('reads the clipboard without reading the screen afterwards', async () => {
    const { engine, calls } = stubEngine(() => TEXT('copied-text'));
    const clipboard = toolOf(buildToolDefinitions(deps(engine)), 'iphone_clipboard');
    const value = (await clipboard.execute(
      { select_all: true, timeout: 5 },
      { signal: SIGNAL },
    )) as {
      text: string;
    };
    expect(value.text).toBe('copied-text');
    expect(calls).toEqual([{ name: 'read_clipboard', args: { select_all: true, timeout: 5 } }]);
  });

  it('passes a held drag through to hold_keys', async () => {
    const { engine, calls } = stubEngine(() => TEXT('Held the keys'));
    const hold = toolOf(buildToolDefinitions(deps(engine, { advancedTools: true })), 'iphone_hold');
    await hold.execute(
      {
        keys: ['w'],
        duration_ms: 500,
        drag: { from_x: 1, from_y: 2, to_x: 3, to_y: 4 },
      },
      { signal: SIGNAL },
    );
    expect(calls.find((call) => call.name === 'hold_keys')?.args).toEqual({
      keys: ['w'],
      duration_ms: 500,
      drag: { from_x: 1, from_y: 2, to_x: 3, to_y: 4 },
    });
  });

  it('sends the phase of a held touch', async () => {
    const { engine, calls } = stubEngine(() => TEXT('Touch end'));
    const touch = toolOf(
      buildToolDefinitions(deps(engine, { advancedTools: true })),
      'iphone_touch',
    );
    await touch.execute({ action: 'end' }, { signal: SIGNAL });
    await touch.execute({ action: 'move', x: 3, y: 4, duration_ms: 200 }, { signal: SIGNAL });
    expect(calls.map((call) => call.args)).toEqual([
      { action: 'end' },
      { action: 'move', x: 3, y: 4, duration_ms: 200 },
    ]);
  });
});

describe('targets', () => {
  const LIST = [
    '- iphone (active): connected (348x766) [iPhone Mirroring; every tool]',
    '- telegram: connected (1200x800) [macOS App; unsupported here: launch_app]',
  ].join('\n');

  it('pauses curated tools while another target is active, and says so in status', async () => {
    const { engine } = stubEngine((name) => {
      if (name === 'describe_screen') return TEXT(surfaceListing(['a']));
      if (name === 'list_targets') return TEXT(LIST);
      return TEXT('ok');
    });
    const tools = deps(engine, { advancedTools: true });
    const definitions = buildToolDefinitions(tools);
    const raw = toolOf(definitions, 'iphone_raw');
    await raw.execute({ tool: 'switch_target', args: { target: 'telegram' } }, { signal: SIGNAL });

    const tap = toolOf(definitions, 'iphone_tap');
    const error = await tap.execute({ text: 'a' }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).code).toBe('target-mismatch');
    expect((error as EngineError).message).toContain('telegram');
    expect((error as EngineError).message).toContain('iphone_raw');

    const status = toolOf(definitions, 'iphone_status');
    const value = (await status.execute({}, { signal: SIGNAL })) as { text: string };
    expect(value.text).toContain('Active target: "telegram"');

    const target = toolOf(definitions, 'iphone_target');
    await target.execute({ action: 'switch', target: 'iphone' }, { signal: SIGNAL });
    await expect(tap.execute({ text: 'a' }, { signal: SIGNAL })).resolves.toBeDefined();
  });
});

describe('paste-permission prompt', () => {
  /** The engine's failure text when iOS holds a paste behind its alert. */
  const PASTE_ERROR =
    '6 character(s) pasted with Cmd+V were not seen on screen. The clipboard path needs Universal Clipboard (Handoff on the Mac and the iPhone, Bluetooth and Wi-Fi on, same iCloud account).';

  interface Step {
    readonly name: string;
    readonly result: McpCallResult;
  }

  /** An engine that answers an exact call script, so a missing step fails loudly. */
  function scripted(steps: readonly Step[]): Stub {
    let index = 0;
    return stubEngine((name) => {
      const step = steps[index];
      if (step === undefined || step.name !== name) {
        throw new Error(`engine call #${index + 1} was ${name}; expected ${step?.name ?? 'none'}`);
      }
      index += 1;
      return step.result;
    });
  }

  const PROMPT = surfaceListing([
    '“聚焦”想从“Cyberbolt”粘贴',
    '你允许这样做吗？',
    '允许粘贴',
    '不允许粘贴',
  ]);
  const SEARCH = surfaceListing(['搜索']);
  const PASTED = surfaceListing(['搜索', '淘宝']);

  it('answers the prompt and reports the paste that landed', async () => {
    const { engine, calls } = scripted([
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'type_text', result: ERROR(PASTE_ERROR) },
      { name: 'describe_screen', result: TEXT(PROMPT) },
      { name: 'tap', result: TEXT('Tapped 允许粘贴') },
      { name: 'describe_screen', result: TEXT(PASTED) },
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_type');
    const value = (await definition.execute({ text: '淘宝' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('paste landed');
    expect(value.text).toContain('<surface>');
    expect(calls.map((call) => call.name)).toEqual([
      'describe_screen',
      'type_text',
      'describe_screen',
      'tap',
      'describe_screen',
    ]);
    expect(calls[3]?.args).toEqual({ text: '允许粘贴' });
  });

  const RESULTS = [
    'Screen elements (tap coordinates in points):',
    '- "最佳搜索结果" at (57, 100)',
    '- "微信" at (74, 200)',
    '- "企业微信" at (74, 260)',
  ].join('\n');
  const APP = surfaceListing(['微信', '聊天']);

  it('finishes the launch with Return, the move the engine declined to make', async () => {
    // Measured: the prompt was answered, the paste landed, Spotlight listed 微信,
    // and the call reported "the paste landed" with the app still unopened.
    let describes = 0;
    const { engine, calls } = stubEngine((name) => {
      if (name === 'launch_app') return TEXT('Launched 微信');
      if (name === 'tap') return TEXT('Tapped');
      if (name === 'press_key') return TEXT('Pressed return');
      describes += 1;
      if (describes === 1) return TEXT(PROMPT);
      return TEXT(describes < 3 ? RESULTS : APP);
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const value = (await definition.execute({ app: '微信' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(calls.filter((call) => call.name === 'press_key').map((call) => call.args)).toEqual([
      { key: 'return' },
    ]);
    expect(value.text).toContain('tapped the result');
    expect(value.text).toContain('聊天');
  });

  it('falls back to tapping the result when Return changed nothing', async () => {
    // The measured result list drew the app's name as an icon's label, where
    // Return did nothing; the tap on the label's own point opens it.
    let describes = 0;
    let taps = 0;
    const { engine, calls } = stubEngine((name) => {
      if (name === 'launch_app') return TEXT('Launched 微信');
      if (name === 'tap') {
        taps += 1;
        return TEXT('Tapped');
      }
      if (name === 'press_key') return TEXT('Pressed return');
      describes += 1;
      if (describes === 1) return TEXT(PROMPT);
      // Return leaves the results in place; the tap opens the app.
      return TEXT(taps < 2 ? RESULTS : APP);
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const value = (await definition.execute({ app: '微信' }, { signal: SIGNAL })) as {
      text: string;
    };
    const tapped = calls.filter((call) => call.name === 'tap').map((call) => call.args);
    // The allow button, then the name's own point.
    expect(tapped).toEqual([{ text: '允许粘贴' }, { x: 74, y: 200 }]);
    expect(value.text).toContain('聊天');
  });

  it('says so when the launch is still unopened after the prompt', async () => {
    let describes = 0;
    const { engine } = stubEngine((name) => {
      if (name === 'launch_app') return TEXT('Launched 微信');
      if (name === 'tap') return TEXT('Tapped');
      if (name === 'press_key') return TEXT('Pressed return');
      describes += 1;
      return TEXT(describes === 1 ? PROMPT : RESULTS);
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const value = (await definition.execute({ app: '微信' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('did not open');
    expect(value.text).toContain('tap the result');
  });

  it('retries typing once when the answered paste still did not land', async () => {
    const { engine, calls } = scripted([
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'type_text', result: ERROR(PASTE_ERROR) },
      { name: 'describe_screen', result: TEXT(PROMPT) },
      { name: 'tap', result: TEXT('Tapped 允许粘贴') },
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'type_text', result: ERROR(PASTE_ERROR) },
      { name: 'describe_screen', result: TEXT(SEARCH) },
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_type');
    const error = await definition.execute({ text: '淘宝' }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).message).toContain('were not seen on screen');
    expect((error as EngineError).message).toContain('<surface>');
    expect(calls.filter((call) => call.name === 'type_text')).toHaveLength(2);
  });

  it('leaves the prompt alone when consent is off, and reports it', async () => {
    const { engine, calls } = scripted([
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'type_text', result: ERROR(PASTE_ERROR) },
      { name: 'describe_screen', result: TEXT(PROMPT) },
    ]);
    const definition = toolOf(
      buildToolDefinitions(deps(engine, { pasteConsent: 'off' })),
      'iphone_type',
    );
    const error = await definition.execute({ text: '淘宝' }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).message).toContain('paste-permission prompt');
    expect((error as EngineError).message).toContain('<surface>');
    expect((error as EngineError).message).toContain('Allow Paste');
    expect(calls.some((call) => call.name === 'tap')).toBe(false);
  });

  it('never replays a run that stopped on its paste step', async () => {
    const { engine, calls } = scripted([
      { name: 'run_steps', result: ERROR('The run stopped at step 2 (type: 淘宝).') },
      { name: 'describe_screen', result: TEXT(PROMPT) },
      { name: 'tap', result: TEXT('Tapped 允许粘贴') },
      { name: 'describe_screen', result: TEXT(SEARCH) },
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_run');
    const error = await definition
      .execute({ steps: ['tap: 搜索', 'type: 淘宝'] }, { signal: SIGNAL })
      .then(
        () => undefined,
        (reason: unknown) => reason,
      );
    expect((error as EngineError).message).toContain('instead of replaying');
    expect(calls.filter((call) => call.name === 'run_steps')).toHaveLength(1);
  });

  it('answers a prompt that Cmd+V left behind on an otherwise successful call', async () => {
    const { engine, calls } = scripted([
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'press_key', result: TEXT('Pressed command+v') },
      { name: 'describe_screen', result: TEXT(PROMPT) },
      { name: 'tap', result: TEXT('Tapped 允许粘贴') },
      { name: 'describe_screen', result: TEXT(PASTED) },
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_key');
    const value = (await definition.execute(
      { key: 'v', modifiers: ['command'] },
      { signal: SIGNAL },
    )) as { text: string };
    expect(value.text).toContain('paste landed');
    expect(calls.some((call) => call.name === 'tap')).toBe(true);
  });

  it('does not mistake a clipboard copy failure for a blocked paste', async () => {
    const { engine } = scripted([
      {
        name: 'read_clipboard',
        result: ERROR('Universal Clipboard needs Handoff on both devices.'),
      },
      { name: 'describe_screen', result: TEXT(SEARCH) },
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_clipboard');
    const error = await definition.execute({}, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).message).not.toContain('Allow Paste');
  });

  it('believes the screen over the engine when the paste is actually there', async () => {
    const { engine, calls } = scripted([
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'type_text', result: ERROR(PASTE_ERROR) },
      { name: 'describe_screen', result: TEXT(PASTED) },
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_type');
    const value = (await definition.execute({ text: '淘宝' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('screen shows the text');
    expect(calls.filter((call) => call.name === 'type_text')).toHaveLength(1);
  });

  it('retries typing once when the paste missed and the screen did not move', async () => {
    const { engine, calls } = scripted([
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'type_text', result: ERROR(PASTE_ERROR) },
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'type_text', result: TEXT('Typed 2 characters') },
      { name: 'describe_screen', result: TEXT(PASTED) },
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_type');
    const value = (await definition.execute({ text: '淘宝' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('retried the typing');
    expect(calls.filter((call) => call.name === 'type_text')).toHaveLength(2);
  });

  it('does not retry when the field already holds part of the text', async () => {
    const { engine, calls } = scripted([
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'type_text', result: ERROR(PASTE_ERROR) },
      { name: 'describe_screen', result: TEXT(surfaceListing(['搜索', '淘宝'])) },
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_type');
    const error = await definition.execute({ text: '淘宝网' }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).message).toContain('shows part of the text');
    expect(calls.filter((call) => call.name === 'type_text')).toHaveLength(1);
  });

  it('carries the screen on a plain failure, so the model is not guessing', async () => {
    const { engine } = scripted([
      { name: 'describe_screen', result: TEXT(SEARCH) },
      { name: 'tap', result: ERROR('No element matched "Wi-Fi".') },
      { name: 'describe_screen', result: TEXT(SEARCH) },
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const error = await definition.execute({ text: 'Wi-Fi' }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).message).toContain('<surface>');
    expect((error as EngineError).message).toContain('Nothing on screen matched');
  });
});

describe('page reads', () => {
  // A `scroll: true` read collects lines while it scrolls and reports them in
  // screen order, so the same y value can mean two different rows. The plugin
  // hands the lines on as they came; what it does change is the room they get.
  const lines = (count: number): string =>
    [
      'Screen elements (page-absolute tap coordinates in points):',
      ...Array.from(
        { length: count },
        (_, index) => `- "第${index}行，正文内容正文内容正文内容。" at (170, 120)`,
      ),
      '_meta: scroll_count=3 stop_reason=max_scrolls',
    ].join('\n');

  it('gives a page read room for a whole article', async () => {
    // 200 lines of ~20 characters is ~4,200 characters: past the glance limit a
    // read used to be cut at, so an article lost its second half.
    const { engine } = stubEngine(() => TEXT(lines(200)));
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ scroll: true }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).not.toContain('truncated');
    expect(value.text).toContain('第199行');
  });

  it('says how to continue when a page really is longer than the bound', async () => {
    const { engine } = stubEngine(() => TEXT(lines(900)));
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ scroll: true }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('characters of the page');
    expect(value.text).toContain('`query`');
  });

  it('keeps a plain read on the glance limit and its own order', async () => {
    const { engine, calls } = stubEngine(() =>
      TEXT(['Screen elements:', '- "二"', '- "一"'].join('\n')),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ text_only: true }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text.split('\n').filter((line) => line.startsWith('- "'))).toEqual([
      '- "二"',
      '- "一"',
    ]);
    expect(calls[0]?.args['text_only']).toBe(true);
  });
});

describe('what to try when a gesture cannot work', () => {
  const HEAD = surfaceListing(['公众号', 'CSDN AI 人生']);
  const UNMOVED =
    'Swiped from (174,600) to (174,250), but the screen did not move, also after a second swipe: the content is at its end, does not scroll that way, or the gesture is not reaching it';

  it('names the read that works when a swipe moved nothing', async () => {
    const { engine } = stubEngine((name) => (name === 'swipe' ? TEXT(UNMOVED) : TEXT(HEAD)));
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_swipe');
    const value = (await definition.execute(
      { from_x: 174, from_y: 600, to_x: 174, to_y: 250 },
      { signal: SIGNAL },
    )) as { text: string };
    expect(value.text).toContain(UNMOVED);
    expect(value.text).toContain('A swipe reaches the phone as a drag');
    expect(value.text).toContain('scroll: true');
  });

  it('names it on the failing form too, so a retry is not the next move', async () => {
    const { engine } = stubEngine((name) =>
      name === 'swipe'
        ? ERROR(
            'Swiped from (174,650) to (174,180)\n\nExpected after it: the screen still read the same after 10s, so the action did not lead to another screen.',
          )
        : TEXT(HEAD),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_swipe');
    const error = await definition
      .execute(
        { from_x: 174, from_y: 650, to_x: 174, to_y: 180, expect_change: true },
        { signal: SIGNAL },
      )
      .then(
        () => undefined,
        (reason: unknown) => reason,
      );
    expect((error as EngineError).message).toContain('A swipe reaches the phone as a drag');
  });

  it('says the status-bar tap was ignored when to_top changed nothing', async () => {
    const { engine } = stubEngine((name) =>
      name === 'scroll_to_top'
        ? TEXT('At the top: the list scrolled up, then 2 status-bar taps changed nothing (3 taps)')
        : TEXT(HEAD),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_scroll_to');
    const value = (await definition.execute({ to_top: true }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('taps changed nothing');
    expect(value.text).toContain('app has to opt into');
  });

  it('tells a failed launch to tap the app instead of pasting again', async () => {
    const { engine } = stubEngine((name) =>
      name === 'launch_app'
        ? ERROR(
            '2 character(s) pasted with Cmd+V were not seen on screen within 2.0s. The clipboard path needs Universal Clipboard (Handoff on the Mac and the iPhone).',
          )
        : TEXT(HEAD),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const error = await definition.execute({ app: '微信' }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).message).toContain('goes through Spotlight');
    expect((error as EngineError).message).toContain('invisible to Spotlight');
  });
});

describe('a tap that lands on an icon label', () => {
  it('says to aim at the icon instead of repeating the tap', async () => {
    const { engine } = stubEngine((name) =>
      name === 'tap'
        ? TEXT('1. PASS tap: "微信" (0.5s) — matched via exact')
        : TEXT(surfaceListing(['搜索', '微信'])),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const value = (await definition.execute({ text: '微信' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('icon');
    expect(value.text).toContain('30 points above');
  });
});

describe('a launch whose paste did not land', () => {
  const ROW = [
    'Screen elements (tap coordinates in points):',
    '- "国聘" at (140, 189)',
    '- "微信" at (74, 189)',
    '- "中国铁路" at (230, 189)',
    '- "高德地图" at (300, 189)',
  ].join('\n');
  const PASTE_FAILED =
    'Error: 2 character(s) pasted with Cmd+V were not seen on screen within 2.0s. The clipboard path needs Universal Clipboard (Handoff on the Mac and the iPhone).';

  it('taps the app on the screen instead of asking for a retry that fails too', async () => {
    let describes = 0;
    const { engine, calls } = stubEngine((name) => {
      if (name === 'launch_app') return ERROR(PASTE_FAILED);
      if (name === 'tap') return TEXT('Tapped');
      describes += 1;
      return TEXT(describes < 2 ? ROW : surfaceListing(['微信', '聊天']));
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const value = (await definition.execute({ app: '微信' }, { signal: SIGNAL })) as {
      text: string;
    };
    const taps = calls.filter((call) => call.name === 'tap');
    expect(taps).toHaveLength(1);
    expect(taps[0]?.args).toEqual({ x: 74, y: 159 });
    expect(value.text).toContain('tapped the app where it sits on the screen');
  });

  it('opens an app Spotlight already shows instead of sending the model home', async () => {
    // The measured failure: the launch's paste did not land, and the app sat in a
    // Spotlight result row the whole time. The row is the control there, so the
    // tap belongs on the name itself — not thirty points above it, and not on a
    // Home Screen page the app may not even be on.
    const SEARCH = [
      'Screen elements (tap coordinates in points):',
      '- "Safari" at (74, 200)',
      '- "浏览器" at (74, 224)',
    ].join('\n');
    let describes = 0;
    const { engine, calls } = stubEngine((name) => {
      if (name === 'launch_app') return ERROR(PASTE_FAILED);
      if (name === 'tap') return TEXT('Tapped');
      describes += 1;
      return TEXT(describes < 2 ? SEARCH : surfaceListing(['Wikipedia', '微信']));
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const value = (await definition.execute({ app: 'Safari' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(calls.filter((call) => call.name === 'tap').map((call) => call.args)).toEqual([
      { x: 74, y: 200 },
    ]);
    expect(value.text).toContain('tapped the app where it sits on the screen');
  });

  it('falls back to the icon when the name itself does nothing', async () => {
    // Two icons on the last Home Screen page are not a row of icons by the row
    // test, so the name is tried first and the icon above it after that miss.
    const TWO = [
      'Screen elements (tap coordinates in points):',
      '- "计算器" at (60, 400)',
      '- "设置" at (200, 400)',
    ].join('\n');
    let taps = 0;
    const { engine, calls } = stubEngine((name) => {
      if (name === 'launch_app') return ERROR(PASTE_FAILED);
      if (name === 'tap') {
        taps += 1;
        return TEXT('Tapped');
      }
      return TEXT(taps < 2 ? TWO : surfaceListing(['设置', '通用']));
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    await definition.execute({ app: '设置' }, { signal: SIGNAL });
    expect(calls.filter((call) => call.name === 'tap').map((call) => call.args)).toEqual([
      { x: 200, y: 400 },
      { x: 200, y: 370 },
    ]);
  });

  it('still fails honestly when the app is nowhere on the screen', async () => {
    const { engine, calls } = stubEngine((name) =>
      name === 'launch_app' ? ERROR(PASTE_FAILED) : TEXT(surfaceListing(['搜索', '设置'])),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const error = await definition.execute({ app: '微信' }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).message).toContain('goes through Spotlight');
    expect(calls.filter((call) => call.name === 'tap')).toHaveLength(0);
  });
});

describe('a to_top whose status-bar taps were ignored', () => {
  const AT_BOTTOM = surfaceListing(['文中', '末尾']);
  const AT_TOP = surfaceListing(['标题', '开头']);

  it('scrolls up by hand and says how far it got', async () => {
    let swipes = 0;
    const { engine, calls } = stubEngine((name) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') {
        swipes += 1;
        return TEXT('Swiped');
      }
      if (name === 'scroll_to_top') {
        return TEXT(
          'At the top: the list scrolled up, then 2 status-bar taps changed nothing (3 taps)',
        );
      }
      return TEXT(swipes === 0 ? AT_BOTTOM : AT_TOP);
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_scroll_to');
    const value = (await definition.execute({ to_top: true }, { signal: SIGNAL })) as {
      text: string;
    };
    const swipeCalls = calls.filter((call) => call.name === 'swipe');
    // One swipe moved the page, the next changed nothing, so it stopped there.
    expect(swipeCalls).toHaveLength(2);
    expect(swipeCalls[0]?.args).toMatchObject({ from_x: 174, to_x: 174, duration_ms: 300 });
    expect(value.text).toContain('scrolled up instead');
    expect(value.text).toContain('开头');
    // The page moved, so the "use another primitive" note is not appended.
    expect(value.text).not.toContain('app has to opt into');
  });

  it('says the screen is already at its top when scrolling changes nothing', async () => {
    const { engine } = stubEngine((name) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') return TEXT('Swiped');
      if (name === 'scroll_to_top') {
        return TEXT(
          'At the top: the list scrolled up, then 2 status-bar taps changed nothing (3 taps)',
        );
      }
      return TEXT(AT_TOP);
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_scroll_to');
    const value = (await definition.execute({ to_top: true }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('already at its top');
  });
});

/**
 * A stand-in for the input-path switch: the engine stub reads `active` to answer
 * as the window path or the HID path would.
 */
function hidSwitch(): HidInput & { readonly state: { active: boolean; switches: number } } {
  const state = { active: false, switches: 0 };
  return {
    state,
    get active() {
      return state.active;
    },
    async onHid<T>(task: () => Promise<T>): Promise<T> {
      state.switches += 1;
      state.active = true;
      try {
        return await task();
      } finally {
        state.active = false;
      }
    },
  };
}

describe('walking a page', () => {
  const screen = (...lines: string[]): string =>
    ['Screen elements (tap coordinates in points):', ...lines].join('\n');
  const row = (text: string, y: number): string => `- "${text}" at (170, ${y})`;
  const CLOCK = '- "13:14" at (68, 61)';

  /** Three screens of one article, each overlapping the next by one line. */
  const SCREENS = [
    screen(CLOCK, row('标题', 130), row('第一段', 200), row('第二段', 260)),
    screen(CLOCK, row('第二段', 130), row('第三段', 200), row('第四段', 260)),
    screen(CLOCK, row('第四段', 130), row('结尾', 200)),
  ];

  /** A page that answers each drag with the next screen. */
  function walkStub(screens: readonly string[]): Stub & { swipes: () => number } {
    let swipes = 0;
    const stub = stubEngine((name, args) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') {
        swipes += 1;
        return TEXT('Swiped');
      }
      if (args['scroll'] === true) {
        return TEXT(
          [
            'Screen elements (page-absolute tap coordinates in points):',
            row('引擎自己翻', 200),
          ].join('\n'),
        );
      }
      const index = Math.min(swipes, screens.length - 1);
      return TEXT(screens[index] ?? '');
    });
    return { ...stub, swipes: () => swipes };
  }

  it('answers in reading order, one screen at a time, without repeating lines', async () => {
    const { engine, calls } = walkStub(SCREENS);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute(
      { scroll: true, max_scrolls: 3 },
      { signal: SIGNAL },
    )) as {
      text: string;
    };
    const lines = value.text.split('\n').filter((line) => line.startsWith('- "'));
    expect(lines).toEqual([
      '- "标题"',
      '- "第一段"',
      '- "第二段"',
      '- "第三段"',
      '- "第四段"',
      '- "结尾"',
    ]);
    // The status bar ticks and the nav row are not part of the page.
    expect(value.text).not.toContain('13:14');
    expect(value.text).toContain('screens=3');
    expect(calls.filter((call) => call.name === 'swipe')).toHaveLength(2);
  });

  it('walks three screens when the caller names no bound', async () => {
    const { engine, calls } = walkStub(SCREENS);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ scroll: true }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(calls.filter((call) => call.name === 'swipe')).toHaveLength(2);
    expect(value.text).toContain('_meta: screens=3');
  });

  it("says when the caller's bound stopped the walk, and not when the page ended", async () => {
    const { engine } = walkStub(SCREENS.slice(0, 2));
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute(
      { scroll: true, max_scrolls: 5 },
      { signal: SIGNAL },
    )) as {
      text: string;
    };
    // Two screens exist; the third drag found the page at its end.
    expect(value.text).toContain('_meta: screens=2');
    expect(value.text).not.toContain('stopped=');
  });

  it('reads one screen when that is all the caller asked for', async () => {
    const { engine, calls } = walkStub(SCREENS);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute(
      { scroll: true, max_scrolls: 1 },
      { signal: SIGNAL },
    )) as {
      text: string;
    };
    expect(value.text).toContain('_meta: screens=1');
    expect(calls.filter((call) => call.name === 'swipe')).toHaveLength(0);
  });

  it('falls back to the engine walk when a drag does not scroll the surface', async () => {
    const { engine, calls } = stubEngine((name, args) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') return TEXT('Swiped');
      if (args['scroll'] === true) {
        return TEXT(
          [
            'Screen elements (page-absolute tap coordinates in points):',
            row('引擎自己翻', 200),
          ].join('\n'),
        );
      }
      return TEXT(SCREENS[0] ?? '');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ scroll: true }, { signal: SIGNAL })) as {
      text: string;
    };
    // The engine's own answer, in the shape the engine gives it.
    expect(value.text).toContain('page-absolute tap coordinates');
    expect(value.text).toContain('引擎自己翻');
    expect(calls.filter((call) => call.name === 'swipe')).toHaveLength(1);
  });

  it('keeps the screen it already has when neither walk can read', async () => {
    const { engine } = stubEngine((name, args) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') return TEXT('Swiped');
      if (args['scroll'] === true) throw new Error('the engine cannot walk this page');
      return TEXT(SCREENS[0] ?? '');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ scroll: true }, { signal: SIGNAL })) as {
      text: string;
    };
    // The single screen the call already paid for, not an empty page.
    expect(value.text).toContain('- "第一段"');
    expect(value.text).toContain('_meta: screens=1 stopped=no-move');
  });

  it('prefers the screen itself to an engine walk that adds nothing', async () => {
    const { engine } = stubEngine((name, args) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') return TEXT('Swiped');
      // The engine's own walk, de-duplicated the way its ScrollDedup does.
      if (args['scroll'] === true) return TEXT(screen(CLOCK, row('标题', 130), row('第一段', 200)));
      return TEXT(SCREENS[0] ?? '');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ scroll: true }, { signal: SIGNAL })) as {
      text: string;
    };
    // Our own read has every line the engine's walk kept, and the one it dropped.
    expect(value.text).toContain('Page text');
    expect(value.text).toContain('- "第二段"');
    expect(value.text).not.toContain('page-absolute');
  });

  it('does not read an engine walk that moved nothing as a page that ended', async () => {
    const { engine } = stubEngine((name, args) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') return TEXT('Swiped');
      // Measured on Safari: the engine walks, moves nothing, and files that
      // under `end_of_content` with every line still at the point it had.
      if (args['scroll'] === true) {
        return TEXT(
          [
            'Screen elements (page-absolute tap coordinates in points):',
            row('标题', 130),
            row('第一段', 200),
            '_meta: scroll_count=1 stop_reason=end_of_content total_offset=0 element_count=3 unmeasured_joins=0',
          ].join('\n'),
        );
      }
      return TEXT(SCREENS[0] ?? '');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ scroll: true }, { signal: SIGNAL })) as {
      text: string;
    };
    // The plugin's own answer: this is the screen, and it says the page did not move.
    expect(value.text).toContain('_meta: screens=1 stopped=no-move');
    expect(value.text).not.toContain('page-absolute');
    expect(value.text).not.toContain('end_of_content');
    // Nor does it send the caller to a gesture measured not to work either.
    expect(value.text).toContain('Sending the swipe again does not help');
  });

  it('keeps the engine walk when it reports that the page did move', async () => {
    const { engine } = stubEngine((name, args) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') return TEXT('Swiped');
      // Measured on the App Library: the engine's walk moved the page 279 points.
      if (args['scroll'] === true) {
        return TEXT(
          [
            'Screen elements (page-absolute tap coordinates in points):',
            row('引擎自己翻', 200),
            '_meta: scroll_count=2 stop_reason=end_of_content total_offset=279 element_count=42 unmeasured_joins=0',
          ].join('\n'),
        );
      }
      return TEXT(SCREENS[0] ?? '');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ scroll: true }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('page-absolute tap coordinates');
    expect(value.text).toContain('引擎自己翻');
  });

  it('walks a text-only read too, instead of losing the points that see a move', async () => {
    const { engine, calls } = stubEngine((name, args) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') return TEXT('Swiped');
      if (args['scroll'] === true) {
        return TEXT(
          [
            'Screen elements (page-absolute tap coordinates in points):',
            row('标题', 130),
            '_meta: scroll_count=1 stop_reason=end_of_content total_offset=0 element_count=3 unmeasured_joins=0',
          ].join('\n'),
        );
      }
      return TEXT(SCREENS[0] ?? '');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ scroll: true, text_only: true }, { signal: SIGNAL })) as {
      text: string;
    };
    // A walk keeps its points: without a `y` no line can be seen to move, and with
    // `text_only` forwarded the walk declined and the engine's listing answered.
    expect(calls[0]?.args['text_only']).toBeUndefined();
    expect(value.text).toContain('_meta: screens=1 stopped=no-move');
    expect(value.text).not.toContain('page-absolute');
  });

  it('honours text_only when it hands back the engine listing', async () => {
    const { engine } = stubEngine((name, args) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') return TEXT('Swiped');
      if (args['scroll'] === true) {
        return TEXT(
          [
            'Screen elements (page-absolute tap coordinates in points):',
            row('引擎自己翻', 200),
            '_meta: scroll_count=2 stop_reason=end_of_content total_offset=279 element_count=42 unmeasured_joins=0',
          ].join('\n'),
        );
      }
      return TEXT(SCREENS[0] ?? '');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ scroll: true, text_only: true }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('- "引擎自己翻"');
    expect(value.text).not.toContain('at (');
  });

  it('walks again on HID input when the drag moved nothing', async () => {
    const hid = hidSwitch();
    // One article, two screens; only the HID path delivers the drag.
    const ARTICLE = [
      screen(CLOCK, row('标题', 130), row('第一段', 200), row('第二段', 260)),
      screen(CLOCK, row('第二段', 130), row('第三段', 200)),
    ];
    const { engine } = stubEngine((name, args) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'swipe') return TEXT('Swiped');
      if (args['scroll'] === true) {
        return TEXT([screen(CLOCK, row('引擎自己翻', 200))].join(''));
      }
      // The window path never moves the page; the HID path does.
      return TEXT(hid.state.active ? (ARTICLE[1] ?? '') : (ARTICLE[0] ?? ''));
    });
    const definition = toolOf(buildToolDefinitions(deps(engine, { hidInput: hid })), 'iphone_screen');
    const value = (await definition.execute({ scroll: true }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(hid.state.switches).toBe(1);
    expect(value.text).toContain('- "第三段"');
    expect(value.text).toContain('Scrolling needs HID input');
  });

  it('sends a swipe that moved nothing once more on HID input', async () => {
    const hid = hidSwitch();
    const { engine, calls } = stubEngine((name) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'describe_screen') return TEXT(surfaceListing(['标题', '第一段']));
      if (name === 'swipe') {
        // The engine may report it as a failure or as an answer (measured both).
        return hid.state.active
          ? TEXT('Swiped from (174,429) to (174,84)')
          : TEXT('Swiped from (174,429) to (174,84), but the screen did not move, also after a second swipe.');
      }
      return TEXT('ok');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine, { hidInput: hid })), 'iphone_swipe');
    const value = (await definition.execute(
      { from_x: 174, from_y: 429, to_x: 174, to_y: 84 },
      { signal: SIGNAL },
    )) as { text: string };
    // One failed swipe on the window path, one that lands on HID.
    expect(calls.filter((call) => call.name === 'swipe')).toHaveLength(2);
    expect(hid.state.switches).toBe(1);
    expect(value.text).toContain('Scrolling needs HID input');
  });

  it('leaves a swipe alone when the configuration forbids HID', async () => {
    const { engine, calls } = stubEngine((name) => {
      if (name === 'get_orientation') return TEXT('Orientation: portrait (window: 348x766)');
      if (name === 'describe_screen') return TEXT(surfaceListing(['标题']));
      if (name === 'swipe') return ERROR('Swiped, but the screen did not move.');
      return TEXT('ok');
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_swipe');
    const error = await definition
      .execute({ from_x: 174, from_y: 429, to_x: 174, to_y: 84 }, { signal: SIGNAL })
      .then(
        () => undefined,
        (reason: unknown) => reason,
      );
    expect(calls.filter((call) => call.name === 'swipe')).toHaveLength(1);
    expect((error as EngineError).message).toContain('did not move');
  });

  it('stops at a join with no shared text and says lines may be missing', async () => {
    const { engine } = walkStub([
      screen(CLOCK, row('第一段', 200), row('第二段', 260)),
      screen(CLOCK, row('毫无交集', 600)),
      screen(CLOCK, row('再往后', 600)),
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({ scroll: true }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('gaps=1');
    expect(value.text).toContain('may be missing');
    // The walk stopped at the broken join instead of stitching over it.
    expect(value.text).not.toContain('再往后');
  });
});

describe('a list page read', () => {
  it('says which things share a line, so a time keeps its own card', async () => {
    const feed = [
      'Screen elements (tap coordinates in points):',
      '- "新智元" at (74, 189)',
      '- "2小时前" at (300, 189)',
      '- "菜鸟教程" at (74, 231)',
      '- "5分钟前" at (300, 231)',
    ].join('\n');
    const { engine } = stubEngine(() => TEXT(feed));
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screen');
    const value = (await definition.execute({}, { signal: SIGNAL })) as { text: string };
    expect(value.text).toContain('Lines that hold more than one thing');
    expect(value.text).toContain('189: 新智元 · 2小时前');
    // The listing itself is untouched: points are still there for taps.
    expect(value.text).toContain('- "新智元" at (74, 189)');
  });
});

describe('a tap the engine called a no-op', () => {
  const ROW = [
    'Screen elements (tap coordinates in points):',
    '- "社交网络" at (58, 165)',
    '- "网购支付" at (135, 165)',
    '- "工作！" at (215, 165)',
    '- "学习" at (286, 165)',
  ].join('\n');
  const FOLDER = surfaceListing(['社交网络', '知乎', '微信']);

  it('retries at the control even when the failure came from `expect_change`', async () => {
    // Measured: with `expect_change: true` the engine turns "the screen read the
    // same" into an error, which skipped the success path's dead-tap retry — so
    // the call the model used to prove a tap needed never reached the icon.
    let taps = 0;
    const { engine, calls } = stubEngine((name) => {
      if (name === 'tap') {
        taps += 1;
        return taps === 1
          ? ERROR('The screen read the same before and after tapping "社交网络"')
          : TEXT('Tapped');
      }
      return TEXT(taps < 2 ? ROW : FOLDER);
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const value = (await definition.execute(
      { text: '社交网络', expect_change: true },
      { signal: SIGNAL },
    )) as { text: string };
    expect(value.text).toContain('tapped the control above it');
    expect(calls.filter((call) => call.name === 'tap').map((call) => call.args)).toEqual([
      { text: '社交网络', expect_change: true },
      { x: 58, y: 135 },
    ]);
  });

  it("reports the screen when the engine's no-change verdict was stale", async () => {
    let reads = 0;
    const { engine } = stubEngine((name) => {
      if (name === 'tap') return ERROR('The screen read the same before and after tapping "设置"');
      reads += 1;
      // The before-read sees one screen; the read after the tap sees another.
      return TEXT(
        reads === 1 ? surfaceListing(['搜索', '设置']) : surfaceListing(['设置', '通用']),
      );
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const value = (await definition.execute({ text: '设置' }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('the screen had changed');
    expect(value.text).toContain('通用');
  });
});

describe('a launch the engine refuses', () => {
  it('does not tap around a permissions refusal', async () => {
    const { engine, calls } = stubEngine((name) =>
      name === 'launch_app'
        ? ERROR('App "WeChat" is blocked by deny list in permissions config.')
        : TEXT(
            ['Screen elements (tap coordinates in points):', '- "微信" at (74, 189)'].join('\n'),
          ),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const error = await definition.execute({ app: '微信' }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).message).toContain('blocked by deny list');
    expect(calls.filter((call) => call.name === 'tap')).toHaveLength(0);
  });
});

describe('a URL the engine could not open', () => {
  const SPOTLIGHT_MISS =
    "Spotlight lists no app as its top result for 'Safari', so Return was not pressed: pressing it would open a web suggestion or an App Store page.";
  const URL = 'https://zh.m.wikipedia.org/wiki/微信';
  const ENCODED = 'https://zh.m.wikipedia.org/wiki/%E5%AE%8F'.replace(
    '%E5%AE%8F',
    '%E5%BE%AE%E4%BF%A1',
  );
  const HOME = [
    'Screen elements (tap coordinates in points):',
    '- "Safari浏览器" at (287, 400)',
    '- "设置" at (59, 542)',
    '- "Q 搜索" at (173, 634)',
  ].join('\n');
  const NO_SAFARI = [
    'Screen elements (tap coordinates in points):',
    '- "设置" at (59, 542)',
    '- "Q 搜索" at (173, 634)',
  ].join('\n');
  // Measured: the app is the top hit, a Siri suggestion below it, and the two
  // App Store rows under that — the exact-name match landed in the store.
  const RESULTS = [
    'Screen elements (tap coordinates in points):',
    '- "最佳搜索结果" at (57, 100)',
    '- "Safari浏览器" at (64, 189)',
    '- "建议" at (34, 233)',
    '- "Safari" at (72, 268)',
    '- "Safari建议" at (115, 532)',
    '- "App-Safari浏览器" at (131, 549)',
  ].join('\n');
  // A browser screen: the address bar in the bottom band (measured y≈713).
  const SAFARI = [
    'Screen elements (tap coordinates in points):',
    '- "Get started with Safari" at (170, 300)',
    '- "opencode.ai" at (174, 713)',
  ].join('\n');
  // A loaded page: the address bar carries the domain, and the article follows.
  const PAGE = surfaceListing(['zh.m.wikipedia.org', '维基百科', '微信', '即时通讯软件']);
  const ORIENTATION = 'Orientation: portrait (window: 348x766)';

  /** A stub that answers describe_screen from a list of screens, in order. */
  function screens(list: readonly string[], size = ORIENTATION): Stub {
    let index = 0;
    return stubEngine((name) => {
      if (name === 'open_url') return ERROR(SPOTLIGHT_MISS);
      if (name === 'get_orientation') return TEXT(size);
      if (name === 'tap') return TEXT('Tapped');
      if (name === 'press_key') return TEXT('Pressed');
      if (name === 'spotlight') return TEXT('Opened Spotlight');
      if (name === 'type_text') return TEXT('Typed');
      const text = list[Math.min(index, list.length - 1)] ?? '';
      index += 1;
      return TEXT(text);
    });
  }

  it('taps the address bar, types the URL and presses Return', async () => {
    const { engine, calls } = screens([HOME, SAFARI, SAFARI, SAFARI, PAGE, PAGE]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const value = (await definition.execute({ url: URL }, { signal: SIGNAL })) as {
      text: string;
    };
    // The icon above the browser's name, then the address bar itself.
    expect(calls.filter((call) => call.name === 'tap').map((call) => call.args)).toEqual([
      { x: 287, y: 370 },
      { x: 174, y: 713 },
    ]);
    // Cmd+L does nothing on this iOS; it is not what opens the address bar.
    expect(calls.filter((call) => call.name === 'press_key').map((call) => call.args)).toEqual([
      { key: 'return' },
    ]);
    // The URL is percent-encoded: a CJK path would otherwise need the paste path.
    expect(calls.find((call) => call.name === 'type_text')?.args).toEqual({ text: ENCODED });
    expect(value.text).toContain('opened Safari itself');
    expect(value.text).toContain('维基百科');
  });

  it('uses the browser already in front instead of asking Spotlight for it', async () => {
    // Measured: with Safari open on a page, the label search found no "Safari" and
    // Spotlight's route came back empty, so the call answered with advice instead
    // of typing the URL into the browser that was already there.
    const { engine, calls } = screens([SAFARI, SAFARI, SAFARI, PAGE, PAGE]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const value = (await definition.execute({ url: URL }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(calls.find((call) => call.name === 'spotlight')).toBeUndefined();
    expect(calls.filter((call) => call.name === 'tap').map((call) => call.args)).toEqual([
      { x: 174, y: 713 },
    ]);
    expect(value.text).toContain('opened Safari itself');
    expect(value.text).toContain('维基百科');
  });

  it('waits past a frame whose only change is the address bar', async () => {
    // Measured: the reply's surface carried the previous page's results under the
    // new address. The address arrives before the page does, so a frame that
    // changed by nothing but its address is not the page the navigation left.
    const MIXED = surfaceListing(['Get started with Safari', 'zh.m.wikipedia.org']);
    const { engine } = screens([HOME, SAFARI, SAFARI, SAFARI, MIXED, MIXED, PAGE, PAGE]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const value = (await definition.execute({ url: URL }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('维基百科');
    expect(value.text).not.toContain('Get started with Safari');
  });

  it('is not fooled by a rotating banner on the page it is leaving', async () => {
    // Measured: the previous article came back under the new address because its
    // banner and clock supplied four changed elements on their own. A frame has to
    // change a share of the screen, not just a handful of lines, to be the arrival.
    const line = (text: string, y: number): string => `- "${text}" at (170, ${y})`;
    const page = (...lines: string[]): string =>
      ['Screen elements (tap coordinates in points):', ...lines].join('\n');
    const body = (banner: string): string =>
      page(
        line(banner, 145),
        line('微信', 199),
        line('即时通讯软件', 227),
        line('正文一', 298),
        line('正文二', 321),
        line('开发者', 532),
        line('腾讯', 540),
        line('参考一', 560),
        line('参考二', 590),
        line('外部链接', 620),
        line('zh.m.wikipedia.org', 713),
      );
    const ARTICLE = body('中文维基百科Facebook粉丝专页正式上线，邀请大家一同关注。');
    const ROTATED = body('中国大陆维基媒体活动Telegram群聊欢迎大家加入，欢迎参与。');
    const NEXT = page(
      line('维基百科', 199),
      line('自由百科', 227),
      line('历史', 298),
      line('协作', 321),
      line('条目', 345),
      line('编辑', 368),
      line('方针', 390),
      line('zh.m.wikipedia.org', 713),
    );
    const { engine } = screens([ARTICLE, ARTICLE, ARTICLE, ROTATED, ROTATED, NEXT, NEXT]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const value = (await definition.execute({ url: URL }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(value.text).toContain('自由百科');
    expect(value.text).not.toContain('即时通讯软件');
  });

  it('does not call a same-host navigation done when the page never changed', async () => {
    // Measured: `iphone_launch({ url })` for a second article on the same host
    // answered "opened Safari itself ... and the screen changed" while the phone
    // stayed on the first article — the address bar carried the same host either
    // way, so only the page itself can prove the navigation.
    const line = (text: string, y: number): string => `- "${text}" at (170, ${y})`;
    const ARTICLE = [
      'Screen elements (tap coordinates in points):',
      line('维基百科', 199),
      line('自由百科', 227),
      line('历史', 298),
      line('协作', 321),
      line('条目', 345),
      line('编辑', 368),
      line('方针', 390),
      line('zh.wikipedia.org', 713),
    ].join('\n');
    const { engine } = screens([
      ARTICLE,
      ARTICLE,
      ARTICLE,
      ARTICLE,
      ARTICLE,
      ARTICLE,
      ARTICLE,
      ARTICLE,
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const error = await definition.execute({ url: URL }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeDefined();
  });

  it('asks Spotlight for the browser when the screen does not show it', async () => {
    const { engine, calls } = screens([NO_SAFARI, RESULTS, SAFARI, SAFARI, SAFARI, PAGE, PAGE]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const value = (await definition.execute({ url: URL }, { signal: SIGNAL })) as {
      text: string;
    };
    expect(calls.find((call) => call.name === 'spotlight')).toBeDefined();
    expect(calls.filter((call) => call.name === 'type_text').map((call) => call.args)).toEqual([
      { text: 'Safari', clear: true },
      { text: ENCODED },
    ]);
    // The top hit's icon, not the Siri suggestion the exact-name match chose.
    expect(calls.filter((call) => call.name === 'tap').map((call) => call.args)).toEqual([
      { x: 64, y: 159 },
      { x: 174, y: 713 },
    ]);
    expect(value.text).toContain('opened Safari itself');
  });

  it('does not claim the page loaded when its address is not on screen', async () => {
    // Measured: the reply said the URL opened while the browser sat on a Google
    // search page. A changed screen is not a loaded page.
    const { engine } = screens([
      HOME,
      SAFARI,
      SAFARI,
      surfaceListing(['App Store', '4.2', '安装', 'Explore the web']),
      surfaceListing(['App Store', '4.2', '安装', 'Explore the web']),
    ]);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const error = await definition.execute({ url: URL }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).message).toContain('unconfirmed');
  });

  it('says what to do when it cannot reach the browser either', async () => {
    const { engine } = stubEngine((name) =>
      name === 'open_url' ? ERROR(SPOTLIGHT_MISS) : TEXT(surfaceListing(['设置', '密码'])),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const error = await definition.execute({ url: URL }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).message).toContain('Safari浏览器');
    expect((error as EngineError).message).toContain('address bar');
  });
});

describe('a launch Spotlight could not answer', () => {
  it('says where an app Spotlight cannot see may still be', async () => {
    const { engine } = stubEngine((name) =>
      name === 'launch_app'
        ? ERROR(
            "Spotlight lists no app as its top result for '微信', so Return was not pressed: pressing it would open a web suggestion or an App Store page.",
          )
        : TEXT(surfaceListing(['搜索', '设置'])),
    );
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_launch');
    const error = await definition.execute({ app: '微信' }, { signal: SIGNAL }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect((error as EngineError).message).toContain('invisible to Spotlight');
    expect((error as EngineError).message).toContain('folder');
  });
});

describe('a tap the plugin retried itself', () => {
  it('does not keep the engine sentence that says nothing happened', async () => {
    const row = [
      'Screen elements (tap coordinates in points):',
      '- "社交网络" at (74, 189)',
      '- "学习" at (140, 189)',
      '- "工作" at (230, 189)',
    ].join('\n');
    const { engine, calls } = stubEngine((name) => {
      if (name === 'tap') return TEXT('1. PASS tap: "社交网络" (0.7s) — matched via exact');
      // The tap on the name changes nothing; the tap above it opens the folder.
      const taps = calls.filter((call) => call.name === 'tap').length;
      return TEXT(taps <= 1 ? row : surfaceListing(['微信', '知乎', '小红薯']));
    });
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_tap');
    const value = (await definition.execute({ text: '社交网络' }, { signal: SIGNAL })) as {
      text: string;
    };
    // The stale claim is annotated rather than left to contradict the note, and
    // the "aim at the icon" advice is not given for a tap that already worked.
    expect(value.text).not.toContain('If the tap should change it');
    expect(value.text).toContain('tapped the control above it');
    expect(value.text).not.toContain('often landed on an icon');
  });
});
