import { describe, expect, it } from 'vitest';
import { diffScreen, formatSurface, parseScreen } from './surface.js';

const LISTING = [
  'Screen elements (tap coordinates in points):',
  '- "社交网络" at (115, 218)',
  '- "设置" at (96, 304)',
  '- "知乎" at (249, 304)',
  '- "知乎" at (249, 304)',
].join('\n');

const AFTER = [
  'Screen elements (tap coordinates in points):',
  '- "社交网络" at (115, 218)',
  '- "知乎" at (249, 304)',
  '- "小红书" at (249, 390)',
].join('\n');

describe('parseScreen', () => {
  it('extracts element texts in screen order, deduplicated', () => {
    expect(parseScreen(LISTING)).toEqual(['社交网络', '设置', '知乎']);
  });

  it('reads text-only listings and ignores everything else', () => {
    const text = [
      'Screen elements:',
      '- "Settings"',
      'Connected — mirroring active',
      '-  not a line',
    ].join('\n');
    expect(parseScreen(text)).toEqual(['Settings']);
  });

  it('returns nothing for a status line or an error', () => {
    expect(parseScreen('iPhone Mirroring is paused.')).toEqual([]);
    expect(parseScreen('')).toEqual([]);
  });

  it('bounds one long element', () => {
    const long = 'x'.repeat(120);
    const parsed = parseScreen(`- "${long}" at (1, 2)`);
    expect(parsed[0]?.endsWith('…')).toBe(true);
    expect(parsed[0]?.length).toBe(60);
  });
});

describe('diffScreen', () => {
  it('reports additions and removals in screen order', () => {
    const diff = diffScreen(['a', 'b'], ['b', 'c', 'd'], 8);
    expect(diff.added).toEqual(['c', 'd']);
    expect(diff.removed).toEqual(['a']);
    expect(diff.addedMore).toBe(0);
    expect(diff.removedMore).toBe(0);
  });

  it('caps each list and counts the rest', () => {
    const diff = diffScreen(['a', 'b', 'c'], ['d', 'e', 'f'], 2);
    expect(diff.added).toEqual(['d', 'e']);
    expect(diff.addedMore).toBe(1);
    expect(diff.removed).toEqual(['a', 'b']);
    expect(diff.removedMore).toBe(1);
  });
});

describe('formatSurface', () => {
  const options = { screenChars: 400, deltaMax: 8 };

  it('describes what appeared and disappeared', () => {
    const block = formatSurface({
      before: parseScreen(LISTING),
      after: parseScreen(AFTER),
      ...options,
    });
    expect(block).toContain('<surface>');
    expect(block).toContain('Screen: 3 elements');
    expect(block).toContain('new: 小红书');
    expect(block).toContain('gone: 设置');
    expect(block).toContain('Visible: 社交网络 · 知乎 · 小红书');
  });

  it('says when the text did not change', () => {
    const block = formatSurface({ before: ['a'], after: ['a'], ...options });
    expect(block).toContain('no text change');
  });

  it('omits the diff line when no before-read ran', () => {
    const block = formatSurface({ before: null, after: ['a', 'b'], ...options });
    expect(block).toContain('Screen: 2 elements');
    expect(block).not.toContain('new:');
    expect(block).not.toContain('no text change');
  });

  it('returns nothing when the after-read failed', () => {
    expect(formatSurface({ before: ['a'], after: null, ...options })).toBe('');
  });

  it('truncates the visible line and says how much was cut', () => {
    const after = Array.from({ length: 40 }, (_, index) => `element-${index}`);
    const block = formatSurface({ before: null, after, screenChars: 120, deltaMax: 8 });
    expect(block).toContain('…');
    expect(block).toContain('more characters');
  });
});
