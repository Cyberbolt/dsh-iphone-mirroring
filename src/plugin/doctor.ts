/**
 * `mirroir-mcp doctor` as panel data.
 *
 * The upstream doctor already knows every prerequisite (macOS version, iPhone
 * Mirroring window, both macOS permissions, the binary's own build) and prints
 * one line per check plus a `→` line naming the fix. The plugin only parses
 * that output; it never edits system settings.
 */

import { execFile } from 'node:child_process';

import type { BinSource } from '../engine/bin.js';
import { unsupportedSentence, type HostSupport } from '../engine/platform.js';

export type DoctorLevel = 'ok' | 'warn' | 'fail' | 'fix' | 'info';

export interface DoctorLine {
  readonly level: DoctorLevel;
  readonly text: string;
}

export interface DoctorReport {
  readonly ok: number;
  readonly warned: number;
  readonly failed: number;
  readonly lines: readonly DoctorLine[];
  readonly raw: string;
  readonly error?: string;
}

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

/** Startup banners and crashpad noise are not doctor findings. */
function isNoise(line: string): boolean {
  return (
    line.startsWith('[startup') ||
    line.includes('stepSQLStatement') ||
    line.includes('Cache.db') ||
    /^mirroir-mcp\[\d+/.test(line)
  );
}

/** Parse doctor output into findings plus the pass/warn/fail counts. */
export function parseDoctor(output: string): DoctorReport {
  const lines: DoctorLine[] = [];
  let countedOk = 0;
  let countedWarned = 0;
  let countedFailed = 0;
  let summary: { ok: number; warned: number; failed: number } | undefined;
  let started = false;

  for (const raw of stripAnsi(output).split('\n')) {
    const line = raw.trim();
    if (!started) {
      if (/^mirroir\s+doctor$/i.test(line)) started = true;
      continue;
    }
    if (line === '' || isNoise(line)) continue;

    const summaryMatch = /^(\d+)\s+passed,\s+(\d+)\s+warned,\s+(\d+)\s+failed/i.exec(line);
    if (summaryMatch !== null) {
      summary = {
        ok: Number(summaryMatch[1] ?? 0),
        warned: Number(summaryMatch[2] ?? 0),
        failed: Number(summaryMatch[3] ?? 0),
      };
      continue;
    }
    if (line.startsWith('→')) {
      lines.push({ level: 'fix', text: line.replace(/^→\s*/, '') });
      continue;
    }
    if (line.startsWith('✓')) {
      countedOk += 1;
      lines.push({ level: 'ok', text: line.replace(/^✓\s*/, '') });
      continue;
    }
    if (line.startsWith('✗')) {
      countedFailed += 1;
      lines.push({ level: 'fail', text: line.replace(/^✗\s*/, '') });
      continue;
    }
    if (line.startsWith('!')) {
      countedWarned += 1;
      lines.push({ level: 'warn', text: line.replace(/^!\s*/, '') });
      continue;
    }
    lines.push({ level: 'info', text: line });
  }

  return {
    ok: summary?.ok ?? countedOk,
    warned: summary?.warned ?? countedWarned,
    failed: summary?.failed ?? countedFailed,
    lines,
    raw: output,
  };
}

/**
 * The engine's own upgrade advice, rewritten for the copy that ships in this
 * package.
 *
 * `doctor` tells the user to run `mirroir-mcp update` when a newer release
 * exists. That command cannot work from `vendor/`: the engine guesses its
 * install channel from its own path, and a vendored path matches none of them
 * ("The install channel could not be told from this binary's path"). The plugin
 * is the update channel instead, so the advice has to say so rather than send
 * the user into a dead end. Counts are preserved: the same lines keep their
 * level, and the extra note is informational.
 */
export function adaptDoctorForBundled(
  report: DoctorReport,
  context: { readonly source: BinSource; readonly version: string },
): DoctorReport {
  if (context.source !== 'bundled') return report;
  const selfUpdate =
    /mirroir-mcp\s+update|brew\s+upgrade\s+mirroir-mcp|npm\s+install\s+-g\s+mirroir-mcp/i;
  let rewritten = false;
  const lines: DoctorLine[] = [];
  for (const line of report.lines) {
    if (selfUpdate.test(line.text)) {
      rewritten = true;
      lines.push({
        level: line.level,
        text: `Update the plugin to get a newer engine: mirroir-mcp ${context.version} ships inside dsh-iphone-mirroring and cannot update itself from there.`,
      });
      continue;
    }
    lines.push(line);
  }
  if (!rewritten) return report;
  lines.push({
    level: 'info',
    text: 'The bundled engine is replaced when the plugin is updated; the upstream self-update commands do not apply to it.',
  });
  return { ...report, lines };
}

/**
 * The health check on a host that cannot run the plugin at all.
 *
 * There is no engine to inspect there, and offering the usual install commands
 * would point an Intel Mac at a download it still could not run. One failure
 * and one instruction are the whole report.
 */
export function unsupportedDoctor(support: HostSupport): DoctorReport {
  return {
    ok: 0,
    warned: 0,
    failed: 1,
    lines: [
      { level: 'fail', text: unsupportedSentence(support) },
      {
        level: 'fix',
        text:
          support.reason === 'arch'
            ? 'Run the plugin on an Apple Silicon Mac.'
            : 'Run the plugin on macOS.',
      },
    ],
    raw: '',
  };
}

/** Run the upstream doctor and parse it. Never throws: failures become findings. */
export function runDoctor(bin: string, timeoutMs = 30_000): Promise<DoctorReport> {
  return new Promise((resolve) => {
    execFile(
      bin,
      ['doctor'],
      { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = `${String(stdout ?? '')}\n${String(stderr ?? '')}`;
        if (error !== null && output.trim() === '') {
          resolve({
            ok: 0,
            warned: 0,
            failed: 1,
            lines: [{ level: 'fail', text: `doctor could not run: ${error.message}` }],
            raw: '',
            error: error.message,
          });
          return;
        }
        resolve(parseDoctor(output));
      },
    );
  });
}
