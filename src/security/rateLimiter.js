/**
 * Sliding-window rate limiter supporting per-route and per-client limits.
 * Emits standard X-RateLimit-* and Retry-After headers.
 */
export class RateLimiter {
  constructor({ defaultWindowMs = 60_000, defaultMaxRequests = 120 } = {}) {
    this.defaultWindowMs = defaultWindowMs;
    this.defaultMaxRequests = defaultMaxRequests;
    this.buckets = new Map();
    this.recentBlocks = [];
  }

  check(key, { windowMs = this.defaultWindowMs, maxRequests = this.defaultMaxRequests } = {}) {
    const now = Date.now();
    const cutoff = now - windowMs;

    let timestamps = this.buckets.get(key) ?? [];
    timestamps = timestamps.filter((t) => t > cutoff);

    const remainingBefore = Math.max(0, maxRequests - timestamps.length);
    const resetAtMs = timestamps.length > 0 ? timestamps[0] + windowMs : now + windowMs;
    const resetSeconds = Math.max(1, Math.ceil((resetAtMs - now) / 1000));

    if (timestamps.length >= maxRequests) {
      this.buckets.set(key, timestamps);
      const blockRecord = {
        key,
        timestamp: new Date(now).toISOString(),
        limit: maxRequests,
        windowMs,
        retryAfterSeconds: resetSeconds,
      };
      this.recentBlocks.push(blockRecord);
      if (this.recentBlocks.length > 100) this.recentBlocks.shift();

      return {
        allowed: false,
        limit: maxRequests,
        remaining: 0,
        resetSeconds,
        retryAfterSeconds: resetSeconds,
      };
    }

    timestamps.push(now);
    this.buckets.set(key, timestamps);

    return {
      allowed: true,
      limit: maxRequests,
      remaining: Math.max(0, remainingBefore - 1),
      resetSeconds,
      retryAfterSeconds: 0,
    };
  }

  middleware({ keyGenerator, getLimits, metrics, logger } = {}) {
    return (req, res, next) => {
      const key = keyGenerator ? keyGenerator(req) : `${req.ip ?? 'unknown'}:${req.path}`;
      const limits = getLimits ? getLimits(req) : {};
      const result = this.check(key, limits);

      res.setHeader('X-RateLimit-Limit', String(result.limit));
      res.setHeader('X-RateLimit-Remaining', String(result.remaining));
      res.setHeader('X-RateLimit-Reset', String(result.resetSeconds));

      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
        metrics?.increment('rateLimited', 1, req.params?.routeId ?? null);
        logger?.warn(
          {
            correlationId: req.correlationId,
            routeId: req.params?.routeId ?? null,
            key,
            limit: result.limit,
          },
          'Rate limit exceeded',
        );
        return res.status(429).json({
          error: 'TooManyRequests',
          message: `Rate limit exceeded (${result.limit} requests per window). Retry after ${result.retryAfterSeconds}s.`,
          retryAfterSeconds: result.retryAfterSeconds,
          correlationId: req.correlationId,
        });
      }

      return next();
    };
  }

  getStats() {
    return {
      activeBuckets: this.buckets.size,
      recentBlocks: [...this.recentBlocks].reverse(),
    };
  }

  reset() {
    this.buckets.clear();
    this.recentBlocks = [];
  }
}
