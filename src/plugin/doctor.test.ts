import { describe, expect, it } from 'vitest';
import { hostSupport } from '../engine/platform.js';
import {
  adaptDoctorForBundled,
  parseDoctor,
  runDoctor,
  stripAnsi,
  unsupportedDoctor,
} from './doctor.js';

const SAMPLE = [
  '[startup 21:39:22.533 pid 96986] another process runs /Users/me/.local/bin/mirroir-mcp',
  '2026-11-30 21:39:24.209 mirroir-mcp[96986:69094511] Error: stepSQLStatement:toCompletionWithRetry',
  '',
  'mirroir doctor',
  '',
  '  ✓ macOS 26.6.1 (macOS 26)',
  '  ✓ running',
  '  ✗ paused: the iPhone is in use',
  '    → Lock the iPhone, then retry.',
  '  ✓ permitted',
  '  ✓ permitted',
  '  ✓ 0.52.0 (latest release)',
  '  ! linked, but Homebrew cannot say which version is installed',
  '    → Run `brew list --versions embacle-ffi`.',
  '',
  '7 passed, 1 warned, 1 failed',
].join('\n');

describe('stripAnsi', () => {
  it('removes colour codes', () => {
    expect(stripAnsi('\u001b[32m✓\u001b[0m ok')).toBe('✓ ok');
  });
});

describe('parseDoctor', () => {
  it('reads findings, fixes and the summary counts', () => {
    const report = parseDoctor(SAMPLE);
    expect(report.ok).toBe(7);
    expect(report.warned).toBe(1);
    expect(report.failed).toBe(1);
    const levels = report.lines.map((line) => line.level);
    expect(levels).toContain('fail');
    expect(levels).toContain('warn');
    expect(levels).toContain('fix');
    const fix = report.lines.find((line) => line.level === 'fix');
    expect(fix?.text).toContain('Lock the iPhone');
    const failure = report.lines.find((line) => line.level === 'fail');
    expect(failure?.text).toBe('paused: the iPhone is in use');
  });

  it('ignores startup noise and keeps the raw output', () => {
    const report = parseDoctor(SAMPLE);
    expect(report.lines.some((line) => line.text.includes('stepSQLStatement'))).toBe(false);
    expect(report.lines.some((line) => line.text.includes('[startup'))).toBe(false);
    expect(report.raw).toBe(SAMPLE);
  });

  it('counts findings itself when no summary line is printed', () => {
    const report = parseDoctor(
      ['mirroir doctor', '  ✓ one', '  ✓ two', '  ✗ three', '  ! four'].join('\n'),
    );
    expect(report.ok).toBe(2);
    expect(report.failed).toBe(1);
    expect(report.warned).toBe(1);
  });

  it('reports nothing when the doctor never ran', () => {
    const report = parseDoctor('Usage: mirroir-mcp [--debug]');
    expect(report.lines).toEqual([]);
    expect(report.ok).toBe(0);
  });
});

const UPDATE_SAMPLE = [
  'mirroir doctor',
  '',
  '  ✓ macOS 26.6.1 (macOS 26)',
  '  ! 0.53.0 (0.54.0 is available). Run `mirroir-mcp update`',
  '    → Run `mirroir-mcp update`.',
  '',
  '6 passed, 1 warned, 0 failed',
].join('\n');

describe('adaptDoctorForBundled', () => {
  const report = (): ReturnType<typeof parseDoctor> => parseDoctor(UPDATE_SAMPLE);

  it('replaces the self-update advice with an update of the plugin', () => {
    const adapted = adaptDoctorForBundled(report(), { source: 'bundled', version: '0.53.0' });
    expect(adapted.lines.some((line) => /mirroir-mcp update/.test(line.text))).toBe(false);
    expect(adapted.lines.some((line) => line.text.includes('Update the plugin'))).toBe(true);
    expect(
      adapted.lines.some(
        (line) =>
          line.level === 'info' && line.text.includes('replaced when the plugin is updated'),
      ),
    ).toBe(true);
  });

  it('keeps the counts and the raw output', () => {
    const before = report();
    const adapted = adaptDoctorForBundled(before, { source: 'bundled', version: '0.53.0' });
    expect(adapted.ok).toBe(before.ok);
    expect(adapted.warned).toBe(before.warned);
    expect(adapted.failed).toBe(before.failed);
    expect(adapted.raw).toBe(before.raw);
  });

  it('leaves a report from an external engine alone', () => {
    const before = report();
    expect(adaptDoctorForBundled(before, { source: 'config', version: '0.53.0' })).toBe(before);
  });

  it('adds no note when the report never mentions updating', () => {
    const quiet = parseDoctor(
      ['mirroir doctor', '  ✓ running', '', '1 passed, 0 warned, 0 failed'].join('\n'),
    );
    expect(adaptDoctorForBundled(quiet, { source: 'bundled', version: '0.53.0' })).toBe(quiet);
  });

  it('rewrites the brew and npm upgrade commands too', () => {
    const report = parseDoctor(
      [
        'mirroir doctor',
        '  → Run `brew upgrade mirroir-mcp` to update.',
        '  → Or `npm install -g mirroir-mcp@latest`.',
      ].join('\n'),
    );
    const adapted = adaptDoctorForBundled(report, { source: 'bundled', version: '0.53.0' });
    const fixes = adapted.lines.filter((line) => line.level === 'fix');
    expect(fixes).toHaveLength(2);
    for (const line of fixes) expect(line.text).toContain('Update the plugin');
  });
});

describe('unsupportedDoctor', () => {
  it('names Apple Silicon as the requirement on an Intel Mac', () => {
    const report = unsupportedDoctor(hostSupport('darwin', 'x64'));
    expect(report.failed).toBe(1);
    expect(report.ok).toBe(0);
    expect(report.warned).toBe(0);
    const failure = report.lines.find((line) => line.level === 'fail');
    expect(failure?.text).toContain('Apple Silicon');
    expect(failure?.text).toContain('darwin/x64');
    const fix = report.lines.find((line) => line.level === 'fix');
    expect(fix?.text).toContain('Apple Silicon Mac');
  });

  it('names macOS on another host and offers no install command', () => {
    const report = unsupportedDoctor(hostSupport('linux', 'arm64'));
    const text = report.lines.map((line) => line.text).join('\n');
    expect(report.failed).toBe(1);
    expect(text).toContain('macOS');
    expect(text).not.toContain('brew');
    expect(text).not.toContain('npm');
    const fix = report.lines.find((line) => line.level === 'fix');
    expect(fix?.text).toContain('macOS');
  });
});

describe('runDoctor', () => {
  it('turns a missing binary into a finding instead of throwing', async () => {
    const report = await runDoctor('/nonexistent/mirroir-mcp', 2000);
    expect(report.failed).toBe(1);
    expect(report.lines[0]?.level).toBe('fail');
    expect(report.error).toContain('/nonexistent/mirroir-mcp');
  });
});
