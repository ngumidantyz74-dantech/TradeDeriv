import crypto from 'node:crypto';
import { config, isLoopbackOrPrivateHost } from './config.ts';
import { decryptToken, encryptToken } from './crypto.ts';
import { getSetting, setSetting } from './db.ts';

export interface ZuritradeBridgeStoredConfig {
  baseUrl?: string;
  encryptedSecret?: string;
  secretIv?: string;
  secretAuthTag?: string;
  enabled?: boolean;
  updatedAt?: string;
}

export interface EffectiveBridgeConfig {
  baseUrl: string;
  secret: string;
  envSecretActive: boolean;
  dbSecretSet: boolean;
  enabled: boolean;
}

const BRIDGE_SETTING_KEY = 'zuritrade_bridge';
const REQUEST_TIMEOUT_MS = 8500;

function isPrivateOrRestrictedIpv4OrV6(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (isLoopbackOrPrivateHost(h)) return true;
  if (
    h === '::1' ||
    h === '::' ||
    h.startsWith('fe80:') ||
    h.startsWith('fc') ||
    h.startsWith('fd') ||
    h.startsWith('::ffff:127.') ||
    h.startsWith('::ffff:10.') ||
    h.startsWith('::ffff:192.168.')
  ) {
    return true;
  }
  if (/^169\.254\.\d+\.\d+$/.test(h)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(h)) return true;
  if (/^0\.\d+\.\d+\.\d+$/.test(h)) return true;
  return false;
}

export function validateBridgeBaseUrl(rawUrl: string): { valid: boolean; origin?: string; error?: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Bridge base URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Bridge base URL must be a valid URL (e.g. https://zuritrade-inky.vercel.app).' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, error: 'Bridge URL must use https:// or http://.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Bridge URL must not include embedded credentials.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes('.') || isPrivateOrRestrictedIpv4OrV6(host)) {
    return { valid: false, error: 'Bridge URL must point to a valid public hostname.' };
  }
  if (parsed.protocol === 'http:') {
    return { valid: false, error: 'Bridge URL must use HTTPS in order to protect webhook credentials.' };
  }
  return { valid: true, origin: parsed.origin };
}

export function normalizeKenyaPhone(raw?: string | null): string {
  const cleaned = String(raw || '').trim().replace(/[\s\-()]/g, '');
  if (!cleaned) return '';
  if (/^\+254[17]\d{8}$/.test(cleaned)) {
    return `0${cleaned.slice(4)}`;
  }
  if (/^254[17]\d{8}$/.test(cleaned)) {
    return `0${cleaned.slice(3)}`;
  }
  if (/^[17]\d{8}$/.test(cleaned)) {
    return `0${cleaned}`;
  }
  if (/^0[17]\d{8}$/.test(cleaned)) {
    return cleaned;
  }
  const digits = cleaned.replace(/[^\d]/g, '');
  if (digits.length >= 9 && digits.length <= 15) {
    return cleaned.startsWith('+') ? `+${digits}` : digits;
  }
  return '';
}

export function buildPhoneCandidates(raw?: string | null): { rawCandidates: string[]; digitCandidates: string[] } {
  const rawSet = new Set<string>();
  const digitSet = new Set<string>();
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { rawCandidates: [], digitCandidates: [] };

  const add = (val: string) => {
    const v = val.trim();
    if (!v) return;
    rawSet.add(v);
    const d = v.replace(/[^\d]/g, '');
    if (d) digitSet.add(d);
  };

  add(trimmed);
  const local = normalizeKenyaPhone(trimmed);
  if (local) {
    add(local);
    if (/^0[17]\d{8}$/.test(local)) {
      const bare9 = local.slice(1);
      add(bare9);
      add(`254${bare9}`);
      add(`+254${bare9}`);
    }
  }
  return {
    rawCandidates: Array.from(rawSet),
    digitCandidates: Array.from(digitSet),
  };
}

export async function getEffectiveBridgeConfig(): Promise<EffectiveBridgeConfig> {
  const stored = await getSetting<ZuritradeBridgeStoredConfig>(BRIDGE_SETTING_KEY, {});
  const defaultBase = config.zuritradeWebhookUrl || 'https://zuritrade-inky.vercel.app';
  const candidateBase = String(stored.baseUrl || defaultBase).trim().replace(/\/+$/, '');
  const checkedUrl = validateBridgeBaseUrl(candidateBase);
  const resolvedBase = checkedUrl.valid && checkedUrl.origin ? checkedUrl.origin : defaultBase;

  let dbSecret = '';
  if (stored.encryptedSecret && stored.secretIv && stored.secretAuthTag) {
    try {
      dbSecret = decryptToken(stored.encryptedSecret, stored.secretIv, stored.secretAuthTag).trim();
    } catch {
      dbSecret = '';
    }
  }

  const envSecret = String(config.derivWebhookSecret || '').trim();
  const activeSecret = dbSecret || envSecret;

  return {
    baseUrl: resolvedBase,
    secret: activeSecret,
    envSecretActive: Boolean(envSecret),
    dbSecretSet: Boolean(dbSecret),
    enabled: stored.enabled !== false,
  };
}

export async function saveBridgeConfig(params: {
  baseUrl?: string;
  webhookSecret?: string;
  clearDbSecret?: boolean;
  enabled?: boolean;
}): Promise<EffectiveBridgeConfig> {
  const current = await getSetting<ZuritradeBridgeStoredConfig>(BRIDGE_SETTING_KEY, {});
  const next: ZuritradeBridgeStoredConfig = { ...current };

  if (params.baseUrl !== undefined) {
    const clean = String(params.baseUrl).trim().replace(/\/+$/, '');
    const check = validateBridgeBaseUrl(clean);
    if (!check.valid || !check.origin) {
      throw new Error(check.error || 'Invalid ZuriTrade bridge URL');
    }
    next.baseUrl = check.origin;
  }

  if (params.clearDbSecret) {
    delete next.encryptedSecret;
    delete next.secretIv;
    delete next.secretAuthTag;
  } else if (params.webhookSecret !== undefined && String(params.webhookSecret).trim() !== '') {
    const cleanSecret = String(params.webhookSecret).trim();
    if (cleanSecret.length < 8) {
      throw new Error('Webhook secret must be at least 8 characters long.');
    }
    const enc = encryptToken(cleanSecret);
    next.encryptedSecret = enc.encryptedToken;
    next.secretIv = enc.iv;
    next.secretAuthTag = enc.authTag;
  }

  if (params.enabled !== undefined) {
    next.enabled = Boolean(params.enabled);
  }

  next.updatedAt = new Date().toISOString();
  await setSetting(BRIDGE_SETTING_KEY, next);
  return getEffectiveBridgeConfig();
}

export async function verifyIncomingBridgeSecret(providedSecret: string | undefined): Promise<{
  ok: boolean;
  reason?: string;
}> {
  const incoming = String(providedSecret || '').trim();
  const cfg = await getEffectiveBridgeConfig();
  if (!cfg.secret) {
    return { ok: false, reason: 'Webhook secret is not configured on this server.' };
  }
  if (!incoming) {
    return { ok: false, reason: 'Missing x-deriv-secret header.' };
  }
  const expectedDigest = crypto.createHash('sha256').update(cfg.secret).digest();
  const providedDigest = crypto.createHash('sha256').update(incoming).digest();
  if (!crypto.timingSafeEqual(expectedDigest, providedDigest)) {
    return { ok: false, reason: 'Invalid webhook secret.' };
  }
  return { ok: true };
}

export async function notifyZuritradeBridge(payload: {
  event: 'deposit' | 'withdraw';
  userPhone: string;
  amountUsd: number;
  amountKsh?: number;
  reference: string;
}): Promise<{
  configured: boolean;
  ok: boolean;
  skipped?: boolean;
  status?: number;
  data?: any;
  error?: string;
}> {
  const cfg = await getEffectiveBridgeConfig();
  if (!cfg.enabled || !cfg.secret) {
    return { configured: false, ok: true, skipped: true };
  }

  const normalizedPhone = normalizeKenyaPhone(payload.userPhone);
  if (!normalizedPhone) {
    return {
      configured: true,
      ok: false,
      error: 'A valid M-Pesa phone number (e.g. 07XXXXXXXX) is required to sync with ZuriTrade Connect.',
    };
  }

  const urlCheck = validateBridgeBaseUrl(cfg.baseUrl);
  if (!urlCheck.valid || !urlCheck.origin) {
    return {
      configured: true,
      ok: false,
      error: urlCheck.error || 'Invalid ZuriTrade bridge URL configured.',
    };
  }

  const targetUrl = `${urlCheck.origin}/api/deriv/webhook`;
  const bodyPayload: Record<string, unknown> = {
    event: payload.event,
    userPhone: normalizedPhone,
    amountUsd: Number(payload.amountUsd.toFixed(2)),
    reference: payload.reference,
  };
  if (payload.event === 'deposit' && payload.amountKsh !== undefined && Number.isFinite(payload.amountKsh)) {
    bodyPayload.amountKsh = Number(payload.amountKsh.toFixed(2));
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const resp = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-deriv-secret': cfg.secret,
      },
      body: JSON.stringify(bodyPayload),
      signal: controller.signal,
    });

    const rawText = await resp.text();
    let parsed: any = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { raw: rawText };
      }
    }

    if (!resp.ok) {
      const errMsg =
        parsed?.error ||
        parsed?.message ||
        (typeof parsed?.raw === 'string' && parsed.raw.slice(0, 180)) ||
        `ZuriTrade bridge returned HTTP ${resp.status}`;
      return {
        configured: true,
        ok: false,
        status: resp.status,
        data: parsed,
        error: errMsg,
      };
    }

    return {
      configured: true,
      ok: true,
      status: resp.status,
      data: parsed,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      configured: true,
      ok: false,
      error: isAbort
        ? 'ZuriTrade Connect timed out while syncing this M-Pesa transaction.'
        : err instanceof Error
          ? err.message
          : 'Failed to connect to ZuriTrade Connect.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function pingZuritradeBridge(): Promise<{ ok: boolean; status?: number; url: string; error?: string }> {
  const cfg = await getEffectiveBridgeConfig();
  const check = validateBridgeBaseUrl(cfg.baseUrl);
  if (!check.valid || !check.origin) {
    return { ok: false, url: cfg.baseUrl, error: check.error || 'Invalid bridge URL' };
  }
  const healthUrl = `${check.origin}/api/health`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(healthUrl, { method: 'GET', signal: controller.signal });
    return { ok: resp.ok, status: resp.status, url: healthUrl, error: resp.ok ? undefined : `HTTP ${resp.status}` };
  } catch (err) {
    return {
      ok: false,
      url: healthUrl,
      error: err instanceof Error ? err.message : 'Unable to reach ZuriTrade Connect',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
