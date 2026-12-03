/**
 * dsh-iphone-mirroring — DSH-native iPhone control over macOS iPhone Mirroring.
 *
 * The plugin owns the tool surface, the approvals, the skill and the panel; the
 * Swift engine (`mirroir-mcp`, shipped in `vendor/` and overridable with `bin`)
 * owns everything that needs macOS permissions. See README.md for the design and
 * the tradeoffs.
 */

export { apply, PLUGIN_NAME } from './plugin/apply.js';

export const name = 'dsh-iphone-mirroring';

/** `tools` is required; skills / webServer / attachments are used when present. */
export const inject = ['tools'];
