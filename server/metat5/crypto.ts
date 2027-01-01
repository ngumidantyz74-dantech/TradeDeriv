import crypto from 'node:crypto';
import { isLoopbackOrPrivateHost } from '../config.ts';

export const HMAC_TIMESTAMP_TOLERANCE_SECONDS = 300;
export const NONCE_RE = /^[A-Za-z0-9_-]{16,128}$/;
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
export const ACCOUNT_REF_RE = /^MT5A_[A-F0-9]{12,32}$/;

export function sha256Hex(raw: string | Buffer): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export function buildMetaT5CanonicalString(params: {
  method: string;
  pathWithQuery: string;
  timestamp: string;
  nonce: string;
  rawBody: string | Buffer;
}): string {
  const method = params.method.trim().toUpperCase();
  const pathWithQuery = params.pathWithQuery.trim();
  const bodyHash = sha256Hex(params.rawBody ?? '');
  return [method, pathWithQuery, params.timestamp.trim(), params.nonce.trim(), bodyHash].join('\n');
}

export function signMetaT5Request(params: {
  secret: string;
  method: string;
  pathWithQuery: string;
  timestamp: string;
  nonce: string;
  rawBody: string | Buffer;
}): string {
  const canonical = buildMetaT5CanonicalString(params);
  const digest = crypto.createHmac('sha256', params.secret).update(canonical, 'utf8').digest('hex');
  return `v1=${digest}`;
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (!normA || !normB || normA.length !== normB.length) return false;
  if (!/^[0-9a-f]+$/.test(normA) || !/^[0-9a-f]+$/.test(normB)) return false;
  return crypto.timingSafeEqual(Buffer.from(normA, 'hex'), Buffer.from(normB, 'hex'));
}

export function verifyMetaT5Signature(params: {
  secret: string;
  signatureHeader: string;
  method: string;
  pathWithQuery: string;
  timestampHeader: string;
  nonceHeader: string;
  rawBody: string | Buffer;
  nowEpochSeconds?: number;
}): { ok: true } | { ok: false; code: string; error: string } {
  const tsStr = String(params.timestampHeader || '').trim();
  if (!/^\d{10,13}$/.test(tsStr)) {
    return { ok: false, code: 'INVALID_TIMESTAMP', error: 'Invalid X-MetaT5-Timestamp header' };
  }
  const tsSec = tsStr.length >= 13 ? Math.floor(Number(tsStr) / 1000) : Number(tsStr);
  const nowSec = params.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > HMAC_TIMESTAMP_TOLERANCE_SECONDS) {
    return { ok: false, code: 'TIMESTAMP_OUT_OF_RANGE', error: 'Request timestamp outside allowed ±300s window' };
  }

  const nonce = String(params.nonceHeader || '').trim();
  if (!NONCE_RE.test(nonce)) {
    return { ok: false, code: 'INVALID_NONCE', error: 'Invalid X-MetaT5-Nonce header' };
  }

  const rawSig = String(params.signatureHeader || '').trim();
  const strippedSig = rawSig.startsWith('v1=') ? rawSig.slice(3) : rawSig;
  if (!/^[0-9a-fA-F]{64}$/.test(strippedSig)) {
    return { ok: false, code: 'INVALID_SIGNATURE_FORMAT', error: 'Invalid X-MetaT5-Signature header format' };
  }

  const expected = signMetaT5Request({
    secret: params.secret,
    method: params.method,
    pathWithQuery: params.pathWithQuery,
    timestamp: tsStr,
    nonce,
    rawBody: params.rawBody,
  }).slice(3);

  if (!timingSafeHexEqual(strippedSig, expected)) {
    return { ok: false, code: 'INVALID_SIGNATURE', error: 'Request signature verification failed' };
  }

  return { ok: true };
}

export function generateSsoTicket(): string {
  return `td_sso_${crypto.randomBytes(32).toString('base64url')}`;
}

export function hashSsoTicket(rawTicket: string): string {
  return sha256Hex(rawTicket.trim());
}

export function generateMetaT5AccountRef(): string {
  return `MT5A_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

export function generateUid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}

export function toCents(amount: number): number {
  return Math.round(amount * 100);
}

export function fromCents(cents: number): number {
  return Number((cents / 100).toFixed(2));
}

export function parseStrictMoneyAmount(
  raw: unknown,
  opts: { allowZero?: boolean; max?: number } = {}
): number | null {
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(num)) return null;
  const max = opts.max ?? 1_000_000;
  const min = opts.allowZero ? 0 : 0.01;
  if (num < min || num > max) return null;
  // Reject amounts with more than 2 fractional decimal places
  const scaled = num * 100;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) return null;
  return fromCents(Math.round(scaled));
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = stableSortValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function computeRequestFingerprint(payload: Record<string, unknown>): string {
  return sha256Hex(JSON.stringify(stableSortValue(payload)));
}

export function buildMetaT5LaunchUrl(params: {
  baseUrl: string;
  callbackPath: string;
  ticket: string;
  accountRef: string;
  environment?: 'real' | 'demo';
  server?: string;
}): string {
  const parsed = new URL(params.baseUrl);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackOrPrivateHost(parsed.hostname))) {
    throw new Error('METAT5_BASE_URL must use https:// in non-local environments');
  }
  const safePath = params.callbackPath.startsWith('/') && !params.callbackPath.startsWith('//')
    ? params.callbackPath
    : '/sso/callback';
  const url = new URL(safePath, parsed.origin);
  const hashParts = [
    `ticket=${encodeURIComponent(params.ticket)}`,
    `account=${encodeURIComponent(params.accountRef)}`,
  ];
  if (params.environment) {
    hashParts.push(`mode=${encodeURIComponent(params.environment)}`);
  }
  if (params.server) {
    hashParts.push(`server=${encodeURIComponent(params.server)}`);
  }
  url.hash = hashParts.join('&');
  return url.toString();
}
