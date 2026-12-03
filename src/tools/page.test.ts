import { describe, expect, it } from 'vitest';
import { appendPage, startPage, type PageLine } from './page.js';

/** A line, at the position the screen showed it. */
const line = (text: string, y: number): PageLine => ({ text, y });

describe('page joining', () => {
  it('keeps the page in order and drops the repeated lines at the seam', () => {
    // Two screens of one article, overlapping by two lines that moved up.
    const page = appendPage(
      startPage([line('第一段', 600), line('第二段', 660), line('第三段', 700)]),
      [line('第二段', 200), line('第三段', 240), line('第四段', 300), line('第五段', 400)],
    );
    expect(page.lines.map((text) => text.text)).toEqual([
      '第一段',
      '第二段',
      '第三段',
      '第四段',
      '第五段',
    ]);
    expect(page.steps[1]?.overlap).toBe(2);
    expect(page.steps[1]?.added).toEqual([line('第四段', 300), line('第五段', 400)]);
    expect(page.steps[1]?.moved).toBe(true);
    expect(page.gaps).toBe(0);
  });

  it('does not call a screen that only repainted itself a screen further down', () => {
    // The measured Safari case: the carousel banner changed, every article line
    // stayed at the same y, and the walk reported three screens it never scrolled.
    const page = appendPage(
      startPage([line('公告一', 130), line('标题', 200), line('正文', 260)]),
      [line('公告二', 130), line('标题', 200), line('正文', 260)],
    );
    expect(page.steps[1]?.added).toEqual([line('公告二', 130)]);
    expect(page.steps[1]?.moved).toBe(false);
  });

  it('joins against the previous screen only, so a line may repeat much later', () => {
    let page = startPage([line('甲', 300), line('乙', 400)]);
    page = appendPage(page, [line('乙', 200), line('丙', 300)]);
    page = appendPage(page, [line('丙', 200), line('甲', 300)]);
    // 甲 came back two screens down: it is content again, not an overlap.
    expect(page.lines.map((text) => text.text)).toEqual(['甲', '乙', '丙', '甲']);
  });

  it('says so when a screen shares nothing with the one before it', () => {
    const page = appendPage(startPage([line('第一段', 300)]), [line('完全不同的内容', 600)]);
    expect(page.gaps).toBe(1);
    expect(page.steps[1]?.overlap).toBe(0);
    expect(page.steps[1]?.gap).toBe(true);
  });

  it('counts an empty screen as no progress and not as a gap', () => {
    const page = appendPage(startPage([line('第一段', 300)]), []);
    expect(page.steps[1]?.added).toEqual([]);
    expect(page.steps[1]?.moved).toBe(false);
    expect(page.gaps).toBe(0);
  });
});
