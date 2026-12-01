import { describe, expect, it } from 'vitest';
import type { EngineSnapshot } from '../engine/engine.js';
import { EngineError } from '../engine/errors.js';
import { TargetGuard, parseActiveTarget } from './target.js';

function snapshot(generation = 1): EngineSnapshot {
  return { state: 'ready', generation, restarts: 0, concurrencyWarning: false };
}

const LIST = [
  '- iphone (active): connected (348x766) [iPhone Mirroring; every tool]',
  '- telegram: connected (1200x800) [macOS App; unsupported here: launch_app, press_home]',
].join('\n');

describe('parseActiveTarget', () => {
  it('reads the active line out of list_targets', () => {
    expect(parseActiveTarget(LIST)).toBe('iphone');
    expect(parseActiveTarget('- telegram (active): connected (1200x800)')).toBe('telegram');
  });

  it('says nothing when no line is marked active', () => {
    expect(parseActiveTarget('- telegram: connected (1200x800)')).toBeUndefined();
    expect(parseActiveTarget('')).toBeUndefined();
  });
});

describe('TargetGuard', () => {
  it('refuses curated tools once another target is active, and allows them back', () => {
    const guard = new TargetGuard();
    expect(() => guard.assertIphone(snapshot())).not.toThrow();

    guard.record('switch_target', { target: 'telegram' }, 'Switched to telegram', snapshot());
    expect(guard.activeTarget).toBe('telegram');
    const error = (() => {
      try {
        guard.assertIphone(snapshot());
        return undefined;
      } catch (reason) {
        return reason;
      }
    })();
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).code).toBe('target-mismatch');
    expect((error as EngineError).message).toContain('telegram');
    expect((error as EngineError).hint).toContain('iphone_target');

    guard.record('switch_target', { target: 'iphone' }, 'Switched to iphone', snapshot());
    expect(guard.activeTarget).toBe('iphone');
    expect(() => guard.assertIphone(snapshot())).not.toThrow();
  });

  it('learns the active target from a list_targets reply', () => {
    const guard = new TargetGuard();
    guard.record(
      'list_targets',
      {},
      LIST.replace('iphone (active)', 'iphone').replace('telegram:', 'telegram (active):'),
      snapshot(),
    );
    expect(guard.activeTarget).toBe('telegram');
  });

  it('forgets a switch when a new engine process took over', () => {
    const guard = new TargetGuard();
    guard.record('switch_target', { target: 'telegram' }, 'Switched', snapshot(1));
    expect(guard.activeTarget).toBe('telegram');
    expect(() => guard.assertIphone(snapshot(2))).not.toThrow();
    expect(guard.activeTarget).toBe('iphone');
  });
});
