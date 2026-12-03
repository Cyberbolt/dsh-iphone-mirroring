import { afterEach, describe, expect, it } from 'vitest';
import { createFakeBin, type FakeBin } from '../../test/helpers/fake-bin.js';
import { McpStdioClient, type McpClientOptions } from './client.js';
import { EngineError } from './errors.js';
import { readResult } from './result.js';

const bins: FakeBin[] = [];
const clients: McpStdioClient[] = [];

async function start(
  env: Record<string, string> = {},
  overrides: Partial<McpClientOptions> = {},
): Promise<McpStdioClient> {
  const bin = createFakeBin(env);
  bins.push(bin);
  const client = await McpStdioClient.start({
    bin: bin.path,
    clientName: 'dsh-iphone-mirroring-test',
    clientVersion: '0.0.0',
    startTimeoutMs: 5000,
    requestTimeoutMs: 5000,
    ...overrides,
  });
  clients.push(client);
  return client;
}

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  for (const bin of bins.splice(0)) bin.dispose();
});

async function expectEngineError(promise: Promise<unknown>, code: string): Promise<EngineError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(EngineError);
  expect((error as EngineError).code).toBe(code);
  return error as EngineError;
}

describe('handshake', () => {
  it('negotiates the protocol and records the server identity', async () => {
    const client = await start();
    expect(client.protocolVersion).toBe('2025-11-25');
    expect(client.serverInfo).toMatchObject({ name: 'fake-mirroir', version: '0.53.0' });
    expect(client.alive).toBe(true);
  });

  it('accepts a protocol revision the server prefers', async () => {
    const client = await start({ FAKE_PROTOCOL: '2030-01-01' });
    expect(client.protocolVersion).toBe('2030-01-01');
  });

  it('fails when the server never answers initialize', async () => {
    await expectEngineError(start({ FAKE_MODE: 'hang' }, { startTimeoutMs: 300 }), 'timeout');
  });

  it('fails when the server exits during startup', async () => {
    await expectEngineError(start({ FAKE_MODE: 'exit' }, { startTimeoutMs: 3000 }), 'crashed');
  });

  it('fails with a binary hint when the path does not exist', async () => {
    const error = await expectEngineError(
      McpStdioClient.start({
        bin: '/nonexistent/mirroir-mcp',
        clientName: 't',
        clientVersion: '0',
        startTimeoutMs: 2000,
        requestTimeoutMs: 2000,
      }),
      'binary-missing',
    );
    expect(error.hint).toContain('brew install');
  });
});

describe('tools', () => {
  it('lists tools once and caches the catalogue', async () => {
    const client = await start();
    const first = await client.listTools();
    expect(first.map((tool) => tool.name)).toContain('describe_screen');
    expect(await client.listTools()).toBe(first);
  });

  it('keeps the read-only annotation the approval guard reasons about', async () => {
    const client = await start();
    const tools = await client.listTools();
    expect(tools.find((tool) => tool.name === 'describe_screen')?.annotations).toEqual({
      readOnlyHint: true,
    });
    expect(tools.find((tool) => tool.name === 'tap')?.annotations).toEqual({ readOnlyHint: false });
  });

  it('returns the text of a call', async () => {
    const client = await start();
    const result = await client.callTool('status', {});
    expect(result.isError).toBe(false);
    expect(readResult(result).text).toContain('Connected');
  });

  it('decodes image blocks into bytes', async () => {
    const client = await start();
    const payload = readResult(await client.callTool('screenshot', { scale: 0.2 }));
    expect(payload.images).toHaveLength(1);
    expect(payload.images[0]?.mediaType).toBe('image/png');
    expect(payload.images[0]?.data.byteLength).toBeGreaterThan(50);
  });

  it('maps an unknown tool to tool-not-found', async () => {
    const client = await start();
    await expectEngineError(client.callTool('does_not_exist', {}), 'tool-not-found');
  });

  it('maps an upstream JSON-RPC error to upstream', async () => {
    const client = await start();
    const error = await expectEngineError(client.callTool('tap', { text: 'boom' }), 'upstream');
    expect(error.message).toContain('upstream exploded');
  });
});

describe('failure handling', () => {
  it('times out and marks the child unusable', async () => {
    const client = await start({ FAKE_DELAY_MS: '3000' }, { requestTimeoutMs: 200 });
    await expectEngineError(client.callTool('status', {}), 'timeout');
    expect(client.alive).toBe(false);
  });

  it('cancels on abort instead of waiting', async () => {
    const client = await start({ FAKE_DELAY_MS: '3000' }, { requestTimeoutMs: 5000 });
    const controller = new AbortController();
    const call = client.callTool('status', {}, { signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await expectEngineError(call, 'aborted');
    expect(client.alive).toBe(false);
  });

  it('rejects with the exit code when the server dies mid-call', async () => {
    const client = await start();
    const error = await expectEngineError(
      client.callTool('set_network', { mode: 'boom' }),
      'crashed',
    );
    expect(error.message).toContain('9');
    expect(error.message).toContain('[fake] asked to crash');
  });

  it('captures stderr and survives unparsable stdout', async () => {
    const client = await start({ FAKE_BANNER: '1', FAKE_JUNK: '1' });
    const result = await client.callTool('status', {});
    expect(readResult(result).text).toContain('Connected');
    expect(client.stderrTail().join('\n')).toContain('[startup] fake mirroir ready');
  });

  it('refuses calls after close', async () => {
    const client = await start();
    await client.close();
    expect(client.alive).toBe(false);
    await expectEngineError(client.callTool('status', {}), 'closed');
  });
});
