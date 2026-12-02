import { describe, expect, it } from 'vitest';
import { findPastePrompt, isPictographic, mayTriggerPaste, textAppears } from './consent.js';

/** Build a `describe_screen` listing, with or without tap points. */
function listing(lines: readonly string[], withPoints = true): string {
  return [
    'Screen elements (tap coordinates in points):',
    ...lines.map((line) => (withPoints ? `- "${line}" at (120, 540)` : `- "${line}"`)),
  ].join('\n');
}

const ZH_DIALOG = listing([
  '“聚焦”想从“Cyberbolt”粘贴',
  '你允许这样做吗？',
  '允许粘贴',
  '不允许粘贴',
]);

describe('findPastePrompt', () => {
  it('recognises the Chinese prompt with its allow button and point', () => {
    const prompt = findPastePrompt(ZH_DIALOG);
    expect(prompt).toBeDefined();
    expect(prompt?.allow).toBe('允许粘贴');
    expect(prompt?.deny).toBe('不允许粘贴');
    expect(prompt?.point).toEqual({ x: 120, y: 540 });
  });

  it('recognises the English prompt', () => {
    const prompt = findPastePrompt(
      listing(['"Maps" would like to paste from "Cyberbolt"', 'Allow Paste', "Don't Allow"]),
    );
    expect(prompt?.allow).toBe('Allow Paste');
    expect(prompt?.deny).toBe("Don't Allow");
  });

  it('reads the deny button as deny, never as allow', () => {
    // "不允许粘贴" contains "允许粘贴"; a substring match would tap deny.
    expect(findPastePrompt(listing(['“聚焦”想从“Cyberbolt”粘贴', '不允许粘贴']))).toBeUndefined();
  });

  it('refuses to answer an allow label with no corroborating evidence', () => {
    expect(findPastePrompt(listing(['允许粘贴']))).toBeUndefined();
  });

  it('accepts a title fragment as corroboration when the deny label was not read', () => {
    const prompt = findPastePrompt(listing(['“聚焦”想从“Cyberbolt”粘贴', '允许粘贴']));
    expect(prompt?.allow).toBe('允许粘贴');
    expect(prompt?.deny).toBeUndefined();
  });

  it('does not confuse another permission alert with the paste prompt', () => {
    expect(findPastePrompt(listing(['“相机”想访问你的相机', '允许', '不允许']))).toBeUndefined();
  });

  it('works without tap points', () => {
    const prompt = findPastePrompt(listing(['想粘贴', '允许粘贴'], false));
    expect(prompt?.allow).toBe('允许粘贴');
    expect(prompt?.point).toBeUndefined();
  });

  it('ignores a screen with no alert at all', () => {
    expect(findPastePrompt(listing(['搜索', '淘宝', '微信']))).toBeUndefined();
  });
});

describe('mayTriggerPaste', () => {
  it('covers the tools that put pasteboard content on the phone', () => {
    expect(mayTriggerPaste('iphone_type', { text: '中文' })).toBe(true);
    expect(mayTriggerPaste('iphone_launch', { app: '淘宝' })).toBe(true);
    expect(mayTriggerPaste('iphone_run', { steps: ['tap: 搜索', 'type: 淘宝'] })).toBe(true);
    expect(mayTriggerPaste('iphone_raw', { tool: 'type_text' })).toBe(true);
    expect(mayTriggerPaste('iphone_key', { key: 'v', modifiers: ['command'] })).toBe(true);
  });

  it('leaves everything else alone', () => {
    expect(mayTriggerPaste('iphone_tap', { text: '搜索' })).toBe(false);
    expect(mayTriggerPaste('iphone_launch', { url: 'https://example.com' })).toBe(false);
    expect(mayTriggerPaste('iphone_run', { steps: ['tap: 搜索'] })).toBe(false);
    expect(mayTriggerPaste('iphone_raw', { tool: 'tap' })).toBe(false);
    expect(mayTriggerPaste('iphone_key', { key: 'v' })).toBe(false);
    expect(mayTriggerPaste('iphone_key', { key: 'a', modifiers: ['command'] })).toBe(false);
  });
});

describe('textAppears', () => {
  it('reports the whole text when OCR read it in one run', () => {
    expect(textAppears('淘宝', ['淘宝'])).toBe('full');
  });

  it('reports the whole text when OCR split the run into elements', () => {
    expect(textAppears('淘宝网', ['淘', '宝', '网'])).toBe('full');
  });

  it('reports a partial paste when only the start landed', () => {
    expect(textAppears('铁路12306', ['铁路'])).toBe('partial');
  });

  it('reports nothing when the field is empty', () => {
    expect(textAppears('淘宝', ['搜索'])).toBe('none');
  });
});

describe('isPictographic', () => {
  it('flags emoji, which the engine can never verify by OCR', () => {
    expect(isPictographic('🎉')).toBe(true);
  });

  it('leaves plain text and CJK alone', () => {
    expect(isPictographic('淘宝')).toBe(false);
    expect(isPictographic('hello')).toBe(false);
  });
});
