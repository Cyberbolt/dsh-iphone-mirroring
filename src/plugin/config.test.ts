import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  USER_CONFIG_KEYS,
  applyConfigPatch,
  describeConfig,
  readConfigPatch,
  resolveConfig,
} from './config.js';

const warnings: string[] = [];
const warn = (message: string): void => {
  warnings.push(message);
};

function resolved(raw: unknown): ReturnType<typeof resolveConfig> {
  warnings.length = 0;
  return resolveConfig(raw, warn);
}

describe('resolveConfig', () => {
  it('returns the defaults for an empty row', () => {
    expect(resolved(undefined)).toEqual(DEFAULT_CONFIG);
    expect(resolved({})).toEqual(DEFAULT_CONFIG);
  });

  it('merges a partial override', () => {
    const config = resolved({ advancedTools: true, screenChars: 300 });
    expect(config.advancedTools).toBe(true);
    expect(config.screenChars).toBe(300);
    expect(config.timeoutMs).toBe(DEFAULT_CONFIG.timeoutMs);
  });

  it('warns about unknown keys instead of failing', () => {
    resolved({ langauge: 'zh' });
    expect(warnings[0]).toContain('unknown config key `langauge`');
    expect(warnings[0]).toContain('supported keys');
  });

  it('takes the input path it was given, and refuses anything else', () => {
    expect(resolved({ inputPath: 'hid' }).inputPath).toBe('hid');
    expect(resolved({ inputPath: 'window' }).inputPath).toBe('window');
    expect(resolved({}).inputPath).toBe('auto');
    expect(describeConfig(resolved({ inputPath: 'hid' }))['inputPath']).toBe('hid');
    expect(() => resolved({ inputPath: 'maybe' })).toThrow(/inputPath.*auto \| window \| hid/);
  });

  it('rejects a value outside its enum with the supported list', () => {
    expect(() => resolved({ surface: 'sometimes' })).toThrow(/surface.*delta \| after \| none/);
    expect(() => resolved({ approvals: 'maybe' })).toThrow(/approvals/);
    expect(() => resolved({ pasteConsent: 'maybe' })).toThrow(/pasteConsent/);
  });

  it('rejects out-of-range numbers', () => {
    expect(() => resolved({ screenChars: 10 })).toThrow(/between 80 and 8000/);
    expect(() => resolved({ deltaMax: 0 })).toThrow(/between 1 and 50/);
    expect(() => resolved({ timeoutMs: 10 })).toThrow(/timeoutMs/);
    expect(() => resolved({ maxRestarts: 99 })).toThrow(/maxRestarts/);
  });

  it('truncates integer settings', () => {
    expect(resolved({ screenChars: 321.9 }).screenChars).toBe(321);
  });

  it('rejects a blank binary path and keeps a real one', () => {
    expect(() => resolved({ bin: '   ' })).toThrow(/bin/);
    expect(resolved({ bin: '  /opt/mirroir-mcp ' }).bin).toBe('/opt/mirroir-mcp');
  });

  it('answers the paste prompt by default and can be told not to', () => {
    expect(resolved({}).pasteConsent).toBe('auto');
    expect(resolved({ pasteConsent: 'off' }).pasteConsent).toBe('off');
    expect(() => resolved({ pasteConsent: 'ask' })).toThrow(/pasteConsent.*auto \| off/);
  });

  it('describes itself for the panel without undefined values', () => {
    const described = describeConfig(resolved({}));
    expect(described['bin']).toBeUndefined();
    expect(described['surface']).toBe('delta');
    expect(described['pasteConsent']).toBe('auto');
    for (const value of Object.values(described)) {
      expect(value).not.toBeUndefined();
    }
  });
});

describe('readConfigPatch', () => {
  it('owns exactly the two settings the page edits', () => {
    expect([...USER_CONFIG_KEYS]).toEqual(['approvals', 'advancedTools']);
  });

  it('accepts either setting alone or both together', () => {
    expect(readConfigPatch({ approvals: 'all' })).toEqual({ approvals: 'all' });
    expect(readConfigPatch({ advancedTools: true })).toEqual({ advancedTools: true });
    expect(readConfigPatch({ approvals: 'none', advancedTools: false })).toEqual({
      approvals: 'none',
      advancedTools: false,
    });
  });

  it('refuses the advanced overrides the page must not write', () => {
    expect(() => readConfigPatch({ surface: 'none' })).toThrow(
      /unknown setting `surface`; the plugin page edits: approvals, advancedTools/,
    );
    expect(() => readConfigPatch({ timeoutMs: 1000 })).toThrow(/unknown setting `timeoutMs`/);
    expect(() => readConfigPatch({ bin: '/opt/mirroir-mcp' })).toThrow(/unknown setting `bin`/);
  });

  it('refuses an empty patch and invalid values', () => {
    expect(() => readConfigPatch({})).toThrow(/no setting to save/);
    expect(() => readConfigPatch({ approvals: 'maybe' })).toThrow(
      /approvals.*sensitive \| all \| none/,
    );
    expect(() => readConfigPatch({ advancedTools: 'yes' })).toThrow(/advancedTools.*true or false/);
  });
});

describe('applyConfigPatch', () => {
  it('keeps the advanced overrides the user wrote by hand', () => {
    const next = applyConfigPatch(
      { approvals: 'sensitive', advancedTools: false, inputPath: 'hid', bin: '/opt/mirroir-mcp' },
      { approvals: 'all' },
    );
    expect(next).toEqual({
      approvals: 'all',
      advancedTools: false,
      inputPath: 'hid',
      bin: '/opt/mirroir-mcp',
    });
  });

  it('does not invent a key the patch omits', () => {
    expect(applyConfigPatch({}, { advancedTools: true })).toEqual({ advancedTools: true });
  });

  it('yields the current config when the user changes nothing', () => {
    const current = { approvals: 'sensitive', advancedTools: false };
    expect(applyConfigPatch(current, readConfigPatch({ approvals: 'sensitive' }))).toEqual(current);
  });
});
