const PRIVATE_IPV4_RE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

function normalizeIp(ip = '') {
  return String(ip).replace(/^::ffff:/, '').trim();
}

function isPrivateIp(ip) {
  const clean = normalizeIp(ip);
  return clean === '::1' || clean === 'localhost' || PRIVATE_IPV4_RE.test(clean);
}

function isPrivateHostname(hostHeader = '') {
  const hostOnly = String(hostHeader).split(':')[0].trim().toLowerCase();
  if (!hostOnly) return true;
  if (hostOnly === 'localhost' || hostOnly === '127.0.0.1' || hostOnly === '[::1]' || hostOnly === '::1') {
    return true;
  }
  return PRIVATE_IPV4_RE.test(hostOnly);
}

/**
 * Returns true only when the request originates directly from localhost or a private RFC1918 LAN
 * and did NOT arrive through a public tunnel or reverse proxy (e.g. Cloudflare Tunnel).
 */
export function isPrivateNetworkRequest(req) {
  if (
    req.headers['cf-ray'] ||
    req.headers['cf-connecting-ip'] ||
    req.headers['x-forwarded-host']
  ) {
    return false;
  }

  const hostHeader = req.headers.host || '';
  if (!isPrivateHostname(hostHeader)) {
    return false;
  }

  const remoteAddr = req.socket?.remoteAddress || req.ip || '';
  return isPrivateIp(remoteAddr);
}

export function requirePrivateNetwork({ enabled = false, logger, metrics } = {}) {
  return (req, res, next) => {
    if (!enabled) return next();
    if (isPrivateNetworkRequest(req)) return next();

    metrics?.increment('authFailures');
    logger?.warn(
      {
        correlationId: req.correlationId,
        path: req.originalUrl,
        host: req.headers.host,
        cfIp: req.headers['cf-connecting-ip'] ?? null,
      },
      'Blocked public access attempt to private Admin route',
    );

    if (req.accepts('html') && !req.path.startsWith('/api/')) {
      return res
        .status(403)
        .send(
          '<!doctype html><html><body style="font-family:sans-serif;background:#0b0f17;color:#f1f5f9;display:grid;place-items:center;min-height:100vh;margin:0"><div style="max-width:460px;padding:24px;border:1px solid #334155;border-radius:10px;background:#111827"><h2 style="margin-top:0;color:#fca5a5">403 — Admin Portal Restricted</h2><p style="color:#94a3b8">The <code>/admin</code> console is restricted to private network hosts only and cannot be accessed over the public URL.</p><a href="/" style="color:#60a5fa">Return to Public Portal (/)</a></div></body></html>',
        );
    }

    return res.status(403).json({
      error: 'AdminPrivateAccessOnly',
      message: 'Admin endpoints are restricted to private network hosts only.',
      correlationId: req.correlationId,
    });
  };
}
