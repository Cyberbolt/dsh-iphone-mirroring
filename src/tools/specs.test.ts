import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { paramsToSchema } from './params.js';
import { ALL_SPECS, selectSpecs, upstreamFor, upstreamNamesOf, type ToolSpec } from './specs.js';

interface Baseline {
  readonly server: { readonly version: string | null };
  readonly tools: readonly {
    readonly name: string;
    readonly parameters: readonly string[];
    readonly required: readonly string[];
  }[];
}

const baseline = JSON.parse(
  readFileSync(new URL('../../docs/upstream-tools.json', import.meta.url), 'utf8'),
) as Baseline;

const byName = new Map(baseline.tools.map((tool) => [tool.name, tool]));

/** One fixture per call shape a spec supports, used to check argument drift. */
const SAMPLES: Record<string, readonly Record<string, unknown>[]> = {
  iphone_status: [{}, { deep: true }],
  iphone_screen: [{}, { query: 'x', image: true, scroll: true, max_scrolls: 3, text_only: true }],
  iphone_screenshot: [{}, { region: [0, 0, 10, 10], scale: 0.5, settle_ms: 0 }],
  iphone_tap: [{ text: 'x' }, { x: 1, y: 2, image_size: [10, 20], expect: 'y', expect_timeout: 5 }],
  iphone_type: [{ text: 'hi' }, { text: 'hi', clear: true, keyboard_layout: 'US' }],
  iphone_key: [
    { key: 'return' },
    { key: 'return', modifiers: ['command'], expect: 'x', expect_timeout: 3 },
  ],
  iphone_swipe: [{ from_x: 1, from_y: 2, to_x: 3, to_y: 4, duration_ms: 150, expect: 'x' }],
  iphone_scroll_to: [{ label: 'x' }, { label: 'x', direction: 'down', max_scrolls: 2, at: [1, 2] }],
  iphone_home: [{}],
  iphone_back: [{}],
  iphone_launch: [{ app: 'Safari' }, { url: 'https://example.com' }],
  iphone_run: [{ steps: ['home'], task: 't' }],
  iphone_gesture: [
    { action: 'long_press', x: 1, y: 2, duration_ms: 100 },
    { action: 'double_tap', x: 1, y: 2 },
    { action: 'drag', from_x: 1, from_y: 2, to_x: 3, to_y: 4, duration_ms: 300 },
    { action: 'pinch', x: 1, y: 2, scale: 1.5 },
    { action: 'rotate', x: 1, y: 2, degrees: 45 },
  ],
  iphone_notes: [{}, { topic: 'Clock' }, { topic: 'Clock', note: 'one line', replaces: 'old' }],
  iphone_listen: [{}, { seconds: 5, language: 'fr-CA' }],
  iphone_network: [{ mode: 'wifi_off' }],
};

function describeSpec(spec: ToolSpec): string {
  return `${spec.name} → ${upstreamNamesOf(spec).join(' | ')}`;
}

describe('tool surface', () => {
  it('keeps the default surface small and the naming uniform', () => {
    expect(selectSpecs(false)).toHaveLength(13);
    expect(selectSpecs(true)).toHaveLength(17);
    for (const spec of ALL_SPECS) {
      expect(spec.name).toMatch(/^iphone_[a-z0-9_]+$/);
      expect(describeSpec(spec)).not.toContain('undefined');
    }
    const names = ALL_SPECS.map((spec) => spec.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('has both languages for every tool and short, non-empty prose', () => {
    for (const spec of ALL_SPECS) {
      for (const language of ['en', 'zh'] as const) {
        const text = spec.describe[language];
        expect(text.length, `${spec.name}.${language}`).toBeGreaterThan(12);
        expect(text.length, `${spec.name}.${language}`).toBeLessThan(400);
      }
      for (const [key, param] of Object.entries(spec.params)) {
        expect(param.description, `${spec.name}.${key}`).not.toBe('');
      }
    }
  });

  it('stays inside the schema budget the plugin exists for', () => {
    const payload = (specs: readonly ToolSpec[], language: 'en' | 'zh'): number =>
      specs.reduce(
        (total, spec) =>
          total +
          JSON.stringify({
            name: spec.name,
            description: spec.describe[language],
            parameters: paramsToSchema(spec.params),
          }).length,
        0,
      );
    // Upstream: 43 tools, 47,015 chars (≈11.7k tokens). Budgets leave headroom
    // without giving the saving back.
    expect(payload(selectSpecs(false), 'en')).toBeLessThanOrEqual(9000);
    expect(payload(selectSpecs(false), 'zh')).toBeLessThanOrEqual(7500);
    expect(payload(selectSpecs(true).slice(13), 'en')).toBeLessThanOrEqual(3200);
  });
});

describe('upstream compatibility', () => {
  it('loads a baseline generated from a real engine', () => {
    expect(baseline.tools.length).toBeGreaterThan(30);
    expect(baseline.server.version).toBeTruthy();
  });

  it('calls only upstream tools the baseline lists', () => {
    for (const spec of ALL_SPECS) {
      for (const name of upstreamNamesOf(spec)) {
        expect(byName.has(name), `${spec.name} calls ${name}`).toBe(true);
      }
    }
  });

  it('passes only parameters the baseline lists', () => {
    for (const spec of ALL_SPECS) {
      const fixtures = SAMPLES[spec.name];
      if (fixtures === undefined) continue;
      for (const fixture of fixtures) {
        const upstream = upstreamFor(spec, fixture);
        const tool = byName.get(upstream);
        expect(tool, `${spec.name} → ${upstream}`).toBeDefined();
        const allowed = new Set(tool?.parameters ?? []);
        for (const key of Object.keys(spec.build(fixture))) {
          expect(allowed.has(key), `${spec.name} sends \`${key}\` to ${upstream}`).toBe(true);
        }
      }
    }
  });

  it('samples every tool that has a fixed upstream', () => {
    for (const spec of ALL_SPECS) {
      if (spec.name === 'iphone_raw') continue;
      expect(SAMPLES[spec.name], `${spec.name} needs a sample`).toBeDefined();
    }
  });
});
