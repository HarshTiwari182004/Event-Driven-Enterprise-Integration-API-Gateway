import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const envSchema = z.object({
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  JWT_SECRET: z.string().min(16).default('enterprise-gateway-dev-jwt-secret-change-in-prod'),
  JWT_EXPIRES_IN: z.string().default('8h'),
  HMAC_TOLERANCE_SECONDS: z.coerce.number().int().min(0).default(300),
  QUEUE_DRIVER: z.enum(['auto', 'bullmq', 'memory']).default('auto'),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  IDEMPOTENCY_TTL_MS: z.coerce.number().int().min(1000).default(86_400_000),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).default(120),
  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  SMTP_FROM: z.string().optional().default(''),
  ADMIN_OTP_EMAIL: z.string().optional().default(''),
  ADMIN_PRIVATE_ONLY: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
});

function readDotEnv(filePath = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(filePath)) return {};
  const parsed = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    const val = line.slice(eqIndex + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    parsed[key] = val;
  }
  return parsed;
}

export function loadConfig(overrides = {}) {
  const dotEnv = overrides.NODE_ENV === 'test' ? {} : readDotEnv();
  const merged = { ...dotEnv, ...process.env, ...overrides };
  return envSchema.parse(merged);
}
