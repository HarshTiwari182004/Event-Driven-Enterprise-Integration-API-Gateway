import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createGatewayApp } from '../src/app.js';
import { signWebhookPayload } from '../src/security/hmac.js';
import { CaptchaStore } from '../src/security/captcha.js';
import { computeBackoffDelay } from '../src/queue/queueEngine.js';
import { transformPayload } from '../src/engine/transformer.js';

async function waitForCondition(fn, { timeoutMs = 4000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('Timed out waiting for async queue condition');
}

describe('Enterprise Integration & API Gateway', () => {
  let gateway;
  let adminToken;
  let operatorToken;
  let viewerToken;
  let captchaStore;

  beforeEach(async () => {
    captchaStore = new CaptchaStore();
    gateway = await createGatewayApp({
      captchaStore,
      env: {
        NODE_ENV: 'test',
        QUEUE_DRIVER: 'memory',
        LOG_LEVEL: 'silent',
        HMAC_TOLERANCE_SECONDS: '300',
      },
    });

    const [adminRes, opRes, viewRes] = await Promise.all([
      request(gateway.app).post('/api/v1/auth/login').send({
        email: 'admin@gateway.local',
        password: 'admin-gateway-password',
      }),
      request(gateway.app).post('/api/v1/auth/login').send({
        email: 'ops@gateway.local',
        password: 'ops-gateway-password',
      }),
      request(gateway.app).post('/api/v1/auth/login').send({
        email: 'viewer@gateway.local',
        password: 'viewer-gateway-password',
      }),
    ]);

    adminToken = adminRes.body.token;
    operatorToken = opRes.body.token;
    viewerToken = viewRes.body.token;
  });

  afterEach(async () => {
    await gateway.close();
  });

  it('exposes health status and propagates X-Correlation-ID across requests', async () => {
    const res = await request(gateway.app)
      .get('/api/v1/health')
      .set('X-Correlation-ID', 'corr-custom-123');

    expect(res.status).toBe(200);
    expect(res.headers['x-correlation-id']).toBe('corr-custom-123');
    expect(res.body.status).toBe('ok');
    expect(res.body.queueDriver).toBe('memory');
  });

  it('enforces HMAC-SHA256 signature verification with replay timestamp protection', async () => {
    const payload = {
      orderId: 'ORD-5001',
      customer: { id: 'C1', email: 'buyer@example.com', fullName: 'Jane Doe' },
      items: [{ sku: 'item-1', qty: 1, unitPriceCents: 1000 }],
      totalCents: 1000,
      currency: 'USD',
    };

    // Missing signature -> 401
    const missingRes = await request(gateway.app)
      .post('/api/v1/webhooks/order-created-erp')
      .send(payload);
    expect(missingRes.status).toBe(401);
    expect(missingRes.body.error).toBe('InvalidSignature');

    // Invalid signature -> 401
    const badRes = await request(gateway.app)
      .post('/api/v1/webhooks/order-created-erp')
      .set('X-Hub-Signature-256', 'sha256=' + '0'.repeat(64))
      .send(payload);
    expect(badRes.status).toBe(401);

    // Expired timestamp -> 401
    const staleTs = String(Math.floor(Date.now() / 1000) - 900);
    const raw = JSON.stringify(payload);
    const staleSig = signWebhookPayload(raw, 'whsec_order_erp_enterprise_2026', { timestamp: staleTs });
    const expiredRes = await request(gateway.app)
      .post('/api/v1/webhooks/order-created-erp')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', staleTs)
      .set('X-Hub-Signature-256', staleSig)
      .send(raw);
    expect(expiredRes.status).toBe(401);

    // Valid signature + fresh timestamp -> 202
    const freshTs = String(Math.floor(Date.now() / 1000));
    const validSig = signWebhookPayload(raw, 'whsec_order_erp_enterprise_2026', { timestamp: freshTs });
    const validRes = await request(gateway.app)
      .post('/api/v1/webhooks/order-created-erp')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', freshTs)
      .set('X-Hub-Signature-256', validSig)
      .send(raw);
    expect(validRes.status).toBe(202);
    expect(validRes.body.accepted).toBe(true);
  });

  it('validates payloads strictly with Ajv JSON Schema and returns field errors on failure', async () => {
    const invalidPayload = {
      orderId: 'X', // minLength 3 violation
      customer: { id: 'C1', email: 'not-an-email', fullName: 'Jane' },
      items: [], // minItems 1 violation
      totalCents: -5, // minimum 0 violation
      currency: 'us', // pattern ^[A-Z]{3}$ violation
    };

    const raw = JSON.stringify(invalidPayload);
    const sig = signWebhookPayload(raw, 'whsec_order_erp_enterprise_2026');

    const res = await request(gateway.app)
      .post('/api/v1/webhooks/order-created-erp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig)
      .send(raw);

    expect(res.status).toBe(422);
    expect(res.body.error).toBe('SchemaValidationFailed');
    expect(Array.isArray(res.body.details)).toBe(true);
    expect(res.body.details.length).toBeGreaterThanOrEqual(4);
  });

  it('transforms JSON payloads dynamically via templates and rule arrays', async () => {
    const payload = {
      orderId: 'ORD-777',
      customer: { id: 'CUST-7', email: 'Bob.Smith@Corp.COM', fullName: '  Bob Smith ', tier: 'vip' },
      items: [{ sku: 'abc-123', qty: 3, unitPriceCents: 2500 }],
      totalCents: 7500,
      currency: 'USD',
    };
    const raw = JSON.stringify(payload);
    const sig = signWebhookPayload(raw, 'whsec_order_erp_enterprise_2026');

    const res = await request(gateway.app)
      .post('/api/v1/webhooks/order-created-erp')
      .set('Content-Type', 'application/json')
      .set('X-Correlation-ID', 'corr-transform-777')
      .set('X-Hub-Signature-256', sig)
      .send(raw);

    expect(res.status).toBe(202);
    expect(res.body.transformedPayload).toMatchObject({
      erpDocumentType: 'SALES_ORDER',
      externalOrderRef: 'ORD-777',
      priority: 'VIP',
      buyer: {
        accountId: 'CUST-7',
        contactEmail: 'bob.smith@corp.com',
        displayName: 'Bob Smith',
      },
      financials: {
        currency: 'USD',
        totalAmount: 75,
      },
      lineItems: [{ materialCode: 'ABC-123', quantity: 3, unitAmount: 25 }],
      gatewayTrace: {
        correlationId: 'corr-transform-777',
      },
    });

    // Rule-array mapping test
    const ruleOutput = transformPayload(
      {
        rules: [
          { target: 'facilityCode', source: 'warehouseId', transform: 'upper' },
          { target: 'product.sku', source: 'sku', transform: 'upper' },
          { target: 'adjustment.reasonCode', source: 'reason', default: 'CYCLE_COUNT', transform: 'upper' },
        ],
        includeMeta: true,
      },
      { warehouseId: 'nyc-1', sku: 'ssd-4tb' },
      { correlationId: 'corr-rule-1', routeId: 'inventory-sync-warehouse' },
    );
    expect(ruleOutput.facilityCode).toBe('NYC-1');
    expect(ruleOutput.product.sku).toBe('SSD-4TB');
    expect(ruleOutput.adjustment.reasonCode).toBe('CYCLE_COUNT');
    expect(ruleOutput._gatewayMeta.correlationId).toBe('corr-rule-1');
  });

  it('prevents duplicate webhook processing using Idempotency-Key', async () => {
    const payload = { warehouseId: 'dal-01', sku: 'ram-64g', delta: 10 };

    const first = await request(gateway.app)
      .post('/api/v1/webhooks/inventory-sync-warehouse')
      .set('X-Idempotency-Key', 'idem-unique-100')
      .send(payload);

    expect(first.status).toBe(202);
    expect(first.body.deduplicated).toBe(false);

    const second = await request(gateway.app)
      .post('/api/v1/webhooks/inventory-sync-warehouse')
      .set('X-Idempotency-Key', 'idem-unique-100')
      .send(payload);

    expect(second.status).toBe(200);
    expect(second.body.deduplicated).toBe(true);
    expect(second.body.eventId).toBe(first.body.eventId);

    // Wait for async delivery and ensure only 1 delivery reached inventory service
    await waitForCondition(() => {
      const evt = gateway.context.queueEngine.getEvent(first.body.eventId);
      return evt?.status === 'delivered';
    });

    const svcs = gateway.context.demoServices.list();
    const inv = svcs.find((s) => s.name === 'inventory');
    expect(inv.deliveryCount).toBe(1);
  });

  it('retries failed deliveries with exponential backoff and recovers automatically', async () => {
    expect(computeBackoffDelay(1, { baseDelayMs: 100, backoffFactor: 2 })).toBe(100);
    expect(computeBackoffDelay(2, { baseDelayMs: 100, backoffFactor: 2 })).toBe(200);
    expect(computeBackoffDelay(3, { baseDelayMs: 100, backoffFactor: 2 })).toBe(400);

    // Fail 2 attempts, succeed on 3rd
    gateway.context.demoServices.configure('inventory', { mode: 'flaky', failRemaining: 2, delayMs: 2 });

    const res = await request(gateway.app)
      .post('/api/v1/webhooks/inventory-sync-warehouse')
      .send({ warehouseId: 'sfo-01', sku: 'nic-100g', delta: 5 });

    expect(res.status).toBe(202);
    const eventId = res.body.eventId;

    const deliveredEvent = await waitForCondition(() => {
      const evt = gateway.context.queueEngine.getEvent(eventId);
      return evt?.status === 'delivered' ? evt : null;
    });

    expect(deliveredEvent.attemptCount).toBe(3);
    expect(deliveredEvent.attempts.map((a) => a.status)).toEqual(['failed', 'failed', 'success']);
  });

  it('moves exhausted events to the Dead-Letter Queue (DLQ) and replays them after recovery', async () => {
    // Configure inventory service to fail continuously
    gateway.context.demoServices.configure('inventory', { mode: 'down', statusCode: 503, delayMs: 2 });

    // Reduce retry delays on route for fast deterministic test
    await request(gateway.app)
      .patch('/api/v1/routes/inventory-sync-warehouse')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        retryPolicy: { maxAttempts: 3, baseDelayMs: 20, backoffFactor: 2, maxDelayMs: 100, jitter: false },
      });

    const ingest = await request(gateway.app)
      .post('/api/v1/webhooks/inventory-sync-warehouse')
      .set('X-Correlation-ID', 'corr-dlq-test')
      .send({ warehouseId: 'lax-03', sku: 'psu-1200w', delta: -1 });

    const eventId = ingest.body.eventId;

    // Wait for exhaustion -> DLQ
    const dlqEntry = await waitForCondition(() => gateway.context.queueEngine.getDlqItem(eventId));
    expect(dlqEntry.attemptCount).toBe(3);
    expect(dlqEntry.reason).toContain('503');

    // Inspect DLQ via API
    const dlqList = await request(gateway.app)
      .get('/api/v1/dlq')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(dlqList.status).toBe(200);
    expect(dlqList.body.items.some((i) => i.eventId === eventId)).toBe(true);

    // Recover downstream service
    gateway.context.demoServices.configure('inventory', { mode: 'healthy', delayMs: 2 });

    // Operator replays DLQ event with payload override
    const replayRes = await request(gateway.app)
      .post(`/api/v1/dlq/${eventId}/replay`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        overridePayload: { facilityCode: 'LAX-03', product: { sku: 'PSU-1200W' }, adjustment: { quantityDelta: -2 } },
      });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.replayed).toBe(true);

    const replayedEvent = await waitForCondition(() => {
      const evt = gateway.context.queueEngine.getEvent(eventId);
      return evt?.status === 'delivered' ? evt : null;
    });
    expect(replayedEvent.replayCount).toBe(1);
    expect(replayedEvent.transformedPayload.adjustment.quantityDelta).toBe(-2);
    expect(gateway.context.queueEngine.getDlqItem(eventId)).toBeNull();
  });

  it('enforces per-route sliding-window rate limits with 429 and X-RateLimit headers', async () => {
    await request(gateway.app)
      .patch('/api/v1/routes/inventory-sync-warehouse')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rateLimit: { windowMs: 60_000, maxRequests: 2 } });

    const r1 = await request(gateway.app)
      .post('/api/v1/webhooks/inventory-sync-warehouse')
      .set('X-Client-Id', 'client-ratelimit-test')
      .send({ warehouseId: 'ord-1', sku: 'cab-1', delta: 1 });
    expect(r1.status).toBe(202);
    expect(r1.headers['x-ratelimit-limit']).toBe('2');
    expect(r1.headers['x-ratelimit-remaining']).toBe('1');

    const r2 = await request(gateway.app)
      .post('/api/v1/webhooks/inventory-sync-warehouse')
      .set('X-Client-Id', 'client-ratelimit-test')
      .send({ warehouseId: 'ord-1', sku: 'cab-2', delta: 2 });
    expect(r2.status).toBe(202);
    expect(r2.headers['x-ratelimit-remaining']).toBe('0');

    const r3 = await request(gateway.app)
      .post('/api/v1/webhooks/inventory-sync-warehouse')
      .set('X-Client-Id', 'client-ratelimit-test')
      .send({ warehouseId: 'ord-1', sku: 'cab-3', delta: 3 });
    expect(r3.status).toBe(429);
    expect(r3.body.error).toBe('TooManyRequests');
    expect(r3.headers['retry-after']).toBeDefined();
  });

  it('enforces JWT Authentication and Role-Based Access Control (viewer / operator / admin)', async () => {
    // Unauthenticated -> 401
    const unauth = await request(gateway.app).get('/api/v1/metrics');
    expect(unauth.status).toBe(401);

    // Viewer can read metrics and routes
    const viewMetrics = await request(gateway.app)
      .get('/api/v1/metrics')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(viewMetrics.status).toBe(200);

    // Viewer cannot replay DLQ or create routes -> 403
    const viewReplay = await request(gateway.app)
      .post('/api/v1/dlq/replay-all')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({});
    expect(viewReplay.status).toBe(403);

    // Operator can preview transforms, but cannot create/delete routes -> 403
    const opPreview = await request(gateway.app)
      .post('/api/v1/transform/preview')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        mapping: { template: { hello: '$name' } },
        payload: { name: 'world' },
      });
    expect(opPreview.status).toBe(200);
    expect(opPreview.body.transformedPayload).toEqual({ hello: 'world' });

    const opCreateRoute = await request(gateway.app)
      .post('/api/v1/routes')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        id: 'op-blocked-route',
        name: 'Blocked Route',
        targetService: 'erp',
        targetUrl: 'local://erp',
      });
    expect(opCreateRoute.status).toBe(403);

    // Admin can create and delete routes
    const adminCreate = await request(gateway.app)
      .post('/api/v1/routes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        id: 'admin-created-route',
        name: 'Admin Created Route',
        targetService: 'erp',
        targetUrl: 'local://erp',
      });
    expect(adminCreate.status).toBe(201);

    const adminDelete = await request(gateway.app)
      .delete('/api/v1/routes/admin-created-route')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminDelete.status).toBe(200);
  });

  it('records structured logs queryable by correlationId', async () => {
    await request(gateway.app)
      .post('/api/v1/webhooks/crm-lead-enrichment')
      .set('X-Correlation-ID', 'corr-trace-999')
      .send({
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@analytical.org',
        company: 'Analytical Engines',
      });

    const logsRes = await request(gateway.app)
      .get('/api/v1/logs?correlationId=corr-trace-999')
      .set('Authorization', `Bearer ${viewerToken}`);

    expect(logsRes.status).toBe(200);
    expect(logsRes.body.logs.length).toBeGreaterThanOrEqual(1);
    expect(logsRes.body.logs.every((l) => l.correlationId === 'corr-trace-999')).toBe(true);
  });

  it('supports route simulation, DLQ bulk replay, and manual DLQ resolution', async () => {
    // Simulating a route signs HMAC automatically and queues the sample payload
    const simRes = await request(gateway.app)
      .post('/api/v1/routes/order-created-erp/simulate')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ idempotencyKey: 'sim-idem-1' });
    expect(simRes.status).toBe(202);
    expect(simRes.body.accepted).toBe(true);

    // Force notifications service down and exhaust retries on payment-failed-alerts
    gateway.context.demoServices.configure('notifications', { mode: 'down', statusCode: 502, delayMs: 2 });
    await request(gateway.app)
      .patch('/api/v1/routes/payment-failed-alerts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ retryPolicy: { maxAttempts: 2, baseDelayMs: 15, backoffFactor: 2, maxDelayMs: 50, jitter: false } });

    const failSim = await request(gateway.app)
      .post('/api/v1/routes/payment-failed-alerts/simulate')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({});
    expect(failSim.status).toBe(202);

    const dlqItem = await waitForCondition(() => gateway.context.queueEngine.getDlqItem(failSim.body.eventId));
    expect(dlqItem.routeId).toBe('payment-failed-alerts');

    // Manual resolve removes from DLQ and marks event resolved
    const resolveRes = await request(gateway.app)
      .post(`/api/v1/dlq/${failSim.body.eventId}/resolve`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ note: 'Customer updated card manually' });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.resolved).toBe(true);
    expect(gateway.context.queueEngine.getEvent(failSim.body.eventId).status).toBe('resolved');
  });

  it('serves public portal overview and enforces CAPTCHA validation for public sign-up', async () => {
    const pub = await request(gateway.app).get('/api/v1/public/overview');
    expect(pub.status).toBe(200);
    expect(pub.body.status).toBe('ok');
    expect(pub.body.routes.length).toBeGreaterThanOrEqual(4);
    expect(pub.body.routes.every((r) => r.hmacSecret === undefined)).toBe(true);

    // Public SVG CAPTCHA endpoint returns SVG without revealing answer
    const capHttp = await request(gateway.app).get('/api/v1/auth/captcha?scope=public');
    expect(capHttp.status).toBe(200);
    expect(capHttp.body.svg).toContain('<svg');
    expect(capHttp.body._code).toBeUndefined();

    // Wrong CAPTCHA code is rejected with 400
    const badCap = await request(gateway.app)
      .post('/api/v1/auth/register')
      .send({
        name: 'Public User',
        email: 'public@example.com',
        password: 'securepassword123',
        captchaId: capHttp.body.captchaId,
        captchaCode: 'ZZZZZZ',
      });
    expect(badCap.status).toBe(400);
    expect(badCap.body.error).toBe('InvalidCaptcha');

    // Valid CAPTCHA creates viewer account even if client passes role: 'admin'
    const testChallenge = captchaStore.createChallenge('public');
    const reg = await request(gateway.app)
      .post('/api/v1/auth/register')
      .send({
        name: 'Public User',
        email: 'public@example.com',
        password: 'securepassword123',
        role: 'admin',
        captchaId: testChallenge.captchaId,
        captchaCode: testChallenge._code,
      });
    expect(reg.status).toBe(201);
    expect(reg.body.user.role).toBe('viewer');
    expect(reg.body.token).toBeDefined();

    // Duplicate registration with fresh CAPTCHA -> 409 Conflict
    const dupChallenge = captchaStore.createChallenge('public');
    const dup = await request(gateway.app)
      .post('/api/v1/auth/register')
      .send({
        name: 'Public User',
        email: 'public@example.com',
        password: 'securepassword123',
        captchaId: dupChallenge.captchaId,
        captchaCode: dupChallenge._code,
      });
    expect(dup.status).toBe(409);

    // Registered public user can read metrics (200) but cannot replay DLQ (403)
    const metricsRes = await request(gateway.app)
      .get('/api/v1/metrics')
      .set('Authorization', `Bearer ${reg.body.token}`);
    expect(metricsRes.status).toBe(200);

    const replayBlocked = await request(gateway.app)
      .post('/api/v1/dlq/replay-all')
      .set('Authorization', `Bearer ${reg.body.token}`)
      .send({});
    expect(replayBlocked.status).toBe(403);
  });

  it('enforces a scoped Admin CAPTCHA flow isolated from public CAPTCHAs', async () => {
    const pubChallenge = captchaStore.createChallenge('public');
    const admHttp = await request(gateway.app).get('/api/v1/auth/captcha?scope=admin');
    expect(admHttp.status).toBe(200);
    expect(admHttp.body.scope).toBe('admin');
    expect(admHttp.body.svg).toContain('<svg');

    // Cross-scope isolation: public CAPTCHA cannot authenticate /api/v1/auth/admin/login
    const crossScopeReject = await request(gateway.app)
      .post('/api/v1/auth/admin/login')
      .send({
        email: 'admin@gateway.local',
        password: 'admin-gateway-password',
        captchaId: pubChallenge.captchaId,
        captchaCode: pubChallenge._code,
      });
    expect(crossScopeReject.status).toBe(400);
    expect(crossScopeReject.body.error).toBe('InvalidCaptcha');

    // Viewer cannot log into /api/v1/auth/admin/login even with valid admin CAPTCHA -> 403
    const admForViewer = captchaStore.createChallenge('admin');
    const viewerBlocked = await request(gateway.app)
      .post('/api/v1/auth/admin/login')
      .send({
        email: 'viewer@gateway.local',
        password: 'viewer-gateway-password',
        captchaId: admForViewer.captchaId,
        captchaCode: admForViewer._code,
      });
    expect(viewerBlocked.status).toBe(403);

    // Valid admin CAPTCHA + credentials issues Admin JWT
    const admChallenge = captchaStore.createChallenge('admin');
    const admOk = await request(gateway.app)
      .post('/api/v1/auth/admin/login')
      .send({
        email: 'admin@gateway.local',
        password: 'admin-gateway-password',
        captchaId: admChallenge.captchaId,
        captchaCode: admChallenge._code,
      });
    expect(admOk.status).toBe(200);
    expect(admOk.body.user.role).toBe('admin');
    expect(admOk.body.token).toBeDefined();
  });

  it('tracks connected users for admin visibility and lets public users run the live sandbox', async () => {
    // Public user sends an event through the authenticated sandbox
    const sendRes = await request(gateway.app)
      .post('/api/v1/public/sandbox/send')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({
        routeId: 'crm-lead-enrichment',
        idempotencyKey: 'pub-sandbox-1',
        payload: {
          firstName: 'Grace',
          lastName: 'Hopper',
          email: 'grace@navy.mil',
          company: 'COBOL Labs',
        },
      });
    expect(sendRes.status).toBe(202);
    expect(sendRes.body.accepted).toBe(true);
    expect(sendRes.body.transformedPayload.leadName).toBe('Grace Hopper');

    // Viewer cannot access admin users list -> 403
    const viewerUsersBlocked = await request(gateway.app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(viewerUsersBlocked.status).toBe(403);

    // Admin sees connected users and active counts
    const adminUsers = await request(gateway.app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminUsers.status).toBe(200);
    expect(adminUsers.body.summary.totalUsers).toBeGreaterThanOrEqual(3);
    expect(adminUsers.body.summary.onlineNow).toBeGreaterThanOrEqual(1);
    expect(adminUsers.body.users.some((u) => u.email === 'viewer@gateway.local' && u.online)).toBe(true);
  });

  it('restricts /admin and admin APIs to private network hosts when ADMIN_PRIVATE_ONLY=true', async () => {
    const privateGateway = await createGatewayApp({
      env: {
        NODE_ENV: 'test',
        QUEUE_DRIVER: 'memory',
        LOG_LEVEL: 'silent',
        ADMIN_PRIVATE_ONLY: 'true',
      },
    });

    try {
      // Public tunnel request (simulated with CF-Ray + public Host) can access public overview
      const pubOk = await request(privateGateway.app)
        .get('/api/v1/public/overview')
        .set('Host', 'example.trycloudflare.com')
        .set('CF-Ray', 'test-ray-123');
      expect(pubOk.status).toBe(200);
      expect(pubOk.body.isPrivateNetwork).toBe(false);

      // Public tunnel request is blocked from /admin and /api/v1/admin/users -> 403
      const blockedAdminPage = await request(privateGateway.app)
        .get('/admin')
        .set('Host', 'example.trycloudflare.com')
        .set('CF-Ray', 'test-ray-123');
      expect(blockedAdminPage.status).toBe(403);

      const blockedAdminLogin = await request(privateGateway.app)
        .post('/api/v1/auth/admin/login')
        .set('Host', 'example.trycloudflare.com')
        .set('CF-Ray', 'test-ray-123')
        .send({});
      expect(blockedAdminLogin.status).toBe(403);
      expect(blockedAdminLogin.body.error).toBe('AdminPrivateAccessOnly');

      // Private host request (127.0.0.1 / 192.168.1.2 without tunnel headers) is allowed
      const loginRes = await request(privateGateway.app)
        .post('/api/v1/auth/login')
        .send({ email: 'admin@gateway.local', password: 'admin-gateway-password' });
      const privateUsersOk = await request(privateGateway.app)
        .get('/api/v1/admin/users')
        .set('Host', '192.168.1.2:4000')
        .set('Authorization', `Bearer ${loginRes.body.token}`);
      expect(privateUsersOk.status).toBe(200);
    } finally {
      await privateGateway.close();
    }
  });
});
