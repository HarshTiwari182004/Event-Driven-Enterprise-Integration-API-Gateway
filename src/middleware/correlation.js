import crypto from 'node:crypto';

export function correlationMiddleware({ logger }) {
  return (req, res, next) => {
    const incoming = req.headers['x-correlation-id'] || req.headers['x-request-id'];
    const correlationId = typeof incoming === 'string' && incoming.trim() ? incoming.trim() : `corr_${crypto.randomUUID()}`;
    req.correlationId = correlationId;
    res.setHeader('X-Correlation-ID', correlationId);

    const startedAt = Date.now();
    res.on('finish', () => {
      // Skip noisy health/stream polling logs unless error
      if (req.path === '/api/v1/health' && res.statusCode < 400) return;
      const durationMs = Date.now() - startedAt;
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      logger?.[level](
        {
          correlationId,
          method: req.method,
          path: req.originalUrl,
          statusCode: res.statusCode,
          durationMs,
          routeId: req.params?.routeId ?? null,
        },
        `${req.method} ${req.originalUrl} -> ${res.statusCode} (${durationMs}ms)`,
      );
    });

    next();
  };
}
