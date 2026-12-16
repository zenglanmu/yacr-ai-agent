// Small JSON-schema and argument-validation helpers for agent tools.
//
// Paste-free, erasable TypeScript only: schemas are plain objects so they can be
// handed straight to pi-ai and serialized into the conversation, and validators
// give the model a named, precise error instead of a silent coercion.

import type { JsonSchema } from '../types.ts';

export function objectSchema(
  properties: Readonly<Record<string, JsonSchema>>,
  required: readonly string[] = [],
): JsonSchema {
  return {
    type: 'object',
    properties: { ...properties },
    ...(required.length === 0 ? {} : { required: [...required] }),
    additionalProperties: false,
  };
}

export function stringSchema(description: string, options: { enum?: readonly string[]; minLength?: number; maxLength?: number } = {}): JsonSchema {
  return {
    type: 'string',
    description,
    ...(options.enum ? { enum: [...options.enum] } : {}),
    ...(options.minLength !== undefined ? { minLength: options.minLength } : {}),
    ...(options.maxLength !== undefined ? { maxLength: options.maxLength } : {}),
  };
}

export function numberSchema(description: string, options: { minimum?: number; exclusiveMinimum?: number; maximum?: number } = {}): JsonSchema {
  return {
    type: 'number',
    description,
    ...(options.minimum !== undefined ? { minimum: options.minimum } : {}),
    ...(options.exclusiveMinimum !== undefined ? { exclusiveMinimum: options.exclusiveMinimum } : {}),
    ...(options.maximum !== undefined ? { maximum: options.maximum } : {}),
  };
}

export function integerSchema(description: string, options: { minimum?: number } = {}): JsonSchema {
  return {
    type: 'integer',
    description,
    ...(options.minimum !== undefined ? { minimum: options.minimum } : {}),
  };
}

export function booleanSchema(description: string): JsonSchema {
  return { type: 'boolean', description };
}

export function arraySchema(items: JsonSchema, description: string, options: { minItems?: number; maxItems?: number } = {}): JsonSchema {
  return {
    type: 'array',
    description,
    items,
    ...(options.minItems !== undefined ? { minItems: options.minItems } : {}),
    ...(options.maxItems !== undefined ? { maxItems: options.maxItems } : {}),
  };
}

export function point2Schema(description: string): JsonSchema {
  return {
    type: 'array',
    description,
    items: { type: 'number' },
    minItems: 2,
    maxItems: 2,
  };
}

export function point3Schema(description: string): JsonSchema {
  return {
    type: 'array',
    description,
    items: { type: 'number' },
    minItems: 3,
    maxItems: 3,
  };
}

export function point2ListSchema(description: string, minItems = 2): JsonSchema {
  return {
    type: 'array',
    description,
    items: point2Schema('A 2D world point [x, y].'),
    minItems,
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function argsObject(value: unknown): Record<string, unknown> {
  const raw = record(value);
  if (raw === null) throw new Error('agent.invalid_args: expected an object');
  return raw;
}

export function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`agent.invalid_args: ${key} must be a non-empty string`);
  }
  return value;
}

export function optionalString(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error(`agent.invalid_args: ${key} must be a string`);
  return value;
}

export function requireNumber(args: Record<string, unknown>, key: string, options: { positive?: boolean; nonNegative?: boolean } = {}): number {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`agent.invalid_args: ${key} must be a finite number`);
  }
  if (options.positive && value <= 0) {
    throw new Error(`agent.invalid_args: ${key} must be > 0`);
  }
  if (options.nonNegative && value < 0) {
    throw new Error(`agent.invalid_args: ${key} must be >= 0`);
  }
  return value;
}

export function optionalNumber(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = args[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`agent.invalid_args: ${key} must be a finite number`);
  }
  return value;
}

export function optionalBoolean(args: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = args[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw new Error(`agent.invalid_args: ${key} must be a boolean`);
  return value;
}

export function requirePoint2(args: Record<string, unknown>, key: string): readonly [number, number] {
  const value = args[key];
  if (!Array.isArray(value) || value.length !== 2
    || typeof value[0] !== 'number' || typeof value[1] !== 'number'
    || !Number.isFinite(value[0]) || !Number.isFinite(value[1])) {
    throw new Error(`agent.invalid_args: ${key} must be [x, y]`);
  }
  return [value[0], value[1]];
}

export function requirePoint2List(
  args: Record<string, unknown>,
  key: string,
  minItems = 2,
): readonly (readonly [number, number])[] {
  const value = args[key];
  if (!Array.isArray(value) || value.length < minItems) {
    throw new Error(`agent.invalid_args: ${key} must contain at least ${minItems} [x, y] points`);
  }
  return value.map((item, index) => {
    if (!Array.isArray(item) || item.length !== 2
      || typeof item[0] !== 'number' || typeof item[1] !== 'number'
      || !Number.isFinite(item[0]) || !Number.isFinite(item[1])) {
      throw new Error(`agent.invalid_args: ${key}[${index}] must be [x, y]`);
    }
    return [item[0], item[1]] as const;
  });
}

export function requireIdList(args: Record<string, unknown>, key = 'ids'): readonly number[] {
  const value = args[key];
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`agent.invalid_args: ${key} must be a non-empty array of entity ids`);
  }
  const ids: number[] = [];
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item < 0) {
      throw new Error(`agent.invalid_args: ${key}[${index}] must be a non-negative integer entity id`);
    }
    if (!ids.includes(item)) ids.push(item);
  }
  return ids;
}

/** Normalize a point list to 3D with z = 0. */
export function withZ(point: readonly [number, number], z = 0): readonly [number, number, number] {
  return [point[0], point[1], z];
}

/** Safe JSON stringify for tool results (no undefined/functions). */
export function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}
