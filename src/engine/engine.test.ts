import { afterEach, describe, expect, it } from 'vitest';
import { createFakeBin, type FakeBin } from '../../test/helpers/fake-bin.js';
import { createLogger } from '../util/log.js';
import { Engine, type EngineOptions } from './engine.js';
import { EngineError } from './errors.js';
import { readResult } from './result.js';

const bins: FakeBin[] = [];
const engines: Engine[] = [];
const logger = createLogger('test-engine', () => undefined);

function makeEngine(binConfig: string | undefined, overrides: Partial<EngineOptions> = {}): Engine {
  const engine = new Engine({
    binConfig,
    clientVersion: '0.0.0-test',
    requestTimeoutMs: 5000,
    startTimeoutMs: 5000,
    maxRestarts: 3,
    logger,
    ...overrides,
  });
  engines.push(engine);
  return engine;
}

function fakeBin(env: Record<string, string> = {}): FakeBin {
  const bin = createFakeBin(env);
  bins.push(bin);
  return bin;
}

afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.close().catch(() => undefined);
  for (const bin of bins.splice(0)) bin.dispose();
});

async function catchEngineError(promise: Promise<unknown>): Promise<EngineError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(EngineError);
  return error as EngineError;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('lifecycle', () => {
  it('starts lazily and reports the resolved binary', async () => {
    const engine = makeEngine(fakeBin().path);
    expect(engine.snapshot().state).toBe('idle');
    const payload = readResult(await engine.call('status', {}));
    expect(payload.text).toContain('Connected');
    const snapshot = engine.snapshot();
    expect(snapshot.state).toBe('ready');
    expect(snapshot.bin?.version).toBe('0.53.0');
    expect(snapshot.serverVersion).toBe('0.53.0');
    expect(snapshot.protocolVersion).toBe('2025-11-25');
  });

  it('serializes overlapping calls', async () => {
    const engine = makeEngine(fakeBin({ FAKE_DELAY_MS: '120' }).path);
    const started = Date.now();
    await Promise.all([engine.call('status', {}), engine.call('status', {})]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(230);
  });

  it('reuses one child for sequential calls', async () => {
    const engine = makeEngine(fakeBin().path);
    await engine.call('status', {});
    await engine.call('status', {});
    expect(engine.snapshot().restarts).toBe(0);
  });

  it('restarts after the child dies', async () => {
    const engine = makeEngine(fakeBin().path);
    const error = await catchEngineError(engine.call('set_network', { mode: 'boom' }));
    expect(error.code).toBe('crashed');
    const payload = readResult(await engine.call('status', {}));
    expect(payload.text).toContain('Connected');
    expect(engine.snapshot().state).toBe('ready');
  });

  it('closes and refuses later calls', async () => {
    const engine = makeEngine(fakeBin().path);
    await engine.call('status', {});
    await engine.close();
    const error = await catchEngineError(engine.call('status', {}));
    expect(error.code).toBe('closed');
  });

  it('restart drops the current child', async () => {
    const engine = makeEngine(fakeBin().path);
    await engine.call('status', {});
    const before = engine.snapshot().generation;
    await engine.restart();
    expect(engine.snapshot().state).toBe('ready');
    expect(engine.snapshot().generation).toBe(before + 1);
    const payload = readResult(await engine.call('status', {}));
    expect(payload.text).toContain('Connected');
  });
});

describe('engine source', () => {
  it('runs the bundled engine when nothing is configured', async () => {
    const bundle = fakeBin();
    const engine = makeEngine(undefined, { bundled: { path: bundle.path, version: '0.53.0' } });
    expect(engine.snapshot().pid).toBeUndefined();
    await engine.call('status', {});
    const snapshot = engine.snapshot();
    expect(snapshot.bin?.source).toBe('bundled');
    expect(snapshot.bin?.path).toBe(bundle.path);
    expect(typeof snapshot.pid).toBe('number');
  });

  it('clears the child pid when the engine is stopped', async () => {
    const engine = makeEngine(fakeBin().path);
    await engine.call('status', {});
    expect(typeof engine.snapshot().pid).toBe('number');
    await engine.close();
    expect(engine.snapshot().pid).toBeUndefined();
  });

  it('points a broken explicit path back at the bundled engine', async () => {
    const engine = makeEngine('/nonexistent/mirroir-mcp', { bundled: null });
    const error = await catchEngineError(engine.call('status', {}));
    expect(error.code).toBe('binary-missing');
    expect(error.hint).toContain('bundled');
    expect(error.hint).toContain('brew install');
  });
});

describe('failures', () => {
  it('reports a missing binary with an install hint', async () => {
    const engine = makeEngine('/nonexistent/mirroir-mcp');
    const error = await catchEngineError(engine.call('status', {}));
    expect(error.code).toBe('binary-missing');
    expect(error.hint).toContain('brew install');
    expect(engine.snapshot().state).toBe('failed');
    expect(engine.snapshot().lastError).toContain('not executable');
  });

  it('cools down before retrying a failed start', async () => {
    const engine = makeEngine('/nonexistent/mirroir-mcp');
    await catchEngineError(engine.call('status', {}));
    const error = await catchEngineError(engine.call('status', {}));
    expect(error.code).toBe('cooling-down');
  });

  it('stops restarting once the failure budget is spent', async () => {
    const engine = makeEngine('/nonexistent/mirroir-mcp', { maxRestarts: 0 });
    await catchEngineError(engine.call('status', {}));
    const error = await catchEngineError(engine.call('status', {}));
    expect(error.code).toBe('crashed');
    expect(error.hint).toContain('restart engine');
  });

  it('reports health for a working and a closed engine', async () => {
    const engine = makeEngine(fakeBin().path);
    const healthy = await engine.health();
    expect(healthy.ok).toBe(true);
    expect(healthy.text).toContain('Connected');
    await engine.close();
    const closed = await engine.health();
    expect(closed.ok).toBe(false);
    expect(closed.error).toContain('closed');
  });

  it('rejects a queued call cancelled before its turn', async () => {
    const engine = makeEngine(fakeBin({ FAKE_DELAY_MS: '200' }).path);
    const first = engine.call('status', {});
    const controller = new AbortController();
    const second = engine.call('status', {}, { signal: controller.signal });
    controller.abort();
    await first;
    const error = await catchEngineError(second);
    expect(error.code).toBe('aborted');
  });

  it('exposes the upstream catalogue', async () => {
    const engine = makeEngine(fakeBin().path);
    const tools = await engine.catalog();
    expect(tools.map((tool) => tool.name)).toContain('describe_screen');
    await sleep(1);
  });
});
