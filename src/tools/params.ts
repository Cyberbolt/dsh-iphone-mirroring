/**
 * Project the authoring parameter DSL onto the enforced JSON Schema subset the
 * tool registry accepts. Authors keep `required` on the parameter itself; the
 * wire schema lifts it into the object's `required` array.
 */

import type { JsonSchemaNode } from '../dsh/contracts.js';
import type { ParamNode } from './specs.js';

function toNode(node: Omit<ParamNode, 'required'>): JsonSchemaNode {
  return {
    type: node.type,
    description: node.description,
    ...(node.enum === undefined ? {} : { enum: [...node.enum] }),
    ...(node.items === undefined ? {} : { items: toNode(node.items) }),
    ...(node.additionalProperties === undefined
      ? {}
      : { additionalProperties: node.additionalProperties }),
  };
}

/** Object-rooted schema for one tool's parameters. */
export function paramsToSchema(params: Readonly<Record<string, ParamNode>>): JsonSchemaNode {
  const properties: Record<string, JsonSchemaNode> = {};
  const required: string[] = [];
  for (const [key, node] of Object.entries(params)) {
    const { required: isRequired, ...rest } = node;
    properties[key] = toNode(rest);
    if (isRequired === true) required.push(key);
  }
  return {
    type: 'object',
    properties,
    ...(required.length === 0 ? {} : { required }),
  };
}
