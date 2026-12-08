import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { z } from 'zod';

const ajv = new Ajv({
  allErrors: true,
  strict: false,
  coerceTypes: false,
  useDefaults: true,
});
addFormats(ajv);

const compiledCache = new Map();

/**
 * Validates an incoming payload against a JSON Schema (Draft-07 / 2020-12 compatible) using Ajv.
 */
export function validatePayloadSchema(schema, payload) {
  if (!schema || Object.keys(schema).length === 0) {
    return { valid: true, errors: [] };
  }

  const cacheKey = JSON.stringify(schema);
  let validate = compiledCache.get(cacheKey);
  if (!validate) {
    try {
      validate = ajv.compile(schema);
      if (compiledCache.size > 200) {
        const firstKey = compiledCache.keys().next().value;
        compiledCache.delete(firstKey);
      }
      compiledCache.set(cacheKey, validate);
    } catch (err) {
      return {
        valid: false,
        errors: [
          {
            path: '$schema',
            keyword: 'compile',
            message: `Invalid JSON Schema definition: ${err.message}`,
          },
        ],
      };
    }
  }

  const cloned = structuredClone(payload);
  const valid = validate(cloned);
  if (valid) {
    return { valid: true, data: cloned, errors: [] };
  }

  const errors = (validate.errors ?? []).map((err) => ({
    path: err.instancePath || '/',
    keyword: err.keyword,
    message: err.message,
    params: err.params,
  }));

  return { valid: false, errors };
}

/**
 * Validates whether a candidate JSON Schema itself compiles cleanly in Ajv.
 */
export function assertValidJsonSchema(schema) {
  if (!schema) return;
  ajv.compile(schema);
}

/**
 * Zod schemas for Gateway Route & API payload validation.
 */
export const retryPolicySchema = z.object({
  maxAttempts: z.coerce.number().int().min(1).max(10).default(4),
  baseDelayMs: z.coerce.number().int().min(10).max(60_000).default(250),
  backoffFactor: z.coerce.number().min(1).max(5).default(2),
  maxDelayMs: z.coerce.number().int().min(50).max(300_000).default(30_000),
  jitter: z.boolean().default(false),
});

export const rateLimitConfigSchema = z.object({
  windowMs: z.coerce.number().int().min(1000).default(60_000),
  maxRequests: z.coerce.number().int().min(1).default(100),
});

export const routeDefinitionSchema = z.object({
  id: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-_]*$/, 'Route id must be lowercase alphanumeric with dashes/underscores'),
  name: z.string().min(2).max(120),
  description: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  sourceSystem: z.string().min(1).max(80).default('external-webhook'),
  targetService: z.string().min(1).max(80),
  targetUrl: z.string().min(1),
  httpMethod: z.enum(['POST', 'PUT', 'PATCH']).default('POST'),
  hmacSecret: z.string().nullable().optional(),
  requireHmac: z.boolean().default(false),
  idempotencyHeader: z.string().default('x-idempotency-key'),
  schema: z.record(z.any()).default({}),
  mapping: z.record(z.any()).default({}),
  retryPolicy: retryPolicySchema.default({}),
  rateLimit: rateLimitConfigSchema.default({}),
  headers: z.record(z.string()).default({}),
});

export const routeUpdateSchema = routeDefinitionSchema.partial().omit({ id: true });

export const transformPreviewSchema = z.object({
  mapping: z.record(z.any()),
  payload: z.record(z.any()),
  schema: z.record(z.any()).optional(),
});
