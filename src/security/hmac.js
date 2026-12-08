import crypto from 'node:crypto';

/**
 * Computes an HMAC-SHA256 signature for a webhook payload.
 * When timestamp is provided, signs `${timestamp}.${rawBody}` (Stripe/enterprise style),
 * otherwise signs rawBody directly.
 */
export function signWebhookPayload(rawBody, secret, { timestamp = null, prefix = 'sha256=' } = {}) {
  const payloadBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody), 'utf8');

  const dataToSign = timestamp ? Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), payloadBuffer]) : payloadBuffer;
  const digest = crypto.createHmac('sha256', secret).update(dataToSign).digest('hex');
  return `${prefix}${digest}`;
}

/**
 * Verifies an incoming webhook's HMAC-SHA256 signature using constant-time comparison.
 */
export function verifyWebhookSignature({
  rawBody,
  signatureHeader,
  secret,
  timestampHeader = null,
  toleranceSeconds = 300,
}) {
  if (!secret) {
    return { valid: true, skipped: true };
  }

  if (!signatureHeader || typeof signatureHeader !== 'string') {
    return { valid: false, reason: 'Missing webhook signature header' };
  }

  // Optional replay-window check if X-Webhook-Timestamp is present
  let parsedTimestamp = null;
  if (timestampHeader !== null && timestampHeader !== undefined && timestampHeader !== '') {
    const num = Number(timestampHeader);
    if (!Number.isFinite(num)) {
      return { valid: false, reason: 'Invalid webhook timestamp header' };
    }
    parsedTimestamp = String(timestampHeader);
    const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - num);
    if (toleranceSeconds > 0 && ageSeconds > toleranceSeconds) {
      return { valid: false, reason: `Webhook timestamp outside tolerance window (${ageSeconds}s > ${toleranceSeconds}s)` };
    }
  }

  const normalizedHeader = signatureHeader.trim();
  const providedHex = normalizedHeader.startsWith('sha256=')
    ? normalizedHeader.slice('sha256='.length)
    : normalizedHeader;

  if (!/^[a-fA-F0-9]{64}$/.test(providedHex)) {
    return { valid: false, reason: 'Malformed HMAC-SHA256 signature format' };
  }

  const expectedWithTs = parsedTimestamp
    ? signWebhookPayload(rawBody, secret, { timestamp: parsedTimestamp, prefix: '' })
    : null;
  const expectedRaw = signWebhookPayload(rawBody, secret, { timestamp: null, prefix: '' });

  const providedBuf = Buffer.from(providedHex.toLowerCase(), 'hex');

  if (expectedWithTs) {
    const expectedTsBuf = Buffer.from(expectedWithTs, 'hex');
    if (providedBuf.length === expectedTsBuf.length && crypto.timingSafeEqual(providedBuf, expectedTsBuf)) {
      return { valid: true, mode: 'timestamped-hmac-sha256' };
    }
  }

  // Allow non-timestamped signature when timestamp header wasn't supplied
  if (!parsedTimestamp) {
    const expectedRawBuf = Buffer.from(expectedRaw, 'hex');
    if (providedBuf.length === expectedRawBuf.length && crypto.timingSafeEqual(providedBuf, expectedRawBuf)) {
      return { valid: true, mode: 'hmac-sha256' };
    }
  }

  return { valid: false, reason: 'HMAC signature mismatch' };
}
