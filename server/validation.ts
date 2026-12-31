import crypto from 'node:crypto';

export const EMAIL_RE = /^[^\s@\r\n\0]+@[^\s@\r\n\0]+\.[^\s@\r\n\0]+$/;

export function parsePositiveIntId(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function parseBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(parsed)) return fallback;
  const floored = Math.trunc(parsed);
  if (floored < min) return min;
  if (floored > max) return max;
  return floored;
}

export function isSafeHttpUrl(raw: unknown, allowRelativeAsset = false): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\r\n\0]/.test(trimmed)) return false;

  if (allowRelativeAsset) {
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
      return !trimmed.includes('..');
    }
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function sanitizeExternalHref(raw: unknown, fallback = 'https://deriv.com'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function isSafeDerivWssUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\r\n\0]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'wss:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'red.derivws.com') return false;
    return /^(?:[a-z0-9-]+\.)*(?:derivws\.com|binaryws\.com|deriv\.com)$/.test(host);
  } catch {
    return false;
  }
}

export function stripHeaderControlChars(raw: unknown, maxLen = 256): string {
  return String(raw ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}
