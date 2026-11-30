import { describe, expect, it } from 'vitest';
import {
  LineTooLongError,
  NdjsonDecoder,
  encodeNotification,
  encodeRequest,
  parseIncoming,
} from './jsonrpc.js';

describe('NdjsonDecoder', () => {
  it('splits messages that arrive across chunks', () => {
    const decoder = new NdjsonDecoder();
    expect(decoder.push('{"a":1}')).toEqual([]);
    expect(decoder.push('\n{"b":2}\n')).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('handles several messages in one chunk and CRLF endings', () => {
    const decoder = new NdjsonDecoder();
    expect(decoder.push('{"a":1}\r\n{"b":2}\r\n')).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('skips empty lines and keeps a partial tail buffered', () => {
    const decoder = new NdjsonDecoder();
    expect(decoder.push('\n\n{"a":1}\n{"partial":')).toEqual(['{"a":1}']);
    expect(decoder.buffered).toBe('{"partial":'.length);
  });

  it('rejects and resets a line beyond the cap', () => {
    const decoder = new NdjsonDecoder(8);
    expect(() => decoder.push('x'.repeat(20))).toThrow(LineTooLongError);
    expect(decoder.buffered).toBe(0);
  });
});

describe('parseIncoming', () => {
  it('reads a response with a result', () => {
    expect(parseIncoming('{"jsonrpc":"2.0","id":7,"result":{"ok":true}}')).toEqual({
      kind: 'response',
      id: 7,
      result: { ok: true },
    });
  });

  it('reads a response with an error and applies the default code', () => {
    expect(parseIncoming('{"jsonrpc":"2.0","id":3,"error":{"message":"boom"}}')).toEqual({
      kind: 'response',
      id: 3,
      error: { code: -32603, message: 'boom' },
    });
  });

  it('reads a notification without an id', () => {
    expect(
      parseIncoming('{"jsonrpc":"2.0","method":"notifications/message","params":{"x":1}}'),
    ).toEqual({
      kind: 'notification',
      method: 'notifications/message',
      params: { x: 1 },
    });
  });

  it('reads a server-initiated request', () => {
    expect(parseIncoming('{"jsonrpc":"2.0","id":9,"method":"ping"}')).toEqual({
      kind: 'request',
      id: 9,
      method: 'ping',
      params: undefined,
    });
  });

  it('drops junk instead of throwing', () => {
    expect(parseIncoming('not json')).toBeNull();
    expect(parseIncoming('{"jsonrpc":"2.0"}')).toBeNull();
    expect(parseIncoming('[]')).toBeNull();
  });
});

describe('encoders', () => {
  it('terminates every message with a newline', () => {
    expect(encodeRequest(1, 'tools/list', {})).toBe(
      '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}\n',
    );
    expect(encodeNotification('notifications/initialized')).toBe(
      '{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
    );
  });
});
