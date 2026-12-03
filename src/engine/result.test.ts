import { describe, expect, it } from 'vitest';
import type { McpCallResult } from './client.js';
import { EngineError } from './errors.js';
import { describeError, readResult } from './result.js';

function result(content: readonly unknown[], isError = false): McpCallResult {
  return { content, isError };
}

describe('readResult', () => {
  it('joins text blocks in order', () => {
    const payload = readResult(
      result([
        { type: 'text', text: 'first' },
        { type: 'text', text: 'second' },
      ]),
    );
    expect(payload.text).toBe('first\nsecond');
    expect(payload.images).toEqual([]);
  });

  it('decodes base64 image blocks and keeps the declared type', () => {
    const bytes = Buffer.from('hello');
    const payload = readResult(
      result([{ type: 'image', mimeType: 'image/png', data: bytes.toString('base64') }]),
    );
    expect(payload.images).toHaveLength(1);
    expect(Buffer.from(payload.images[0]?.data ?? new Uint8Array()).toString()).toBe('hello');
    expect(payload.images[0]?.mediaType).toBe('image/png');
  });

  it('defaults an untyped image to png and ignores unknown blocks', () => {
    const payload = readResult(
      result([
        { type: 'resource', uri: 'file:///x' },
        { type: 'image', data: Buffer.from('x').toString('base64') },
        null,
        'nope',
      ]),
    );
    expect(payload.images[0]?.mediaType).toBe('image/png');
    expect(payload.text).toBe('');
  });
});

describe('describeError', () => {
  it('appends the hint so the model reads an action', () => {
    const error = new EngineError('crashed', 'mirroir-mcp is not running.', {
      hint: 'It restarts on the next call.',
    });
    expect(describeError(error)).toBe('mirroir-mcp is not running. It restarts on the next call.');
  });

  it('keeps plain messages and stringifies unknown values', () => {
    expect(describeError(new Error('plain'))).toBe('plain');
    expect(describeError('boom')).toBe('boom');
  });
});
