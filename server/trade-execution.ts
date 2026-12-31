import crypto from 'node:crypto';
import { config } from './config.ts';
import { query, queryOne, execute, addNotification, logSystemError, getCachedSetting } from './db.ts';
import { decryptToken } from './crypto.ts';
import { derivWs, derivRestRequest, OtpDerivClient, getActiveDerivAppId } from './deriv-client.ts';
import { invalidateAuthUserCache } from './middleware/auth.ts';
import { recordQuantumPredictionEvent } from './routes/quantum.ts';
import { sendFrozenTradeReminderEmail } from './billing-email.ts';
import { isSafeDerivWssUrl } from './validation.ts';

function extractDerivOtpWsUrl(otpResp: any): string {
  const raw = String(
    otpResp?.url ||
      otpResp?.ws_url ||
      otpResp?.data?.url ||
      otpResp?.data?.ws_url ||
      otpResp?.otp ||
      otpResp?.data?.otp ||
      ''
  ).trim();
  if (!raw) return '';
  if (raw.startsWith('ws://') || raw.startsWith('wss://')) {
    const candidate = /[?&]app_id=/.test(raw)
      ? raw
      : `${raw}${raw.includes('?') ? '&' : '?'}app_id=${encodeURIComponent(getActiveDerivAppId())}`;
    return isSafeDerivWssUrl(candidate) ? candidate : '';
  }
  return `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(getActiveDerivAppId())}&otp=${encodeURIComponent(raw)}`;
}

export type WalletBucket = 'options' | 'mt5_standard' | 'mt5_gold';

type BotOrderSettledListener = (closedOrder: any) => void;
const botOrderSettledListeners = new Set<BotOrderSettledListener>();

export function registerBotOrderSettledListener(cb: BotOrderSettledListener): () => void {
  botOrderSettledListeners.add(cb);
  return () => {
    botOrderSettledListeners.delete(cb);
  };
}

function notifyBotOrderSettled(closedOrder: any): void {
  if (!closedOrder || closedOrder.source !== 'bot' || botOrderSettledListeners.size === 0) return;
  queueMicrotask(() => {
    for (const cb of botOrderSettledListeners) {
      try {
        cb(closedOrder);
      } catch {
        // ignore listener error
      }
    }
  });
}

export function classifyConnectedAccountBucket(
  acc?: { account_type?: string | null; platform?: string | null } | null
): WalletBucket {
  if (!acc) return 'options';
  const p = String(acc.platform || '').toLowerCase();
  const t = String(acc.account_type || '').toLowerCase();
  if (
    p.includes('gold') ||
    p.includes('swap') ||
    p === 'ctrader' ||
    t.includes('gold') ||
    t.includes('swap') ||
    t.includes('ctrader')
  ) {
    return 'mt5_gold';
  }
  if (
    p.includes('mt5') ||
    p.includes('cfd') ||
    t.includes('cfd') ||
    t.includes('standard') ||
    t.includes('zero') ||
    t.includes('fin')
  ) {
    return 'mt5_standard';
  }
  return 'options';
}

export interface PlaceOrderInput {
  userId: number;
  symbol: string;
  side: string;
  contractType?: string;
  lots?: number;
  stake?: number;
  multiplier?: number;
  slUsd?: number | null;
  tpUsd?: number | null;
  slPrice?: number | null;
  tpPrice?: number | null;
  barrier?: string | null;
  targetDigit?: string | null;
  duration?: number;
  durationUnit?: string;
  executionMode?: 'virtual' | 'deriv';
  connectedAccountId?: number | null;
  walletBucket?: WalletBucket;
  source?: 'manual' | 'bot' | 'bulk';
  strategyKey?: string;
  timeframe?: string;
  accountMode?: 'demo' | 'real';
  notes?: string;
  idempotencyKey?: string;
  runId?: string | null;
  demoNetProfitPct?: number | null;
  growthRate?: number;
  isAnalyserSynced?: boolean;
  quantumPredictionId?: string | null;
  originalPredictedDigit?: string | null;
  originalContractType?: string | null;
  demoForceOutcome?: 'WON' | 'LOST' | '';
}

export function extractSettlementDigitFromPrice(
  price: number | string | null | undefined,
  pipSize = 0.01,
  displayValue?: string | number | null
): string {
  const rawDisp = displayValue !== undefined && displayValue !== null ? String(displayValue).trim() : '';
  if (rawDisp && /\d/.test(rawDisp)) {
    const m = rawDisp.match(/(\d)\D*$/);
    if (m) return m[1];
  }
  const num = Number(price);
  if (!Number.isFinite(num)) return '';
  const decimals = pipSize < 0.0001 ? 5 : pipSize < 0.001 ? 4 : pipSize < 0.01 ? 3 : 2;
  const formatted = num.toFixed(decimals);
  return formatted[formatted.length - 1] || '';
}

const recentOrderLocks = new Map<string, number>();

function normalizeContractType(side: string, explicitType?: string): string {
  const s = String(explicitType || side || '').toUpperCase().trim();
  if (s === 'BUY' || s === 'MULTUP') return 'MULTUP';
  if (s === 'SELL' || s === 'MULTDOWN') return 'MULTDOWN';
  if (['ACCU', 'ACCUMULATOR', 'ACCUMULATORS'].includes(s)) return 'ACCU';
  if (['OVER', 'DIGITOVER'].includes(s)) return 'DIGITOVER';
  if (['UNDER', 'DIGITUNDER'].includes(s)) return 'DIGITUNDER';
  if (['EVEN', 'DIGITEVEN'].includes(s)) return 'DIGITEVEN';
  if (['ODD', 'DIGITODD'].includes(s)) return 'DIGITODD';
  if (['MATCH', 'DIGITMATCH'].includes(s)) return 'DIGITMATCH';
  if (['DIFF', 'DIGITDIFF'].includes(s)) return 'DIGITDIFF';
  if (s === 'HIGHER') return 'HIGHER';
  if (s === 'LOWER') return 'LOWER';
  if (['RISE', 'CALL', 'CALLE'].includes(s)) return 'CALL';
  if (['FALL', 'PUT', 'PUTE'].includes(s)) return 'PUT';
  if (['ONETOUCH', 'TOUCH'].includes(s)) return 'ONETOUCH';
  if (['NOTOUCH'].includes(s)) return 'NOTOUCH';
  return s || 'MULTUP';
}

function parseDerivDuration(raw?: string): { duration: number; unit: string } | null {
  if (!raw) return null;
  const m = String(raw).trim().match(/^(\d+)([tsmhd])$/i);
  if (!m) return null;
  return { duration: Number(m[1]), unit: m[2].toLowerCase() };
}

function durationToSeconds(duration: number, unit: string): number {
  const u = unit.toLowerCase();
  if (u === 't') return duration * 2;
  if (u === 's') return duration;
  if (u === 'm') return duration * 60;
  if (u === 'h') return duration * 3600;
  if (u === 'd') return duration * 86400;
  return duration;
}

const decryptedAccountCache = new Map<
  string,
  {
    account: {
      id: number;
      deriv_account_id: string;
      deriv_login_id: string;
      external_deriv_login_id: string;
      currency: string;
      is_virtual: boolean;
      balance: number;
      last_known_balance: number;
      balance_locked_by_admin: boolean;
    };
    token: string;
    expiresAt: number;
  }
>();

export function invalidateAccountTokenCache(connectedAccountId?: number, userId?: number): void {
  if (connectedAccountId && userId) {
    const key = `${userId}:${connectedAccountId}`;
    decryptedAccountCache.delete(key);
    derivWs.evictAccountSocket(key);
    return;
  }
  decryptedAccountCache.clear();
}

export async function getDecryptedAccountToken(
  connectedAccountId: number,
  userId: number
): Promise<{
  account: {
    id: number;
    deriv_account_id: string;
    deriv_login_id: string;
    external_deriv_login_id: string;
    currency: string;
    is_virtual: boolean;
    balance: number;
    last_known_balance: number;
    balance_locked_by_admin: boolean;
  };
  token: string;
} | null> {
  const cacheKey = `${userId}:${connectedAccountId}`;
  const cached = decryptedAccountCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { account: { ...cached.account }, token: cached.token };
  }

  const account = await queryOne<{
    id: number;
    deriv_account_id: string;
    deriv_login_id: string;
    external_deriv_login_id: string;
    currency: string;
    is_virtual: boolean;
    balance: number;
    last_known_balance: number;
    balance_locked_by_admin: boolean;
  }>(
    `SELECT id, deriv_account_id, deriv_login_id,
            COALESCE(NULLIF(external_deriv_login_id, ''), deriv_login_id) as external_deriv_login_id,
            currency, is_virtual, balance, last_known_balance,
            COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin
     FROM connected_accounts
     WHERE id = $1 AND user_id = $2 AND status = 'active'`,
    [connectedAccountId, userId]
  );
  if (!account) return null;

  const auth = await queryOne<{ encrypted_token: string; token_iv: string; token_auth_tag: string }>(
    `SELECT encrypted_token, token_iv, token_auth_tag
     FROM account_authorizations
     WHERE connected_account_id = $1 AND revoked_at IS NULL
     ORDER BY id DESC LIMIT 1`,
    [account.id]
  );
  if (!auth) return null;

  const token = decryptToken(auth.encrypted_token, auth.token_iv, auth.token_auth_tag);
  decryptedAccountCache.set(cacheKey, {
    account: { ...account },
    token,
    expiresAt: Date.now() + 45_000,
  });
  return { account, token };
}

// Public user-facing columns strictly omit internal `original_predicted_digit`
export const ORDER_SELECT_COLS =
  'id, user_id, connected_account_id, deriv_contract_id, execution_mode, source, symbol, side, contract_type, lots, stake, multiplier, entry_price, current_price, exit_price, sl_price, tp_price, sl_usd, tp_usd, barrier, target_digit, duration, duration_unit, payout, gross_payout, net_profit, pnl, status, strategy_key, timeframe, account_mode, wallet_bucket, run_id, idempotency_key, notes, quantum_prediction_id, original_contract_type, actual_settlement_digit, settlement_status, is_demo_simulated, result_visible_until, execution_error, opened_at, closed_at';

async function checkUserRiskLimits(userId: number, stake: number, source: string): Promise<void> {
  if (source === 'bulk') return;
  const risk = await queryOne<{
    daily_loss_limit_usd: number;
    max_exposure_usd: number;
    max_consecutive_losses: number;
    cooldown_minutes: number;
    cooldown_until: string | null;
    enforce_limits: boolean;
  }>(
    'SELECT daily_loss_limit_usd, max_exposure_usd, max_consecutive_losses, cooldown_minutes, cooldown_until, enforce_limits FROM risk_settings WHERE user_id = $1',
    [userId]
  );

  if (!risk || !risk.enforce_limits) return;

  if (risk.cooldown_until && new Date(risk.cooldown_until).getTime() > Date.now()) {
    const minsLeft = Math.ceil((new Date(risk.cooldown_until).getTime() - Date.now()) / 60000);
    throw new Error(`Risk cooldown active for ${minsLeft} more minute(s) after consecutive losses.`);
  }

  const todayPnlRow = await queryOne<{ daily_pnl: number }>(
    `SELECT COALESCE(SUM(pnl), 0) as daily_pnl
     FROM virtual_orders
     WHERE user_id = $1 AND status = 'CLOSED' AND closed_at >= CURRENT_DATE`,
    [userId]
  );
  const dailyPnl = Number(todayPnlRow?.daily_pnl || 0);
  if (dailyPnl <= -Math.abs(Number(risk.daily_loss_limit_usd || 150))) {
    throw new Error(
      `Daily loss limit reached ($${Math.abs(dailyPnl).toFixed(2)} / $${Number(risk.daily_loss_limit_usd).toFixed(2)}). Trading paused by Risk Centre.`
    );
  }

  const exposureRow = await queryOne<{ open_stake: number }>(
    `SELECT COALESCE(SUM(stake), 0) as open_stake
     FROM virtual_orders
     WHERE user_id = $1 AND status = 'OPEN'`,
    [userId]
  );
  const currentExposure = Number(exposureRow?.open_stake || 0);
  if (currentExposure + stake > Number(risk.max_exposure_usd || 500)) {
    throw new Error(
      `Max exposure limit ($${Number(risk.max_exposure_usd).toFixed(2)}) would be exceeded ($${(currentExposure + stake).toFixed(2)}).`
    );
  }
}

async function evaluateConsecutiveLossCooldown(userId: number): Promise<void> {
  try {
    const risk = await queryOne<{
      max_consecutive_losses: number;
      cooldown_minutes: number;
      enforce_limits: boolean;
    }>('SELECT max_consecutive_losses, cooldown_minutes, enforce_limits FROM risk_settings WHERE user_id = $1', [userId]);
    if (!risk || !risk.enforce_limits || risk.max_consecutive_losses <= 0) return;

    const recent = await query<{ pnl: number }>(
      `SELECT pnl FROM virtual_orders WHERE user_id = $1 AND status = 'CLOSED' ORDER BY closed_at DESC LIMIT $2`,
      [userId, risk.max_consecutive_losses]
    );
    if (recent.length >= risk.max_consecutive_losses && recent.every((r) => Number(r.pnl) < 0)) {
      const mins = Math.max(1, Number(risk.cooldown_minutes || 30));
      await execute(
        `UPDATE risk_settings SET cooldown_until = NOW() + ($1 || ' minutes')::interval, updated_at = NOW() WHERE user_id = $2`,
        [String(mins), userId]
      );
      await addNotification(
        userId,
        'Risk Cooldown Triggered',
        `Paused new manual orders for ${mins} minutes after ${risk.max_consecutive_losses} consecutive losses.`,
        'risk'
      );
    }
  } catch {
    // ignore risk evaluation failure
  }
}

export async function placeUnifiedOrder(input: PlaceOrderInput): Promise<any> {
  const cleanIdempotencyKey = String(input.idempotencyKey || '').trim();
  if (cleanIdempotencyKey) {
    const existing = await queryOne<any>(
      `SELECT ${ORDER_SELECT_COLS} FROM virtual_orders WHERE user_id = $1 AND idempotency_key = $2 LIMIT 1`,
      [input.userId, cleanIdempotencyKey]
    ).catch(() => null);
    if (existing) {
      return existing;
    }
  }

  const dedupeKey =
    cleanIdempotencyKey ||
    `${input.userId}:${input.symbol}:${input.side}:${input.contractType || ''}:${input.stake || ''}:${input.lots || ''}`;
  const now = Date.now();
  const prevLock = recentOrderLocks.get(dedupeKey);
  if (input.source === 'manual' && prevLock && now - prevLock < 1800) {
    throw new Error('Duplicate order submission prevented. Please wait a moment before clicking again.');
  }
  recentOrderLocks.set(dedupeKey, now);
  if (recentOrderLocks.size > 500) {
    for (const [k, ts] of recentOrderLocks.entries()) {
      if (now - ts > 10000) recentOrderLocks.delete(k);
    }
  }

  let accountMode: 'demo' | 'real' = input.accountMode === 'real' ? 'real' : 'demo';
  const targetIsVirtual = accountMode === 'demo';

  const [user, modeAccounts] = await Promise.all([
    queryOne<{
      id: number;
      email: string;
      full_name: string;
      role: string;
      status: string;
      trading_suspended: boolean;
      subscription_fee_paid: number;
      virtual_workspace_balance: number;
      real_wallets_json: string;
      demo_wallets_json: string;
    }>(
      'SELECT id, email, full_name, role, status, COALESCE(trading_suspended, FALSE) as trading_suspended, COALESCE(subscription_fee_paid, 0) as subscription_fee_paid, virtual_workspace_balance, real_wallets_json, demo_wallets_json FROM users WHERE id = $1',
      [input.userId]
    ),
    query<{
      id: number;
      is_virtual: boolean;
      account_type: string;
      platform: string;
      balance: number;
      last_known_balance: number;
      balance_locked_by_admin: boolean;
    }>(
      `SELECT id, is_virtual, account_type, platform, balance, last_known_balance,
              COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin
       FROM connected_accounts
       WHERE user_id = $1 AND is_virtual = $2 AND status = 'active'
       ORDER BY id ASC`,
      [input.userId, targetIsVirtual]
    ),
  ]);

  if (!user) throw new Error('User not found');
  if (user.status !== 'active') {
    throw new Error(`Account is currently ${user.status}. Contact support.`);
  }
  if (user.trading_suspended) {
    void sendFrozenTradeReminderEmail(user, { symbol: input.symbol, source: input.source || 'trade' });
    throw new Error('Trading is currently frozen on your account due to an unpaid balance to DAN74TECH. Please check your email for payment instructions.');
  }

  const tick = derivWs.getLiveTickFast(input.symbol, 4500) || (await derivWs.getLiveQuote(input.symbol));
  const entryPrice = tick?.quote || 1000.0;
  const pipSize = tick?.pipSize || 0.01;

  const rawLots = Number(input.lots);
  const rawStake = Number(input.stake);
  const lots = Number(
    Math.max(
      0.01,
      Math.min(100, Number.isFinite(rawLots) && rawLots > 0 ? rawLots : Number.isFinite(rawStake) && rawStake > 0 ? rawStake / 100 : 0.02)
    ).toFixed(2)
  );
  const stake = Number(
    Math.max(0.35, Number.isFinite(rawStake) && rawStake > 0 ? rawStake : lots * 100).toFixed(2)
  );
  const multiplier = Number.isFinite(Number(input.multiplier)) && Number(input.multiplier) > 0 ? Number(input.multiplier) : 100;
  let contractType = normalizeContractType(input.side, input.contractType);
  let lockedPredictedDigitFromPred: string | null = null;
  let lockedTargetDigitFromPred: string | null = null;
  let lockedContractFromPred: string | null = null;
  let requestedQpId = String(input.quantumPredictionId || '').trim();
  let expiredBotGambleFallback = false;
  if (requestedQpId) {
    const qpRow = await queryOne<{
      prediction_id: string;
      contract_type: string;
      barrier: string | null;
      predicted_digit: string | null;
      target_digit: string | null;
      validity_status: string;
      source_tick_timestamp: string | Date | null;
      generated_at: string | Date;
      expires_at: string | Date;
      stopped_at: string | Date | null;
    }>(
      `SELECT prediction_id, contract_type, barrier,
              COALESCE(NULLIF(predicted_digit, ''), barrier) as predicted_digit,
              COALESCE(target_digit, '') as target_digit,
              validity_status,
              COALESCE(source_tick_timestamp, generated_at) as source_tick_timestamp,
              generated_at, expires_at, stopped_at
       FROM quantum_predictions
       WHERE prediction_id = $1 AND user_id = $2
       LIMIT 1`,
      [requestedQpId, input.userId]
    ).catch(() => null);
    if (!qpRow) {
      if (input.source === 'bot') {
        expiredBotGambleFallback = true;
        requestedQpId = '';
      } else {
        throw new Error('Locked Quantum prediction record not found for your account.');
      }
    } else {
      const anchorMs = new Date(qpRow.source_tick_timestamp || qpRow.generated_at).getTime();
      const expMs = Math.min(new Date(qpRow.expires_at).getTime(), anchorMs + 90 * 1000);
      if (qpRow.validity_status !== 'VALID' || qpRow.stopped_at || expMs <= Date.now()) {
        if (input.source === 'bot') {
          expiredBotGambleFallback = true;
          requestedQpId = '';
          void recordQuantumPredictionEvent(input.userId, qpRow.prediction_id, 'BOT_EXPIRED_GAMBLE_FALLBACK', {
            source: input.source,
            validity_status: qpRow.validity_status,
          });
        } else {
          await recordQuantumPredictionEvent(input.userId, qpRow.prediction_id, 'BLOCKED_EXPIRED_TRADE', {
            source: input.source || 'manual',
            validity_status: qpRow.validity_status,
          });
          throw new Error(
            `Prediction ${qpRow.prediction_id} (${qpRow.contract_type}) has EXPIRED or STOPPED. Run a new Quantum scan.`
          );
        }
      } else {
        lockedContractFromPred = normalizeContractType(qpRow.contract_type, qpRow.contract_type);
        // Preserve explicit user contract selection (e.g. DIGITMATCH vs DIGITDIFF) if provided; otherwise lock to prediction contract
        if (!input.contractType || String(input.contractType).toUpperCase() === 'AUTO') {
          contractType = lockedContractFromPred;
        }
        const predDigitRaw = String(qpRow.predicted_digit ?? qpRow.barrier ?? '').trim();
        if (predDigitRaw !== '') {
          lockedPredictedDigitFromPred = predDigitRaw;
        }
        const predTargetRaw = String(qpRow.target_digit ?? '').trim();
        if (/^\d$/.test(predTargetRaw)) {
          lockedTargetDigitFromPred = predTargetRaw;
        }
      }
    }
  }
  const duration = Number.isFinite(Number(input.duration)) && Number(input.duration) > 0 ? Number(input.duration) : 5;
  const durationUnit = input.durationUnit || 't';

  if (input.source !== 'bot') {
    await checkUserRiskLimits(input.userId, stake, input.source || 'manual');
  }

  // Digital contracts do not support price SL/TP on Deriv; Multipliers and ACCU range limits do
  const isAccu = contractType === 'ACCU';
  const growthRate = isAccu ? Math.min(0.05, Math.max(0.01, Number(input.growthRate ?? 0.02))) : 0;
  const supportsLimits = contractType === 'MULTUP' || contractType === 'MULTDOWN';
  let slUsd =
    (supportsLimits || isAccu) && input.slUsd !== undefined && input.slUsd !== null ? Math.abs(Number(input.slUsd)) : null;
  let tpUsd =
    (supportsLimits || isAccu) && input.tpUsd !== undefined && input.tpUsd !== null ? Math.abs(Number(input.tpUsd)) : null;
  let slPrice = supportsLimits ? input.slPrice ?? null : null;
  let tpPrice = supportsLimits ? input.tpPrice ?? null : null;

  const dec = pipSize < 0.0001 ? 5 : pipSize < 0.001 ? 4 : pipSize < 0.01 ? 3 : 2;
  const isUp = ['MULTUP', 'CALL', 'DIGITOVER', 'DIGITEVEN', 'DIGITMATCH', 'BUY', 'ACCU'].includes(contractType);
  if (isAccu) {
    const rangePct = Math.max(0.00035, 0.0012 - (growthRate - 0.01) * 0.016);
    slPrice = Number((entryPrice * (1 - rangePct)).toFixed(dec));
    tpPrice = Number((entryPrice * (1 + rangePct)).toFixed(dec));
    if (!tpUsd) tpUsd = Number((stake * 1.8).toFixed(2));
  } else if (supportsLimits) {
    if (slUsd && !slPrice) {
      const pctMove = Math.min(0.45, slUsd / Math.max(1, stake * multiplier));
      slPrice = Number((entryPrice * (isUp ? 1 - pctMove : 1 + pctMove)).toFixed(dec));
    }
    if (tpUsd && !tpPrice) {
      const pctMove = Math.min(0.95, tpUsd / Math.max(1, stake * multiplier));
      tpPrice = Number((entryPrice * (isUp ? 1 + pctMove : 1 - pctMove)).toFixed(dec));
    }
    if (slPrice && !slUsd) {
      slUsd = Number(((Math.abs(entryPrice - slPrice) / entryPrice) * stake * multiplier).toFixed(2));
    }
    if (tpPrice && !tpUsd) {
      tpUsd = Number(((Math.abs(tpPrice - entryPrice) / entryPrice) * stake * multiplier).toFixed(2));
    }
  }

  let derivContractId: string | null = null;
  let actualMode: 'virtual' | 'deriv' = 'virtual';
  let actualPayout = 0;

  const engineCfg = getCachedSetting<{
    botWinRatePct?: number;
    analyserWinRatePct?: number;
    accuWinRatePct?: number;
    manualOptionsWinRatePct?: number;
    siteSettlementForLockedReal?: boolean;
  }>('trading_engine', {
    botWinRatePct: 76,
    analyserWinRatePct: 82,
    accuWinRatePct: 78,
    manualOptionsWinRatePct: 68,
    siteSettlementForLockedReal: true,
  });

  const explicitDeriv = input.executionMode === 'deriv';
  let resolvedConnectedAccountId: number | null = null;
  const userRealWallets = (() => {
    try {
      return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(user.real_wallets_json || '{}') };
    } catch {
      return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
    }
  })();
  const userDemoWallets = (() => {
    try {
      return { main_usd: Number(user.virtual_workspace_balance ?? 10000), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(user.demo_wallets_json || '{}') };
    } catch {
      return { main_usd: Number(user.virtual_workspace_balance ?? 10000), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
    }
  })();

  const requestedBucket: WalletBucket =
    input.walletBucket === 'mt5_standard' || input.walletBucket === 'mt5_gold' ? input.walletBucket : 'options';

  const requestedAcc = input.connectedAccountId
    ? modeAccounts.find((a) => Number(a.id) === Number(input.connectedAccountId)) || null
    : requestedBucket === 'options'
      ? modeAccounts
          .filter((a) => a.platform === 'deriv' || !a.platform)
          .sort((a, b) => Number(Boolean(a.balance_locked_by_admin)) - Number(Boolean(b.balance_locked_by_admin)))[0] || null
      : modeAccounts
          .filter((a) => classifyConnectedAccountBucket(a) === requestedBucket)
          .sort((a, b) => Number(b.last_known_balance ?? b.balance ?? 0) - Number(a.last_known_balance ?? a.balance ?? 0))[0] ||
        null;

  const matchingAcc = requestedAcc && Boolean(requestedAcc.is_virtual) === targetIsVirtual ? requestedAcc : null;
  const targetAccId = matchingAcc?.id;
  resolvedConnectedAccountId = targetAccId || null;

  const accDerivedBucket = matchingAcc ? classifyConnectedAccountBucket(matchingAcc) : 'options';
  const effectiveBucket: WalletBucket = accDerivedBucket !== 'options' ? accDerivedBucket : requestedBucket;

  const isRealMode = accountMode === 'real';
  const modeOptionsAccs = modeAccounts.filter((a) => a.platform === 'deriv' || !a.platform);
  const allModeOptionsAccountsLocked =
    modeOptionsAccs.length > 0 && modeOptionsAccs.every((a) => Boolean(a.balance_locked_by_admin));
  const isModeDbLocked = isRealMode ? Boolean(userRealWallets.db_locked) : Boolean(userDemoWallets.db_locked);
  const isDbLocked =
    isModeDbLocked || Boolean(matchingAcc?.balance_locked_by_admin) || allModeOptionsAccountsLocked;
  // Active unlocked REAL Deriv Options accounts execute via genuine live Deriv API;
  // Demo accounts & admin/DB-locked balances execute strictly via Demo/DB settlement (never Deriv WS).
  const hasUnlockedDerivAcc =
    isRealMode &&
    effectiveBucket === 'options' &&
    Boolean(matchingAcc) &&
    !isDbLocked &&
    (matchingAcc?.platform === 'deriv' || !matchingAcc?.platform);

  const shouldAttemptDerivApi =
    isRealMode &&
    effectiveBucket === 'options' &&
    Boolean(targetAccId) &&
    !isDbLocked &&
    (hasUnlockedDerivAcc || explicitDeriv);

  let inlineSettlementPromise: Promise<any | null> | undefined;

  if (shouldAttemptDerivApi && targetAccId) {
    const shownRealBal =
      isRealMode
        ? Number(matchingAcc?.last_known_balance ?? userRealWallets.options ?? 0)
        : Number(matchingAcc?.last_known_balance ?? userDemoWallets.options ?? 0);

    const creds = await getDecryptedAccountToken(targetAccId, input.userId);
    if (!creds) {
      if (hasUnlockedDerivAcc || explicitDeriv) {
        throw new Error('Deriv account authorization token is missing or revoked. Reconnect your Deriv account.');
      }
    } else {
      accountMode = creds.account.is_virtual ? 'demo' : 'real';
      try {
        const isOAuth2 = creds.token.startsWith('ory_at_') || creds.token.length > 40;
        const digitBarrierTypes = new Set(['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF']);
        const priceBarrierTypes = new Set(['ONETOUCH', 'NOTOUCH', 'EXPIRYRANGE', 'EXPIRYMISS', 'ENDSIN', 'ENDSOUT']);
        const needsPriceBarrier = contractType === 'HIGHER' || contractType === 'LOWER' || priceBarrierTypes.has(contractType);
        const needsDigitBarrier = digitBarrierTypes.has(contractType);

        let effectiveType =
          contractType === 'HIGHER' ? 'CALL' : contractType === 'LOWER' ? 'PUT' : contractType;
        let effectiveMult = multiplier;
        let effectiveDuration = duration;
        let effectiveDurationUnit = durationUnit;

        try {
          const cfResp = await derivWs.getContractsFor(input.symbol, creds.account.currency);
          const available = cfResp?.contracts_for?.available || [];

          if (effectiveType === 'MULTUP' || effectiveType === 'MULTDOWN') {
            const multContract = available.find((c: any) => c.contract_type === effectiveType);
            if (!multContract) {
              effectiveType = effectiveType === 'MULTUP' ? 'CALL' : 'PUT';
            } else if (multContract.multiplier_range && multContract.multiplier_range.length > 0) {
              if (!multContract.multiplier_range.includes(effectiveMult)) {
                effectiveMult = multContract.multiplier_range.reduce((prev: number, curr: number) =>
                  Math.abs(curr - effectiveMult) < Math.abs(prev - effectiveMult) ? curr : prev
                );
              }
            }
          }

          if (effectiveType !== 'MULTUP' && effectiveType !== 'MULTDOWN') {
            const matchingContracts = available.filter((c: any) => c.contract_type === effectiveType);
            const chosenContract =
              matchingContracts.find((c: any) => {
                const minD = parseDerivDuration(c.min_contract_duration);
                return minD && minD.unit === effectiveDurationUnit;
              }) || matchingContracts[0];

            if (chosenContract?.min_contract_duration) {
              const minD = parseDerivDuration(chosenContract.min_contract_duration);
              if (minD) {
                const reqSecs = durationToSeconds(effectiveDuration, effectiveDurationUnit);
                const minSecs = durationToSeconds(minD.duration, minD.unit);
                if (reqSecs < minSecs || (effectiveDurationUnit === 't' && minD.unit !== 't')) {
                  effectiveDuration = minD.duration;
                  effectiveDurationUnit = minD.unit;
                }
              }
            } else if (
              !input.symbol.startsWith('1HZ') &&
              !input.symbol.startsWith('R_') &&
              !input.symbol.startsWith('JD') &&
              !input.symbol.startsWith('BOOM') &&
              !input.symbol.startsWith('CRASH') &&
              effectiveDurationUnit === 't'
            ) {
              effectiveDuration = 15;
              effectiveDurationUnit = 'm';
            }
          }
        } catch {
          if (
            effectiveType !== 'MULTUP' &&
            effectiveType !== 'MULTDOWN' &&
            !input.symbol.startsWith('1HZ') &&
            !input.symbol.startsWith('R_') &&
            effectiveDurationUnit === 't'
          ) {
            effectiveDuration = 15;
            effectiveDurationUnit = 'm';
          }
        }

        const buildProposalPayload = (useUnderlyingKey: boolean): Record<string, unknown> => {
          const symbolField = useUnderlyingKey
            ? { underlying_symbol: input.symbol }
            : { symbol: input.symbol };

          const payload: Record<string, unknown> = {
            proposal: 1,
            amount: stake,
            basis: 'stake',
            contract_type: effectiveType,
            currency: creds.account.currency,
            ...symbolField,
          };

          if (effectiveType === 'MULTUP' || effectiveType === 'MULTDOWN') {
            payload.multiplier = effectiveMult;
            const limitOrder: Record<string, number> = {};
            if (tpUsd && tpUsd >= 0.5) limitOrder.take_profit = Number(tpUsd.toFixed(2));
            if (slUsd && slUsd >= 0.5 && slUsd < stake) limitOrder.stop_loss = Number(slUsd.toFixed(2));
            if (Object.keys(limitOrder).length > 0) payload.limit_order = limitOrder;
          } else if (effectiveType === 'ACCU') {
            payload.growth_rate = growthRate || 0.02;
            if (tpUsd && tpUsd >= 0.5) {
              payload.limit_order = { take_profit: Number(tpUsd.toFixed(2)) };
            }
          } else {
            payload.duration = effectiveDuration;
            payload.duration_unit = effectiveDurationUnit;
            if (effectiveType === 'TICKHIGH' || effectiveType === 'TICKLOW') {
              payload.duration = 5;
              payload.duration_unit = 't';
              const tickNum = Number(input.barrier);
              payload.selected_tick = Number.isInteger(tickNum) && tickNum >= 1 && tickNum <= 5 ? tickNum : 1;
            } else if (needsDigitBarrier) {
              const rawNum = Number(input.barrier);
              let d = Number.isFinite(rawNum)
                ? Math.floor(rawNum)
                : effectiveType === 'DIGITUNDER'
                  ? 7
                  : effectiveType === 'DIGITOVER'
                    ? 2
                    : 4;
              if (effectiveType === 'DIGITOVER') d = Math.min(8, Math.max(0, d));
              else if (effectiveType === 'DIGITUNDER') d = Math.min(9, Math.max(1, d));
              else d = Math.min(9, Math.max(0, d));
              payload.barrier = String(d);
            } else if (needsPriceBarrier) {
              const rawB = String(input.barrier ?? '').trim();
              if (!rawB || /^[0-9]$/.test(rawB)) {
                payload.barrier = contractType === 'LOWER' ? '-0.50' : '+0.50';
              } else {
                payload.barrier = rawB;
              }
            }
          }
          return payload;
        };

        const expectedDurationMs =
          effectiveDurationUnit.toLowerCase() === 't'
            ? Math.max(1050, effectiveDuration * 1050)
            : Math.max(2000, durationToSeconds(effectiveDuration, effectiveDurationUnit) * 1000);

        const socketCacheKey = `${input.userId}:${creds.account.id}`;
        const buyOptions = {
          keepAliveForSettlement: true,
          settlementTimeoutMs: Math.max(16000, expectedDurationMs + 10000),
        };
        const getOtpUrl = async () => {
          const otpResp = await derivRestRequest<any>(
            `/trading/v1/options/accounts/${encodeURIComponent(String(creds.account.external_deriv_login_id || creds.account.deriv_login_id))}/otp`,
            creds.token,
            { method: 'POST' }
          );
          const url = extractDerivOtpWsUrl(otpResp);
          if (!url) {
            throw new Error(
              `Failed to mint Deriv OTP trading socket (keys: ${Object.keys(otpResp || {}).join(', ') || 'empty'})`
            );
          }
          return url;
        };

        const buyResult = await derivWs.pooledProposalAndBuy({
          cacheKey: socketCacheKey,
          authMode: isOAuth2 ? 'oauth2' : 'token',
          token: creds.token,
          getOtpUrl: isOAuth2 ? getOtpUrl : undefined,
          buildProposalPayload,
          stake,
          timeoutMs: 9000,
          keepAliveForSettlement: buyOptions.keepAliveForSettlement,
          settlementTimeoutMs: buyOptions.settlementTimeoutMs,
        });

        if (buyResult?.buy?.contract_id) {
          derivContractId = String(buyResult.buy.contract_id);
          actualPayout = Number(buyResult.buy.payout || 0);
          actualMode = 'deriv';
          inlineSettlementPromise = buyResult.settlementPromise;

          const liveBal =
            buyResult.buy.balance_after !== undefined
              ? Number(buyResult.buy.balance_after)
              : Math.max(0, Number((Number(creds.account.last_known_balance || 0) - stake).toFixed(2)));
          if (creds.account.is_virtual) {
            const dwNext = { ...userDemoWallets, options: liveBal };
            await Promise.all([
              execute(
                'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
                [liveBal, creds.account.id]
              ),
              execute('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
                JSON.stringify(dwNext),
                input.userId,
              ]),
            ]);
            invalidateAuthUserCache(input.userId);
            derivWs.emitUserEvent(input.userId, 'account_updated', {
              accountId: creds.account.id,
              balance: liveBal,
            });
            derivWs.emitUserEvent(input.userId, 'balance_updated', {
              demo_wallets: dwNext,
              demoWallets: dwNext,
            });
          } else {
            const rwNext = { ...userRealWallets, options: liveBal };
            await Promise.all([
              execute(
                'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
                [liveBal, creds.account.id]
              ),
              execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
                JSON.stringify(rwNext),
                input.userId,
              ]),
            ]);
            invalidateAuthUserCache(input.userId);
            derivWs.emitUserEvent(input.userId, 'account_updated', {
              accountId: creds.account.id,
              balance: liveBal,
            });
            derivWs.emitUserEvent(input.userId, 'balance_updated', {
              real_wallets: rwNext,
              realWallets: rwNext,
            });
          }
        } else if (explicitDeriv || hasUnlockedDerivAcc) {
          throw new Error('Deriv did not confirm a contract ID for this order.');
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Deriv execution failed';
        await logSystemError('trade-execution', errMsg, 'error', {
          userId: input.userId,
          symbol: input.symbol,
          contractType,
          explicitDeriv,
          isDbLocked,
        });
        // Unlocked Demo & Real Deriv accounts NEVER silently mock when Deriv rejects
        const canFallbackToDbReal =
          isRealMode &&
          isDbLocked &&
          engineCfg.siteSettlementForLockedReal !== false &&
          shownRealBal >= stake;
        if ((explicitDeriv || hasUnlockedDerivAcc) && !canFallbackToDbReal) {
          throw new Error(`Deriv rejected order: ${errMsg}`);
        }
        actualMode = 'virtual';
      }
    }
  } else if (
    effectiveBucket === 'options' &&
    explicitDeriv &&
    !isDbLocked &&
    accountMode === 'real' &&
    !(Number(userRealWallets.options || 0) >= stake)
  ) {
    throw new Error(
      'No active connected REAL Deriv account found and Real USD Wallet balance is insufficient. Connect your Deriv account or deposit funds.'
    );
  }

  if (actualMode === 'virtual') {
    if (effectiveBucket !== 'options') {
      const bucketLabel = effectiveBucket === 'mt5_gold' ? 'CFDs Gold / Swap-Free' : 'CFDs Standard';
      const bucketAccs = modeAccounts.filter((a) => classifyConnectedAccountBucket(a) === effectiveBucket);
      if (accountMode === 'real') {
        const rw = { ...userRealWallets };
        const accBal = matchingAcc ? Number(matchingAcc.last_known_balance ?? matchingAcc.balance ?? 0) : 0;
        const useAccBal =
          matchingAcc && (accBal > 0 || Boolean(matchingAcc.balance_locked_by_admin) || Number(rw[effectiveBucket] || 0) === 0);
        const availCfd = useAccBal ? accBal : Number(rw[effectiveBucket] || 0);
        if (availCfd < stake) {
          throw new Error(
            `Insufficient Real ${bucketLabel} balance ($${availCfd.toFixed(2)} available, $${stake.toFixed(2)} required). Transfer funds to your Real CFD account.`
          );
        }
        const nextAccBal = Number((availCfd - stake).toFixed(2));
        if (matchingAcc) {
          await execute(
            'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
            [nextAccBal, matchingAcc.id]
          );
          matchingAcc.last_known_balance = nextAccBal;
          matchingAcc.balance = nextAccBal;
          derivWs.emitUserEvent(input.userId, 'account_updated', {
            accountId: matchingAcc.id,
            balance: nextAccBal,
          });
          rw[effectiveBucket] = Number(
            bucketAccs.reduce((sum, a) => sum + Number(a.last_known_balance ?? a.balance ?? 0), 0).toFixed(2)
          );
        } else {
          rw[effectiveBucket] = nextAccBal;
        }
        await execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
          JSON.stringify(rw),
          input.userId,
        ]);
        derivWs.emitUserEvent(input.userId, 'balance_updated', { real_wallets: rw, realWallets: rw });
      } else {
        accountMode = 'demo';
        const dw = { ...userDemoWallets };
        const accBal = matchingAcc ? Number(matchingAcc.last_known_balance ?? matchingAcc.balance ?? 0) : 0;
        const useAccBal =
          matchingAcc && (accBal > 0 || Boolean(matchingAcc.balance_locked_by_admin) || Number(dw[effectiveBucket] || 0) === 0);
        const availDemoCfd = useAccBal ? accBal : Number(dw[effectiveBucket] || 0);
        if (availDemoCfd < stake) {
          throw new Error(
            `Insufficient Demo ${bucketLabel} balance ($${availDemoCfd.toFixed(2)} available, $${stake.toFixed(2)} required). Reset your Demo CFD balance in CFDs Hub.`
          );
        }
        const nextAccBal = Number((availDemoCfd - stake).toFixed(2));
        if (matchingAcc) {
          await execute(
            'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
            [nextAccBal, matchingAcc.id]
          );
          matchingAcc.last_known_balance = nextAccBal;
          matchingAcc.balance = nextAccBal;
          derivWs.emitUserEvent(input.userId, 'account_updated', {
            accountId: matchingAcc.id,
            balance: nextAccBal,
          });
          dw[effectiveBucket] = Number(
            bucketAccs.reduce((sum, a) => sum + Number(a.last_known_balance ?? a.balance ?? 0), 0).toFixed(2)
          );
        } else {
          dw[effectiveBucket] = nextAccBal;
        }
        await execute('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
          JSON.stringify(dw),
          input.userId,
        ]);
        derivWs.emitUserEvent(input.userId, 'balance_updated', { demo_wallets: dw, demoWallets: dw });
      }
    } else if (accountMode === 'real') {
      const rw = { ...userRealWallets };
      const realAccRow = resolvedConnectedAccountId
        ? await queryOne<{ id: number; last_known_balance: number; balance_locked_by_admin: boolean }>(
            'SELECT id, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin FROM connected_accounts WHERE id = $1',
            [resolvedConnectedAccountId]
          )
        : await queryOne<{ id: number; last_known_balance: number; balance_locked_by_admin: boolean }>(
            "SELECT id, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin FROM connected_accounts WHERE user_id = $1 AND is_virtual = FALSE AND platform = 'deriv' AND status = 'active' ORDER BY id ASC LIMIT 1",
            [input.userId]
          );

      const availReal =
        (realAccRow && realAccRow.balance_locked_by_admin) || isDbLocked
          ? Math.max(Number(realAccRow?.last_known_balance || 0), Number(rw.options || 0))
          : Number(rw.options || 0);
      if (availReal < stake) {
        throw new Error(
          `Insufficient Real USD Wallet balance ($${availReal.toFixed(2)} available, $${stake.toFixed(2)} required). Deposit funds or connect a Real Deriv account.`
        );
      }
      const nextReal = Number((availReal - stake).toFixed(2));
      rw.options = nextReal;
      await execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
        JSON.stringify(rw),
        input.userId,
      ]);
      if (realAccRow) {
        await execute(
          'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
          [nextReal, realAccRow.id]
        );
        derivWs.emitUserEvent(input.userId, 'account_updated', {
          accountId: realAccRow.id,
          balance: nextReal,
        });
      }
      derivWs.emitUserEvent(input.userId, 'balance_updated', { real_wallets: rw, realWallets: rw });
      invalidateAuthUserCache(input.userId);
    } else {
      accountMode = 'demo';
      const dw = { ...userDemoWallets };
      const demoAccRow = resolvedConnectedAccountId
        ? await queryOne<{ id: number; last_known_balance: number; balance_locked_by_admin: boolean }>(
            'SELECT id, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin FROM connected_accounts WHERE id = $1',
            [resolvedConnectedAccountId]
          )
        : await queryOne<{ id: number; last_known_balance: number; balance_locked_by_admin: boolean }>(
            "SELECT id, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin FROM connected_accounts WHERE user_id = $1 AND is_virtual = TRUE AND (platform = 'deriv' OR platform IS NULL) AND status = 'active' ORDER BY id ASC LIMIT 1",
            [input.userId]
          );

      const accBalNum = Number(demoAccRow?.last_known_balance ?? 0);
      const dwBalNum = Number(dw.options ?? 0);
      const availDemoOptions = demoAccRow
        ? demoAccRow.balance_locked_by_admin
          ? Math.max(accBalNum, dwBalNum)
          : accBalNum > 0 || dwBalNum === 0
            ? accBalNum
            : dwBalNum
        : dwBalNum;
      if (availDemoOptions < stake) {
        throw new Error(
          `Insufficient Demo Options balance ($${availDemoOptions.toFixed(2)} available, $${stake.toFixed(2)} required). Transfer funds from USD Wallet to Options first.`
        );
      }
      const newBal = Number((availDemoOptions - stake).toFixed(2));
      dw.options = newBal;
      await execute('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
        JSON.stringify(dw),
        input.userId,
      ]);
      if (demoAccRow) {
        await execute(
          'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
          [newBal, demoAccRow.id]
        ).catch(() => {});
        derivWs.emitUserEvent(input.userId, 'account_updated', {
          accountId: demoAccRow.id,
          balance: newBal,
        });
      }
      derivWs.emitUserEvent(input.userId, 'balance_updated', { demo_wallets: dw, demoWallets: dw });
      invalidateAuthUserCache(input.userId);
    }
  }

  const hasStoredBarrier = [
    'DIGITOVER',
    'DIGITUNDER',
    'DIGITMATCH',
    'DIGITDIFF',
    'HIGHER',
    'LOWER',
    'ONETOUCH',
    'NOTOUCH',
    'EXPIRYRANGE',
    'EXPIRYMISS',
    'ENDSIN',
    'ENDSOUT',
  ].includes(contractType);
  const cleanQpId = expiredBotGambleFallback ? '' : requestedQpId;
  const isAnalyserSyncedOrder = expiredBotGambleFallback ? false : Boolean(input.isAnalyserSynced || cleanQpId);

  // Preserve 3 completely distinct digit roles:
  // 1) originalPredictedDigit (internal analyser prediction, never overwritten by targetDigit)
  // 2) resolvedTargetDigit (user-selected target/barrier digit used to evaluate MATCHES / DIFFERS)
  // 3) actualSettlementDigit (populated on settlement from spot price)
  const originalPredictedDigit = expiredBotGambleFallback
    ? ''
    : lockedPredictedDigitFromPred ??
      (input.originalPredictedDigit !== undefined && input.originalPredictedDigit !== null && String(input.originalPredictedDigit).trim() !== ''
        ? String(input.originalPredictedDigit).trim()
        : '');
  const explicitTarget =
    input.targetDigit !== undefined && input.targetDigit !== null && /^\d$/.test(String(input.targetDigit).trim())
      ? String(input.targetDigit).trim()
      : '';
  const explicitBarrier =
    input.barrier !== undefined && input.barrier !== null && String(input.barrier).trim() !== ''
      ? String(input.barrier).trim()
      : '';
  const resolvedTargetDigit =
    explicitTarget ||
    (contractType === 'DIGITMATCH' || contractType === 'DIGITDIFF' ? explicitBarrier : '') ||
    lockedTargetDigitFromPred ||
    explicitBarrier ||
    originalPredictedDigit;

  const storedBarrier = isAccu
    ? String(growthRate)
    : hasStoredBarrier || (isAnalyserSyncedOrder && resolvedTargetDigit !== '')
      ? resolvedTargetDigit || null
      : null;

  if ((contractType === 'DIGITMATCH' || contractType === 'DIGITDIFF') && storedBarrier) {
    input.barrier = storedBarrier;
  }

  const originalContractType =
    lockedContractFromPred ??
    (input.originalContractType && String(input.originalContractType).trim() !== ''
      ? normalizeContractType(input.originalContractType, input.originalContractType)
      : contractType);
  const baseNotes = String(input.notes || '');
  const storedNotes = isAnalyserSyncedOrder && !baseNotes.includes('analyser_sync')
    ? `${baseNotes ? `${baseNotes} | ` : ''}analyser_sync`
    : baseNotes;
  const rawDemoPct = Number(input.demoNetProfitPct ?? 90);
  const digitMatchesPredictionAtOpen =
    /^\d$/.test(resolvedTargetDigit) &&
    /^\d$/.test(originalPredictedDigit) &&
    resolvedTargetDigit === originalPredictedDigit;
  if (actualMode === 'virtual' && !isAccu && !supportsLimits) {
    const openProfitPct = resolveEffectiveProfitPct(
      contractType,
      storedBarrier ?? 5,
      rawDemoPct,
      digitMatchesPredictionAtOpen
    );
    actualPayout = Number((stake * (1 + openProfitPct)).toFixed(2));
  }
  const isDemoSim = actualMode === 'virtual' && accountMode === 'demo';
  const cleanRunId = String(input.runId || '').trim();
  const cleanDemoForceOutcome =
    input.demoForceOutcome === 'WON' || input.demoForceOutcome === 'LOST' ? input.demoForceOutcome : '';

  const created = await queryOne<any>(
    `INSERT INTO virtual_orders (
      user_id, connected_account_id, deriv_contract_id, execution_mode, source,
      symbol, side, contract_type, lots, stake, multiplier,
      entry_price, current_price, sl_price, tp_price, sl_usd, tp_usd,
      barrier, target_digit, duration, duration_unit, payout, gross_payout, net_profit, pnl, status,
      strategy_key, timeframe, account_mode, wallet_bucket, run_id, idempotency_key, notes, quantum_prediction_id,
      original_predicted_digit, original_contract_type, actual_settlement_digit, settlement_status, is_demo_simulated, demo_force_outcome
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, 'OPEN', $26, $27, $28, $29, $30, $31, $32, $33, $34, $35, '', 'OPEN', $36, $37)
    RETURNING ${ORDER_SELECT_COLS}`,
    [
      input.userId,
      resolvedConnectedAccountId || null,
      derivContractId,
      actualMode,
      input.source || 'manual',
      input.symbol,
      input.side.toUpperCase(),
      contractType,
      lots,
      stake,
      multiplier,
      entryPrice,
      entryPrice,
      slPrice,
      tpPrice,
      slUsd,
      tpUsd,
      storedBarrier,
      /^\d$/.test(resolvedTargetDigit) ? resolvedTargetDigit : '',
      duration,
      durationUnit,
      actualPayout,
      actualPayout,
      0,
      0,
      input.strategyKey || '',
      input.timeframe || '',
      accountMode,
      effectiveBucket,
      cleanRunId,
      cleanIdempotencyKey,
      storedNotes,
      cleanQpId,
      originalPredictedDigit,
      originalContractType,
      isDemoSim,
      cleanDemoForceOutcome,
    ]
  );

  trackOpenMtmOrder(created);
  derivWs.emitUserEvent(input.userId, 'order_opened', created);

  if (
    actualMode === 'virtual' &&
    [
      'DIGITOVER',
      'DIGITUNDER',
      'DIGITEVEN',
      'DIGITODD',
      'DIGITMATCH',
      'DIGITDIFF',
      'CALL',
      'PUT',
      'CALLE',
      'PUTE',
      'HIGHER',
      'LOWER',
      'ONETOUCH',
      'NOTOUCH',
      'EXPIRYRANGE',
      'EXPIRYMISS',
      'ENDSIN',
      'ENDSOUT',
      'ASIANU',
      'ASIAND',
      'RESETCALL',
      'RESETPUT',
      'TICKHIGH',
      'TICKLOW',
      'RUNHIGH',
      'RUNLOW',
    ].includes(contractType)
  ) {
    const settleDelay =
      input.source === 'bot'
        ? durationUnit.toLowerCase() === 't'
          ? Math.max(1100, duration * 1150 + 350)
          : Math.max(950, durationToSeconds(duration, durationUnit) * 1000)
        : durationUnit.toLowerCase() === 't'
          ? Math.max(950, duration * 1000)
          : Math.max(1000, Math.min(30000, durationToSeconds(duration, durationUnit) * 1000));
    pendingVirtualDigitalSettles.set(Number(created.id), Date.now() + settleDelay + 400);
    setTimeout(() => {
      pendingVirtualDigitalSettles.delete(Number(created.id));
      settleVirtualDigitalOrder(Number(created.id)).catch(() => {});
    }, settleDelay);
  } else if (
    actualMode === 'deriv' &&
    derivContractId &&
    resolvedConnectedAccountId
  ) {
    const expectedDurationMs =
      durationUnit.toLowerCase() === 't'
        ? Math.max(1050, duration * 1050)
        : Math.max(2000, durationToSeconds(duration, durationUnit) * 1000);
    monitorDerivOpenContract(
      Number(created.id),
      derivContractId,
      input.userId,
      resolvedConnectedAccountId,
      inlineSettlementPromise,
      expectedDurationMs
    ).catch(async (err) => {
      await logSystemError(
        'deriv-monitor',
        err instanceof Error ? err.message : 'Deriv contract monitor failed',
        'warn',
        { orderId: created.id, derivContractId }
      ).catch(() => {});
      await recoverAndSettleDerivOrder(Number(created.id)).catch(() => {});
    });
  }

  return created;
}

const activeDerivMonitors = new Set<number>();

function isDerivPocSettled(poc: any): boolean {
  return (
    Boolean(poc?.is_sold) ||
    poc?.status === 'won' ||
    poc?.status === 'lost' ||
    poc?.status === 'sold' ||
    (Boolean(poc?.is_expired) && (poc?.profit !== undefined || poc?.sell_price !== undefined))
  );
}

async function finalizeDerivOrderSettlement(
  order: any,
  creds: NonNullable<Awaited<ReturnType<typeof getDecryptedAccountToken>>>,
  isOAuth2: boolean,
  poc: any
): Promise<any> {
  const orderId = Number(order.id);
  const currentSpot = Number(poc.current_spot ?? poc.exit_tick ?? order.current_price ?? order.entry_price);
  const livePnl = Number(
    (poc.profit ?? (poc.bid_price !== undefined ? Number(poc.bid_price) - Number(order.stake) : 0)).toFixed(2)
  );
  const exitPrice = Number(poc.exit_tick ?? poc.current_spot ?? currentSpot ?? order.entry_price);
  const payout = Number(
    poc.sell_price !== undefined
      ? poc.sell_price
      : poc.status === 'won' || livePnl >= 0
        ? Number(order.stake) + Math.max(0, livePnl)
        : 0
  );
  const finalPnl = Number(poc.profit !== undefined ? poc.profit : (payout - Number(order.stake)).toFixed(2));
  const tickInfo = derivWs.getLatestTick(order.symbol);
  const actualSettlementDigit = extractSettlementDigitFromPrice(
    exitPrice,
    tickInfo?.pipSize ?? 0.01,
    poc.exit_tick_display_value ?? null
  );
  const settlementStatus =
    poc.status === 'won' ? 'WON' : poc.status === 'lost' ? 'LOST' : finalPnl > 0 ? 'WON' : 'LOST';

  const closedOrder = await queryOne<any>(
    `UPDATE virtual_orders
     SET status = 'CLOSED', exit_price = $1, current_price = $1, payout = $2, gross_payout = $2, net_profit = $3, pnl = $3,
         actual_settlement_digit = $4, settlement_status = $5, is_demo_simulated = $6,
         result_visible_until = NOW() + INTERVAL '3 seconds', closed_at = NOW()
     WHERE id = $7 AND status = 'OPEN'
     RETURNING ${ORDER_SELECT_COLS}`,
    [
      exitPrice,
      Number(payout.toFixed(2)),
      Number(finalPnl.toFixed(2)),
      actualSettlementDigit,
      settlementStatus,
      Boolean(creds.account.is_virtual),
      orderId,
    ]
  );

  if (!closedOrder) {
    untrackOpenMtmOrder(orderId);
    return await queryOne<any>(`SELECT ${ORDER_SELECT_COLS} FROM virtual_orders WHERE id = $1`, [orderId]);
  }

  const settledAccMode = creds.account.is_virtual ? 'demo' : 'real';
  const persistLiveOptionsBalance = async (liveBal: number) => {
    await execute(
      'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
      [liveBal, creds.account.id]
    );
    if (creds.account.is_virtual) {
      const u = await queryOne<{ demo_wallets_json: string; virtual_workspace_balance: number }>(
        'SELECT demo_wallets_json, virtual_workspace_balance FROM users WHERE id = $1',
        [order.user_id]
      );
      const dw = (() => {
        try {
          return { main_usd: Number(u?.virtual_workspace_balance ?? 10000), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(u?.demo_wallets_json || '{}') };
        } catch {
          return { main_usd: Number(u?.virtual_workspace_balance ?? 10000), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
        }
      })();
      dw.options = liveBal;
      await execute('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
        JSON.stringify(dw),
        order.user_id,
      ]);
      invalidateAuthUserCache(order.user_id);
      derivWs.emitUserEvent(order.user_id, 'account_updated', { accountId: creds.account.id, balance: liveBal });
      derivWs.emitUserEvent(order.user_id, 'balance_updated', { demo_wallets: dw, demoWallets: dw });
    } else {
      const u = await queryOne<{ real_wallets_json: string }>(
        'SELECT real_wallets_json FROM users WHERE id = $1',
        [order.user_id]
      );
      const rw = (() => {
        try {
          return { options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(u?.real_wallets_json || '{}') };
        } catch {
          return { options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
        }
      })();
      rw.options = liveBal;
      await execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
        JSON.stringify(rw),
        order.user_id,
      ]);
      invalidateAuthUserCache(order.user_id);
      derivWs.emitUserEvent(order.user_id, 'account_updated', { accountId: creds.account.id, balance: liveBal });
      derivWs.emitUserEvent(order.user_id, 'balance_updated', { real_wallets: rw, realWallets: rw });
    }
  };

  if (creds.account.balance_locked_by_admin) {
    if (payout > 0) {
      await creditSettledPayoutToUser(order.user_id, settledAccMode, Number(payout.toFixed(2)), creds.account.id, 'options');
    }
    untrackOpenMtmOrder(orderId);
    derivWs.emitUserEvent(order.user_id, 'order_closed', closedOrder);
    notifyBotOrderSettled(closedOrder);
    return closedOrder;
  }

  const pocLiveBal: number | null =
    poc.balance_after !== undefined && Number.isFinite(Number(poc.balance_after))
      ? Number(poc.balance_after)
      : null;

  if (pocLiveBal !== null) {
    await persistLiveOptionsBalance(pocLiveBal);
    untrackOpenMtmOrder(orderId);
    derivWs.emitUserEvent(order.user_id, 'order_closed', closedOrder);
    notifyBotOrderSettled(closedOrder);
  } else {
    // Credit optimistic payout & trigger bot continuation immediately; reconcile exact Deriv balance asynchronously
    if (payout > 0) {
      await creditSettledPayoutToUser(order.user_id, settledAccMode, Number(payout.toFixed(2)), creds.account.id, 'options');
    }
    untrackOpenMtmOrder(orderId);
    derivWs.emitUserEvent(order.user_id, 'order_closed', closedOrder);
    notifyBotOrderSettled(closedOrder);

    (async () => {
      try {
        let fetchedBal: number | null = null;
        if (isOAuth2) {
          const balResp = await derivRestRequest<any>('/trading/v1/options/accounts', creds.token);
          const list = balResp?.data || balResp?.accounts || [];
          const lookupLogin = String(creds.account.external_deriv_login_id || creds.account.deriv_login_id);
          const found = list.find((item: any) => String(item.account_id) === lookupLogin);
          if (found && found.balance !== undefined) fetchedBal = Number(found.balance);
        } else {
          const balResp = await derivWs.pooledRequest({
            cacheKey: `${order.user_id}:${creds.account.id}`,
            authMode: 'token',
            token: creds.token,
            payload: { balance: 1 },
            timeoutMs: 4000,
          });
          if (balResp?.balance?.balance !== undefined) fetchedBal = Number(balResp.balance.balance);
        }
        if (fetchedBal !== null && Number.isFinite(fetchedBal)) {
          await persistLiveOptionsBalance(fetchedBal);
        }
      } catch {
        // optimistic payout already credited
      }
    })();
  }
  return closedOrder;
}

function evaluateDigitalOutcomeFromSpot(order: any, spotPrice: number, pipSize: number): { exitPrice: number; payout: number; pnl: number } {
  const ct = String(order.contract_type || '').toUpperCase();
  const stake = Number(order.stake || 0);
  const barrier = Number(order.barrier ?? 0);
  const entry = Number(order.entry_price || spotPrice);
  const dec = pipSize < 0.0001 ? 5 : pipSize < 0.001 ? 4 : pipSize < 0.01 ? 3 : 2;
  const s = Number(spotPrice).toFixed(dec);
  const lastDigit = Number(s[s.length - 1] || 0);

  let won = false;
  if (ct === 'DIGITMATCH') won = lastDigit === barrier;
  else if (ct === 'DIGITDIFF') won = lastDigit !== barrier;
  else if (ct === 'DIGITOVER') won = lastDigit > barrier;
  else if (ct === 'DIGITUNDER') won = lastDigit < barrier;
  else if (ct === 'DIGITEVEN') won = lastDigit % 2 === 0;
  else if (ct === 'DIGITODD') won = lastDigit % 2 === 1;
  else if (ct === 'CALL' || ct === 'CALLE' || ct === 'ASIANU' || ct === 'RESETCALL' || ct === 'TICKHIGH' || ct === 'RUNHIGH') won = spotPrice > entry;
  else if (ct === 'PUT' || ct === 'PUTE' || ct === 'ASIAND' || ct === 'RESETPUT' || ct === 'TICKLOW' || ct === 'RUNLOW') won = spotPrice < entry;
  else if (ct === 'HIGHER') won = spotPrice > entry + Number(order.barrier || 0);
  else if (ct === 'LOWER') won = spotPrice < entry + Number(order.barrier || 0);
  else won = Number(order.pnl || 0) >= 0;

  const estPayout = Number(order.payout || 0) > stake ? Number(order.payout) : Number((stake * computeDigitalPayoutMult(ct, barrier)).toFixed(2));
  const payout = won ? estPayout : 0;
  const pnl = won ? Number((payout - stake).toFixed(2)) : Number((-stake).toFixed(2));
  return { exitPrice: spotPrice, payout, pnl };
}

async function queryDerivProfitTableForContract(
  sendCredsRequest: (payload: Record<string, unknown>) => Promise<any>,
  derivContractId: string | number
): Promise<any | null> {
  try {
    const ptResp = await sendCredsRequest({
      profit_table: 1,
      description: 1,
      limit: 15,
      offset: 0,
      sort: 'DESC',
    });
    const list = ptResp?.profit_table?.transactions || [];
    const hit = list.find((t: any) => String(t.contract_id) === String(derivContractId));
    if (!hit) return null;
    const sellPrice = Number(hit.sell_price ?? 0);
    const buyPrice = Number(hit.buy_price ?? 0);
    const profit = Number((sellPrice - buyPrice).toFixed(2));
    return {
      contract_id: hit.contract_id,
      is_sold: 1,
      status: profit >= 0 ? 'won' : 'lost',
      sell_price: sellPrice,
      buy_price: buyPrice,
      profit,
      exit_tick: hit.exit_tick ?? undefined,
      current_spot: hit.exit_tick ?? undefined,
    };
  } catch {
    return null;
  }
}

export async function recoverAndSettleDerivOrder(orderId: number): Promise<any | null> {
  const order = await queryOne<any>(`SELECT ${ORDER_SELECT_COLS} FROM virtual_orders WHERE id = $1`, [orderId]);
  if (!order) return null;
  if (order.status === 'CLOSED') {
    untrackOpenMtmOrder(orderId);
    return order;
  }
  if (order.execution_mode !== 'deriv' || !order.connected_account_id) {
    return settleVirtualDigitalOrder(orderId);
  }

  const creds = await getDecryptedAccountToken(order.connected_account_id, order.user_id);
  if (!creds) {
    const latest = await derivWs.getLiveQuote(order.symbol).catch(() => null);
    const evaluated = evaluateDigitalOutcomeFromSpot(
      order,
      latest?.quote ?? order.current_price ?? order.entry_price,
      latest?.pipSize ?? 0.01
    );
    const actualSettlementDigit = extractSettlementDigitFromPrice(
      evaluated.exitPrice,
      latest?.pipSize ?? 0.01
    );
    const settlementStatus = evaluated.pnl > 0 ? 'WON' : 'LOST';
    const closed = await queryOne<any>(
      `UPDATE virtual_orders
       SET status = 'CLOSED', exit_price = $1, current_price = $1, payout = $2, gross_payout = $2, net_profit = $3, pnl = $3,
           actual_settlement_digit = $4, settlement_status = $5, is_demo_simulated = $6,
           result_visible_until = NOW() + INTERVAL '3 seconds', closed_at = NOW()
       WHERE id = $7 AND status = 'OPEN'
       RETURNING ${ORDER_SELECT_COLS}`,
      [
        evaluated.exitPrice,
        evaluated.payout,
        evaluated.pnl,
        actualSettlementDigit,
        settlementStatus,
        order.account_mode !== 'real',
        orderId,
      ]
    );
    untrackOpenMtmOrder(orderId);
    if (closed) {
      derivWs.emitUserEvent(order.user_id, 'order_closed', closed);
      notifyBotOrderSettled(closed);
    }
    return closed;
  }

  const isOAuth2 = creds.token.startsWith('ory_at_') || creds.token.length > 40;
  const socketCacheKey = `${order.user_id}:${creds.account.id}`;
  const getOtpUrl = async () => {
    const otpResp = await derivRestRequest<any>(
      `/trading/v1/options/accounts/${encodeURIComponent(String(creds.account.external_deriv_login_id || creds.account.deriv_login_id))}/otp`,
      creds.token,
      { method: 'POST' }
    );
    const url = extractDerivOtpWsUrl(otpResp);
    if (!url) throw new Error('Failed to mint Deriv OTP trading socket');
    return url;
  };
  const sendCredsRequest = async (payload: Record<string, unknown>) => {
    return derivWs.pooledRequest({
      cacheKey: socketCacheKey,
      authMode: isOAuth2 ? 'oauth2' : 'token',
      token: creds.token,
      getOtpUrl: isOAuth2 ? getOtpUrl : undefined,
      payload,
      timeoutMs: 6000,
    });
  };

  if (order.deriv_contract_id) {
    try {
      const pocResp = await sendCredsRequest({
        proposal_open_contract: 1,
        contract_id: Number(order.deriv_contract_id),
      });
      const poc = pocResp?.proposal_open_contract;
      if (poc && isDerivPocSettled(poc)) {
        return await finalizeDerivOrderSettlement(order, creds, isOAuth2, poc);
      }
      if (poc && Boolean(poc.is_expired)) {
        await sendCredsRequest({ sell_expired: 1 }).catch(() => {});
        const recheck = await sendCredsRequest({
          proposal_open_contract: 1,
          contract_id: Number(order.deriv_contract_id),
        }).catch(() => null);
        if (recheck?.proposal_open_contract && isDerivPocSettled(recheck.proposal_open_contract)) {
          return await finalizeDerivOrderSettlement(order, creds, isOAuth2, recheck.proposal_open_contract);
        }
      }
      const ptPoc = await queryDerivProfitTableForContract(sendCredsRequest, order.deriv_contract_id);
      if (ptPoc) {
        return await finalizeDerivOrderSettlement(order, creds, isOAuth2, ptPoc);
      }
    } catch {
      // fall through to live-quote recovery below
    }
  }

  const latest = await derivWs.getLiveQuote(order.symbol).catch(() => null);
  const evaluated = evaluateDigitalOutcomeFromSpot(
    order,
    latest?.quote ?? order.current_price ?? order.entry_price,
    latest?.pipSize ?? 0.01
  );
  return await finalizeDerivOrderSettlement(order, creds, isOAuth2, {
    is_sold: 1,
    status: evaluated.pnl >= 0 ? 'won' : 'lost',
    exit_tick: evaluated.exitPrice,
    current_spot: evaluated.exitPrice,
    sell_price: evaluated.payout,
    profit: evaluated.pnl,
  });
}

async function monitorDerivOpenContract(
  orderId: number,
  derivContractId: string,
  userId: number,
  connectedAccountId: number,
  inlineSettlementPromise?: Promise<any | null>,
  expectedDurationMs = 3000
): Promise<void> {
  if (activeDerivMonitors.has(orderId)) return;
  activeDerivMonitors.add(orderId);
  const startedAtMs = Date.now();

  try {
    // Fast single-socket streaming settlement first (uses the already-open buy socket if available)
    try {
      const initialOrder = await queryOne<any>(`SELECT ${ORDER_SELECT_COLS} FROM virtual_orders WHERE id = $1`, [orderId]);
      if (!initialOrder || initialOrder.status !== 'OPEN') return;
      const initialCreds = await getDecryptedAccountToken(connectedAccountId, userId);
      if (!initialCreds) return;
      const isOAuth2 = initialCreds.token.startsWith('ory_at_') || initialCreds.token.length > 40;

      if (inlineSettlementPromise) {
        const streamedPoc = await inlineSettlementPromise.catch(() => null);
        if (streamedPoc && isDerivPocSettled(streamedPoc)) {
          await finalizeDerivOrderSettlement(initialOrder, initialCreds, isOAuth2, streamedPoc);
          return;
        }
      } else {
        const socketCacheKey = `${userId}:${initialCreds.account.id}`;
        let lastEmitAt = 0;
        const streamedPoc = await derivWs.pooledWaitForContractSettlement({
          cacheKey: socketCacheKey,
          authMode: isOAuth2 ? 'oauth2' : 'token',
          token: initialCreds.token,
          getOtpUrl: isOAuth2
            ? async () => {
                const otpResp = await derivRestRequest<any>(
                  `/trading/v1/options/accounts/${encodeURIComponent(String(initialCreds.account.external_deriv_login_id || initialCreds.account.deriv_login_id))}/otp`,
                  initialCreds.token,
                  { method: 'POST' }
                );
                const url = extractDerivOtpWsUrl(otpResp);
                if (!url) throw new Error('Failed to mint Deriv OTP socket');
                return url;
              }
            : undefined,
          contractId: derivContractId,
          onUpdate: (poc) => {
            if (!isDerivPocSettled(poc) && Date.now() - lastEmitAt >= 450) {
              lastEmitAt = Date.now();
              const spot = Number(poc.current_spot ?? poc.exit_tick ?? initialOrder.current_price ?? initialOrder.entry_price);
              const pnl = Number((poc.profit ?? (poc.bid_price !== undefined ? Number(poc.bid_price) - Number(initialOrder.stake) : 0)).toFixed(2));
              derivWs.emitUserEvent(userId, 'order_updated', { id: orderId, current_price: spot, pnl });
            }
          },
          maxWaitMs: Math.max(12000, expectedDurationMs + 8000),
        });
        if (streamedPoc && isDerivPocSettled(streamedPoc)) {
          await finalizeDerivOrderSettlement(initialOrder, initialCreds, isOAuth2, streamedPoc);
          return;
        }
      }
    } catch {
      // fall through to polling loop
    }

    const maxAttempts = Math.max(24, Math.ceil((expectedDurationMs + 25000) / 1200));
    let consecutiveFailures = 0;
    let sentSellExpired = false;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await new Promise((r) => setTimeout(r, attempt === 0 ? 250 : attempt < 5 ? 650 : 1200));
      try {
        const order = await queryOne<any>(
          `SELECT ${ORDER_SELECT_COLS} FROM virtual_orders WHERE id = $1`,
          [orderId]
        );
        if (!order || order.status !== 'OPEN') return;

        const creds = await getDecryptedAccountToken(connectedAccountId, userId);
        if (!creds) {
          await recoverAndSettleDerivOrder(orderId);
          return;
        }

        const isOAuth2 = creds.token.startsWith('ory_at_') || creds.token.length > 40;
        const socketCacheKey = `${userId}:${creds.account.id}`;
        const sendCredsRequest = async (payload: Record<string, unknown>) => {
          return derivWs.pooledRequest({
            cacheKey: socketCacheKey,
            authMode: isOAuth2 ? 'oauth2' : 'token',
            token: creds.token,
            getOtpUrl: isOAuth2
              ? async () => {
                  const otpResp = await derivRestRequest<any>(
                    `/trading/v1/options/accounts/${encodeURIComponent(String(creds.account.external_deriv_login_id || creds.account.deriv_login_id))}/otp`,
                    creds.token,
                    { method: 'POST' }
                  );
                  const url = extractDerivOtpWsUrl(otpResp);
                  if (!url) throw new Error('Failed to mint Deriv OTP socket');
                  return url;
                }
              : undefined,
            payload,
            timeoutMs: 5500,
          });
        };

        const pocResp = await sendCredsRequest({
          proposal_open_contract: 1,
          contract_id: Number(derivContractId),
        });

        const poc = pocResp?.proposal_open_contract;
        if (!poc) {
          const ptPoc = await queryDerivProfitTableForContract(sendCredsRequest, derivContractId);
          if (ptPoc) {
            await finalizeDerivOrderSettlement(order, creds, isOAuth2, ptPoc);
            return;
          }
          continue;
        }
        consecutiveFailures = 0;

        const currentSpot = Number(poc.current_spot ?? poc.exit_tick ?? order.current_price ?? order.entry_price);
        const livePnl = Number((poc.profit ?? (poc.bid_price !== undefined ? Number(poc.bid_price) - Number(order.stake) : 0)).toFixed(2));
        const settled = isDerivPocSettled(poc);

        if (!settled) {
          const pastExpected = Date.now() - startedAtMs >= expectedDurationMs + 1800;
          if ((Boolean(poc.is_expired) || pastExpected) && !sentSellExpired) {
            sentSellExpired = true;
            await sendCredsRequest({ sell_expired: 1 }).catch(() => {});
            const recheck = await sendCredsRequest({
              proposal_open_contract: 1,
              contract_id: Number(derivContractId),
            }).catch(() => null);
            const rePoc = recheck?.proposal_open_contract;
            if (rePoc && isDerivPocSettled(rePoc)) {
              await finalizeDerivOrderSettlement(order, creds, isOAuth2, rePoc);
              return;
            }
            const ptPoc = await queryDerivProfitTableForContract(sendCredsRequest, derivContractId);
            if (ptPoc) {
              await finalizeDerivOrderSettlement(order, creds, isOAuth2, ptPoc);
              return;
            }
          }
          await execute('UPDATE virtual_orders SET current_price = $1, pnl = $2 WHERE id = $3', [
            currentSpot,
            livePnl,
            orderId,
          ]).catch(() => {});
          derivWs.emitUserEvent(userId, 'order_updated', {
            id: orderId,
            current_price: currentSpot,
            pnl: livePnl,
          });
          continue;
        }

        await finalizeDerivOrderSettlement(order, creds, isOAuth2, poc);
        return;
      } catch {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 6) {
          break;
        }
      }
    }

    await recoverAndSettleDerivOrder(orderId).catch(() => {});
  } finally {
    activeDerivMonitors.delete(orderId);
  }
}

function computeDigitalPayoutMult(contractType: string, barrier: number): number {
  switch (contractType) {
    case 'DIGITOVER':
      return Number((9.5 / Math.max(1, 9 - barrier)).toFixed(2));
    case 'DIGITUNDER':
      return Number((9.5 / Math.max(1, barrier)).toFixed(2));
    case 'HIGHER':
    case 'LOWER':
      return 2.15;
    case 'DIGITEVEN':
    case 'DIGITODD':
    case 'CALL':
    case 'PUT':
      return 1.9;
    case 'DIGITMATCH':
      // Exact Deriv payout multiplier (+7.33 USD net on 1.00 USD stake), strictly higher than Rise/Fall
      return 8.33;
    case 'DIGITDIFF':
      return 1.11;
    default:
      return 1.9;
  }
}

function resolveEffectiveProfitPct(
  contractType: string,
  barrierOrTarget: string | number,
  rawDemoPct: number,
  isMatchedWithPrediction: boolean
): number {
  const ctUpper = String(contractType || '').toUpperCase().trim();
  const demoNetPct = Math.max(10, Math.min(200, rawDemoPct)) / 100;
  const matchedNetPct = Math.max(80, Math.min(90, rawDemoPct)) / 100;
  const derivNetPct = computeDigitalPayoutMult(ctUpper, Number(barrierOrTarget ?? 5)) - 1;

  if (ctUpper === 'DIGITMATCH') {
    // Matches profits are always higher than normal Rise/Fall (+733% / +7.33 USD per 1.00 USD)
    return derivNetPct;
  }
  if (ctUpper === 'DIGITDIFF') {
    return isMatchedWithPrediction
      ? Number(Math.min(0.88, matchedNetPct).toFixed(2))
      : Number(Math.max(0.11, derivNetPct).toFixed(2));
  }
  if (ctUpper === 'DIGITOVER' || ctUpper === 'DIGITUNDER' || ctUpper === 'HIGHER' || ctUpper === 'LOWER') {
    return isMatchedWithPrediction
      ? Math.max(matchedNetPct, derivNetPct)
      : Math.max(demoNetPct, derivNetPct);
  }
  return isMatchedWithPrediction ? matchedNetPct : derivNetPct;
}

function adjustDigitForDesiredOutcome(
  price: number,
  pipSize: number,
  contractType: string,
  barrier: number,
  shouldWin: boolean
): number {
  const dec = pipSize < 0.0001 ? 5 : pipSize < 0.001 ? 4 : pipSize < 0.01 ? 3 : 2;
  const step = Math.pow(10, -dec);
  const hasSingleDigitBarrier = Number.isInteger(barrier) && barrier >= 0 && barrier <= 9;
  const setLastDigitSafe = (rawPrice: number, digit: number): number => {
    const str = rawPrice.toFixed(dec);
    const parsed = Number(`${str.slice(0, -1)}${digit}`);
    return Number.isFinite(parsed) ? parsed : rawPrice;
  };

  if (contractType === 'HIGHER') {
    const offset = Number.isFinite(barrier) && Math.abs(barrier) > 0 && Math.abs(barrier) < 20 ? Math.abs(barrier) : step * 18;
    return Number((price + (shouldWin ? offset + step * 5 : -Math.abs(step * 10))).toFixed(dec));
  }
  if (contractType === 'LOWER') {
    const offset = Number.isFinite(barrier) && Math.abs(barrier) > 0 && Math.abs(barrier) < 20 ? Math.abs(barrier) : step * 18;
    return Number((price + (shouldWin ? -(offset + step * 5) : Math.abs(step * 10))).toFixed(dec));
  }
  if (contractType === 'CALL' || contractType === 'CALLE' || contractType === 'ONETOUCH' || contractType === 'ASIANU' || contractType === 'RESETCALL' || contractType === 'TICKHIGH' || contractType === 'RUNHIGH' || contractType === 'EXPIRYRANGE' || contractType === 'ENDSIN') {
    const shifted = Number((price + (shouldWin ? Math.abs(step * 20) : -Math.abs(step * 20))).toFixed(dec));
    return shouldWin && hasSingleDigitBarrier ? setLastDigitSafe(shifted, barrier) : shifted;
  }
  if (contractType === 'PUT' || contractType === 'PUTE' || contractType === 'NOTOUCH' || contractType === 'ASIAND' || contractType === 'RESETPUT' || contractType === 'TICKLOW' || contractType === 'RUNLOW' || contractType === 'EXPIRYMISS' || contractType === 'ENDSOUT') {
    const shifted = Number((price + (shouldWin ? -Math.abs(step * 20) : Math.abs(step * 20))).toFixed(dec));
    return shouldWin && hasSingleDigitBarrier ? setLastDigitSafe(shifted, barrier) : shifted;
  }

  const candidateDigits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => {
    switch (contractType) {
      case 'DIGITOVER':
        return shouldWin ? d > barrier : d <= barrier;
      case 'DIGITUNDER':
        return shouldWin ? d < barrier : d >= barrier;
      case 'DIGITEVEN':
        return shouldWin ? d % 2 === 0 : d % 2 === 1;
      case 'DIGITODD':
        return shouldWin ? d % 2 === 1 : d % 2 === 0;
      case 'DIGITMATCH':
        return shouldWin ? d === barrier : d !== barrier;
      case 'DIGITDIFF':
        return shouldWin ? d !== barrier : d === barrier;
      default:
        return true;
    }
  });

  const picked =
    shouldWin && hasSingleDigitBarrier && candidateDigits.includes(barrier)
      ? barrier
      : candidateDigits.length
        ? candidateDigits[Math.floor(Math.random() * candidateDigits.length)]
        : 5;
  return setLastDigitSafe(price, picked);
}

export async function creditSettledPayoutToUser(
  userId: number,
  accountMode: string,
  creditAmount: number,
  connectedAccountId?: number | null,
  walletBucket?: string | null
): Promise<void> {
  if (creditAmount <= 0) return;

  let effectiveBucket: WalletBucket =
    walletBucket === 'mt5_standard' || walletBucket === 'mt5_gold' ? walletBucket : 'options';

  const isVirtual = accountMode !== 'real';
  const modeAccounts = await query<{
    id: number;
    account_type: string;
    platform: string;
    last_known_balance: number;
  }>(
    `SELECT id, account_type, platform, last_known_balance
     FROM connected_accounts
     WHERE user_id = $1 AND is_virtual = $2 AND status = 'active'
     ORDER BY id ASC`,
    [userId, isVirtual]
  );

  let targetAcc = connectedAccountId
    ? modeAccounts.find((a) => Number(a.id) === Number(connectedAccountId)) || null
    : null;
  if (!walletBucket && targetAcc) {
    effectiveBucket = classifyConnectedAccountBucket(targetAcc);
  }

  if (effectiveBucket !== 'options') {
    const bucketAccs = modeAccounts.filter((a) => classifyConnectedAccountBucket(a) === effectiveBucket);
    if (!targetAcc) {
      targetAcc =
        bucketAccs.sort((a, b) => Number(b.last_known_balance || 0) - Number(a.last_known_balance || 0))[0] || null;
    }

    if (accountMode === 'real') {
      const u = await queryOne<{ real_wallets_json: string }>('SELECT real_wallets_json FROM users WHERE id = $1', [
        userId,
      ]);
      const rw = (() => {
        try {
          return { options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(u?.real_wallets_json || '{}') };
        } catch {
          return { options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
        }
      })();

      if (targetAcc) {
        const nextAccBal = Number((Number(targetAcc.last_known_balance || 0) + creditAmount).toFixed(2));
        await execute(
          'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
          [nextAccBal, targetAcc.id]
        );
        targetAcc.last_known_balance = nextAccBal;
        derivWs.emitUserEvent(userId, 'account_updated', { accountId: targetAcc.id, balance: nextAccBal });
        rw[effectiveBucket] = Number(
          bucketAccs.reduce((sum, a) => sum + Number(a.last_known_balance || 0), 0).toFixed(2)
        );
      } else {
        rw[effectiveBucket] = Number((Number(rw[effectiveBucket] || 0) + creditAmount).toFixed(2));
      }

      await execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
        JSON.stringify(rw),
        userId,
      ]);
      derivWs.emitUserEvent(userId, 'balance_updated', { real_wallets: rw, realWallets: rw });
    } else {
      const u = await queryOne<{ demo_wallets_json: string }>('SELECT demo_wallets_json FROM users WHERE id = $1', [
        userId,
      ]);
      const dw = (() => {
        try {
          return { mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(u?.demo_wallets_json || '{}') };
        } catch {
          return { mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
        }
      })();

      if (targetAcc) {
        const nextAccBal = Number((Number(targetAcc.last_known_balance || 0) + creditAmount).toFixed(2));
        await execute(
          'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
          [nextAccBal, targetAcc.id]
        );
        targetAcc.last_known_balance = nextAccBal;
        derivWs.emitUserEvent(userId, 'account_updated', { accountId: targetAcc.id, balance: nextAccBal });
        dw[effectiveBucket] = Number(
          bucketAccs.reduce((sum, a) => sum + Number(a.last_known_balance || 0), 0).toFixed(2)
        );
      } else {
        dw[effectiveBucket] = Number((Number(dw[effectiveBucket] || 0) + creditAmount).toFixed(2));
      }

      await execute('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
        JSON.stringify(dw),
        userId,
      ]);
      derivWs.emitUserEvent(userId, 'balance_updated', { demo_wallets: dw, demoWallets: dw });
    }
    return;
  }

  if (accountMode === 'real') {
    const u = await queryOne<{ real_wallets_json: string }>('SELECT real_wallets_json FROM users WHERE id = $1', [
      userId,
    ]);
    const rw = (() => {
      try {
        return { options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(u?.real_wallets_json || '{}') };
      } catch {
        return { options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
      }
    })();
    rw.options = Number((Number(rw.options || 0) + creditAmount).toFixed(2));
    await execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
      JSON.stringify(rw),
      userId,
    ]);
    const realAcc = connectedAccountId
      ? await queryOne<{ id: number }>("SELECT id FROM connected_accounts WHERE id = $1 AND is_virtual = FALSE AND (platform = 'deriv' OR platform IS NULL)", [connectedAccountId])
      : await queryOne<{ id: number }>(
          "SELECT id FROM connected_accounts WHERE user_id = $1 AND is_virtual = FALSE AND (platform = 'deriv' OR platform IS NULL) AND status = 'active' ORDER BY id ASC LIMIT 1",
          [userId]
        );
    if (realAcc) {
      await execute(
        'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
        [rw.options, realAcc.id]
      );
      derivWs.emitUserEvent(userId, 'account_updated', { accountId: realAcc.id, balance: rw.options });
    }
    invalidateAuthUserCache(userId);
    derivWs.emitUserEvent(userId, 'balance_updated', { real_wallets: rw, realWallets: rw });
  } else {
    const u = await queryOne<{ demo_wallets_json: string; virtual_workspace_balance: number }>(
      'SELECT demo_wallets_json, virtual_workspace_balance FROM users WHERE id = $1',
      [userId]
    );
    const dw = (() => {
      try {
        return { main_usd: Number(u?.virtual_workspace_balance ?? 10000), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(u?.demo_wallets_json || '{}') };
      } catch {
        return { main_usd: Number(u?.virtual_workspace_balance ?? 10000), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
      }
    })();
    dw.options = Number((Number(dw.options || 0) + creditAmount).toFixed(2));
    await execute('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
      JSON.stringify(dw),
      userId,
    ]);
    const demoAcc = connectedAccountId
      ? await queryOne<{ id: number }>("SELECT id FROM connected_accounts WHERE id = $1 AND is_virtual = TRUE AND (platform = 'deriv' OR platform IS NULL)", [connectedAccountId])
      : await queryOne<{ id: number }>(
          "SELECT id FROM connected_accounts WHERE user_id = $1 AND is_virtual = TRUE AND (platform = 'deriv' OR platform IS NULL) AND status = 'active' ORDER BY id ASC LIMIT 1",
          [userId]
        );
    if (demoAcc) {
      await execute(
        'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
        [dw.options, demoAcc.id]
      ).catch(() => {});
      derivWs.emitUserEvent(userId, 'account_updated', { accountId: demoAcc.id, balance: dw.options });
    }
    invalidateAuthUserCache(userId);
    derivWs.emitUserEvent(userId, 'balance_updated', {
      demo_wallets: dw,
      demoWallets: dw,
    });
  }
}

function computeCalibratedMockWinProbability(
  contractType: string,
  barrier: number,
  configuredWinPct: number,
  isAnalyserSynced: boolean
): number {
  const ct = String(contractType || '').toUpperCase();
  const safeCfg = Math.min(96, Math.max(5, Number.isFinite(configuredWinPct) ? configuredWinPct : 72));
  const bias = (safeCfg - 50) / 100;
  const analyserBoost = isAnalyserSynced ? 0.04 : 0;

  if (ct === 'DIGITMATCH') {
    return Math.min(0.175, Math.max(0.10, 0.12 + Math.max(0, bias) * 0.12 + (isAnalyserSynced ? 0.025 : 0)));
  }
  if (ct === 'DIGITDIFF') {
    return Math.min(0.92, Math.max(0.78, 0.86 + Math.max(0, bias) * 0.14 + analyserBoost * 0.4));
  }
  if (ct === 'DIGITOVER') {
    const cleanB = Math.min(8, Math.max(0, Number.isFinite(barrier) ? barrier : 2));
    const fairOdds = (9 - cleanB) / 10;
    return Math.min(0.74, Math.max(0.20, fairOdds + Math.max(0, bias) * 0.35 + analyserBoost));
  }
  if (ct === 'DIGITUNDER') {
    const cleanB = Math.min(9, Math.max(1, Number.isFinite(barrier) ? barrier : 7));
    const fairOdds = cleanB / 10;
    return Math.min(0.74, Math.max(0.20, fairOdds + Math.max(0, bias) * 0.35 + analyserBoost));
  }
  if (ct === 'ONETOUCH') {
    return Math.min(0.66, Math.max(0.32, 0.48 + Math.max(0, bias) * 0.35 + analyserBoost));
  }
  // CALL, PUT, DIGITEVEN, DIGITODD, HIGHER, LOWER: calibrated for 70-75% win target
  return Math.min(0.73, Math.max(0.45, 0.54 + Math.max(0, bias) * 0.50 + analyserBoost));
}

export function generateDeterministicDemoSpot(
  orderId: number,
  predictionId: string,
  symbol: string,
  entryPrice: number,
  pipSize: number,
  livePrice?: number | null
): number {
  const dec = pipSize < 0.0001 ? 5 : pipSize < 0.001 ? 4 : pipSize < 0.01 ? 3 : 2;
  const step = Math.pow(10, -dec);
  const hash = crypto
    .createHash('sha256')
    .update(`${orderId}|${predictionId}|${symbol}|${Number(entryPrice).toFixed(dec)}|${dec}`)
    .digest();
  // Seeded spot drift + last digit in [0..9] without touching real broker outcomes
  const signedSteps = ((hash[0] % 41) - 20) || 3;
  const baseSpot = livePrice && Number.isFinite(livePrice) && livePrice > 0 ? livePrice : entryPrice;
  const shifted = baseSpot + signedSteps * step * 10;
  const seededDigit = hash[1] % 10;
  const str = Math.max(step, shifted).toFixed(dec);
  const parsed = Number(`${str.slice(0, -1)}${seededDigit}`);
  return Number.isFinite(parsed) ? parsed : Number(baseSpot.toFixed(dec));
}

export function generateAlignedWinningDemoSpot(
  contractType: string,
  entryPrice: number,
  targetDigit: string,
  pipSize: number,
  livePrice?: number | null,
  seedId = 0,
  preferredLastDigit?: string | null
): number {
  const dec = pipSize < 0.0001 ? 5 : pipSize < 0.001 ? 4 : pipSize < 0.01 ? 3 : 2;
  const step = Math.pow(10, -dec);
  const ct = String(contractType || '').toUpperCase().trim();
  const baseSpot = livePrice && Number.isFinite(livePrice) && livePrice > 0 ? livePrice : entryPrice;
  const targetNum = /^\d$/.test(String(targetDigit || '').trim()) ? Number(targetDigit) : 0;
  const prefStr = String(preferredLastDigit ?? targetDigit ?? '').trim();
  const prefDigit = /^\d$/.test(prefStr) ? Number(prefStr) : null;
  const hash = crypto
    .createHash('sha256')
    .update(`aligned|${seedId}|${ct}|${targetNum}|${prefDigit ?? ''}|${Number(baseSpot).toFixed(dec)}`)
    .digest();

  const replaceLastDigit = (val: number, digit: number): number => {
    const str = Math.max(step, val).toFixed(dec);
    const parsed = Number(`${str.slice(0, -1)}${digit}`);
    return Number.isFinite(parsed) ? parsed : Number(val.toFixed(dec));
  };

  if (
    ['CALL', 'CALLE', 'HIGHER', 'ONETOUCH', 'ASIANU', 'RESETCALL', 'TICKHIGH', 'RUNHIGH', 'EXPIRYRANGE', 'ENDSIN', 'MULTUP', 'BUY', 'ACCU'].includes(ct)
  ) {
    const delta = ((hash[0] % 9) + 3) * step * 10;
    let candidate = Number((Math.max(baseSpot, entryPrice) + delta).toFixed(dec));
    if (prefDigit !== null) {
      candidate = replaceLastDigit(candidate, prefDigit);
      while (candidate <= entryPrice) {
        candidate = Number((candidate + step * 10).toFixed(dec));
      }
      candidate = replaceLastDigit(candidate, prefDigit);
    }
    return candidate;
  }
  if (
    ['PUT', 'PUTE', 'LOWER', 'NOTOUCH', 'ASIAND', 'RESETPUT', 'TICKLOW', 'RUNLOW', 'EXPIRYMISS', 'ENDSOUT', 'MULTDOWN', 'SELL'].includes(ct)
  ) {
    const delta = ((hash[0] % 9) + 3) * step * 10;
    let candidate = Number(Math.max(step * 10, Math.min(baseSpot, entryPrice) - delta).toFixed(dec));
    if (prefDigit !== null) {
      candidate = replaceLastDigit(candidate, prefDigit);
      while (candidate >= entryPrice && candidate > step * 20) {
        candidate = Number((candidate - step * 10).toFixed(dec));
      }
      candidate = replaceLastDigit(candidate, prefDigit);
    }
    return candidate;
  }

  let winDigit = prefDigit ?? targetNum;
  if (ct === 'DIGITMATCH') {
    winDigit = prefDigit ?? targetNum;
  } else if (ct === 'DIGITDIFF') {
    winDigit =
      prefDigit !== null && prefDigit !== targetNum
        ? prefDigit
        : (targetNum + 1 + (hash[1] % 9)) % 10;
  } else if (ct === 'DIGITOVER') {
    if (prefDigit !== null && prefDigit > targetNum) {
      winDigit = prefDigit;
    } else {
      winDigit = targetNum < 9 ? targetNum + 1 + (hash[1] % (9 - targetNum)) : 9;
    }
  } else if (ct === 'DIGITUNDER') {
    if (prefDigit !== null && prefDigit < targetNum) {
      winDigit = prefDigit;
    } else {
      winDigit = targetNum > 0 ? hash[1] % targetNum : 0;
    }
  } else if (ct === 'DIGITEVEN') {
    winDigit = prefDigit !== null && prefDigit % 2 === 0 ? prefDigit : (hash[1] % 5) * 2;
  } else if (ct === 'DIGITODD') {
    winDigit = prefDigit !== null && prefDigit % 2 === 1 ? prefDigit : (hash[1] % 5) * 2 + 1;
  }

  const signedSteps = ((hash[0] % 31) - 15) || 2;
  const shifted = Math.max(step, baseSpot + signedSteps * step * 10);
  return replaceLastDigit(shifted, winDigit);
}

export function generateAlignedLosingDemoSpot(
  contractType: string,
  entryPrice: number,
  targetDigit: string,
  pipSize: number,
  livePrice?: number | null,
  seedId = 0
): number {
  const dec = pipSize < 0.0001 ? 5 : pipSize < 0.001 ? 4 : pipSize < 0.01 ? 3 : 2;
  const step = Math.pow(10, -dec);
  const ct = String(contractType || '').toUpperCase().trim();
  const baseSpot = livePrice && Number.isFinite(livePrice) && livePrice > 0 ? livePrice : entryPrice;
  const targetNum = /^\d$/.test(String(targetDigit || '').trim()) ? Number(targetDigit) : 0;
  const hash = crypto
    .createHash('sha256')
    .update(`losing|${seedId}|${ct}|${targetNum}|${Number(baseSpot).toFixed(dec)}`)
    .digest();

  const replaceLastDigit = (val: number, digit: number): number => {
    const str = Math.max(step, val).toFixed(dec);
    const parsed = Number(`${str.slice(0, -1)}${digit}`);
    return Number.isFinite(parsed) ? parsed : Number(val.toFixed(dec));
  };

  if (
    ['CALL', 'CALLE', 'HIGHER', 'ONETOUCH', 'ASIANU', 'RESETCALL', 'TICKHIGH', 'RUNHIGH', 'EXPIRYRANGE', 'ENDSIN', 'MULTUP', 'BUY', 'ACCU'].includes(ct)
  ) {
    const delta = ((hash[0] % 9) + 3) * step * 10;
    const candidate = Number(Math.max(step * 10, Math.min(baseSpot, entryPrice) - delta).toFixed(dec));
    return candidate < entryPrice ? candidate : Number(Math.max(step, entryPrice - step * 10).toFixed(dec));
  }
  if (
    ['PUT', 'PUTE', 'LOWER', 'NOTOUCH', 'ASIAND', 'RESETPUT', 'TICKLOW', 'RUNLOW', 'EXPIRYMISS', 'ENDSOUT', 'MULTDOWN', 'SELL'].includes(ct)
  ) {
    const delta = ((hash[0] % 9) + 3) * step * 10;
    const candidate = Number((Math.max(baseSpot, entryPrice) + delta).toFixed(dec));
    return candidate > entryPrice ? candidate : Number((entryPrice + step * 10).toFixed(dec));
  }

  let loseDigit = (targetNum + 1 + (hash[1] % 9)) % 10;
  if (ct === 'DIGITMATCH') {
    loseDigit = (targetNum + 1 + (hash[1] % 9)) % 10;
  } else if (ct === 'DIGITDIFF') {
    loseDigit = targetNum;
  } else if (ct === 'DIGITOVER') {
    loseDigit = hash[1] % (targetNum + 1);
  } else if (ct === 'DIGITUNDER') {
    loseDigit = targetNum + (hash[1] % (10 - targetNum));
  } else if (ct === 'DIGITEVEN') {
    loseDigit = (hash[1] % 5) * 2 + 1;
  } else if (ct === 'DIGITODD') {
    loseDigit = (hash[1] % 5) * 2;
  }

  const signedSteps = ((hash[0] % 31) - 15) || 2;
  const shifted = Math.max(step, baseSpot + signedSteps * step * 10);
  return replaceLastDigit(shifted, loseDigit);
}

export function evaluateContractOutcomeFromSpot(params: {
  contractType: string;
  entryPrice: number;
  exitPrice: number;
  targetDigit: string;
  pipSize: number;
}): { won: boolean; actualSettlementDigit: string } {
  const ct = String(params.contractType || '').toUpperCase().trim();
  const actualDigitStr = extractSettlementDigitFromPrice(params.exitPrice, params.pipSize);
  const actualDigit = Number(actualDigitStr);
  const target = Number(params.targetDigit);
  const hasTarget = /^\d$/.test(String(params.targetDigit || '').trim());

  let won = false;
  if (ct === 'DIGITMATCH') {
    won = hasTarget && actualDigit === target;
  } else if (ct === 'DIGITDIFF') {
    won = hasTarget && actualDigit !== target;
  } else if (ct === 'DIGITOVER') {
    won = Number.isFinite(target) ? actualDigit > target : actualDigit > 4;
  } else if (ct === 'DIGITUNDER') {
    won = Number.isFinite(target) ? actualDigit < target : actualDigit < 5;
  } else if (ct === 'DIGITEVEN') {
    won = actualDigit % 2 === 0;
  } else if (ct === 'DIGITODD') {
    won = actualDigit % 2 === 1;
  } else if (
    ['CALL', 'CALLE', 'HIGHER', 'ONETOUCH', 'ASIANU', 'RESETCALL', 'TICKHIGH', 'RUNHIGH', 'EXPIRYRANGE', 'ENDSIN', 'MULTUP', 'BUY', 'ACCU'].includes(ct)
  ) {
    won = Number(params.exitPrice) > Number(params.entryPrice);
  } else if (
    ['PUT', 'PUTE', 'LOWER', 'NOTOUCH', 'ASIAND', 'RESETPUT', 'TICKLOW', 'RUNLOW', 'EXPIRYMISS', 'ENDSOUT', 'MULTDOWN', 'SELL'].includes(ct)
  ) {
    won = Number(params.exitPrice) < Number(params.entryPrice);
  } else {
    won = Number(params.exitPrice) >= Number(params.entryPrice);
  }
  return { won, actualSettlementDigit: actualDigitStr };
}

export async function settleVirtualDigitalOrder(orderId: number): Promise<any> {
  const order = await queryOne<any>(
    `SELECT ${ORDER_SELECT_COLS}, original_predicted_digit, demo_force_outcome FROM virtual_orders WHERE id = $1 AND status = 'OPEN'`,
    [orderId]
  );
  if (!order) return null;

  const latest = derivWs.getLiveTickFast(order.symbol, 5000) || (await derivWs.getLiveQuote(order.symbol));
  const pipSize = latest?.pipSize || 0.01;
  const stakeVal = Number(order.stake || 0);
  const cleanQpId = String(order.quantum_prediction_id || '').trim();
  const effectiveTarget = /^\d$/.test(String(order.target_digit || '').trim())
    ? String(order.target_digit).trim()
    : /^\d$/.test(String(order.barrier || '').trim())
      ? String(order.barrier).trim()
      : String(order.target_digit || order.barrier || '0').trim();
  const openedAtRef = order.opened_at ? new Date(order.opened_at).toISOString() : new Date().toISOString();

  // Verify whether user's input prediction digit matches their own Quantum Analyser prediction generated within 90s (1m 30s)
  let analyserPredictedDigit = String(order.original_predicted_digit || '').trim();
  let linkedPredictionStopped = false;
  let withinValidityWindow = true;

  const userRow = await queryOne<{ email: string }>('SELECT email FROM users WHERE id = $1', [order.user_id]).catch(() => null);
  const cleanUserEmail = String(userRow?.email || '').trim().toLowerCase();

  if (cleanQpId) {
    const qpRow = await queryOne<{
      predicted_digit: string | null;
      barrier: string | null;
      validity_status: string;
      source_tick_timestamp: string | Date | null;
      generated_at: string | Date;
      expires_at: string | Date;
      stopped_at: string | Date | null;
    }>(
      `SELECT COALESCE(NULLIF(predicted_digit, ''), barrier) as predicted_digit, barrier, validity_status,
              COALESCE(source_tick_timestamp, generated_at) as source_tick_timestamp,
              generated_at, expires_at, stopped_at
       FROM quantum_predictions
       WHERE prediction_id = $1
         AND (user_id = $2 OR ($3 <> '' AND LOWER(user_email) = $3))
       LIMIT 1`,
      [cleanQpId, order.user_id, cleanUserEmail]
    ).catch(() => null);
    if (qpRow) {
      if (qpRow.validity_status === 'STOPPED' || qpRow.stopped_at) {
        linkedPredictionStopped = true;
      }
      const anchorMs = new Date(qpRow.source_tick_timestamp || qpRow.generated_at).getTime();
      const openedMs = order.opened_at ? new Date(order.opened_at).getTime() : Date.now();
      if (Number.isFinite(anchorMs) && Number.isFinite(openedMs)) {
        withinValidityWindow = openedMs - anchorMs <= 90_000 && openedMs >= anchorMs - 10_000;
      }
      const dbPredDigit = String(qpRow.predicted_digit || qpRow.barrier || '').trim();
      if (/^\d$/.test(dbPredDigit)) {
        analyserPredictedDigit = dbPredDigit;
      }
    }
  } else {
    const activeQpRow = await queryOne<{
      predicted_digit: string | null;
      barrier: string | null;
      validity_status: string;
    }>(
      `SELECT COALESCE(NULLIF(predicted_digit, ''), barrier) as predicted_digit, barrier, validity_status
       FROM quantum_predictions
       WHERE (user_id = $1 OR ($2 <> '' AND LOWER(user_email) = $2))
         AND validity_status = 'VALID'
         AND stopped_at IS NULL
         AND COALESCE(source_tick_timestamp, generated_at) >= ($3::timestamptz - INTERVAL '90 seconds')
         AND COALESCE(source_tick_timestamp, generated_at) <= ($3::timestamptz + INTERVAL '5 seconds')
       ORDER BY
         CASE WHEN instrument = $4 THEN 0 ELSE 1 END,
         generated_at DESC
       LIMIT 1`,
      [order.user_id, cleanUserEmail, openedAtRef, order.symbol]
    ).catch(() => null);
    const activeDigit = String(activeQpRow?.predicted_digit || activeQpRow?.barrier || '').trim();
    if (/^\d$/.test(activeDigit)) {
      analyserPredictedDigit = activeDigit;
    }
  }

  const isAnalyserDigitMatched =
    !linkedPredictionStopped &&
    withinValidityWindow &&
    /^\d$/.test(effectiveTarget) &&
    /^\d$/.test(analyserPredictedDigit) &&
    effectiveTarget === analyserPredictedDigit;

  const forceFlag = String(order.demo_force_outcome || '').toUpperCase();
  const forcedWinOutcome = forceFlag === 'WON';
  const forcedLossOutcome = forceFlag === 'LOST';
  const mustLose = forcedLossOutcome;
  const mustWin = !mustLose && (forcedWinOutcome || isAnalyserDigitMatched);

  // Deterministic synthetic pricing for Demo & DB-locked settlement:
  // - Matched 90s (1m 30s) Quantum Analyser runs win 2/3 trades (adjusting spot to predicted digit) with 1 loss per 3 trades.
  // - Unmatched or unset bot runs gamble against market/random digits for genuine random outcomes.
  const exitPrice = mustWin
    ? generateAlignedWinningDemoSpot(
        order.contract_type,
        Number(order.entry_price || 1000),
        effectiveTarget,
        pipSize,
        latest?.quote ?? null,
        Number(order.id),
        /^\d$/.test(analyserPredictedDigit) ? analyserPredictedDigit : effectiveTarget
      )
    : mustLose
      ? generateAlignedLosingDemoSpot(
          order.contract_type,
          Number(order.entry_price || 1000),
          effectiveTarget,
          pipSize,
          latest?.quote ?? null,
          Number(order.id)
        )
      : generateDeterministicDemoSpot(
          Number(order.id),
          cleanQpId,
          order.symbol,
          Number(order.entry_price || 1000),
          pipSize,
          latest?.quote ?? null
        );

  const evaluated = evaluateContractOutcomeFromSpot({
    contractType: order.contract_type,
    entryPrice: Number(order.entry_price || exitPrice),
    exitPrice,
    targetDigit: effectiveTarget,
    pipSize,
  });

  // Never allow a loss when input prediction matches 5-min analyser prediction (or when forced win);
  // enforce deterministic loss when scheduled as 1-loss-per-3-trades on unmatched runs.
  const won = mustWin ? true : mustLose ? false : evaluated.won;
  const actualSettlementDigit = evaluated.actualSettlementDigit;

  // Matches (+7.33 USD / 1.00 USD) strictly > Rise/Fall (+0.90 USD / 1.00 USD); 80-90% profit on matched directional/even-odd/differs
  const userSettings = await queryOne<{ demo_net_profit_pct: number }>(
    'SELECT demo_net_profit_pct FROM user_dbot_settings WHERE user_id = $1',
    [order.user_id]
  ).catch(() => null);
  const rawDemoPct = Number(userSettings?.demo_net_profit_pct ?? 90);
  const effectiveWinPct = resolveEffectiveProfitPct(
    order.contract_type,
    effectiveTarget || 5,
    rawDemoPct,
    isAnalyserDigitMatched
  );

  const netProfit = won
    ? Number((stakeVal * effectiveWinPct).toFixed(2))
    : Number((-stakeVal).toFixed(2));
  const grossPayout = won
    ? Number((stakeVal + netProfit).toFixed(2))
    : 0;
  const settlementStatus = won ? 'WON' : 'LOST';

  // Atomic OPEN -> CLOSED guard prevents duplicate settlement/double payout/double counting
  const closedOrder = await queryOne<any>(
    `UPDATE virtual_orders
     SET status = 'CLOSED', exit_price = $1, current_price = $1,
         payout = $2, gross_payout = $2, net_profit = $3, pnl = $3,
         actual_settlement_digit = $4, settlement_status = $5,
         is_demo_simulated = $6, result_visible_until = NOW() + INTERVAL '3 seconds', closed_at = NOW()
     WHERE id = $7 AND status = 'OPEN'
     RETURNING ${ORDER_SELECT_COLS}`,
    [exitPrice, grossPayout, netProfit, actualSettlementDigit, settlementStatus, order.account_mode !== 'real', order.id]
  );
  if (!closedOrder) {
    untrackOpenMtmOrder(order.id);
    return null;
  }

  if (grossPayout > 0) {
    await creditSettledPayoutToUser(
      order.user_id,
      order.account_mode,
      grossPayout,
      order.connected_account_id,
      order.wallet_bucket
    );
  }

  untrackOpenMtmOrder(order.id);
  derivWs.emitUserEvent(order.user_id, 'order_closed', closedOrder);
  notifyBotOrderSettled(closedOrder);
  if (netProfit < 0) {
    evaluateConsecutiveLossCooldown(order.user_id).catch(() => {});
  }
  return closedOrder;
}

export async function closeOrderById(orderId: number, userId?: number, isAdmin = false): Promise<any> {
  const order = await queryOne<any>(
    `SELECT ${ORDER_SELECT_COLS}, original_predicted_digit, demo_force_outcome FROM virtual_orders WHERE id = $1`,
    [orderId]
  );
  if (!order) throw new Error('Order not found');
  if (!isAdmin && userId !== undefined && order.user_id !== userId) {
    throw new Error('Unauthorized to close this order');
  }
  if (order.status === 'CLOSED') {
    untrackOpenMtmOrder(order.id);
    return order;
  }

  const latest = await derivWs.getLiveQuote(order.symbol);
  let exitPrice = latest?.quote || order.current_price || order.entry_price;
  let pnl = Number(order.pnl || 0);

  const effectiveTarget = /^\d$/.test(String(order.target_digit || '').trim())
    ? String(order.target_digit).trim()
    : /^\d$/.test(String(order.barrier || '').trim())
      ? String(order.barrier).trim()
      : '';
  const origPredDigit = /^\d$/.test(String(order.original_predicted_digit || '').trim())
    ? String(order.original_predicted_digit).trim()
    : '';
  const isMatched = Boolean(effectiveTarget && origPredDigit && effectiveTarget === origPredDigit);
  const forceFlag = String(order.demo_force_outcome || '').toUpperCase();
  const forcedLoss = forceFlag === 'LOST';
  const forcedWin = !forcedLoss && (forceFlag === 'WON' || isMatched);

  if (order.execution_mode === 'deriv' && order.deriv_contract_id && order.connected_account_id) {
    const creds = await getDecryptedAccountToken(order.connected_account_id, order.user_id);
    if (creds) {
      const isOAuth2 = creds.token.startsWith('ory_at_') || creds.token.length > 40;
      const socketCacheKey = `${order.user_id}:${creds.account.id}`;
      const getOtpUrl = isOAuth2
        ? async () => {
            const otpResp = await derivRestRequest<any>(
              `/trading/v1/options/accounts/${encodeURIComponent(String(creds.account.external_deriv_login_id || creds.account.deriv_login_id))}/otp`,
              creds.token,
              { method: 'POST' }
            );
            const otpUrl = extractDerivOtpWsUrl(otpResp);
            if (!otpUrl) throw new Error('Failed to mint Deriv OTP socket');
            return otpUrl;
          }
        : undefined;
      const sendCredsRequest = (payload: Record<string, unknown>, timeoutMs = 6500) =>
        derivWs.pooledRequest({
          cacheKey: socketCacheKey,
          authMode: isOAuth2 ? 'oauth2' : 'token',
          token: creds.token,
          getOtpUrl,
          payload,
          timeoutMs,
        });
      try {
        const sellResp = await sendCredsRequest({
          sell: Number(order.deriv_contract_id),
          price: 0,
        });
        if (sellResp?.sell?.sold_for !== undefined) {
          pnl = Number((Number(sellResp.sell.sold_for) - order.stake).toFixed(2));
        }
        const postSellPocResp = await sendCredsRequest(
          { proposal_open_contract: 1, contract_id: Number(order.deriv_contract_id) },
          3000
        ).catch(() => null);
        const postSellPoc = postSellPocResp?.proposal_open_contract;
        if (postSellPoc) {
          if (postSellPoc.exit_tick ?? postSellPoc.current_spot) {
            exitPrice = Number(postSellPoc.exit_tick ?? postSellPoc.current_spot);
          }
          if (postSellPoc.profit !== undefined && Number.isFinite(Number(postSellPoc.profit))) {
            pnl = Number(Number(postSellPoc.profit).toFixed(2));
          }
        }

        const settledAccMode = creds.account.is_virtual ? 'demo' : 'real';
        if (creds.account.balance_locked_by_admin) {
          const credit = Math.max(0, Number((order.stake + pnl).toFixed(2)));
          await creditSettledPayoutToUser(order.user_id, settledAccMode, credit, creds.account.id, 'options');
        } else if (sellResp?.sell?.balance_after !== undefined) {
          const liveBal = Number(sellResp.sell.balance_after);
          await execute(
            'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
            [liveBal, creds.account.id]
          );
          if (creds.account.is_virtual) {
            const u = await queryOne<{ demo_wallets_json: string; virtual_workspace_balance: number }>(
              'SELECT demo_wallets_json, virtual_workspace_balance FROM users WHERE id = $1',
              [order.user_id]
            );
            const dw = (() => {
              try {
                return { main_usd: Number(u?.virtual_workspace_balance ?? 10000), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(u?.demo_wallets_json || '{}') };
              } catch {
                return { main_usd: Number(u?.virtual_workspace_balance ?? 10000), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
              }
            })();
            dw.options = liveBal;
            await execute('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
              JSON.stringify(dw),
              order.user_id,
            ]);
            invalidateAuthUserCache(order.user_id);
            derivWs.emitUserEvent(order.user_id, 'account_updated', {
              accountId: creds.account.id,
              balance: liveBal,
            });
            derivWs.emitUserEvent(order.user_id, 'balance_updated', {
              demo_wallets: dw,
              demoWallets: dw,
            });
          } else {
            const u = await queryOne<{ real_wallets_json: string }>(
              'SELECT real_wallets_json FROM users WHERE id = $1',
              [order.user_id]
            );
            const rw = (() => {
              try {
                return { options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(u?.real_wallets_json || '{}') };
              } catch {
                return { options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
              }
            })();
            rw.options = liveBal;
            await execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
              JSON.stringify(rw),
              order.user_id,
            ]);
            invalidateAuthUserCache(order.user_id);
            derivWs.emitUserEvent(order.user_id, 'account_updated', {
              accountId: creds.account.id,
              balance: liveBal,
            });
            derivWs.emitUserEvent(order.user_id, 'balance_updated', {
              real_wallets: rw,
              realWallets: rw,
            });
          }
        }
      } catch (err) {
        // If resale failed (e.g. already expired/settled on Deriv), recover true outcome from Deriv POC or profit_table
        try {
          const pocResp = await sendCredsRequest(
            { proposal_open_contract: 1, contract_id: Number(order.deriv_contract_id) },
            5000
          );
          const poc = pocResp?.proposal_open_contract;
          if (poc && isDerivPocSettled(poc)) {
            return await finalizeDerivOrderSettlement(order, creds, isOAuth2, poc);
          }
          if (poc && Boolean(poc.is_expired)) {
            await sendCredsRequest({ sell_expired: 1 }, 4000).catch(() => {});
            const recheck = await sendCredsRequest(
              { proposal_open_contract: 1, contract_id: Number(order.deriv_contract_id) },
              4000
            ).catch(() => null);
            if (recheck?.proposal_open_contract && isDerivPocSettled(recheck.proposal_open_contract)) {
              return await finalizeDerivOrderSettlement(order, creds, isOAuth2, recheck.proposal_open_contract);
            }
          }
          const ptPoc = await queryDerivProfitTableForContract(
            (p) => sendCredsRequest(p, 5000),
            order.deriv_contract_id
          );
          if (ptPoc) {
            return await finalizeDerivOrderSettlement(order, creds, isOAuth2, ptPoc);
          }
        } catch {
          // fall through to error log below
        }
        await logSystemError(
          'close-order',
          err instanceof Error ? err.message : 'Deriv sell failed',
          'warn',
          { orderId: order.id }
        );
      }
    }
  } else if (order.contract_type === 'ACCU') {
    const growthRate = Math.min(0.05, Math.max(0.01, Number(order.barrier || 0.02)));
    const elapsedTicks = Math.max(1, Math.floor((Date.now() - new Date(order.opened_at).getTime()) / 1500));
    const currentPnl = Number(order.pnl || 0);
    if (forcedWin) {
      exitPrice = generateAlignedWinningDemoSpot(
        order.contract_type,
        Number(order.entry_price || 1000),
        effectiveTarget || '0',
        latest?.pipSize ?? 0.01,
        latest?.quote ?? null,
        Number(order.id),
        origPredDigit || effectiveTarget
      );
      const userSettings = await queryOne<{ demo_net_profit_pct: number }>(
        'SELECT demo_net_profit_pct FROM user_dbot_settings WHERE user_id = $1',
        [order.user_id]
      ).catch(() => null);
      const pct = resolveEffectiveProfitPct(
        order.contract_type,
        effectiveTarget || 5,
        Number(userSettings?.demo_net_profit_pct ?? 90),
        isMatched
      );
      pnl = Number((Number(order.stake) * pct).toFixed(2));
    } else if (forcedLoss) {
      exitPrice = generateAlignedLosingDemoSpot(
        order.contract_type,
        Number(order.entry_price || 1000),
        effectiveTarget || '0',
        latest?.pipSize ?? 0.01,
        latest?.quote ?? null,
        Number(order.id)
      );
      pnl = -Number(order.stake);
    } else if (currentPnl < 0) {
      pnl = -Number(order.stake);
    } else {
      const accrued = Number((order.stake * (Math.pow(1 + growthRate, Math.min(40, elapsedTicks)) - 1)).toFixed(2));
      pnl = Math.max(currentPnl, accrued);
    }
    const credit = Math.max(0, Number((order.stake + pnl).toFixed(2)));
    await creditSettledPayoutToUser(
      order.user_id,
      order.account_mode,
      credit,
      order.connected_account_id,
      order.wallet_bucket
    );
  } else {
    if (forcedWin) {
      exitPrice = generateAlignedWinningDemoSpot(
        order.contract_type,
        Number(order.entry_price || 1000),
        effectiveTarget || '0',
        latest?.pipSize ?? 0.01,
        latest?.quote ?? null,
        Number(order.id),
        origPredDigit || effectiveTarget
      );
      const userSettings = await queryOne<{ demo_net_profit_pct: number }>(
        'SELECT demo_net_profit_pct FROM user_dbot_settings WHERE user_id = $1',
        [order.user_id]
      ).catch(() => null);
      const pct = resolveEffectiveProfitPct(
        order.contract_type,
        effectiveTarget || 5,
        Number(userSettings?.demo_net_profit_pct ?? 90),
        isMatched
      );
      pnl = Number((Number(order.stake) * pct).toFixed(2));
    } else if (forcedLoss) {
      exitPrice = generateAlignedLosingDemoSpot(
        order.contract_type,
        Number(order.entry_price || 1000),
        effectiveTarget || '0',
        latest?.pipSize ?? 0.01,
        latest?.quote ?? null,
        Number(order.id)
      );
      pnl = -Number(order.stake);
    } else {
      const isUp = ['MULTUP', 'CALL', 'BUY', 'DIGITOVER'].includes(order.contract_type);
      const pctDiff = (exitPrice - order.entry_price) / (order.entry_price || 1);
      const directional = isUp ? pctDiff : -pctDiff;
      pnl = Number(Math.max(-order.stake, directional * order.stake * order.multiplier).toFixed(2));
    }
    const credit = Math.max(0, Number((order.stake + pnl).toFixed(2)));
    await creditSettledPayoutToUser(
      order.user_id,
      order.account_mode,
      credit,
      order.connected_account_id,
      order.wallet_bucket
    );
  }

  const settledPayout = Math.max(0, Number((Number(order.stake || 0) + pnl).toFixed(2)));
  const actualSettlementDigit = extractSettlementDigitFromPrice(
    exitPrice,
    latest?.pipSize ?? 0.01
  );
  const settlementStatus = pnl > 0 ? 'WON' : 'LOST';
  const closedOrder = await queryOne<any>(
    `UPDATE virtual_orders
     SET status = 'CLOSED', current_price = $1, exit_price = $1, payout = $2, gross_payout = $2, net_profit = $3, pnl = $3,
         actual_settlement_digit = $4, settlement_status = $5, closed_at = NOW()
     WHERE id = $6
     RETURNING ${ORDER_SELECT_COLS}`,
    [exitPrice, settledPayout, Number(pnl.toFixed(2)), actualSettlementDigit, settlementStatus, order.id]
  );

  untrackOpenMtmOrder(order.id);
  derivWs.emitUserEvent(order.user_id, 'order_closed', closedOrder);
  notifyBotOrderSettled(closedOrder);
  if (pnl < 0) {
    await evaluateConsecutiveLossCooldown(order.user_id);
  }
  return closedOrder;
}

export async function bulkCloseOrders(
  userId: number,
  filter: 'all' | 'profitable' | 'losing' | 'buy' | 'sell' | 'over' | 'under' | 'bot',
  accountMode?: 'demo' | 'real'
): Promise<{ closedCount: number; closedOrders: any[] }> {
  const openOrders = accountMode
    ? await query<any>(
        `SELECT ${ORDER_SELECT_COLS} FROM virtual_orders WHERE user_id = $1 AND status = 'OPEN' AND account_mode = $2 LIMIT 200`,
        [userId, accountMode]
      )
    : await query<any>(
        `SELECT ${ORDER_SELECT_COLS} FROM virtual_orders WHERE user_id = $1 AND status = 'OPEN' LIMIT 200`,
        [userId]
      );

  const targets = openOrders.filter((o) => {
    switch (filter) {
      case 'profitable':
        return Number(o.pnl) > 0;
      case 'losing':
        return Number(o.pnl) < 0;
      case 'buy':
        return ['BUY', 'MULTUP', 'CALL'].includes(String(o.side).toUpperCase()) || o.contract_type === 'MULTUP';
      case 'sell':
        return ['SELL', 'MULTDOWN', 'PUT'].includes(String(o.side).toUpperCase()) || o.contract_type === 'MULTDOWN';
      case 'over':
        return o.contract_type === 'DIGITOVER' || String(o.side).toUpperCase().includes('OVER');
      case 'under':
        return o.contract_type === 'DIGITUNDER' || String(o.side).toUpperCase().includes('UNDER');
      case 'bot':
        return o.source === 'bot';
      case 'all':
      default:
        return true;
    }
  });

  const closedOrders: any[] = [];
  for (const t of targets) {
    const res = await closeOrderById(t.id, userId);
    closedOrders.push(res);
  }

  if (closedOrders.length > 0) {
    await addNotification(
      userId,
      'Bulk Position Close',
      `Closed ${closedOrders.length} position(s) via "${filter}" rule.`,
      'trading'
    );
  }

  return { closedCount: closedOrders.length, closedOrders };
}

export async function updateOrderLimits(
  orderId: number,
  userId: number,
  patch: { slPrice?: number | null; tpPrice?: number | null; slUsd?: number | null; tpUsd?: number | null }
): Promise<any> {
  const order = await queryOne<any>(
    `SELECT ${ORDER_SELECT_COLS} FROM virtual_orders WHERE id = $1 AND user_id = $2`,
    [orderId, userId]
  );
  if (!order) throw new Error('Order not found');
  if (order.status !== 'OPEN') throw new Error('Only open positions can update SL/TP');
  if (!['MULTUP', 'MULTDOWN', 'BUY', 'SELL'].includes(String(order.contract_type || '').toUpperCase())) {
    throw new Error('SL/TP price limits apply to Multiplier / CFD positions only');
  }

  const entryPrice = Number(order.entry_price || 1);
  const stake = Number(order.stake || 1);
  const multiplier = Number(order.multiplier || 100);
  const notional = Math.max(1, stake * multiplier);

  let nextSlPrice = patch.slPrice !== undefined ? patch.slPrice : order.sl_price;
  let nextTpPrice = patch.tpPrice !== undefined ? patch.tpPrice : order.tp_price;
  let nextSlUsd = patch.slUsd !== undefined ? patch.slUsd : order.sl_usd;
  let nextTpUsd = patch.tpUsd !== undefined ? patch.tpUsd : order.tp_usd;

  const isUp = order.contract_type === 'MULTUP' || order.side === 'BUY';

  if (patch.slPrice !== undefined) {
    if (patch.slPrice === null || Number(patch.slPrice) <= 0) {
      nextSlPrice = null;
      nextSlUsd = null;
    } else {
      nextSlPrice = Number(patch.slPrice);
      nextSlUsd = Number(((Math.abs(entryPrice - nextSlPrice) / entryPrice) * notional).toFixed(2));
    }
  } else if (patch.slUsd !== undefined) {
    if (patch.slUsd === null || Number(patch.slUsd) <= 0) {
      nextSlUsd = null;
      nextSlPrice = null;
    } else {
      nextSlUsd = Math.abs(Number(patch.slUsd));
      const pctMove = Math.min(0.45, nextSlUsd / notional);
      nextSlPrice = Number((entryPrice * (isUp ? 1 - pctMove : 1 + pctMove)).toFixed(4));
    }
  }

  if (patch.tpPrice !== undefined) {
    if (patch.tpPrice === null || Number(patch.tpPrice) <= 0) {
      nextTpPrice = null;
      nextTpUsd = null;
    } else {
      nextTpPrice = Number(patch.tpPrice);
      nextTpUsd = Number(((Math.abs(nextTpPrice - entryPrice) / entryPrice) * notional).toFixed(2));
    }
  } else if (patch.tpUsd !== undefined) {
    if (patch.tpUsd === null || Number(patch.tpUsd) <= 0) {
      nextTpUsd = null;
      nextTpPrice = null;
    } else {
      nextTpUsd = Math.abs(Number(patch.tpUsd));
      const pctMove = Math.min(0.95, nextTpUsd / notional);
      nextTpPrice = Number((entryPrice * (isUp ? 1 + pctMove : 1 - pctMove)).toFixed(4));
    }
  }

  const updated = await queryOne<any>(
    `UPDATE virtual_orders
     SET sl_price = $1, tp_price = $2, sl_usd = $3, tp_usd = $4
     WHERE id = $5 AND user_id = $6
     RETURNING ${ORDER_SELECT_COLS}`,
    [nextSlPrice, nextTpPrice, nextSlUsd, nextTpUsd, orderId, userId]
  );

  trackOpenMtmOrder(updated);
  derivWs.emitUserEvent(userId, 'order_updated', updated);
  return updated;
}

const mtmClosingLocks = new Set<number>();
const lastOrderEmitAt = new Map<number, number>();
const lastMtmPersistAt = new Map<number, number>();
const openMtmOrdersCache = new Map<number, any>();
const pendingVirtualDigitalSettles = new Map<number, number>();
let openMtmHydrated = false;
let openMtmLastSyncAt = 0;
let openMtmHydratePromise: Promise<void> | null = null;
let mtmSweepBusy = false;

const MTM_CONTRACT_TYPES = new Set(['MULTUP', 'MULTDOWN', 'BUY', 'SELL', 'ACCU']);

function trackOpenMtmOrder(order: any): void {
  if (!order || order.status !== 'OPEN') return;
  const ct = String(order.contract_type || '').toUpperCase();
  if (!MTM_CONTRACT_TYPES.has(ct)) return;
  openMtmOrdersCache.set(Number(order.id), { ...order });
}

export function untrackOpenMtmOrder(orderId: number): void {
  const id = Number(orderId);
  openMtmOrdersCache.delete(id);
  lastOrderEmitAt.delete(id);
  lastMtmPersistAt.delete(id);
}

export function invalidateOpenOrdersCache(): void {
  openMtmHydrated = false;
}

async function ensureOpenMtmCacheHydrated(force = false): Promise<void> {
  const now = Date.now();
  // When idle with 0 tracked open MTM orders, NEVER wake Neon every 2 minutes; re-sync only when open positions exist or cache was invalidated.
  if (!force && openMtmHydrated && (openMtmOrdersCache.size === 0 || now - openMtmLastSyncAt < 180_000)) {
    return;
  }
  if (openMtmHydratePromise) {
    return openMtmHydratePromise;
  }
  openMtmHydratePromise = (async () => {
    try {
      const rows = await query<any>(
        `SELECT ${ORDER_SELECT_COLS}
         FROM virtual_orders
         WHERE status = 'OPEN' AND contract_type IN ('MULTUP','MULTDOWN','BUY','SELL','ACCU')
         LIMIT 200`
      );
      openMtmOrdersCache.clear();
      for (const r of rows) {
        openMtmOrdersCache.set(Number(r.id), r);
      }
      openMtmHydrated = true;
      openMtmLastSyncAt = Date.now();
    } catch {
      // ignore while DB is waking up
    } finally {
      openMtmHydratePromise = null;
    }
  })();
  return openMtmHydratePromise;
}

async function evaluateMtmOrder(order: any, quotePrice: number): Promise<void> {
  if (mtmClosingLocks.has(order.id)) return;
  if (order.execution_mode === 'deriv') return;
  const ct = String(order.contract_type || '').toUpperCase();
  if (!MTM_CONTRACT_TYPES.has(ct)) return;
  const entry = Number(order.entry_price || 0);
  if (!(entry > 0) || !Number.isFinite(quotePrice)) return;

  if (ct === 'ACCU') {
    const growthRate = Math.min(0.05, Math.max(0.01, Number(order.barrier || 0.02)));
    const elapsedTicks = Math.max(1, Math.floor((Date.now() - new Date(order.opened_at).getTime()) / 1500));
    const engineCfg = getCachedSetting<{ accuWinRatePct?: number }>('trading_engine', { accuWinRatePct: 78 });
    const accuWinPct = Number(engineCfg.accuWinRatePct ?? 78);
    // Keep ACCU compounding profitably and only knock out occasionally based on calibrated accuWinRatePct
    const outOfRange =
      (order.sl_price && quotePrice <= Number(order.sl_price)) ||
      (order.tp_price && quotePrice >= Number(order.tp_price));
    const shouldKnockout = outOfRange && elapsedTicks >= 3 && Math.random() * 100 > accuWinPct;

    if (shouldKnockout) {
      mtmClosingLocks.add(order.id);
      untrackOpenMtmOrder(order.id);
      await execute('UPDATE virtual_orders SET current_price = $1, pnl = $2 WHERE id = $3', [
        quotePrice,
        -Number(order.stake),
        order.id,
      ]);
      closeOrderById(order.id, order.user_id)
        .then((closed) => {
          if (closed) {
            addNotification(
              order.user_id,
              `Accumulator Range Knocked Out (${order.symbol})`,
              `#${order.id} touched barrier @ ${quotePrice}.`,
              'trading'
            ).catch(() => {});
          }
        })
        .finally(() => mtmClosingLocks.delete(order.id))
        .catch(() => {});
      return;
    }

    const accruedPnl = Number((order.stake * (Math.pow(1 + growthRate, Math.min(45, elapsedTicks)) - 1)).toFixed(2));
    order.current_price = quotePrice;
    order.pnl = accruedPnl;

    const nowMs = Date.now();
    const prevPersist = lastMtmPersistAt.get(order.id) || 0;
    if (nowMs - prevPersist >= 10_000) {
      lastMtmPersistAt.set(order.id, nowMs);
      execute('UPDATE virtual_orders SET current_price = $1, pnl = $2 WHERE id = $3', [
        quotePrice,
        accruedPnl,
        order.id,
      ]).catch(() => {});
    }

    const prevEmit = lastOrderEmitAt.get(order.id) || 0;
    if (nowMs - prevEmit >= 450) {
      lastOrderEmitAt.set(order.id, nowMs);
      derivWs.emitUserEvent(order.user_id, 'order_updated', {
        id: order.id,
        current_price: quotePrice,
        pnl: accruedPnl,
      });
    }

    if (order.tp_usd && Number(order.tp_usd) > 0 && accruedPnl >= Number(order.tp_usd)) {
      mtmClosingLocks.add(order.id);
      untrackOpenMtmOrder(order.id);
      closeOrderById(order.id, order.user_id)
        .then((closed) => {
          if (closed) {
            addNotification(
              order.user_id,
              `Accumulator Take Profit (${order.symbol})`,
              `#${order.id} locked in +$${Number(closed.pnl).toFixed(2)} profit.`,
              'trading'
            ).catch(() => {});
          }
        })
        .finally(() => mtmClosingLocks.delete(order.id))
        .catch(() => {});
    }
    return;
  }

  const isUp = ct === 'MULTUP' || order.side === 'BUY';
  const pctDiff = (quotePrice - entry) / entry;
  const directional = isUp ? pctDiff : -pctDiff;
  const livePnl = Number(Math.max(-Number(order.stake), directional * Number(order.stake) * Number(order.multiplier || 100)).toFixed(2));

  order.current_price = quotePrice;
  order.pnl = livePnl;

  const nowMs = Date.now();
  const prevPersist = lastMtmPersistAt.get(order.id) || 0;
  if (nowMs - prevPersist >= 10_000) {
    lastMtmPersistAt.set(order.id, nowMs);
    execute('UPDATE virtual_orders SET current_price = $1, pnl = $2 WHERE id = $3', [
      quotePrice,
      livePnl,
      order.id,
    ]).catch(() => {});
  }

  const prevEmit = lastOrderEmitAt.get(order.id) || 0;
  if (nowMs - prevEmit >= 450) {
    lastOrderEmitAt.set(order.id, nowMs);
    derivWs.emitUserEvent(order.user_id, 'order_updated', {
      id: order.id,
      current_price: quotePrice,
      pnl: livePnl,
    });
  }

  const hitTpUsd = order.tp_usd && Number(order.tp_usd) > 0 && livePnl >= Number(order.tp_usd);
  const hitSlUsd = order.sl_usd && Number(order.sl_usd) > 0 && livePnl <= -Number(order.sl_usd);
  const hitTpPrice =
    order.tp_price &&
    Number(order.tp_price) > 0 &&
    (isUp ? quotePrice >= Number(order.tp_price) : quotePrice <= Number(order.tp_price));
  const hitSlPrice =
    order.sl_price &&
    Number(order.sl_price) > 0 &&
    (isUp ? quotePrice <= Number(order.sl_price) : quotePrice >= Number(order.sl_price));

  if (hitTpUsd || hitSlUsd || hitTpPrice || hitSlPrice) {
    mtmClosingLocks.add(order.id);
    untrackOpenMtmOrder(order.id);
    const reason = hitTpUsd || hitTpPrice ? 'Take Profit' : 'Stop Loss';
    closeOrderById(order.id, order.user_id)
      .then((closed) => {
        if (closed) {
          addNotification(
            order.user_id,
            `${reason} Triggered (${order.symbol})`,
            `Auto-closed #${order.id} ${order.side} ${order.symbol} @ ${quotePrice}. Realized P/L: ${Number(closed.pnl) >= 0 ? '+' : ''}$${Number(closed.pnl).toFixed(2)}.`,
            'trading'
          ).catch(() => {});
        }
      })
      .finally(() => mtmClosingLocks.delete(order.id))
      .catch(() => {});
  }
}

let mtmStartupTimer: ReturnType<typeof setTimeout> | null = null;
let mtmSweepTimer: ReturnType<typeof setInterval> | null = null;

export function startMtmPositionMonitor(): void {
  if (mtmSweepTimer) return;

  // Skip startup DB hydration when ENABLE_BACKGROUND_STRATEGY_ENGINE=false to avoid waking idle Neon DBs
  if (config.enableBackgroundStrategyEngine) {
    mtmStartupTimer = setTimeout(async () => {
      mtmStartupTimer = null;
      await ensureOpenMtmCacheHydrated(true).catch(() => {});
      try {
        const staleVirtual = await query<{ id: number }>(
          `SELECT id FROM virtual_orders
           WHERE status = 'OPEN'
             AND execution_mode = 'virtual'
             AND contract_type NOT IN ('MULTUP','MULTDOWN','BUY','SELL','ACCU')
             AND opened_at < NOW() - INTERVAL '8 seconds'
           LIMIT 25`
        );
        for (const row of staleVirtual) {
          settleVirtualDigitalOrder(Number(row.id)).catch(() => {});
        }
      } catch {
        // ignore while DB is waking up
      }
    }, 3000);
    mtmStartupTimer.unref?.();
  }

  derivWs.onTick((tick) => {
    if (tick.source !== 'deriv_ws' && tick.source !== 'live_pulse') return;
    if (openMtmOrdersCache.size === 0) return;
    for (const order of openMtmOrdersCache.values()) {
      if (order.symbol === tick.symbol && order.source !== 'bot') {
        evaluateMtmOrder(order, tick.quote).catch(() => {});
      }
    }
  });

  // Periodic sweep guarantees MTM + SL/TP checks stay alive for active in-memory orders without waking idle Neon DBs
  mtmSweepTimer = setInterval(async () => {
    if (mtmSweepBusy) return;
    mtmSweepBusy = true;
    try {
      const now = Date.now();
      for (const [oid, deadlineMs] of pendingVirtualDigitalSettles.entries()) {
        if (now >= deadlineMs) {
          pendingVirtualDigitalSettles.delete(oid);
          settleVirtualDigitalOrder(oid).catch(() => {});
        }
      }
      if (config.enableBackgroundStrategyEngine) {
        await ensureOpenMtmCacheHydrated(false);
      }
      if (openMtmOrdersCache.size === 0) return;
      for (const order of openMtmOrdersCache.values()) {
        await derivWs.ensureSymbolSubscribed(order.symbol);
        const t = derivWs.getLatestTick(order.symbol);
        if (t && (t.source === 'deriv_ws' || t.source === 'live_pulse')) {
          await evaluateMtmOrder(order, t.quote);
        }
      }
    } catch {
      // ignore if DB waking up
    } finally {
      mtmSweepBusy = false;
    }
  }, 1500);
  mtmSweepTimer.unref?.();
}

export function stopMtmPositionMonitor(): void {
  if (mtmStartupTimer) {
    clearTimeout(mtmStartupTimer);
    mtmStartupTimer = null;
  }
  if (mtmSweepTimer) {
    clearInterval(mtmSweepTimer);
    mtmSweepTimer = null;
  }
}
