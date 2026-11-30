/**
 * The model-facing tool surface.
 *
 * Every tool is authored here rather than forwarded from the engine: the whole
 * point of the plugin is a small, stable, DSH-native vocabulary over a 43-tool
 * upstream server (~12k tokens of schemas). Parameter schemas are written in
 * the enforced JSON Schema subset, and `iphone_raw` keeps every upstream tool
 * reachable when this surface does not cover something.
 */

import {
  UsageError,
  argBoolean,
  argInteger,
  argNumber,
  argNumberTuple,
  argString,
  argStringArray,
  compact,
  requireString,
  type Args,
} from './args.js';

export type ToolLanguage = 'en' | 'zh';

/** How much of the screen the reply carries after an action. */
export type SurfaceMode = 'none' | 'after' | 'delta';

/**
 * `read` never asks for approval, `mutation` asks only under `approvals: 'all'`,
 * `sensitive` asks under `sensitive` and `all`.
 */
export type ApprovalClass = 'read' | 'mutation' | 'sensitive';

export interface ParamNode {
  readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  readonly description: string;
  readonly required?: boolean;
  readonly enum?: readonly string[];
  readonly items?: ParamNode;
  readonly additionalProperties?: boolean;
}

export interface ToolSpec {
  readonly name: string;
  /** Upstream tool this spec calls; absent only for `iphone_raw`. */
  readonly upstream?: string;
  /** Every upstream a dynamic spec may call; used by drift checks. */
  readonly upstreams?: readonly string[];
  readonly resolveUpstream?: (args: Args) => string;
  readonly describe: Readonly<Record<ToolLanguage, string>>;
  readonly params: Readonly<Record<string, ParamNode>>;
  readonly approval: ApprovalClass;
  readonly surface: SurfaceMode;
  readonly timeoutMs: number;
  /** Registered only when `advancedTools` is on. */
  readonly advanced?: boolean;
  /** Map our arguments onto the upstream tool's arguments. */
  readonly build: (args: Args) => Record<string, unknown>;
}

// ── parameter constructors ──────────────────────────────────────────────────

const pText = (description: string): ParamNode => ({ type: 'string', description });
const pTextRequired = (description: string): ParamNode => ({
  type: 'string',
  description,
  required: true,
});
const pInteger = (description: string): ParamNode => ({ type: 'integer', description });
const pNumber = (description: string): ParamNode => ({ type: 'number', description });
const pNumberRequired = (description: string): ParamNode => ({
  type: 'number',
  description,
  required: true,
});
const pBoolean = (description: string): ParamNode => ({ type: 'boolean', description });
const pEnum = (values: readonly string[], description: string, required = false): ParamNode => ({
  type: 'string',
  description,
  enum: values,
  ...(required ? { required: true } : {}),
});
const pStringArray = (description: string, required = false): ParamNode => ({
  type: 'array',
  description,
  items: { type: 'string', description: 'One step, as written in the description.' },
  ...(required ? { required: true } : {}),
});
const pNumberTuple = (description: string): ParamNode => ({
  type: 'array',
  description,
  items: { type: 'number', description: 'A coordinate value.' },
});

const EXPECT = pText(
  'Text that must appear after the action. The call waits for it, so a follow-up read is unnecessary.',
);
const EXPECT_TIMEOUT = pInteger('Seconds to wait for `expect` (default: the engine setting).');
const IMAGE_SIZE = pNumberTuple(
  'When x/y were read off a screenshot: [width, height] of that image, so they can be converted to window points.',
);
const IMAGE_REGION = pNumberTuple(
  'With `image_size`: the [x, y, width, height] region in window points the screenshot was cropped to.',
);

/** Two required coordinates, for point-based gestures. */
function point(args: Args): { x: number; y: number } {
  const x = argNumber(args, 'x');
  const y = argNumber(args, 'y');
  if (x === undefined || y === undefined) {
    throw new UsageError('Give both `x` and `y` from `iphone_screen` or `iphone_screenshot`.');
  }
  return { x, y };
}

/** Four required coordinates, for drags and swipes. */
function corners(args: Args): { from_x: number; from_y: number; to_x: number; to_y: number } {
  const fromX = argNumber(args, 'from_x');
  const fromY = argNumber(args, 'from_y');
  const toX = argNumber(args, 'to_x');
  const toY = argNumber(args, 'to_y');
  if (fromX === undefined || fromY === undefined || toX === undefined || toY === undefined) {
    throw new UsageError('Give `from_x`, `from_y`, `to_x` and `to_y` in window points.');
  }
  return { from_x: fromX, from_y: fromY, to_x: toX, to_y: toY };
}

// ── the default surface ─────────────────────────────────────────────────────

const CORE: readonly ToolSpec[] = [
  {
    name: 'iphone_status',
    upstream: 'status',
    upstreams: ['status', 'check_health'],
    resolveUpstream: (args) => (argBoolean(args, 'deep') === true ? 'check_health' : 'status'),
    approval: 'read',
    surface: 'none',
    timeoutMs: 60_000,
    describe: {
      en: 'Check the iPhone connection through macOS iPhone Mirroring: connected, paused, or not running. `deep: true` runs every health check (slower) when tools start failing.',
      zh: '检查 iPhone 镜像连接：已连接、已暂停或没在运行。`deep: true` 跑完整自检（较慢），适合工具开始报错时排查。',
    },
    params: {
      deep: pBoolean(
        'Run the full health check. Slower, but names the failing prerequisite and its fix.',
      ),
    },
    build: () => ({}),
  },

  {
    name: 'iphone_screen',
    upstream: 'describe_screen',
    approval: 'read',
    surface: 'none',
    timeoutMs: 90_000,
    describe: {
      en: 'Read the phone screen as text elements with tap points. Look before acting; never estimate coordinates from a screenshot. `query` keeps matching text, `scroll` walks a long list, `image` also returns the picture. Coordinates are window points.',
      zh: '把手机屏幕读成带点击坐标的文本元素。动手前先看屏，别凭截图估坐标。`query` 只留匹配文字，`scroll` 翻长列表，`image` 连图一起回。坐标是窗口点。',
    },
    params: {
      query: pText('Only elements whose text contains this (case and accent insensitive).'),
      image: pBoolean('Also return the screenshot. Off by default to save context.'),
      scroll: pBoolean('Scroll through the whole page and collect every element.'),
      max_scrolls: pInteger('With `scroll`: at most this many scrolls (default 10).'),
      text_only: pBoolean('Drop tap coordinates: use when you only need to read.'),
    },
    build: (args) => {
      const out: Record<string, unknown> = { omit_screenshot: argBoolean(args, 'image') !== true };
      const query = argString(args, 'query');
      if (query !== undefined) out['query'] = query;
      if (argBoolean(args, 'scroll') === true) {
        out['scroll'] = true;
        const max = argInteger(args, 'max_scrolls');
        if (max !== undefined) out['max_scrolls'] = max;
      }
      if (argBoolean(args, 'text_only') === true) out['text_only'] = true;
      return out;
    },
  },

  {
    name: 'iphone_screenshot',
    upstream: 'screenshot',
    approval: 'read',
    surface: 'none',
    timeoutMs: 60_000,
    describe: {
      en: 'The phone screen as a PNG image: for layout, colors and icons that text cannot describe. `region` crops to a rectangle and `scale` below 1 spends fewer vision tokens. To tap what only the image shows, pass `image_size` to `iphone_tap`.',
      zh: '把手机屏幕当 PNG 图片看：文字说不清的布局、颜色、图标。`region` 裁一块，`scale` 小于 1 更省视觉 token。只有图上才看得出的位置，点它时给 `iphone_tap` 传 `image_size`。',
    },
    params: {
      region: pNumberTuple('Crop: [x, y, width, height] in window points.'),
      scale: pNumber(
        'Output scale in (0, 1]; 0.5 halves each side and costs about a quarter of the vision tokens.',
      ),
      settle_ms: pInteger('Wait this long for a stable frame; 0 returns the current frame.'),
    },
    build: (args) => {
      const region = argNumberTuple(args, 'region', 4);
      const scale = argNumber(args, 'scale');
      if (scale !== undefined && (scale <= 0 || scale > 1)) {
        throw new UsageError('`scale` must be greater than 0 and at most 1.');
      }
      return compact({
        region,
        scale,
        settle_ms: argInteger(args, 'settle_ms'),
      });
    },
  },

  {
    name: 'iphone_tap',
    upstream: 'tap',
    approval: 'mutation',
    surface: 'delta',
    timeoutMs: 90_000,
    describe: {
      en: 'Tap the phone: `text` finds and taps that visible text (exact, then case/accent-insensitive, then substring), or give `x`+`y` from `iphone_screen`. A miss lists the text that is on screen. The reply reports what changed on the screen.',
      zh: '点手机：`text` 找到并点击屏幕上那段文字（先精确，再忽略大小写/重音，最后子串），或用 `iphone_screen` 给的 `x`+`y`。没匹配到会列出屏上现有文字，回包会说明屏幕变了什么。',
    },
    params: {
      text: pText('Visible text to tap, matched against what the screen shows.'),
      x: pNumber('Point X in window points. Needs `y`.'),
      y: pNumber('Point Y in window points. Needs `x`.'),
      image_size: IMAGE_SIZE,
      image_region: IMAGE_REGION,
      expect: EXPECT,
      expect_timeout: EXPECT_TIMEOUT,
    },
    build: (args) => {
      const text = argString(args, 'text');
      const x = argNumber(args, 'x');
      const y = argNumber(args, 'y');
      if (text !== undefined && x !== undefined) {
        throw new UsageError('Give either `text` or `x`+`y`, not both.');
      }
      if (text === undefined && (x === undefined || y === undefined)) {
        throw new UsageError('Give `text`, or both `x` and `y`.');
      }
      return compact({
        text,
        x: text === undefined ? x : undefined,
        y: text === undefined ? y : undefined,
        image_size: argNumberTuple(args, 'image_size', 2),
        image_region: argNumberTuple(args, 'image_region', 4),
        expect: argString(args, 'expect'),
        expect_timeout: argInteger(args, 'expect_timeout'),
      });
    },
  },

  {
    name: 'iphone_type',
    upstream: 'type_text',
    approval: 'mutation',
    surface: 'delta',
    timeoutMs: 90_000,
    describe: {
      en: 'Type into the focused field: tap the field first. `clear: true` empties it. iOS may autocorrect and capitalize, and the reply says when the screen does not show what was typed. CJK and emoji paste through Universal Clipboard.',
      zh: '往已聚焦的输入框输入：先点输入框。`clear: true` 先清空。iOS 会纠错、会首字母大写；屏上文字和输入不一致时回包会说明。中日韩文字与 emoji 走通用剪贴板。',
    },
    params: {
      text: pTextRequired('The text to type.'),
      clear: pBoolean('Empty the field first (Cmd+A, then Delete).'),
      keyboard_layout: pText(
        'The iPhone keyboard layout, when a reply says characters were pasted instead of typed.',
      ),
    },
    build: (args) =>
      compact({
        text: requireString(args, 'text'),
        clear: argBoolean(args, 'clear'),
        keyboard_layout: argString(args, 'keyboard_layout'),
      }),
  },

  {
    name: 'iphone_key',
    upstream: 'press_key',
    approval: 'mutation',
    surface: 'delta',
    timeoutMs: 90_000,
    describe: {
      en: 'Press a key: return, escape, tab, delete, space, up/down/left/right, or one character, with optional command/shift/option/control. Only shortcuts iOS itself implements work (Cmd+A/C/V, Cmd+L in Safari).',
      zh: '按硬件键：return、escape、tab、delete、space、方向键，或单个字符，可带 command/shift/option/control。只有 iOS 自带的快捷键有效（Cmd+A/C/V，Safari 里 Cmd+L）。',
    },
    params: {
      key: pTextRequired(
        'Key name (return, escape, tab, delete, space, up, down, left, right) or one character.',
      ),
      modifiers: pStringArray('Modifier keys: command, shift, option, control.'),
      expect: EXPECT,
      expect_timeout: EXPECT_TIMEOUT,
    },
    build: (args) =>
      compact({
        key: requireString(args, 'key'),
        modifiers: argStringArray(args, 'modifiers'),
        expect: argString(args, 'expect'),
        expect_timeout: argInteger(args, 'expect_timeout'),
      }),
  },

  {
    name: 'iphone_swipe',
    upstream: 'swipe',
    approval: 'mutation',
    surface: 'delta',
    timeoutMs: 90_000,
    describe: {
      en: 'Swipe between two points in window points. Content follows the finger: swipe up to see what is below. A fast flick (about 75% of the screen height in 150 ms) pages a feed; a long duration scrolls slowly without inertia.',
      zh: '在两点之间滑动（窗口点）。内容跟着手指走：向上滑看下面的内容。快速甩动（约屏高 75%、150ms）能整页翻；时长越长越慢、没有惯性。',
    },
    params: {
      from_x: pNumberRequired('Start X in window points.'),
      from_y: pNumberRequired('Start Y in window points.'),
      to_x: pNumberRequired('End X in window points.'),
      to_y: pNumberRequired('End Y in window points.'),
      duration_ms: pInteger('Duration in ms (default 300).'),
      expect: EXPECT,
      expect_timeout: EXPECT_TIMEOUT,
    },
    build: (args) =>
      compact({
        ...corners(args),
        duration_ms: argInteger(args, 'duration_ms'),
        expect: argString(args, 'expect'),
        expect_timeout: argInteger(args, 'expect_timeout'),
      }),
  },

  {
    name: 'iphone_scroll_to',
    upstream: 'scroll_to',
    approval: 'mutation',
    surface: 'delta',
    timeoutMs: 120_000,
    describe: {
      en: 'Scroll until the given text shows on screen, then report the screen. `direction` says where that text is (down = further down the page), not which way the finger moves.',
      zh: '一直滚到给定文字出现在屏幕上，然后回报屏幕。`direction` 指文字在哪边（down = 页面更下方），不是手指方向。',
    },
    params: {
      label: pTextRequired('Text to scroll into view, matched by OCR as the screen shows it.'),
      direction: pEnum(['down', 'up', 'left', 'right'], 'Where the text is (default down).'),
      max_scrolls: pInteger('Maximum scroll attempts (default 10).'),
      at: pNumberTuple(
        'Point to scroll at for a list inside the screen; defaults to the window centre.',
      ),
    },
    build: (args) =>
      compact({
        label: requireString(args, 'label'),
        direction: argString(args, 'direction'),
        max_scrolls: argInteger(args, 'max_scrolls'),
        at: argNumberTuple(args, 'at', 2),
      }),
  },

  {
    name: 'iphone_home',
    upstream: 'press_home',
    approval: 'mutation',
    surface: 'after',
    timeoutMs: 60_000,
    describe: {
      en: 'Go to the Home Screen. The reply reports what appeared.',
      zh: '回到主屏幕。回包说明出现了什么。',
    },
    params: {},
    build: () => ({}),
  },

  {
    name: 'iphone_back',
    upstream: 'press_back',
    approval: 'mutation',
    surface: 'after',
    timeoutMs: 60_000,
    describe: {
      en: 'Go back one screen by tapping the back chevron in the navigation bar. iOS does not implement Cmd+[. The reply reports what appeared.',
      zh: '点导航栏的返回箭头回上一屏。iOS 不响应 Cmd+[。回包说明出现了什么。',
    },
    params: {},
    build: () => ({}),
  },

  {
    name: 'iphone_launch',
    upstream: 'launch_app',
    upstreams: ['launch_app', 'open_url'],
    resolveUpstream: (args) => (argString(args, 'url') !== undefined ? 'open_url' : 'launch_app'),
    approval: 'mutation',
    surface: 'after',
    timeoutMs: 120_000,
    describe: {
      en: 'Open something: `app` launches that app through Spotlight (use the name shown on the Home Screen, not a translation), `url` opens a link in Safari. Give exactly one.',
      zh: '打开东西：`app` 用 Spotlight 启动该应用（用主屏幕上的名字，不要翻译），`url` 在 Safari 打开链接。二者只给一个。',
    },
    params: {
      app: pText('App display name, as shown on the Home Screen.'),
      url: pText('Absolute http(s) URL to open in Safari.'),
    },
    build: (args) => {
      const app = argString(args, 'app');
      const url = argString(args, 'url');
      if (app === undefined && url === undefined) {
        throw new UsageError('Give either `app` or `url`.');
      }
      if (app !== undefined && url !== undefined) {
        throw new UsageError('Give either `app` or `url`, not both.');
      }
      if (app !== undefined) return { name: app };
      if (url === undefined) throw new UsageError('Give either `app` or `url`.');
      return { url };
    },
  },

  {
    name: 'iphone_run',
    upstream: 'run_steps',
    approval: 'sensitive',
    surface: 'after',
    timeoutMs: 240_000,
    describe: {
      en: 'Run steps you have already seen work, in one call: ["tap: Settings", "tap: Wi-Fi", "press_key: return"]. Steps: tap: <text|@x,y>, type: <text>, press_key: <key>, wait_for: <text>, assert_visible: <text>, swipe: <up|down>, scroll_to: <text>, launch: <app>, home. Stops at the first failure.',
      zh: '一次跑多个已验证的步骤：["tap: 设置", "tap: 无线局域网", "press_key: return"]。步骤：tap: <文字|@x,y>、type: <文字>、press_key: <键>、wait_for: <文字>、assert_visible: <文字>、swipe: <up|down>、scroll_to: <文字>、launch: <应用>、home。第一个失败就停。',
    },
    params: {
      steps: pStringArray('Steps in the order they run.', true),
      task: pText(
        'What these steps do, in a few words; it becomes the title of a generated skill draft.',
      ),
    },
    build: (args) => {
      const steps = argStringArray(args, 'steps');
      if (steps === undefined || steps.length === 0) {
        throw new UsageError('`steps` must be a non-empty array of step strings.');
      }
      return compact({ steps, task: argString(args, 'task') });
    },
  },

  {
    name: 'iphone_raw',
    approval: 'sensitive',
    surface: 'after',
    timeoutMs: 120_000,
    describe: {
      en: 'Run any raw engine tool by name with its own arguments, for what the curated tools do not cover (long_press, pinch, drag, notes, skills, recording). An unknown name is rejected; read-only targets skip the approval prompt.',
      zh: '按名字调用任意底层工具，覆盖精选工具没包的能力（长按、捏合、拖拽、备注、技能、录制）。名字不存在会被拒绝；只读目标不触发审批。',
    },
    params: {
      tool: pTextRequired('Upstream tool name, for example `long_press`.'),
      args: {
        type: 'object',
        description: 'Arguments for that upstream tool, exactly as its own schema defines them.',
      },
    },
    resolveUpstream: (args) => requireString(args, 'tool'),
    build: (args) => {
      const raw = args['args'];
      if (raw === undefined) return {};
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new UsageError('`args` must be a JSON object of upstream arguments.');
      }
      return { ...(raw as Record<string, unknown>) };
    },
  },
];

// ── advanced surface ────────────────────────────────────────────────────────

const ADVANCED: readonly ToolSpec[] = [
  {
    name: 'iphone_gesture',
    upstream: 'long_press',
    upstreams: ['long_press', 'double_tap', 'drag', 'pinch', 'rotate'],
    resolveUpstream: (args) => {
      const action = requireString(args, 'action');
      if (!['long_press', 'double_tap', 'drag', 'pinch', 'rotate'].includes(action)) {
        throw new UsageError(
          '`action` must be one of long_press, double_tap, drag, pinch, rotate.',
        );
      }
      return action;
    },
    approval: 'sensitive',
    surface: 'delta',
    timeoutMs: 120_000,
    advanced: true,
    describe: {
      en: 'Long press, double tap, drag, pinch or rotate: choose `action` and give its coordinates. Two-finger gestures briefly bring the mirror window forward.',
      zh: '长按、双击、拖拽、捏合、旋转：选 `action` 并给对应坐标。双指手势会把镜像窗口短暂提到前台。',
    },
    params: {
      action: pEnum(
        ['long_press', 'double_tap', 'drag', 'pinch', 'rotate'],
        'Which gesture to perform.',
        true,
      ),
      x: pNumber('Point X for long_press, double_tap, pinch and rotate.'),
      y: pNumber('Point Y for long_press, double_tap, pinch and rotate.'),
      from_x: pNumber('Drag start X.'),
      from_y: pNumber('Drag start Y.'),
      to_x: pNumber('Drag end X.'),
      to_y: pNumber('Drag end Y.'),
      duration_ms: pInteger('Gesture duration in ms.'),
      scale: pNumber('Pinch factor: above 1 zooms in, below 1 zooms out.'),
      degrees: pNumber('Rotation in degrees; positive is counter-clockwise.'),
    },
    build: (args) => {
      const action = requireString(args, 'action');
      if (action === 'drag') {
        return compact({ ...corners(args), duration_ms: argInteger(args, 'duration_ms') });
      }
      const centre = point(args);
      if (action === 'pinch') {
        const scale = argNumber(args, 'scale');
        if (scale === undefined || scale <= 0)
          throw new UsageError('`scale` must be a positive number.');
        return compact({ ...centre, scale, duration_ms: argInteger(args, 'duration_ms') });
      }
      if (action === 'rotate') {
        const degrees = argNumber(args, 'degrees');
        if (degrees === undefined) throw new UsageError('`degrees` is required for rotate.');
        return compact({ ...centre, degrees, duration_ms: argInteger(args, 'duration_ms') });
      }
      if (action === 'long_press') {
        return compact({ ...centre, duration_ms: argInteger(args, 'duration_ms') });
      }
      return centre;
    },
  },

  {
    name: 'iphone_notes',
    upstream: 'get_notes',
    upstreams: ['get_notes', 'save_note'],
    resolveUpstream: (args) => (argString(args, 'note') === undefined ? 'get_notes' : 'save_note'),
    approval: 'sensitive',
    surface: 'none',
    timeoutMs: 60_000,
    advanced: true,
    describe: {
      en: 'Keep or read notes about an app for later sessions: `note` saves one line under `topic`; without `note` it lists topics or reads one. `replaces` corrects an earlier line. Never store passwords, codes or personal content.',
      zh: '给某个应用存/读跨会话的备注：`note` 在 `topic` 下存一行；不给 `note` 就列出主题或读某个主题。`replaces` 用来改正旧行。绝不要存密码、验证码或隐私内容。',
    },
    params: {
      topic: pText('App or subject, for example "Clock". Omit to list topics.'),
      note: pText('One line to remember, at most 500 characters.'),
      replaces: pText('The exact text of an earlier note this one corrects.'),
    },
    build: (args) => {
      const note = argString(args, 'note');
      const topic = argString(args, 'topic');
      if (note === undefined) return compact({ topic });
      if (topic === undefined) throw new UsageError('Saving a note needs `topic`.');
      return compact({ topic, note, replaces: argString(args, 'replaces') });
    },
  },

  {
    name: 'iphone_listen',
    upstream: 'listen',
    approval: 'read',
    surface: 'none',
    timeoutMs: 120_000,
    advanced: true,
    describe: {
      en: 'Hear what the phone is playing (a reel, a voice message) as text. Start playback first; `language` is the phone language, for example fr-CA. Silence means nothing was playing.',
      zh: '把手机正在播放的声音（短视频、语音消息）读成文字。先让它播放；`language` 是手机语言，例如 fr-CA。听不到内容说明没在播。',
    },
    params: {
      seconds: pInteger('How long to listen, 1 to 60 (default 10).'),
      language: pText('Spoken language as a BCP-47 tag, for example fr-CA.'),
    },
    build: (args) =>
      compact({ seconds: argInteger(args, 'seconds'), language: argString(args, 'language') }),
  },

  {
    name: 'iphone_network',
    upstream: 'set_network',
    approval: 'sensitive',
    surface: 'after',
    timeoutMs: 120_000,
    advanced: true,
    describe: {
      en: "Switch the phone's network: airplane_on/off, wifi_on/off, cellular_on/off. Turning airplane mode or Wi-Fi off can end the mirroring session.",
      zh: '切换手机网络：airplane_on/off、wifi_on/off、cellular_on/off。开飞行模式或关 Wi-Fi 可能直接断开镜像连接。',
    },
    params: {
      mode: pEnum(
        ['airplane_on', 'airplane_off', 'wifi_on', 'wifi_off', 'cellular_on', 'cellular_off'],
        'Which network state to set.',
        true,
      ),
    },
    build: (args) => ({ mode: requireString(args, 'mode') }),
  },
];

/** Every authored tool, default surface first. */
export const ALL_SPECS: readonly ToolSpec[] = [...CORE, ...ADVANCED];

/** The specs registered for one configuration. */
export function selectSpecs(advancedTools: boolean): readonly ToolSpec[] {
  return advancedTools ? ALL_SPECS : CORE;
}

/** Upstream tool names a spec may call, for drift checks and the panel. */
export function upstreamNamesOf(spec: ToolSpec): readonly string[] {
  if (spec.upstreams !== undefined) return spec.upstreams;
  return spec.upstream === undefined ? [] : [spec.upstream];
}

/** Resolve the upstream tool for one call. */
export function upstreamFor(spec: ToolSpec, args: Args): string {
  if (spec.resolveUpstream !== undefined) return spec.resolveUpstream(args);
  if (spec.upstream === undefined) throw new UsageError(`${spec.name} has no upstream tool.`);
  return spec.upstream;
}
