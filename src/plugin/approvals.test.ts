import { describe, expect, it } from 'vitest';
import { catalog } from '../../test/helpers/catalog.js';
import type { DshContext, PreToolDecision, ToolExecutionView } from '../dsh/contracts.js';
import type { McpTool } from '../engine/client.js';
import type { Engine } from '../engine/engine.js';
import { ALL_SPECS, selectSpecs, type ToolSpec } from '../tools/specs.js';
import { createLogger } from '../util/log.js';
import { approvalPrompt, needsApproval, registerApprovalGuard } from './approvals.js';

const logger = createLogger('test-approvals', () => undefined);

function spec(name: string): ToolSpec {
  const found = ALL_SPECS.find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`missing spec ${name}`);
  return found;
}

const ASK: PreToolDecision = { kind: 'allow' };

describe('needsApproval', () => {
  it('never asks for read-only tools', () => {
    for (const mode of ['sensitive', 'all', 'none'] as const) {
      expect(needsApproval('read', mode)).toBe(false);
    }
  });

  it('asks for sensitive tools in the default mode', () => {
    expect(needsApproval('sensitive', 'sensitive')).toBe(true);
    expect(needsApproval('sensitive', 'all')).toBe(true);
    expect(needsApproval('sensitive', 'none')).toBe(false);
  });

  it('asks for ordinary actions only in all mode', () => {
    expect(needsApproval('mutation', 'sensitive')).toBe(false);
    expect(needsApproval('mutation', 'all')).toBe(true);
  });
});

describe('approvalPrompt', () => {
  it('allows when the mode does not ask or the tool is read-only', () => {
    expect(
      approvalPrompt({ spec: spec('iphone_run'), upstream: 'run_steps', args: {}, mode: 'none' }),
    ).toEqual({
      kind: 'allow',
    });
    expect(
      approvalPrompt({
        spec: spec('iphone_screen'),
        upstream: 'describe_screen',
        args: {},
        mode: 'all',
      }),
    ).toEqual({ kind: 'allow' });
  });

  it('describes a multi-step run with its first steps', () => {
    const prompt = approvalPrompt({
      spec: spec('iphone_run'),
      upstream: 'run_steps',
      args: { steps: ['tap: Settings', 'tap: Wi-Fi', 'press_key: return', 'wait_for: On'] },
      mode: 'sensitive',
    });
    expect(prompt.kind).toBe('ask');
    if (prompt.kind !== 'ask') return;
    expect(prompt.reason).toContain('4 step(s)');
    expect(prompt.reason).toContain('tap: Settings → tap: Wi-Fi → press_key: return');
    expect(prompt.displayReason.en).toContain('your iPhone');
    expect(prompt.displayReason.zh).toContain('iPhone');
  });

  it('names the raw upstream tool', () => {
    const prompt = approvalPrompt({
      spec: spec('iphone_raw'),
      upstream: 'set_network',
      args: { tool: 'set_network' },
      mode: 'all',
    });
    if (prompt.kind !== 'ask') throw new Error('expected an ask');
    expect(prompt.reason).toContain('set_network');
    expect(prompt.displayReason.zh).toContain('set_network');
  });

  it('includes what a single action touches', () => {
    const prompt = approvalPrompt({
      spec: spec('iphone_tap'),
      upstream: 'tap',
      args: { text: 'Send' },
      mode: 'all',
    });
    if (prompt.kind !== 'ask') throw new Error('expected an ask');
    expect(prompt.reason).toContain('iphone_tap (Send)');
  });

  it('asks before a reset or a mirroring restart, and not for the app switcher', () => {
    const reset = approvalPrompt({
      spec: spec('iphone_app'),
      upstream: 'reset_app',
      args: { action: 'reset', app: 'Settings' },
      mode: 'sensitive',
    });
    expect(reset.kind).toBe('ask');
    const restart = approvalPrompt({
      spec: spec('iphone_app'),
      upstream: 'restart_mirroring',
      args: { action: 'restart' },
      mode: 'sensitive',
    });
    expect(restart.kind).toBe('ask');
    expect(
      approvalPrompt({
        spec: spec('iphone_app'),
        upstream: 'press_app_switcher',
        args: { action: 'switcher' },
        mode: 'sensitive',
      }),
    ).toEqual({ kind: 'allow' });
    expect(
      approvalPrompt({
        spec: spec('iphone_app'),
        upstream: 'press_app_switcher',
        args: { action: 'switcher' },
        mode: 'all',
      }).kind,
    ).toBe('ask');
  });

  it('treats listing targets as a read and switching as risky', () => {
    expect(
      approvalPrompt({
        spec: spec('iphone_target'),
        upstream: 'list_targets',
        args: { action: 'list' },
        mode: 'all',
      }),
    ).toEqual({ kind: 'allow' });
    expect(
      approvalPrompt({
        spec: spec('iphone_target'),
        upstream: 'switch_target',
        args: { action: 'switch', target: 'telegram' },
        mode: 'sensitive',
      }).kind,
    ).toBe('ask');
  });

  it('never asks for a raw tool the engine annotates read-only', () => {
    expect(
      approvalPrompt({
        spec: spec('iphone_raw'),
        upstream: 'describe_screen',
        args: { tool: 'describe_screen' },
        mode: 'all',
        readOnly: true,
      }),
    ).toEqual({ kind: 'allow' });
    expect(
      approvalPrompt({
        spec: spec('iphone_raw'),
        upstream: 'tap',
        args: { tool: 'tap' },
        mode: 'sensitive',
        readOnly: false,
      }).kind,
    ).toBe('ask');
  });
});

describe('registerApprovalGuard', () => {
  const specs = selectSpecs(false);

  function harness(
    mode: 'sensitive' | 'all' | 'none',
    name: string,
    args: unknown,
    tools: readonly McpTool[] | Error = catalog(),
  ): Promise<PreToolDecision> {
    let listener:
      | ((
          exec: ToolExecutionView,
          next: () => Promise<PreToolDecision>,
        ) => Promise<PreToolDecision>)
      | undefined;
    const ctx = {
      on: (event: 'tools/pre-execute', handler: typeof listener) => {
        expect(event).toBe('tools/pre-execute');
        listener = handler;
        return () => undefined;
      },
    } as unknown as DshContext;
    registerApprovalGuard(ctx, {
      mode,
      specs,
      engine: {
        catalog: async () => {
          if (tools instanceof Error) throw tools;
          return tools;
        },
      } as unknown as Engine,
      logger,
    });
    if (listener === undefined) throw new Error('listener was not registered');
    return listener({ name, arguments: args }, async () => ASK);
  }

  it('leaves other plugins tools alone', async () => {
    expect(await harness('all', 'bash', { command: 'ls' })).toEqual(ASK);
  });

  it('asks for a run in the default mode', async () => {
    const decision = await harness('sensitive', 'iphone_run', { steps: ['home'] });
    expect(decision.kind).toBe('ask');
  });

  it('allows a tap in the default mode but asks in all mode', async () => {
    expect(await harness('sensitive', 'iphone_tap', { text: 'Send' })).toEqual(ASK);
    const asked = await harness('all', 'iphone_tap', { text: 'Send' });
    expect(asked.kind).toBe('ask');
  });

  it('does not throw on a malformed raw call', async () => {
    const decision = await harness('sensitive', 'iphone_raw', {});
    expect(decision.kind).toBe('ask');
  });

  it('lets a read-only raw call through without a prompt', async () => {
    expect(await harness('sensitive', 'iphone_raw', { tool: 'describe_screen' })).toEqual(ASK);
    expect(await harness('all', 'iphone_raw', { tool: 'status' })).toEqual(ASK);
  });

  it('asks before a raw call that changes the phone', async () => {
    const decision = await harness('sensitive', 'iphone_raw', { tool: 'tap', args: { text: 'x' } });
    expect(decision.kind).toBe('ask');
  });

  it('still asks before screen recording, which writes a file', async () => {
    const decision = await harness('sensitive', 'iphone_raw', { tool: 'start_recording' });
    expect(decision.kind).toBe('ask');
  });

  it('fails closed when the catalogue cannot be read', async () => {
    const decision = await harness(
      'sensitive',
      'iphone_raw',
      { tool: 'describe_screen' },
      new Error('engine down'),
    );
    expect(decision.kind).toBe('ask');
  });
});
