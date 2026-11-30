/**
 * Result helpers for MCP `tools/call` replies. Text blocks are joined in order
 * and image blocks are decoded once, so tools and the panel share one reading
 * of what the upstream engine returned.
 */

import type { McpCallResult } from './client.js';

export interface ResultImage {
  readonly mediaType: string;
  readonly data: Uint8Array;
}

export interface ResultPayload {
  readonly text: string;
  readonly images: readonly ResultImage[];
}

const DEFAULT_IMAGE_TYPE = 'image/png';

/** Read one upstream result into text plus images, ignoring unknown blocks. */
export function readResult(result: McpCallResult): ResultPayload {
  const texts: string[] = [];
  const images: ResultImage[] = [];
  for (const block of result.content) {
    if (typeof block !== 'object' || block === null) continue;
    const record = block as Record<string, unknown>;
    if (record['type'] === 'text' && typeof record['text'] === 'string') {
      texts.push(record['text']);
      continue;
    }
    if (record['type'] === 'image' && typeof record['data'] === 'string') {
      const mediaType =
        typeof record['mimeType'] === 'string' ? record['mimeType'] : DEFAULT_IMAGE_TYPE;
      images.push({ mediaType, data: Buffer.from(record['data'], 'base64') });
    }
  }
  return { text: texts.join('\n').trim(), images };
}

/** Human-readable description of an error, including its actionable hint. */
export function describeError(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const record = error as Record<string, unknown>;
    const message = typeof record['message'] === 'string' ? record['message'] : String(error);
    const hint = typeof record['hint'] === 'string' ? record['hint'] : undefined;
    return hint === undefined ? message : `${message} ${hint}`;
  }
  return String(error);
}
