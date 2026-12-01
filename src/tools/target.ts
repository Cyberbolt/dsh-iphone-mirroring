/**
 * Which automation target the engine is driving.
 *
 * The curated `iphone_*` tools are iPhone-shaped: their names, descriptions and
 * coordinates assume the mirrored phone. Upstream can point the engine at a
 * macOS window instead (`switch_target`), after which those tools would quietly
 * act on something else. This guard tracks the target the plugin itself
 * switched to, refuses curated calls until it is the iPhone again, and forgets
 * everything when the engine process changes (a fresh process starts on the
 * iPhone). `iphone_raw` stays available as the escape hatch.
 */

import type { EngineSnapshot } from '../engine/engine.js';
import { EngineError } from '../engine/errors.js';

const IPHONE_TARGET = 'iphone';

export class TargetGuard {
  private active = IPHONE_TARGET;
  private generation = -1;

  /** The target the plugin believes the engine is driving. */
  get activeTarget(): string {
    return this.active;
  }

  /** Drop remembered state when a new engine process took over. */
  sync(snapshot: EngineSnapshot): void {
    if (snapshot.generation === this.generation) return;
    this.generation = snapshot.generation;
    this.active = IPHONE_TARGET;
  }

  /** Refuse a curated call while the engine drives something that is not the iPhone. */
  assertIphone(snapshot: EngineSnapshot): void {
    this.sync(snapshot);
    if (this.active === IPHONE_TARGET) return;
    throw new EngineError(
      'target-mismatch',
      `The engine is driving "${this.active}", not the iPhone.`,
      {
        hint: 'Curated iphone_* tools only drive the iPhone. Switch back with `iphone_target` (if the advanced tools are on) or `iphone_raw` calling `switch_target` with target "iphone".',
      },
    );
  }

  /** Record the target a successful call leaves behind. */
  record(
    upstream: string,
    args: Record<string, unknown>,
    text: string,
    snapshot: EngineSnapshot,
  ): void {
    this.sync(snapshot);
    if (upstream === 'switch_target') {
      const target = typeof args['target'] === 'string' ? args['target'].trim() : '';
      if (target !== '') this.active = target;
      return;
    }
    if (upstream === 'list_targets') {
      const active = parseActiveTarget(text);
      if (active !== undefined) this.active = active;
    }
  }
}

/**
 * Read the active target out of `list_targets`:
 * `- iphone (active): connected (348x766) [iPhone Mirroring; every tool]`.
 */
export function parseActiveTarget(text: string): string | undefined {
  const match = /^-\s+(\S+)\s+\(active\)/m.exec(text);
  return match?.[1];
}
