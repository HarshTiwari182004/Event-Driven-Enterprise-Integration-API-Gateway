/**
 * Simulated downstream microservices with controllable fault-injection modes
 * so retry logic, exponential backoff, and DLQ recovery can be demonstrated and tested deterministically.
 */
export class DemoMicroserviceRegistry {
  constructor() {
    this.services = new Map([
      ['erp', { name: 'erp', label: 'ERP Fulfillment Service', mode: 'healthy', failRemaining: 0, delayMs: 12, statusCode: 503, deliveries: [] }],
      ['notifications', { name: 'notifications', label: 'Notification Hub', mode: 'healthy', failRemaining: 0, delayMs: 8, statusCode: 503, deliveries: [] }],
      ['inventory', { name: 'inventory', label: 'Inventory Core Service', mode: 'healthy', failRemaining: 0, delayMs: 10, statusCode: 503, deliveries: [] }],
      ['crm', { name: 'crm', label: 'CRM Lead Pipeline', mode: 'healthy', failRemaining: 0, delayMs: 10, statusCode: 503, deliveries: [] }],
    ]);
  }

  list() {
    return Array.from(this.services.values()).map((svc) => ({
      name: svc.name,
      label: svc.label,
      mode: svc.mode,
      failRemaining: svc.failRemaining,
      delayMs: svc.delayMs,
      statusCode: svc.statusCode,
      deliveryCount: svc.deliveries.length,
      recentDeliveries: svc.deliveries.slice(-5).reverse(),
    }));
  }

  configure(name, { mode, failRemaining, delayMs, statusCode } = {}) {
    let svc = this.services.get(name);
    if (!svc) {
      svc = { name, label: `${name} Service`, mode: 'healthy', failRemaining: 0, delayMs: 10, statusCode: 503, deliveries: [] };
      this.services.set(name, svc);
    }
    if (mode !== undefined) svc.mode = mode;
    if (failRemaining !== undefined) svc.failRemaining = Math.max(0, Number(failRemaining));
    if (delayMs !== undefined) svc.delayMs = Math.max(0, Number(delayMs));
    if (statusCode !== undefined) svc.statusCode = Number(statusCode);
    return {
      name: svc.name,
      label: svc.label,
      mode: svc.mode,
      failRemaining: svc.failRemaining,
      delayMs: svc.delayMs,
      statusCode: svc.statusCode,
    };
  }

  async receive(name, { payload, headers, correlationId, eventId, attemptNumber }) {
    let svc = this.services.get(name);
    if (!svc) {
      svc = { name, label: `${name} Service`, mode: 'healthy', failRemaining: 0, delayMs: 5, statusCode: 503, deliveries: [] };
      this.services.set(name, svc);
    }

    if (svc.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, svc.delayMs));
    }

    if (svc.mode === 'down') {
      const err = new Error(`Downstream service '${name}' unavailable (HTTP ${svc.statusCode})`);
      err.statusCode = svc.statusCode;
      throw err;
    }

    if (svc.mode === 'flaky' && svc.failRemaining > 0) {
      svc.failRemaining -= 1;
      const err = new Error(`Transient error from '${name}' (HTTP ${svc.statusCode}, remaining simulated failures: ${svc.failRemaining})`);
      err.statusCode = svc.statusCode;
      throw err;
    }

    const receipt = {
      receiptId: `rcpt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      service: name,
      eventId,
      correlationId,
      attemptNumber,
      receivedAt: new Date().toISOString(),
      headers,
      payload,
    };

    svc.deliveries.push(receipt);
    if (svc.deliveries.length > 100) {
      svc.deliveries.shift();
    }

    return {
      status: 200,
      body: {
        accepted: true,
        receiptId: receipt.receiptId,
        service: name,
        correlationId,
      },
    };
  }

  reset() {
    for (const svc of this.services.values()) {
      svc.mode = 'healthy';
      svc.failRemaining = 0;
      svc.deliveries = [];
    }
  }
}
