import { describe, expect, it } from 'vitest';
import { controlPointFor, tappedLabel } from './controls.js';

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
