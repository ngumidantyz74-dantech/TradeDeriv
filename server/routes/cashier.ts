import crypto from 'node:crypto';
import { Router } from 'express';
import { pool, query, queryOne, execute, requireDb, addNotification, getSetting } from '../db.ts';
import { config } from '../config.ts';
import { randomId, decryptToken } from '../crypto.ts';
import { sendTransactionalEmail } from '../email-service.ts';
import {
  buildDerivDarkEmailHtml,
  buildWithdrawPendingAlertEmailHtml,
  buildWithdrawSuccessfulEmailHtml,
  buildWithdrawCancelledEmailHtml,
} from '../deriv-email-template.ts';
import { requireAuth, invalidateAuthUserCache, type AuthRequest } from '../middleware/auth.ts';
import { derivWs, derivRestRequest } from '../deriv-client.ts';
import { parseBoundedInt } from '../validation.ts';
import { computeRequestFingerprint } from '../metat5/crypto.ts';
import {
  assertIdempotencyKey,
  MetaT5Error,
  syncAllocationInTx,
  verifyAndDebitAllocationInTx,
} from '../metat5/service.ts';
import {
  syncTerminalAccountBalanceAfterTransfer,
  syncTerminalAccountBalanceInTx,
  broadcastTerminalAccountBalanceSync,
} from '../terminal/engine.ts';
import {
  buildPhoneCandidates,
  calculateMpesaFeeKsh,
  DAILY_MPESA_LIMIT_KSH,
  DEFAULT_MPESA_MERCHANT,
  deriveAccountMpesaRef,
  fetchZuritradeTransactions,
  fetchZuritradeUserPreview,
  formatKshCompact,
  formatKshPlain,
  formatMpesaSmsMessage,
  formatMpesaTimestamp,
  generateMpesaCode,
  getEffectiveBridgeConfig,
  MAX_MPESA_WITHDRAW_USD,
  MAX_SINGLE_MPESA_TX_KSH,
  MIN_MPESA_DEPOSIT_KSH,
  MIN_MPESA_WITHDRAW_USD,
  MPESA_BALANCE_CAP_KSH,
  normalizeKenyaPhone,
  notifyZuritradeBridge,
  verifyIncomingBridgeSecret,
  type ZuritradeUserPreview,
} from '../zuritrade-bridge.ts';

const router = Router();
const MAX_CASHIER_AMOUNT = 10_000_000;

async function getLiveKesRate(): Promise<number> {
  const globalCfg = await getSetting<{ kesRate?: number }>('global', {});
  const parsed = Number(globalCfg?.kesRate);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return 130;
}

function hashWithdrawOtp(email: string, code: string): string {
  return crypto
    .createHmac('sha256', config.jwtSecret)
    .update(`${email.trim().toLowerCase()}:withdraw:${code.trim()}`)
    .digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function verifyWithdrawOtpCode(
  dbClient: { query: (sql: string, params?: any[]) => Promise<any> },
  email: string,
  code: string,
  consume: boolean
): Promise<{ ok: boolean; error?: string }> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanCode = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) {
    return { ok: false, error: 'Enter the 6-digit email verification code.' };
  }
  const latest = await dbClient.query(
    `SELECT id, code_hash, expires_at, verified_at, COALESCE(attempts, 0) AS attempts
     FROM email_verification_codes
     WHERE email = $1 AND purpose = 'withdraw'
     ORDER BY created_at DESC LIMIT 1`,
    [cleanEmail]
  );
  const row = latest.rows?.[0];
  if (!row) {
    return { ok: false, error: 'Request a 6-digit verification code first.' };
  }
  if (row.verified_at) {
    return { ok: false, error: 'This verification code has already been used. Request a new code.' };
  }
  if (Number(row.attempts || 0) >= 5) {
    return { ok: false, error: 'Too many invalid attempts. Please request a new code.' };
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    return { ok: false, error: 'Verification code expired. Please resend a new code.' };
  }
  const expectedHash = hashWithdrawOtp(cleanEmail, cleanCode);
  if (!safeEqualHex(String(row.code_hash || ''), expectedHash)) {
    await dbClient.query('UPDATE email_verification_codes SET attempts = COALESCE(attempts, 0) + 1 WHERE id = $1', [row.id]).catch(() => {});
    return { ok: false, error: 'Invalid 6-digit verification code.' };
  }
  if (consume) {
    await dbClient.query('UPDATE email_verification_codes SET verified_at = NOW() WHERE id = $1', [row.id]);
  }
  return { ok: true };
}

async function getUserDailyMpesaVolumeKsh(dbClient: { query: (sql: string, params?: any[]) => Promise<any> }, userId: number): Promise<number> {
  try {
    const r = await dbClient.query(
      `SELECT metadata_json FROM cashier_transactions
       WHERE user_id = $1 AND status = 'completed' AND created_at >= CURRENT_DATE
         AND (provider = 'zuritrade' OR LOWER(COALESCE(method, '')) LIKE '%m-pesa%')`,
      [userId]
    );
    let total = 0;
    for (const row of r.rows || []) {
      const meta = typeof row.metadata_json === 'string'
        ? parseJsonObj<Record<string, any>>(row.metadata_json, {})
        : (row.metadata_json || {});
      const amt = Number(meta.amountKsh ?? 0);
      const fee = Number(meta.transactionCostKsh ?? 0);
      if (Number.isFinite(amt) && amt > 0) total += amt;
      if (Number.isFinite(fee) && fee > 0) total += fee;
    }
    return Number(total.toFixed(2));
  } catch {
    return 0;
  }
}

async function getUserLastKnownMpesaBalanceKsh(dbClient: { query: (sql: string, params?: any[]) => Promise<any> }, userId: number): Promise<number | null> {
  try {
    const ledgerRes = await dbClient.query(
      `SELECT new_balance_ksh FROM mpesa_sms_ledger
       WHERE user_id = $1 AND new_balance_ksh IS NOT NULL
       ORDER BY tx_timestamp DESC, id DESC LIMIT 1`,
      [userId]
    );
    const ledgerBal = ledgerRes.rows?.[0]?.new_balance_ksh;
    if (ledgerBal !== undefined && ledgerBal !== null && Number.isFinite(Number(ledgerBal))) {
      return Number(ledgerBal);
    }

    const r = await dbClient.query(
      `SELECT metadata_json FROM cashier_transactions
       WHERE user_id = $1 AND status = 'completed'
         AND (provider = 'zuritrade' OR LOWER(COALESCE(method, '')) LIKE '%m-pesa%')
       ORDER BY id DESC LIMIT 12`,
      [userId]
    );
    for (const row of r.rows || []) {
      const meta = typeof row.metadata_json === 'string'
        ? parseJsonObj<Record<string, any>>(row.metadata_json, {})
        : (row.metadata_json || {});
      const bal = meta.newMpesaBalanceKsh ?? meta.mpesaBalanceKsh;
      if (bal !== undefined && bal !== null && Number.isFinite(Number(bal))) {
        return Number(bal);
      }
    }
    return null;
  } catch {
    return null;
  }
}

interface ResolvedMpesaLimits {
  reachable: boolean;
  mpesaBalance: number | null;
  mpesaBalanceCapKsh: number;
  maxSingleTxKsh: number;
  dailyLimitKsh: number;
  dailyUsedKsh: number;
  remainingReceivableKsh: number | null;
  remainingDailySendKsh: number;
  minWithdrawUsd: number;
  maxWithdrawUsd: number;
  minDepositKsh: number;
  zuriPreview: ZuritradeUserPreview | null;
}

async function resolveMpesaLimitsForUser(
  dbClient: { query: (sql: string, params?: any[]) => Promise<any> },
  userId: number,
  userPhone?: string
): Promise<ResolvedMpesaLimits> {
  const [todayUsedKsh, lastKnownBal, zuriPreview] = await Promise.all([
    getUserDailyMpesaVolumeKsh(dbClient, userId),
    getUserLastKnownMpesaBalanceKsh(dbClient, userId),
    userPhone ? fetchZuritradeUserPreview({ userPhone }) : Promise.resolve(null),
  ]);

  const mpesaBalanceCapKsh = zuriPreview?.mpesaBalanceCapKsh ?? MPESA_BALANCE_CAP_KSH;
  const maxSingleTxKsh = zuriPreview?.maxSingleTxKsh ?? MAX_SINGLE_MPESA_TX_KSH;
  const dailyLimitKsh = zuriPreview?.dailyLimitKsh ?? DAILY_MPESA_LIMIT_KSH;
  const mpesaBalance =
    zuriPreview?.mpesaBalance !== null && zuriPreview?.mpesaBalance !== undefined
      ? zuriPreview.mpesaBalance
      : lastKnownBal;
  const dailyUsedKsh =
    zuriPreview?.dailyUsedKsh !== null && zuriPreview?.dailyUsedKsh !== undefined
      ? zuriPreview.dailyUsedKsh
      : todayUsedKsh;
  const remainingReceivableKsh =
    zuriPreview?.remainingReceivableKsh !== null && zuriPreview?.remainingReceivableKsh !== undefined
      ? zuriPreview.remainingReceivableKsh
      : mpesaBalance !== null
        ? Number(Math.max(0, mpesaBalanceCapKsh - mpesaBalance).toFixed(2))
        : null;
  const remainingDailySendKsh =
    zuriPreview?.remainingDailySendKsh !== null && zuriPreview?.remainingDailySendKsh !== undefined
      ? zuriPreview.remainingDailySendKsh
      : Number(Math.max(0, dailyLimitKsh - dailyUsedKsh).toFixed(2));

  return {
    reachable: Boolean(zuriPreview?.reachable),
    mpesaBalance,
    mpesaBalanceCapKsh,
    maxSingleTxKsh,
    dailyLimitKsh,
    dailyUsedKsh,
    remainingReceivableKsh,
    remainingDailySendKsh,
    minWithdrawUsd: zuriPreview?.minWithdrawUsd ?? MIN_MPESA_WITHDRAW_USD,
    maxWithdrawUsd: zuriPreview?.maxWithdrawUsd ?? MAX_MPESA_WITHDRAW_USD,
    minDepositKsh: zuriPreview?.minDepositKsh ?? MIN_MPESA_DEPOSIT_KSH,
    zuriPreview,
  };
}

function extractZuriResponseFields(raw: any): {
  mpesaBalanceKsh: number | null;
  transactionCostKsh: number | null;
  dailyLimitRemaining: number | null;
  mpesaCode: string | null;
  merchantName: string | null;
  accountRef: string | null;
  smsBody: string | null;
} {
  if (!raw || typeof raw !== 'object') {
    return {
      mpesaBalanceKsh: null,
      transactionCostKsh: null,
      dailyLimitRemaining: null,
      mpesaCode: null,
      merchantName: null,
      accountRef: null,
      smsBody: null,
    };
  }
  const src = raw.data && typeof raw.data === 'object' ? { ...raw.data, ...raw } : raw;
  const rawBal = src.newMpesaBalance ?? src.newMpesaBalanceKsh ?? src.mpesaBalance ?? src.newBalanceKsh ?? src.balanceKsh ?? src.newBalance;
  const rawCost = src.transactionCost ?? src.transactionCostKsh ?? src.feeKsh ?? src.costKsh;
  const rawLimit = src.dailyLimitRemaining ?? src.remainingDailyLimit ?? src.dailyRemaining;
  const mpesaCode = typeof (src.mpesaCode || src.receiptCode) === 'string' ? String(src.mpesaCode || src.receiptCode).trim() : null;
  const merchantName = typeof src.merchantName === 'string' && src.merchantName.trim() ? src.merchantName.trim() : null;
  const accountRef = typeof (src.accountRef || src.accountNumber) === 'string' && String(src.accountRef || src.accountNumber).trim()
    ? String(src.accountRef || src.accountNumber).trim()
    : null;
  const smsBody = typeof (src.mpesaMessage || src.smsBody) === 'string' && String(src.mpesaMessage || src.smsBody).trim()
    ? String(src.mpesaMessage || src.smsBody).trim()
    : null;

  return {
    mpesaBalanceKsh: rawBal !== undefined && rawBal !== null && Number.isFinite(Number(rawBal)) ? Number(rawBal) : null,
    transactionCostKsh: rawCost !== undefined && rawCost !== null && Number.isFinite(Number(rawCost)) ? Number(rawCost) : null,
    dailyLimitRemaining: rawLimit !== undefined && rawLimit !== null && Number.isFinite(Number(rawLimit)) ? Number(rawLimit) : null,
    mpesaCode: mpesaCode || null,
    merchantName,
    accountRef,
    smsBody,
  };
}

interface MpesaSmsLedgerInput {
  userId?: number | null;
  userPhone?: string;
  mpesaCode?: string;
  direction: 'in' | 'out' | 'failed';
  counterpartyName: string;
  counterpartyPhone?: string;
  accountRef?: string;
  amountKsh: number;
  feeKsh?: number;
  newBalanceKsh?: number | null;
  dailyLimitRemaining?: number | null;
  smsBody: string;
  source?: string;
  referenceId?: string;
  popupDismissed?: boolean;
  txTimestamp?: Date | string;
}

async function recordMpesaSmsEntry(
  dbClient: { query: (sql: string, params?: any[]) => Promise<any> },
  entry: MpesaSmsLedgerInput
): Promise<any | null> {
  const cleanPhone = normalizeKenyaPhone(entry.userPhone || '') || String(entry.userPhone || '').trim();
  const ref = String(entry.referenceId || '').trim().slice(0, 80);
  const ts = entry.txTimestamp ? new Date(entry.txTimestamp) : new Date();
  const safeTs = Number.isNaN(ts.getTime()) ? new Date() : ts;
  const popupDismissed = entry.popupDismissed !== undefined ? Boolean(entry.popupDismissed) : entry.direction === 'failed';

  if (entry.userId && ref && cleanPhone) {
    await dbClient
      .query(
        `UPDATE mpesa_sms_ledger
         SET user_id = $1
         WHERE user_id IS NULL AND user_phone = $2 AND reference_id = $3`,
        [entry.userId, cleanPhone, ref]
      )
      .catch(() => {});
  }

  const r = await dbClient.query(
    `INSERT INTO mpesa_sms_ledger (
       user_id, user_phone, mpesa_code, direction, counterparty_name, counterparty_phone,
       account_ref, amount_ksh, fee_ksh, new_balance_ksh, daily_limit_remaining,
       sms_body, source, reference_id, popup_dismissed, tx_timestamp
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     ON CONFLICT (COALESCE(user_id, 0), user_phone, reference_id) WHERE reference_id <> ''
     DO UPDATE SET
       sms_body = EXCLUDED.sms_body,
       new_balance_ksh = COALESCE(EXCLUDED.new_balance_ksh, mpesa_sms_ledger.new_balance_ksh),
       daily_limit_remaining = COALESCE(EXCLUDED.daily_limit_remaining, mpesa_sms_ledger.daily_limit_remaining),
       mpesa_code = CASE WHEN EXCLUDED.mpesa_code <> '' THEN EXCLUDED.mpesa_code ELSE mpesa_sms_ledger.mpesa_code END
     RETURNING id, user_id, user_phone, mpesa_code, direction, counterparty_name, counterparty_phone,
               account_ref, amount_ksh, fee_ksh, new_balance_ksh, daily_limit_remaining,
               sms_body, source, reference_id, popup_dismissed, tx_timestamp, created_at`,
    [
      entry.userId ?? null,
      cleanPhone,
      String(entry.mpesaCode || '').trim(),
      entry.direction,
      String(entry.counterpartyName || DEFAULT_MPESA_MERCHANT).trim().slice(0, 120),
      String(entry.counterpartyPhone || '').trim().slice(0, 40),
      String(entry.accountRef || '').trim().slice(0, 80),
      Number(Number(entry.amountKsh || 0).toFixed(2)),
      Number(Number(entry.feeKsh || 0).toFixed(2)),
      entry.newBalanceKsh !== undefined && entry.newBalanceKsh !== null && Number.isFinite(Number(entry.newBalanceKsh))
        ? Number(Number(entry.newBalanceKsh).toFixed(2))
        : null,
      entry.dailyLimitRemaining !== undefined && entry.dailyLimitRemaining !== null && Number.isFinite(Number(entry.dailyLimitRemaining))
        ? Number(Number(entry.dailyLimitRemaining).toFixed(2))
        : null,
      String(entry.smsBody || '').trim(),
      String(entry.source || 'deriv').trim().slice(0, 40),
      ref,
      popupDismissed,
      safeTs.toISOString(),
    ]
  );
  return r.rows?.[0] || null;
}

function serializeMpesaSmsRow(row: any) {
  const newBalanceKsh =
    row.new_balance_ksh !== null && row.new_balance_ksh !== undefined ? Number(row.new_balance_ksh) : null;
  const feeKsh = Number(row.fee_ksh || 0);
  const referenceId = String(row.reference_id || '');
  return {
    id: Number(row.id),
    userId: row.user_id !== null && row.user_id !== undefined ? Number(row.user_id) : null,
    userPhone: String(row.user_phone || ''),
    mpesaCode: String(row.mpesa_code || ''),
    direction: row.direction === 'in' || row.direction === 'failed' ? row.direction : 'out',
    counterpartyName: String(row.counterparty_name || DEFAULT_MPESA_MERCHANT),
    counterpartyPhone: String(row.counterparty_phone || ''),
    accountRef: String(row.account_ref || ''),
    amountKsh: Number(row.amount_ksh || 0),
    feeKsh,
    transactionCostKsh: feeKsh,
    newBalanceKsh,
    newMpesaBalanceKsh: newBalanceKsh,
    dailyLimitRemaining:
      row.daily_limit_remaining !== null && row.daily_limit_remaining !== undefined
        ? Number(row.daily_limit_remaining)
        : null,
    smsBody: String(row.sms_body || ''),
    source: String(row.source || 'deriv'),
    referenceId,
    reference: referenceId,
    txTimestamp: row.tx_timestamp ? new Date(row.tx_timestamp).toISOString() : new Date().toISOString(),
  };
}

type ModeKey = 'real' | 'demo';
type WalletBucket = 'main_usd' | 'options' | 'mt5_standard' | 'mt5_gold' | 'exchange_usdt';

function parseJsonObj<T>(raw: string | null | undefined, fallback: T): T {
  try {
    return { ...fallback, ...(JSON.parse(raw || '{}') || {}) };
  } catch {
    return { ...fallback };
  }
}

function normalizeWalletBucket(label: string): WalletBucket {
  const s = String(label || '').trim().toLowerCase();
  if (s === 'main_usd' || s.includes('usd wallet') || s.includes('us dollar') || s === 'main wallet' || s === 'wallet') {
    return 'main_usd';
  }
  if (s.includes('gold') || s.includes('swap') || s.includes('ctrader')) return 'mt5_gold';
  if (s.includes('standard') || s.includes('mt5') || s.includes('zero') || s.includes('fin') || s.includes('cfd')) {
    return 'mt5_standard';
  }
  if (s.includes('exchange') || s.includes('dxn') || s.includes('usdt')) return 'exchange_usdt';
  if (s.includes('option') || s === 'options' || s.startsWith('cr') || s.startsWith('vr')) return 'options';
  return 'main_usd';
}

function bucketDisplayName(bucket: WalletBucket): string {
  switch (bucket) {
    case 'main_usd':
      return 'USD Wallet';
    case 'options':
      return 'Options';
    case 'mt5_standard':
      return 'MT5 Standard';
    case 'mt5_gold':
      return 'MT5 Gold';
    case 'exchange_usdt':
      return 'Deriv Exchange';
    default:
      return 'USD Wallet';
  }
}

async function getUserAuthToken(userId: number): Promise<string | null> {
  const row = await queryOne<{ encrypted_token: string; token_iv: string; token_auth_tag: string }>(
    'SELECT encrypted_token, token_iv, token_auth_tag FROM account_authorizations WHERE user_id = $1 AND revoked_at IS NULL ORDER BY id DESC LIMIT 1',
    [userId]
  );
  if (!row) return null;
  try {
    return decryptToken(row.encrypted_token, row.token_iv, row.token_auth_tag);
  } catch {
    return null;
  }
}

router.get('/cashier/wallets', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const user = await queryOne<any>(
    `SELECT virtual_workspace_balance, real_wallets_json, demo_wallets_json,
            exchange_balances_json, real_exchange_balances_json, preferred_currency, role
     FROM users WHERE id = $1`,
    [req.user!.id]
  );
  const accounts = await query<any>(
    `SELECT id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual,
            last_known_balance as balance, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin, status
     FROM connected_accounts WHERE user_id = $1 AND status = 'active'`,
    [req.user!.id]
  );

  const realWallets = parseJsonObj(user?.real_wallets_json, {
    main_usd: 0,
    options: 0,
    mt5_standard: 0,
    mt5_gold: 0,
    exchange_usdt: 0,
  });
  const demoWallets = parseJsonObj(user?.demo_wallets_json, {
    main_usd: Number(user?.virtual_workspace_balance ?? 0),
    options: 0,
    mt5_standard: 0,
    mt5_gold: 0,
    exchange_usdt: 0,
  });
  const exchangeBalances = parseJsonObj(user?.exchange_balances_json, { USDT: 0, USDC: 0, BTC: 0, ETH: 0 });
  const realExchangeBalances = parseJsonObj(user?.real_exchange_balances_json, { USDT: 0, USDC: 0, BTC: 0, ETH: 0 });

  const realAccounts = accounts.filter((a) => !a.is_virtual);
  const demoAccounts = accounts.filter((a) => a.is_virtual);

  const realMainUsd = Number(Number(realWallets.main_usd || 0).toFixed(2));
  const realOptionsAccs = realAccounts.filter((a) => a.platform === 'deriv' || !a.platform);
  const realOptionsBal =
    realOptionsAccs.length > 0 && !realOptionsAccs.some((a) => Boolean(a.balance_locked_by_admin))
      ? Number(realOptionsAccs.reduce((acc, a) => acc + Number(a.last_known_balance ?? a.balance ?? 0), 0).toFixed(2))
      : Number(realWallets.options || 0);

  const totalRealUsd = Number(
    (
      realMainUsd +
      realOptionsBal +
      Number(realWallets.mt5_standard || 0) +
      Number(realWallets.mt5_gold || 0) +
      Number(realExchangeBalances.USDT ?? realWallets.exchange_usdt ?? 0)
    ).toFixed(2)
  );

  const demoMainUsd = Number(Number(user?.virtual_workspace_balance ?? demoWallets.main_usd ?? 0).toFixed(2));
  const demoOptionsAccs = demoAccounts.filter((a) => a.platform === 'deriv' || !a.platform);
  const demoOptionsBal =
    demoOptionsAccs.length > 0 && !demoOptionsAccs.some((a) => Boolean(a.balance_locked_by_admin))
      ? Number(demoOptionsAccs.reduce((acc, a) => acc + Number(a.last_known_balance ?? a.balance ?? 0), 0).toFixed(2))
      : Number(demoWallets.options || 0);

  const totalDemoUsd = Number(
    (
      demoMainUsd +
      demoOptionsBal +
      Number(demoWallets.mt5_standard || 0) +
      Number(demoWallets.mt5_gold || 0) +
      Number(exchangeBalances.USDT ?? demoWallets.exchange_usdt ?? 0)
    ).toFixed(2)
  );

  res.json({
    virtualWorkspaceBalance: demoMainUsd,
    realWallets: { ...realWallets, main_usd: realMainUsd, options: realOptionsBal },
    demoWallets: { ...demoWallets, main_usd: demoMainUsd, options: demoOptionsBal },
    totalRealUsd,
    totalDemoUsd,
    exchangeBalances,
    realExchangeBalances,
    accounts,
    demoAccountsCount: demoAccounts.length,
  });
});

const CASHIER_TX_COLS =
  'id, user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, created_at';

function sanitizeCashierTransactionForClient(row: any) {
  const { metadata_json, ...base } = row;
  const rawType = String(base.tx_type || '').toLowerCase();
  const rawMethod = String(base.method || '');
  const rawProvider = String(base.provider || '');
  const rawFrom = String(base.account_from || '');
  const rawTo = String(base.account_to || '');

  const isAdminOrigin =
    rawProvider.toLowerCase() === 'admin_console' ||
    rawMethod.toLowerCase().includes('admin') ||
    rawFrom.toLowerCase().includes('admin treasury') ||
    rawTo.toLowerCase().includes('admin treasury') ||
    rawType === 'credit' ||
    rawType === 'debit' ||
    rawType === 'adjustment';

  if (!isAdminOrigin) {
    return base;
  }

  let meta: any = null;
  if (metadata_json) {
    try {
      meta = typeof metadata_json === 'string' ? JSON.parse(metadata_json) : metadata_json;
    } catch {
      meta = null;
    }
  }

  let signedCents: number | null = null;
  if (
    meta &&
    meta.previousBalance !== undefined &&
    meta.previousBalance !== null &&
    meta.newBalance !== undefined &&
    meta.newBalance !== null &&
    Number.isFinite(Number(meta.previousBalance)) &&
    Number.isFinite(Number(meta.newBalance))
  ) {
    signedCents = Math.round(Number(meta.newBalance) * 100) - Math.round(Number(meta.previousBalance) * 100);
  } else {
    const absCents = Math.round(Math.abs(Number(base.amount || 0)) * 100);
    if (absCents === 0) {
      signedCents = 0;
    } else if (rawType === 'credit' || rawType === 'deposit' || rawFrom.toLowerCase().includes('treasury')) {
      signedCents = absCents;
    } else if (rawType === 'debit' || rawType === 'withdrawal' || rawType === 'withdraw' || rawTo.toLowerCase().includes('treasury')) {
      signedCents = -absCents;
    }
  }

  if (signedCents === null || signedCents === 0) {
    return null;
  }

  const isDeposit = signedCents > 0;
  const cleanFrom = rawFrom.toLowerCase().includes('admin') ? 'External Wallet' : base.account_from;
  const cleanTo = rawTo.toLowerCase().includes('admin') ? 'External Wallet' : base.account_to;

  return {
    ...base,
    tx_type: isDeposit ? 'deposit' : 'withdrawal',
    method: isDeposit ? 'Deposit' : 'Withdraw',
    provider: 'deriv',
    account_from: cleanFrom,
    account_to: cleanTo,
    amount: Number((Math.abs(signedCents) / 100).toFixed(2)),
  };
}

router.get('/cashier/transactions', requireDb, requireAuth, async (req: AuthRequest, res) => {
  await processDuePendingWithdrawals(req.user!.id).catch(() => {});
  const txType = typeof req.query.tx_type === 'string' ? req.query.tx_type.toLowerCase() : '';
  const mode = req.query.accountMode === 'real' ? 'real' : req.query.accountMode === 'demo' ? 'demo' : '';
  const limit = parseBoundedInt(req.query.limit, 40, 1, 150);
  const offset = parseBoundedInt(req.query.offset, 0, 0, 100000);
  const clauses = ['user_id = $1'];
  const params: any[] = [req.user!.id];
  if (mode) {
    params.push(mode);
    clauses.push(`COALESCE(account_mode, 'demo') = $${params.length}`);
  }
  const fetchLimit = Math.min(300, limit + offset + 60);
  params.push(fetchLimit);
  const rows = await query(
    `SELECT ${CASHIER_TX_COLS}, metadata_json FROM cashier_transactions WHERE ${clauses.join(' AND ')} ORDER BY id DESC LIMIT $${params.length}`,
    params
  );
  const cleaned = rows
    .map(sanitizeCashierTransactionForClient)
    .filter((tx): tx is NonNullable<typeof tx> => Boolean(tx))
    .filter((tx) => !txType || String(tx.tx_type || '').toLowerCase() === txType);

  res.json({ transactions: cleaned.slice(offset, offset + limit) });
});

router.get('/cashier/mpesa/limits', requireDb, requireAuth, async (req: AuthRequest, res) => {
  if (!pool) {
    res.status(503).json({ error: 'Database unavailable' });
    return;
  }
  const userRow = await queryOne<any>('SELECT phone FROM users WHERE id = $1', [req.user!.id]);
  if (!userRow) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  const profilePhone = normalizeKenyaPhone(userRow.phone || '');
  const queryPhone = normalizeKenyaPhone(typeof req.query.phone === 'string' ? req.query.phone : '');
  if (profilePhone && queryPhone && profilePhone !== queryPhone) {
    res.status(400).json({ error: 'Phone number does not match your registered profile phone number.' });
    return;
  }
  const resolvedPhone = profilePhone || queryPhone;
  const [kesRate, limits] = await Promise.all([
    getLiveKesRate(),
    resolveMpesaLimitsForUser(pool, req.user!.id, resolvedPhone || undefined),
  ]);

  res.json({
    ok: true,
    reachable: limits.reachable,
    phone: resolvedPhone || null,
    kesRate,
    mpesaBalance: limits.mpesaBalance,
    mpesaBalanceCapKsh: limits.mpesaBalanceCapKsh,
    maxSingleTxKsh: limits.maxSingleTxKsh,
    dailyLimitKsh: limits.dailyLimitKsh,
    dailyUsedKsh: limits.dailyUsedKsh,
    remainingReceivableKsh: limits.remainingReceivableKsh,
    remainingDailySendKsh: limits.remainingDailySendKsh,
    minWithdrawUsd: limits.minWithdrawUsd,
    maxWithdrawUsd: limits.maxWithdrawUsd,
    minDepositKsh: limits.minDepositKsh,
  });
});

router.post('/cashier/mpesa/preview', requireDb, requireAuth, async (req: AuthRequest, res) => {
  if (!pool) {
    res.status(503).json({ error: 'Database unavailable' });
    return;
  }

  const { amount = 50, currency = 'USD', phone, userPhone, accountMode = 'real', intent = 'deposit' } = req.body || {};
  if (String(accountMode || 'real').toLowerCase() !== 'real') {
    res.status(403).json({ error: 'Deposits and withdrawals are only permitted on Real Main USD accounts.' });
    return;
  }

  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0 || amt > MAX_CASHIER_AMOUNT) {
    res.status(400).json({ error: 'Amount must be positive and within allowed limits' });
    return;
  }

  const userRow = await queryOne<any>(
    'SELECT phone, real_wallets_json FROM users WHERE id = $1',
    [req.user!.id]
  );
  if (!userRow) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const profilePhone = normalizeKenyaPhone(userRow.phone || '');
  const submittedPhone = normalizeKenyaPhone(phone ?? userPhone ?? '');
  if (!submittedPhone) {
    res.status(400).json({
      error: 'Enter your M-Pesa phone number (e.g. 07XXXXXXXX or +2547XXXXXXXX).',
    });
    return;
  }
  if (profilePhone && profilePhone !== submittedPhone) {
    res.status(400).json({
      error: 'The phone number entered does not match your registered profile phone number.',
    });
    return;
  }
  const resolvedPhone = profilePhone || submittedPhone;

  const kesRate = await getLiveKesRate();
  const amountKsh = Number((amt * kesRate).toFixed(2));
  const isWithdrawIntent = String(intent || 'deposit').toLowerCase() === 'withdraw';
  const transactionCostKsh = isWithdrawIntent ? 0 : calculateMpesaFeeKsh(amountKsh);
  const totalDebitKsh = Number((amountKsh + transactionCostKsh).toFixed(2));

  const bridgeCfg = await getEffectiveBridgeConfig();
  const userAccountCode = deriveAccountMpesaRef(req.user!.id, bridgeCfg.accountNumber);
  const limits = await resolveMpesaLimitsForUser(pool, req.user!.id, resolvedPhone);
  const zuriPreview = limits.zuriPreview;

  if (isWithdrawIntent) {
    if (amt < limits.minWithdrawUsd || amt > limits.maxWithdrawUsd) {
      res.status(400).json({
        error: `M-PESA withdrawals must be between $${limits.minWithdrawUsd.toFixed(2)} USD and $${limits.maxWithdrawUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD per transaction.`,
      });
      return;
    }
    if (amountKsh > limits.maxSingleTxKsh + 1e-6) {
      res.status(400).json({
        error: `Single M-PESA transaction cannot exceed KSH ${limits.maxSingleTxKsh.toLocaleString('en-US')}.`,
      });
      return;
    }
    if (limits.remainingReceivableKsh !== null && amountKsh > limits.remainingReceivableKsh + 1e-6) {
      res.status(400).json({
        error: `Withdrawal of KSH ${formatKshCompact(amountKsh)} exceeds your remaining M-PESA receivable room of KSH ${formatKshCompact(limits.remainingReceivableKsh)} (${limits.mpesaBalanceCapKsh.toLocaleString('en-US')} KSH wallet cap).`,
      });
      return;
    }
  } else {
    if (amountKsh + 1e-6 < limits.minDepositKsh) {
      res.status(400).json({
        error: `Minimum M-PESA deposit is KSH ${limits.minDepositKsh.toLocaleString('en-US')}.`,
      });
      return;
    }
    if (amountKsh > limits.maxSingleTxKsh + 1e-6) {
      res.status(400).json({
        error: `Maximum single M-PESA transaction is KSH ${limits.maxSingleTxKsh.toLocaleString('en-US')}.`,
      });
      return;
    }
    if (totalDebitKsh > limits.remainingDailySendKsh + 1e-6) {
      res.status(400).json({
        error: `Deposit plus M-PESA fee (KSH ${formatKshCompact(totalDebitKsh)}) exceeds your remaining daily send limit of KSH ${formatKshCompact(limits.remainingDailySendKsh)}.`,
      });
      return;
    }
  }

  const merchantName = zuriPreview?.merchantName || bridgeCfg.merchantName || DEFAULT_MPESA_MERCHANT;
  const accountRef = zuriPreview?.accountRef || userAccountCode;
  const currentMpesaBalanceKsh = limits.mpesaBalance;
  const projectedMpesaBalanceKsh =
    currentMpesaBalanceKsh !== null
      ? Number(
          isWithdrawIntent
            ? (currentMpesaBalanceKsh + amountKsh).toFixed(2)
            : Math.max(0, currentMpesaBalanceKsh - totalDebitKsh).toFixed(2)
        )
      : null;

  const dailyLimitRemaining = isWithdrawIntent
    ? limits.remainingDailySendKsh
    : Number(Math.max(0, limits.remainingDailySendKsh - totalDebitKsh).toFixed(2));

  const rw = parseJsonObj(userRow.real_wallets_json, {
    main_usd: 0,
    options: 0,
    mt5_standard: 0,
    mt5_gold: 0,
    exchange_usdt: 0,
  });
  const currentDerivUsd = Number(rw.main_usd || 0);
  const projectedDerivUsd = Number(
    (isWithdrawIntent ? Math.max(0, currentDerivUsd - amt) : currentDerivUsd + amt).toFixed(2)
  );

  res.json({
    ok: true,
    promptTitle: isWithdrawIntent
      ? `Do you want to withdraw Kshs. ${Math.round(amountKsh).toLocaleString('en-US')} (${amt.toFixed(2)} USD) to M-PESA ${resolvedPhone}?`
      : `Do you want to pay Kshs. ${Math.round(totalDebitKsh).toLocaleString('en-US')} to ${merchantName} Account no. ${accountRef}?`,
    merchantName,
    accountRef,
    userPhone: resolvedPhone,
    userName: zuriPreview?.userName || null,
    currency,
    amountUsd: Number(amt.toFixed(2)),
    kesRate,
    inverseRate: Number((1 / kesRate).toFixed(6)),
    amountKsh,
    transactionCostKsh,
    totalDebitKsh,
    currentMpesaBalanceKsh,
    mpesaBalance: currentMpesaBalanceKsh,
    projectedMpesaBalanceKsh,
    mpesaBalanceCapKsh: limits.mpesaBalanceCapKsh,
    maxSingleTxKsh: limits.maxSingleTxKsh,
    dailyLimitKsh: limits.dailyLimitKsh,
    dailyUsedKsh: limits.dailyUsedKsh,
    remainingReceivableKsh: limits.remainingReceivableKsh,
    remainingDailySendKsh: limits.remainingDailySendKsh,
    minWithdrawUsd: limits.minWithdrawUsd,
    maxWithdrawUsd: limits.maxWithdrawUsd,
    minDepositKsh: limits.minDepositKsh,
    dailyLimitRemaining,
    currentDerivUsd,
    projectedDerivUsd,
    pinRequired: isWithdrawIntent
      ? false
      : Boolean(bridgeCfg.enabled && bridgeCfg.secret) || zuriPreview?.pinRequired !== false,
    bridgeReachable: limits.reachable,
  });
});

router.post('/cashier/deposit', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const {
    amount = 50,
    currency = 'USD',
    method = 'MPESA',
    provider = 'doughflow',
    accountMode = 'real',
    phone,
    userPhone,
    pin,
    accountRef: requestedAccountRef,
    syncBridge = true,
  } = req.body || {};
  if (String(accountMode || 'real').toLowerCase() !== 'real') {
    res.status(403).json({ error: 'Deposits can only be performed on Real Main USD accounts.' });
    return;
  }
  const mode: ModeKey = 'real';
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0 || amt > MAX_CASHIER_AMOUNT) {
    res.status(400).json({ error: 'Deposit amount must be positive and within allowed limits' });
    return;
  }

  const requestedPhone = normalizeKenyaPhone(phone ?? userPhone ?? '');
  const methodLow = String(method || '').toLowerCase();
  const isCryptoOnlyMethod = currency !== 'USD' || methodLow.includes('crypto');
  const cleanPin = String(pin ?? '').trim();

  const token = await getUserAuthToken(req.user!.id);
  let cashierUrl = '';
  if (token && !token.startsWith('ory_at_')) {
    try {
      const resp = await derivWs.requestWithToken(token, { cashier: 'deposit', provider }, 4500);
      if (typeof resp?.cashier === 'string') cashierUrl = resp.cashier;
    } catch {
      // proceed with local tracking
    }
  }

  if (!pool) {
    res.status(503).json({ error: 'Database unavailable' });
    return;
  }

  const kesRate = await getLiveKesRate();
  const amountKsh = Number((amt * kesRate).toFixed(2));
  const computedTxCostKsh = isCryptoOnlyMethod ? 0 : calculateMpesaFeeKsh(amountKsh);
  const bridgeCfg = syncBridge !== false ? await getEffectiveBridgeConfig() : null;
  const shouldSyncBridge = Boolean(
    bridgeCfg && bridgeCfg.enabled && bridgeCfg.secret && !isCryptoOnlyMethod
  );
  const merchantName = bridgeCfg?.merchantName || DEFAULT_MPESA_MERCHANT;
  const derivedUserCode = deriveAccountMpesaRef(req.user!.id, bridgeCfg?.accountNumber);
  const accountRef = String(requestedAccountRef || derivedUserCode).trim() || derivedUserCode;

  if (!isCryptoOnlyMethod) {
    if (amountKsh + 1e-6 < MIN_MPESA_DEPOSIT_KSH) {
      res.status(400).json({ error: `Minimum M-PESA deposit is KSH ${MIN_MPESA_DEPOSIT_KSH}.` });
      return;
    }
    if (amountKsh > MAX_SINGLE_MPESA_TX_KSH + 1e-6) {
      res.status(400).json({
        error: `Single M-PESA deposit cannot exceed KSH ${MAX_SINGLE_MPESA_TX_KSH.toLocaleString('en-US')}.`,
      });
      return;
    }
  }

  if (shouldSyncBridge && !/^\d{4,6}$/.test(cleanPin)) {
    res.status(400).json({ error: 'Enter your 4-digit M-PESA PIN to authorize this payment.' });
    return;
  }
  if (!isCryptoOnlyMethod && cleanPin && !/^\d{4,6}$/.test(cleanPin)) {
    res.status(400).json({ error: 'M-PESA PIN must be 4 numeric digits.' });
    return;
  }

  const ref = `DEP-${randomId(4).toUpperCase()}`;
  const generatedMpesaCode = generateMpesaCode();
  const client = await pool.connect();
  let tx: any;
  let freshUser: any;
  let bridgeSynced = false;
  let resolvedPhone = '';
  let finalMpesaCode = generatedMpesaCode;
  let finalTxCostKsh = computedTxCostKsh;
  let finalMpesaBalKsh = 0;
  let finalDailyLimitRemaining = DAILY_MPESA_LIMIT_KSH;
  let finalMerchantName = merchantName;
  let finalAccountRef = accountRef;
  let finalSmsBody = '';
  let newDerivMainUsd = 0;
  let savedMpesaRow: any = null;

  try {
    await client.query('BEGIN');
    const uRes = await client.query<any>(
      'SELECT phone, virtual_workspace_balance, real_wallets_json, demo_wallets_json FROM users WHERE id = $1 FOR UPDATE',
      [req.user!.id]
    );
    const user = uRes.rows[0];
    if (!user) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const profilePhone = normalizeKenyaPhone(user.phone || '');
    if (!isCryptoOnlyMethod && !requestedPhone) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: 'Enter your M-Pesa phone number to complete this deposit.',
      });
      return;
    }
    if (profilePhone && requestedPhone && profilePhone !== requestedPhone) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: 'M-Pesa deposits must use your registered profile phone number.',
      });
      return;
    }
    resolvedPhone = profilePhone || requestedPhone;

    const limits = await resolveMpesaLimitsForUser(client, req.user!.id, !isCryptoOnlyMethod ? resolvedPhone : undefined);
    const totalDebitKsh = Number((amountKsh + computedTxCostKsh).toFixed(2));
    if (!isCryptoOnlyMethod && totalDebitKsh > limits.remainingDailySendKsh + 1e-6) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: `Deposit plus M-PESA fee (KSH ${formatKshCompact(totalDebitKsh)}) exceeds your remaining daily send limit of KSH ${formatKshCompact(limits.remainingDailySendKsh)} (${limits.dailyLimitKsh.toLocaleString('en-US')} KSH daily cap).`,
      });
      return;
    }

    const computedDailyLimit = Number(Math.max(0, limits.remainingDailySendKsh - totalDebitKsh).toFixed(2));
    finalDailyLimitRemaining = computedDailyLimit;
    finalMpesaBalKsh =
      limits.mpesaBalance !== null
        ? Number(Math.max(0, limits.mpesaBalance - totalDebitKsh).toFixed(2))
        : 0;

    const rw = parseJsonObj(user.real_wallets_json, {
      main_usd: 0,
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    });
    rw.main_usd = Number((Number(rw.main_usd || 0) + amt).toFixed(2));
    newDerivMainUsd = rw.main_usd;
    const nextPhone = user.phone ? user.phone : resolvedPhone || '';
    const updated = await client.query<any>(
      'UPDATE users SET real_wallets_json = $1, phone = $2, updated_at = NOW() WHERE id = $3 RETURNING virtual_workspace_balance, real_wallets_json, demo_wallets_json',
      [JSON.stringify(rw), nextPhone, req.user!.id]
    );
    freshUser = updated.rows[0];

    if (shouldSyncBridge && resolvedPhone) {
      const bridgeRes = await notifyZuritradeBridge({
        event: 'deposit',
        userPhone: resolvedPhone,
        amountUsd: amt,
        amountKsh,
        kesRate,
        reference: ref,
        pin: cleanPin,
        transactionCostKsh: computedTxCostKsh,
        merchantName,
        accountRef,
        mpesaCode: generatedMpesaCode,
        dailyLimitRemaining: computedDailyLimit,
        requirePinVerify: true,
      });
      if (!bridgeRes.ok) {
        await client.query('ROLLBACK');
        const failStatus =
          bridgeRes.status && [400, 401, 403, 422].includes(bridgeRes.status)
            ? bridgeRes.status
            : bridgeRes.status && bridgeRes.status >= 400 && bridgeRes.status < 500
              ? 400
              : 502;
        res.status(failStatus).json({
          error: bridgeRes.error || 'M-Pesa deposit could not be confirmed by ZuriTrade Connect.',
        });
        return;
      }
      bridgeSynced = true;
      const zFields = extractZuriResponseFields(bridgeRes.data);
      if (zFields.mpesaCode) finalMpesaCode = zFields.mpesaCode;
      if (zFields.transactionCostKsh !== null) finalTxCostKsh = zFields.transactionCostKsh;
      if (zFields.mpesaBalanceKsh !== null) finalMpesaBalKsh = zFields.mpesaBalanceKsh;
      if (zFields.dailyLimitRemaining !== null) finalDailyLimitRemaining = zFields.dailyLimitRemaining;
      if (zFields.merchantName) finalMerchantName = zFields.merchantName;
      if (zFields.accountRef) finalAccountRef = zFields.accountRef;
      if (zFields.smsBody) finalSmsBody = zFields.smsBody;
    }

    if (!isCryptoOnlyMethod && !finalSmsBody) {
      finalSmsBody = formatMpesaSmsMessage({
        kind: 'deposit',
        code: finalMpesaCode,
        amountKsh,
        merchantName: finalMerchantName,
        accountRef: finalAccountRef,
        newMpesaBalanceKsh: finalMpesaBalKsh,
        transactionCostKsh: finalTxCostKsh,
        dailyLimitRemaining: finalDailyLimitRemaining,
      });
    }

    const txRes = await client.query(
      `INSERT INTO cashier_transactions (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
       VALUES ($1, 'deposit', $2, $3, $4, 'USD Wallet', $5, $6, $7, 'completed', $8, $9)
       RETURNING ${CASHIER_TX_COLS}`,
      [
        req.user!.id,
        bridgeSynced ? `M-Pesa · ${finalMerchantName}` : method,
        bridgeSynced ? 'zuritrade' : provider,
        bridgeSynced ? `M-Pesa ${resolvedPhone}` : method,
        amt,
        currency,
        ref,
        mode,
        JSON.stringify({
          cashierUrl,
          accountMode: mode,
          walletBucket: 'main_usd',
          bridgeSynced,
          userPhone: resolvedPhone,
          kesRate,
          amountKsh,
          transactionCostKsh: finalTxCostKsh,
          newMpesaBalanceKsh: finalMpesaBalKsh,
          dailyLimitRemaining: finalDailyLimitRemaining,
          mpesaCode: finalMpesaCode,
          merchantName: finalMerchantName,
          accountRef: finalAccountRef,
          smsBody: finalSmsBody,
        }),
      ]
    );
    tx = txRes.rows[0];

    if (!isCryptoOnlyMethod && finalSmsBody) {
      savedMpesaRow = await recordMpesaSmsEntry(client, {
        userId: req.user!.id,
        userPhone: resolvedPhone,
        mpesaCode: finalMpesaCode,
        direction: 'out',
        counterpartyName: finalMerchantName,
        accountRef: finalAccountRef,
        amountKsh,
        feeKsh: finalTxCostKsh,
        newBalanceKsh: finalMpesaBalKsh,
        dailyLimitRemaining: finalDailyLimitRemaining,
        smsBody: finalSmsBody,
        source: bridgeSynced ? 'zuritrade' : 'deriv',
        referenceId: ref,
        popupDismissed: false,
        txTimestamp: tx?.created_at || new Date(),
      });
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: err instanceof Error ? err.message : 'Deposit failed' });
    return;
  } finally {
    client.release();
  }

  invalidateAuthUserCache(req.user!.id);
  derivWs.emitUserEvent(req.user!.id, 'balance_updated', {
    mode,
    amount: amt,
    virtual_workspace_balance: freshUser?.virtual_workspace_balance,
    real_wallets: parseJsonObj(freshUser?.real_wallets_json, { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
    demo_wallets: parseJsonObj(freshUser?.demo_wallets_json, { main_usd: Number(freshUser?.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
  });

  const { timeStr } = formatMpesaTimestamp();
  const isMpesaTruecaller = !isCryptoOnlyMethod;
  const toastNotification = isMpesaTruecaller
    ? {
        type: 'deposit' as const,
        variant: 'truecaller' as const,
        persistent: true,
        delayMs: 20000,
        durationMs: 0,
        ledgerId: savedMpesaRow?.id ? Number(savedMpesaRow.id) : undefined,
        appLabel: 'truecaller',
        senderName: 'MPESA',
        merchantName: finalMerchantName,
        accountRef: finalAccountRef,
        title: `Sent to ${finalMerchantName}`,
        message: `Sent to ${finalMerchantName}`,
        smsBody: finalSmsBody,
        mpesaCode: finalMpesaCode,
        amountText: `- KSH ${formatKshCompact(amountKsh)}`,
        timeLabel: timeStr,
        reference: ref,
        openMpesaChat: true,
        actionTab: 'portfolio' as const,
      }
    : {
        type: 'deposit' as const,
        variant: 'standard' as const,
        durationMs: 2200,
        title: 'Deposit completed',
        message: 'Wallet updated',
        reference: ref,
        actionTab: 'portfolio' as const,
      };

  derivWs.emitUserEvent(req.user!.id, 'cashier_notification', toastNotification);

  await addNotification(
    req.user!.id,
    'Deposit Processed',
    finalSmsBody ||
      `[REAL] ${amt.toFixed(2)} ${currency} credited to Main USD Wallet via ${bridgeSynced ? `M-Pesa (${resolvedPhone})` : method} (Ref: ${ref})`,
    'cashier'
  );
  res.json({
    transaction: tx,
    cashierUrl,
    bridgeSynced,
    accountRef: finalAccountRef,
    mpesaCode: finalMpesaCode,
    newMpesaBalanceKsh: finalMpesaBalKsh,
    transactionCostKsh: finalTxCostKsh,
    dailyLimitRemaining: finalDailyLimitRemaining,
    smsBody: finalSmsBody,
    toastNotification,
  });
});

router.post('/cashier/withdraw/request-code', requireDb, requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await queryOne<{ email: string; full_name: string }>('SELECT email, full_name FROM users WHERE id = $1', [req.user!.id]);
    if (!user?.email) {
      res.status(404).json({ error: 'User email not found' });
      return;
    }
    const cleanEmail = String(user.email).trim().toLowerCase();

    // Check short cooldown if user requested very recently (<20s)
    const recent = await queryOne<{ id: number; created_at: string }>(
      `SELECT id, created_at FROM email_verification_codes
       WHERE email = $1 AND purpose = 'withdraw'
       ORDER BY created_at DESC LIMIT 1`,
      [cleanEmail]
    );
    if (recent) {
      const elapsedSec = Math.floor((Date.now() - new Date(recent.created_at).getTime()) / 1000);
      if (elapsedSec < 20) {
        const waitSec = Math.max(1, 20 - elapsedSec);
        res.status(429).json({
          error: `Please wait ${waitSec}s before requesting a new code.`,
          retryAfterSeconds: waitSec,
        });
        return;
      }
    }

    const token = await getUserAuthToken(req.user!.id).catch(() => null);
    const type = req.body?.type || 'payment_withdraw';
    if (token) {
      try {
        if (token.startsWith('ory_at_')) {
          await derivRestRequest('/payment-agents/v1/withdraw/verification_code', token, { method: 'POST' });
        } else {
          await derivWs.requestWithToken(token, { verify_email: cleanEmail, type }, 4500);
        }
      } catch {
        // fallback to local Brevo OTP
      }
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = hashWithdrawOtp(cleanEmail, code);
    await execute(
      `INSERT INTO email_verification_codes (email, code_hash, purpose, expires_at)
       VALUES ($1, $2, 'withdraw', NOW() + INTERVAL '15 minutes')`,
      [cleanEmail, codeHash]
    );

    const htmlContent = buildDerivDarkEmailHtml({
      title: 'Your verification code is here',
      bodyHtml: `
        <h2 style="margin: 6px 0 16px; font-size: 22px; font-weight: 700; text-align: center; color: #FFFFFF;">Your verification code is here</h2>
        <p style="margin: 0 0 18px; font-size: 14px; color: #D1D5DB; line-height: 1.55;">Use this code to verify your identity for your withdrawal request:</p>
        <div style="background: #20232C; border-radius: 10px; padding: 18px; text-align: center; font-size: 26px; font-weight: 800; letter-spacing: 4px; color: #FFFFFF; margin-bottom: 20px;">
          ${escapeHtml(code)}
        </div>
        <p style="margin: 0 0 6px; font-size: 13px; color: #9CA3AF;">This code is valid for 15 minutes.</p>
        <p style="margin: 0 0 8px; font-size: 13px; color: #9CA3AF;">For security purposes, never share it with anyone.</p>
      `,
    });

    const mailRes = await sendTransactionalEmail({
      to: cleanEmail,
      toName: user.full_name || cleanEmail.split('@')[0],
      template: 'welcome_verification',
      subject: `Your one-time code for your account is ${code}`,
      htmlContent,
    });

    await addNotification(
      req.user!.id,
      'Withdrawal Verification Code',
      `Use verification code ${code} to authorize your withdrawal.`,
      'security',
      { skipEmail: true }
    ).catch(() => {});

    res.json({
      ok: true,
      emailDelivered: mailRes.delivered,
      cooldownSeconds: 60,
      message: mailRes.delivered
        ? `Verification code sent to ${cleanEmail}`
        : 'Verification code dispatched to your notifications',
      ...(mailRes.delivered ? {} : { hintCode: code }),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to generate verification code' });
  }
});

router.post('/cashier/withdraw/verify-code', requireDb, requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!pool) {
      res.status(503).json({ error: 'Database unavailable' });
      return;
    }
    const user = await queryOne<{ email: string }>('SELECT email FROM users WHERE id = $1', [req.user!.id]);
    if (!user?.email) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    const check = await verifyWithdrawOtpCode(pool, user.email, String(req.body?.code || ''), false);
    if (!check.ok) {
      res.status(400).json({ error: check.error || 'Invalid verification code' });
      return;
    }
    res.json({ ok: true, verified: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Verification check failed' });
  }
});

const PENDING_WITHDRAWAL_DURATION_MS = 3 * 60 * 1000;

function generateTraceId(): string {
  return String(crypto.randomInt(10000000, 100000000));
}

function maskPayoutAccount(rawAccount: string, isCrypto: boolean): string {
  const clean = String(rawAccount || '').trim();
  if (!clean) return '******';
  if (isCrypto) {
    if (clean.length <= 8) return clean;
    return `${clean.slice(0, 4)}****${clean.slice(-4)}`;
  }
  const digits = clean.replace(/\D/g, '');
  if (digits.length >= 6) {
    return `${digits.slice(0, 2)}${'*'.repeat(Math.max(4, digits.length - 6))}${digits.slice(-4)}`;
  }
  if (clean.length >= 6) {
    return `${clean.slice(0, 2)}****${clean.slice(-2)}`;
  }
  return clean;
}

function serializePendingWithdrawalRow(row: any) {
  const meta =
    typeof row.metadata_json === 'string'
      ? parseJsonObj<Record<string, any>>(row.metadata_json, {})
      : (row.metadata_json || {});
  const isCrypto = Boolean(meta.isCryptoOnlyMethod) || String(row.currency || 'USD') !== 'USD';
  const traceId = String(meta.traceId || row.reference_id || row.id);
  const rawAccount = String(meta.userPhone || row.account_to || '');
  const maskedAccount = String(meta.maskedAccount || maskPayoutAccount(rawAccount, isCrypto));
  const payoutMethod = String(meta.payoutMethod || (isCrypto ? row.method : 'M-PESA') || 'M-PESA');
  const requestedAt = String(meta.requestedAt || row.created_at || new Date().toISOString());
  const executeAt = String(meta.executeAt || new Date(new Date(requestedAt).getTime() + PENDING_WITHDRAWAL_DURATION_MS).toISOString());
  const updatedAt = String(meta.updatedAt || row.created_at || requestedAt);

  return {
    id: Number(row.id),
    traceId,
    referenceId: String(row.reference_id || ''),
    accountId: String(meta.accountId || ''),
    status: String(row.status || 'pending'),
    statusLabel: 'Requested',
    amount: Number(row.amount || 0),
    currency: String(row.currency || 'USD'),
    method: payoutMethod,
    isMpesa: !isCrypto,
    account: maskedAccount,
    requestedAt,
    executeAt,
    updatedAt,
    accountFrom: String(row.account_from || 'USD Wallet'),
    accountTo: String(row.account_to || payoutMethod),
  };
}

let pendingWithdrawalSweepRunning = false;
let hasPendingWithdrawalsInDb = true;

async function finalizeSinglePendingWithdrawal(txId: number): Promise<void> {
  if (!pool) return;

  // Step 1: Atomically claim the pending withdrawal row so no concurrent worker processes it
  const claimClient = await pool.connect();
  let claimedRow: any = null;
  let meta: Record<string, any> = {};
  let userRow: any = null;

  try {
    await claimClient.query('BEGIN');
    const resRow = await claimClient.query<any>(
      `SELECT id, user_id, method, provider, account_to, amount, currency, reference_id, status, account_mode, created_at, metadata_json
       FROM cashier_transactions
       WHERE id = $1 AND status = 'pending'
       FOR UPDATE SKIP LOCKED`,
      [txId]
    );
    const row = resRow.rows?.[0];
    if (!row) {
      await claimClient.query('ROLLBACK');
      return;
    }
    meta =
      typeof row.metadata_json === 'string'
        ? parseJsonObj<Record<string, any>>(row.metadata_json, {})
        : (row.metadata_json || {});
    if (!meta.pendingFlow) {
      await claimClient.query('ROLLBACK');
      return;
    }

    const uRes = await claimClient.query<any>(
      'SELECT id, email, full_name, phone, deriv_client_id FROM users WHERE id = $1',
      [row.user_id]
    );
    userRow = uRes.rows?.[0] || null;

    await claimClient.query(
      `UPDATE cashier_transactions SET status = 'processing' WHERE id = $1`,
      [txId]
    );
    await claimClient.query('COMMIT');
    claimedRow = row;
  } catch (err) {
    await claimClient.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    claimClient.release();
  }

  if (!claimedRow) return;

  const userId = Number(claimedRow.user_id);
  const amt = Number(claimedRow.amount || 0);
  const currency = String(claimedRow.currency || 'USD');
  const ref = String(claimedRow.reference_id || `WDR-${txId}`);
  const method = String(claimedRow.method || 'MPESA');
  const isCryptoOnlyMethod = Boolean(meta.isCryptoOnlyMethod) || currency !== 'USD';
  const resolvedPhone = String(meta.userPhone || userRow?.phone || '');
  const kesRate = Number(meta.kesRate || (await getLiveKesRate()));
  const amountKsh = Number(meta.amountKsh ?? Number((amt * kesRate).toFixed(2)));
  const merchantName = String(meta.merchantName || DEFAULT_MPESA_MERCHANT);
  const accountRef = String(meta.accountRef || '');
  const generatedMpesaCode = String(meta.generatedMpesaCode || generateMpesaCode());
  const shouldSyncBridge = Boolean(meta.shouldSyncBridge && resolvedPhone && !isCryptoOnlyMethod);
  const computedDailyLimit = Number(meta.computedDailyLimit ?? DAILY_MPESA_LIMIT_KSH);
  const attempts = Number(meta.attempts || 0) + 1;

  let bridgeSynced = false;
  let finalMpesaCode = generatedMpesaCode;
  let finalMpesaBalKsh = Number(meta.projectedMpesaBalanceKsh ?? amountKsh);
  let finalDailyLimitRemaining = computedDailyLimit;
  let finalMerchantName = merchantName;
  let finalSmsBody = '';
  let bridgeFailureError = '';
  let bridgeFailurePermanent = false;

  // Step 2: Execute external bridge payout (if enabled) outside DB lock
  if (shouldSyncBridge) {
    const bridgeRes = await notifyZuritradeBridge({
      event: 'withdraw',
      userPhone: resolvedPhone,
      amountUsd: amt,
      amountKsh,
      kesRate,
      reference: ref,
      transactionCostKsh: 0,
      merchantName,
      accountRef,
      mpesaCode: generatedMpesaCode,
      dailyLimitRemaining: computedDailyLimit,
    });
    if (!bridgeRes.ok) {
      bridgeFailureError = bridgeRes.error || 'M-Pesa payout failed on ZuriTrade Connect.';
      const status = Number(bridgeRes.status || 0);
      bridgeFailurePermanent = (status >= 400 && status < 500) || attempts >= 3;
    } else {
      bridgeSynced = true;
      const zFields = extractZuriResponseFields(bridgeRes.data);
      if (zFields.mpesaCode) finalMpesaCode = zFields.mpesaCode;
      if (zFields.mpesaBalanceKsh !== null) finalMpesaBalKsh = zFields.mpesaBalanceKsh;
      if (zFields.dailyLimitRemaining !== null) finalDailyLimitRemaining = zFields.dailyLimitRemaining;
      if (zFields.merchantName) finalMerchantName = zFields.merchantName;
      if (zFields.smsBody) finalSmsBody = zFields.smsBody;
    }
  }

  // Handle transient retry or permanent failure (refund USD wallet)
  if (bridgeFailureError) {
    if (!bridgeFailurePermanent) {
      const nextRetryAt = new Date(Date.now() + 15_000).toISOString();
      await execute(
        `UPDATE cashier_transactions
         SET status = 'pending',
             metadata_json = $1
         WHERE id = $2 AND status = 'processing'`,
        [
          JSON.stringify({
            ...meta,
            attempts,
            lastError: bridgeFailureError,
            executeAt: nextRetryAt,
            updatedAt: new Date().toISOString(),
          }),
          txId,
        ]
      ).catch(() => {});
      return;
    }

    const refundClient = await pool.connect();
    let refundedUser: any = null;
    try {
      await refundClient.query('BEGIN');
      const uRes = await refundClient.query<any>(
        'SELECT virtual_workspace_balance, real_wallets_json, demo_wallets_json FROM users WHERE id = $1 FOR UPDATE',
        [userId]
      );
      const u = uRes.rows?.[0];
      if (u) {
        const rw = parseJsonObj(u.real_wallets_json, {
          main_usd: 0,
          options: 0,
          mt5_standard: 0,
          mt5_gold: 0,
          exchange_usdt: 0,
        });
        rw.main_usd = Number((Number(rw.main_usd || 0) + amt).toFixed(2));
        const updated = await refundClient.query<any>(
          'UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2 RETURNING virtual_workspace_balance, real_wallets_json, demo_wallets_json',
          [JSON.stringify(rw), userId]
        );
        refundedUser = updated.rows?.[0];
      }
      await refundClient.query(
        `UPDATE cashier_transactions
         SET status = 'failed',
             metadata_json = $1
         WHERE id = $2`,
        [
          JSON.stringify({
            ...meta,
            attempts,
            failedAt: new Date().toISOString(),
            failureReason: bridgeFailureError,
            updatedAt: new Date().toISOString(),
          }),
          txId,
        ]
      );
      await refundClient.query('COMMIT');
    } catch (err) {
      await refundClient.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      refundClient.release();
    }

    invalidateAuthUserCache(userId);
    derivWs.emitUserEvent(userId, 'balance_updated', {
      mode: 'real',
      amount: amt,
      virtual_workspace_balance: refundedUser?.virtual_workspace_balance,
      real_wallets: parseJsonObj(refundedUser?.real_wallets_json, { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
      demo_wallets: parseJsonObj(refundedUser?.demo_wallets_json, { main_usd: Number(refundedUser?.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
    });
    derivWs.emitUserEvent(userId, 'pending_withdrawals_updated', { userId, action: 'failed', txId });
    await addNotification(
      userId,
      'Withdrawal Failed — Funds Returned',
      `Your $${amt.toFixed(2)} ${currency} payout request (Trace ID: ${meta.traceId || ref}) could not be completed (${bridgeFailureError}) and has been refunded to your USD Wallet.`,
      'cashier'
    ).catch(() => {});
    return;
  }

  // Step 3: Complete payout atomically & record M-Pesa SMS ledger
  if (!isCryptoOnlyMethod && !finalSmsBody) {
    const limitsSnap = await resolveMpesaLimitsForUser(pool, userId, resolvedPhone || undefined).catch(() => null);
    const liveBal = limitsSnap?.mpesaBalance;
    if (liveBal !== null && liveBal !== undefined && !bridgeSynced) {
      finalMpesaBalKsh = Number((liveBal + amountKsh).toFixed(2));
    }
    finalSmsBody = formatMpesaSmsMessage({
      kind: 'withdraw',
      code: finalMpesaCode,
      amountKsh,
      merchantName: finalMerchantName,
      accountRef: resolvedPhone || accountRef,
      newMpesaBalanceKsh: finalMpesaBalKsh,
      transactionCostKsh: 0,
      dailyLimitRemaining: finalDailyLimitRemaining,
    });
  }

  const completedAt = new Date();
  const completeClient = await pool.connect();
  let savedMpesaRow: any = null;
  let finalTx: any = null;

  try {
    await completeClient.query('BEGIN');
    const updatedMeta = {
      ...meta,
      bridgeSynced,
      newMpesaBalanceKsh: finalMpesaBalKsh,
      dailyLimitRemaining: finalDailyLimitRemaining,
      mpesaCode: finalMpesaCode,
      merchantName: finalMerchantName,
      smsBody: finalSmsBody,
      completedAt: completedAt.toISOString(),
      updatedAt: completedAt.toISOString(),
    };

    const upTx = await completeClient.query<any>(
      `UPDATE cashier_transactions
       SET status = 'completed',
           method = $1,
           provider = $2,
           account_to = $3,
           metadata_json = $4
       WHERE id = $5
       RETURNING ${CASHIER_TX_COLS}`,
      [
        bridgeSynced ? `M-Pesa · ${finalMerchantName}` : method,
        bridgeSynced ? 'zuritrade' : 'deriv',
        bridgeSynced ? `M-Pesa ${resolvedPhone}` : claimedRow.account_to,
        JSON.stringify(updatedMeta),
        txId,
      ]
    );
    finalTx = upTx.rows?.[0];

    if (!isCryptoOnlyMethod && finalSmsBody) {
      savedMpesaRow = await recordMpesaSmsEntry(completeClient, {
        userId,
        userPhone: resolvedPhone,
        mpesaCode: finalMpesaCode,
        direction: 'in',
        counterpartyName: finalMerchantName,
        accountRef: resolvedPhone || accountRef,
        amountKsh,
        feeKsh: 0,
        newBalanceKsh: finalMpesaBalKsh,
        dailyLimitRemaining: finalDailyLimitRemaining,
        smsBody: finalSmsBody,
        source: bridgeSynced ? 'zuritrade' : 'deriv',
        referenceId: ref,
        popupDismissed: false,
        txTimestamp: completedAt,
      });
    }
    await completeClient.query('COMMIT');
  } catch (err) {
    await completeClient.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    completeClient.release();
  }

  // Step 4: Emit WebSocket toast + notification + Deriv "Withdrawal successful" email
  const { timeStr } = formatMpesaTimestamp(completedAt);
  const isMpesaTruecaller = !isCryptoOnlyMethod;
  const toastNotification = isMpesaTruecaller
    ? {
        type: 'withdrawal' as const,
        variant: 'truecaller' as const,
        persistent: true,
        delayMs: 2000,
        durationMs: 0,
        ledgerId: savedMpesaRow?.id ? Number(savedMpesaRow.id) : undefined,
        appLabel: 'truecaller',
        senderName: 'MPESA',
        merchantName: finalMerchantName,
        accountRef: resolvedPhone || 'M-PESA',
        title: `Received from ${finalMerchantName}`,
        message: `Received from ${finalMerchantName}`,
        smsBody: finalSmsBody,
        mpesaCode: finalMpesaCode,
        amountText: `+ KSH ${formatKshCompact(amountKsh)}`,
        timeLabel: timeStr,
        reference: ref,
        openMpesaChat: true,
        actionTab: 'portfolio' as const,
      }
    : {
        type: 'withdrawal' as const,
        variant: 'standard' as const,
        durationMs: 3200,
        title: 'Withdrawal completed',
        message: `${amt.toFixed(2)} ${currency} payout completed`,
        reference: ref,
        actionTab: 'portfolio' as const,
      };

  derivWs.emitUserEvent(userId, 'cashier_notification', toastNotification);
  derivWs.emitUserEvent(userId, 'pending_withdrawals_updated', { userId, action: 'completed', txId, transaction: finalTx });
  derivWs.emitUserEvent(userId, 'account_updated', { userId });

  await addNotification(
    userId,
    'Withdrawal Successful',
    finalSmsBody ||
      `[REAL] ${amt.toFixed(2)} ${currency} withdrawn from Main USD Wallet via ${bridgeSynced ? `M-Pesa (${resolvedPhone})` : method} (Trace ID: ${meta.traceId || ref})`,
    'cashier',
    { skipEmail: true }
  ).catch(() => {});

  if (userRow?.email) {
    const htmlContent = buildWithdrawSuccessfulEmailHtml({
      fullName: userRow.full_name || String(userRow.email).split('@')[0],
      amountUsd: amt,
      currency,
      completedAt,
    });
    await sendTransactionalEmail({
      to: userRow.email,
      toName: userRow.full_name || String(userRow.email).split('@')[0],
      template: 'system_alert',
      subject: 'Withdraw Successful',
      htmlContent,
    }).catch(() => {});
  }
}

export async function processDuePendingWithdrawals(onlyUserId?: number): Promise<void> {
  if (!pool) return;
  if (!onlyUserId && (!hasPendingWithdrawalsInDb || pendingWithdrawalSweepRunning)) return;
  if (!onlyUserId) pendingWithdrawalSweepRunning = true;

  try {
    const params: any[] = [];
    let userClause = '';
    if (onlyUserId) {
      params.push(onlyUserId);
      userClause = ` AND user_id = $1`;
    }
    const dueRows = await query<{ id: number }>(
      `SELECT id FROM cashier_transactions
       WHERE tx_type = 'withdrawal'
         AND status = 'pending'
         ${userClause}
         AND COALESCE((metadata_json::jsonb->>'pendingFlow')::boolean, FALSE) = TRUE
         AND NULLIF(metadata_json::jsonb->>'executeAt', '') IS NOT NULL
         AND (metadata_json::jsonb->>'executeAt')::timestamptz <= NOW()
       ORDER BY id ASC
       LIMIT 25`,
      params
    ).catch(() => []);

    for (const r of dueRows) {
      await finalizeSinglePendingWithdrawal(Number(r.id)).catch((err) => {
        console.error(`[PendingWithdrawal] Failed finalizing tx #${r.id}:`, err instanceof Error ? err.message : err);
      });
    }

    if (!onlyUserId) {
      const remaining = await queryOne<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM cashier_transactions
           WHERE tx_type = 'withdrawal'
             AND status IN ('pending', 'processing')
             AND COALESCE((metadata_json::jsonb->>'pendingFlow')::boolean, FALSE) = TRUE
         ) AS exists`
      ).catch(() => ({ exists: true }));
      hasPendingWithdrawalsInDb = Boolean(remaining?.exists);
    }
  } finally {
    if (!onlyUserId) pendingWithdrawalSweepRunning = false;
  }
}

let pendingWithdrawalSchedulerTimer: ReturnType<typeof setInterval> | null = null;
let pendingWithdrawalStartupTimer: ReturnType<typeof setTimeout> | null = null;
export function startPendingWithdrawalScheduler(): void {
  if (pendingWithdrawalSchedulerTimer) return;
  pendingWithdrawalSchedulerTimer = setInterval(() => {
    processDuePendingWithdrawals().catch(() => {});
  }, 15000);
  pendingWithdrawalSchedulerTimer.unref?.();
  if (config.enableBackgroundStrategyEngine) {
    pendingWithdrawalStartupTimer = setTimeout(() => {
      pendingWithdrawalStartupTimer = null;
      processDuePendingWithdrawals().catch(() => {});
    }, 3000);
    pendingWithdrawalStartupTimer.unref?.();
  }
}

export function stopPendingWithdrawalScheduler(): void {
  if (pendingWithdrawalStartupTimer) {
    clearTimeout(pendingWithdrawalStartupTimer);
    pendingWithdrawalStartupTimer = null;
  }
  if (pendingWithdrawalSchedulerTimer) {
    clearInterval(pendingWithdrawalSchedulerTimer);
    pendingWithdrawalSchedulerTimer = null;
  }
}

router.get('/cashier/withdraw/pending', requireDb, requireAuth, async (req: AuthRequest, res) => {
  await processDuePendingWithdrawals(req.user!.id).catch(() => {});
  const rows = await query<any>(
    `SELECT ${CASHIER_TX_COLS}, metadata_json
     FROM cashier_transactions
     WHERE user_id = $1
       AND tx_type = 'withdrawal'
       AND status IN ('pending', 'processing')
       AND COALESCE((metadata_json::jsonb->>'pendingFlow')::boolean, FALSE) = TRUE
     ORDER BY id DESC`,
    [req.user!.id]
  );
  const requests = rows.map(serializePendingWithdrawalRow);
  const totalAmount = Number(requests.reduce((sum, r) => sum + Number(r.amount || 0), 0).toFixed(2));
  res.json({ requests, totalAmount });
});

router.post('/cashier/withdraw/cancel', requireDb, requireAuth, async (req: AuthRequest, res) => {
  if (!pool) {
    res.status(503).json({ error: 'Database unavailable' });
    return;
  }
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = rawIds.map((v: any) => Number(v)).filter((n: number) => Number.isSafeInteger(n) && n > 0);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Select at least one pending payout request to cancel.' });
    return;
  }

  const client = await pool.connect();
  let refundedUsd = 0;
  let cancelledIds: number[] = [];
  let traceIds: string[] = [];
  let freshUser: any = null;
  let userEmail = '';
  let userFullName = '';

  try {
    await client.query('BEGIN');
    const uRes = await client.query<any>(
      'SELECT email, full_name, virtual_workspace_balance, real_wallets_json, demo_wallets_json FROM users WHERE id = $1 FOR UPDATE',
      [req.user!.id]
    );
    const user = uRes.rows?.[0];
    if (!user) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'User not found' });
      return;
    }
    userEmail = String(user.email || '');
    userFullName = String(user.full_name || '');

    const txRes = await client.query<any>(
      `SELECT id, amount, reference_id, metadata_json
       FROM cashier_transactions
       WHERE id = ANY($1::int[])
         AND user_id = $2
         AND tx_type = 'withdrawal'
         AND status = 'pending'
       FOR UPDATE`,
      [ids, req.user!.id]
    );

    const rows = txRes.rows || [];
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Selected payout request(s) are no longer pending or already completed.' });
      return;
    }

    const cancelledAtIso = new Date().toISOString();
    for (const row of rows) {
      const amt = Number(row.amount || 0);
      if (Number.isFinite(amt) && amt > 0) refundedUsd += amt;
      cancelledIds.push(Number(row.id));
      const meta =
        typeof row.metadata_json === 'string'
          ? parseJsonObj<Record<string, any>>(row.metadata_json, {})
          : (row.metadata_json || {});
      traceIds.push(String(meta.traceId || row.reference_id || row.id));
      await client.query(
        `UPDATE cashier_transactions
         SET status = 'cancelled',
             metadata_json = $1
         WHERE id = $2`,
        [JSON.stringify({ ...meta, cancelledAt: cancelledAtIso, updatedAt: cancelledAtIso }), row.id]
      );
    }

    refundedUsd = Number(refundedUsd.toFixed(2));
    const rw = parseJsonObj(user.real_wallets_json, {
      main_usd: 0,
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    });
    rw.main_usd = Number((Number(rw.main_usd || 0) + refundedUsd).toFixed(2));
    const updatedUser = await client.query<any>(
      'UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2 RETURNING virtual_workspace_balance, real_wallets_json, demo_wallets_json',
      [JSON.stringify(rw), req.user!.id]
    );
    freshUser = updatedUser.rows?.[0];

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to cancel payout requests' });
    return;
  } finally {
    client.release();
  }

  invalidateAuthUserCache(req.user!.id);
  const realWallets = parseJsonObj(freshUser?.real_wallets_json, {
    main_usd: 0,
    options: 0,
    mt5_standard: 0,
    mt5_gold: 0,
    exchange_usdt: 0,
  });
  derivWs.emitUserEvent(req.user!.id, 'balance_updated', {
    mode: 'real',
    amount: refundedUsd,
    virtual_workspace_balance: freshUser?.virtual_workspace_balance,
    real_wallets: realWallets,
    demo_wallets: parseJsonObj(freshUser?.demo_wallets_json, {
      main_usd: Number(freshUser?.virtual_workspace_balance ?? 0),
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    }),
  });
  derivWs.emitUserEvent(req.user!.id, 'pending_withdrawals_updated', {
    userId: req.user!.id,
    action: 'cancelled',
    cancelledIds,
  });

  await addNotification(
    req.user!.id,
    'Payout Request Cancelled',
    `Cancelled payout request(s) (${traceIds.join(', ')}) and returned $${refundedUsd.toFixed(2)} USD to your USD Wallet.`,
    'cashier',
    { skipEmail: true }
  ).catch(() => {});

  if (userEmail) {
    const htmlContent = buildWithdrawCancelledEmailHtml({
      fullName: userFullName || userEmail.split('@')[0],
      refundedUsd,
      currency: 'USD',
      traceIds,
    });
    await sendTransactionalEmail({
      to: userEmail,
      toName: userFullName || userEmail.split('@')[0],
      template: 'system_alert',
      subject: 'Payout Request Cancelled',
      htmlContent,
    }).catch(() => {});
  }

  res.json({ ok: true, cancelledIds, refundedUsd, traceIds, realWallets });
});

router.post('/cashier/withdraw', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const {
    amount,
    currency = 'USD',
    method = 'MPESA',
    verification_code,
    accountMode = 'real',
    phone,
    userPhone,
    syncBridge = true,
  } = req.body || {};
  if (String(accountMode || 'real').toLowerCase() !== 'real') {
    res.status(403).json({ error: 'Withdrawals can only be performed on Real Main USD accounts.' });
    return;
  }
  const mode: ModeKey = 'real';
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0 || amt > MAX_CASHIER_AMOUNT) {
    res.status(400).json({ error: 'Withdrawal amount must be positive and within allowed limits' });
    return;
  }

  if (!pool) {
    res.status(503).json({ error: 'Database unavailable' });
    return;
  }

  const requestedPhone = normalizeKenyaPhone(phone ?? userPhone ?? '');
  const methodLow = String(method || '').toLowerCase();
  const isCryptoOnlyMethod = currency !== 'USD' || methodLow.includes('crypto');

  const token = await getUserAuthToken(req.user!.id);
  let cashierUrl = '';
  if (token && !token.startsWith('ory_at_') && verification_code) {
    try {
      const resp = await derivWs.requestWithToken(
        token,
        { cashier: 'withdraw', provider: 'doughflow', verification_code },
        4500
      );
      if (typeof resp?.cashier === 'string') cashierUrl = resp.cashier;
    } catch {
      // fallback
    }
  }

  const kesRate = await getLiveKesRate();
  const amountKsh = Number((amt * kesRate).toFixed(2));
  if (!isCryptoOnlyMethod) {
    if (amt < MIN_MPESA_WITHDRAW_USD || amt > MAX_MPESA_WITHDRAW_USD) {
      res.status(400).json({
        error: `M-PESA withdrawals must be between $${MIN_MPESA_WITHDRAW_USD.toFixed(2)} USD and $${MAX_MPESA_WITHDRAW_USD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD per transaction.`,
      });
      return;
    }
    if (amountKsh > MAX_SINGLE_MPESA_TX_KSH + 1e-6) {
      res.status(400).json({
        error: `Single M-PESA withdrawal cannot exceed KSH ${MAX_SINGLE_MPESA_TX_KSH.toLocaleString('en-US')}.`,
      });
      return;
    }
  }

  const bridgeCfg = syncBridge !== false ? await getEffectiveBridgeConfig() : null;
  const shouldSyncBridge = Boolean(
    bridgeCfg && bridgeCfg.enabled && bridgeCfg.secret && !isCryptoOnlyMethod
  );

  const ref = `WDR-${randomId(4).toUpperCase()}`;
  const traceId = generateTraceId();
  const generatedMpesaCode = generateMpesaCode();
  const merchantName = bridgeCfg?.merchantName || DEFAULT_MPESA_MERCHANT;
  const accountRef = deriveAccountMpesaRef(req.user!.id, bridgeCfg?.accountNumber);
  const requestedAt = new Date();
  const executeAt = new Date(requestedAt.getTime() + PENDING_WITHDRAWAL_DURATION_MS);

  const client = await pool.connect();
  let tx: any;
  let freshUser: any;
  let resolvedPhone = '';
  let userEmail = '';
  let userFullName = '';
  let accountId = '';
  let payoutMethodLabel = isCryptoOnlyMethod ? String(method || currency) : 'M-PESA';
  let maskedAccount = '';

  try {
    await client.query('BEGIN');
    const uRes = await client.query<any>(
      'SELECT email, full_name, deriv_client_id, phone, virtual_workspace_balance, real_wallets_json, demo_wallets_json FROM users WHERE id = $1 FOR UPDATE',
      [req.user!.id]
    );
    const user = uRes.rows[0];
    if (!user) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'User not found' });
      return;
    }
    userEmail = String(user.email || '');
    userFullName = String(user.full_name || '');
    accountId = String(user.deriv_client_id || '').trim() || `CR${String(req.user!.id).padStart(7, '0')}`;

    if (verification_code) {
      const otpCheck = await verifyWithdrawOtpCode(client, user.email, String(verification_code), true);
      if (!otpCheck.ok && !cashierUrl) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: otpCheck.error || 'Invalid email verification code.' });
        return;
      }
    } else if (!isCryptoOnlyMethod) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Email verification code is required before withdrawing.' });
      return;
    }

    const profilePhone = normalizeKenyaPhone(user.phone || '');
    if (!isCryptoOnlyMethod && !requestedPhone) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: 'Enter your M-Pesa phone number to complete this withdrawal.',
      });
      return;
    }
    if (profilePhone && requestedPhone && profilePhone !== requestedPhone) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: 'Withdrawals must go to your registered profile phone number.',
      });
      return;
    }
    resolvedPhone = profilePhone || requestedPhone;
    maskedAccount = maskPayoutAccount(isCryptoOnlyMethod ? String(method || currency) : resolvedPhone, isCryptoOnlyMethod);

    const limits = await resolveMpesaLimitsForUser(client, req.user!.id, !isCryptoOnlyMethod ? resolvedPhone : undefined);
    if (!isCryptoOnlyMethod) {
      if (amt < limits.minWithdrawUsd || amt > limits.maxWithdrawUsd) {
        await client.query('ROLLBACK');
        res.status(400).json({
          error: `M-PESA withdrawals must be between $${limits.minWithdrawUsd.toFixed(2)} USD and $${limits.maxWithdrawUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD per transaction.`,
        });
        return;
      }
      if (amountKsh > limits.maxSingleTxKsh + 1e-6) {
        await client.query('ROLLBACK');
        res.status(400).json({
          error: `Single M-PESA withdrawal cannot exceed KSH ${limits.maxSingleTxKsh.toLocaleString('en-US')}.`,
        });
        return;
      }
      if (limits.remainingReceivableKsh !== null && amountKsh > limits.remainingReceivableKsh + 1e-6) {
        await client.query('ROLLBACK');
        res.status(400).json({
          error: `Withdrawal of KSH ${formatKshCompact(amountKsh)} exceeds your remaining M-PESA receivable room of KSH ${formatKshCompact(limits.remainingReceivableKsh)} (${limits.mpesaBalanceCapKsh.toLocaleString('en-US')} KSH wallet cap).`,
        });
        return;
      }
    }

    const computedDailyLimit = limits.remainingDailySendKsh;
    const projectedMpesaBalanceKsh = Number(((limits.mpesaBalance ?? 0) + amountKsh).toFixed(2));

    const rw = parseJsonObj(user.real_wallets_json, {
      main_usd: 0,
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    });
    const avail = Number(rw.main_usd || 0);
    if (avail + 1e-9 < amt) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: `Insufficient Real Main USD Wallet balance ($${avail.toFixed(2)} available). Transfer funds from Options, CFDs, or Exchange to USD Wallet first.`,
      });
      return;
    }
    rw.main_usd = Number(Math.max(0, avail - amt).toFixed(2));
    const nextPhone = user.phone ? user.phone : resolvedPhone || '';
    const updated = await client.query<any>(
      'UPDATE users SET real_wallets_json = $1, phone = $2, updated_at = NOW() WHERE id = $3 RETURNING virtual_workspace_balance, real_wallets_json, demo_wallets_json',
      [JSON.stringify(rw), nextPhone, req.user!.id]
    );
    freshUser = updated.rows[0];

    const txRes = await client.query(
      `INSERT INTO cashier_transactions (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
       VALUES ($1, 'withdrawal', $2, $3, 'USD Wallet', $4, $5, $6, $7, 'pending', $8, $9)
       RETURNING ${CASHIER_TX_COLS}`,
      [
        req.user!.id,
        isCryptoOnlyMethod ? method : `M-Pesa · ${merchantName}`,
        shouldSyncBridge ? 'zuritrade' : 'deriv',
        isCryptoOnlyMethod ? method : `M-Pesa ${resolvedPhone}`,
        amt,
        currency,
        ref,
        mode,
        JSON.stringify({
          pendingFlow: true,
          traceId,
          accountId,
          payoutMethod: payoutMethodLabel,
          maskedAccount,
          isCryptoOnlyMethod,
          shouldSyncBridge,
          cashierUrl,
          accountMode: mode,
          walletBucket: 'main_usd',
          userPhone: resolvedPhone,
          kesRate,
          amountKsh,
          transactionCostKsh: 0,
          projectedMpesaBalanceKsh,
          computedDailyLimit,
          merchantName,
          accountRef,
          generatedMpesaCode,
          requestedAt: requestedAt.toISOString(),
          executeAt: executeAt.toISOString(),
          updatedAt: requestedAt.toISOString(),
          attempts: 0,
        }),
      ]
    );
    tx = txRes.rows[0];

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: err instanceof Error ? err.message : 'Withdrawal failed' });
    return;
  } finally {
    client.release();
  }

  hasPendingWithdrawalsInDb = true;
  invalidateAuthUserCache(req.user!.id);
  derivWs.emitUserEvent(req.user!.id, 'balance_updated', {
    mode,
    amount: -amt,
    virtual_workspace_balance: freshUser?.virtual_workspace_balance,
    real_wallets: parseJsonObj(freshUser?.real_wallets_json, { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
    demo_wallets: parseJsonObj(freshUser?.demo_wallets_json, { main_usd: Number(freshUser?.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
  });
  derivWs.emitUserEvent(req.user!.id, 'pending_withdrawals_updated', {
    userId: req.user!.id,
    action: 'created',
    txId: tx?.id,
  });

  await addNotification(
    req.user!.id,
    'Payout Request Received',
    `Your withdrawal request of $${amt.toFixed(2)} ${currency} via ${payoutMethodLabel} (Trace ID: ${traceId}) has been received and is pending processing (approx. 3 minutes).`,
    'cashier',
    { skipEmail: true }
  ).catch(() => {});

  if (userEmail) {
    const htmlContent = buildWithdrawPendingAlertEmailHtml({
      fullName: userFullName || userEmail.split('@')[0],
      accountId,
      payoutMethod: payoutMethodLabel,
      amountUsd: amt,
      currency,
      traceId,
      requestedAt,
    });
    await sendTransactionalEmail({
      to: userEmail,
      toName: userFullName || userEmail.split('@')[0],
      template: 'system_alert',
      subject: 'Payout Request Confirmation — Pending Processing',
      htmlContent,
    }).catch(() => {});
  }

  res.json({
    transaction: tx,
    pending: true,
    traceId,
    accountId,
    payoutMethod: payoutMethodLabel,
    maskedAccount,
    requestedAt: requestedAt.toISOString(),
    executeAt: executeAt.toISOString(),
    cashierUrl,
  });
});

router.post('/cashier/transfer', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const {
    account_from = 'USD Wallet',
    account_to = 'MT5 Standard',
    account_from_id = null,
    account_to_id = null,
    sourceAccountRef: bodySourceAccountRef = null,
    destinationAccountRef: bodyDestAccountRef = null,
    account_from_ref = null,
    account_to_ref = null,
    amount,
    currency: rawCurrency = 'USD',
    accountMode = 'demo',
    idempotencyKey: bodyIdempotencyKey = '',
  } = req.body || {};

  const currency = String(rawCurrency || 'USD').trim().toUpperCase();
  if (!/^[A-Z]{3,6}$/.test(currency)) {
    res.status(400).json({ error: 'Invalid currency code', code: 'INVALID_CURRENCY' });
    return;
  }

  const rawIdemKey = String(req.get('idempotency-key') || bodyIdempotencyKey || '').trim();
  let idempotencyKey: string | null = null;
  if (rawIdemKey) {
    try {
      idempotencyKey = assertIdempotencyKey(rawIdemKey);
    } catch (err) {
      if (err instanceof MetaT5Error) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: 'Invalid Idempotency-Key', code: 'INVALID_IDEMPOTENCY_KEY' });
      return;
    }
  }

  const explicitSourceRef = String(bodySourceAccountRef || account_from_ref || '').trim().toUpperCase() || null;
  const explicitDestRef = String(bodyDestAccountRef || account_to_ref || '').trim().toUpperCase() || null;

  const mode: ModeKey = accountMode === 'real' ? 'real' : 'demo';
  const fromBucket = normalizeWalletBucket(account_from);
  const toBucket = normalizeWalletBucket(account_to);
  const fromAccId = account_from_id ? Number(account_from_id) : null;
  const toAccId = account_to_id ? Number(account_to_id) : null;
  const isDistinctAccountIdTransfer = Boolean(
    (fromAccId && toAccId && fromAccId !== toAccId) ||
    (explicitSourceRef && explicitDestRef && explicitSourceRef !== explicitDestRef)
  );

  if (fromBucket === toBucket && !isDistinctAccountIdTransfer) {
    res.status(400).json({ error: 'Source and destination wallets must be different' });
    return;
  }

  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0 || amt > MAX_CASHIER_AMOUNT) {
    res.status(400).json({ error: 'Transfer amount must be positive and within allowed limits' });
    return;
  }

  if (!pool) {
    res.status(503).json({ error: 'Database unavailable' });
    return;
  }

  const transferFingerprint = idempotencyKey
    ? computeRequestFingerprint({
        op: 'cashier_transfer',
        userId: req.user!.id,
        mode,
        fromBucket,
        toBucket,
        fromAccId,
        toAccId,
        explicitSourceRef,
        explicitDestRef,
        amount: Number(amt.toFixed(2)),
        currency,
      })
    : null;

  // Attempt upstream Deriv platform transfer if a Real Deriv token is linked
  if (mode === 'real' && !idempotencyKey) {
    const token = await getUserAuthToken(req.user!.id);
    if (token) {
      try {
        if (token.startsWith('ory_at_')) {
          await derivRestRequest('/wallet/v1/transfers/validate', token, {
            method: 'POST',
            body: { account_from, account_to, amount: amt, currency },
          });
          await derivRestRequest('/wallet/v1/transfers/platforms', token, {
            method: 'POST',
            body: { account_from, account_to, amount: amt, currency },
          });
        } else {
          await derivWs.requestWithToken(
            token,
            { transfer_between_accounts: 1, account_from, account_to, amount: amt, currency },
            4500
          );
        }
      } catch {
        // Proceed with atomic DB wallet accounting
      }
    }
  }

  const client = await pool.connect();
  let clientReleased = false;
  const releaseClient = () => {
    if (!clientReleased) {
      clientReleased = true;
      client.release();
    }
  };
  try {
    await client.query('BEGIN');

    if (idempotencyKey) {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `cashier_transfer:${req.user!.id}:${idempotencyKey}`,
      ]);
      const existingTxRes = await client.query<any>(
        `SELECT ${CASHIER_TX_COLS}, idempotency_key, metat5_account_ref, completed_at, metadata_json
         FROM cashier_transactions
         WHERE user_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [req.user!.id, idempotencyKey]
      );
      const existingTx = existingTxRes.rows[0];
      if (existingTx) {
        const storedMeta = parseJsonObj(existingTx.metadata_json, {} as Record<string, any>);
        const storedFp = storedMeta?.requestFingerprint;
        if (storedFp && transferFingerprint && storedFp !== transferFingerprint) {
          await client.query('ROLLBACK');
          res.status(409).json({
            error: 'Idempotency-Key was already used with different transfer parameters.',
            code: 'IDEMPOTENCY_KEY_CONFLICT',
          });
          return;
        }
        const replayUserRes = await client.query<any>(
          'SELECT virtual_workspace_balance, real_wallets_json, demo_wallets_json FROM users WHERE id = $1',
          [req.user!.id]
        );
        const replayUser = replayUserRes.rows[0];
        await client.query('COMMIT');
        releaseClient();
        const { metadata_json: _meta, ...cleanTx } = existingTx;
        res.json({
          transaction: cleanTx,
          accountMode: existingTx.account_mode || mode,
          virtualWorkspaceBalance: replayUser?.virtual_workspace_balance,
          realWallets: parseJsonObj(replayUser?.real_wallets_json, {}),
          demoWallets: parseJsonObj(replayUser?.demo_wallets_json, {}),
          metat5AccountRef: existingTx.metat5_account_ref || null,
          idempotentReplay: true,
        });
        return;
      }
    }

    const userRes = await client.query<any>(
      `SELECT virtual_workspace_balance, real_wallets_json, demo_wallets_json,
              exchange_balances_json, real_exchange_balances_json
       FROM users WHERE id = $1 FOR UPDATE`,
      [req.user!.id]
    );
    const user = userRes.rows[0];
    if (!user) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const isVirtualMode = mode === 'demo';
    const accRes = await client.query<any>(
      `SELECT id, deriv_login_id, account_type, platform, currency, last_known_balance
       FROM connected_accounts
       WHERE user_id = $1 AND is_virtual = $2 AND status = 'active'
       ORDER BY id ASC`,
      [req.user!.id, isVirtualMode]
    );
    const modeAccounts = accRes.rows;

    const accBucketOf = (a: any): WalletBucket => {
      const p = String(a.platform || '').toLowerCase();
      const t = String(a.account_type || '').toLowerCase();
      if (p.includes('gold') || p.includes('swap') || p === 'ctrader' || t.includes('gold') || t.includes('swap') || t.includes('ctrader')) {
        return 'mt5_gold';
      }
      if (p.includes('mt5') || p.includes('cfd') || t.includes('cfd') || t.includes('standard') || t.includes('zero') || t.includes('fin')) {
        return 'mt5_standard';
      }
      return 'options';
    };

    const findMatchingConnectedAccount = (bucket: WalletBucket, preferredId?: number | null, labelHint?: string) => {
      if (bucket === 'main_usd' || bucket === 'exchange_usdt') return null;
      if (preferredId) {
        const byId = modeAccounts.find((a) => Number(a.id) === preferredId);
        if (byId && accBucketOf(byId) === bucket) return byId;
      }
      if (bucket === 'options') return modeAccounts.find((a) => a.platform === 'deriv' || !a.platform) || null;
      const candidates = modeAccounts.filter((a) => accBucketOf(a) === bucket);
      if (candidates.length === 0) return null;
      const hint = String(labelHint || '').toLowerCase();
      if (hint) {
        const byHint = candidates.find((a) => {
          const t = String(a.account_type || '').toLowerCase();
          return t === hint || t.includes(hint) || hint.includes(t);
        });
        if (byHint) return byHint;
      }
      return (
        candidates.find((a) => String(a.account_type || '').toLowerCase().includes('standard 3')) ||
        candidates.find((a) => Number(a.last_known_balance ?? 0) > 0) ||
        candidates[candidates.length - 1]
      );
    };

    const rw = parseJsonObj(user.real_wallets_json, {
      main_usd: 0,
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    });
    const dw = parseJsonObj(user.demo_wallets_json, {
      main_usd: Number(user.virtual_workspace_balance ?? 0),
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    });
    const dex = parseJsonObj(user.exchange_balances_json, { USDT: 0, USDC: 0, BTC: 0, ETH: 0 });
    const rex = parseJsonObj(user.real_exchange_balances_json, { USDT: 0, USDC: 0, BTC: 0, ETH: 0 });

    const fromMatchedAcc = findMatchingConnectedAccount(fromBucket, fromAccId, account_from);
    const toMatchedAcc = findMatchingConnectedAccount(toBucket, toAccId, account_to);

    if (fromMatchedAcc?.currency && String(fromMatchedAcc.currency).toUpperCase() !== currency) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: `Currency mismatch: source account uses ${String(fromMatchedAcc.currency).toUpperCase()}, not ${currency}.`,
        code: 'CURRENCY_MISMATCH',
      });
      return;
    }
    if (toMatchedAcc?.currency && String(toMatchedAcc.currency).toUpperCase() !== currency) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: `Currency mismatch: destination account uses ${String(toMatchedAcc.currency).toUpperCase()}, not ${currency}.`,
        code: 'CURRENCY_MISMATCH',
      });
      return;
    }

    const getBucketBalance = (bucket: WalletBucket, matchedAcc?: any): number => {
      if (mode === 'real') {
        if (bucket === 'main_usd') return Number(rw.main_usd ?? 0);
        if (bucket === 'options') {
          return matchedAcc ? Number(matchedAcc.last_known_balance ?? 0) : Number(rw.options ?? 0);
        }
        if (bucket === 'exchange_usdt') return Number(rex.USDT ?? rw.exchange_usdt ?? 0);
        if (matchedAcc && (Number(matchedAcc.last_known_balance ?? 0) > 0 || isDistinctAccountIdTransfer || Number(rw[bucket] ?? 0) === 0)) {
          return Number(matchedAcc.last_known_balance ?? 0);
        }
        return Number(rw[bucket] ?? 0);
      } else {
        if (bucket === 'main_usd') return Number(user.virtual_workspace_balance ?? dw.main_usd ?? 0);
        if (bucket === 'options') {
          return matchedAcc ? Number(matchedAcc.last_known_balance ?? 0) : Number(dw.options ?? 0);
        }
        if (bucket === 'exchange_usdt') return Number(dex.USDT ?? dw.exchange_usdt ?? 0);
        if (matchedAcc && (Number(matchedAcc.last_known_balance ?? 0) > 0 || isDistinctAccountIdTransfer || Number(dw[bucket] ?? 0) === 0)) {
          return Number(matchedAcc.last_known_balance ?? 0);
        }
        return Number(dw[bucket] ?? 0);
      }
    };

    const sourceBal = getBucketBalance(fromBucket, fromMatchedAcc);
    if (sourceBal + 1e-9 < amt) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: `Insufficient ${mode.toUpperCase()} ${bucketDisplayName(fromBucket)} balance ($${sourceBal.toFixed(2)} available)`,
        code: 'INSUFFICIENT_FUNDS',
      });
      return;
    }

    const nextSourceBal = Number(Math.max(0, sourceBal - amt).toFixed(2));
    const nextDestBal = Number((getBucketBalance(toBucket, toMatchedAcc) + amt).toFixed(2));

    const applyBucketUpdate = async (bucket: WalletBucket, nextVal: number, matchedAcc: any) => {
      if (mode === 'real') {
        if (bucket === 'main_usd') {
          rw.main_usd = nextVal;
          return;
        }
        if (matchedAcc) {
          await client.query(
            'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
            [nextVal, matchedAcc.id]
          );
          matchedAcc.last_known_balance = nextVal;
          const bucketAccs = modeAccounts.filter((a) => accBucketOf(a) === bucket);
          rw[bucket] =
            bucketAccs.length > 0 && (bucket === 'mt5_standard' || bucket === 'mt5_gold')
              ? Number(bucketAccs.reduce((s, a) => s + Number(a.last_known_balance ?? 0), 0).toFixed(2))
              : nextVal;
        } else {
          rw[bucket] = nextVal;
        }
        if (bucket === 'exchange_usdt') {
          rex.USDT = nextVal;
        }
      } else {
        if (bucket === 'main_usd') {
          user.virtual_workspace_balance = nextVal;
          dw.main_usd = nextVal;
          return;
        }
        if (matchedAcc) {
          await client.query(
            'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
            [nextVal, matchedAcc.id]
          );
          matchedAcc.last_known_balance = nextVal;
          const bucketAccs = modeAccounts.filter((a) => accBucketOf(a) === bucket);
          dw[bucket] =
            bucketAccs.length > 0 && (bucket === 'mt5_standard' || bucket === 'mt5_gold')
              ? Number(bucketAccs.reduce((s, a) => s + Number(a.last_known_balance ?? 0), 0).toFixed(2))
              : nextVal;
        } else {
          dw[bucket] = nextVal;
        }
        if (bucket === 'exchange_usdt') {
          dex.USDT = nextVal;
        }
      }
    };

    const ref = `TRF-${randomId(4).toUpperCase()}`;
    let sourceAccountRef: string | null = null;
    let destinationAccountRef: string | null = null;

    // Atomically enforce METAT5 margin lock BEFORE debiting a CFD bucket and sync pre-transfer
    // authoritative balance BEFORE updating users/connected_accounts to prevent double-counting.
    // Covers both cross-bucket transfers and same-bucket distinct-account CFD-to-CFD transfers.
    if (fromBucket === 'mt5_standard' || fromBucket === 'mt5_gold') {
      const debitRes = await verifyAndDebitAllocationInTx(client, {
        userId: req.user!.id,
        mode,
        bucket: fromBucket,
        connectedAccountId: fromMatchedAcc?.id ?? fromAccId ?? null,
        accountRef: explicitSourceRef,
        amount: amt,
        currency,
        referenceId: ref,
        idempotencyKey: idempotencyKey ? `cashier-out:${idempotencyKey}` : `cashier-out:${ref}`,
        actor: 'cashier_transfer',
      });
      if (!debitRes.ok) {
        await client.query('ROLLBACK');
        res.status(409).json({
          error: debitRes.error || 'Funds are committed to active CFD positions or pending orders.',
          code: 'MARGIN_LOCKED',
        });
        return;
      }
      sourceAccountRef = debitRes.accountRef || null;
    }

    if (toBucket === 'mt5_standard' || toBucket === 'mt5_gold') {
      const syncRes = await syncAllocationInTx(client, {
        userId: req.user!.id,
        mode,
        bucket: toBucket,
        connectedAccountId: toMatchedAcc?.id ?? toAccId ?? null,
        accountRef: explicitDestRef,
        amount: amt,
        currency,
        referenceId: ref,
        idempotencyKey: idempotencyKey ? `cashier-in:${idempotencyKey}` : `cashier-in:${ref}`,
        actor: 'cashier_transfer',
      });
      destinationAccountRef = syncRes.accountRef || null;
    }

    await applyBucketUpdate(fromBucket, nextSourceBal, fromMatchedAcc);
    await applyBucketUpdate(toBucket, nextDestBal, toMatchedAcc);

    if (mode === 'real') {
      await client.query(
        'UPDATE users SET real_wallets_json = $1, real_exchange_balances_json = $2, updated_at = NOW() WHERE id = $3',
        [JSON.stringify(rw), JSON.stringify(rex), req.user!.id]
      );
    } else {
      await client.query(
        'UPDATE users SET virtual_workspace_balance = $1, demo_wallets_json = $2, exchange_balances_json = $3, updated_at = NOW() WHERE id = $4',
        [user.virtual_workspace_balance, JSON.stringify(dw), JSON.stringify(dex), req.user!.id]
      );
    }

    const metat5AccountRef = sourceAccountRef || destinationAccountRef || null;
    const txMeta = transferFingerprint
      ? {
          requestFingerprint: transferFingerprint,
          sourceAccountRef,
          destinationAccountRef,
        }
      : {
          sourceAccountRef,
          destinationAccountRef,
        };

    const txRes = await client.query(
      `INSERT INTO cashier_transactions (
         user_id, tx_type, method, provider, account_from, account_to,
         amount, currency, reference_id, status, account_mode,
         idempotency_key, metat5_account_ref, completed_at, metadata_json
       )
       VALUES ($1, 'transfer', 'Internal Platform Transfer', 'deriv', $2, $3, $4, $5, $6, 'completed', $7, $8, $9, NOW(), $10::jsonb)
       RETURNING ${CASHIER_TX_COLS}, idempotency_key, metat5_account_ref, completed_at`,
      [
        req.user!.id,
        account_from || bucketDisplayName(fromBucket),
        account_to || bucketDisplayName(toBucket),
        amt,
        currency,
        ref,
        mode,
        idempotencyKey,
        metat5AccountRef,
        JSON.stringify(txMeta),
      ]
    );

    let syncedSourceTermId: number | null = null;
    let syncedDestTermId: number | null = null;
    if (sourceAccountRef) {
      syncedSourceTermId = await syncTerminalAccountBalanceInTx(client, {
        userId: req.user!.id,
        accountRef: sourceAccountRef,
        delta: -amt,
        mode,
        referenceId: ref,
        comment: `Transfer out to ${bucketDisplayName(toBucket)}`,
      });
    }
    if (destinationAccountRef) {
      syncedDestTermId = await syncTerminalAccountBalanceInTx(client, {
        userId: req.user!.id,
        accountRef: destinationAccountRef,
        delta: amt,
        mode,
        referenceId: ref,
        comment: `Transfer in from ${bucketDisplayName(fromBucket)}`,
      });
    }

    await client.query('COMMIT');
    releaseClient();
    invalidateAuthUserCache(req.user!.id);

    derivWs.emitUserEvent(req.user!.id, 'balance_updated', {
      mode,
      from: fromBucket,
      to: toBucket,
      real_wallets: rw,
      realWallets: rw,
      demo_wallets: dw,
      demoWallets: dw,
      virtual_workspace_balance: user.virtual_workspace_balance,
    });
    derivWs.emitUserEvent(req.user!.id, 'account_updated', { userId: req.user!.id });

    if (sourceAccountRef) {
      if (syncedSourceTermId) {
        void broadcastTerminalAccountBalanceSync(req.user!.id, syncedSourceTermId);
      } else {
        void syncTerminalAccountBalanceAfterTransfer({
          userId: req.user!.id,
          accountRef: sourceAccountRef,
          delta: -amt,
          mode,
          referenceId: ref,
          comment: `Transfer out to ${bucketDisplayName(toBucket)}`,
        });
      }
    }
    if (destinationAccountRef) {
      if (syncedDestTermId) {
        void broadcastTerminalAccountBalanceSync(req.user!.id, syncedDestTermId);
      } else {
        void syncTerminalAccountBalanceAfterTransfer({
          userId: req.user!.id,
          accountRef: destinationAccountRef,
          delta: amt,
          mode,
          referenceId: ref,
          comment: `Transfer in from ${bucketDisplayName(fromBucket)}`,
        });
      }
    }

    await addNotification(
      req.user!.id,
      'Transfer Complete',
      `[${mode.toUpperCase()}] Transferred $${amt.toFixed(2)} from ${bucketDisplayName(fromBucket)} to ${bucketDisplayName(toBucket)}.`,
      'cashier'
    );

    res.json({
      transaction: txRes.rows[0],
      accountMode: mode,
      virtualWorkspaceBalance: user.virtual_workspace_balance,
      realWallets: rw,
      demoWallets: dw,
      metat5AccountRef,
      sourceAccountRef,
      destinationAccountRef,
      idempotentReplay: false,
    });
  } catch (err) {
    if (!clientReleased) {
      await client.query('ROLLBACK').catch(() => {});
    }
    if (err instanceof MetaT5Error) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'Transfer failed' });
  } finally {
    releaseClient();
  }
});

router.get('/cashier/payment-agents', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const country = String(req.query.country || 'ke').toLowerCase();
  const currency = String(req.query.currency || 'USD').toUpperCase();
  const token = await getUserAuthToken(req.user!.id);

  if (token && !token.startsWith('ory_at_')) {
    try {
      const resp = await derivWs.requestWithToken(token, { paymentagent_list: country, currency }, 4500);
      if (resp?.paymentagent_list?.list?.length > 0) {
        res.json({ agents: resp.paymentagent_list.list });
        return;
      }
    } catch {
      // fallback
    }
  }

  res.json({
    agents: [
      {
        paymentagent_loginid: 'CR900142',
        name: 'Savannah Pay Express (M-Pesa)',
        summary: 'Instant M-Pesa & Airtel Money deposits/withdrawals in KES & USD.',
        deposit_commission: '0%',
        withdrawal_commission: '1.0%',
        supported_payment_methods: [{ payment_method: 'M-Pesa' }, { payment_method: 'Mobile Money' }],
        min_withdrawal: 5,
        max_withdrawal: 2500,
      },
      {
        paymentagent_loginid: 'CR900288',
        name: 'Nairobi FX Cashier Hub',
        summary: 'Verified local agent supporting Pesalink, M-Pesa Paybill & Equity Bank.',
        deposit_commission: '0%',
        withdrawal_commission: '0.5%',
        supported_payment_methods: [{ payment_method: 'M-Pesa' }, { payment_method: 'Bank Transfer' }],
        min_withdrawal: 10,
        max_withdrawal: 5000,
      },
      {
        paymentagent_loginid: 'CR900410',
        name: 'EastAfrica Digital Agents',
        summary: '24/7 automated Mobile Money & Crypto P2P settlement.',
        deposit_commission: '0%',
        withdrawal_commission: '1.5%',
        supported_payment_methods: [{ payment_method: 'Mobile Money' }, { payment_method: 'USDT TRC20' }],
        min_withdrawal: 5,
        max_withdrawal: 3000,
      },
    ],
  });
});

router.post('/cashier/payment-agents/withdraw', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const {
    paymentagent_loginid,
    amount,
    currency = 'USD',
    verification_code,
    accountMode = 'real',
    phone,
    userPhone,
    syncBridge = true,
  } = req.body || {};
  if (String(accountMode || 'real').toLowerCase() !== 'real') {
    res.status(403).json({ error: 'Payment agent withdrawals are only permitted on Real Main USD accounts.' });
    return;
  }
  const mode: ModeKey = 'real';
  const amt = Number(amount);
  if (!paymentagent_loginid || !Number.isFinite(amt) || amt <= 0 || amt > MAX_CASHIER_AMOUNT) {
    res.status(400).json({ error: 'Agent ID and valid bounded amount are required' });
    return;
  }

  if (!pool) {
    res.status(503).json({ error: 'Database unavailable' });
    return;
  }

  const requestedPhone = normalizeKenyaPhone(phone ?? userPhone ?? '');
  const kesRate = await getLiveKesRate();
  const amountKsh = Number((amt * kesRate).toFixed(2));
  if (amt < MIN_MPESA_WITHDRAW_USD || amt > MAX_MPESA_WITHDRAW_USD) {
    res.status(400).json({
      error: `M-PESA withdrawals must be between $${MIN_MPESA_WITHDRAW_USD.toFixed(2)} USD and $${MAX_MPESA_WITHDRAW_USD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD per transaction.`,
    });
    return;
  }
  if (amountKsh > MAX_SINGLE_MPESA_TX_KSH + 1e-6) {
    res.status(400).json({
      error: `Single M-PESA withdrawal cannot exceed KSH ${MAX_SINGLE_MPESA_TX_KSH.toLocaleString('en-US')}.`,
    });
    return;
  }

  const bridgeCfg = syncBridge !== false ? await getEffectiveBridgeConfig() : null;
  const shouldSyncBridge = Boolean(bridgeCfg && bridgeCfg.enabled && bridgeCfg.secret);

  const ref = `PAW-${randomId(4).toUpperCase()}`;
  const generatedMpesaCode = generateMpesaCode();
  const merchantName = bridgeCfg?.merchantName || DEFAULT_MPESA_MERCHANT;
  const accountRef = deriveAccountMpesaRef(req.user!.id, bridgeCfg?.accountNumber);
  const client = await pool.connect();
  let tx: any;
  let freshUser: any;
  let bridgeSynced = false;
  let resolvedPhone = '';
  let finalMpesaCode = generatedMpesaCode;
  let finalMpesaBalKsh = amountKsh;
  let finalDailyLimitRemaining = DAILY_MPESA_LIMIT_KSH;
  let finalMerchantName = merchantName;
  let finalSmsBody = '';
  let newDerivMainUsd = 0;
  let savedMpesaRow: any = null;

  try {
    await client.query('BEGIN');
    const uRes = await client.query<any>(
      'SELECT email, phone, virtual_workspace_balance, real_wallets_json, demo_wallets_json FROM users WHERE id = $1 FOR UPDATE',
      [req.user!.id]
    );
    const user = uRes.rows[0];
    if (!user) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'User not found' });
      return;
    }

    if (verification_code) {
      const otpCheck = await verifyWithdrawOtpCode(client, user.email, String(verification_code), true);
      if (!otpCheck.ok) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: otpCheck.error || 'Invalid verification code.' });
        return;
      }
    }

    const profilePhone = normalizeKenyaPhone(user.phone || '');
    if (!requestedPhone) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Enter your M-Pesa phone number to complete this agent payout.' });
      return;
    }
    if (profilePhone && requestedPhone !== profilePhone) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: 'Payment agent payouts must use your registered profile phone number.',
      });
      return;
    }
    resolvedPhone = profilePhone || requestedPhone;

    const limits = await resolveMpesaLimitsForUser(client, req.user!.id, resolvedPhone);
    if (amt < limits.minWithdrawUsd || amt > limits.maxWithdrawUsd) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: `M-PESA withdrawals must be between $${limits.minWithdrawUsd.toFixed(2)} USD and $${limits.maxWithdrawUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD per transaction.`,
      });
      return;
    }
    if (amountKsh > limits.maxSingleTxKsh + 1e-6) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: `Single M-PESA withdrawal cannot exceed KSH ${limits.maxSingleTxKsh.toLocaleString('en-US')}.`,
      });
      return;
    }
    if (limits.remainingReceivableKsh !== null && amountKsh > limits.remainingReceivableKsh + 1e-6) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: `Withdrawal of KSH ${formatKshCompact(amountKsh)} exceeds your remaining M-PESA receivable room of KSH ${formatKshCompact(limits.remainingReceivableKsh)} (${limits.mpesaBalanceCapKsh.toLocaleString('en-US')} KSH wallet cap).`,
      });
      return;
    }

    const computedDailyLimit = limits.remainingDailySendKsh;
    finalDailyLimitRemaining = computedDailyLimit;
    finalMpesaBalKsh = Number(((limits.mpesaBalance ?? 0) + amountKsh).toFixed(2));

    const rw = parseJsonObj(user.real_wallets_json, { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 });
    const avail = Number(rw.main_usd || 0);
    if (avail + 1e-9 < amt) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: `Insufficient Real Main USD Wallet balance ($${avail.toFixed(2)} available). Transfer funds from Options, CFDs, or Exchange to USD Wallet first.`,
      });
      return;
    }
    rw.main_usd = Number(Math.max(0, avail - amt).toFixed(2));
    newDerivMainUsd = rw.main_usd;
    const nextPhone = user.phone ? user.phone : resolvedPhone || '';
    const updated = await client.query<any>(
      'UPDATE users SET real_wallets_json = $1, phone = $2, updated_at = NOW() WHERE id = $3 RETURNING virtual_workspace_balance, real_wallets_json, demo_wallets_json',
      [JSON.stringify(rw), nextPhone, req.user!.id]
    );
    freshUser = updated.rows[0];

    if (shouldSyncBridge && resolvedPhone) {
      const bridgeRes = await notifyZuritradeBridge({
        event: 'withdraw',
        userPhone: resolvedPhone,
        amountUsd: amt,
        amountKsh,
        kesRate,
        reference: ref,
        transactionCostKsh: 0,
        merchantName,
        accountRef,
        mpesaCode: generatedMpesaCode,
        dailyLimitRemaining: computedDailyLimit,
      });
      if (!bridgeRes.ok) {
        await client.query('ROLLBACK');
        const failStatus =
          bridgeRes.status && [400, 401, 403, 422].includes(bridgeRes.status)
            ? bridgeRes.status
            : bridgeRes.status && bridgeRes.status >= 400 && bridgeRes.status < 500
              ? 400
              : 502;
        res.status(failStatus).json({
          error: bridgeRes.error || 'Agent payout failed on ZuriTrade Connect.',
        });
        return;
      }
      bridgeSynced = true;
      const zFields = extractZuriResponseFields(bridgeRes.data);
      if (zFields.mpesaCode) finalMpesaCode = zFields.mpesaCode;
      if (zFields.mpesaBalanceKsh !== null) finalMpesaBalKsh = zFields.mpesaBalanceKsh;
      if (zFields.dailyLimitRemaining !== null) finalDailyLimitRemaining = zFields.dailyLimitRemaining;
      if (zFields.merchantName) finalMerchantName = zFields.merchantName;
      if (zFields.smsBody) finalSmsBody = zFields.smsBody;
    }

    if (!finalSmsBody) {
      finalSmsBody = formatMpesaSmsMessage({
        kind: 'withdraw',
        code: finalMpesaCode,
        amountKsh,
        merchantName: finalMerchantName,
        accountRef: resolvedPhone || accountRef,
        newMpesaBalanceKsh: finalMpesaBalKsh,
        transactionCostKsh: 0,
        dailyLimitRemaining: finalDailyLimitRemaining,
      });
    }

    const txRes = await client.query(
      `INSERT INTO cashier_transactions (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
       VALUES ($1, 'withdrawal', 'Payment Agent (M-Pesa)', $2, 'USD Wallet', $3, $4, $5, $6, 'completed', $7, $8)
       RETURNING ${CASHIER_TX_COLS}`,
      [
        req.user!.id,
        bridgeSynced ? 'zuritrade' : 'paymentagent',
        bridgeSynced ? `M-Pesa ${resolvedPhone} (${paymentagent_loginid})` : paymentagent_loginid,
        amt,
        currency,
        ref,
        mode,
        JSON.stringify({
          paymentagent_loginid,
          bridgeSynced,
          userPhone: resolvedPhone,
          amountKsh,
          transactionCostKsh: 0,
          newMpesaBalanceKsh: finalMpesaBalKsh,
          dailyLimitRemaining: finalDailyLimitRemaining,
          mpesaCode: finalMpesaCode,
          merchantName: finalMerchantName,
          smsBody: finalSmsBody,
          accountMode: mode,
          walletBucket: 'main_usd',
        }),
      ]
    );
    tx = txRes.rows[0];

    if ((mode === 'real' || bridgeSynced) && finalSmsBody) {
      savedMpesaRow = await recordMpesaSmsEntry(client, {
        userId: req.user!.id,
        userPhone: resolvedPhone,
        mpesaCode: finalMpesaCode,
        direction: 'in',
        counterpartyName: finalMerchantName,
        accountRef: resolvedPhone || paymentagent_loginid,
        amountKsh,
        feeKsh: 0,
        newBalanceKsh: finalMpesaBalKsh,
        dailyLimitRemaining: finalDailyLimitRemaining,
        smsBody: finalSmsBody,
        source: bridgeSynced ? 'zuritrade' : 'deriv',
        referenceId: ref,
        popupDismissed: false,
        txTimestamp: tx?.created_at || new Date(),
      });
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: err instanceof Error ? err.message : 'Payment agent withdrawal failed' });
    return;
  } finally {
    client.release();
  }

  const token = await getUserAuthToken(req.user!.id);
  if (token && mode === 'real') {
    try {
      if (token.startsWith('ory_at_')) {
        await derivRestRequest('/payment-agents/v1/withdraw', token, {
          method: 'POST',
          body: { paymentagent_loginid, amount: amt, currency, verification_code },
        });
      } else {
        await derivWs.requestWithToken(
          token,
          { paymentagent_withdraw: 1, paymentagent_loginid, amount: amt, currency, verification_code },
          4500
        );
      }
    } catch {
      // fallback
    }
  }

  invalidateAuthUserCache(req.user!.id);
  derivWs.emitUserEvent(req.user!.id, 'balance_updated', {
    mode,
    amount: -amt,
    virtual_workspace_balance: freshUser?.virtual_workspace_balance,
    real_wallets: parseJsonObj(freshUser?.real_wallets_json, { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
    demo_wallets: parseJsonObj(freshUser?.demo_wallets_json, { main_usd: Number(freshUser?.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
  });

  const { timeStr } = formatMpesaTimestamp();
  const toastNotification = mode === 'real' || bridgeSynced
    ? {
        type: 'withdrawal' as const,
        variant: 'truecaller' as const,
        persistent: true,
        delayMs: 20000,
        durationMs: 0,
        ledgerId: savedMpesaRow?.id ? Number(savedMpesaRow.id) : undefined,
        appLabel: 'truecaller',
        senderName: 'MPESA',
        merchantName: finalMerchantName,
        accountRef: resolvedPhone || paymentagent_loginid,
        title: `Received from ${finalMerchantName}`,
        message: `Received from ${finalMerchantName}`,
        smsBody: finalSmsBody,
        mpesaCode: finalMpesaCode,
        amountText: `+ KSH ${formatKshCompact(amountKsh)}`,
        timeLabel: timeStr,
        reference: ref,
        openMpesaChat: true,
        actionTab: 'portfolio' as const,
      }
    : {
        type: 'withdrawal' as const,
        variant: 'standard' as const,
        durationMs: 2200,
        title: 'Payout submitted',
        message: 'Agent payout submitted',
        reference: ref,
        actionTab: 'portfolio' as const,
      };

  derivWs.emitUserEvent(req.user!.id, 'cashier_notification', toastNotification);

  await addNotification(
    req.user!.id,
    'Payment Agent Withdrawal',
    finalSmsBody ||
      `[${mode.toUpperCase()}] ${amt.toFixed(2)} ${currency} withdrawn via Agent ${paymentagent_loginid}${bridgeSynced ? ` to M-Pesa (${resolvedPhone})` : ''} (Ref: ${ref})`,
    'cashier'
  );
  res.json({
    transaction: tx,
    bridgeSynced,
    mpesaCode: finalMpesaCode,
    newMpesaBalanceKsh: finalMpesaBalKsh,
    dailyLimitRemaining: finalDailyLimitRemaining,
    smsBody: finalSmsBody,
    toastNotification,
  });
});

router.get('/cashier/p2p/adverts', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const token = await getUserAuthToken(req.user!.id);
  if (token && !token.startsWith('ory_at_')) {
    try {
      const resp = await derivWs.requestWithToken(token, { p2p_advert_list: 1 }, 4500);
      if (resp?.p2p_advert_list?.list?.length > 0) {
        res.json({ adverts: resp.p2p_advert_list.list });
        return;
      }
    } catch {
      // fallback
    }
  }

  res.json({
    adverts: [
      { id: 'P2P-101', advertiser_details: { name: 'KenyaTrades_KE', rating: 4.95, completed_orders_count: 1240 }, type: 'buy', rate: 130.2, local_currency: 'KES', min_order_amount_limit: 10, max_order_amount_limit: 1000, payment_method_names: ['M-Pesa', 'Bank'] },
      { id: 'P2P-102', advertiser_details: { name: 'AlphaFX_Desk', rating: 4.91, completed_orders_count: 890 }, type: 'sell', rate: 129.4, local_currency: 'KES', min_order_amount_limit: 15, max_order_amount_limit: 2500, payment_method_names: ['M-Pesa', 'Airtel Money'] },
      { id: 'P2P-103', advertiser_details: { name: 'SwiftSettle_Pro', rating: 4.88, completed_orders_count: 615 }, type: 'buy', rate: 130.5, local_currency: 'KES', min_order_amount_limit: 5, max_order_amount_limit: 500, payment_method_names: ['M-Pesa'] },
    ],
  });
});

router.post('/cashier/p2p/orders', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const { advert_id, amount, type = 'buy', accountMode = 'demo' } = req.body || {};
  const mode: ModeKey = accountMode === 'real' ? 'real' : 'demo';
  const amt = Number(amount);
  const p2pType = String(type).toLowerCase() === 'sell' ? 'sell' : 'buy';
  if (!advert_id || !Number.isFinite(amt) || amt <= 0 || amt > MAX_CASHIER_AMOUNT) {
    res.status(400).json({ error: 'Advert ID and valid positive amount required' });
    return;
  }

  if (!pool) {
    res.status(503).json({ error: 'Database unavailable' });
    return;
  }

  const ref = `P2P-${randomId(4).toUpperCase()}`;
  const client = await pool.connect();
  let order: any;
  let freshUser: any;
  try {
    await client.query('BEGIN');
    const uRes = await client.query<any>(
      'SELECT virtual_workspace_balance, real_wallets_json, demo_wallets_json FROM users WHERE id = $1 FOR UPDATE',
      [req.user!.id]
    );
    const user = uRes.rows[0];
    if (!user) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'User not found' });
      return;
    }

    if (mode === 'real') {
      const rw = parseJsonObj(user.real_wallets_json, { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 });
      const avail = Number(rw.main_usd || 0);
      if (p2pType === 'sell' && avail + 1e-9 < amt) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: `Insufficient Real Main USD Wallet balance ($${avail.toFixed(2)} available). Transfer funds to USD Wallet first.` });
        return;
      }
      rw.main_usd = Number((p2pType === 'buy' ? avail + amt : Math.max(0, avail - amt)).toFixed(2));
      const updated = await client.query<any>(
        'UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2 RETURNING virtual_workspace_balance, real_wallets_json, demo_wallets_json',
        [JSON.stringify(rw), req.user!.id]
      );
      freshUser = updated.rows[0];
    } else {
      const avail = Number(user.virtual_workspace_balance || 0);
      if (p2pType === 'sell' && avail + 1e-9 < amt) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: `Insufficient Demo Main USD Wallet balance ($${avail.toFixed(2)} available). Transfer funds to USD Wallet first.` });
        return;
      }
      const nextMain = Number((p2pType === 'buy' ? avail + amt : Math.max(0, avail - amt)).toFixed(2));
      const dw = parseJsonObj(user.demo_wallets_json, { main_usd: nextMain, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 });
      dw.main_usd = nextMain;
      const updated = await client.query<any>(
        'UPDATE users SET virtual_workspace_balance = $1, demo_wallets_json = $2, updated_at = NOW() WHERE id = $3 RETURNING virtual_workspace_balance, real_wallets_json, demo_wallets_json',
        [nextMain, JSON.stringify(dw), req.user!.id]
      );
      freshUser = updated.rows[0];
    }

    const txRes = await client.query(
      `INSERT INTO cashier_transactions (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
       VALUES ($1, 'p2p', $2, 'deriv_p2p', $3, $4, $5, 'USD', $6, 'completed', $7, $8)
       RETURNING ${CASHIER_TX_COLS}`,
      [
        req.user!.id,
        `P2P ${p2pType.toUpperCase()}`,
        p2pType === 'sell' ? 'USD Wallet' : String(advert_id),
        p2pType === 'buy' ? 'USD Wallet' : String(advert_id),
        amt,
        ref,
        mode,
        JSON.stringify({ advert_id, type: p2pType, accountMode: mode, walletBucket: 'main_usd' }),
      ]
    );
    order = txRes.rows[0];
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: err instanceof Error ? err.message : 'P2P order failed' });
    return;
  } finally {
    client.release();
  }

  invalidateAuthUserCache(req.user!.id);
  derivWs.emitUserEvent(req.user!.id, 'balance_updated', {
    mode,
    amount: p2pType === 'buy' ? amt : -amt,
    virtual_workspace_balance: freshUser?.virtual_workspace_balance,
    real_wallets: parseJsonObj(freshUser?.real_wallets_json, { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
    demo_wallets: parseJsonObj(freshUser?.demo_wallets_json, { main_usd: Number(freshUser?.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
  });
  res.json({ order });
});

async function requireWebhookSecret(req: AuthRequest, res: any, next: any) {
  const authCheck = await verifyIncomingBridgeSecret(req.get('x-deriv-secret'));
  if (!authCheck.ok) {
    res.status(401).json({ error: authCheck.reason || 'Unauthorized webhook secret' });
    return;
  }
  next();
}

async function handleInboundZuritradeWebhook(req: AuthRequest, res: any) {
  const rawBody = req.body || {};
  const rawEvent = String(rawBody.event || rawBody.type || '').trim().toLowerCase();

  const isP2pOrSmsEvent =
    rawEvent === 'p2p_sent' ||
    rawEvent === 'p2p_received' ||
    rawEvent === 'other_sent' ||
    rawEvent === 'other_received' ||
    rawEvent === 'mpesa_sms' ||
    rawEvent === 'failed' ||
    rawEvent === 'mshwari_deposit' ||
    rawEvent === 'mshwari_withdraw' ||
    rawEvent === 'ziidi_deposit' ||
    rawEvent === 'ziidi_withdraw' ||
    rawEvent === 'globalpay_sent' ||
    rawEvent === 'globalpay_received' ||
    rawEvent === 'globalpay_topup' ||
    rawEvent === 'globalpay_withdraw';

  const normalizedDerivEvent: 'deposit' | 'withdraw' | null =
    rawEvent === 'deposit'
      ? 'deposit'
      : rawEvent === 'withdraw' || rawEvent === 'withdrawal'
        ? 'withdraw'
        : null;

  if (!normalizedDerivEvent && !isP2pOrSmsEvent) {
    res.status(400).json({
      error:
        'Invalid event type. Expected "deposit", "withdraw", "p2p_sent", "p2p_received", "mshwari_deposit", "mshwari_withdraw", "ziidi_deposit", "ziidi_withdraw", "globalpay_sent", "globalpay_received", or "failed".',
    });
    return;
  }

  if (!pool) {
    res.status(503).json({ error: 'Database unavailable' });
    return;
  }

  const kesRate = await getLiveKesRate();
  const rawUsd = Number(rawBody.amountUsd ?? rawBody.amount_usd ?? rawBody.amount ?? 0);
  const rawKsh = Number(rawBody.amountKsh ?? rawBody.amount_ksh ?? 0);
  const incomingPhone = String(rawBody.userPhone ?? rawBody.phone ?? '').trim();
  const normalizedPhone = normalizeKenyaPhone(incomingPhone) || incomingPhone;
  const incomingEmail = String(rawBody.userEmail ?? rawBody.email ?? '').trim().toLowerCase();
  const incomingUserId = Number(rawBody.userId ?? rawBody.user_id ?? 0);
  const customRef = String(rawBody.reference || rawBody.referenceId || '').trim().slice(0, 80);

  const bridgeCfg = await getEffectiveBridgeConfig();
  const inboundFields = extractZuriResponseFields(rawBody);
  const defaultProductMerchant = rawEvent.includes('mshwari')
    ? 'M-Shwari'
    : rawEvent.includes('ziidi')
      ? 'ZIIDI'
      : rawEvent.includes('globalpay')
        ? 'GlobalPay Visa Card'
        : DEFAULT_MPESA_MERCHANT;
  const counterpartyName =
    String(rawBody.counterpartyName || rawBody.counterparty_name || '').trim() ||
    inboundFields.merchantName ||
    (isP2pOrSmsEvent ? defaultProductMerchant : bridgeCfg.merchantName || DEFAULT_MPESA_MERCHANT);
  const counterpartyPhone =
    normalizeKenyaPhone(String(rawBody.counterpartyPhone || rawBody.counterparty_phone || '').trim()) ||
    String(rawBody.counterpartyPhone || rawBody.counterparty_phone || '').trim();
  const finalMpesaCode = inboundFields.mpesaCode || generateMpesaCode();
  const txTimestampRaw = rawBody.txTimestamp || rawBody.timestamp || rawBody.createdAt;
  const txDate = txTimestampRaw && !Number.isNaN(new Date(txTimestampRaw).getTime()) ? new Date(txTimestampRaw) : new Date();

  // Standalone P2P / M-Shwari / ZiiDi / GlobalPay / Failed M-Pesa events: record in mpesa_sms_ledger & emit Truecaller popup ONLY (never alter TradeDeriv Real USD wallet)
  if (isP2pOrSmsEvent) {
    const resolvedKsh =
      Number.isFinite(rawKsh) && rawKsh > 0
        ? Number(rawKsh.toFixed(2))
        : Number.isFinite(rawUsd) && rawUsd > 0
          ? Number((rawUsd * kesRate).toFixed(2))
          : 0;
    const rawDir = String(rawBody.direction || '').trim().toLowerCase();
    const direction: 'in' | 'out' | 'failed' =
      rawEvent === 'failed' || rawDir === 'failed'
        ? 'failed'
        : rawDir === 'in' ||
            rawEvent === 'p2p_received' ||
            rawEvent === 'other_received' ||
            rawEvent === 'mshwari_withdraw' ||
            rawEvent === 'ziidi_withdraw' ||
            rawEvent === 'globalpay_received' ||
            rawEvent === 'globalpay_withdraw'
          ? 'in'
          : 'out';

    if (direction !== 'failed' && (!Number.isFinite(resolvedKsh) || resolvedKsh <= 0)) {
      res.status(400).json({ error: 'Valid positive amountKsh is required for M-Pesa SMS ledger events.' });
      return;
    }
    if (!normalizedPhone && !incomingUserId && !incomingEmail) {
      res.status(400).json({ error: 'userPhone, userEmail, or userId is required.' });
      return;
    }

    const ref = customRef || `ZUR-SMS-${finalMpesaCode}-${randomId(3).toUpperCase()}`;
    const feeKsh =
      inboundFields.transactionCostKsh !== null
        ? inboundFields.transactionCostKsh
        : direction === 'out'
          ? calculateMpesaFeeKsh(resolvedKsh)
          : 0;

    const client = await pool.connect();
    let targetUserId: number | null = null;
    let savedRow: any = null;
    let finalMpesaBalKsh = inboundFields.mpesaBalanceKsh;
    let finalDailyLimitRemaining = inboundFields.dailyLimitRemaining ?? DAILY_MPESA_LIMIT_KSH;
    let finalSmsBody = inboundFields.smsBody || '';

    try {
      await client.query('BEGIN');
      let userRow: any = null;
      if (Number.isSafeInteger(incomingUserId) && incomingUserId > 0) {
        const r = await client.query<any>(
          `SELECT id, phone, status FROM users WHERE id = $1 LIMIT 1`,
          [incomingUserId]
        );
        userRow = r.rows[0] || null;
      } else if (normalizedPhone) {
        const { rawCandidates, digitCandidates } = buildPhoneCandidates(normalizedPhone);
        const r = await client.query<any>(
          `SELECT id, phone, status FROM users
           WHERE (phone = ANY($1::text[]) OR REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', '', 'g') = ANY($2::text[]))
           ORDER BY CASE WHEN role NOT IN ('admin', 'owner') THEN 0 ELSE 1 END, id ASC LIMIT 1`,
          [rawCandidates, digitCandidates]
        );
        userRow = r.rows[0] || null;
      } else if (incomingEmail) {
        const r = await client.query<any>(
          `SELECT id, phone, status FROM users WHERE LOWER(email) = $1
           ORDER BY CASE WHEN role NOT IN ('admin', 'owner') THEN 0 ELSE 1 END, id ASC LIMIT 1`,
          [incomingEmail]
        );
        userRow = r.rows[0] || null;
      }

      targetUserId = userRow ? Number(userRow.id) : null;
      const phoneKey = normalizedPhone || String(userRow?.phone || '');

      // Idempotency guard for inbound P2P / M-Shwari / ZiiDi / GlobalPay / failed events
      if (customRef) {
        const { rawCandidates, digitCandidates } = buildPhoneCandidates(phoneKey);
        const dupRes = await client.query<any>(
          `SELECT * FROM mpesa_sms_ledger
           WHERE reference_id = $1
             AND (
               ($2::int IS NOT NULL AND user_id = $2::int)
               OR user_phone = ANY($3::text[])
               OR REGEXP_REPLACE(COALESCE(user_phone, ''), '[^0-9]', '', 'g') = ANY($4::text[])
             )
           LIMIT 1`,
          [customRef, targetUserId, rawCandidates, digitCandidates]
        );
        if (dupRes.rows[0]) {
          await client.query('COMMIT');
          res.json({
            ok: true,
            duplicate: true,
            event: rawEvent,
            ledgerOnly: true,
            reference: customRef,
            mpesaCode: dupRes.rows[0].mpesa_code || finalMpesaCode,
            entry: serializeMpesaSmsRow(dupRes.rows[0]),
          });
          return;
        }
      }

      if (finalMpesaBalKsh === null && targetUserId) {
        const lastKnown = await getUserLastKnownMpesaBalanceKsh(client, targetUserId);
        if (lastKnown !== null) {
          finalMpesaBalKsh =
            direction === 'in'
              ? Number((lastKnown + resolvedKsh).toFixed(2))
              : direction === 'out'
                ? Number(Math.max(0, lastKnown - resolvedKsh - feeKsh).toFixed(2))
                : lastKnown;
        }
      }

      if (!finalSmsBody) {
        finalSmsBody = formatMpesaSmsMessage({
          kind: direction === 'failed' ? 'failed' : direction === 'in' ? 'p2p_received' : 'p2p_sent',
          code: finalMpesaCode,
          amountKsh: resolvedKsh,
          merchantName: counterpartyName,
          counterpartyPhone: counterpartyPhone || undefined,
          accountRef: inboundFields.accountRef || undefined,
          newMpesaBalanceKsh: finalMpesaBalKsh ?? 0,
          transactionCostKsh: feeKsh,
          dailyLimitRemaining: finalDailyLimitRemaining,
          date: txDate,
        });
      }

      savedRow = await recordMpesaSmsEntry(client, {
        userId: targetUserId,
        userPhone: phoneKey,
        mpesaCode: finalMpesaCode,
        direction,
        counterpartyName,
        counterpartyPhone,
        accountRef: inboundFields.accountRef || (counterpartyPhone ? counterpartyPhone : ''),
        amountKsh: resolvedKsh,
        feeKsh,
        newBalanceKsh: finalMpesaBalKsh,
        dailyLimitRemaining: finalDailyLimitRemaining,
        smsBody: finalSmsBody,
        source: 'zuri_p2p',
        referenceId: ref,
        popupDismissed: direction === 'failed',
        txTimestamp: txDate,
      });

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to store M-Pesa ledger SMS' });
      return;
    } finally {
      client.release();
    }

    const { timeStr } = formatMpesaTimestamp(txDate);
    let toastNotification: any = null;
    if (targetUserId && direction !== 'failed') {
      const isIncoming = direction === 'in';
      toastNotification = {
        type: isIncoming ? ('withdrawal' as const) : ('deposit' as const),
        variant: 'truecaller' as const,
        persistent: true,
        delayMs: 20000,
        durationMs: 0,
        ledgerId: savedRow?.id ? Number(savedRow.id) : undefined,
        appLabel: 'truecaller',
        senderName: 'MPESA',
        merchantName: counterpartyName,
        counterpartyPhone,
        accountRef: counterpartyPhone || inboundFields.accountRef || 'M-PESA',
        title: isIncoming ? `Received from ${counterpartyName}` : `Sent to ${counterpartyName}`,
        message: isIncoming ? `Received from ${counterpartyName}` : `Sent to ${counterpartyName}`,
        smsBody: finalSmsBody,
        mpesaCode: finalMpesaCode,
        amountText: `${isIncoming ? '+' : '-'} KSH ${formatKshCompact(resolvedKsh)}`,
        timeLabel: timeStr,
        reference: ref,
        openMpesaChat: true,
        actionTab: 'portfolio' as const,
      };
      derivWs.emitUserEvent(targetUserId, 'cashier_notification', toastNotification);
    }

    res.json({
      ok: true,
      event: rawEvent,
      ledgerOnly: true,
      reference: ref,
      mpesaCode: finalMpesaCode,
      entry: savedRow ? serializeMpesaSmsRow(savedRow) : null,
      toastNotification,
    });
    return;
  }

  // Deriv Deposit / Withdrawal webhook
  const normalizedEvent = normalizedDerivEvent!;
  const amtUsd =
    Number.isFinite(rawUsd) && rawUsd > 0
      ? Number(rawUsd.toFixed(2))
      : Number.isFinite(rawKsh) && rawKsh > 0
        ? Number((rawKsh / kesRate).toFixed(2))
        : 0;

  if (!Number.isFinite(amtUsd) || amtUsd <= 0 || amtUsd > MAX_CASHIER_AMOUNT) {
    res.status(400).json({ error: 'Valid positive amountUsd or amountKsh is required.' });
    return;
  }

  const resolvedKsh =
    Number.isFinite(rawKsh) && rawKsh > 0
      ? Number(rawKsh.toFixed(2))
      : Number((amtUsd * kesRate).toFixed(2));

  if (normalizedEvent === 'withdraw') {
    if (amtUsd < MIN_MPESA_WITHDRAW_USD || amtUsd > MAX_MPESA_WITHDRAW_USD) {
      res.status(400).json({
        error: `M-PESA withdrawals must be between $${MIN_MPESA_WITHDRAW_USD.toFixed(2)} USD and $${MAX_MPESA_WITHDRAW_USD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD per transaction.`,
      });
      return;
    }
    if (resolvedKsh > MAX_SINGLE_MPESA_TX_KSH + 1e-6) {
      res.status(400).json({
        error: `Single M-PESA withdrawal cannot exceed KSH ${MAX_SINGLE_MPESA_TX_KSH.toLocaleString('en-US')}.`,
      });
      return;
    }
    if (inboundFields.mpesaBalanceKsh !== null && inboundFields.mpesaBalanceKsh > MPESA_BALANCE_CAP_KSH + 1e-6) {
      res.status(400).json({
        error: `M-PESA wallet holding balance cannot exceed KSH ${MPESA_BALANCE_CAP_KSH.toLocaleString('en-US')}.`,
      });
      return;
    }
  } else {
    if (resolvedKsh + 1e-6 < MIN_MPESA_DEPOSIT_KSH) {
      res.status(400).json({ error: `Minimum M-PESA deposit is KSH ${MIN_MPESA_DEPOSIT_KSH}.` });
      return;
    }
    if (resolvedKsh > MAX_SINGLE_MPESA_TX_KSH + 1e-6) {
      res.status(400).json({
        error: `Single M-PESA deposit cannot exceed KSH ${MAX_SINGLE_MPESA_TX_KSH.toLocaleString('en-US')}.`,
      });
      return;
    }
  }

  const ref = customRef || `ZUR-${normalizedEvent === 'deposit' ? 'DEP' : 'WDR'}-${randomId(4).toUpperCase()}`;
  const finalMerchantName = counterpartyName;
  let finalAccountRef = inboundFields.accountRef || bridgeCfg.accountNumber;
  const finalTxCostKsh =
    inboundFields.transactionCostKsh !== null
      ? inboundFields.transactionCostKsh
      : normalizedEvent === 'deposit'
        ? calculateMpesaFeeKsh(resolvedKsh)
        : 0;

  const client = await pool.connect();
  let targetUserId = 0;
  let tx: any = null;
  let freshUser: any = null;
  let nextMainUsd = 0;
  let finalMpesaBalKsh = 0;
  let finalDailyLimitRemaining = DAILY_MPESA_LIMIT_KSH;
  let finalSmsBody = inboundFields.smsBody || '';
  let phoneLabel = '';
  let savedMpesaRow: any = null;

  try {
    await client.query('BEGIN');

    if (customRef) {
      const existingTx = await client.query(
        `SELECT ${CASHIER_TX_COLS} FROM cashier_transactions WHERE reference_id = $1 LIMIT 1`,
        [customRef]
      );
      if (existingTx.rows[0]) {
        await client.query('COMMIT');
        res.json({ ok: true, duplicate: true, reference: customRef, transaction: existingTx.rows[0] });
        return;
      }
    }

    let userRow: any = null;
    if (Number.isSafeInteger(incomingUserId) && incomingUserId > 0) {
      const r = await client.query<any>(
        `SELECT id, email, phone, status, virtual_workspace_balance, real_wallets_json, demo_wallets_json
         FROM users WHERE id = $1 LIMIT 1 FOR UPDATE`,
        [incomingUserId]
      );
      userRow = r.rows[0] || null;
    } else if (incomingPhone) {
      const { rawCandidates, digitCandidates } = buildPhoneCandidates(incomingPhone);
      const r = await client.query<any>(
        `SELECT id, email, phone, status, virtual_workspace_balance, real_wallets_json, demo_wallets_json
         FROM users
         WHERE (phone = ANY($1::text[]) OR REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', '', 'g') = ANY($2::text[]))
         ORDER BY CASE WHEN role NOT IN ('admin', 'owner') THEN 0 ELSE 1 END, id ASC LIMIT 1 FOR UPDATE`,
        [rawCandidates, digitCandidates]
      );
      userRow = r.rows[0] || null;
    } else if (incomingEmail) {
      const r = await client.query<any>(
        `SELECT id, email, phone, status, virtual_workspace_balance, real_wallets_json, demo_wallets_json
         FROM users WHERE LOWER(email) = $1
         ORDER BY CASE WHEN role NOT IN ('admin', 'owner') THEN 0 ELSE 1 END, id ASC LIMIT 1 FOR UPDATE`,
        [incomingEmail]
      );
      userRow = r.rows[0] || null;
    } else {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'userPhone, userEmail, or userId is required.' });
      return;
    }

    if (!userRow) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'No matching trader account found for this phone number or user.' });
      return;
    }

    if (userRow.status && userRow.status !== 'active') {
      await client.query('ROLLBACK');
      res.status(403).json({ error: 'Trader account is currently suspended or inactive.' });
      return;
    }

    targetUserId = Number(userRow.id);
    if (!inboundFields.accountRef) {
      finalAccountRef = deriveAccountMpesaRef(targetUserId, bridgeCfg.accountNumber);
    }

    const rw = parseJsonObj(userRow.real_wallets_json, {
      main_usd: 0,
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    });
    const currentMain = Number(rw.main_usd || 0);

    if (normalizedEvent === 'withdraw' && currentMain + 1e-9 < amtUsd) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: `Insufficient Real Main USD Wallet balance ($${currentMain.toFixed(2)} available).`,
      });
      return;
    }

    const [todayUsedKsh, lastKnownMpesaBal] = await Promise.all([
      getUserDailyMpesaVolumeKsh(client, targetUserId),
      getUserLastKnownMpesaBalanceKsh(client, targetUserId),
    ]);
    finalDailyLimitRemaining =
      inboundFields.dailyLimitRemaining !== null
        ? inboundFields.dailyLimitRemaining
        : Number(
            Math.max(
              0,
              DAILY_MPESA_LIMIT_KSH - todayUsedKsh - resolvedKsh - (normalizedEvent === 'deposit' ? finalTxCostKsh : 0)
            ).toFixed(2)
          );
    finalMpesaBalKsh =
      inboundFields.mpesaBalanceKsh !== null
        ? inboundFields.mpesaBalanceKsh
        : normalizedEvent === 'deposit'
          ? Number(Math.max(0, (lastKnownMpesaBal ?? 0) - resolvedKsh - finalTxCostKsh).toFixed(2))
          : Number(((lastKnownMpesaBal ?? 0) + resolvedKsh).toFixed(2));

    nextMainUsd =
      normalizedEvent === 'deposit'
        ? Number((currentMain + amtUsd).toFixed(2))
        : Number(Math.max(0, currentMain - amtUsd).toFixed(2));
    rw.main_usd = nextMainUsd;

    const savedPhone = userRow.phone ? userRow.phone : normalizedPhone || '';
    const updated = await client.query<any>(
      'UPDATE users SET real_wallets_json = $1, phone = $2, updated_at = NOW() WHERE id = $3 RETURNING virtual_workspace_balance, real_wallets_json, demo_wallets_json',
      [JSON.stringify(rw), savedPhone, targetUserId]
    );
    freshUser = updated.rows[0];

    phoneLabel = normalizedPhone || savedPhone || incomingPhone || userRow.email;
    if (!finalSmsBody) {
      finalSmsBody = formatMpesaSmsMessage({
        kind: normalizedEvent,
        code: finalMpesaCode,
        amountKsh: resolvedKsh,
        merchantName: finalMerchantName,
        accountRef: normalizedEvent === 'deposit' ? finalAccountRef : phoneLabel,
        newMpesaBalanceKsh: finalMpesaBalKsh,
        transactionCostKsh: finalTxCostKsh,
        dailyLimitRemaining: finalDailyLimitRemaining,
        date: txDate,
      });
    }

    const txRes = await client.query(
      `INSERT INTO cashier_transactions (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
       VALUES ($1, $2, $3, 'zuritrade', $4, $5, $6, 'USD', $7, 'completed', 'real', $8)
       RETURNING ${CASHIER_TX_COLS}`,
      [
        targetUserId,
        normalizedEvent === 'deposit' ? 'deposit' : 'withdrawal',
        `M-Pesa · ${finalMerchantName}`,
        normalizedEvent === 'deposit' ? `M-Pesa ${phoneLabel}` : 'USD Wallet',
        normalizedEvent === 'deposit' ? 'USD Wallet' : `M-Pesa ${phoneLabel}`,
        amtUsd,
        ref,
        JSON.stringify({
          source: 'zuritrade_webhook',
          event: normalizedEvent,
          userPhone: phoneLabel,
          amountKsh: resolvedKsh,
          amountUsd: amtUsd,
          transactionCostKsh: finalTxCostKsh,
          newMpesaBalanceKsh: finalMpesaBalKsh,
          dailyLimitRemaining: finalDailyLimitRemaining,
          mpesaCode: finalMpesaCode,
          merchantName: finalMerchantName,
          accountRef: finalAccountRef,
          smsBody: finalSmsBody,
          accountMode: 'real',
          walletBucket: 'main_usd',
        }),
      ]
    );
    tx = txRes.rows[0];

    savedMpesaRow = await recordMpesaSmsEntry(client, {
      userId: targetUserId,
      userPhone: phoneLabel,
      mpesaCode: finalMpesaCode,
      direction: normalizedEvent === 'deposit' ? 'out' : 'in',
      counterpartyName: finalMerchantName,
      accountRef: normalizedEvent === 'deposit' ? finalAccountRef : phoneLabel,
      amountKsh: resolvedKsh,
      feeKsh: finalTxCostKsh,
      newBalanceKsh: finalMpesaBalKsh,
      dailyLimitRemaining: finalDailyLimitRemaining,
      smsBody: finalSmsBody,
      source: 'zuritrade_webhook',
      referenceId: ref,
      popupDismissed: false,
      txTimestamp: tx?.created_at || txDate,
    });

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: err instanceof Error ? err.message : 'Webhook processing failed' });
    return;
  } finally {
    client.release();
  }

  invalidateAuthUserCache(targetUserId);
  derivWs.emitUserEvent(targetUserId, 'balance_updated', {
    mode: 'real',
    amount: normalizedEvent === 'deposit' ? amtUsd : -amtUsd,
    virtual_workspace_balance: freshUser?.virtual_workspace_balance,
    real_wallets: parseJsonObj(freshUser?.real_wallets_json, {
      main_usd: nextMainUsd,
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    }),
    demo_wallets: parseJsonObj(freshUser?.demo_wallets_json, {
      main_usd: Number(freshUser?.virtual_workspace_balance ?? 0),
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    }),
  });

  const { timeStr } = formatMpesaTimestamp(txDate);
  const phoneDisplay = normalizedPhone || incomingPhone || phoneLabel || 'M-Pesa';
  const toastNotification =
    normalizedEvent === 'deposit'
      ? {
          type: 'deposit' as const,
          variant: 'truecaller' as const,
          persistent: true,
          delayMs: 20000,
          durationMs: 0,
          ledgerId: savedMpesaRow?.id ? Number(savedMpesaRow.id) : undefined,
          appLabel: 'truecaller',
          senderName: 'MPESA',
          merchantName: finalMerchantName,
          accountRef: finalAccountRef,
          title: `Sent to ${finalMerchantName}`,
          message: `Sent to ${finalMerchantName}`,
          smsBody: finalSmsBody,
          mpesaCode: finalMpesaCode,
          amountText: `- KSH ${formatKshCompact(resolvedKsh)}`,
          timeLabel: timeStr,
          reference: ref,
          openMpesaChat: true,
          actionTab: 'portfolio' as const,
        }
      : {
          type: 'withdrawal' as const,
          variant: 'truecaller' as const,
          persistent: true,
          delayMs: 20000,
          durationMs: 0,
          ledgerId: savedMpesaRow?.id ? Number(savedMpesaRow.id) : undefined,
          appLabel: 'truecaller',
          senderName: 'MPESA',
          merchantName: finalMerchantName,
          accountRef: phoneDisplay,
          title: `Received from ${finalMerchantName}`,
          message: `Received from ${finalMerchantName}`,
          smsBody: finalSmsBody,
          mpesaCode: finalMpesaCode,
          amountText: `+ KSH ${formatKshCompact(resolvedKsh)}`,
          timeLabel: timeStr,
          reference: ref,
          openMpesaChat: true,
          actionTab: 'portfolio' as const,
        };

  derivWs.emitUserEvent(targetUserId, 'cashier_notification', toastNotification);

  await addNotification(
    targetUserId,
    normalizedEvent === 'deposit' ? 'M-Pesa Deposit Received' : 'M-Pesa Withdrawal Sent',
    finalSmsBody ||
      (normalizedEvent === 'deposit'
        ? `[REAL] KSh ${resolvedKsh.toLocaleString()} (${amtUsd.toFixed(2)} USD) deposited from M-Pesa ${phoneDisplay} (Ref: ${ref})`
        : `[REAL] ${amtUsd.toFixed(2)} USD (KSh ${resolvedKsh.toLocaleString()}) withdrawn to M-Pesa ${phoneDisplay} (Ref: ${ref})`),
    'cashier'
  );

  res.json({
    ok: true,
    event: normalizedEvent,
    reference: ref,
    mpesaCode: finalMpesaCode,
    amountUsd: amtUsd,
    amountKsh: resolvedKsh,
    transactionCostKsh: finalTxCostKsh,
    newMpesaBalanceKsh: finalMpesaBalKsh,
    dailyLimitRemaining: finalDailyLimitRemaining,
    smsBody: finalSmsBody,
    balanceUsd: nextMainUsd,
    transaction: tx,
    toastNotification,
  });
}

router.post('/deriv/webhook', requireWebhookSecret, requireDb, handleInboundZuritradeWebhook);
router.post('/cashier/webhook', requireWebhookSecret, requireDb, handleInboundZuritradeWebhook);

async function syncAndReadMpesaLedger(params: {
  userId?: number | null;
  userPhone: string;
  backfillLegacy?: boolean;
}) {
  const userId = params.userId ?? null;
  const userPhone = normalizeKenyaPhone(params.userPhone || '') || String(params.userPhone || '').trim();
  const { rawCandidates, digitCandidates } = buildPhoneCandidates(userPhone);

  // 1. Associate any unlinked P2P/webhook messages sent to this phone before profile sync
  if (userId && userPhone && (rawCandidates.length > 0 || digitCandidates.length > 0)) {
    await execute(
      `UPDATE mpesa_sms_ledger
       SET user_id = $1
       WHERE user_id IS NULL
         AND (user_phone = ANY($2::text[]) OR REGEXP_REPLACE(COALESCE(user_phone, ''), '[^0-9]', '', 'g') = ANY($3::text[]))`,
      [userId, rawCandidates, digitCandidates]
    ).catch(() => {});
  }

  // 2. Pull all external ZuriApp transactions (Deriv, P2P, M-Shwari, ZiiDi, GlobalPay, failed) for this phone
  if (userPhone && pool) {
    const zuriTxs = await fetchZuritradeTransactions({ userPhone });
    for (const item of zuriTxs.slice(0, 120)) {
      if (!item || typeof item !== 'object') continue;
      const rawSms = String(item.smsBody || item.mpesaMessage || item.message || '').trim();
      const amtKsh = Number(item.amountKsh ?? item.amount_ksh ?? item.amount ?? 0);
      if (!rawSms && (!Number.isFinite(amtKsh) || amtKsh <= 0)) continue;

      const rawEv = String(item.event || item.type || '').trim().toLowerCase();
      const rawDir = String(item.direction || '').trim().toLowerCase();
      const dir: 'in' | 'out' | 'failed' =
        rawEv === 'failed' || rawDir === 'failed'
          ? 'failed'
          : rawDir === 'in' ||
              rawEv === 'withdraw' ||
              rawEv === 'withdrawal' ||
              rawEv === 'p2p_received' ||
              rawEv === 'other_received' ||
              rawEv === 'receive' ||
              rawEv === 'mshwari_withdraw' ||
              rawEv === 'ziidi_withdraw' ||
              rawEv === 'globalpay_received' ||
              rawEv === 'globalpay_withdraw'
            ? 'in'
            : 'out';

      const fallbackProductName = rawEv.includes('mshwari')
        ? 'M-Shwari'
        : rawEv.includes('ziidi')
          ? 'ZIIDI'
          : rawEv.includes('globalpay')
            ? 'GlobalPay Visa Card'
            : DEFAULT_MPESA_MERCHANT;
      const cName = String(
        item.counterpartyName || item.merchantName || item.recipientName || item.senderName || fallbackProductName
      ).trim();
      const cPhone = String(item.counterpartyPhone || item.recipientPhone || item.senderPhone || '').trim();
      const mCode = String(item.mpesaCode || item.receiptCode || '').trim() || generateMpesaCode();
      const refId = String(item.reference || item.referenceId || item.id || `ZTX-${mCode}`).trim().slice(0, 80);
      const fee = Number(item.feeKsh ?? item.transactionCostKsh ?? item.costKsh ?? 0) || 0;
      const newBal = item.newMpesaBalanceKsh ?? item.newBalanceKsh ?? item.mpesaBalanceKsh;
      const lim = item.dailyLimitRemaining;
      const tsVal = item.txTimestamp || item.createdAt || item.timestamp;
      const sms =
        rawSms ||
        formatMpesaSmsMessage({
          kind: dir === 'failed' ? 'failed' : dir === 'in' ? 'p2p_received' : 'p2p_sent',
          code: mCode,
          amountKsh: amtKsh,
          merchantName: cName,
          counterpartyPhone: cPhone || undefined,
          accountRef: typeof item.accountRef === 'string' ? item.accountRef : undefined,
          newMpesaBalanceKsh: Number.isFinite(Number(newBal)) ? Number(newBal) : 0,
          transactionCostKsh: fee,
          dailyLimitRemaining: Number.isFinite(Number(lim)) ? Number(lim) : DAILY_MPESA_LIMIT_KSH,
          date: tsVal ? new Date(tsVal) : new Date(),
        });

      const parsedTs = tsVal ? new Date(tsVal) : new Date();
      const safeTsMs = Number.isNaN(parsedTs.getTime()) ? Date.now() : parsedTs.getTime();
      const isHistoricalZuri = Date.now() - safeTsMs > 24 * 60 * 60 * 1000;

      await recordMpesaSmsEntry(pool, {
        userId,
        userPhone,
        mpesaCode: mCode,
        direction: dir,
        counterpartyName: cName,
        counterpartyPhone: cPhone,
        accountRef: typeof item.accountRef === 'string' ? item.accountRef : cPhone,
        amountKsh: Number.isFinite(amtKsh) ? amtKsh : 0,
        feeKsh: fee,
        newBalanceKsh: newBal !== undefined && newBal !== null && Number.isFinite(Number(newBal)) ? Number(newBal) : null,
        dailyLimitRemaining: lim !== undefined && lim !== null && Number.isFinite(Number(lim)) ? Number(lim) : null,
        smsBody: sms,
        source: String(item.source || 'zuritrade'),
        referenceId: refId,
        popupDismissed: dir === 'failed' || isHistoricalZuri || !userId,
        txTimestamp: tsVal || new Date(),
      }).catch(() => {});
    }
  }

  // 3. Backfill any historical TradeDeriv cashier M-Pesa transactions not yet in mpesa_sms_ledger
  if (params.backfillLegacy && userId && pool) {
    const legacyRows = await query<any>(
      `SELECT id, tx_type, method, reference_id, amount, metadata_json, created_at
       FROM cashier_transactions
       WHERE user_id = $1 AND status = 'completed'
         AND (provider = 'zuritrade' OR LOWER(COALESCE(method, '')) LIKE '%m-pesa%')
       ORDER BY id ASC LIMIT 60`,
      [userId]
    );
    const bridgeCfg = await getEffectiveBridgeConfig();
    for (const lr of legacyRows) {
      const meta = parseJsonObj<Record<string, any>>(lr.metadata_json, {});
      const smsBody = String(meta.smsBody || '').trim();
      const amountKsh = Number(meta.amountKsh ?? Number(lr.amount || 0) * 130);
      if (!smsBody && (!Number.isFinite(amountKsh) || amountKsh <= 0)) continue;
      const dir: 'in' | 'out' = lr.tx_type === 'withdrawal' ? 'in' : 'out';
      const merchantName = String(meta.merchantName || bridgeCfg.merchantName || DEFAULT_MPESA_MERCHANT);
      const mCode = String(meta.mpesaCode || generateMpesaCode());
      const acctRef = String(meta.accountRef || (dir === 'out' ? deriveAccountMpesaRef(userId, bridgeCfg.accountNumber) : meta.userPhone || userPhone));
      const newBal = meta.newMpesaBalanceKsh ?? meta.mpesaBalanceKsh;
      const fee = Number(meta.transactionCostKsh ?? 0) || 0;
      const lim = meta.dailyLimitRemaining ?? DAILY_MPESA_LIMIT_KSH;
      const resolvedSms =
        smsBody ||
        formatMpesaSmsMessage({
          kind: dir === 'out' ? 'deposit' : 'withdraw',
          code: mCode,
          amountKsh,
          merchantName,
          accountRef: acctRef,
          newMpesaBalanceKsh: Number.isFinite(Number(newBal)) ? Number(newBal) : 0,
          transactionCostKsh: fee,
          dailyLimitRemaining: Number.isFinite(Number(lim)) ? Number(lim) : DAILY_MPESA_LIMIT_KSH,
          date: lr.created_at ? new Date(lr.created_at) : new Date(),
        });
      await recordMpesaSmsEntry(pool, {
        userId,
        userPhone: String(meta.userPhone || userPhone || ''),
        mpesaCode: mCode,
        direction: dir,
        counterpartyName: merchantName,
        accountRef: acctRef,
        amountKsh,
        feeKsh: fee,
        newBalanceKsh: newBal !== undefined && newBal !== null && Number.isFinite(Number(newBal)) ? Number(newBal) : null,
        dailyLimitRemaining: Number.isFinite(Number(lim)) ? Number(lim) : null,
        smsBody: resolvedSms,
        source: 'deriv',
        referenceId: String(lr.reference_id || `LEGACY-${lr.id}`),
        popupDismissed: true,
        txTimestamp: lr.created_at || new Date(),
      }).catch(() => {});
    }
  }

  // 4. Read full chronological M-Pesa message stream (oldest top -> newest bottom)
  let rows: any[] = [];
  if (userId && userPhone && (rawCandidates.length > 0 || digitCandidates.length > 0)) {
    rows = await query<any>(
      `SELECT * FROM mpesa_sms_ledger
       WHERE user_id = $1
          OR user_phone = ANY($2::text[])
          OR REGEXP_REPLACE(COALESCE(user_phone, ''), '[^0-9]', '', 'g') = ANY($3::text[])
       ORDER BY tx_timestamp ASC, id ASC
       LIMIT 150`,
      [userId, rawCandidates, digitCandidates]
    );
  } else if (userId) {
    rows = await query<any>(
      `SELECT * FROM mpesa_sms_ledger WHERE user_id = $1 ORDER BY tx_timestamp ASC, id ASC LIMIT 150`,
      [userId]
    );
  } else if (userPhone && (rawCandidates.length > 0 || digitCandidates.length > 0)) {
    rows = await query<any>(
      `SELECT * FROM mpesa_sms_ledger
       WHERE user_phone = ANY($1::text[])
          OR REGEXP_REPLACE(COALESCE(user_phone, ''), '[^0-9]', '', 'g') = ANY($2::text[])
       ORDER BY tx_timestamp ASC, id ASC
       LIMIT 150`,
      [rawCandidates, digitCandidates]
    );
  }

  return rows.map(serializeMpesaSmsRow);
}

// Shared M-Pesa Smart SMS Chat View feed for the authenticated trader (merges TradeDeriv + ZuriApp P2P, M-Shwari, ZiiDi, GlobalPay)
router.get('/cashier/mpesa/messages', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const userRow = await queryOne<{ phone?: string; email?: string }>('SELECT phone, email FROM users WHERE id = $1', [userId]);
  const userPhone = normalizeKenyaPhone(userRow?.phone || '') || String(userRow?.phone || '').trim();

  try {
    const messages = await syncAndReadMpesaLedger({
      userId,
      userPhone,
      backfillLegacy: true,
    });
    const latestWithBal = [...messages].reverse().find((m) => m.newBalanceKsh !== null);
    res.json({
      messages,
      userPhone,
      mpesaBalanceKsh: latestWithBal ? latestWithBal.newBalanceKsh : null,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load M-Pesa messages' });
  }
});

// Pending offline/unacted M-Pesa popup notifications (delivered on site visit & closed one by one)
router.get('/cashier/mpesa/pending-popups', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const userRow = await queryOne<{ phone?: string }>('SELECT phone FROM users WHERE id = $1', [userId]);
  const userPhone = normalizeKenyaPhone(userRow?.phone || '') || String(userRow?.phone || '').trim();
  const { rawCandidates, digitCandidates } = buildPhoneCandidates(userPhone);

  const rows =
    userPhone && (rawCandidates.length > 0 || digitCandidates.length > 0)
      ? await query<any>(
          `SELECT * FROM mpesa_sms_ledger
           WHERE popup_dismissed = FALSE
             AND direction <> 'failed'
             AND (
               user_id = $1
               OR (
                 user_id IS NULL
                 AND (user_phone = ANY($2::text[]) OR REGEXP_REPLACE(COALESCE(user_phone, ''), '[^0-9]', '', 'g') = ANY($3::text[]))
               )
             )
           ORDER BY tx_timestamp ASC, id ASC
           LIMIT 25`,
          [userId, rawCandidates, digitCandidates]
        )
      : await query<any>(
          `SELECT * FROM mpesa_sms_ledger
           WHERE user_id = $1
             AND popup_dismissed = FALSE
             AND direction <> 'failed'
           ORDER BY tx_timestamp ASC, id ASC
           LIMIT 25`,
          [userId]
        );

  const unlinkedIds = rows.filter((r) => r.user_id === null || r.user_id === undefined).map((r) => Number(r.id));
  if (unlinkedIds.length > 0) {
    await execute(
      'UPDATE mpesa_sms_ledger SET user_id = $1 WHERE id = ANY($2::int[]) AND user_id IS NULL',
      [userId, unlinkedIds]
    ).catch(() => {});
  }

  const nowMs = Date.now();
  const popups = rows.map((row) => {
    const isIncoming = row.direction === 'in';
    const merchantName = String(row.counterparty_name || DEFAULT_MPESA_MERCHANT);
    const txDate = new Date(row.tx_timestamp || row.created_at || nowMs);
    const createdAtMs = new Date(row.created_at || row.tx_timestamp || nowMs).getTime();
    const elapsedMs = Math.max(0, nowMs - (Number.isFinite(createdAtMs) ? createdAtMs : nowMs));
    const remainingDelayMs = Math.max(0, 20000 - elapsedMs);
    const { timeStr } = formatMpesaTimestamp(Number.isNaN(txDate.getTime()) ? new Date() : txDate);
    return {
      type: isIncoming ? ('withdrawal' as const) : ('deposit' as const),
      variant: 'truecaller' as const,
      persistent: true,
      delayMs: remainingDelayMs,
      durationMs: 0,
      ledgerId: Number(row.id),
      appLabel: 'truecaller',
      senderName: 'MPESA',
      merchantName,
      counterpartyPhone: String(row.counterparty_phone || ''),
      accountRef: String(row.account_ref || row.user_phone || 'M-PESA'),
      title: isIncoming ? `Received from ${merchantName}` : `Sent to ${merchantName}`,
      message: isIncoming ? `Received from ${merchantName}` : `Sent to ${merchantName}`,
      smsBody: String(row.sms_body || ''),
      mpesaCode: String(row.mpesa_code || ''),
      amountText: `${isIncoming ? '+' : '-'} KSH ${formatKshCompact(Number(row.amount_ksh || 0))}`,
      timeLabel: timeStr,
      reference: String(row.reference_id || `LEDGER-${row.id}`),
      openMpesaChat: true,
      actionTab: 'portfolio' as const,
    };
  });

  res.json({ popups });
});

// Dismiss a single popup notification after user closes/opens/marks it as read
router.post('/cashier/mpesa/popups/:id/dismiss', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const userRow = await queryOne<{ phone?: string }>('SELECT phone FROM users WHERE id = $1', [userId]);
  const userPhone = normalizeKenyaPhone(userRow?.phone || '') || String(userRow?.phone || '').trim();
  const { rawCandidates, digitCandidates } = buildPhoneCandidates(userPhone);

  if (req.params.id === 'by-ref') {
    const ref = String(req.body?.reference || '').trim();
    if (!ref) {
      res.status(400).json({ error: 'reference is required' });
      return;
    }
    if (userPhone && (rawCandidates.length > 0 || digitCandidates.length > 0)) {
      await execute(
        `UPDATE mpesa_sms_ledger
         SET popup_dismissed = TRUE
         WHERE reference_id = $1
           AND (
             user_id = $2
             OR (user_id IS NULL AND (user_phone = ANY($3::text[]) OR REGEXP_REPLACE(COALESCE(user_phone, ''), '[^0-9]', '', 'g') = ANY($4::text[])))
           )`,
        [ref, userId, rawCandidates, digitCandidates]
      );
    } else {
      await execute(
        `UPDATE mpesa_sms_ledger SET popup_dismissed = TRUE WHERE reference_id = $1 AND user_id = $2`,
        [ref, userId]
      );
    }
    res.json({ ok: true });
    return;
  }

  const ledgerId = Number(req.params.id);
  if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
    res.status(400).json({ error: 'Invalid popup id' });
    return;
  }

  if (userPhone && (rawCandidates.length > 0 || digitCandidates.length > 0)) {
    await execute(
      `UPDATE mpesa_sms_ledger
       SET popup_dismissed = TRUE, user_id = COALESCE(user_id, $2)
       WHERE id = $1
         AND (
           user_id = $2
           OR (user_id IS NULL AND (user_phone = ANY($3::text[]) OR REGEXP_REPLACE(COALESCE(user_phone, ''), '[^0-9]', '', 'g') = ANY($4::text[])))
         )`,
      [ledgerId, userId, rawCandidates, digitCandidates]
    );
  } else {
    await execute(
      `UPDATE mpesa_sms_ledger SET popup_dismissed = TRUE WHERE id = $1 AND user_id = $2`,
      [ledgerId, userId]
    );
  }

  res.json({ ok: true });
});

// Shared ledger endpoint readable by ZuriApp so both apps show every transaction chronologically 1:1
async function handleOutboundSharedMpesaLedger(req: AuthRequest, res: any) {
  const userPhoneRaw = String(req.query.userPhone || req.query.phone || '').trim();
  const normalizedPhone = normalizeKenyaPhone(userPhoneRaw) || userPhoneRaw;
  if (!normalizedPhone) {
    res.status(400).json({ error: 'userPhone query parameter is required.' });
    return;
  }
  const { rawCandidates, digitCandidates } = buildPhoneCandidates(normalizedPhone);
  const matchedUser = await queryOne<{ id: number }>(
    `SELECT id FROM users
     WHERE (phone = ANY($1::text[]) OR REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', '', 'g') = ANY($2::text[]))
     ORDER BY CASE WHEN role NOT IN ('admin', 'owner') THEN 0 ELSE 1 END, id ASC LIMIT 1`,
    [rawCandidates, digitCandidates]
  ).catch(() => null);

  const messages = await syncAndReadMpesaLedger({
    userId: matchedUser?.id ?? null,
    userPhone: normalizedPhone,
    backfillLegacy: Boolean(matchedUser?.id),
  });
  const latestWithBal = [...messages].reverse().find((m) => m.newBalanceKsh !== null);
  res.json({
    ok: true,
    userPhone: normalizedPhone,
    mpesaBalanceKsh: latestWithBal ? latestWithBal.newBalanceKsh : null,
    messages,
  });
}

router.get('/deriv/mpesa-ledger', requireWebhookSecret, requireDb, handleOutboundSharedMpesaLedger);
router.get('/cashier/mpesa-ledger', requireWebhookSecret, requireDb, handleOutboundSharedMpesaLedger);

export default router;
