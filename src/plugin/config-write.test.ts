import { describe, expect, it } from 'vitest';
import type { ConfigEditorService } from '../dsh/contracts.js';
import {
  canWriteConfig,
  configEditorOf,
  saveUserConfig,
  type ConfigWriteHost,
} from './config-write.js';

const ENTRY = { options: { id: 'iphone-mirroring' } };
const INHERITED = { approvals: 'sensitive' };

interface Saved {
  readonly entry: unknown;
  readonly next: Record<string, unknown>;
}

interface FakeEditor {
  readonly editor: ConfigEditorService;
  readonly saved: Saved[];
}

function fakeEditor(
  options: {
    entries?: readonly unknown[];
    fail?: Error;
    current?: Record<string, unknown>;
  } = {},
): FakeEditor {
  const saved: Saved[] = [];
  const editor: ConfigEditorService = {
    entries: () => options.entries ?? [ENTRY],
    edit: async (entry, change) => {
      if (options.fail !== undefined) throw options.fail;
      // What the host would hand a row whose user also hand-set `inputPath`.
      const current = options.current ?? { ...INHERITED, inputPath: 'hid' };
      saved.push({ entry, next: change(current, INHERITED) });
    },
  };
  return { editor, saved };
}

function host(services: { configEditor?: unknown; entry?: unknown } = {}): ConfigWriteHost {
  return {
    fiber: 'entry' in services ? { entry: services.entry } : { entry: ENTRY },
    get: (name) => (name === 'configEditor' ? services.configEditor : undefined),
  };
}

describe('configEditorOf', () => {
  it('recognises the host editor and ignores anything else', () => {
    const { editor } = fakeEditor();
    expect(configEditorOf(host({ configEditor: editor }))).toBe(editor);
    expect(configEditorOf(host())).toBeUndefined();
    expect(configEditorOf(host({ configEditor: { edit: 'nope' } }))).toBeUndefined();
  });
});

describe('canWriteConfig', () => {
  it('is true only for an addressable row with an editor', () => {
    const { editor } = fakeEditor();
    expect(canWriteConfig(host({ configEditor: editor }))).toBe(true);
    expect(canWriteConfig(host({ configEditor: editor, entry: undefined }))).toBe(false);
    expect(canWriteConfig(host())).toBe(false);
  });

  it('is false when the profile lists another row', () => {
    const { editor } = fakeEditor({ entries: [{ options: { id: 'something-else' } }] });
    expect(canWriteConfig(host({ configEditor: editor }))).toBe(false);
  });

  it('is false rather than throwing when the editor cannot list rows', () => {
    const editor = {
      edit: async () => undefined,
      entries: () => {
        throw new Error('profile unavailable');
      },
    };
    expect(canWriteConfig(host({ configEditor: editor }))).toBe(false);
  });
});

describe('saveUserConfig', () => {
  it('hands the editor a change that merges the patch and keeps the overrides', async () => {
    const { editor, saved } = fakeEditor();
    await saveUserConfig(host({ configEditor: editor }), { approvals: 'all' });
    expect(saved).toEqual([
      { entry: ENTRY, next: { ...INHERITED, inputPath: 'hid', approvals: 'all' } },
    ]);
  });

  it('drops a removed key the profile still carries', async () => {
    const { editor, saved } = fakeEditor({
      current: { ...INHERITED, advancedTools: false },
    });
    await saveUserConfig(host({ configEditor: editor }), { approvals: 'all' });
    expect(saved[0]?.next).toEqual({ approvals: 'all' });
  });

  it('reports a missing editor, a missing entry and an editor refusal', async () => {
    const { editor } = fakeEditor();
    await expect(saveUserConfig(host(), { approvals: 'all' })).rejects.toThrow(
      /no configuration editor/,
    );
    await expect(
      saveUserConfig(host({ configEditor: editor, entry: undefined }), { approvals: 'all' }),
    ).rejects.toThrow(/not addressable/);
    const failing = fakeEditor({ fail: new Error('overridden by a home patch') });
    await expect(
      saveUserConfig(host({ configEditor: failing.editor }), { approvals: 'all' }),
    ).rejects.toThrow(/overridden by a home patch/);
  });
});
