import { describe, expect, it } from 'vitest';
import type { ToolDefinition } from '../dsh/contracts.js';
import type { Engine } from '../engine/engine.js';
import type { McpCallResult } from '../engine/client.js';
import { EngineError } from '../engine/errors.js';
import { createLogger } from '../util/log.js';
import { buildToolDefinitions, type ToolDeps } from './build.js';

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

function stubEngine(
  handler: (
    name: string,
    args: Record<string, unknown>,
    index: number,
  ) => McpCallResult | Promise<McpCallResult>,
  catalog: readonly string[] = [
    'status',
    'check_health',
    'describe_screen',
    'screenshot',
    'tap',
    'long_press',
  ],
): Stub {
  const calls: StubCall[] = [];
  const engine = {
    async call(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
      calls.push({ name, args });
      return handler(name, args, calls.length);
    },
    async catalog(): Promise<{ name: string }[]> {
      return catalog.map((name) => ({ name }));
    },
    snapshot: () => ({ state: 'ready', restarts: 0, concurrencyWarning: false }),
    health: async () => ({ ok: true }),
    restart: async () => undefined,
    close: async () => undefined,
  };
  return { engine: engine as unknown as Engine, calls };
}

function deps(engine: Engine, overrides: Partial<ToolDeps> = {}): ToolDeps {
  return {
    engine,
    language: 'en',
    surface: 'delta',
    screenChars: 400,
    deltaMax: 8,
    advancedTools: false,
    logger,
    ...overrides,
  };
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
    expect(definitions).toHaveLength(13);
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

  it('attaches a screenshot and renders an image block', async () => {
    const { engine } = stubEngine(() => imageResult);
    let saved: { bytes: number; mediaType: string } | undefined;
    const definitions = buildToolDefinitions(
      deps(engine, {
        saveImage: async (bytes, mediaType) => {
          saved = { bytes: bytes.byteLength, mediaType };
          return 'attachment-1';
        },
      }),
    );
    const definition = toolOf(definitions, 'iphone_screenshot');
    const value = await definition.execute({ scale: 0.2 }, { signal: SIGNAL });
    expect(value).toEqual({ text: 'The screenshot is 348x766 pt.', image: 'attachment-1' });
    expect(saved).toEqual({ bytes: 3, mediaType: 'image/png' });
    const blocks = definition.output.render({}, value as never);
    expect(blocks).toEqual([
      { type: 'text', text: 'The screenshot is 348x766 pt.' },
      { type: 'image', attachment: 'attachment-1' },
    ]);
  });

  it('says so when the image cannot be attached', async () => {
    const { engine } = stubEngine(() => imageResult);
    const definition = toolOf(buildToolDefinitions(deps(engine)), 'iphone_screenshot');
    const value = (await definition.execute({}, { signal: SIGNAL })) as {
      text: string;
      image?: string;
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
    const value = (await definition.execute({}, { signal: SIGNAL })) as { image?: string };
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
