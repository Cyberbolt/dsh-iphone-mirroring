import { describe, expect, it } from 'vitest';
import { SUPPORTED_ARCH, SUPPORTED_PLATFORM, hostSupport } from './platform.js';

describe('host support', () => {
  it('supports an Apple Silicon Mac', () => {
    const support = hostSupport('darwin', 'arm64');
    expect(support.supported).toBe(true);
    expect(support.reason).toBeUndefined();
    expect(support.platform).toBe('darwin');
    expect(support.arch).toBe('arm64');
  });

  it('refuses an Intel Mac and names the architecture', () => {
    const support = hostSupport('darwin', 'x64');
    expect(support.supported).toBe(false);
    expect(support.reason).toBe('arch');
  });

  it('refuses another operating system even on arm64', () => {
    for (const platform of ['linux', 'win32']) {
      const support = hostSupport(platform, 'arm64');
      expect(support.supported).toBe(false);
      expect(support.reason).toBe('platform');
    }
  });

  it('pins the platform the package metadata promises', () => {
    expect(SUPPORTED_PLATFORM).toBe('darwin');
    expect(SUPPORTED_ARCH).toBe('arm64');
  });
});
