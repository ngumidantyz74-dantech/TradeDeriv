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
  merchantName?: string;
  accountNumber?: string;
  updatedAt?: string;
}

export interface EffectiveBridgeConfig {
  baseUrl: string;
  secret: string;
  envSecretActive: boolean;
  dbSecretSet: boolean;
  enabled: boolean;
  merchantName: string;
  accountNumber: string;
}

export const DEFAULT_MPESA_MERCHANT = 'NIZOR LIMITED';
export const DEFAULT_MPESA_ACCOUNT_REF = 'NIO-S001FMFI';
export const MPESA_BALANCE_CAP_KSH = 500000;
export const MAX_SINGLE_MPESA_TX_KSH = 250000;
export const DAILY_MPESA_LIMIT_KSH = 500000;
export const MIN_MPESA_WITHDRAW_USD = 5;
export const MAX_MPESA_WITHDRAW_USD = 1000;
export const MIN_MPESA_DEPOSIT_KSH = 10;
const DEFAULT_PRIMARY_BRIDGE_ORIGIN = 'https://zuri.dqianalyser.site';
const DEFAULT_FALLBACK_BRIDGE_ORIGIN = 'https://zuritrade-inky.vercel.app';

/**
 * Generates a unique, deterministic Paybill account reference per trader account
 * (e.g. NIO-S001GV8L, NIO-S002K9M4) while preserving any admin-configured prefix.
 */
export function deriveAccountMpesaRef(userId: number, templateOrPrefix?: string | null): string {
  const safeId = Math.max(1, Number(userId) || 1);
  const rawTemplate = String(templateOrPrefix || '').trim().toUpperCase();
  let basePrefix = 'NIO-S';
  if (rawTemplate && rawTemplate !== DEFAULT_MPESA_ACCOUNT_REF) {
    const m = rawTemplate.match(/^([A-Z0-9-]+?)\d{3,}[A-Z0-9]{3,}$/);
    basePrefix = m?.[1] || rawTemplate.slice(0, 6) || 'NIO-S';
  }
  const paddedSeq = String(safeId).padStart(3, '0');
  const digest = crypto
    .createHash('sha256')
    .update(`deriv-mpesa-acct:${safeId}:${basePrefix}`)
    .digest('hex')
    .toUpperCase();
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 4; i++) {
    const byte = parseInt(digest.slice(i * 2, i * 2 + 2), 16);
    suffix += alphabet[byte % alphabet.length];
  }
  return `${basePrefix}${paddedSeq}${suffix}`;
}

const BRIDGE_SETTING_KEY = 'zuritrade_bridge';
const REQUEST_TIMEOUT_MS = 8500;

export function formatKshPlain(amount: number): string {
  const num = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatKshCompact(amount: number): string {
  const num = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  const rounded = Math.round(num * 100) / 100;
  const isWhole = Math.abs(rounded - Math.round(rounded)) < 1e-6;
  return rounded.toLocaleString('en-US', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Standard Safaricom M-Pesa Paybill / Send Money tariff fee calculation (KSH).
 * For Ksh 650.00 -> Ksh 10.00 (matches Safaricom 501–1,000 tier).
 */
export function calculateMpesaFeeKsh(amountKsh: number): number {
  const amt = Number(amountKsh);
  if (!Number.isFinite(amt) || amt <= 0) return 0;
  if (amt <= 100) return 0;
  if (amt <= 500) return 7;
  if (amt <= 1000) return 10;
  if (amt <= 1500) return 15;
  if (amt <= 2500) return 23;
  if (amt <= 3500) return 33;
  if (amt <= 5000) return 53;
  if (amt <= 7500) return 78;
  if (amt <= 10000) return 90;
  if (amt <= 15000) return 100;
  if (amt <= 20000) return 105;
  return 108;
}

export function generateMpesaCode(): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const alnum = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let out = 'U';
  out += letters[crypto.randomInt(0, letters.length)];
  out += letters[crypto.randomInt(0, letters.length)];
  for (let i = 0; i < 7; i++) {
    out += alnum[crypto.randomInt(0, alnum.length)];
  }
  return out;
}

export function formatMpesaTimestamp(date: Date = new Date()): { dateStr: string; timeStr: string } {
  try {
    const dParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Nairobi',
      day: 'numeric',
      month: 'numeric',
      year: '2-digit',
    }).formatToParts(date);
    const day = dParts.find((p) => p.type === 'day')?.value || '1';
    const month = dParts.find((p) => p.type === 'month')?.value || '1';
    const year = dParts.find((p) => p.type === 'year')?.value || '26';
    const dateStr = `${day}/${month}/${year}`;

    const tParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Nairobi',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).formatToParts(date);
    const hour = tParts.find((p) => p.type === 'hour')?.value || '12';
    const minute = tParts.find((p) => p.type === 'minute')?.value || '00';
    const dayPeriod = (tParts.find((p) => p.type === 'dayPeriod')?.value || 'AM').toUpperCase();
    const timeStr = `${hour}:${minute} ${dayPeriod}`;
    return { dateStr, timeStr };
  } catch {
    const iso = date.toISOString();
    return { dateStr: iso.slice(0, 10), timeStr: iso.slice(11, 16) };
  }
}

export function formatMpesaSmsMessage(params: {
  kind: 'deposit' | 'withdraw' | 'p2p_sent' | 'p2p_received' | 'failed';
  code: string;
  amountKsh: number;
  merchantName?: string;
  counterpartyPhone?: string;
  accountRef?: string;
  newMpesaBalanceKsh: number;
  transactionCostKsh: number;
  dailyLimitRemaining: number;
  date?: Date;
}): string {
  const { dateStr, timeStr } = formatMpesaTimestamp(params.date || new Date());
  const merchant = (params.merchantName || DEFAULT_MPESA_MERCHANT).trim();
  const accountRef = (params.accountRef || DEFAULT_MPESA_ACCOUNT_REF).trim();
  const cPhone = String(params.counterpartyPhone || '').trim();
  const amtStr = formatKshPlain(params.amountKsh);
  const balStr = formatKshPlain(params.newMpesaBalanceKsh);
  const costStr = formatKshPlain(params.transactionCostKsh);
  const limitStr = formatKshPlain(params.dailyLimitRemaining);

  if (params.kind === 'deposit') {
    return `${params.code} Confirmed. Ksh${amtStr} sent to ${merchant} for account ${accountRef} on ${dateStr} at ${timeStr} New M-PESA balance is Ksh${balStr}. Transaction cost, Ksh${costStr}.Amount you can transact within the day is ${limitStr}. See all your balances now https://saf.cx/kWQpy`;
  }
  if (params.kind === 'p2p_sent') {
    return `${params.code} Confirmed. Ksh${amtStr} sent to ${merchant}${cPhone ? ` ${cPhone}` : ''} on ${dateStr} at ${timeStr}. New M-PESA balance is Ksh${balStr}. Transaction cost, Ksh${costStr}. Amount you can transact within the day is ${limitStr}. See all your balances now https://saf.cx/iqlzU`;
  }
  if (params.kind === 'p2p_received') {
    return `${params.code} Confirmed.You have received Ksh${amtStr} from ${merchant}${cPhone ? ` ${cPhone}` : ''} on ${dateStr} at ${timeStr} New M-PESA balance is Ksh${balStr}. Invest & earn daily interest with ZIIDI on https://saf.cx/cF6ir`;
  }
  if (params.kind === 'failed') {
    return `Failed. Insufficient funds in your M-PESA account as well as Fuliza M-PESA to send KSH${amtStr}. Your M-PESA balance KSH${balStr}. See all your balances now https://saf.cx/IPkcC.`;
  }
  return `${params.code} Confirmed. You have received Ksh${amtStr} from ${merchant} on ${dateStr} at ${timeStr} New M-PESA balance is Ksh${balStr}. Amount you can transact within the day is ${limitStr}. See all your balances now https://saf.cx/kWQpy`;
}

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
    return { valid: false, error: 'Bridge base URL must be a valid URL (e.g. https://zuri.dqianalyser.site).' };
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
  const defaultBase = config.zuritradeWebhookUrl || 'https://zuri.dqianalyser.site';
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

  const merchantName = String(stored.merchantName || DEFAULT_MPESA_MERCHANT).trim() || DEFAULT_MPESA_MERCHANT;
  const accountNumber = String(stored.accountNumber || DEFAULT_MPESA_ACCOUNT_REF).trim() || DEFAULT_MPESA_ACCOUNT_REF;

  return {
    baseUrl: resolvedBase,
    secret: activeSecret,
    envSecretActive: Boolean(envSecret),
    dbSecretSet: Boolean(dbSecret),
    enabled: stored.enabled !== false,
    merchantName,
    accountNumber,
  };
}

export async function saveBridgeConfig(params: {
  baseUrl?: string;
  webhookSecret?: string;
  clearDbSecret?: boolean;
  enabled?: boolean;
  merchantName?: string;
  accountNumber?: string;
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
  if (params.merchantName !== undefined) {
    const cleanMerchant = String(params.merchantName).trim().slice(0, 60);
    if (cleanMerchant) next.merchantName = cleanMerchant;
  }
  if (params.accountNumber !== undefined) {
    const cleanAcc = String(params.accountNumber).trim().slice(0, 40);
    if (cleanAcc) next.accountNumber = cleanAcc;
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

export interface ZuritradeUserPreview {
  reachable: boolean;
  mpesaBalance: number | null;
  mpesaBalanceCapKsh: number;
  maxSingleTxKsh: number;
  dailyLimitKsh: number;
  dailyUsedKsh: number | null;
  remainingReceivableKsh: number | null;
  remainingDailySendKsh: number | null;
  minWithdrawUsd: number;
  maxWithdrawUsd: number;
  minDepositKsh: number;
  accountRef?: string;
  merchantName?: string;
  userName?: string;
  pinRequired?: boolean;
  verified?: boolean;
}

async function fetchBridgeJsonWithDefaultFallback(
  primaryOrigin: string,
  pathAndQuery: string,
  secret: string,
  timeoutMs: number
): Promise<Response | null> {
  const tryFetch = async (origin: string) => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(`${origin}${pathAndQuery}`, {
        method: 'GET',
        headers: {
          'x-deriv-secret': secret,
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }
  };

  try {
    return await tryFetch(primaryOrigin);
  } catch {
    if (primaryOrigin === DEFAULT_PRIMARY_BRIDGE_ORIGIN) {
      try {
        return await tryFetch(DEFAULT_FALLBACK_BRIDGE_ORIGIN);
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function fetchZuritradeUserPreview(params: {
  userPhone: string;
}): Promise<ZuritradeUserPreview | null> {
  const cfg = await getEffectiveBridgeConfig();
  if (!cfg.enabled || !cfg.secret) return null;
  const normalizedPhone = normalizeKenyaPhone(params.userPhone);
  if (!normalizedPhone) return null;
  const check = validateBridgeBaseUrl(cfg.baseUrl);
  if (!check.valid || !check.origin) return null;

  try {
    const resp = await fetchBridgeJsonWithDefaultFallback(
      check.origin,
      `/api/deriv/account?userPhone=${encodeURIComponent(normalizedPhone)}`,
      cfg.secret,
      4000
    );
    if (!resp || !resp.ok) return null;
    const rawData: any = await resp.json().catch(() => null);
    if (!rawData || typeof rawData !== 'object') return null;
    const data = rawData.account && typeof rawData.account === 'object' ? { ...rawData, ...rawData.account } : rawData;

    const rawBal = data.mpesaBalance ?? data.balanceKsh ?? data.balance ?? data.newBalanceKsh;
    const mpesaBalance =
      rawBal !== undefined && rawBal !== null && Number.isFinite(Number(rawBal)) ? Number(rawBal) : null;

    const mpesaBalanceCapKsh =
      Number.isFinite(Number(data.mpesaBalanceCapKsh)) && Number(data.mpesaBalanceCapKsh) > 0
        ? Number(data.mpesaBalanceCapKsh)
        : MPESA_BALANCE_CAP_KSH;

    const maxSingleTxKsh =
      Number.isFinite(Number(data.maxSingleTxKsh)) && Number(data.maxSingleTxKsh) > 0
        ? Number(data.maxSingleTxKsh)
        : MAX_SINGLE_MPESA_TX_KSH;

    const dailyLimitKsh =
      Number.isFinite(Number(data.dailyLimitKsh)) && Number(data.dailyLimitKsh) > 0
        ? Number(data.dailyLimitKsh)
        : DAILY_MPESA_LIMIT_KSH;

    const rawUsed = data.dailyUsedKsh ?? data.dailySpentKsh;
    const dailyUsedKsh =
      rawUsed !== undefined && rawUsed !== null && Number.isFinite(Number(rawUsed)) ? Number(rawUsed) : null;

    const rawRecv = data.remainingReceivableKsh;
    const remainingReceivableKsh =
      rawRecv !== undefined && rawRecv !== null && Number.isFinite(Number(rawRecv))
        ? Math.max(0, Number(rawRecv))
        : mpesaBalance !== null
          ? Number(Math.max(0, mpesaBalanceCapKsh - mpesaBalance).toFixed(2))
          : null;

    const rawDailyRem = data.remainingDailySendKsh ?? data.dailyLimitRemaining;
    const remainingDailySendKsh =
      rawDailyRem !== undefined && rawDailyRem !== null && Number.isFinite(Number(rawDailyRem))
        ? Math.max(0, Number(rawDailyRem))
        : dailyUsedKsh !== null
          ? Number(Math.max(0, dailyLimitKsh - dailyUsedKsh).toFixed(2))
          : null;

    const minWithdrawUsd =
      Number.isFinite(Number(data.minWithdrawUsd)) && Number(data.minWithdrawUsd) > 0
        ? Number(data.minWithdrawUsd)
        : MIN_MPESA_WITHDRAW_USD;

    const maxWithdrawUsd =
      Number.isFinite(Number(data.maxWithdrawUsd)) && Number(data.maxWithdrawUsd) > 0
        ? Number(data.maxWithdrawUsd)
        : MAX_MPESA_WITHDRAW_USD;

    const minDepositKsh =
      Number.isFinite(Number(data.minDepositKsh)) && Number(data.minDepositKsh) > 0
        ? Number(data.minDepositKsh)
        : MIN_MPESA_DEPOSIT_KSH;

    return {
      reachable: true,
      mpesaBalance,
      mpesaBalanceCapKsh,
      maxSingleTxKsh,
      dailyLimitKsh,
      dailyUsedKsh,
      remainingReceivableKsh,
      remainingDailySendKsh,
      minWithdrawUsd,
      maxWithdrawUsd,
      minDepositKsh,
      accountRef: typeof data.accountRef === 'string' ? data.accountRef : undefined,
      merchantName: typeof data.merchantName === 'string' ? data.merchantName : undefined,
      userName: typeof data.userName === 'string' ? data.userName : undefined,
      pinRequired: data.pinRequired !== false,
      verified: data.verified !== false,
    };
  } catch {
    return null;
  }
}

export async function fetchZuritradeTransactions(params: {
  userPhone: string;
}): Promise<any[]> {
  const cfg = await getEffectiveBridgeConfig();
  if (!cfg.enabled || !cfg.secret) return [];
  const normalizedPhone = normalizeKenyaPhone(params.userPhone);
  if (!normalizedPhone) return [];
  const check = validateBridgeBaseUrl(cfg.baseUrl);
  if (!check.valid || !check.origin) return [];

  try {
    const resp = await fetchBridgeJsonWithDefaultFallback(
      check.origin,
      `/api/deriv/transactions?userPhone=${encodeURIComponent(normalizedPhone)}`,
      cfg.secret,
      3600
    );
    if (!resp || !resp.ok) return [];
    const data: any = await resp.json().catch(() => null);
    if (!data) return [];
    if (Array.isArray(data)) return data;
    if (Array.isArray(data.transactions)) return data.transactions;
    if (Array.isArray(data.messages)) return data.messages;
    if (Array.isArray(data.items)) return data.items;
    return [];
  } catch {
    return [];
  }
}

export async function notifyZuritradeBridge(payload: {
  event: 'deposit' | 'withdraw';
  userPhone: string;
  amountUsd: number;
  amountKsh?: number;
  kesRate?: number;
  reference: string;
  pin?: string;
  transactionCostKsh?: number;
  merchantName?: string;
  accountRef?: string;
  mpesaCode?: string;
  dailyLimitRemaining?: number;
  requirePinVerify?: boolean;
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
    merchantName: payload.merchantName || cfg.merchantName,
    accountRef: payload.accountRef || cfg.accountNumber,
  };
  if (payload.amountKsh !== undefined && Number.isFinite(payload.amountKsh)) {
    bodyPayload.amountKsh = Number(payload.amountKsh.toFixed(2));
  }
  if (payload.kesRate !== undefined && Number.isFinite(payload.kesRate) && payload.kesRate > 0) {
    bodyPayload.kesRate = Number(payload.kesRate.toFixed(4));
  }
  if (payload.transactionCostKsh !== undefined && Number.isFinite(payload.transactionCostKsh)) {
    bodyPayload.transactionCostKsh = Number(payload.transactionCostKsh.toFixed(2));
  }
  if (payload.dailyLimitRemaining !== undefined && Number.isFinite(payload.dailyLimitRemaining)) {
    bodyPayload.dailyLimitRemaining = Number(payload.dailyLimitRemaining.toFixed(2));
  }
  if (payload.mpesaCode) {
    bodyPayload.mpesaCode = payload.mpesaCode;
  }
  if (payload.pin) {
    bodyPayload.pin = payload.pin;
  }
  if (payload.requirePinVerify) {
    bodyPayload.requirePinVerify = true;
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
