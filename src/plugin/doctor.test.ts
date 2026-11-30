import { describe, expect, it } from 'vitest';
import { parseDoctor, runDoctor, stripAnsi } from './doctor.js';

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

describe('runDoctor', () => {
  it('turns a missing binary into a finding instead of throwing', async () => {
    const report = await runDoctor('/nonexistent/mirroir-mcp', 2000);
    expect(report.failed).toBe(1);
    expect(report.lines[0]?.level).toBe('fail');
    expect(report.error).toContain('/nonexistent/mirroir-mcp');
  });
});
