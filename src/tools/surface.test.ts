import { describe, expect, it } from 'vitest';
import {
  classifyScreen,
  diffScreen,
  formatSurface,
  parseScreen,
  type ScreenRead,
} from './surface.js';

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

/** A successful read, for the rendering tests. */
const read = (...elements: string[]): ScreenRead => ({ status: 'ok', elements });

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

describe('classifyScreen', () => {
  it('reads an ordinary listing as ok', () => {
    const screen = classifyScreen(AFTER);
    expect(screen.status).toBe('ok');
    expect(screen.elements).toEqual(['社交网络', '知乎', '小红书']);
  });

  it('never mistakes a failed capture for an empty screen', () => {
    const failed = classifyScreen(
      'Failed to capture/analyze screen. The capture returned no image: ScreenCaptureKit returned no image (handler_dropped).',
      true,
    );
    expect(failed.status).toBe('failed');
    expect(failed.elements).toEqual([]);
  });

  it('treats a missing text layer as failed, not empty', () => {
    expect(
      classifyScreen(
        'Any icons and hints below come from the non-OCR path.\n_meta: ocr_status=failed',
      ).status,
    ).toBe('failed');
    expect(classifyScreen('(OCR FAILED — text recognition did not run: timeout)').status).toBe(
      'failed',
    );
  });

  it('treats a uniform frame as blank', () => {
    const screen = classifyScreen(
      '(SCREEN BLANK — the frame is a uniform fill with no text or icons: the device is transitioning (rotation, launch, scene change). Describe again once the screen has drawn.)',
    );
    expect(screen.status).toBe('blank');
  });

  it('treats a paused session as paused', () => {
    const screen = classifyScreen(
      "The screen ' is paused, so this frame shows the interruption, not the app.",
    );
    expect(screen.status).toBe('paused');
  });
});

describe('diffScreen', () => {
  it('reports additions and removals in screen order', () => {
    const diff = diffScreen(['设置', '通用'], ['通用', '相机', '照片'], 8);
    expect(diff.added).toEqual(['相机', '照片']);
    expect(diff.removed).toEqual(['设置']);
    expect(diff.changed).toBe(true);
    expect(diff.addedMore).toBe(0);
    expect(diff.removedMore).toBe(0);
  });

  it('caps each list and counts the rest', () => {
    const diff = diffScreen(['设置', '通用', '相册'], ['天气', '照片', '日历'], 2);
    expect(diff.added).toEqual(['天气', '照片']);
    expect(diff.addedMore).toBe(1);
    expect(diff.removed).toEqual(['设置', '通用']);
    expect(diff.removedMore).toBe(1);
  });

  it('ignores elements too short to be evidence', () => {
    const diff = diffScreen(['社交网络'], ['社交网络', '•', '1', '⑦'], 8);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.changed).toBe(false);
  });

  it('ignores a ticking clock and other numeric chrome', () => {
    // Measured on a live screen: OCR reads the status bar differently between
    // two reads, and the numbers change on their own.
    const diff = diffScreen(['12:412', '100', '设置'], ['12:42 2', '12', '设置'], 8);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.changed).toBe(false);
  });

  it('reports the same screen as unchanged', () => {
    const diff = diffScreen(['设置', '通用'], ['设置', '通用'], 8);
    expect(diff.changed).toBe(false);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
  });

  it('does not report an OCR-grade misread as a change', () => {
    // The same element, one glyph apart: icon-area OCR flips like this between
    // two reads of an unchanged screen.
    const diff = diffScreen(['淘寶', '设置'], ['淘宝', '设置'], 8);
    expect(diff.changed).toBe(false);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
  });

  it('does not swallow a genuinely different element', () => {
    const diff = diffScreen(['知乎'], ['小红书'], 8);
    expect(diff.added).toEqual(['小红书']);
    expect(diff.removed).toEqual(['知乎']);
    expect(diff.changed).toBe(true);

    const swapped = diffScreen(['设置'], ['通用'], 8);
    expect(swapped.changed).toBe(true);
  });

  it('trades a one-glyph relabel for silence, on purpose', () => {
    // The documented cost of the jitter filter: a label that really changed by
    // one character reads as no change. The `Visible` line still shows the new
    // text, and phantom "new:" rows after every action would be worse.
    const diff = diffScreen(['相册'], ['相机'], 8);
    expect(diff.changed).toBe(false);
  });
});

describe('formatSurface', () => {
  it('renders the delta around an action', () => {
    const surface = formatSurface({
      before: read('设置', '知乎'),
      after: read('知乎', '小红书'),
      screenChars: 200,
      deltaMax: 8,
    });
    expect(surface).toBe(
      '<surface>\nScreen: 2 elements; new: 小红书; gone: 设置.\nVisible: 知乎 · 小红书\n</surface>',
    );
  });

  it('says so when nothing changed', () => {
    const surface = formatSurface({
      before: read('设置'),
      after: read('设置'),
      screenChars: 200,
      deltaMax: 8,
    });
    expect(surface).toContain('no text change');
    expect(surface).not.toContain('gone:');
  });

  it('reads the final screen only when there is no baseline', () => {
    const surface = formatSurface({
      before: null,
      after: read('设置', '通用'),
      screenChars: 200,
      deltaMax: 8,
    });
    expect(surface).toContain('Screen: 2 elements.');
    expect(surface).not.toContain('gone:');
  });

  it('never turns a failed read into "everything disappeared"', () => {
    const surface = formatSurface({
      before: read('设置', '通用', '无线局域网'),
      after: null,
      screenChars: 200,
      deltaMax: 8,
    });
    expect(surface).toContain("could not be read; the action's own result stands");
    expect(surface).not.toContain('gone:');
    expect(surface).not.toContain('0 elements');
  });

  it('names the reason when the read failed or the screen was blank', () => {
    const failed = formatSurface({
      before: read('设置'),
      after: classifyScreen('(OCR FAILED — text recognition did not run: timeout)'),
      screenChars: 200,
      deltaMax: 8,
    });
    expect(failed).toContain('text recognition failed');
    expect(failed).not.toContain('gone:');

    const blank = formatSurface({
      before: read('设置'),
      after: classifyScreen('(SCREEN BLANK — the frame is a uniform fill)'),
      screenChars: 200,
      deltaMax: 8,
    });
    expect(blank).toContain('blank — the device is transitioning');
    expect(blank).not.toContain('gone:');

    const paused = formatSurface({
      before: read('设置'),
      after: classifyScreen("The screen ' is paused, so this frame shows the interruption."),
      screenChars: 200,
      deltaMax: 8,
    });
    expect(paused).toContain('paused');
    expect(paused).not.toContain('gone:');
  });

  it('bounds the visible line', () => {
    const surface = formatSurface({
      before: null,
      after: read('x'.repeat(300)),
      screenChars: 80,
      deltaMax: 8,
    });
    expect(surface).toContain('more characters');
  });
});
