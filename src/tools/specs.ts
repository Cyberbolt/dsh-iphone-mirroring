/**
 * The model-facing tool surface.
 *
 * Every tool is authored here rather than forwarded from the engine: the whole
 * point of the plugin is a small, stable, DSH-native vocabulary over a 45-tool
 * upstream server (~11.5k tokens of schemas). Parameter schemas are written in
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
  /** Model-facing prose, English only: the Chinese copy belongs in the docs. */
  readonly description: string;
  readonly params: Readonly<Record<string, ParamNode>>;
  readonly approval: ApprovalClass;
  /** Per-action override, for one tool that does both reads and risky writes. */
  readonly resolveApproval?: (args: Args) => ApprovalClass;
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
const pStringArray = (
  description: string,
  required = false,
  itemDescription = 'One step, as written in the description.',
): ParamNode => ({
  type: 'array',
  description,
  items: { type: 'string', description: itemDescription },
  ...(required ? { required: true } : {}),
});
const pNumberTuple = (description: string): ParamNode => ({
  type: 'array',
  description,
  items: { type: 'number', description: 'A coordinate value.' },
});
/**
 * A free-form object parameter, described in prose. Shaped like `iphone_raw`'s
 * `args`, the one object parameter the host was already known to accept.
 */
const pObject = (description: string): ParamNode => ({ type: 'object', description });

const EXPECT = pText(
  'Text that must appear after the action. The call waits for it, so a follow-up read is unnecessary.',
);
const EXPECT_TIMEOUT = pInteger('Seconds to wait for `expect` (default: the engine setting).');
const EXPECT_CHANGE = pBoolean(
  'Use instead of `expect` when you cannot name the text that follows: the call fails when the screen did not change.',
);
const CURSOR_MODE = pEnum(
  ['direct', 'preserving'],
  'Cursor: `direct` (default) leaves it at the tap, `preserving` restores it after.',
);

/**
 * `expect` names the text that must follow; `expect_change` only asks for a
 * different screen. They are alternatives upstream, so passing both is a usage
 * error the model can fix instead of an upstream rejection.
 */
function expectArgs(args: Args): Record<string, unknown> {
  const expect = argString(args, 'expect');
  const expectChange = argBoolean(args, 'expect_change') === true ? true : undefined;
  if (expect !== undefined && expectChange === true) {
    throw new UsageError('Give either `expect` or `expect_change`, not both.');
  }
  return {
    expect,
    expect_change: expectChange,
    expect_timeout: argInteger(args, 'expect_timeout'),
  };
}

/** Validate the optional `drag` object `iphone_hold` passes to `hold_keys`. */
function dragArgs(args: Args): Record<string, unknown> | undefined {
  const value = args['drag'];
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new UsageError('`drag` must be an object {from_x, from_y, to_x, to_y, button}.');
  }
  const record = value as Args;
  const fromX = argNumber(record, 'from_x');
  const fromY = argNumber(record, 'from_y');
  const toX = argNumber(record, 'to_x');
  const toY = argNumber(record, 'to_y');
  if (fromX === undefined || fromY === undefined || toX === undefined || toY === undefined) {
    throw new UsageError('`drag` needs from_x, from_y, to_x and to_y as numbers.');
  }
  const button = argString(record, 'button');
  if (button !== undefined && button !== 'left' && button !== 'right') {
    throw new UsageError('`drag.button` must be left or right.');
  }
  return compact({ from_x: fromX, from_y: fromY, to_x: toX, to_y: toY, button });
}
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
    upstreams: ['status', 'check_health', 'get_orientation'],
    resolveUpstream: (args) => {
      if (argBoolean(args, 'orientation') === true) return 'get_orientation';
      return argBoolean(args, 'deep') === true ? 'check_health' : 'status';
    },
    approval: 'read',
    surface: 'none',
    timeoutMs: 60_000,
    description:
      'Check the iPhone connection through macOS iPhone Mirroring: connected, paused, or not running. `deep: true` runs every health check (slower) when tools start failing; `orientation: true` reports portrait/landscape and the window size instead.',
    params: {
      deep: pBoolean(
        'Run the full health check. Slower, but names the failing prerequisite and its fix.',
      ),
      orientation: pBoolean('Report portrait/landscape and the window size, not the connection.'),
    },
    build: () => ({}),
  },

  {
    name: 'iphone_screen',
    upstream: 'describe_screen',
    approval: 'read',
    surface: 'none',
    timeoutMs: 90_000,
    description:
      'Read the phone screen as text elements with tap points, top to bottom. Look before acting; never estimate coordinates from a screenshot. `query` keeps matching text, `image` also returns the picture. `scroll: true` walks the page for you: one screenful at a time, in reading order, without the overlap it already showed, so the reply is the article itself.',
    params: {
      query: pText('Only elements whose text contains this (case and accent insensitive).'),
      image: pBoolean('Also return the screenshot. Off by default to save context.'),
      scroll: pBoolean('Walk the page a screenful at a time and answer its text in order.'),
      max_scrolls: pInteger('With `scroll`: how many screens to walk (default 3, at most 8).'),
      at: pNumberTuple('With `scroll`: drag at this [x, y] point, for a list inside the screen.'),
      settle_ms: pInteger('Wait this long for a steady frame; 0 may read a stale one.'),
      text_only: pBoolean('Drop tap coordinates: use when you only need to read.'),
    },
    build: (args) => {
      const out: Record<string, unknown> = { omit_screenshot: argBoolean(args, 'image') !== true };
      const query = argString(args, 'query');
      if (query !== undefined) out['query'] = query;
      const at = argNumberTuple(args, 'at', 2);
      const max = argInteger(args, 'max_scrolls');
      const scrolling = argBoolean(args, 'scroll') === true;
      if (scrolling) {
        // The plugin walks the page itself and glues the screens in order, so it
        // reads one screen here and drags between reads (see `readPage`). Asking
        // the engine to walk it as well would pay for both walks.
      } else if (at !== undefined || max !== undefined) {
        // Upstream refuses both without `scroll`; say so before sending anything.
        throw new UsageError('`at` and `max_scrolls` only apply with `scroll: true`.');
      }
      const settle = argInteger(args, 'settle_ms');
      if (settle !== undefined) out['settle_ms'] = settle;
      // A walk keeps its points even when the caller asked for text only: the plugin
      // needs each line's `y` to see a screen move, and the page it answers with
      // carries no points either way. Measured: with `text_only` passed through,
      // every line lost its `y`, the walk declined on its first step, and the reply
      // fell back to the engine's own page listing.
      if (argBoolean(args, 'text_only') === true && !scrolling) out['text_only'] = true;
      return out;
    },
  },

  {
    name: 'iphone_screenshot',
    upstream: 'screenshot',
    approval: 'read',
    surface: 'none',
    timeoutMs: 60_000,
    description:
      'The phone screen as a PNG image: for layout, colors and icons that text cannot describe. `region` crops to a rectangle and `scale` below 1 spends fewer vision tokens. To tap what only the image shows, pass `image_size` to `iphone_tap`.',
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
    description:
      'Tap the phone: `text` finds and taps that visible text (exact, then case/accent-insensitive, then substring), or give `x`+`y` from `iphone_screen`. A miss lists the text that is on screen. The reply reports what changed on the screen. When the same label shows more than once, pass `index` (1 = the first match).',
    params: {
      text: pText('Visible text to tap, matched against what the screen shows.'),
      index: pInteger(
        'With `text`: which match to tap, in reading order (1 = the first). Default: the best match.',
      ),
      x: pNumber('Point X in window points. Needs `y`.'),
      y: pNumber('Point Y in window points. Needs `x`.'),
      image_size: IMAGE_SIZE,
      image_region: IMAGE_REGION,
      cursor_mode: CURSOR_MODE,
      expect: EXPECT,
      expect_change: EXPECT_CHANGE,
      expect_timeout: EXPECT_TIMEOUT,
    },
    build: (args) => {
      const text = argString(args, 'text');
      const x = argNumber(args, 'x');
      const y = argNumber(args, 'y');
      const index = argInteger(args, 'index');
      if (text !== undefined && x !== undefined) {
        throw new UsageError('Give either `text` or `x`+`y`, not both.');
      }
      if (text === undefined && (x === undefined || y === undefined)) {
        throw new UsageError('Give `text`, or both `x` and `y`.');
      }
      if (index !== undefined) {
        if (text === undefined) {
          throw new UsageError('`index` picks among matches of `text`; give `text` too.');
        }
        if (index < 1) throw new UsageError('`index` starts at 1 for the first match.');
      }
      return compact({
        text,
        index,
        x: text === undefined ? x : undefined,
        y: text === undefined ? y : undefined,
        image_size: argNumberTuple(args, 'image_size', 2),
        image_region: argNumberTuple(args, 'image_region', 4),
        cursor_mode: argString(args, 'cursor_mode'),
        ...expectArgs(args),
      });
    },
  },

  {
    name: 'iphone_type',
    upstream: 'type_text',
    approval: 'mutation',
    surface: 'delta',
    timeoutMs: 90_000,
    description:
      'Type into the focused field: tap the field first. `clear: true` empties it. iOS may autocorrect and capitalize, and the reply says when the screen does not show what was typed. CJK and emoji paste through Universal Clipboard, which makes iOS ask permission; the plugin answers that prompt itself.',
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
    description:
      'Press a key: return, escape, tab, delete, space, up/down/left/right, or one character, with optional command/shift/option/control. Only shortcuts iOS itself implements work (Cmd+A/C/V in text fields), and Cmd+L did nothing in a measured iOS 26 mirroring session: tap the address bar itself.',
    params: {
      key: pTextRequired(
        'Key name (return, escape, tab, delete, space, up, down, left, right) or one character.',
      ),
      modifiers: pStringArray('Modifier keys: command, shift, option, control.'),
      expect: EXPECT,
      expect_change: EXPECT_CHANGE,
      expect_timeout: EXPECT_TIMEOUT,
    },
    build: (args) =>
      compact({
        key: requireString(args, 'key'),
        modifiers: argStringArray(args, 'modifiers'),
        ...expectArgs(args),
      }),
  },

  {
    name: 'iphone_swipe',
    upstream: 'swipe',
    approval: 'mutation',
    surface: 'delta',
    timeoutMs: 90_000,
    description:
      'Swipe between two points in window points. A swipe is a drag: content follows it at about 140 points per second, so a slow one crosses a third of the screen and some web views ignore it. Flick (at most 150 ms over 70-80% of the height) for distance or to page a feed; to read a page use `iphone_screen` with `scroll: true`.',
    params: {
      from_x: pNumberRequired('Start X in window points.'),
      from_y: pNumberRequired('Start Y in window points.'),
      to_x: pNumberRequired('End X in window points.'),
      to_y: pNumberRequired('End Y in window points.'),
      duration_ms: pInteger('Duration in ms (default 300).'),
      cursor_mode: CURSOR_MODE,
      expect: EXPECT,
      expect_change: EXPECT_CHANGE,
      expect_timeout: EXPECT_TIMEOUT,
    },
    build: (args) =>
      compact({
        ...corners(args),
        duration_ms: argInteger(args, 'duration_ms'),
        cursor_mode: argString(args, 'cursor_mode'),
        ...expectArgs(args),
      }),
  },

  {
    name: 'iphone_scroll_to',
    upstream: 'scroll_to',
    upstreams: ['scroll_to', 'scroll_to_top'],
    resolveUpstream: (args) =>
      argBoolean(args, 'to_top') === true ? 'scroll_to_top' : 'scroll_to',
    approval: 'mutation',
    surface: 'delta',
    timeoutMs: 120_000,
    description:
      'Scroll until the given text shows on screen, then report the screen: right for reaching a label far down a page, since it stops the moment the text appears. `direction` says where that text is (down = further down the page), not which way the finger moves. `to_top: true` taps the status bar instead, which some apps ignore — check that the screen moved.',
    params: {
      label: pText('Text to scroll into view, matched by OCR as the screen shows it.'),
      direction: pEnum(['down', 'up', 'left', 'right'], 'Where the text is (default down).'),
      max_scrolls: pInteger('Maximum scroll attempts (default 10).'),
      at: pNumberTuple(
        'Point to scroll at for a list inside the screen; defaults to the window centre.',
      ),
      to_top: pBoolean('Scroll to the top of the list instead; do not combine with `label`.'),
      max_taps: pInteger('With `to_top`: at most this many status-bar taps (default 5).'),
    },
    build: (args) => {
      if (argBoolean(args, 'to_top') === true) {
        const conflicting = (['label', 'direction', 'max_scrolls', 'at'] as const).filter(
          (key) => args[key] !== undefined,
        );
        if (conflicting.length > 0) {
          throw new UsageError(
            `\`to_top\` scrolls to the top; drop ${conflicting.map((key) => `\`${key}\``).join(', ')}.`,
          );
        }
        return compact({ max_taps: argInteger(args, 'max_taps') });
      }
      return compact({
        label: requireString(args, 'label'),
        direction: argString(args, 'direction'),
        max_scrolls: argInteger(args, 'max_scrolls'),
        at: argNumberTuple(args, 'at', 2),
      });
    },
  },

  {
    name: 'iphone_home',
    upstream: 'press_home',
    approval: 'mutation',
    surface: 'after',
    timeoutMs: 60_000,
    description: 'Go to the Home Screen. The reply reports what appeared.',
    params: {},
    build: () => ({}),
  },

  {
    name: 'iphone_back',
    upstream: 'press_back',
    approval: 'mutation',
    surface: 'after',
    timeoutMs: 60_000,
    description:
      'Go back one screen by tapping the back chevron in the navigation bar. iOS does not implement Cmd+[. The reply reports what appeared.',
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
    description:
      'Open something: `app` launches that app through Spotlight (use the name shown on the Home Screen, not a translation), `url` opens a link in Safari. Give exactly one. A name with no Mac key is pasted, and that paste can fail: when the reply says it did not land, tap the app on screen instead of retrying.',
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
    name: 'iphone_app',
    upstream: 'press_app_switcher',
    upstreams: ['press_app_switcher', 'spotlight', 'reset_app', 'restart_mirroring'],
    resolveUpstream: (args) => {
      const action = requireString(args, 'action');
      if (action === 'switcher') return 'press_app_switcher';
      if (action === 'spotlight') return 'spotlight';
      if (action === 'reset') return 'reset_app';
      if (action === 'restart') return 'restart_mirroring';
      throw new UsageError('`action` must be one of switcher, spotlight, reset, restart.');
    },
    approval: 'mutation',
    resolveApproval: (args) =>
      argString(args, 'action') === 'reset' || argString(args, 'action') === 'restart'
        ? 'sensitive'
        : 'mutation',
    surface: 'after',
    timeoutMs: 120_000,
    description:
      'Move between apps: `switcher` opens the app switcher, `spotlight` the search, `reset` force-quits the named `app` for a fresh state, `restart` reopens iPhone Mirroring when input stops landing. `restart` ends the session: ask the user first.',
    params: {
      action: pEnum(
        ['switcher', 'spotlight', 'reset', 'restart'],
        'Which app-level action to perform.',
        true,
      ),
      app: pText('With `reset`: the app to force-quit, as shown on the Home Screen.'),
      timeout: pInteger(
        'With `restart`: seconds to wait for the mirror to reconnect (default 60).',
      ),
    },
    build: (args) => {
      const action = requireString(args, 'action');
      if (action === 'reset') return { name: requireString(args, 'app') };
      if (action === 'restart') return compact({ timeout: argInteger(args, 'timeout') });
      if (action === 'switcher' || action === 'spotlight') return {};
      throw new UsageError('`action` must be one of switcher, spotlight, reset, restart.');
    },
  },

  {
    name: 'iphone_clipboard',
    upstream: 'read_clipboard',
    approval: 'mutation',
    surface: 'none',
    timeoutMs: 90_000,
    description:
      'Copy on the phone and return the exact text, for what OCR can misread: a code, a URL, a long value. `select_all: true` copies the whole focused field first. Needs Handoff on both devices; it overwrites both clipboards.',
    params: {
      select_all: pBoolean('Press Cmd+A before Cmd+C, to copy the whole focused field.'),
      timeout: pInteger('Most seconds to wait for the copy to reach the Mac.'),
    },
    build: (args) =>
      compact({
        select_all: argBoolean(args, 'select_all'),
        timeout: argInteger(args, 'timeout'),
      }),
  },

  {
    name: 'iphone_run',
    upstream: 'run_steps',
    approval: 'sensitive',
    surface: 'after',
    timeoutMs: 240_000,
    description:
      'Run steps you have already seen work, in one call: ["tap: Settings", "tap: Wi-Fi", "press_key: return"]. Steps: tap: <text|@x,y>, tap: <text> [2] for the second match, type: <text>, press_key: <key>, wait_for: <text>, assert_visible: <text>, swipe: <up|down>, scroll_to: <text>, launch: <app>, home; `condition:` and `repeat:` envelopes run too. Stops at the first failure.',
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
    description:
      'Run any raw engine tool by name with its own arguments, for what the curated tools do not cover (long_press, pinch, drag, notes, skills, recording). An unknown name is rejected; read-only targets skip the approval prompt.',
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
    upstreams: ['long_press', 'double_tap', 'drag', 'pinch', 'rotate', 'shake'],
    resolveUpstream: (args) => {
      const action = requireString(args, 'action');
      if (!['long_press', 'double_tap', 'drag', 'pinch', 'rotate', 'shake'].includes(action)) {
        throw new UsageError(
          '`action` must be one of long_press, double_tap, drag, pinch, rotate, shake.',
        );
      }
      return action;
    },
    approval: 'sensitive',
    surface: 'delta',
    timeoutMs: 120_000,
    advanced: true,
    description:
      'Long press, double tap, drag, pinch, rotate, or shake: choose `action` and give the coordinates it needs (`shake` needs none). Two-finger gestures briefly bring the mirror window forward.',
    params: {
      action: pEnum(
        ['long_press', 'double_tap', 'drag', 'pinch', 'rotate', 'shake'],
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
      cursor_mode: CURSOR_MODE,
    },
    build: (args) => {
      const action = requireString(args, 'action');
      if (action === 'shake') return {};
      if (action === 'drag') {
        return compact({
          ...corners(args),
          duration_ms: argInteger(args, 'duration_ms'),
          cursor_mode: argString(args, 'cursor_mode'),
        });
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
      const cursorMode = argString(args, 'cursor_mode');
      if (action === 'long_press') {
        return compact({
          ...centre,
          duration_ms: argInteger(args, 'duration_ms'),
          cursor_mode: cursorMode,
        });
      }
      return compact({ ...centre, cursor_mode: cursorMode });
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
    description:
      'Keep or read notes about an app for later sessions: `note` saves one line under `topic`; without `note` it lists topics or reads one. `replaces` corrects an earlier line. Never store passwords, codes or personal content.',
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
    description:
      'Hear what the phone is playing (a reel, a voice message) as text. Start playback first; `language` is the phone language, for example fr-CA. Silence means nothing was playing.',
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
    description:
      "Switch the phone's network: airplane_on/off, wifi_on/off, cellular_on/off. Turning airplane mode or Wi-Fi off can end the mirroring session.",
    params: {
      mode: pEnum(
        ['airplane_on', 'airplane_off', 'wifi_on', 'wifi_off', 'cellular_on', 'cellular_off'],
        'Which network state to set.',
        true,
      ),
    },
    build: (args) => ({ mode: requireString(args, 'mode') }),
  },

  {
    name: 'iphone_touch',
    upstream: 'touch',
    approval: 'mutation',
    surface: 'none',
    timeoutMs: 60_000,
    advanced: true,
    description:
      'Hold one finger across calls, for a virtual joystick or a long drag: `begin` at a point, `move` to another, then `end`. A held touch is released after 30 s idle; `cancel` always releases it.',
    params: {
      action: pEnum(
        ['begin', 'move', 'end', 'cancel'],
        'Which part of the touch this call performs.',
        true,
      ),
      x: pNumber('Point X for begin and move.'),
      y: pNumber('Point Y for begin and move.'),
      duration_ms: pInteger('For move: how long the finger takes to travel there (default 100).'),
    },
    build: (args) => {
      const action = requireString(args, 'action');
      if (action === 'begin' || action === 'move') {
        return compact({ action, ...point(args), duration_ms: argInteger(args, 'duration_ms') });
      }
      if (action === 'end' || action === 'cancel') return { action };
      throw new UsageError('`action` must be one of begin, move, end, cancel.');
    },
  },

  {
    name: 'iphone_hold',
    upstream: 'hold_keys',
    approval: 'mutation',
    surface: 'none',
    timeoutMs: 90_000,
    advanced: true,
    description:
      'Hold keyboard keys down for a while, optionally dragging the mouse at the same time: the input a game that switched to keyboard and mouse controls needs. The mirror window has to be frontmost.',
    params: {
      keys: pStringArray(
        'Keys to hold, for example ["w"] or ["shift", "w"].',
        true,
        'One key name, for example "w" or "shift".',
      ),
      duration_ms: pInteger('How long to hold, in ms (default 1000).'),
      drag: pObject(
        'Optional mouse drag held during the same time: {from_x, from_y, to_x, to_y, button?: "left"|"right"}.',
      ),
    },
    build: (args) => {
      const keys = argStringArray(args, 'keys');
      if (keys === undefined || keys.length === 0) {
        throw new UsageError('`keys` must be a non-empty array of key names.');
      }
      return compact({
        keys,
        duration_ms: argInteger(args, 'duration_ms'),
        drag: dragArgs(args),
      });
    },
  },

  {
    name: 'iphone_record',
    upstream: 'start_recording',
    upstreams: ['start_recording', 'stop_recording'],
    resolveUpstream: (args) =>
      requireString(args, 'action') === 'stop' ? 'stop_recording' : 'start_recording',
    approval: 'sensitive',
    surface: 'none',
    timeoutMs: 120_000,
    advanced: true,
    description:
      'Record the mirrored screen to a .mov file on the Mac: `start` (optionally with `output_path`), later `stop` to get the path. A recording that ended by itself still returns its file.',
    params: {
      action: pEnum(['start', 'stop'], 'Which end of the recording this call is.', true),
      output_path: pText('With `start`: absolute path of the .mov to write.'),
    },
    build: (args) => {
      const action = requireString(args, 'action');
      if (action === 'start') return compact({ output_path: argString(args, 'output_path') });
      if (action === 'stop') return {};
      throw new UsageError('`action` must be start or stop.');
    },
  },

  {
    name: 'iphone_measure',
    upstream: 'measure',
    approval: 'mutation',
    surface: 'none',
    timeoutMs: 120_000,
    advanced: true,
    description:
      'Time a screen transition: run `action` (for example "tap:Settings") and wait for `until`, then report how long it took. Fails when it takes longer than `max_seconds`.',
    params: {
      action: pTextRequired(
        'Action in `type:value` form: `tap:Label`, `launch:App`, `press_key:return`.',
      ),
      until: pTextRequired('Text that must appear after the action.'),
      max_seconds: pNumber('Fail when the transition takes longer than this.'),
      name: pText('Name for the report (default "measure").'),
    },
    build: (args) =>
      compact({
        action: requireString(args, 'action'),
        until: requireString(args, 'until'),
        max_seconds: argNumber(args, 'max_seconds'),
        name: argString(args, 'name'),
      }),
  },

  {
    name: 'iphone_target',
    upstream: 'list_targets',
    upstreams: ['list_targets', 'switch_target'],
    resolveUpstream: (args) =>
      requireString(args, 'action') === 'switch' ? 'switch_target' : 'list_targets',
    approval: 'mutation',
    resolveApproval: (args) => (argString(args, 'action') === 'switch' ? 'sensitive' : 'read'),
    surface: 'none',
    timeoutMs: 60_000,
    advanced: true,
    description:
      'List the automation targets the engine knows, or switch which one every tool drives. While a macOS window is the target, the curated iphone_* tools pause: switch back to "iphone" to drive the phone again.',
    params: {
      action: pEnum(['list', 'switch'], 'List targets, or switch to one.', true),
      target: pText('With `switch`: the target name to activate, for example "iphone".'),
    },
    build: (args) => {
      const action = requireString(args, 'action');
      if (action === 'list') return {};
      if (action === 'switch') return { target: requireString(args, 'target') };
      throw new UsageError('`action` must be list or switch.');
    },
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
