/**
 * The plugin's status route on the DSH web server.
 *
 * The browser half (client/client.js) renders a card and talks to this route
 * over HTTP. `webServer` does not authenticate, and any page on the machine can
 * reach 127.0.0.1, so the route runs two fences before it does anything: its
 * own (loopback peer, loopback Host, same origin for CORS-visible requests,
 * JSON bodies only) and then the Host's `ctx.connection.requestRejection`,
 * which adds Connection's Host/Origin fence and requires an authenticated
 * browser session. The local fence goes first so a cross-site request never
 * reaches the credential check. Read-only by default; the mutations it performs
 * are "restart the engine", "copy the install command" and "save the two user
 * settings", the last one through the host's configuration editor rather than
 * by touching the profile patch.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { WebRoute } from '../dsh/contracts.js';
import type { UnsupportedReason } from '../engine/platform.js';
import type { BundledStatus } from '../engine/bundled.js';
import type { EngineSnapshot } from '../engine/engine.js';
import type { LogEntry, Logger } from '../util/log.js';
import { readConfigPatch, type ConfigPatch } from './config.js';
import type { DoctorReport } from './doctor.js';
import type { PeerEngine } from './peers.js';

export const PANEL_PATH = '/dsh-iphone-mirroring/panel';

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const MAX_BODY_BYTES = 4096;

export interface PanelBinary {
  readonly path: string;
  readonly source: string;
  readonly version?: string;
  readonly outdated?: boolean;
}

export interface ProbeResult {
  readonly ok: boolean;
  readonly text?: string;
  readonly error?: string;
}

export interface PanelState {
  readonly plugin: string;
  readonly platform: string;
  readonly arch: string;
  readonly supported: boolean;
  /** Why this host cannot run the plugin; `null` when it can. */
  readonly unsupportedReason: UnsupportedReason | null;
  readonly bin: PanelBinary | null;
  /** The engine this package ships with: present, or why it cannot be used. */
  readonly bundled: BundledStatus;
  /** Other engine processes on this Mac, including a different install. */
  readonly peers: readonly PeerEngine[];
  readonly engine: EngineSnapshot;
  readonly config: Record<string, string | number | boolean>;
  /** Whether the profile can persist a settings change for this row. */
  readonly configWritable: boolean;
  readonly installHints: readonly string[];
  readonly log: readonly LogEntry[];
  readonly checkedAt: number;
  readonly doctor?: DoctorReport;
}

export interface PanelActions {
  doctor(): Promise<DoctorReport>;
  restart(): Promise<void>;
  probe(): Promise<ProbeResult>;
  copyInstall(): Promise<void>;
  /** Persist the two user settings through the profile's configuration editor. */
  saveConfig(patch: ConfigPatch): Promise<void>;
}

export interface PanelOptions {
  readonly getOrigin: () => string;
  readonly state: () => Promise<PanelState>;
  readonly actions: PanelActions;
  readonly logger: Logger;
  /**
   * The Host's admission fence (`ctx.connection.requestRejection`), applied
   * after this route's own fence. Production wiring always supplies it; a test
   * harness may omit it to exercise the local fence alone.
   */
  readonly requestRejection?: (request: ConnectionRequest) => 401 | 403 | undefined;
}

/** Request facts the Host's fence reads: headers only, never the body. */
export interface ConnectionRequest {
  readonly headers: Record<string, string | string[] | undefined>;
}

export interface RequestTrust {
  readonly remoteAddress?: string | undefined;
  readonly host?: string | undefined;
  readonly origin?: string | undefined;
}

/**
 * Whether a request may touch the route: loopback peer, loopback Host header,
 * and no cross-site Origin. A missing Origin is allowed (same-origin GET,
 * curl); `Origin: null` is not.
 */
export function isTrustedRequest(input: RequestTrust, ownOrigin: () => string): boolean {
  const address = input.remoteAddress;
  if (address === undefined || !LOOPBACK_ADDRESSES.has(address)) return false;
  const host = input.host;
  if (host === undefined || !LOOPBACK_HOST.test(host)) return false;
  const origin = input.origin;
  if (origin === undefined) return true;
  if (origin === 'null') return false;
  let own: string;
  try {
    own = ownOrigin();
  } catch {
    return false;
  }
  if (origin === own) return true;
  try {
    const from = new URL(origin);
    const mine = new URL(own);
    return (
      LOOPBACK_HOST.test(from.host) && from.port === mine.port && from.protocol === mine.protocol
    );
  } catch {
    return false;
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (text === '') {
        resolve({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(new Error('body must be a JSON object'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error('body is not JSON'));
      }
    });
    req.on('error', reject);
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function handle(
  options: PanelOptions,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const send = (code: number, body: unknown): void => {
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify(body));
  };

  const trusted = isTrustedRequest(
    {
      remoteAddress: req.socket?.remoteAddress,
      host: headerValue(req.headers.host),
      origin: headerValue(req.headers.origin),
    },
    options.getOrigin,
  );
  if (!trusted) {
    options.logger.warn(
      `panel route refused ${String(req.socket?.remoteAddress)} host=${String(req.headers.host)}`,
    );
    send(403, { error: 'forbidden' });
    return;
  }

  // The Host's fence adds Connection's Host/Origin check and requires an
  // authenticated browser session. It runs after the local one, so a
  // cross-site request never reaches the credential check, and a failure in
  // the check itself fails closed: an unanswerable request is not answered.
  let rejection: 401 | 403 | undefined;
  try {
    rejection = options.requestRejection?.({ headers: req.headers });
  } catch (error) {
    options.logger.warn(`panel route refused: access check failed (${errorMessage(error)})`);
    send(403, { error: 'forbidden' });
    return;
  }
  if (rejection !== undefined) {
    if (rejection === 401) {
      // An expired or missing session is ordinary: the card polls every five
      // seconds and reloading the GUI signs in again.
      options.logger.info('panel route refused: no authenticated session');
    } else {
      options.logger.warn('panel route refused by the host access check');
    }
    send(rejection, { error: rejection === 401 ? 'unauthorized' : 'forbidden' });
    return;
  }

  if (req.method === 'GET') {
    send(200, await options.state());
    return;
  }
  if (req.method !== 'POST') {
    send(405, { error: 'method not allowed' });
    return;
  }
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) {
    send(415, { error: 'expect application/json' });
    return;
  }

  let body: Record<string, unknown>;
  try {
    body = await readJson(req);
  } catch (error) {
    send(400, { error: errorMessage(error) });
    return;
  }

  const action = typeof body['action'] === 'string' ? body['action'] : '';
  try {
    switch (action) {
      case 'doctor': {
        const doctor = await options.actions.doctor();
        send(200, { ...(await options.state()), doctor });
        return;
      }
      case 'restart':
        await options.actions.restart();
        send(200, await options.state());
        return;
      case 'probe': {
        const probe = await options.actions.probe();
        send(200, { ...(await options.state()), probe });
        return;
      }
      case 'copyInstall':
        await options.actions.copyInstall();
        send(200, { ...(await options.state()), copied: true });
        return;
      case 'saveConfig': {
        // The routing key is not a setting; the rest of the body must be one.
        const fields: Record<string, unknown> = { ...body };
        delete fields['action'];
        let patch: ConfigPatch;
        try {
          patch = readConfigPatch(fields);
        } catch (error) {
          send(400, { error: errorMessage(error) });
          return;
        }
        try {
          await options.actions.saveConfig(patch);
        } catch (error) {
          // No state here: a failed write may have restarted the row on its way
          // back, and the card's next poll is the honest source of truth.
          send(200, { actionError: errorMessage(error) });
          return;
        }
        // A successful edit restarts this plugin row before it resolves, so the
        // card confirms the new effective values by polling instead.
        send(200, { saved: true });
        return;
      }
      default:
        send(400, { error: `unknown action: ${action}` });
        return;
    }
  } catch (error) {
    send(200, { ...(await options.state()), actionError: errorMessage(error) });
  }
}

/** The route as registered on `ctx.webServer`. */
export function createPanelRoute(options: PanelOptions): WebRoute {
  return {
    kind: 'exact',
    path: PANEL_PATH,
    handler: (req, res) =>
      handle(options, req as IncomingMessage, res as unknown as ServerResponse),
  };
}
