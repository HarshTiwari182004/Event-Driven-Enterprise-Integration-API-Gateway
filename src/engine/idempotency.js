/**
 * Idempotency Store prevents duplicate webhook/event processing.
 * Supports Redis when connected, or in-memory TTL store as fallback.
 */
export class IdempotencyStore {
  constructor({ ttlMs = 86_400_000, redis = null } = {}) {
    this.ttlMs = ttlMs;
    this.redis = redis;
    this.records = new Map();
  }

  _makeKey(routeId, idempotencyKey) {
    return `idem:${routeId}:${idempotencyKey}`;
  }

  _purgeExpired() {
    const now = Date.now();
    for (const [k, entry] of this.records.entries()) {
      if (entry.expiresAt <= now) {
        this.records.delete(k);
      }
    }
  }

  async acquire(routeId, idempotencyKey, eventId) {
    if (!idempotencyKey) {
      return { acquired: true, existing: null };
    }

    const storageKey = this._makeKey(routeId, idempotencyKey);
    const now = Date.now();

    if (this.redis) {
      const payload = JSON.stringify({
        key: idempotencyKey,
        routeId,
        eventId,
        status: 'processing',
        createdAt: new Date(now).toISOString(),
      });
      const ok = await this.redis.set(storageKey, payload, 'PX', this.ttlMs, 'NX');
      if (ok === 'OK') {
        return { acquired: true, existing: null };
      }
      const existingRaw = await this.redis.get(storageKey);
      return {
        acquired: false,
        existing: existingRaw ? JSON.parse(existingRaw) : { key: idempotencyKey, routeId, status: 'processing' },
      };
    }

    this._purgeExpired();
    const existing = this.records.get(storageKey);
    if (existing && existing.expiresAt > now) {
      return { acquired: false, existing: { ...existing } };
    }

    const record = {
      key: idempotencyKey,
      routeId,
      eventId,
      status: 'processing',
      createdAt: new Date(now).toISOString(),
      expiresAt: now + this.ttlMs,
    };
    this.records.set(storageKey, record);
    return { acquired: true, existing: null };
  }

  async complete(routeId, idempotencyKey, details = {}) {
    if (!idempotencyKey) return;
    const storageKey = this._makeKey(routeId, idempotencyKey);
    const now = Date.now();

    if (this.redis) {
      const existingRaw = await this.redis.get(storageKey);
      const base = existingRaw ? JSON.parse(existingRaw) : { key: idempotencyKey, routeId };
      const updated = { ...base, ...details, status: details.status ?? 'completed', updatedAt: new Date(now).toISOString() };
      await this.redis.set(storageKey, JSON.stringify(updated), 'PX', this.ttlMs);
      return;
    }

    const existing = this.records.get(storageKey) ?? {
      key: idempotencyKey,
      routeId,
      createdAt: new Date(now).toISOString(),
    };
    this.records.set(storageKey, {
      ...existing,
      ...details,
      status: details.status ?? 'completed',
      updatedAt: new Date(now).toISOString(),
      expiresAt: now + this.ttlMs,
    });
  }

  async list(limit = 100) {
    if (this.redis) {
      const keys = await this.redis.keys('idem:*');
      const slice = keys.slice(0, limit);
      if (slice.length === 0) return [];
      const values = await this.redis.mget(...slice);
      return values.filter(Boolean).map((v) => JSON.parse(v));
    }

    this._purgeExpired();
    return Array.from(this.records.values()).slice(-limit).reverse();
  }

  async clear() {
    if (this.redis) {
      const keys = await this.redis.keys('idem:*');
      if (keys.length > 0) await this.redis.del(...keys);
      return;
    }
    this.records.clear();
  }
}
