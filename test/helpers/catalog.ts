/**
 * The upstream catalogue as tests see it.
 *
 * `docs/upstream-tools.json` records what the validated engine advertises; this
 * helper lifts it back into `McpTool` shapes (permissive schemas plus the
 * read-only annotation), so tests can stub an engine whose catalogue matches
 * the baseline instead of hand-writing one per test. `without()` builds the
 * "engine is one release behind" case the preflight has to explain.
 */

import { readFileSync } from 'node:fs';
import type { McpTool } from '../../src/engine/client.js';

interface BaselineTool {
  readonly name: string;
  readonly parameters: readonly string[];
  readonly required: readonly string[];
  readonly readOnly: boolean;
}

interface Baseline {
  readonly server: { readonly version: string | null };
  readonly tools: readonly BaselineTool[];
}

export const BASELINE = JSON.parse(
  readFileSync(new URL('../../docs/upstream-tools.json', import.meta.url), 'utf8'),
) as Baseline;

/** The whole baseline catalogue, with one permissive node per parameter. */
export function catalog(): McpTool[] {
  return BASELINE.tools.map((tool) => ({
    name: tool.name,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(
        tool.parameters.map((parameter) => [parameter, { type: 'string' }]),
      ),
      ...(tool.required.length === 0 ? {} : { required: [...tool.required] }),
    },
    annotations: { readOnlyHint: tool.readOnly },
  }));
}

/**
 * A catalogue from an older engine: the named tools are missing, and the named
 * parameters are stripped from the tools that keep existing.
 */
export function without(options: {
  readonly tools?: readonly string[];
  readonly params?: Readonly<Record<string, readonly string[]>>;
}): McpTool[] {
  const removed = new Set(options.tools ?? []);
  return catalog()
    .filter((tool) => !removed.has(tool.name))
    .map((tool) => {
      const stripped = options.params?.[tool.name];
      if (stripped === undefined) return tool;
      const drop = new Set(stripped);
      const schema = tool.inputSchema as
        | { properties?: Record<string, unknown>; required?: string[] }
        | undefined;
      if (schema?.properties === undefined) return tool;
      return {
        ...tool,
        inputSchema: {
          ...schema,
          properties: Object.fromEntries(
            Object.entries(schema.properties).filter(([key]) => !drop.has(key)),
          ),
          ...(schema.required === undefined
            ? {}
            : { required: schema.required.filter((key) => !drop.has(key)) }),
        },
      };
    });
}

/** The read-only annotation the baseline records for one tool. */
export function readOnlyOf(name: string): boolean {
  return BASELINE.tools.find((tool) => tool.name === name)?.readOnly === true;
}
