/**
 * Which input path the engine drives the phone with, and the switch that costs a
 * restart.
 *
 * The engine reads its `windowInput` setting once per process, so the path is a
 * property of the child, not of a call: changing it means restarting the engine.
 * Measured on this Mac (macOS 26.6.1, engine 0.53.0), the default window-records
 * path lands taps, keys and page-flips, but a scroll into a Safari page or a list
 * moves nothing at all, while the same gesture on HID input scrolls it at once.
 *
 * The window path is still worth keeping as the default: it leaves the user's
 * front app in front and never moves their pointer, and most calls do not
 * scroll. So `auto` keeps window records and hands a scrolling call to HID for
 * its duration, restoring the window path afterwards.
 */

import type { Logger } from '../util/log.js';
import type { Engine } from './engine.js';

/** The engine's own name for the setting, and the values it accepts. */
const SETTING_VAR = 'MIRROIR_WINDOW_INPUT';

/** Which input path one call runs on. */
export type InputPath = 'window' | 'hid';

/** What the plugin was configured to allow. */
export type InputPathSetting = 'auto' | 'window' | 'hid';

/** The narrow view a tool has of the switch. */
export interface HidInput {
  /** True while the engine already runs on HID, so a switch would cost nothing. */
  readonly active: boolean;
  /** Run one task with the engine on HID, restoring the window path afterwards. */
  readonly onHid: <T>(task: () => Promise<T>) => Promise<T>;
}

/**
 * Owns the engine's input path: the setting, the child's current path, and the
 * restarts that move between them.
 *
 * Switching is serialized on its own queue. Two calls that both need HID take
 * turns on the same engine anyway, and a switch that raced another would leave
 * the child on a path nobody asked for.
 */
export class InputPathSwitch implements HidInput {
  private path: InputPath;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly engine: Engine,
    private readonly setting: InputPathSetting,
    private readonly env: NodeJS.ProcessEnv,
    private readonly logger: Logger,
  ) {
    // `hid` is the whole point of that setting: start the child there instead of
    // paying a restart on the first scroll.
    this.path = setting === 'hid' ? 'hid' : 'window';
    this.applyEnv(this.path);
  }

  /** The path the engine child runs with now. */
  get current(): InputPath {
    return this.path;
  }

  get active(): boolean {
    return this.path === 'hid';
  }

  /** Whether the configuration lets a call move to HID at all. */
  get maySwitch(): boolean {
    return this.setting !== 'window';
  }

  async onHid<T>(task: () => Promise<T>): Promise<T> {
    if (!this.maySwitch) return task();
    if (this.path === 'hid') return task();
    await this.switchTo('hid');
    try {
      return await task();
    } finally {
      // A failed restore must not turn a call that did its work into an error,
      // but it is worth saying: the next call would then run on HID too.
      await this.switchTo('window').catch((error: unknown) => {
        this.logger.warn(`could not restore the window input path: ${String(error)}`);
      });
    }
  }

  private applyEnv(path: InputPath): void {
    if (path === 'hid') this.env[SETTING_VAR] = 'off';
    else delete this.env[SETTING_VAR];
  }

  private switchTo(path: InputPath): Promise<void> {
    const run = this.tail.then(async () => {
      if (this.path === path) return;
      this.path = path;
      this.applyEnv(path);
      this.logger.info(`input path: restarting the engine on ${path} input`);
      await this.engine.restart();
    });
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
