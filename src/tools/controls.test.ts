import { describe, expect, it } from 'vitest';
import { controlPointFor, tappedLabel, tapPointsFor, topmostTapPoints } from './controls.js';

/** A Home Screen row: four icons whose names sit on one line. */
const ROW = [
  'Screen elements (tap coordinates in points):',
  '- "国聘" at (140, 189)',
  '- "微信" at (74, 189)',
  '- "中国铁路" at (230, 189)',
  '- "高德地图" at (300, 189)',
].join('\n');

/** A settings list: one short word per row, far apart vertically. */
const LIST = [
  'Screen elements (tap coordinates in points):',
  '- "通用" at (60, 120)',
  '- "隐私" at (60, 200)',
  '- "电池" at (60, 280)',
].join('\n');

describe('tappedLabel', () => {
  it('reads a short name given to a tap by text', () => {
    expect(tappedLabel({ text: '微信' })).toBe('微信');
  });

  it('ignores a tap given a point, a sentence, or a name with spaces', () => {
    expect(tappedLabel({ x: 10, y: 20 })).toBeUndefined();
    expect(tappedLabel({ text: '个人放弃休年休假，可以要求单位补偿吗？' })).toBeUndefined();
    expect(tappedLabel({ text: 'App Store' })).toBeUndefined();
    expect(tappedLabel({})).toBeUndefined();
  });
});

describe('controlPointFor', () => {
  it('moves the tap from the name up to the icon', () => {
    expect(controlPointFor(ROW, '微信')).toEqual({ x: 74, y: 159 });
  });

  it('gives nothing for a row of list items, where each name is a row', () => {
    expect(controlPointFor(LIST, '通用')).toBeUndefined();
  });

  it('gives nothing when the name is not in the listing', () => {
    expect(controlPointFor(ROW, '支付宝')).toBeUndefined();
  });

  it('gives nothing when the point would land in the status bar', () => {
    const top = [
      'Screen elements (tap coordinates in points):',
      '- "一" at (60, 50)',
      '- "二" at (120, 50)',
      '- "三" at (180, 50)',
    ].join('\n');
    expect(controlPointFor(top, '二')).toBeUndefined();
  });
});

describe('tapPointsFor', () => {
  it('taps the icon of a Home Screen name, and the name itself second', () => {
    expect(tapPointsFor(ROW, '微信')).toEqual([
      { x: 74, y: 159 },
      { x: 74, y: 189 },
    ]);
  });

  it('taps the name inside a result row, and the icon above it second', () => {
    // Spotlight: the name is the row, and the row is what responds to a tap.
    const result = [
      'Screen elements (tap coordinates in points):',
      '- "Safari" at (74, 200)',
      '- "浏览器" at (74, 224)',
    ].join('\n');
    expect(tapPointsFor(result, 'Safari')).toEqual([
      { x: 74, y: 200 },
      { x: 74, y: 170 },
    ]);
  });

  it('prefers the exact name to a longer one that starts with it', () => {
    const list = [
      'Screen elements (tap coordinates in points):',
      '- "微信读书" at (74, 200)',
      '- "微信" at (74, 260)',
      '- "文件" at (74, 320)',
    ].join('\n');
    expect(tapPointsFor(list, '微信')[0]).toEqual({ x: 74, y: 260 });
  });

  it('gives no point when the name is not in the listing', () => {
    expect(tapPointsFor(LIST, '支付宝')).toEqual([]);
  });
});

describe('topmostTapPoints', () => {
  // Measured Spotlight screen for the query "Safari": the app itself is the top
  // hit, a Siri suggestion sits below it, and the App Store rows under that.
  const SPOTLIGHT = [
    'Screen elements (tap coordinates in points):',
    '- "最佳搜索结果" at (57, 100)',
    '- "Safari浏览器" at (64, 189)',
    '- "建议" at (34, 233)',
    '- "Safari" at (72, 268)',
    '- "Safari建议" at (115, 532)',
    '- "App-Safari浏览器" at (131, 549)',
  ].join('\n');

  it('picks the ranked answer rather than a suggestion or a store row', () => {
    // The name's own point and the icon above it: the top hit draws its name
    // under the icon, so the icon is the second try.
    expect(topmostTapPoints(SPOTLIGHT, 'Safari')).toEqual([
      { x: 64, y: 189 },
      { x: 64, y: 159 },
    ]);
  });

  it('can put the icon first, which is what opens a Spotlight top hit', () => {
    // Measured: the name opened the App Store's Safari page; the icon above it
    // opened Safari.
    expect(topmostTapPoints(SPOTLIGHT, 'Safari', true)).toEqual([
      { x: 64, y: 159 },
      { x: 64, y: 189 },
    ]);
  });

  it('gives nothing when the name is nowhere on the screen', () => {
    expect(topmostTapPoints(LIST, 'Safari')).toEqual([]);
  });
});
