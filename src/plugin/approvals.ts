/**
 * Approvals for risky phone actions.
 *
 * The plugin does not prompt anyone itself: it answers the `tools/pre-execute`
 * waterfall with `{ kind: 'ask' }`, and the host applies the session policy
 * (ask / never), dispatches the configured answerers, audits both outcomes and
 * fails closed when no answerer exists. That is the part an MCP row cannot do.
 */

import type { DshContext, PreToolDecision, ToolExecutionView } from '../dsh/contracts.js';
import type { Logger } from '../util/log.js';
import type { ApprovalClass, ToolSpec } from '../tools/specs.js';
import type { ConfigApprovals } from './config.js';

export interface ApprovalPrompt {
  readonly kind: 'ask';
  readonly reason: string;
  readonly displayReason: { readonly en: string; readonly [locale: string]: string };
}

/** Whether this class of tool asks for approval under `mode`. */
export function needsApproval(approval: ApprovalClass, mode: ConfigApprovals): boolean {
  if (mode === 'none' || approval === 'read') return false;
  if (mode === 'all') return true;
  return approval === 'sensitive';
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** Compose the question shown to the user and recorded in the audit log. */
export function approvalPrompt(input: {
  readonly spec: ToolSpec;
  readonly upstream: string;
  readonly args: unknown;
  readonly mode: ConfigApprovals;
}): ApprovalPrompt | { readonly kind: 'allow' } {
  if (!needsApproval(input.spec.approval, input.mode)) return { kind: 'allow' };
  const args = recordOf(input.args);

  if (input.spec.name === 'iphone_run') {
    const steps = Array.isArray(args['steps'])
      ? args['steps'].filter((step): step is string => typeof step === 'string')
      : [];
    const preview = steps.slice(0, 3).join(' → ');
    return {
      kind: 'ask',
      reason: `Run ${steps.length} step(s) on the iPhone: ${preview}${steps.length > 3 ? ' …' : ''}`,
      displayReason: {
        en: `Run ${steps.length} step(s) on your iPhone? ${preview}`,
        zh: `要在这台 iPhone 上执行 ${steps.length} 个步骤吗？${preview}`,
      },
    };
  }

  if (input.spec.name === 'iphone_raw') {
    return {
      kind: 'ask',
      reason: `Call the raw engine tool \`${input.upstream}\` on the iPhone`,
      displayReason: {
        en: `Run the raw tool \`${input.upstream}\` on your iPhone?`,
        zh: `要在 iPhone 上调用底层工具 \`${input.upstream}\` 吗？`,
      },
    };
  }

  const detail =
    textOf(args['text']) ??
    textOf(args['label']) ??
    textOf(args['app']) ??
    textOf(args['url']) ??
    textOf(args['mode']);
  const what = `${input.spec.name}${detail === undefined ? '' : ` (${detail.slice(0, 48)})`}`;
  return {
    kind: 'ask',
    reason: `Change something on the iPhone: ${what}`,
    displayReason: {
      en: `Run ${what} on your iPhone?`,
      zh: `要在这台 iPhone 上执行 ${what} 吗？`,
    },
  };
}

/**
 * Listen on `tools/pre-execute` for this plugin's tools only, and leave every
 * other tool's decision to the rest of the waterfall.
 */
export function registerApprovalGuard(
  ctx: DshContext,
  options: {
    readonly mode: ConfigApprovals;
    readonly specs: readonly ToolSpec[];
    readonly logger: Logger;
  },
): void {
  const byName = new Map(options.specs.map((spec) => [spec.name, spec]));
  ctx.on(
    'tools/pre-execute',
    async (exec: ToolExecutionView, next: () => Promise<PreToolDecision>) => {
      const spec = byName.get(exec.name);
      if (spec === undefined) return next();
      const args = recordOf(exec.arguments);
      let upstream = spec.upstream ?? exec.name;
      if (spec.resolveUpstream !== undefined) {
        // A malformed raw call is rejected by the tool body; approval must not throw.
        try {
          upstream = spec.resolveUpstream(args);
        } catch {
          upstream = spec.upstream ?? exec.name;
        }
      }
      const decision = approvalPrompt({ spec, upstream, args: exec.arguments, mode: options.mode });
      if (decision.kind === 'allow') return next();
      options.logger.debug(`approval requested for ${exec.name}: ${decision.reason}`);
      return decision;
    },
  );
}
