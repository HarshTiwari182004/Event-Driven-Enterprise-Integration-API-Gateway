export class MetricsRegistry {
  constructor() {
    this.startedAt = Date.now();
    this.reset();
  }

  reset() {
    this.counters = {
      webhooksIngested: 0,
      webhooksRejectedSchema: 0,
      webhooksRejectedHmac: 0,
      webhooksDeduplicated: 0,
      rateLimited: 0,
      authFailures: 0,
      jobsQueued: 0,
      jobsDelivered: 0,
      retriesScheduled: 0,
      dlqMoved: 0,
      dlqReplayed: 0,
      dlqResolved: 0,
    };
    this.latenciesMs = [];
    this.routeCounters = new Map();
    this.timeSeries = [];
  }

  increment(name, amount = 1, routeId = null) {
    if (name in this.counters) {
      this.counters[name] += amount;
    }
    if (routeId) {
      const current = this.routeCounters.get(routeId) ?? {
        routeId,
        ingested: 0,
        delivered: 0,
        retried: 0,
        dlq: 0,
        rejected: 0,
        deduplicated: 0,
      };
      if (name === 'webhooksIngested') current.ingested += amount;
      if (name === 'jobsDelivered') current.delivered += amount;
      if (name === 'retriesScheduled') current.retried += amount;
      if (name === 'dlqMoved') current.dlq += amount;
      if (name === 'webhooksRejectedSchema' || name === 'webhooksRejectedHmac') current.rejected += amount;
      if (name === 'webhooksDeduplicated') current.deduplicated += amount;
      this.routeCounters.set(routeId, current);
    }
  }

  recordLatency(ms) {
    if (typeof ms !== 'number' || Number.isNaN(ms)) return;
    this.latenciesMs.push(ms);
    if (this.latenciesMs.length > 500) {
      this.latenciesMs.shift();
    }
  }

  recordTimelinePoint(status) {
    const bucket = new Date().toISOString().slice(0, 19);
    const last = this.timeSeries[this.timeSeries.length - 1];
    if (last && last.bucket === bucket) {
      last[status] = (last[status] ?? 0) + 1;
      last.total += 1;
    } else {
      this.timeSeries.push({
        bucket,
        delivered: status === 'delivered' ? 1 : 0,
        retried: status === 'retried' ? 1 : 0,
        dlq: status === 'dlq' ? 1 : 0,
        rejected: status === 'rejected' ? 1 : 0,
        total: 1,
      });
      if (this.timeSeries.length > 60) {
        this.timeSeries.shift();
      }
    }
  }

  snapshot() {
    const sorted = [...this.latenciesMs].sort((a, b) => a - b);
    const count = sorted.length;
    const avgLatencyMs = count ? Number((sorted.reduce((s, v) => s + v, 0) / count).toFixed(2)) : 0;
    const p95LatencyMs = count ? Number((sorted[Math.min(count - 1, Math.floor(count * 0.95))]).toFixed(2)) : 0;
    const p50LatencyMs = count ? Number((sorted[Math.floor(count * 0.5)]).toFixed(2)) : 0;

    return {
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      counters: { ...this.counters },
      latency: {
        samples: count,
        avgMs: avgLatencyMs,
        p50Ms: p50LatencyMs,
        p95Ms: p95LatencyMs,
      },
      routes: Array.from(this.routeCounters.values()),
      timeline: [...this.timeSeries],
    };
  }
}
