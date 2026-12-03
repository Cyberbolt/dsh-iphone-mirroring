import { describe, expect, it } from 'vitest';
import { formatSharedRows, sharedRows } from './rows.js';

/** A feed card: the account's name on the left, its time on the right. */
const FEED = [
  'Screen elements (tap coordinates in points):',
  '- "13:14" at (68, 61)',
  '- "964" at (297, 61)',
  '- "新智元" at (74, 189)',
  '- "2小时前" at (300, 189)',
  '- "菜鸟教程" at (74, 231)',
  '- "5分钟前" at (300, 231)',
  '- "十二月，谁还在招26届？" at (170, 260)',
].join('\n');

/**
 * A measured WeChat chat list, as one probe read it.
 *
 * Every row of a chat is a name on the left and a time on the right, and the two
 * rarely sit at exactly the same `y`: 快乐之家 is at 173 and its 14:31 at 170. The
 * old bucketing (`floor(y / 8)`) split five of these pairs into different rows;
 * this is the fixture that keeps them joined.
 */
const CHAT_LIST = [
  'Screen elements (tap coordinates in points):',
  '- "100" at (299, 60)',
  '- "14:45" at (65, 61)',
  '- "微信（14）8" at (172, 97)',
  '- "+" at (317, 100)',
  '- "Q 搜索" at (175, 134)',
  '- "14:31" at (315, 170)',
  '- "快乐之家" at (92, 173)',
  '- "李晓丽：@Cyberbolt 下午自己出去柳梢堰，晚上妈…" at (191, 193)',
  '- "12:23" at (314, 227)',
  '- "杜沙沙" at (86, 228)',
  '- "两只狗狗单独在玩呢" at (114, 247)',
  '- "星期一" at (312, 282)',
  '- "Programming is an Art" at (132, 285)',
  '- "［链接］ Harness没啥用，模型才是爹" at (151, 303)',
  '- "2022年5月14日" at (291, 337)',
  '- "Cubox收藏助手 @怪奇科技" at (141, 340)',
  '- "00" at (35, 356)',
  '- "［链接］一日一技：协程与多进程的完美结合" at (167, 359)',
  '- "14" at (51, 387)',
  '- "14:41." at (316, 393)',
  '- "注销" at (80, 395)',
  '- "何文宇：好" at (91, 413)',
  '- "14:37" at (315, 448)',
  '- "公众号" at (86, 451)',
  '- "［6条］最人物：赵本山，该慌了" at (136, 470)',
  '- "14:31" at (315, 504)',
  '- "服务号" at (86, 506)',
  '- "13:42" at (314, 558)',
  '- "王科" at (80, 562)',
  '- "13:41" at (315, 615)',
  '- "然大海秘宝一番队" at (122, 618)',
  '- "11:57" at (315, 671)',
  '- "微信支付" at (92, 673)',
  '',
  'Hints:',
  '- Tab bar: 6 items detected in the bottom band — tap one to switch sections.',
  '- "我" at (299, 698)',
  '- "通讯录" at (131, 699)',
  '- "发现" at (215, 699)',
  '- "微信" at (48, 699)',
  '- "又" at (298, 706)',
].join('\n');

/** A measured Home Screen page: apps on a line, at an even pitch. */
const HOME = [
  'Screen elements (tap coordinates in points):',
  '- "社交网络" at (58, 165)',
  '- "网购支付" at (135, 165)',
  '- "工作！" at (215, 165)',
  '- "学习" at (286, 165)',
  '- "运动健康" at (58, 330)',
  '- "照片与视频" at (135, 330)',
  '- "生活服务" at (211, 330)',
  '- "BoltCloud" at (287, 330)',
  '- "游戏" at (59, 412)',
  '- "索尼耳机" at (135, 412)',
  '- "招聘" at (210, 412)',
  '- "图书" at (287, 412)',
  '- "Q 搜索" at (173, 634)',
].join('\n');

describe('sharedRows', () => {
  it('pairs a name with the time on its own line', () => {
    expect(sharedRows(FEED)).toEqual([
      { y: 189, parts: ['新智元', '2小时前'] },
      { y: 231, parts: ['菜鸟教程', '5分钟前'] },
    ]);
  });

  it('keeps every name/time pair of a real chat list, including a repeated time', () => {
    expect(sharedRows(CHAT_LIST)).toEqual([
      { y: 172, parts: ['快乐之家', '14:31'] },
      { y: 228, parts: ['杜沙沙', '12:23'] },
      { y: 284, parts: ['Programming is an Art', '星期一'] },
      { y: 339, parts: ['Cubox收藏助手 @怪奇科技', '2022年5月14日'] },
      { y: 358, parts: ['00', '［链接］一日一技：协程与多进程的完美结合'] },
      { y: 392, parts: ['14', '注销', '14:41.'] },
      { y: 450, parts: ['公众号', '14:37'] },
      { y: 505, parts: ['服务号', '14:31'] },
      { y: 560, parts: ['王科', '13:42'] },
      { y: 617, parts: ['然大海秘宝一番队', '13:41'] },
      { y: 672, parts: ['微信支付', '11:57'] },
    ]);
  });

  it('reports nothing at all for a Home Screen, whose lines are a grid', () => {
    expect(sharedRows(HOME)).toEqual([]);
    expect(formatSharedRows(HOME)).toBeUndefined();
  });

  it('reports nothing for a single-column article', () => {
    const article = [
      'Screen elements (tap coordinates in points):',
      '- "第一行正文" at (170, 200)',
      '- "第二行正文" at (170, 224)',
      '- "第三行正文" at (170, 248)',
    ].join('\n');
    expect(sharedRows(article)).toEqual([]);
  });

  it('treats a listing without points as having no rows to report', () => {
    expect(sharedRows(['Screen elements:', '- "a"', '- "b"'].join('\n'))).toEqual([]);
  });
});

describe('formatSharedRows', () => {
  it('says what is on each line, keeping the order left to right', () => {
    expect(formatSharedRows(FEED)).toBe(
      [
        'Lines that hold more than one thing (y: what is on that line):',
        '  189: 新智元 · 2小时前',
        '  231: 菜鸟教程 · 5分钟前',
      ].join('\n'),
    );
  });

  it('stays silent for a screen with one thing per line', () => {
    expect(
      formatSharedRows(['Screen elements:', '- "设置" at (60, 120)'].join('\n')),
    ).toBeUndefined();
  });
});
