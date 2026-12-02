/**
 * The engine facade: one serialized queue in front of one lazy child process.
 *
 * The phone is a single device with a single focus, so overlapping calls would
 * interleave two actions. Every call runs alone. A child that dies is replaced
 * with exponential backoff; a child that keeps dying stops being restarted and
 * waits for the user (the panel has a restart button).
 */

import os from 'node:os';

import type { Logger } from '../util/log.js';
import {
  MINIMUM_VERSION,
  installHints,
  isAtLeast,
  lookupBin,
  missingEngineHint,
  probeVersion,
  type ResolvedBin,
} from './bin.js';
import { detectBundledEngine, type BundledEngine } from './bundled.js';
import { McpStdioClient, type CallOptions, type McpCallResult, type McpTool } from './client.js';
import { EngineError, hintFor } from './errors.js';
import { describeError, readResult } from './result.js';

const RESTART_WINDOW_MS = 60_000;
const BACKOFF_BASE_MS = 500;
const BACKOFF_MAX_MS = 30_000;

export type EngineState = 'idle' | 'starting' | 'ready' | 'failed' | 'crash-loop' | 'closed';

export interface EngineBinary {
  readonly path: string;
  readonly source: string;
  readonly version?: string;
  readonly outdated: boolean;
}

export interface EngineSnapshot {
  readonly state: EngineState;
  /**
   * How many children this facade has started. A new value means a new engine
   * process, so any per-process state the tools kept (the active target) is
   * stale and must be dropped.
   */
  readonly generation: number;
  readonly protocolVersion?: string;
  readonly serverVersion?: string;
  readonly restarts: number;
  readonly lastError?: string;
  readonly bin?: EngineBinary;
  /** PID of the engine child, so the panel can ignore its own run lock. */
  readonly pid?: number;
  /** True once the binary wrote "another process runs" to stderr. */
  readonly concurrencyWarning: boolean;
}

export interface EngineOptions {
  readonly binConfig: string | undefined;
  readonly clientVersion: string;
  readonly requestTimeoutMs: number;
  readonly startTimeoutMs: number;
  readonly maxRestarts: number;
  readonly logger: Logger;
  readonly protocolVersion?: string;
  /**
   * The engine bundled with the plugin, or `null` to look for an installed one
   * only. Detected on first use when omitted.
   */
  readonly bundled?: BundledEngine | null;
  /**
   * Environment for the engine child, read at every spawn.
   *
   * The caller keeps the object and may change it between restarts: the engine
   * reads its settings once per process, so a setting that has to change (the
   * input path, for one) costs a restart rather than a call.
   */
  readonly env?: NodeJS.ProcessEnv;
}

export class Engine {
  private readonly options: EngineOptions;
  private client: McpStdioClient | undefined;
  private starting: Promise<McpStdioClient> | undefined;
  private queueTail: Promise<unknown> = Promise.resolve();
  private state: EngineState = 'idle';
  private binary: EngineBinary | undefined;
  private serverVersion: string | undefined;
  private protocolVersion: string | undefined;
  private lastError: string | undefined;
  private concurrencyWarning = false;
  private childPid: number | undefined;
  private restartTimes: number[] = [];
  private generation = 0;
  private nextAttemptAt = 0;

  constructor(options: EngineOptions) {
    this.options = options;
  }

  snapshot(): EngineSnapshot {
    return {
      state: this.state,
      generation: this.generation,
      restarts: this.restartTimes.length,
      concurrencyWarning: this.concurrencyWarning,
      ...(this.protocolVersion === undefined ? {} : { protocolVersion: this.protocolVersion }),
      ...(this.serverVersion === undefined ? {} : { serverVersion: this.serverVersion }),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
      ...(this.binary === undefined ? {} : { bin: this.binary }),
      ...(this.childPid === undefined ? {} : { pid: this.childPid }),
    };
  }

  /** Run one upstream tool call. Calls are serialized; cancellation is honored. */
  call(
    name: string,
    args: Record<string, unknown>,
    options: CallOptions = {},
  ): Promise<McpCallResult> {
    return this.enqueue(async () => {
      const client = await this.ensureClient();
      return client.callTool(name, args, options);
    }, options.signal);
  }

  /** The upstream tool catalogue, used to validate `iphone_raw` targets. */
  catalog(options: CallOptions = {}): Promise<readonly McpTool[]> {
    return this.enqueue(async () => {
      const client = await this.ensureClient();
      return client.listTools(options);
    }, options.signal);
  }

  /** Cheap liveness probe for tools and the panel. */
  async health(): Promise<{ ok: boolean; text?: string; error?: string }> {
    try {
      const result = await this.call(
        'status',
        {},
        {
          timeoutMs: Math.min(this.options.requestTimeoutMs, 20_000),
        },
      );
      const text = readResult(result).text;
      if (result.isError) return { ok: false, error: text || 'mirroir status reported a failure.' };
      return { ok: true, text };
    } catch (error) {
      return { ok: false, error: describeError(error) };
    }
  }

  /** Drop the current child (if any) and allow a fresh start. */
  async restart(): Promise<void> {
    if (this.state === 'closed') {
      throw new EngineError('closed', 'The engine was closed with the plugin.');
    }
    const client = this.client;
    this.client = undefined;
    this.childPid = undefined;
    this.restartTimes = [];
    this.nextAttemptAt = 0;
    this.state = 'idle';
    this.lastError = undefined;
    if (client !== undefined) await client.close().catch(() => undefined);
    await this.ensureClient();
  }

  async close(): Promise<void> {
    this.state = 'closed';
    const client = this.client;
    this.client = undefined;
    this.childPid = undefined;
    if (client !== undefined) await client.close().catch(() => undefined);
  }

  /**
   * Serialize one task behind the previous one, so the queue keeps its order
   * even when a task fails. A call cancelled before its turn never touches the
   * engine.
   */
  private enqueue<T>(task: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (signal?.aborted === true) {
      return Promise.reject(
        new EngineError('aborted', 'The call was cancelled before it reached the engine.'),
      );
    }
    const run = this.queueTail.then(async () => {
      if (signal?.aborted === true) {
        throw new EngineError('aborted', 'The call was cancelled while waiting for the engine.');
      }
      return task();
    });
    this.queueTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async ensureClient(): Promise<McpStdioClient> {
    if (this.state === 'closed') {
      throw new EngineError('closed', 'The mirroir engine is closed.');
    }
    const current = this.client;
    if (current !== undefined && current.alive) return current;
    if (current !== undefined) {
      this.client = undefined;
      this.childPid = undefined;
      void current.close().catch(() => undefined);
    }
    if (this.starting !== undefined) return this.starting;
    if (this.isCrashLoop()) {
      throw new EngineError(
        'crashed',
        'mirroir-mcp keeps failing, so it is not restarted automatically.',
        {
          hint: 'Open the plugin panel and press "restart engine", then run its health checks: they name the missing prerequisite and the fix.',
        },
      );
    }
    const waitMs = this.nextAttemptAt - Date.now();
    if (waitMs > 0) {
      throw new EngineError(
        'cooling-down',
        `mirroir-mcp is cooling down after a failure; retry in ${Math.ceil(waitMs / 1000)} s.`,
        this.lastError === undefined ? {} : { hint: `Last error: ${this.lastError}` },
      );
    }
    this.starting = this.startClient().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async startClient(): Promise<McpStdioClient> {
    this.state = 'starting';
    try {
      const resolved = this.resolveBinary();
      const probe = await probeVersion(resolved.path);
      const version = probe.version;
      const outdated = version !== undefined && !isAtLeast(version);
      this.binary = {
        path: resolved.path,
        source: resolved.source,
        outdated,
        ...(version === undefined ? {} : { version }),
      };
      if (outdated) {
        this.options.logger.warn(
          `mirroir-mcp ${version ?? '?'} is older than the validated ${MINIMUM_VERSION}; some tools may behave differently.`,
        );
      }
      const client = await McpStdioClient.start({
        bin: resolved.path,
        ...(this.options.env === undefined ? {} : { env: this.options.env }),
        clientName: 'dsh-iphone-mirroring',
        clientVersion: this.options.clientVersion,
        startTimeoutMs: this.options.startTimeoutMs,
        requestTimeoutMs: this.options.requestTimeoutMs,
        ...(this.options.protocolVersion === undefined
          ? {}
          : { protocolVersion: this.options.protocolVersion }),
        onStderr: (line) => this.onStderr(line),
      });
      this.client = client;
      this.childPid = client.pid;
      this.state = 'ready';
      this.restartTimes = [];
      this.nextAttemptAt = 0;
      this.lastError = undefined;
      this.generation += 1;
      this.serverVersion = client.serverInfo.version;
      this.protocolVersion = client.protocolVersion;
      this.options.logger.info(
        `engine ready: ${resolved.path} (mirroir ${this.serverVersion ?? '?'}, protocol ${this.protocolVersion || '?'})`,
      );
      return client;
    } catch (error) {
      this.recordFailure(error);
      throw error;
    }
  }

  private resolveBinary(): ResolvedBin {
    const bundled =
      this.options.bundled === undefined ? detectBundledEngine() : this.options.bundled;
    const lookup = lookupBin(this.options.binConfig, process.env, os.homedir(), bundled);
    if (lookup.status === 'found') {
      if (lookup.bin.source === 'bundled') {
        this.options.logger.info(`using the engine bundled with the plugin: ${lookup.bin.path}`);
      }
      return lookup.bin;
    }
    if (lookup.explicit !== null) {
      const [brew = 'brew install jfarcand/tap/mirroir-mcp', npm = 'npm install -g mirroir-mcp'] =
        installHints();
      throw new EngineError(
        'binary-missing',
        `The configured mirroir-mcp is not executable: ${lookup.explicit.path} (from ${lookup.explicit.source}).`,
        {
          hint: `Fix the path, remove \`bin\` to use the engine bundled with the plugin, or install mirroir-mcp with \`${brew}\` or \`${npm}\`.`,
        },
      );
    }
    throw new EngineError(
      'binary-missing',
      'No mirroir engine is available: the bundled copy is not installed and mirroir-mcp was not found on this Mac.',
      { hint: missingEngineHint() },
    );
  }

  private onStderr(line: string): void {
    const hint = hintFor(line);
    if (line.toLowerCase().includes('another process runs')) {
      this.concurrencyWarning = true;
    }
    if (hint !== undefined) this.options.logger.warn(line);
    else this.options.logger.debug(`stderr: ${line}`);
  }

  private recordFailure(error: unknown): void {
    this.state = 'failed';
    this.lastError = describeError(error);
    const now = Date.now();
    this.restartTimes.push(now);
    this.restartTimes = this.restartTimes.filter((at) => now - at <= RESTART_WINDOW_MS);
    const attempt = Math.max(1, this.restartTimes.length);
    this.nextAttemptAt = now + Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (attempt - 1));
    if (this.isCrashLoop()) this.state = 'crash-loop';
    this.options.logger.error(`engine start failed: ${this.lastError}`);
  }

  private isCrashLoop(): boolean {
    return this.restartTimes.length > this.options.maxRestarts;
  }
}
