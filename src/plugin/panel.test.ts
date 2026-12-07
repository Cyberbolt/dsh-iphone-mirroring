import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import type { EngineSnapshot } from '../engine/engine.js';
import { createLogger } from '../util/log.js';
import type { DoctorReport } from './doctor.js';
import {
  PANEL_PATH,
  createPanelRoute,
  isTrustedRequest,
  type PanelActions,
  type PanelOptions,
  type PanelState,
} from './panel.js';

const logger = createLogger('test-panel', () => undefined);

const ENGINE: EngineSnapshot = {
  state: 'ready',
  generation: 1,
  restarts: 0,
  concurrencyWarning: false,
};

function state(overrides: Partial<PanelState> = {}): PanelState {
  return {
    plugin: '0.1.0',
    platform: 'darwin',
    arch: 'arm64',
    supported: true,
    unsupportedReason: null,
    bin: { path: '/Users/me/.local/bin/mirroir-mcp', source: 'home-local-bin', version: '0.52.0' },
    bundled: {
      state: 'present',
      path: '/Users/me/plugins/dsh-iphone-mirroring/vendor/mirroir-mcp',
      version: '0.53.0',
      expected: '0.53.0',
      stale: false,
    },
    peers: [],
    engine: ENGINE,
    config: { surface: 'delta' },
    configWritable: true,
    installHints: ['brew install jfarcand/tap/mirroir-mcp'],
    log: [],
    checkedAt: 0,
    ...overrides,
  };
}

const DOCTOR: DoctorReport = { ok: 7, warned: 1, failed: 0, lines: [], raw: '' };

interface Harness {
  readonly options: PanelOptions;
  readonly actions: string[];
}

/** The panel's actions, recording each call (and the saved patch, as JSON). */
function recorder(sink: string[]): PanelActions {
  return {
    doctor: async () => {
      sink.push('doctor');
      return DOCTOR;
    },
    restart: async () => {
      sink.push('restart');
    },
    probe: async () => {
      sink.push('probe');
      return { ok: true, text: 'Connected' };
    },
    copyInstall: async () => {
      sink.push('copyInstall');
    },
    saveConfig: async (patch) => {
      sink.push(`saveConfig:${JSON.stringify(patch)}`);
    },
  };
}

function harness(overrides: Partial<PanelOptions> = {}): Harness {
  const actions: string[] = [];
  const options: PanelOptions = {
    getOrigin: () => 'http://127.0.0.1:52357',
    state: async () => state(),
    actions: recorder(actions),
    logger,
    ...overrides,
  };
  return { options, actions };
}

function getRequest(headers: Record<string, string> = {}): IncomingMessage {
  return {
    method: 'GET',
    headers: { host: '127.0.0.1:52357', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
}

function postRequest(body: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const payload = Buffer.from(JSON.stringify(body));
  const stream = Readable.from([payload]) as unknown as IncomingMessage;
  return Object.assign(stream, {
    method: 'POST',
    headers: {
      host: '127.0.0.1:52357',
      'content-type': 'application/json',
      'content-length': String(payload.length),
      ...headers,
    },
    socket: { remoteAddress: '127.0.0.1' },
  }) as IncomingMessage;
}

interface Captured {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly headers: Record<string, string>;
}

async function call(options: PanelOptions, req: IncomingMessage): Promise<Captured> {
  let status = 0;
  let body = '';
  let headers: Record<string, string> = {};
  const res = {
    writeHead: (code: number, next: Record<string, string>) => {
      status = code;
      headers = next;
      return res;
    },
    end: (chunk?: string) => {
      body = String(chunk ?? '');
      return res;
    },
  } as unknown as ServerResponse;
  const route = createPanelRoute(options);
  expect(route.kind).toBe('exact');
  expect(route.path).toBe(PANEL_PATH);
  await route.handler(req as never, res as never);
  return {
    status,
    body: body === '' ? {} : (JSON.parse(body) as Record<string, unknown>),
    headers,
  };
}

describe('isTrustedRequest', () => {
  const own = (): string => 'http://127.0.0.1:52357';

  it('accepts a loopback request without an Origin', () => {
    expect(isTrustedRequest({ remoteAddress: '127.0.0.1', host: '127.0.0.1:52357' }, own)).toBe(
      true,
    );
    expect(isTrustedRequest({ remoteAddress: '::1', host: '[::1]:52357' }, own)).toBe(true);
  });

  it('rejects a non-loopback peer or Host', () => {
    expect(isTrustedRequest({ remoteAddress: '10.0.0.5', host: '127.0.0.1:52357' }, own)).toBe(
      false,
    );
    expect(isTrustedRequest({ remoteAddress: '127.0.0.1', host: 'evil.example:52357' }, own)).toBe(
      false,
    );
    expect(isTrustedRequest({ remoteAddress: '127.0.0.1' }, own)).toBe(false);
  });

  it('accepts its own Origin and rejects cross-site or null ones', () => {
    expect(
      isTrustedRequest(
        { remoteAddress: '127.0.0.1', host: '127.0.0.1:52357', origin: 'http://127.0.0.1:52357' },
        own,
      ),
    ).toBe(true);
    expect(
      isTrustedRequest(
        { remoteAddress: '127.0.0.1', host: '127.0.0.1:52357', origin: 'http://127.0.0.1:8080' },
        own,
      ),
    ).toBe(false);
    expect(
      isTrustedRequest(
        { remoteAddress: '127.0.0.1', host: '127.0.0.1:52357', origin: 'null' },
        own,
      ),
    ).toBe(false);
    expect(
      isTrustedRequest(
        { remoteAddress: '127.0.0.1', host: '127.0.0.1:52357', origin: 'https://evil.example' },
        own,
      ),
    ).toBe(false);
  });
});

describe('panel route', () => {
  it('answers GET with the panel state', async () => {
    const { options } = harness();
    const response = await call(options, getRequest());
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body['plugin']).toBe('0.1.0');
    expect(response.body['engine']).toEqual(ENGINE);
    expect(response.body['bundled']).toMatchObject({ state: 'present', version: '0.53.0' });
    expect(response.body['peers']).toEqual([]);
  });

  it('carries the host support verdict the card renders', async () => {
    const { options } = harness({
      state: async () =>
        state({
          supported: false,
          arch: 'x64',
          unsupportedReason: 'arch',
          bin: null,
          peers: [],
        }),
    });
    const response = await call(options, getRequest());
    expect(response.body['supported']).toBe(false);
    expect(response.body['arch']).toBe('x64');
    expect(response.body['unsupportedReason']).toBe('arch');
  });

  it('runs an action and returns the refreshed state', async () => {
    const { options, actions } = harness();
    const doctor = await call(options, postRequest({ action: 'doctor' }));
    expect(doctor.status).toBe(200);
    expect(doctor.body['doctor']).toEqual(DOCTOR);
    const probe = await call(options, postRequest({ action: 'probe' }));
    expect(probe.body['probe']).toEqual({ ok: true, text: 'Connected' });
    expect(actions).toEqual(['doctor', 'probe']);
  });

  it('rejects an unknown action and a non-JSON body', async () => {
    const { options } = harness();
    const unknown = await call(options, postRequest({ action: 'delete_everything' }));
    expect(unknown.status).toBe(400);
    expect(unknown.body['error']).toContain('unknown action');

    const wrongType = await call(
      options,
      postRequest({ action: 'probe' }, { 'content-type': 'text/plain' }),
    );
    expect(wrongType.status).toBe(415);
  });

  it('reports an action failure without a 500', async () => {
    const { options } = harness({
      actions: {
        doctor: async () => DOCTOR,
        restart: async () => {
          throw new Error('engine refused to restart');
        },
        probe: async () => ({ ok: false }),
        copyInstall: async () => undefined,
        saveConfig: async () => undefined,
      },
    });
    const response = await call(options, postRequest({ action: 'restart' }));
    expect(response.status).toBe(200);
    expect(response.body['actionError']).toContain('engine refused');
  });

  it('saves the user setting and nothing else', async () => {
    const { options, actions } = harness();
    const response = await call(options, postRequest({ action: 'saveConfig', approvals: 'all' }));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ saved: true });
    expect(actions).toEqual(['saveConfig:{"approvals":"all"}']);
  });

  it('refuses a setting the page does not own', async () => {
    const { options, actions } = harness();
    const surface = await call(options, postRequest({ action: 'saveConfig', surface: 'none' }));
    expect(surface.status).toBe(400);
    expect(surface.body['error']).toContain('unknown setting `surface`');
    // A card left open across the upgrade still sends the removed key.
    const legacy = await call(options, postRequest({ action: 'saveConfig', advancedTools: true }));
    expect(legacy.status).toBe(400);
    expect(legacy.body['error']).toContain('unknown setting `advancedTools`');
    const empty = await call(options, postRequest({ action: 'saveConfig' }));
    expect(empty.status).toBe(400);
    expect(empty.body['error']).toContain('no setting to save');
    expect(actions).toEqual([]);
  });

  it('returns a rejected write as an error instead of pretending it saved', async () => {
    const { options } = harness({
      actions: {
        ...recorder([]),
        saveConfig: async () => {
          throw new Error('overridden by a home patch');
        },
      },
    });
    const response = await call(options, postRequest({ action: 'saveConfig', approvals: 'none' }));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ actionError: 'overridden by a home patch' });
  });

  it('reports whether the profile can save at all', async () => {
    const { options } = harness({ state: async () => state({ configWritable: false }) });
    const response = await call(options, getRequest());
    expect(response.body['configWritable']).toBe(false);
  });

  it('refuses untrusted requests and other methods', async () => {
    const { options } = harness();
    const evil = await call(options, getRequest({ host: 'evil.example' }));
    expect(evil.status).toBe(403);

    const put = await call(
      {
        ...options,
      },
      Object.assign(getRequest(), { method: 'PUT' }),
    );
    expect(put.status).toBe(405);
  });

  it('refuses what the host access check does not admit, without reading state', async () => {
    let reads = 0;
    const { options, actions } = harness({
      state: async () => {
        reads += 1;
        return state();
      },
      requestRejection: () => 401,
    });
    const unauthorized = await call(options, getRequest());
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.body).toEqual({ error: 'unauthorized' });
    expect(reads).toBe(0);

    const forbidden = await call(harness({ requestRejection: () => 403 }).options, getRequest());
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toEqual({ error: 'forbidden' });
    // A mutation is refused the same way the read is.
    const restart = await call(options, postRequest({ action: 'restart' }));
    expect(restart.status).toBe(401);
    expect(actions).toEqual([]);
  });

  it('keeps the local fence in front of the host access check', async () => {
    let checks = 0;
    const { options } = harness({
      requestRejection: () => {
        checks += 1;
        return undefined;
      },
    });
    const crossSite = await call(options, getRequest({ origin: 'https://evil.example' }));
    expect(crossSite.status).toBe(403);
    expect(checks).toBe(0);

    const admitted = await call(options, getRequest());
    expect(admitted.status).toBe(200);
    expect(checks).toBe(1);
  });

  it('fails closed when the host access check throws', async () => {
    const { options } = harness({
      requestRejection: () => {
        throw new Error('connection disposed');
      },
    });
    const response = await call(options, getRequest());
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: 'forbidden' });
  });

  it('answers when the host provides no access check', async () => {
    const response = await call(harness().options, getRequest());
    expect(response.status).toBe(200);
  });
});
