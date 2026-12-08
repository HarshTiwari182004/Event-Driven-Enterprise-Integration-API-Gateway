import { assertValidJsonSchema, routeDefinitionSchema, routeUpdateSchema } from '../engine/schemaValidator.js';

export const SEED_ROUTES = [
  {
    id: 'order-created-erp',
    name: 'Checkout Order → ERP Fulfillment',
    description: 'Validates e-commerce checkout webhooks, normalizes customer & line-item structures, and dispatches to ERP.',
    enabled: true,
    sourceSystem: 'shopify-checkout',
    targetService: 'erp-fulfillment',
    targetUrl: 'local://erp',
    httpMethod: 'POST',
    hmacSecret: 'whsec_order_erp_enterprise_2026',
    requireHmac: true,
    idempotencyHeader: 'x-idempotency-key',
    schema: {
      type: 'object',
      required: ['orderId', 'customer', 'items', 'totalCents', 'currency'],
      additionalProperties: false,
      properties: {
        orderId: { type: 'string', minLength: 3 },
        customer: {
          type: 'object',
          required: ['id', 'email', 'fullName'],
          properties: {
            id: { type: 'string' },
            email: { type: 'string', format: 'email' },
            fullName: { type: 'string', minLength: 1 },
            tier: { type: 'string', enum: ['standard', 'vip', 'enterprise'], default: 'standard' },
          },
        },
        items: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['sku', 'qty', 'unitPriceCents'],
            properties: {
              sku: { type: 'string', minLength: 2 },
              qty: { type: 'integer', minimum: 1 },
              unitPriceCents: { type: 'integer', minimum: 0 },
            },
          },
        },
        totalCents: { type: 'integer', minimum: 0 },
        currency: { type: 'string', pattern: '^[A-Z]{3}$' },
        placedAt: { type: 'string' },
      },
    },
    mapping: {
      template: {
        erpDocumentType: { $const: 'SALES_ORDER' },
        externalOrderRef: '$orderId',
        priority: {
          $if: '$customer.tier',
          $then: { $from: 'customer.tier', $transform: 'upper' },
          $else: 'STANDARD',
        },
        buyer: {
          accountId: '$customer.id',
          contactEmail: { $from: 'customer.email', $transform: 'lower' },
          displayName: { $from: 'customer.fullName', $transform: 'trim' },
        },
        financials: {
          currency: '$currency',
          totalAmount: { $from: 'totalCents', $transform: 'centsToDollars' },
        },
        lineItems: {
          $map: {
            from: 'items',
            as: 'line',
            template: {
              materialCode: { $from: 'line.sku', $transform: 'upper' },
              quantity: '$line.qty',
              unitAmount: { $from: 'line.unitPriceCents', $transform: 'centsToDollars' },
            },
          },
        },
        gatewayTrace: {
          correlationId: '$ctx.correlationId',
          ingestedAt: { $now: true },
        },
      },
    },
    retryPolicy: {
      maxAttempts: 4,
      baseDelayMs: 250,
      backoffFactor: 2,
      maxDelayMs: 5000,
      jitter: false,
    },
    rateLimit: {
      windowMs: 60_000,
      maxRequests: 60,
    },
    headers: {
      'x-erp-tenant': 'prod-us-east',
    },
    samplePayload: {
      orderId: 'ORD-90412',
      customer: {
        id: 'CUST-441',
        email: 'Alice.Vance@AcmeCorp.COM',
        fullName: '  Alice Vance  ',
        tier: 'enterprise',
      },
      items: [
        { sku: 'srv-rack-42u', qty: 2, unitPriceCents: 125000 },
        { sku: 'pdu-smart-16a', qty: 4, unitPriceCents: 18500 },
      ],
      totalCents: 324000,
      currency: 'USD',
    },
  },
  {
    id: 'payment-failed-alerts',
    name: 'Billing Failure → Incident Notifications',
    description: 'Captures failed invoice payment events, masks sensitive metadata, and routes high-priority alerts.',
    enabled: true,
    sourceSystem: 'stripe-billing',
    targetService: 'notification-hub',
    targetUrl: 'local://notifications',
    httpMethod: 'POST',
    hmacSecret: 'whsec_billing_alerts_2026',
    requireHmac: true,
    idempotencyHeader: 'x-idempotency-key',
    schema: {
      type: 'object',
      required: ['invoiceId', 'accountId', 'amountDueCents', 'failureCode'],
      properties: {
        invoiceId: { type: 'string' },
        accountId: { type: 'string' },
        amountDueCents: { type: 'integer', minimum: 1 },
        failureCode: { type: 'string' },
        attemptCount: { type: 'integer', minimum: 1 },
      },
    },
    mapping: {
      template: {
        channel: { $const: 'ops-billing-critical' },
        severity: { $const: 'P1' },
        title: 'Payment failure on invoice {{invoiceId}} ({{failureCode}})',
        accountRef: '$accountId',
        amountDueUsd: { $from: 'amountDueCents', $transform: 'centsToDollars' },
        attempts: { $from: 'attemptCount', $default: 1 },
        correlationId: '$ctx.correlationId',
      },
    },
    retryPolicy: {
      maxAttempts: 3,
      baseDelayMs: 200,
      backoffFactor: 2,
      maxDelayMs: 3000,
      jitter: false,
    },
    rateLimit: {
      windowMs: 60_000,
      maxRequests: 40,
    },
    headers: {},
    samplePayload: {
      invoiceId: 'INV-2026-8831',
      accountId: 'ACCT-119',
      amountDueCents: 49900,
      failureCode: 'insufficient_funds',
      attemptCount: 2,
    },
  },
  {
    id: 'inventory-sync-warehouse',
    name: 'WMS Stock Delta → Inventory Service',
    description: 'Routes warehouse stock adjustments with strict SKU schema validation and exponential backoff retries.',
    enabled: true,
    sourceSystem: 'manhattan-wms',
    targetService: 'inventory-core',
    targetUrl: 'local://inventory',
    httpMethod: 'POST',
    hmacSecret: null,
    requireHmac: false,
    idempotencyHeader: 'x-idempotency-key',
    schema: {
      type: 'object',
      required: ['warehouseId', 'sku', 'delta'],
      properties: {
        warehouseId: { type: 'string', minLength: 2 },
        sku: { type: 'string', minLength: 2 },
        delta: { type: 'integer' },
        reason: { type: 'string' },
      },
    },
    mapping: {
      rules: [
        { target: 'facilityCode', source: 'warehouseId', transform: 'upper' },
        { target: 'product.sku', source: 'sku', transform: 'upper' },
        { target: 'adjustment.quantityDelta', source: 'delta', transform: 'number' },
        { target: 'adjustment.reasonCode', source: 'reason', default: 'CYCLE_COUNT', transform: 'upper' },
      ],
      includeMeta: true,
    },
    retryPolicy: {
      maxAttempts: 3,
      baseDelayMs: 120,
      backoffFactor: 2,
      maxDelayMs: 2000,
      jitter: false,
    },
    rateLimit: {
      windowMs: 60_000,
      maxRequests: 120,
    },
    headers: {},
    samplePayload: {
      warehouseId: 'dal-02',
      sku: 'gpu-h200-80g',
      delta: -3,
      reason: 'shipment_picked',
    },
  },
  {
    id: 'crm-lead-enrichment',
    name: 'Marketing Form → CRM Lead Router',
    description: 'Normalizes inbound marketing leads, hashes email for analytics, and routes to CRM service.',
    enabled: true,
    sourceSystem: 'hubspot-forms',
    targetService: 'crm-pipeline',
    targetUrl: 'local://crm',
    httpMethod: 'POST',
    hmacSecret: null,
    requireHmac: false,
    idempotencyHeader: 'x-idempotency-key',
    schema: {
      type: 'object',
      required: ['email', 'company'],
      properties: {
        firstName: { type: 'string' },
        lastName: { type: 'string' },
        email: { type: 'string', format: 'email' },
        company: { type: 'string', minLength: 1 },
        campaign: { type: 'string' },
      },
    },
    mapping: {
      template: {
        leadName: { $concat: ['$firstName', ' ', '$lastName'], $transform: 'trim' },
        emailNormalized: { $from: 'email', $transform: 'lower' },
        emailHash: { $from: 'email', $transform: 'sha256' },
        organization: '$company',
        attribution: { $coalesce: ['$campaign', 'organic'] },
        correlationId: '$ctx.correlationId',
      },
    },
    retryPolicy: {
      maxAttempts: 3,
      baseDelayMs: 150,
      backoffFactor: 2,
      maxDelayMs: 2000,
      jitter: false,
    },
    rateLimit: {
      windowMs: 60_000,
      maxRequests: 100,
    },
    headers: {},
    samplePayload: {
      firstName: 'Marcus',
      lastName: 'Chen',
      email: 'Marcus.Chen@NovaTech.io',
      company: 'NovaTech Systems',
      campaign: 'q4-enterprise-cloud',
    },
  },
];

export class RouteStore {
  constructor(initialRoutes = SEED_ROUTES) {
    this.routes = new Map();
    for (const route of initialRoutes) {
      this.routes.set(route.id, structuredClone(route));
    }
  }

  list() {
    return Array.from(this.routes.values()).map((r) => this._sanitize(r));
  }

  listRaw() {
    return Array.from(this.routes.values()).map((r) => structuredClone(r));
  }

  get(routeId) {
    const route = this.routes.get(routeId);
    return route ? structuredClone(route) : null;
  }

  getSanitized(routeId) {
    const route = this.routes.get(routeId);
    return route ? this._sanitize(route) : null;
  }

  create(input) {
    const parsed = routeDefinitionSchema.parse(input);
    if (this.routes.has(parsed.id)) {
      const err = new Error(`Route '${parsed.id}' already exists`);
      err.statusCode = 409;
      throw err;
    }
    assertValidJsonSchema(parsed.schema);
    const record = {
      ...parsed,
      samplePayload: input.samplePayload ?? {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.routes.set(record.id, record);
    return this._sanitize(record);
  }

  update(routeId, patch) {
    const existing = this.routes.get(routeId);
    if (!existing) return null;
    const parsedPatch = routeUpdateSchema.parse(patch);
    if (parsedPatch.schema) {
      assertValidJsonSchema(parsedPatch.schema);
    }
    const updated = {
      ...existing,
      ...parsedPatch,
      retryPolicy: { ...existing.retryPolicy, ...(parsedPatch.retryPolicy ?? {}) },
      rateLimit: { ...existing.rateLimit, ...(parsedPatch.rateLimit ?? {}) },
      headers: parsedPatch.headers ?? existing.headers,
      samplePayload: patch.samplePayload !== undefined ? patch.samplePayload : existing.samplePayload,
      updatedAt: new Date().toISOString(),
    };
    this.routes.set(routeId, updated);
    return this._sanitize(updated);
  }

  delete(routeId) {
    return this.routes.delete(routeId);
  }

  _sanitize(route) {
    const copy = structuredClone(route);
    copy.hasHmacSecret = Boolean(copy.hmacSecret);
    copy.hmacSecretPreview = copy.hmacSecret ? `${copy.hmacSecret.slice(0, 8)}••••••••` : null;
    return copy;
  }
}
