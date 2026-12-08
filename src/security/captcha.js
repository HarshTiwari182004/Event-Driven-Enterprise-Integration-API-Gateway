import crypto from 'node:crypto';

const CAPTCHA_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function renderCaptchaSvg(code) {
  const width = 180;
  const height = 54;
  const bg = '#0f172a';

  const lines = Array.from({ length: 5 }, (_, i) => {
    const x1 = crypto.randomInt(0, width);
    const y1 = crypto.randomInt(0, height);
    const x2 = crypto.randomInt(0, width);
    const y2 = crypto.randomInt(0, height);
    const colors = ['#334155', '#3b82f6', '#8b5cf6', '#475569'];
    const stroke = colors[i % colors.length];
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="1.3" opacity="0.55" />`;
  }).join('');

  const dots = Array.from({ length: 18 }, () => {
    const cx = crypto.randomInt(4, width - 4);
    const cy = crypto.randomInt(4, height - 4);
    return `<circle cx="${cx}" cy="${cy}" r="1.2" fill="#64748b" opacity="0.6" />`;
  }).join('');

  const chars = code
    .split('')
    .map((ch, idx) => {
      const x = 18 + idx * 25 + crypto.randomInt(-2, 3);
      const y = 35 + crypto.randomInt(-4, 5);
      const rotate = crypto.randomInt(-16, 17);
      const palette = ['#f8fafc', '#93c5fd', '#c4b5fd', '#6ee7b7', '#fcd34d'];
      const fill = palette[idx % palette.length];
      return `<text x="${x}" y="${y}" fill="${fill}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="25" font-weight="700" transform="rotate(${rotate} ${x} ${y})">${ch}</text>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="CAPTCHA verification image"><rect width="100%" height="100%" rx="8" fill="${bg}" />${lines}${dots}${chars}</svg>`;
}

export class CaptchaStore {
  constructor({ ttlMs = 300_000, length = 6 } = {}) {
    this.ttlMs = ttlMs;
    this.length = length;
    this.challenges = new Map();
  }

  _hashCode(code, salt, scope) {
    return crypto
      .createHash('sha256')
      .update(`${scope}:${salt}:${String(code).trim().toUpperCase()}`)
      .digest('hex');
  }

  createChallenge(scope = 'public') {
    const normalizedScope = scope === 'admin' ? 'admin' : 'public';
    const prefix = normalizedScope === 'admin' ? 'adm_cap' : 'pub_cap';
    const captchaId = `${prefix}_${crypto.randomUUID()}`;

    let code = '';
    for (let i = 0; i < this.length; i += 1) {
      code += CAPTCHA_ALPHABET[crypto.randomInt(0, CAPTCHA_ALPHABET.length)];
    }

    const salt = crypto.randomBytes(16).toString('hex');
    this.challenges.set(captchaId, {
      captchaId,
      scope: normalizedScope,
      salt,
      answerHash: this._hashCode(code, salt, normalizedScope),
      expiresAt: Date.now() + this.ttlMs,
    });

    // Keep store bounded
    if (this.challenges.size > 1000) {
      const oldestKey = this.challenges.keys().next().value;
      this.challenges.delete(oldestKey);
    }

    return {
      captchaId,
      scope: normalizedScope,
      svg: renderCaptchaSvg(code),
      expiresInSeconds: Math.floor(this.ttlMs / 1000),
      // Helper code property is NOT serialized in HTTP API responses unless test helper accesses store directly
      _code: code,
    };
  }

  verifyChallenge(captchaId, submittedCode, expectedScope = 'public') {
    const record = this.challenges.get(captchaId);
    if (!record || record.scope !== expectedScope) {
      return {
        valid: false,
        statusCode: 400,
        error: 'InvalidCaptcha',
        message: 'CAPTCHA expired or invalid for this portal. Please refresh and try again.',
      };
    }

    // Single-use: consume challenge on attempt
    this.challenges.delete(captchaId);

    if (Date.now() > record.expiresAt) {
      return {
        valid: false,
        statusCode: 410,
        error: 'CaptchaExpired',
        message: 'CAPTCHA code expired. Please refresh and enter the new code.',
      };
    }

    const candidateHash = this._hashCode(submittedCode, record.salt, expectedScope);
    const a = Buffer.from(candidateHash, 'hex');
    const b = Buffer.from(record.answerHash, 'hex');

    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return {
        valid: false,
        statusCode: 400,
        error: 'InvalidCaptcha',
        message: 'Incorrect CAPTCHA code. Please try again with the refreshed code.',
      };
    }

    return { valid: true };
  }
}
