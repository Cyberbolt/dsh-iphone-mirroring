import { describe, expect, it } from 'vitest';
import { InputPathSwitch } from './input-path.js';
import type { Engine } from './engine.js';
import { createLogger } from '../util/log.js';

const logger = createLogger('test-input-path', () => undefined);

function engineStub(): Engine & { readonly restarts: () => number } {
  let restarts = 0;
  const engine = {
    async restart(): Promise<void> {
      restarts += 1;
    },
  };
  return Object.assign(engine, { restarts: () => restarts }) as unknown as Engine & {
    readonly restarts: () => number;
  };
}

describe('InputPathSwitch', () => {
  it('starts on the window path and leaves the environment alone', () => {
    const env: NodeJS.ProcessEnv = {};
    const switcher = new InputPathSwitch(engineStub(), 'auto', env, logger);
    expect(switcher.active).toBe(false);
    expect(switcher.maySwitch).toBe(true);
    expect(env['MIRROIR_WINDOW_INPUT']).toBeUndefined();
  });

  it('starts on HID when that is what the configuration asks for', () => {
    const env: NodeJS.ProcessEnv = {};
    const switcher = new InputPathSwitch(engineStub(), 'hid', env, logger);
    expect(switcher.active).toBe(true);
    expect(env['MIRROIR_WINDOW_INPUT']).toBe('off');
  });

  it('runs one task on HID and restores the window path afterwards', async () => {
    const env: NodeJS.ProcessEnv = {};
    const engine = engineStub();
    const switcher = new InputPathSwitch(engine, 'auto', env, logger);
    let seen: string | undefined;
    const value = await switcher.onHid(async () => {
      seen = env['MIRROIR_WINDOW_INPUT'];
      return 'done';
    });
    expect(value).toBe('done');
    expect(seen).toBe('off');
    expect(switcher.active).toBe(false);
    expect(env['MIRROIR_WINDOW_INPUT']).toBeUndefined();
    expect(engine.restarts()).toBe(2);
  });

  it('refuses to leave the window path when the configuration says so', async () => {
    const env: NodeJS.ProcessEnv = {};
    const engine = engineStub();
    const switcher = new InputPathSwitch(engine, 'window', env, logger);
    let seen: string | undefined;
    await switcher.onHid(async () => {
      seen = env['MIRROIR_WINDOW_INPUT'];
    });
    expect(seen).toBeUndefined();
    expect(engine.restarts()).toBe(0);
  });

  it('costs nothing while the engine is already on HID', async () => {
    const engine = engineStub();
    const switcher = new InputPathSwitch(engine, 'hid', {}, logger);
    await switcher.onHid(async () => undefined);
    expect(engine.restarts()).toBe(0);
  });
});
