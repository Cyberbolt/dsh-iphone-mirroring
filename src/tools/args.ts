/**
 * Argument readers for tool bodies.
 *
 * The registry validates tool arguments against the declared JSON Schema
 * before a body runs, so these readers only enforce the rules a schema cannot
 * express: "exactly one of these", "both or neither", "these four numbers".
 */

export type Args = Record<string, unknown>;

/** A malformed call: reported to the model as an error, never sent upstream. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export function argString(args: Args, key: string): string | undefined {
  const value = args[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function requireString(args: Args, key: string): string {
  const value = argString(args, key);
  if (value === undefined)
    throw new UsageError(`\`${key}\` is required and must be a non-empty string.`);
  return value;
}

export function argNumber(args: Args, key: string): number | undefined {
  const value = args[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function argInteger(args: Args, key: string): number | undefined {
  const value = argNumber(args, key);
  return value === undefined ? undefined : Math.trunc(value);
}

export function argBoolean(args: Args, key: string): boolean | undefined {
  const value = args[key];
  return typeof value === 'boolean' ? value : undefined;
}

export function argStringArray(args: Args, key: string): string[] | undefined {
  const value = args[key];
  if (!Array.isArray(value)) return undefined;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return undefined;
    const trimmed = item.trim();
    if (trimmed === '') return undefined;
    items.push(trimmed);
  }
  return items;
}

/** Exactly `length` finite numbers, or undefined when the key is absent. */
export function argNumberTuple(args: Args, key: string, length: number): number[] | undefined {
  const value = args[key];
  if (!Array.isArray(value)) return undefined;
  const items = value.filter(
    (item): item is number => typeof item === 'number' && Number.isFinite(item),
  );
  if (items.length !== value.length || items.length !== length) {
    throw new UsageError(`\`${key}\` must be ${length} numbers, for example [x, y].`);
  }
  return items;
}

/** Copy the parameters that carry a value into an upstream argument object. */
export function compact(source: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === '') continue;
    out[key] = value;
  }
  return out;
}
