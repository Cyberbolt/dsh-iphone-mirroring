/**
 * A small MCP client over the stdio transport.
 *
 * Only what this plugin needs is implemented: one `initialize` handshake, a
 * cached `tools/list`, `tools/call`, request cancellation, and a clean kill
 * path. A call that is abandoned (timeout or cancellation) poisons the child
 * instead of retrying: an action may already have reached the phone, and
 * replaying it is worse than paying for a restart.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { missingEngineHint } from './bin.js';
import { EngineError, abortedError, hintFor, timeoutError } from './errors.js';
import {
  LineTooLongError,
  NdjsonDecoder,
  encodeError,
  encodeNotification,
  encodeRequest,
  encodeResult,
  parseIncoming,
  type JsonRpcErrorObject,
} from './jsonrpc.js';

/** Protocol revision this client advertises; the server's answer wins. */
export const DEFAULT_PROTOCOL_VERSION = '2025-11-25';

/** How long a poisoned child may live after its call was abandoned. */
const POISON_GRACE_MS = 600;

/** The part of MCP tool annotations this plugin acts on. */
export interface McpToolAnnotations {
  /** The tool only reads: it changes nothing on the device or the disk. */
  readonly readOnlyHint?: boolean;
}

export interface McpTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
  readonly annotations?: McpToolAnnotations;
}

export interface McpCallResult {
  readonly content: readonly unknown[];
  readonly isError: boolean;
  readonly structuredContent?: unknown;
}

export interface McpServerInfo {
  readonly name?: string;
  readonly version?: string;
  readonly instructions?: string;
}

export interface McpExitInfo {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderrTail: string;
}

export interface McpClientOptions {
  readonly bin: string;
  readonly args?: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly clientName: string;
  readonly clientVersion: string;
  readonly protocolVersion?: string;
  readonly startTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly stderrLimit?: number;
  readonly onStderr?: (line: string) => void;
  readonly onExit?: (info: McpExitInfo) => void;
}

export interface CallOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

interface Pending {
  readonly method: string;
  readonly startedAt: number;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
  readonly signal: AbortSignal | undefined;
  readonly onAbort: (() => void) | undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * Keep the annotations the plugin reasons about: `readOnlyHint` decides whether
 * a raw call needs a DSH approval prompt. Everything else upstream publishes is
 * dropped rather than mirrored into a shape this plugin does not act on.
 */
function readAnnotations(value: unknown): McpToolAnnotations | undefined {
  const record = asRecord(value);
  const readOnlyHint = record['readOnlyHint'];
  if (typeof readOnlyHint !== 'boolean') return undefined;
  return { readOnlyHint };
}

export class McpStdioClient {
  private readonly options: McpClientOptions;
  private readonly decoder = new NdjsonDecoder();
  private readonly pending = new Map<number, Pending>();
  private readonly stderrLines: string[] = [];
  private child: ChildProcessWithoutNullStreams | undefined;
  private exit: McpExitInfo | undefined;
  private poisoned = false;
  private closing = false;
  private nextId = 1;
  private server: McpServerInfo = {};
  private negotiatedProtocol = '';
  private toolCache: readonly McpTool[] | undefined;

  private constructor(options: McpClientOptions) {
    this.options = options;
  }

  /** Spawn the server and complete the MCP handshake. */
  static async start(options: McpClientOptions): Promise<McpStdioClient> {
    const client = new McpStdioClient(options);
    await client.spawnChild();
    await client.handshake();
    return client;
  }

  get alive(): boolean {
    return this.child !== undefined && this.exit === undefined && !this.poisoned && !this.closing;
  }

  /** PID of the spawned engine, so callers can ignore their own run lock. */
  get pid(): number | undefined {
    return this.child?.pid;
  }

  get protocolVersion(): string {
    return this.negotiatedProtocol;
  }

  get serverInfo(): McpServerInfo {
    return this.server;
  }

  /** Last lines the server wrote to stderr; the startup banner lives here. */
  stderrTail(limit = 40): readonly string[] {
    return this.stderrLines.slice(Math.max(0, this.stderrLines.length - limit));
  }

  async listTools(options: CallOptions = {}): Promise<readonly McpTool[]> {
    if (this.toolCache) return this.toolCache;
    const raw = await this.request('tools/list', {}, options);
    const tools = asRecord(raw)['tools'];
    const list: McpTool[] = [];
    if (Array.isArray(tools)) {
      for (const entry of tools) {
        const record = asRecord(entry);
        const name = str(record['name']);
        if (name === undefined) continue;
        const description = str(record['description']);
        const annotations = readAnnotations(record['annotations']);
        list.push({
          name,
          ...(description === undefined ? {} : { description }),
          ...(record['inputSchema'] === undefined ? {} : { inputSchema: record['inputSchema'] }),
          ...(annotations === undefined ? {} : { annotations }),
        });
      }
    }
    this.toolCache = list;
    return list;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: CallOptions = {},
  ): Promise<McpCallResult> {
    const raw = await this.request('tools/call', { name, arguments: args }, options);
    const record = asRecord(raw);
    return {
      content: Array.isArray(record['content']) ? record['content'] : [],
      isError: record['isError'] === true,
      ...(record['structuredContent'] === undefined
        ? {}
        : { structuredContent: record['structuredContent'] }),
    };
  }

  /** Terminate the server: SIGTERM first, SIGKILL when it does not go away. */
  async close(): Promise<void> {
    this.closing = true;
    const child = this.child;
    if (child === undefined || this.exit !== undefined) {
      this.rejectAll(new EngineError('closed', 'The mirroir engine was stopped.'));
      return;
    }
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already gone.
        }
        resolve();
      }, 2000);
      timer.unref?.();
      child.once('exit', done);
      try {
        child.kill('SIGTERM');
      } catch {
        done();
      }
    });
    this.rejectAll(new EngineError('closed', 'The mirroir engine was stopped.'));
  }

  private async spawnChild(): Promise<void> {
    const bin = this.options.bin;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(bin, [...(this.options.args ?? [])], {
        ...(this.options.cwd === undefined ? {} : { cwd: this.options.cwd }),
        ...(this.options.env === undefined ? {} : { env: { ...process.env, ...this.options.env } }),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      throw new EngineError('start-failed', `Could not start ${bin}: ${String(error)}`, {
        hint: missingEngineHint(),
      });
    }
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.onStdout(chunk);
    });
    child.stderr.on('data', (chunk: string) => {
      this.onStderr(chunk);
    });
    child.stdin.on('error', () => {
      // EPIPE after an unexpected exit is reported through `exit` instead.
    });
    child.on('exit', (code, signal) => {
      this.onExit(code, signal);
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new EngineError('start-failed', `${bin} did not start within the start timeout.`, {
            hint: "The binary may be blocked by macOS. Run the plugin panel's health checks.",
          }),
        );
      }, this.options.startTimeoutMs ?? 20_000);
      timer.unref?.();
      child.once('spawn', () => {
        clearTimeout(timer);
        resolve();
      });
      child.once('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(
          error.code === 'ENOENT'
            ? new EngineError('binary-missing', `mirroir-mcp was not found at ${bin}.`, {
                hint: missingEngineHint(),
              })
            : new EngineError('start-failed', `Could not start ${bin}: ${error.message}`),
        );
      });
    });
  }

  private async handshake(): Promise<void> {
    const raw = await this.request(
      'initialize',
      {
        protocolVersion: this.options.protocolVersion ?? DEFAULT_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: this.options.clientName, version: this.options.clientVersion },
      },
      { timeoutMs: this.options.startTimeoutMs ?? 20_000 },
    );
    const record = asRecord(raw);
    const serverInfo = asRecord(record['serverInfo']);
    const name = str(serverInfo['name']);
    const version = str(serverInfo['version']);
    const instructions = str(record['instructions']);
    this.server = {
      ...(name === undefined ? {} : { name }),
      ...(version === undefined ? {} : { version }),
      ...(instructions === undefined ? {} : { instructions }),
    };
    this.negotiatedProtocol = str(record['protocolVersion']) ?? '';
    this.write(encodeNotification('notifications/initialized'));
  }

  private request(method: string, params: unknown, options: CallOptions = {}): Promise<unknown> {
    const { signal } = options;
    if (signal?.aborted === true) {
      return Promise.reject(abortedError('The call was cancelled before it was sent.'));
    }
    if (!this.alive) {
      return Promise.reject(this.notRunningError());
    }
    const timeoutMs = options.timeoutMs ?? this.options.requestTimeoutMs ?? 120_000;
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.abandon(id, timeoutError(method, timeoutMs));
      }, timeoutMs);
      timer.unref?.();
      const onAbort =
        signal === undefined
          ? undefined
          : (): void => {
              this.abandon(id, abortedError());
            };
      if (signal !== undefined && onAbort !== undefined) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.pending.set(id, {
        method,
        startedAt: Date.now(),
        resolve,
        reject,
        timer,
        signal,
        onAbort,
      });
      this.write(encodeRequest(id, method, params));
    });
  }

  /**
   * Give up on one request: tell the server to cancel it, fail the caller, and
   * mark the child as unusable so the next call gets a fresh process.
   */
  private abandon(id: number, error: EngineError): void {
    const pending = this.pending.get(id);
    if (pending === undefined) return;
    this.pending.delete(id);
    this.clear(pending);
    this.write(
      encodeNotification('notifications/cancelled', { requestId: id, reason: error.message }),
    );
    pending.reject(error);
    this.poison();
  }

  private poison(): void {
    if (this.poisoned) return;
    this.poisoned = true;
    const timer = setTimeout(() => {
      this.killNow();
    }, POISON_GRACE_MS);
    timer.unref?.();
  }

  private killNow(): void {
    const child = this.child;
    if (child === undefined || this.exit !== undefined) return;
    try {
      child.kill('SIGKILL');
    } catch {
      // Nothing left to kill.
    }
  }

  private write(line: string): void {
    const child = this.child;
    if (child === undefined) return;
    try {
      child.stdin.write(line);
    } catch (error) {
      this.rejectAll(
        new EngineError('crashed', `Could not write to mirroir-mcp: ${String(error)}`),
      );
    }
  }

  private onStdout(chunk: string): void {
    let lines: string[];
    try {
      lines = this.decoder.push(chunk);
    } catch (error) {
      if (error instanceof LineTooLongError) {
        this.poison();
        this.rejectAll(new EngineError('protocol', error.message));
        return;
      }
      throw error;
    }
    for (const line of lines) {
      const message = parseIncoming(line);
      if (message === null) {
        this.options.onStderr?.(`[unparsable stdout] ${line.slice(0, 200)}`);
        continue;
      }
      if (message.kind === 'response') {
        this.settle(message.id, message.error, message.result);
      } else if (message.kind === 'request') {
        // The server only pings in practice; anything else is unexpected.
        if (message.method === 'ping') this.write(encodeResult(message.id, {}));
        else
          this.write(
            encodeError(message.id, -32601, `Unsupported client method: ${message.method}`),
          );
      }
      // Server notifications (progress, logs) are not needed by this plugin.
    }
  }

  private settle(id: number, error: JsonRpcErrorObject | undefined, result: unknown): void {
    const pending = this.pending.get(id);
    if (pending === undefined) return;
    this.pending.delete(id);
    this.clear(pending);
    if (error === undefined) {
      pending.resolve(result);
      return;
    }
    pending.reject(this.toEngineError(pending.method, error));
  }

  private toEngineError(method: string, error: JsonRpcErrorObject): EngineError {
    const hint = hintFor(error.message);
    if (method === 'tools/call' && error.code === -32602 && /unknown tool/i.test(error.message)) {
      return new EngineError('tool-not-found', error.message, {
        hint: 'Call `iphone_status` to see the engine, or use a tool name from `iphone_raw` help.',
      });
    }
    return new EngineError('upstream', `${method} failed: ${error.message}`, {
      detail: `JSON-RPC ${error.code}`,
      ...(hint === undefined ? {} : { hint }),
    });
  }

  private clear(pending: Pending): void {
    clearTimeout(pending.timer);
    if (pending.signal !== undefined && pending.onAbort !== undefined) {
      pending.signal.removeEventListener('abort', pending.onAbort);
    }
  }

  private onStderr(chunk: string): void {
    for (const line of chunk.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      this.stderrLines.push(trimmed);
      const limit = this.options.stderrLimit ?? 40;
      if (this.stderrLines.length > limit) {
        this.stderrLines.splice(0, this.stderrLines.length - limit);
      }
      this.options.onStderr?.(trimmed);
    }
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    const tail = this.stderrTail().join(' | ');
    this.exit = { code, signal, stderrTail: tail };
    const error = new EngineError(
      'crashed',
      `mirroir-mcp exited (code ${String(code)}, signal ${String(signal)}).${tail === '' ? '' : ` Last output: ${tail}`}`,
      { hint: 'The engine restarts on the next call. Run the panel check if it keeps crashing.' },
    );
    this.rejectAll(error);
    this.options.onExit?.(this.exit);
  }

  private rejectAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      this.clear(pending);
      pending.reject(error);
    }
  }

  private notRunningError(): EngineError {
    if (this.closing) return new EngineError('closed', 'The mirroir engine was stopped.');
    if (this.poisoned)
      return new EngineError('crashed', 'The mirroir engine was restarted after a stuck call.');
    if (this.exit !== undefined) {
      return new EngineError(
        'crashed',
        `mirroir-mcp is not running (exit code ${String(this.exit.code)}).`,
        {
          hint: 'The engine restarts on the next call.',
        },
      );
    }
    return new EngineError('start-failed', 'The mirroir engine has not been started.');
  }
}
