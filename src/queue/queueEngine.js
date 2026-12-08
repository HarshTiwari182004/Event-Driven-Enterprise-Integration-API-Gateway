import { EventEmitter } from 'node:events';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';

/**
 * Computes exponential backoff delay in milliseconds for a 1-based failed attempt number.
 */
export function computeBackoffDelay(attemptNumber, policy = {}) {
  const base = policy.baseDelayMs ?? 250;
  const factor = policy.backoffFactor ?? 2;
  const maxDelay = policy.maxDelayMs ?? 30_000;
  const raw = Math.min(maxDelay, Math.round(base * Math.pow(factor, Math.max(0, attemptNumber - 1))));
  if (!policy.jitter) return raw;
  const jitterOffset = Math.round(raw * 0.2 * Math.random());
  return Math.min(maxDelay, raw + jitterOffset);
}

/**
 * Unified Message Queue, Exponential Backoff Retry Engine, and Dead-Letter Queue (DLQ).
 * Supports both BullMQ+Redis (`bullmq`) and an in-process BullMQ-compatible engine (`memory`).
 */
export class QueueEngine extends EventEmitter {
  constructor({ driver = 'auto', redisUrl = 'redis://127.0.0.1:6379', logger, metrics, processor }) {
    super();
    this.requestedDriver = driver;
    this.redisUrl = redisUrl;
    this.logger = logger;
    this.metrics = metrics;
    this.processor = processor;

    this.activeDriver = 'memory';
    this.redis = null;
    this.bullQueue = null;
    this.bullWorker = null;

    // Unified event/job ledger + DLQ for fast observability, filtering, and replay
    this.events = new Map();
    this.dlq = new Map();
    this.pendingTimers = new Map();
    this.closed = false;
  }

  async init() {
    if (this.requestedDriver === 'memory') {
      this.activeDriver = 'memory';
      this.logger?.info({ driver: 'memory' }, 'Queue engine initialized with in-memory retry & DLQ driver');
      return this.activeDriver;
    }

    const tryRedis = async () => {
      const client = new IORedis(this.redisUrl, {
        maxRetriesPerRequest: null,
        connectTimeout: 800,
        retryStrategy: (times) => (this.requestedDriver === 'bullmq' && times < 5 ? 250 : null),
        lazyConnect: true,
      });
      client.on('error', () => {
        // Handled explicitly during connect probe
      });
      await client.connect();
      await client.ping();
      return client;
    };

    try {
      this.redis = await tryRedis();
      this.bullQueue = new Queue('gateway-events', {
        connection: this.redis,
        defaultJobOptions: {
          removeOnComplete: 200,
          removeOnFail: 200,
        },
      });

      this.bullWorker = new Worker(
        'gateway-events',
        async (job) => {
          return this._executeJobAttempt(job.data, job.attemptsMade + 1);
        },
        {
          connection: this.redis.duplicate({ maxRetriesPerRequest: null }),
          concurrency: 10,
          settings: {
            backoffStrategy: (attemptsMade, _type, _err, job) => {
              const policy = job?.data?.retryPolicy ?? {};
              return computeBackoffDelay(attemptsMade, policy);
            },
          },
        },
      );

      this.bullWorker.on('failed', (job, err) => {
        if (!job) return;
        const maxAttempts = job.opts?.attempts ?? job.data?.retryPolicy?.maxAttempts ?? 4;
        if (job.attemptsMade >= maxAttempts) {
          this._moveToDlq(job.data.eventId, err.message);
        }
      });

      this.activeDriver = 'bullmq';
      this.logger?.info({ driver: 'bullmq', redisUrl: this.redisUrl }, 'Queue engine connected to Redis BullMQ');
      return this.activeDriver;
    } catch (err) {
      if (this.redis) {
        try {
          this.redis.disconnect();
        } catch {
          // ignore
        }
        this.redis = null;
      }
      if (this.requestedDriver === 'bullmq') {
        throw new Error(`BullMQ driver requested but Redis connection failed: ${err.message}`);
      }
      this.activeDriver = 'memory';
      this.logger?.warn({ reason: err.message }, 'Redis unavailable; falling back to in-memory BullMQ-semantics queue engine');
      return this.activeDriver;
    }
  }

  async enqueue(eventRecord) {
    if (this.closed) throw new Error('QueueEngine is closed');

    const record = {
      ...eventRecord,
      status: 'queued',
      attempts: eventRecord.attempts ?? [],
      attemptCount: eventRecord.attemptCount ?? 0,
      maxAttempts: eventRecord.retryPolicy?.maxAttempts ?? 4,
      nextRetryAt: null,
      dlqReason: null,
      updatedAt: new Date().toISOString(),
    };

    this.events.set(record.eventId, record);
    this.metrics?.increment('jobsQueued', 1, record.routeId);
    this._emitEventUpdate(record);

    if (this.activeDriver === 'bullmq' && this.bullQueue) {
      await this.bullQueue.add(record.routeId, record, {
        jobId: `${record.eventId}-${Date.now()}`,
        attempts: record.maxAttempts,
        backoff: {
          type: 'custom',
        },
      });
      return record;
    }

    // Memory driver: dispatch asynchronously on next tick so API responds immediately with 202 Accepted
    const timer = setTimeout(() => {
      this.pendingTimers.delete(record.eventId);
      this._runMemoryAttempt(record.eventId, 1);
    }, 5);
    this.pendingTimers.set(record.eventId, timer);

    return record;
  }

  async _runMemoryAttempt(eventId, attemptNumber) {
    if (this.closed) return;
    const record = this.events.get(eventId);
    if (!record) return;

    try {
      await this._executeJobAttempt(record, attemptNumber);
    } catch (err) {
      const current = this.events.get(eventId);
      if (!current) return;

      if (attemptNumber < current.maxAttempts) {
        const delayMs = computeBackoffDelay(attemptNumber, current.retryPolicy);
        const nextRetryAt = new Date(Date.now() + delayMs).toISOString();

        current.status = 'retrying';
        current.nextRetryAt = nextRetryAt;
        current.lastError = err.message;
        current.updatedAt = new Date().toISOString();

        this.metrics?.increment('retriesScheduled', 1, current.routeId);
        this.metrics?.recordTimelinePoint('retried');
        this.logger?.warn(
          {
            correlationId: current.correlationId,
            routeId: current.routeId,
            eventId,
            attemptNumber,
            maxAttempts: current.maxAttempts,
            delayMs,
            err: err.message,
          },
          `Delivery attempt ${attemptNumber} failed; scheduling exponential backoff retry in ${delayMs}ms`,
        );

        this._emitEventUpdate(current);

        const timer = setTimeout(() => {
          this.pendingTimers.delete(eventId);
          this._runMemoryAttempt(eventId, attemptNumber + 1);
        }, delayMs);
        this.pendingTimers.set(eventId, timer);
      } else {
        this._moveToDlq(eventId, err.message);
      }
    }
  }

  async _executeJobAttempt(jobData, attemptNumber) {
    const record = this.events.get(jobData.eventId) ?? jobData;
    const startedAt = Date.now();

    record.status = 'processing';
    record.attemptCount = attemptNumber;
    record.nextRetryAt = null;
    record.updatedAt = new Date().toISOString();
    this._emitEventUpdate(record);

    try {
      const result = await this.processor(record, attemptNumber);
      const durationMs = Date.now() - startedAt;

      record.status = 'delivered';
      record.deliveredAt = new Date().toISOString();
      record.durationMs = durationMs;
      record.downstreamStatus = result?.status ?? 200;
      record.downstreamResponse = result?.body ?? null;
      record.lastError = null;
      record.attempts.push({
        attempt: attemptNumber,
        status: 'success',
        httpStatus: result?.status ?? 200,
        durationMs,
        timestamp: new Date().toISOString(),
      });
      record.updatedAt = new Date().toISOString();

      this.metrics?.increment('jobsDelivered', 1, record.routeId);
      this.metrics?.recordLatency(durationMs);
      this.metrics?.recordTimelinePoint('delivered');
      this.logger?.info(
        {
          correlationId: record.correlationId,
          routeId: record.routeId,
          eventId: record.eventId,
          attemptNumber,
          durationMs,
          downstreamStatus: record.downstreamStatus,
        },
        'Event delivered to downstream microservice',
      );

      this._emitEventUpdate(record);
      return result;
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      record.attempts.push({
        attempt: attemptNumber,
        status: 'failed',
        httpStatus: err.statusCode ?? 500,
        error: err.message,
        durationMs,
        timestamp: new Date().toISOString(),
      });
      record.lastError = err.message;
      record.updatedAt = new Date().toISOString();
      this._emitEventUpdate(record);
      throw err;
    }
  }

  _moveToDlq(eventId, reason) {
    const record = this.events.get(eventId);
    if (!record) return;

    record.status = 'dlq';
    record.dlqReason = reason;
    record.dlqAt = new Date().toISOString();
    record.nextRetryAt = null;
    record.updatedAt = new Date().toISOString();

    this.dlq.set(eventId, {
      eventId,
      routeId: record.routeId,
      correlationId: record.correlationId,
      idempotencyKey: record.idempotencyKey,
      sourceSystem: record.sourceSystem,
      targetService: record.targetService,
      targetUrl: record.targetUrl,
      rawPayload: record.rawPayload,
      transformedPayload: record.transformedPayload,
      attempts: [...record.attempts],
      attemptCount: record.attemptCount,
      maxAttempts: record.maxAttempts,
      reason,
      dlqAt: record.dlqAt,
      replayCount: record.replayCount ?? 0,
      resolved: false,
    });

    this.metrics?.increment('dlqMoved', 1, record.routeId);
    this.metrics?.recordTimelinePoint('dlq');
    this.logger?.error(
      {
        correlationId: record.correlationId,
        routeId: record.routeId,
        eventId,
        attempts: record.attemptCount,
        reason,
      },
      'Event exhausted retries and moved to Dead-Letter Queue (DLQ)',
    );

    this._emitEventUpdate(record);
    this.emit('dlq', this.dlq.get(eventId));
  }

  async replayDlqEvent(eventId, { overridePayload = null, actor = 'system' } = {}) {
    const dlqEntry = this.dlq.get(eventId);
    const eventRecord = this.events.get(eventId);
    if (!dlqEntry || !eventRecord) {
      return null;
    }

    this.dlq.delete(eventId);
    if (overridePayload) {
      eventRecord.transformedPayload = overridePayload;
    }
    eventRecord.replayCount = (eventRecord.replayCount ?? 0) + 1;
    eventRecord.replayedBy = actor;
    eventRecord.replayedAt = new Date().toISOString();
    eventRecord.dlqReason = null;

    this.metrics?.increment('dlqReplayed', 1, eventRecord.routeId);
    this.logger?.info(
      {
        correlationId: eventRecord.correlationId,
        routeId: eventRecord.routeId,
        eventId,
        replayCount: eventRecord.replayCount,
        actor,
      },
      'Replaying event from Dead-Letter Queue',
    );

    return this.enqueue(eventRecord);
  }

  async replayAllDlq({ routeId = null, actor = 'system' } = {}) {
    const entries = this.listDlq({ routeId });
    const replayed = [];
    for (const entry of entries) {
      const res = await this.replayDlqEvent(entry.eventId, { actor });
      if (res) replayed.push(res.eventId);
    }
    return replayed;
  }

  resolveDlqEvent(eventId, { actor = 'system', note = 'Marked resolved manually' } = {}) {
    const dlqEntry = this.dlq.get(eventId);
    const eventRecord = this.events.get(eventId);
    if (!dlqEntry) return null;

    this.dlq.delete(eventId);
    if (eventRecord) {
      eventRecord.status = 'resolved';
      eventRecord.resolvedBy = actor;
      eventRecord.resolvedNote = note;
      eventRecord.updatedAt = new Date().toISOString();
      this._emitEventUpdate(eventRecord);
    }
    this.metrics?.increment('dlqResolved', 1, dlqEntry.routeId);
    this.logger?.info(
      { correlationId: dlqEntry.correlationId, routeId: dlqEntry.routeId, eventId, actor, note },
      'DLQ event manually resolved',
    );
    return { eventId, resolved: true, actor, note };
  }

  listEvents({ routeId, status, correlationId, limit = 100 } = {}) {
    let items = Array.from(this.events.values());
    if (routeId) items = items.filter((e) => e.routeId === routeId);
    if (status) items = items.filter((e) => e.status === status);
    if (correlationId) items = items.filter((e) => e.correlationId === correlationId);
    return items.slice(-limit).reverse();
  }

  getEvent(eventId) {
    return this.events.get(eventId) ?? null;
  }

  listDlq({ routeId, limit = 100 } = {}) {
    let items = Array.from(this.dlq.values());
    if (routeId) items = items.filter((e) => e.routeId === routeId);
    return items.slice(-limit).reverse();
  }

  getDlqItem(eventId) {
    return this.dlq.get(eventId) ?? null;
  }

  getQueueStats() {
    const all = Array.from(this.events.values());
    return {
      driver: this.activeDriver,
      counts: {
        total: all.length,
        queued: all.filter((e) => e.status === 'queued').length,
        processing: all.filter((e) => e.status === 'processing').length,
        retrying: all.filter((e) => e.status === 'retrying').length,
        delivered: all.filter((e) => e.status === 'delivered').length,
        dlq: this.dlq.size,
        resolved: all.filter((e) => e.status === 'resolved').length,
      },
    };
  }

  _emitEventUpdate(record) {
    this.emit('event', { ...record });
  }

  async close() {
    this.closed = true;
    for (const timer of this.pendingTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();
    if (this.bullWorker) {
      await this.bullWorker.close();
    }
    if (this.bullQueue) {
      await this.bullQueue.close();
    }
    if (this.redis) {
      this.redis.disconnect();
    }
  }
}
