import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { z, ZodError } from 'zod';

import { loadConfig } from './config/env.js';
import { createStructuredLogger } from './observability/logger.js';
import { MetricsRegistry } from './observability/metrics.js';
import { verifyWebhookSignature, signWebhookPayload } from './security/hmac.js';
import { UserStore, authenticateJwt, requireRole, ROLES, signAccessToken } from './security/jwt.js';
import { CaptchaStore } from './security/captcha.js';
import { RateLimiter } from './security/rateLimiter.js';
import { transformPreviewSchema, validatePayloadSchema } from './engine/schemaValidator.js';
import { transformPayload } from './engine/transformer.js';
import { IdempotencyStore } from './engine/idempotency.js';
import { QueueEngine } from './queue/queueEngine.js';
import { RouteStore } from './routes/routeStore.js';
import { DemoMicroserviceRegistry } from './services/demoMicroservices.js';
import { createDispatcher } from './services/dispatcher.js';
import { correlationMiddleware } from './middleware/correlation.js';
import { isPrivateNetworkRequest, requirePrivateNetwork } from './middleware/privateAdmin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST_DIR = path.resolve(__dirname, '..', 'web', 'dist');

export async function createGatewayApp(overrides = {}) {
  const config = loadConfig(overrides.env ?? {});
  const logger = overrides.logger ?? createStructuredLogger({
    level: config.LOG_LEVEL,
    silent: config.NODE_ENV === 'test',
  });
  const metrics = overrides.metrics ?? new MetricsRegistry();
  const routeStore = overrides.routeStore ?? new RouteStore();
  const userStore = overrides.userStore ?? new UserStore();
  const captchaStore = overrides.captchaStore ?? new CaptchaStore();
  const demoServices = overrides.demoServices ?? new DemoMicroserviceRegistry();
  const rateLimiter =
    overrides.rateLimiter ??
    new RateLimiter({
      defaultWindowMs: config.RATE_LIMIT_WINDOW_MS,
      defaultMaxRequests: config.RATE_LIMIT_MAX_REQUESTS,
    });

  const dispatcher = createDispatcher({ demoServices });
  const queueEngine = new QueueEngine({
    driver: config.QUEUE_DRIVER,
    redisUrl: config.REDIS_URL,
    logger,
    metrics,
    processor: dispatcher,
  });
  await queueEngine.init();

  const idempotencyStore = new IdempotencyStore({
    ttlMs: config.IDEMPOTENCY_TTL_MS,
    redis: queueEngine.redis,
  });

  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginOpenerPolicy: false,
      originAgentCluster: false,
    }),
  );
  app.use(cors());
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    }),
  );
  app.use(correlationMiddleware({ logger }));

  const requireAuth = authenticateJwt({ jwtSecret: config.JWT_SECRET, metrics, logger, userStore });
  const requirePrivateAdmin = requirePrivateNetwork({
    enabled: config.ADMIN_PRIVATE_ONLY,
    logger,
    metrics,
  });
  let activeSseStreams = 0;

  function getUsersSummary() {
    const users = userStore.listUsers();
    return {
      users,
      summary: {
        totalUsers: users.length,
        onlineNow: users.filter((u) => u.online).length,
        sseStreams: activeSseStreams,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Health & Auth endpoints
  // ---------------------------------------------------------------------------
  app.get('/api/v1/health', (_req, res) => {
    const queueStats = queueEngine.getQueueStats();
    res.json({
      status: 'ok',
      service: 'enterprise-integration-gateway',
      queueDriver: queueStats.driver,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/v1/public/overview', (req, res) => {
    const queueStats = queueEngine.getQueueStats();
    const snap = metrics.snapshot();
    const publicRoutes = routeStore.list().map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      enabled: r.enabled,
      sourceSystem: r.sourceSystem,
      targetService: r.targetService,
      requireHmac: r.requireHmac,
      rateLimit: r.rateLimit,
      samplePayload: r.samplePayload ?? {},
    }));
    res.json({
      status: 'ok',
      service: 'GatewayShield Enterprise Integration & API Gateway',
      queueDriver: queueStats.driver,
      isPrivateNetwork: !config.ADMIN_PRIVATE_ONLY || isPrivateNetworkRequest(req),
      uptimeSeconds: Math.floor(process.uptime()),
      stats: {
        webhooksIngested: snap.counters.webhooksIngested,
        jobsDelivered: snap.counters.jobsDelivered,
        activeRoutes: publicRoutes.filter((r) => r.enabled).length,
      },
      routes: publicRoutes,
    });
  });

  // Public Authenticated Webhook Sandbox (restricted to local:// demo routes)
  app.post('/api/v1/public/sandbox/send', requireAuth, async (req, res, next) => {
    try {
      const routeId = req.body?.routeId;
      const route = routeStore.get(routeId);
      if (!route || !route.enabled) {
        return res.status(404).json({ error: 'RouteNotFound', message: 'Route not found or disabled' });
      }
      if (!route.targetUrl.startsWith('local://')) {
        return res.status(403).json({ error: 'Forbidden', message: 'Public sandbox only dispatches to local demo services' });
      }

      const payload = req.body?.payload ?? route.samplePayload ?? {};
      const validation = validatePayloadSchema(route.schema, payload);
      if (!validation.valid) {
        metrics.increment('webhooksRejectedSchema', 1, routeId);
        return res.status(422).json({
          error: 'SchemaValidationFailed',
          message: 'Payload failed Ajv JSON Schema validation',
          details: validation.errors,
          correlationId: req.correlationId,
        });
      }

      const idempotencyKey = req.body?.idempotencyKey ? String(req.body.idempotencyKey).trim() : null;
      const eventId = `evt_${crypto.randomUUID()}`;
      if (idempotencyKey) {
        const lock = await idempotencyStore.acquire(routeId, idempotencyKey, eventId);
        if (!lock.acquired) {
          metrics.increment('webhooksDeduplicated', 1, routeId);
          return res.status(200).json({
            accepted: true,
            deduplicated: true,
            routeId,
            idempotencyKey,
            eventId: lock.existing?.eventId ?? null,
            correlationId: req.correlationId,
          });
        }
      }

      const normalizedPayload = validation.data ?? payload;
      const transformedPayload = transformPayload(route.mapping, normalizedPayload, {
        correlationId: req.correlationId,
        routeId,
        eventId,
        sourceSystem: route.sourceSystem,
      });

      metrics.increment('webhooksIngested', 1, routeId);
      const queuedEvent = await queueEngine.enqueue({
        eventId,
        routeId,
        correlationId: req.correlationId,
        idempotencyKey,
        sourceSystem: `${route.sourceSystem} (public-sandbox:${req.user.email})`,
        targetService: route.targetService,
        targetUrl: route.targetUrl,
        httpMethod: route.httpMethod,
        routeHeaders: route.headers,
        retryPolicy: route.retryPolicy,
        rawPayload: normalizedPayload,
        transformedPayload,
        createdAt: new Date().toISOString(),
      });

      if (idempotencyKey) {
        await idempotencyStore.complete(routeId, idempotencyKey, {
          eventId,
          status: 'accepted',
          correlationId: req.correlationId,
        });
      }

      return res.status(202).json({
        accepted: true,
        deduplicated: false,
        eventId: queuedEvent.eventId,
        routeId,
        correlationId: req.correlationId,
        status: queuedEvent.status,
        transformedPayload,
      });
    } catch (err) {
      return next(err);
    }
  });

  const registerSchema = z.object({
    name: z.string().trim().min(2).max(80),
    email: z.string().trim().email(),
    password: z.string().min(8).max(128),
    captchaId: z.string().min(4),
    captchaCode: z.string().trim().min(4).max(12),
  });

  const adminCaptchaLoginSchema = z.object({
    email: z.string().trim().email(),
    password: z.string().min(1),
    captchaId: z.string().min(4),
    captchaCode: z.string().trim().min(4).max(12),
  });

  app.get('/api/v1/auth/captcha', (req, res) => {
    const scope = req.query?.scope === 'admin' ? 'admin' : 'public';
    const challenge = captchaStore.createChallenge(scope);
    res.json({
      captchaId: challenge.captchaId,
      scope: challenge.scope,
      svg: challenge.svg,
      expiresInSeconds: challenge.expiresInSeconds,
    });
  });

  app.post('/api/v1/auth/register', (req, res, next) => {
    try {
      const parsed = registerSchema.parse(req.body ?? {});
      const captchaCheck = captchaStore.verifyChallenge(parsed.captchaId, parsed.captchaCode, 'public');
      if (!captchaCheck.valid) {
        return res.status(captchaCheck.statusCode).json({
          error: captchaCheck.error,
          message: captchaCheck.message,
          correlationId: req.correlationId,
        });
      }

      const user = userStore.registerViewer(parsed);
      const token = signAccessToken(user, config.JWT_SECRET, config.JWT_EXPIRES_IN);
      logger.info({ correlationId: req.correlationId, userEmail: user.email }, 'Verified CAPTCHA and registered public viewer account');
      return res.status(201).json({ token, user });
    } catch (err) {
      return next(err);
    }
  });

  // Admin/Operator Login with Scoped CAPTCHA Verification (/admin portal - private host only when enabled)
  app.post('/api/v1/auth/admin/login', requirePrivateAdmin, (req, res, next) => {
    try {
      const parsed = adminCaptchaLoginSchema.parse(req.body ?? {});
      const captchaCheck = captchaStore.verifyChallenge(parsed.captchaId, parsed.captchaCode, 'admin');
      if (!captchaCheck.valid) {
        metrics.increment('authFailures');
        return res.status(captchaCheck.statusCode).json({
          error: captchaCheck.error,
          message: captchaCheck.message,
          correlationId: req.correlationId,
        });
      }

      const user = userStore.authenticate(parsed.email, parsed.password);
      if (!user) {
        metrics.increment('authFailures');
        return res.status(401).json({
          error: 'InvalidCredentials',
          message: 'Invalid admin email or password',
          correlationId: req.correlationId,
        });
      }
      if (user.role !== ROLES.ADMIN && user.role !== ROLES.OPERATOR) {
        metrics.increment('authFailures');
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Admin portal login requires an admin or operator account',
          correlationId: req.correlationId,
        });
      }

      const token = signAccessToken(user, config.JWT_SECRET, config.JWT_EXPIRES_IN);
      logger.info({ correlationId: req.correlationId, userEmail: user.email, role: user.role }, 'Verified Admin CAPTCHA and issued JWT session');
      return res.json({ token, user });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/v1/auth/login', (req, res) => {
    const { email, password } = req.body ?? {};
    const user = userStore.authenticate(email, password);
    if (!user) {
      metrics.increment('authFailures');
      return res.status(401).json({
        error: 'InvalidCredentials',
        message: 'Invalid email or password',
        correlationId: req.correlationId,
      });
    }
    const token = signAccessToken(user, config.JWT_SECRET, config.JWT_EXPIRES_IN);
    return res.json({
      token,
      user,
    });
  });

  // Convenience demo role switcher for non-production portal sessions
  app.post('/api/v1/auth/demo', (req, res) => {
    if (config.NODE_ENV === 'production') {
      return res.status(403).json({ error: 'Forbidden', message: 'Demo login disabled in production' });
    }
    const requestedRole = req.body?.role ?? ROLES.ADMIN;
    const user = userStore.findByRole(requestedRole);
    if (!user) {
      return res.status(400).json({ error: 'BadRequest', message: `Unknown role '${requestedRole}'` });
    }
    const token = signAccessToken(user, config.JWT_SECRET, config.JWT_EXPIRES_IN);
    return res.json({
      token,
      user,
    });
  });

  app.get('/api/v1/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  // ---------------------------------------------------------------------------
  // Webhook Ingestion Pipeline
  // ---------------------------------------------------------------------------
  const webhookRateLimit = rateLimiter.middleware({
    keyGenerator: (req) => {
      const clientKey = req.headers['x-client-id'] || req.ip || 'anonymous';
      return `route:${req.params.routeId}:${clientKey}`;
    },
    getLimits: (req) => {
      const route = routeStore.get(req.params.routeId);
      return route?.rateLimit ?? {};
    },
    metrics,
    logger,
  });

  app.post('/api/v1/webhooks/:routeId', webhookRateLimit, async (req, res, next) => {
    try {
      const { routeId } = req.params;
      const route = routeStore.get(routeId);

      if (!route) {
        return res.status(404).json({
          error: 'RouteNotFound',
          message: `Integration route '${routeId}' does not exist`,
          correlationId: req.correlationId,
        });
      }

      if (!route.enabled) {
        return res.status(503).json({
          error: 'RouteDisabled',
          message: `Integration route '${routeId}' is currently disabled`,
          correlationId: req.correlationId,
        });
      }

      // 1. HMAC-SHA256 Webhook Signature Verification
      const signatureHeader =
        req.headers['x-hub-signature-256'] || req.headers['x-webhook-signature'] || null;
      const timestampHeader = req.headers['x-webhook-timestamp'] ?? null;

      if (route.requireHmac || (route.hmacSecret && signatureHeader)) {
        const verification = verifyWebhookSignature({
          rawBody: req.rawBody ?? JSON.stringify(req.body ?? {}),
          signatureHeader,
          secret: route.hmacSecret,
          timestampHeader,
          toleranceSeconds: config.HMAC_TOLERANCE_SECONDS,
        });

        if (!verification.valid) {
          metrics.increment('webhooksRejectedHmac', 1, routeId);
          metrics.recordTimelinePoint('rejected');
          logger.warn(
            { correlationId: req.correlationId, routeId, reason: verification.reason },
            'Webhook rejected due to HMAC verification failure',
          );
          return res.status(401).json({
            error: 'InvalidSignature',
            message: verification.reason,
            correlationId: req.correlationId,
          });
        }
      }

      // 2. Strict Runtime Schema Validation (Ajv)
      const payload = req.body ?? {};
      const validation = validatePayloadSchema(route.schema, payload);
      if (!validation.valid) {
        metrics.increment('webhooksRejectedSchema', 1, routeId);
        metrics.recordTimelinePoint('rejected');
        logger.warn(
          { correlationId: req.correlationId, routeId, errors: validation.errors },
          'Webhook payload failed JSON Schema validation',
        );
        return res.status(422).json({
          error: 'SchemaValidationFailed',
          message: 'Incoming webhook payload failed schema validation',
          details: validation.errors,
          correlationId: req.correlationId,
        });
      }

      // 3. Idempotency Key Deduplication
      const idemHeaderName = (route.idempotencyHeader || 'x-idempotency-key').toLowerCase();
      const idempotencyKey = req.headers[idemHeaderName]
        ? String(req.headers[idemHeaderName]).trim()
        : null;

      const eventId = `evt_${crypto.randomUUID()}`;
      if (idempotencyKey) {
        const lock = await idempotencyStore.acquire(routeId, idempotencyKey, eventId);
        if (!lock.acquired) {
          metrics.increment('webhooksDeduplicated', 1, routeId);
          logger.info(
            { correlationId: req.correlationId, routeId, idempotencyKey, existingEventId: lock.existing?.eventId },
            'Duplicate webhook suppressed by idempotency key',
          );
          return res.status(200).json({
            accepted: true,
            deduplicated: true,
            routeId,
            idempotencyKey,
            eventId: lock.existing?.eventId ?? null,
            status: lock.existing?.status ?? 'processing',
            correlationId: req.correlationId,
          });
        }
      }

      // 4. Dynamic JSON-to-JSON Payload Transformation
      const normalizedPayload = validation.data ?? payload;
      const transformedPayload = transformPayload(route.mapping, normalizedPayload, {
        correlationId: req.correlationId,
        routeId,
        eventId,
        sourceSystem: route.sourceSystem,
      });

      metrics.increment('webhooksIngested', 1, routeId);

      // 5. Enqueue to Retry & Routing Engine
      const queuedEvent = await queueEngine.enqueue({
        eventId,
        routeId,
        correlationId: req.correlationId,
        idempotencyKey,
        sourceSystem: route.sourceSystem,
        targetService: route.targetService,
        targetUrl: route.targetUrl,
        httpMethod: route.httpMethod,
        routeHeaders: route.headers,
        retryPolicy: route.retryPolicy,
        rawPayload: normalizedPayload,
        transformedPayload,
        createdAt: new Date().toISOString(),
      });

      if (idempotencyKey) {
        await idempotencyStore.complete(routeId, idempotencyKey, {
          eventId,
          status: 'accepted',
          correlationId: req.correlationId,
        });
      }

      return res.status(202).json({
        accepted: true,
        deduplicated: false,
        eventId: queuedEvent.eventId,
        routeId,
        correlationId: req.correlationId,
        status: queuedEvent.status,
        transformedPayload,
      });
    } catch (err) {
      return next(err);
    }
  });

  // ---------------------------------------------------------------------------
  // Observability, Events & DLQ Portal Endpoints (JWT + RBAC protected)
  // ---------------------------------------------------------------------------
  app.get('/api/v1/metrics', requireAuth, requireRole(ROLES.VIEWER, ROLES.OPERATOR, ROLES.ADMIN), (_req, res) => {
    const { summary } = getUsersSummary();
    res.json({
      metrics: metrics.snapshot(),
      queue: queueEngine.getQueueStats(),
      rateLimiter: rateLimiter.getStats(),
      microservices: demoServices.list(),
      usersSummary: summary,
    });
  });

  app.get('/api/v1/admin/users', requirePrivateAdmin, requireAuth, requireRole(ROLES.OPERATOR, ROLES.ADMIN), (_req, res) => {
    res.json(getUsersSummary());
  });

  app.get('/api/v1/events', requireAuth, requireRole(ROLES.VIEWER, ROLES.OPERATOR, ROLES.ADMIN), (req, res) => {
    const { routeId, status, correlationId, limit } = req.query;
    const events = queueEngine.listEvents({
      routeId: routeId || undefined,
      status: status || undefined,
      correlationId: correlationId || undefined,
      limit: limit ? Number(limit) : 100,
    });
    res.json({ events });
  });

  app.get('/api/v1/events/:eventId', requireAuth, requireRole(ROLES.VIEWER, ROLES.OPERATOR, ROLES.ADMIN), (req, res) => {
    const event = queueEngine.getEvent(req.params.eventId);
    if (!event) {
      return res.status(404).json({ error: 'NotFound', message: 'Event not found' });
    }
    return res.json({ event });
  });

  app.get('/api/v1/dlq', requireAuth, requireRole(ROLES.VIEWER, ROLES.OPERATOR, ROLES.ADMIN), (req, res) => {
    const { routeId, limit } = req.query;
    const items = queueEngine.listDlq({
      routeId: routeId || undefined,
      limit: limit ? Number(limit) : 100,
    });
    res.json({ items });
  });

  app.post('/api/v1/dlq/:eventId/replay', requirePrivateAdmin, requireAuth, requireRole(ROLES.OPERATOR, ROLES.ADMIN), async (req, res, next) => {
    try {
      const overridePayload = req.body?.overridePayload ?? null;
      const replayed = await queueEngine.replayDlqEvent(req.params.eventId, {
        overridePayload,
        actor: req.user.email,
      });
      if (!replayed) {
        return res.status(404).json({ error: 'NotFound', message: 'DLQ item not found' });
      }
      return res.json({ replayed: true, event: replayed });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/v1/dlq/replay-all', requirePrivateAdmin, requireAuth, requireRole(ROLES.OPERATOR, ROLES.ADMIN), async (req, res, next) => {
    try {
      const routeId = req.body?.routeId ?? null;
      const replayedIds = await queueEngine.replayAllDlq({
        routeId,
        actor: req.user.email,
      });
      return res.json({ replayedCount: replayedIds.length, eventIds: replayedIds });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/v1/dlq/:eventId/resolve', requirePrivateAdmin, requireAuth, requireRole(ROLES.OPERATOR, ROLES.ADMIN), (req, res) => {
    const result = queueEngine.resolveDlqEvent(req.params.eventId, {
      actor: req.user.email,
      note: req.body?.note || 'Manually resolved via portal',
    });
    if (!result) {
      return res.status(404).json({ error: 'NotFound', message: 'DLQ item not found' });
    }
    return res.json(result);
  });

  app.get('/api/v1/logs', requireAuth, requireRole(ROLES.VIEWER, ROLES.OPERATOR, ROLES.ADMIN), (req, res) => {
    const { correlationId, level, routeId, search, limit } = req.query;
    const logs = logger.store.query({
      correlationId: correlationId || undefined,
      level: level || undefined,
      routeId: routeId || undefined,
      search: search || undefined,
      limit: limit ? Number(limit) : 150,
    });
    res.json({ logs });
  });

  app.get('/api/v1/idempotency', requireAuth, requireRole(ROLES.VIEWER, ROLES.OPERATOR, ROLES.ADMIN), async (req, res, next) => {
    try {
      const keys = await idempotencyStore.list(100);
      res.json({ keys });
    } catch (err) {
      next(err);
    }
  });

  // Live SSE Stream for real-time portal updates
  app.get('/api/v1/stream', requireAuth, requireRole(ROLES.VIEWER, ROLES.OPERATOR, ROLES.ADMIN), (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (type, data) => {
      res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const onEvent = (evt) => sendEvent('event', evt);
    const onDlq = (item) => sendEvent('dlq', item);
    const onLog = (entry) => sendEvent('log', entry);

    queueEngine.on('event', onEvent);
    queueEngine.on('dlq', onDlq);
    logger.store.on('log', onLog);

    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 15_000);

    activeSseStreams += 1;
    req.on('close', () => {
      activeSseStreams = Math.max(0, activeSseStreams - 1);
      clearInterval(heartbeat);
      queueEngine.off('event', onEvent);
      queueEngine.off('dlq', onDlq);
      logger.store.off('log', onLog);
    });
  });

  // ---------------------------------------------------------------------------
  // Routes, Mapping Studio & Microservice Simulator Endpoints
  // ---------------------------------------------------------------------------
  app.get('/api/v1/routes', requireAuth, requireRole(ROLES.VIEWER, ROLES.OPERATOR, ROLES.ADMIN), (_req, res) => {
    res.json({ routes: routeStore.list() });
  });

  app.post('/api/v1/routes', requirePrivateAdmin, requireAuth, requireRole(ROLES.ADMIN), (req, res, next) => {
    try {
      const created = routeStore.create(req.body);
      logger.info({ correlationId: req.correlationId, routeId: created.id, actor: req.user.email }, 'Created integration route');
      res.status(201).json({ route: created });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/v1/routes/:routeId', requirePrivateAdmin, requireAuth, requireRole(ROLES.ADMIN), (req, res, next) => {
    try {
      const updated = routeStore.update(req.params.routeId, req.body);
      if (!updated) {
        return res.status(404).json({ error: 'NotFound', message: 'Route not found' });
      }
      logger.info({ correlationId: req.correlationId, routeId: updated.id, actor: req.user.email }, 'Updated integration route');
      return res.json({ route: updated });
    } catch (err) {
      return next(err);
    }
  });

  app.delete('/api/v1/routes/:routeId', requirePrivateAdmin, requireAuth, requireRole(ROLES.ADMIN), (req, res) => {
    const deleted = routeStore.delete(req.params.routeId);
    if (!deleted) {
      return res.status(404).json({ error: 'NotFound', message: 'Route not found' });
    }
    logger.info({ correlationId: req.correlationId, routeId: req.params.routeId, actor: req.user.email }, 'Deleted integration route');
    return res.json({ deleted: true, routeId: req.params.routeId });
  });

  app.post('/api/v1/transform/preview', requireAuth, requireRole(ROLES.OPERATOR, ROLES.ADMIN), (req, res, next) => {
    try {
      const parsed = transformPreviewSchema.parse(req.body);
      const validation = parsed.schema ? validatePayloadSchema(parsed.schema, parsed.payload) : { valid: true, errors: [] };
      const output = transformPayload(parsed.mapping, validation.data ?? parsed.payload, {
        correlationId: req.correlationId,
        routeId: 'preview',
      });
      res.json({
        schemaValid: validation.valid,
        schemaErrors: validation.errors,
        transformedPayload: output,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/routes/:routeId/simulate', requireAuth, requireRole(ROLES.OPERATOR, ROLES.ADMIN), async (req, res, next) => {
    try {
      const route = routeStore.get(req.params.routeId);
      if (!route) {
        return res.status(404).json({ error: 'NotFound', message: 'Route not found' });
      }

      const payload = req.body?.payload ?? route.samplePayload ?? {};
      const rawBody = JSON.stringify(payload);
      const headers = {
        'content-type': 'application/json',
        'x-correlation-id': req.body?.correlationId || `sim_${crypto.randomUUID()}`,
      };
      if (req.body?.idempotencyKey) {
        headers[route.idempotencyHeader || 'x-idempotency-key'] = req.body.idempotencyKey;
      }
      if (route.hmacSecret && req.body?.signWithHmac !== false) {
        const ts = String(Math.floor(Date.now() / 1000));
        headers['x-webhook-timestamp'] = ts;
        headers['x-hub-signature-256'] = signWebhookPayload(rawBody, route.hmacSecret, { timestamp: ts });
      }

      // Forward internally over HTTP to the app's own webhook endpoint via loopback address when listening,
      // or evaluate directly via local fetch if server address is known.
      const port = req.socket?.localPort;
      if (port) {
        const connectHost =
          !config.HOST || config.HOST === '0.0.0.0' || config.HOST === '::'
            ? '127.0.0.1'
            : config.HOST;
        const resp = await fetch(`http://${connectHost}:${port}/api/v1/webhooks/${route.id}`, {
          method: 'POST',
          headers,
          body: rawBody,
        });
        const body = await resp.json();
        return res.status(resp.status).json(body);
      }

      return res.status(400).json({ error: 'SimulatorUnavailable', message: 'Server port unavailable' });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/v1/microservices', requireAuth, requireRole(ROLES.VIEWER, ROLES.OPERATOR, ROLES.ADMIN), (_req, res) => {
    res.json({ services: demoServices.list() });
  });

  app.patch('/api/v1/microservices/:name', requirePrivateAdmin, requireAuth, requireRole(ROLES.OPERATOR, ROLES.ADMIN), (req, res) => {
    const updated = demoServices.configure(req.params.name, req.body ?? {});
    logger.info(
      { correlationId: req.correlationId, service: req.params.name, mode: updated.mode, actor: req.user.email },
      `Configured downstream microservice '${req.params.name}'`,
    );
    res.json({ service: updated });
  });

  // ---------------------------------------------------------------------------
  // Static React Portal (built assets) + Error Handler
  // ---------------------------------------------------------------------------
  if (fs.existsSync(WEB_DIST_DIR)) {
    app.use(express.static(WEB_DIST_DIR));
    app.get(['/admin', '/admin/*'], requirePrivateAdmin, (_req, res) => {
      return res.sendFile(path.join(WEB_DIST_DIR, 'index.html'));
    });
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      return res.sendFile(path.join(WEB_DIST_DIR, 'index.html'));
    });
  }

  app.use((err, req, res, _next) => {
    if (err instanceof ZodError) {
      return res.status(400).json({
        error: 'ValidationError',
        message: 'Invalid request configuration',
        details: err.errors,
        correlationId: req.correlationId,
      });
    }
    const status = err.statusCode ?? 500;
    logger.error({ correlationId: req.correlationId, err: err.message }, 'Unhandled gateway error');
    return res.status(status).json({
      error: err.name || 'InternalServerError',
      message: err.message,
      correlationId: req.correlationId,
    });
  });

  return {
    app,
    config,
    context: {
      logger,
      metrics,
      routeStore,
      demoServices,
      rateLimiter,
      idempotencyStore,
      queueEngine,
    },
    async close() {
      await queueEngine.close();
    },
  };
}
