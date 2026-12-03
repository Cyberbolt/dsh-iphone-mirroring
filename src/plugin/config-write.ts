/**
 * Writing the two user settings from the plugin page.
 *
 * The panel route never touches the profile's `cordis.patch.yml` itself: it
 * asks the host's configuration editor, which owns validation, serialization
 * with other profile changes, and the Loader restart that re-applies the row.
 * Everything here is the thin, testable boundary around that service.
 */

import type { ConfigEditorService } from '../dsh/contracts.js';
import { applyConfigPatch, type ConfigPatch } from './config.js';

/** The pieces of the plugin context this module needs. */
export interface ConfigWriteHost {
  readonly fiber: { readonly entry?: unknown };
  get(name: string): unknown;
}

function isConfigEditor(value: unknown): value is ConfigEditorService {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { edit?: unknown }).edit === 'function' &&
    typeof (value as { entries?: unknown }).entries === 'function'
  );
}

/** The profile's configuration writer, when this host provides one. */
export function configEditorOf(host: ConfigWriteHost): ConfigEditorService | undefined {
  const editor = host.get('configEditor');
  return isConfigEditor(editor) ? editor : undefined;
}

/**
 * Whether the page may offer controls.
 *
 * The row also has to be addressable from the profile patch: a row under a
 * nested Include has its own configuration owner, and the editor refuses it. The
 * card renders read-only values in that case instead of a button that fails.
 */
export function canWriteConfig(host: ConfigWriteHost): boolean {
  const entry = host.fiber?.entry;
  const editor = configEditorOf(host);
  if (entry === undefined || editor === undefined) return false;
  try {
    return editor.entries().includes(entry);
  } catch {
    return false;
  }
}

/**
 * Persist one patch through the host editor.
 *
 * Failures keep their own message: "no editor", "row not addressable" and
 * "overridden by a home patch" are different answers, and the card shows the one
 * it got rather than claiming the value was saved.
 */
export async function saveUserConfig(host: ConfigWriteHost, patch: ConfigPatch): Promise<void> {
  const editor = configEditorOf(host);
  if (editor === undefined) {
    throw new Error(
      'This profile has no configuration editor, so the plugin cannot save settings; edit cordis.patch.yml instead.',
    );
  }
  const entry = host.fiber?.entry;
  if (entry === undefined) {
    throw new Error(
      'This plugin row is not addressable from the profile patch, so settings cannot be saved here.',
    );
  }
  await editor.edit(entry, (current) => applyConfigPatch(current, patch));
}
