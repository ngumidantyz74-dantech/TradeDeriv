import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from './config.ts';
import { execute } from './db.ts';
import { isSecureTransport, parseCookies } from './middleware/auth.ts';
import { sha256Hex } from './validation.ts';

export const METAT5_BIND_COOKIE = 'td_metat5_bind';
const HMAC_MAX_SKEW_SEC = 300;

export interface Metat5SsoAssertionPayload {
  iss: string;
  aud: string;
  sub: string;
  jti: string;
  iat: number;
  exp: number;
  email: string;
  full_name: string;
  account_mode: 'real' | 'demo';
  bucket: 'mt5_standard' | 'mt5_gold';
  currency: string;
  client_id: string;
  state_hash: string;
  bind_hash: string;
}

export function getMetat5Config() {
  const secret = String(config.metat5SsoSecret || '').trim();
  const baseUrl = String(config.metat5Url || 'https://metat5.onrender.com').trim().replace(/\/+$/, '');
  const origin = String(config.metat5Origin || 'https://metat5.onrender.com').trim();
  const issuer = String(config.metat5SsoIssuer || 'https://app.dqianalyser.site').trim().replace(/\/+$/, '');
  const audience = String(config.metat5SsoAudience || origin).trim().replace(/\/+$/, '');
  const ttlSec = Math.min(180, Math.max(15, Math.trunc(Number(config.metat5SsoTicketTtlSec || 60)) || 60));
  const feeBps = Math.min(50, Math.max(0, Number(config.metat5FeeBps ?? 1) || 0));
  return { secret, baseUrl, origin, issuer, audience, ttlSec, feeBps, configured: secret.length >= 24 };
}

export function isValidMetat5TargetUrl(raw: string): boolean {
  const cfg = getMetat5Config();
  try {
    const parsed = new URL(raw);
    const allowed = new URL(cfg.origin);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (allowed.hostname === 'localhost' || allowed.hostname === '127.0.0.1'))) {
      return false;
    }
    return parsed.origin === allowed.origin;
  } catch {
    return false;
  }
}

export function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function getMetat5BindCookieOptions(req?: Request) {
  const secure = isSecureTransport(req);
  return {
    httpOnly: true,
    sameSite: secure ? ('none' as const) : ('lax' as const),
    secure,
    ...(secure ? { partitioned: true } : {}),
    path: '/',
    maxAge: 10 * 60 * 1000,
  };
}

export function readOrCreateBindNonce(req: Request, res: Response): string {
  const cookies = parseCookies(req.headers.cookie);
  const existing = String(cookies[METAT5_BIND_COOKIE] || '').trim();
  if (/^[A-Za-z0-9_-]{32,128}$/.test(existing)) {
    return existing;
  }
  const fresh = crypto.randomBytes(32).toString('base64url');
  res.cookie(METAT5_BIND_COOKIE, fresh, getMetat5BindCookieOptions(req));
  return fresh;
}

export function signMetat5SsoAssertion(params: {
  secret: string;
  issuer: string;
  audience: string;
  ttlSec: number;
  jti: string;
  user: {
    id: number;
    email: string;
    fullName: string;
    clientId: string;
  };
  accountMode: 'real' | 'demo';
  bucket: 'mt5_standard' | 'mt5_gold';
  currency: string;
  stateHash: string;
  bindHash: string;
}): { token: string; expiresAt: Date } {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + Math.min(180, Math.max(15, params.ttlSec));
  const payload: Metat5SsoAssertionPayload = {
    iss: params.issuer,
    aud: params.audience,
    sub: String(params.user.id),
    jti: params.jti,
    iat: nowSec,
    exp: expSec,
    email: params.user.email,
    full_name: params.user.fullName,
    account_mode: params.accountMode,
    bucket: params.bucket,
    currency: params.currency,
    client_id: params.user.clientId,
    state_hash: params.stateHash,
    bind_hash: params.bindHash,
  };
  const token = jwt.sign(payload, params.secret, {
    algorithm: 'HS256',
    noTimestamp: true,
  });
  return { token, expiresAt: new Date(expSec * 1000) };
}

export function verifyMetat5SsoAssertion(
  token: string,
  opts: { secret: string; issuer: string; audience: string }
): Metat5SsoAssertionPayload {
  const decoded = jwt.verify(token, opts.secret, {
    algorithms: ['HS256'],
    issuer: opts.issuer,
    audience: opts.audience,
  }) as Metat5SsoAssertionPayload;

  if (!decoded || typeof decoded !== 'object' || !decoded.jti || !decoded.sub || !decoded.state_hash || !decoded.bind_hash) {
    throw new Error('Malformed SSO assertion claims');
  }
  return decoded;
}

export function computeMetat5ServiceSignature(params: {
  secret: string;
  timestamp: string;
  method: string;
  path: string;
  rawBody: string;
}): string {
  const bodyHash = sha256Hex(params.rawBody || '');
  const signingInput = `${params.timestamp}.${params.method.toUpperCase()}.${params.path}.${bodyHash}`;
  return crypto.createHmac('sha256', params.secret).update(signingInput, 'utf8').digest('hex');
}

export function verifyMetat5ServiceRequest(
  req: Request & { rawBody?: string },
  explicitSecret?: string
): { ok: boolean; status: number; error: string } {
  const secret = (explicitSecret ?? getMetat5Config().secret).trim();
  if (!secret || secret.length < 24) {
    return {
      ok: false,
      status: 503,
      error: 'METAT5_SSO_SHARED_SECRET is not configured on this server (minimum 24 characters required).',
    };
  }

  const timestamp = String(req.headers['x-metat5-timestamp'] || '').trim();
  const signature = String(req.headers['x-metat5-signature'] || '').trim();
  if (!timestamp || !signature) {
    return { ok: false, status: 401, error: 'Missing X-Metat5-Timestamp or X-Metat5-Signature header.' };
  }
  if (!/^\d{10}$/.test(timestamp)) {
    return { ok: false, status: 401, error: 'Malformed X-Metat5-Timestamp header.' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - Number(timestamp)) > HMAC_MAX_SKEW_SEC) {
    return { ok: false, status: 401, error: 'Service request timestamp expired or skewed beyond allowed window.' };
  }

  const reqPath = (req.originalUrl || req.url || '').split('?')[0];
  const rawBody =
    typeof req.rawBody === 'string'
      ? req.rawBody
      : req.body && Object.keys(req.body).length > 0
        ? JSON.stringify(req.body)
        : '';

  const expected = computeMetat5ServiceSignature({
    secret,
    timestamp,
    method: req.method,
    path: reqPath,
    rawBody,
  });

  if (!safeEqualStrings(expected, signature)) {
    return { ok: false, status: 401, error: 'Invalid METAT5 service signature.' };
  }

  return { ok: true, status: 200, error: '' };
}

export function requireMetat5ServiceAuth(req: Request, res: Response, next: NextFunction): void {
  const check = verifyMetat5ServiceRequest(req as Request & { rawBody?: string });
  if (!check.ok) {
    res.status(check.status).json({ error: check.error, code: check.status === 503 ? 'METAT5_NOT_CONFIGURED' : 'SERVICE_AUTH_FAILED' });
    return;
  }
  next();
}

export async function recordMetat5Audit(params: {
  userId?: number | null;
  eventType: string;
  outcome: 'success' | 'denied' | 'error';
  ipAddress?: string;
  userAgent?: string;
  referenceId?: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await execute(
      `INSERT INTO metat5_audit_events (user_id, event_type, outcome, ip_address, user_agent, reference_id, details_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        params.userId ?? null,
        params.eventType.slice(0, 80),
        params.outcome,
        String(params.ipAddress || '').slice(0, 120),
        String(params.userAgent || '').slice(0, 240),
        params.referenceId ? String(params.referenceId).slice(0, 120) : null,
        JSON.stringify(params.details || {}),
      ]
    );
  } catch {
    // non-fatal audit write failure should not crash caller after rollback
  }
}
