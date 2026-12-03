import { describe, expect, it } from 'vitest';
import { paramsToSchema } from './params.js';
import type { ParamNode } from './specs.js';

describe('paramsToSchema', () => {
  it('lifts required flags onto the object schema', () => {
    const params: Record<string, ParamNode> = {
      text: { type: 'string', description: 'A text.', required: true },
      count: { type: 'integer', description: 'How many.' },
    };
    expect(paramsToSchema(params)).toEqual({
      type: 'object',
      properties: {
        text: { type: 'string', description: 'A text.' },
        count: { type: 'integer', description: 'How many.' },
      },
      required: ['text'],
    });
  });

  it('omits the required array when nothing is required', () => {
    const schema = paramsToSchema({ a: { type: 'boolean', description: 'x' } });
    expect(schema.required).toBeUndefined();
  });

  it('projects enums and array items', () => {
    const schema = paramsToSchema({
      mode: { type: 'string', description: 'm', enum: ['a', 'b'], required: true },
      at: { type: 'array', description: 'p', items: { type: 'number', description: 'n' } },
    });
    expect(schema.properties?.['mode']).toEqual({
      type: 'string',
      description: 'm',
      enum: ['a', 'b'],
    });
    expect(schema.properties?.['at']).toEqual({
      type: 'array',
      description: 'p',
      items: { type: 'number', description: 'n' },
    });
  });

  it('copies the enum so callers cannot mutate the spec', () => {
    const values = ['a', 'b'];
    const schema = paramsToSchema({ mode: { type: 'string', description: 'm', enum: values } });
    const projected = schema.properties?.['mode']?.enum ?? [];
    expect(projected).not.toBe(values);
    expect(projected).toEqual(values);
  });
});
