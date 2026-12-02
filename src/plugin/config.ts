/**
 * Row configuration: validated by hand because the plugin declares no Config
 * schema (that would pull a runtime schema dependency into a plugin that
 * otherwise installs as plain JavaScript). Unknown keys warn instead of
 * failing, so a typo never takes the plugin offline; a wrong value fails
 * activation with the supported list.
 */

export type ConfigLanguage = 'en' | 'zh';
export type ConfigSurface = 'delta' | 'after' | 'none';
export type ConfigApprovals = 'sensitive' | 'all' | 'none';
/**
 * Whether the plugin answers the iPhone's paste-permission prompt itself.
 * `auto` taps the alert's allow button; `off` leaves the alert alone and
 * reports it, so the model or the user can answer it.
 */
export type ConfigPasteConsent = 'auto' | 'off';

/**
 * Which input path the engine drives the phone with.
 *
 * The engine posts taps, keys and gestures to iPhone Mirroring's window by a
 * private window-server record, so the user's front app stays in front; on some
 * surfaces, and for every scroll into a web view or a list, those records move
 * nothing. HID input is the path every macOS delivers, at the cost of iPhone
 * Mirroring coming to the front (and the pointer moving) while it runs. `auto`
 * keeps the window path and switches to HID only for the calls that scroll.
 */
export type ConfigInputPath = 'auto' | 'window' | 'hid';

export interface PluginConfig {
  /** Absolute path or command name of mirroir-mcp. */
  readonly bin: string | undefined;
  readonly language: ConfigLanguage;
  readonly surface: ConfigSurface;
  readonly screenChars: number;
  readonly deltaMax: number;
  readonly approvals: ConfigApprovals;
  readonly advancedTools: boolean;
  readonly pasteConsent: ConfigPasteConsent;
  readonly inputPath: ConfigInputPath;
  readonly timeoutMs: number;
  readonly startTimeoutMs: number;
  readonly maxRestarts: number;
}

export const DEFAULT_CONFIG: PluginConfig = {
  bin: undefined,
  language: 'en',
  surface: 'delta',
  screenChars: 800,
  deltaMax: 8,
  approvals: 'sensitive',
  advancedTools: false,
  pasteConsent: 'auto',
  inputPath: 'auto',
  timeoutMs: 120_000,
  startTimeoutMs: 20_000,
  maxRestarts: 3,
};

const KEYS = [
  'bin',
  'language',
  'surface',
  'screenChars',
  'deltaMax',
  'approvals',
  'advancedTools',
  'pasteConsent',
  'inputPath',
  'timeoutMs',
  'startTimeoutMs',
  'maxRestarts',
] as const;

function recordOf(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
}

function enumValue<T extends string>(
  value: unknown,
  allowed: readonly T[],
  key: string,
): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new Error(
      `\`${key}\` must be one of ${allowed.join(' | ')}; got ${JSON.stringify(value)}.`,
    );
  }
  return value as T;
}

function numberValue(
  value: unknown,
  key: string,
  min: number,
  max: number,
  integer = false,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`\`${key}\` must be a number; got ${JSON.stringify(value)}.`);
  }
  if (value < min || value > max) {
    throw new Error(`\`${key}\` must be between ${min} and ${max}; got ${value}.`);
  }
  return integer ? Math.trunc(value) : value;
}

function booleanValue(value: unknown, key: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new Error(`\`${key}\` must be true or false; got ${JSON.stringify(value)}.`);
  }
  return value;
}

function stringValue(value: unknown, key: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`\`${key}\` must be a non-empty string; got ${JSON.stringify(value)}.`);
  }
  return value.trim();
}

/** Validate one row configuration, reporting unknown keys through `warn`. */
export function resolveConfig(raw: unknown, warn: (message: string) => void): PluginConfig {
  const input = recordOf(raw);
  for (const key of Object.keys(input)) {
    if (!(KEYS as readonly string[]).includes(key)) {
      warn(`unknown config key \`${key}\` ignored; supported keys: ${KEYS.join(', ')}`);
    }
  }
  return {
    bin: stringValue(input['bin'], 'bin') ?? DEFAULT_CONFIG.bin,
    language:
      enumValue(input['language'], ['en', 'zh'] as const, 'language') ?? DEFAULT_CONFIG.language,
    surface:
      enumValue(input['surface'], ['delta', 'after', 'none'] as const, 'surface') ??
      DEFAULT_CONFIG.surface,
    screenChars:
      numberValue(input['screenChars'], 'screenChars', 80, 8000, true) ??
      DEFAULT_CONFIG.screenChars,
    deltaMax: numberValue(input['deltaMax'], 'deltaMax', 1, 50, true) ?? DEFAULT_CONFIG.deltaMax,
    approvals:
      enumValue(input['approvals'], ['sensitive', 'all', 'none'] as const, 'approvals') ??
      DEFAULT_CONFIG.approvals,
    advancedTools:
      booleanValue(input['advancedTools'], 'advancedTools') ?? DEFAULT_CONFIG.advancedTools,
    pasteConsent:
      enumValue(input['pasteConsent'], ['auto', 'off'] as const, 'pasteConsent') ??
      DEFAULT_CONFIG.pasteConsent,
    inputPath:
      enumValue(input['inputPath'], ['auto', 'window', 'hid'] as const, 'inputPath') ??
      DEFAULT_CONFIG.inputPath,
    timeoutMs:
      numberValue(input['timeoutMs'], 'timeoutMs', 1000, 600_000, true) ?? DEFAULT_CONFIG.timeoutMs,
    startTimeoutMs:
      numberValue(input['startTimeoutMs'], 'startTimeoutMs', 1000, 120_000, true) ??
      DEFAULT_CONFIG.startTimeoutMs,
    maxRestarts:
      numberValue(input['maxRestarts'], 'maxRestarts', 0, 20, true) ?? DEFAULT_CONFIG.maxRestarts,
  };
}

/** The configuration as shown in the panel (no paths redacted here; they are local). */
export function describeConfig(config: PluginConfig): Record<string, string | number | boolean> {
  return {
    ...(config.bin === undefined ? {} : { bin: config.bin }),
    language: config.language,
    surface: config.surface,
    screenChars: config.screenChars,
    deltaMax: config.deltaMax,
    approvals: config.approvals,
    advancedTools: config.advancedTools,
    pasteConsent: config.pasteConsent,
    inputPath: config.inputPath,
    timeoutMs: config.timeoutMs,
    startTimeoutMs: config.startTimeoutMs,
    maxRestarts: config.maxRestarts,
  };
}
