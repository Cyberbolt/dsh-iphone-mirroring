/**
 * Newline-delimited JSON-RPC 2.0 framing, the wire format the MCP stdio
 * transport uses. MCP does not frame messages with `Content-Length` (that is
 * the LSP convention); each message is one line of JSON.
 */

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export type JsonRpcIncoming =
  | {
      readonly kind: 'response';
      readonly id: number;
      readonly result?: unknown;
      readonly error?: JsonRpcErrorObject;
    }
  | { readonly kind: 'notification'; readonly method: string; readonly params?: unknown }
  | {
      readonly kind: 'request';
      readonly id: number;
      readonly method: string;
      readonly params?: unknown;
    };

/** Raised when a single line grows past the configured cap: the stream is unusable. */
export class LineTooLongError extends Error {
  constructor(readonly limit: number) {
    super(`A JSON-RPC message exceeded ${limit} bytes; the stream is treated as broken.`);
    this.name = 'LineTooLongError';
  }
}

export class NdjsonDecoder {
  private buffer = '';

  constructor(private readonly maxLineBytes: number = 64 * 1024 * 1024) {}

  /** Append a chunk and return every complete line it completed (newline stripped). */
  push(chunk: string): string[] {
    this.buffer += chunk;
    const lines: string[] = [];
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline < 0) break;
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim() !== '') lines.push(line);
    }
    if (this.buffer.length > this.maxLineBytes) {
      const limit = this.maxLineBytes;
      this.buffer = '';
      throw new LineTooLongError(limit);
    }
    return lines;
  }

  /** Bytes buffered without a terminating newline. */
  get buffered(): number {
    return this.buffer.length;
  }

  reset(): void {
    this.buffer = '';
  }
}

export function encodeRequest(id: number, method: string, params?: unknown): string {
  return (
    JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }) +
    '\n'
  );
}

export function encodeNotification(method: string, params?: unknown): string {
  return (
    JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) }) + '\n'
  );
}

export function encodeResult(id: number, result: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n';
}

export function encodeError(id: number, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n';
}

/**
 * Classify one line received from the server. Unparseable lines and messages
 * that are none of the three shapes return `null`; the caller logs and drops
 * them, because one stray line must not break a running engine.
 */
export function parseIncoming(line: string): JsonRpcIncoming | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const message = value as Record<string, unknown>;
  const method = message['method'];
  const id = message['id'];
  const numericId = typeof id === 'number' ? id : undefined;

  if (typeof method === 'string') {
    if (numericId === undefined) {
      return { kind: 'notification', method, params: message['params'] };
    }
    return { kind: 'request', id: numericId, method, params: message['params'] };
  }
  if (numericId === undefined) return null;
  const error = message['error'];
  if (typeof error === 'object' && error !== null) {
    const record = error as Record<string, unknown>;
    return {
      kind: 'response',
      id: numericId,
      error: {
        code: typeof record['code'] === 'number' ? record['code'] : -32603,
        message:
          typeof record['message'] === 'string' ? record['message'] : 'unknown JSON-RPC error',
        ...(record['data'] === undefined ? {} : { data: record['data'] }),
      },
    };
  }
  return { kind: 'response', id: numericId, result: message['result'] };
}
