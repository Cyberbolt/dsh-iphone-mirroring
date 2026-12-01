/**
 * The host this plugin runs on.
 *
 * The engine this package ships (`vendor/mirroir-mcp`) is an Apple Silicon build,
 * and supporting a second architecture would cost a second pin, a second checksum
 * and a second validation pass for a Mac the plugin's host app does not even run
 * on natively. The plugin therefore supports Apple Silicon Macs only:
 * `package.json` declares `os: darwin` / `cpu: arm64` so npm refuses an Intel
 * install, and this module is the runtime gate for a linked checkout or a local
 * directory install that bypasses that check.
 *
 * The gate reads `process.platform` / `process.arch`. A Node runtime translated by
 * Rosetta reports `x64` on Apple Silicon and is treated as unsupported on
 * purpose; DeepSeek Harness ships an arm64 app, so this is not an expected path.
 */

export const SUPPORTED_PLATFORM = 'darwin';
export const SUPPORTED_ARCH = 'arm64';

/** Which requirement the host fails: the operating system or the architecture. */
export type UnsupportedReason = 'platform' | 'arch';

export interface HostSupport {
  readonly supported: boolean;
  readonly platform: string;
  readonly arch: string;
  /** Set only when `supported` is false. */
  readonly reason?: UnsupportedReason;
}

/** Whether this host can run the plugin, and which requirement it fails. */
export function hostSupport(
  platform: string = process.platform,
  arch: string = process.arch,
): HostSupport {
  if (platform !== SUPPORTED_PLATFORM) {
    return { supported: false, platform, arch, reason: 'platform' };
  }
  if (arch !== SUPPORTED_ARCH) {
    return { supported: false, platform, arch, reason: 'arch' };
  }
  return { supported: true, platform, arch };
}

/**
 * One English sentence naming why this host is not supported. Only meaningful
 * when `support.supported` is false; the panel localizes its own copy.
 */
export function unsupportedSentence(support: HostSupport): string {
  return support.reason === 'arch'
    ? `This plugin supports Apple Silicon Macs only; this Mac reports ${support.platform}/${support.arch}.`
    : `This plugin supports macOS only; this host reports ${support.platform}/${support.arch}.`;
}
