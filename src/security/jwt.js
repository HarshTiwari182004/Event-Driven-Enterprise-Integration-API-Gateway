import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

export const ROLES = Object.freeze({
  ADMIN: 'admin',
  OPERATOR: 'operator',
  VIEWER: 'viewer',
});

export const DEFAULT_USERS = [
  {
    id: 'usr-admin',
    email: 'admin@gateway.local',
    name: 'Platform Admin',
    role: ROLES.ADMIN,
    // Demo credential for local monitoring portal login
    password: 'admin-gateway-password',
  },
  {
    id: 'usr-operator',
    email: 'ops@gateway.local',
    name: 'SRE Operator',
    role: ROLES.OPERATOR,
    password: 'ops-gateway-password',
  },
  {
    id: 'usr-viewer',
    email: 'viewer@gateway.local',
    name: 'Audit Viewer',
    role: ROLES.VIEWER,
    password: 'viewer-gateway-password',
  },
];

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasswordHash(password, storedHash) {
  const [salt, keyHex] = String(storedHash).split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  return derived.length === keyBuf.length && crypto.timingSafeEqual(derived, keyBuf);
}

export class UserStore {
  constructor(initialUsers = DEFAULT_USERS) {
    this.users = new Map();
    const now = new Date().toISOString();
    for (const user of initialUsers) {
      this.users.set(user.email.toLowerCase(), {
        id: user.id,
        email: user.email.toLowerCase(),
        name: user.name,
        role: user.role,
        passwordHash: hashPassword(user.password),
        createdAt: now,
        lastLoginAt: null,
        lastSeenAt: null,
        loginCount: 0,
      });
    }
  }

  authenticate(email, password) {
    if (!email || !password) return null;
    const user = this.users.get(String(email).trim().toLowerCase());
    if (!user) return null;
    if (!verifyPasswordHash(password, user.passwordHash)) return null;
    const now = new Date().toISOString();
    user.lastLoginAt = now;
    user.lastSeenAt = now;
    user.loginCount += 1;
    return { id: user.id, email: user.email, name: user.name, role: user.role };
  }

  registerViewer({ name, email, password }) {
    const normalizedEmail = String(email).trim().toLowerCase();
    if (this.users.has(normalizedEmail)) {
      const err = new Error('An account with this email already exists');
      err.statusCode = 409;
      throw err;
    }
    const now = new Date().toISOString();
    const created = {
      id: `usr-${crypto.randomUUID().slice(0, 8)}`,
      email: normalizedEmail,
      name: String(name).trim(),
      role: ROLES.VIEWER, // Public registration is strictly scoped to read-only viewer
      passwordHash: hashPassword(password),
      createdAt: now,
      lastLoginAt: now,
      lastSeenAt: now,
      loginCount: 1,
    };
    this.users.set(normalizedEmail, created);
    return { id: created.id, email: created.email, name: created.name, role: created.role };
  }

  hasEmail(email) {
    return this.users.has(String(email).trim().toLowerCase());
  }

  touchUser(email) {
    if (!email) return;
    const user = this.users.get(String(email).trim().toLowerCase());
    if (user) {
      user.lastSeenAt = new Date().toISOString();
    }
  }

  listUsers(activeWindowMs = 60_000) {
    const cutoff = Date.now() - activeWindowMs;
    return Array.from(this.users.values()).map((u) => {
      const lastSeenMs = u.lastSeenAt ? Date.parse(u.lastSeenAt) : 0;
      return {
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        createdAt: u.createdAt,
        lastLoginAt: u.lastLoginAt,
        lastSeenAt: u.lastSeenAt,
        loginCount: u.loginCount,
        online: lastSeenMs > cutoff,
      };
    });
  }

  findByRole(role) {
    for (const user of this.users.values()) {
      if (user.role === role) {
        const now = new Date().toISOString();
        user.lastLoginAt = now;
        user.lastSeenAt = now;
        user.loginCount += 1;
        return { id: user.id, email: user.email, name: user.name, role: user.role };
      }
    }
    return null;
  }
}

export class OtpChallengeStore {
  constructor({ ttlMs = 300_000, maxAttempts = 5, scope = 'public-signup' } = {}) {
    this.ttlMs = ttlMs;
    this.maxAttempts = maxAttempts;
    this.scope = scope;
    this.challenges = new Map();
  }

  _hashOtp(otp, salt) {
    return crypto.createHash('sha256').update(`${this.scope}:${salt}:${otp}`).digest('hex');
  }

  createChallenge(payload) {
    const prefix = this.scope === 'admin-login' ? 'adm_otp' : 'pub_otp';
    const challengeId = `${prefix}_${crypto.randomUUID()}`;
    const otp = String(crypto.randomInt(100_000, 1_000_000));
    const salt = crypto.randomBytes(16).toString('hex');
    const record = {
      challengeId,
      scope: this.scope,
      payload,
      email: String(payload.email).trim().toLowerCase(),
      salt,
      otpHash: this._hashOtp(otp, salt),
      attempts: 0,
      expiresAt: Date.now() + this.ttlMs,
      createdAt: new Date().toISOString(),
    };
    this.challenges.set(challengeId, record);
    return { challengeId, otp, scope: this.scope, expiresInSeconds: Math.floor(this.ttlMs / 1000), email: record.email };
  }

  resendChallenge(challengeId) {
    const existing = this.challenges.get(challengeId);
    if (!existing || existing.scope !== this.scope) return null;
    const otp = String(crypto.randomInt(100_000, 1_000_000));
    const salt = crypto.randomBytes(16).toString('hex');
    existing.salt = salt;
    existing.otpHash = this._hashOtp(otp, salt);
    existing.attempts = 0;
    existing.expiresAt = Date.now() + this.ttlMs;
    return { challengeId, otp, scope: this.scope, expiresInSeconds: Math.floor(this.ttlMs / 1000), email: existing.email };
  }

  verifyChallenge(challengeId, submittedOtp) {
    const record = this.challenges.get(challengeId);
    if (!record || record.scope !== this.scope) {
      return { valid: false, statusCode: 404, error: 'OtpNotFound', message: 'OTP challenge not found for this portal or already used' };
    }
    if (Date.now() > record.expiresAt) {
      this.challenges.delete(challengeId);
      return { valid: false, statusCode: 410, error: 'OtpExpired', message: 'OTP code expired. Please request a new code.' };
    }
    if (record.attempts >= this.maxAttempts) {
      this.challenges.delete(challengeId);
      return { valid: false, statusCode: 429, error: 'OtpAttemptsExceeded', message: 'Too many invalid OTP attempts. Request a new code.' };
    }

    record.attempts += 1;
    const candidateHash = this._hashOtp(String(submittedOtp).trim(), record.salt);
    const a = Buffer.from(candidateHash, 'hex');
    const b = Buffer.from(record.otpHash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      const remaining = this.maxAttempts - record.attempts;
      return {
        valid: false,
        statusCode: 400,
        error: 'InvalidOtp',
        message: `Invalid OTP code (${remaining} attempt${remaining === 1 ? '' : 's'} remaining)`,
      };
    }

    this.challenges.delete(challengeId);
    return {
      valid: true,
      payload: record.payload,
      registration: record.payload,
    };
  }
}

export function signAccessToken(user, secret, expiresIn = '8h') {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
    secret,
    { expiresIn, issuer: 'enterprise-integration-gateway' },
  );
}

export function verifyAccessToken(token, secret) {
  return jwt.verify(token, secret, { issuer: 'enterprise-integration-gateway' });
}

export function authenticateJwt({ jwtSecret, metrics, logger, userStore }) {
  return (req, res, next) => {
    const authHeader = req.headers.authorization;
    const queryToken = typeof req.query?.token === 'string' ? req.query.token : null;

    let token = null;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice('Bearer '.length).trim();
    } else if (queryToken) {
      // Used by EventSource SSE streams where custom headers are unsupported in browsers
      token = queryToken;
    }

    if (!token) {
      metrics?.increment('authFailures');
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Missing Bearer JWT token',
        correlationId: req.correlationId,
      });
    }

    try {
      const payload = verifyAccessToken(token, jwtSecret);
      req.user = {
        id: payload.sub,
        email: payload.email,
        name: payload.name,
        role: payload.role,
      };
      userStore?.touchUser(payload.email);
      return next();
    } catch (err) {
      metrics?.increment('authFailures');
      logger?.warn({ correlationId: req.correlationId, err: err.message }, 'JWT authentication failed');
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid or expired JWT token',
        correlationId: req.correlationId,
      });
    }
  };
}

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Authentication required',
        correlationId: req.correlationId,
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: 'Forbidden',
        message: `Role '${req.user.role}' lacks permission. Required: ${allowedRoles.join(', ')}`,
        correlationId: req.correlationId,
      });
    }

    return next();
  };
}
