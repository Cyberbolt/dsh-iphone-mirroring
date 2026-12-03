import { describe, expect, it } from 'vitest';
import {
  argNumberTuple,
  argString,
  argStringArray,
  compact,
  requireString,
  UsageError,
} from './args.js';

describe('argument readers', () => {
  it('trims strings and treats blank as absent', () => {
    expect(argString({ a: '  x  ' }, 'a')).toBe('x');
    expect(argString({ a: '   ' }, 'a')).toBeUndefined();
    expect(argString({ a: 5 }, 'a')).toBeUndefined();
  });

  it('requires a non-empty string', () => {
    expect(requireString({ a: 'x' }, 'a')).toBe('x');
    expect(() => requireString({}, 'a')).toThrow(UsageError);
  });

  it('keeps string arrays only when every item is a string', () => {
    expect(argStringArray({ a: ['x', ' y '] }, 'a')).toEqual(['x', 'y']);
    expect(argStringArray({ a: ['x', 1] }, 'a')).toBeUndefined();
    expect(argStringArray({ a: 'x' }, 'a')).toBeUndefined();
  });

  it('validates a numeric tuple length', () => {
    expect(argNumberTuple({ a: [1, 2] }, 'a', 2)).toEqual([1, 2]);
    expect(argNumberTuple({}, 'a', 2)).toBeUndefined();
    expect(() => argNumberTuple({ a: [1] }, 'a', 2)).toThrow(UsageError);
    expect(() => argNumberTuple({ a: [1, 'x'] }, 'a', 2)).toThrow(UsageError);
  });

  it('drops empty values when compacting', () => {
    expect(compact({ a: 1, b: undefined, c: '', d: false })).toEqual({ a: 1, d: false });
  });
});
