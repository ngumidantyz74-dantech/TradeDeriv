import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { withTransaction, query, queryOne } from './db.ts';
import { derivWs } from './deriv-client.ts';
import { getMetat5Config } from './metat5-security.ts';

export type AccountMode = 'real' | 'demo';
export type CfdBucket = 'mt5_standard' | 'mt5_gold';
export type OrderSide = 'BUY' | 'SELL';
export type PendingOrderType = 'BUY_LIMIT' | 'SELL_LIMIT' | 'BUY_STOP' | 'SELL_STOP';

export interface Metat5AccountSummary {
  accountUid: string;
  userId: number;
  accountMode: AccountMode;
  bucket: CfdBucket;
  currency: string;
  leverage: number;
  balance: number;
  equity: number;
  usedMargin: number;
  positionMargin: number;
  pendingOrderMargin: number;
  freeMargin: number;
  availableToWithdraw: number;
  marginLevel: number | null;
  floatingPnl: number;
  realizedPnl: number;
  totalFees: number;
  openPositionsCount: number;
  pendingOrdersCount: number;
  status: string;
}

const VALID_SYMBOL_RE = /^[A-Za-z0-9_./-]{2,24}$/;
const MIN_VOLUME = 0.01;
const MAX_VOLUME = 1000;

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function round6(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(6));
}

function makeUid(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

export function normalizeAccountMode(raw: unknown): AccountMode {
  return String(raw || 'real').toLowerCase() === 'demo' ? 'demo' : 'real';
}

export function normalizeBucket(raw: unknown): CfdBucket {
  const s = String(raw || 'mt5_standard').toLowerCase();
  return s === 'mt5_gold' || s.includes('gold') || s.includes('swap') || s.includes('ctrader')
    ? 'mt5_gold'
    : 'mt5_standard';
}

export function getContractSizeForSymbol(symbol: string): number {
  const s = symbol.toUpperCase();
  if (s.includes('XAU') || s.includes('GOLD')) return 100;
  if (s.includes('XAG') || s.includes('SILVER')) return 5000;
  if (/^(?:FRX)?[A-Z]{6}$/.test(s) && !s.includes('BTC') && !s.includes('ETH') && !s.includes('SOL')) {
    return 100000;
  }
  return 1;
}

export function getDefaultLeverage(bucket: CfdBucket): number {
  return bucket === 'mt5_gold' ? 500 : 1000;
}

export function resolvePublicMarketPrice(symbol: string, explicitPrice?: unknown): number {
  const live = derivWs.getLatestTick(symbol);
  if (live && Number.isFinite(live.quote) && live.quote > 0) {
    return round6(live.quote);
  }
  const num = Number(explicitPrice);
  if (Number.isFinite(num) && num > 0) {
    return round6(num);
  }
  return 0;
}

export function computeRequiredMargin(params: {
  volume: number;
  price: number;
  contractSize: number;
  leverage: number;
}): number {
  const notional = params.volume * params.contractSize * params.price;
  if (!Number.isFinite(notional) || notional <= 0 || params.leverage <= 0) return 0;
  return round2(notional / params.leverage);
}

export function computeFloatingPnl(params: {
  side: OrderSide;
  volume: number;
  entryPrice: number;
  currentPrice: number;
  contractSize: number;
}): number {
  const diff = params.side === 'BUY' ? params.currentPrice - params.entryPrice : params.entryPrice - params.currentPrice;
  return round2(diff * params.volume * params.contractSize);
}

export function computeTradeFee(params: {
  volume: number;
  price: number;
  contractSize: number;
  feeBps?: number;
}): number {
  const bps = params.feeBps ?? getMetat5Config().feeBps;
  if (bps <= 0) return 0;
  const notional = params.volume * params.contractSize * params.price;
  return round2(notional * (bps / 10000));
}

function validateSlTp(side: OrderSide, refPrice: number, slPrice: number | null, tpPrice: number | null): string | null {
  if (slPrice !== null) {
    if (!Number.isFinite(slPrice) || slPrice <= 0) return 'Stop Loss must be a positive price.';
    if (side === 'BUY' && slPrice >= refPrice) return 'For BUY orders, Stop Loss must be below entry price.';
    if (side === 'SELL' && slPrice <= refPrice) return 'For SELL orders, Stop Loss must be above entry price.';
  }
  if (tpPrice !== null) {
    if (!Number.isFinite(tpPrice) || tpPrice <= 0) return 'Take Profit must be a positive price.';
    if (side === 'BUY' && tpPrice <= refPrice) return 'For BUY orders, Take Profit must be above entry price.';
    if (side === 'SELL' && tpPrice >= refPrice) return 'For SELL orders, Take Profit must be below entry price.';
  }
  return null;
}

function parseJsonSafe(raw: string | null | undefined): Record<string, any> {
  try {
    return JSON.parse(raw || '{}') || {};
  } catch {
    return {};
  }
}

async function readAuthoritativeCfdWalletBalance(
  client: PoolClient,
  userId: number,
  mode: AccountMode,
  bucket: CfdBucket
): Promise<number> {
  const userRes = await client.query<{ real_wallets_json: string | null; demo_wallets_json: string | null }>(
    'SELECT real_wallets_json, demo_wallets_json FROM users WHERE id = $1',
    [userId]
  );
  const userRow = userRes.rows[0];
  if (!userRow) throw new Error('User not found');

  const wallets = parseJsonSafe(mode === 'real' ? userRow.real_wallets_json : userRow.demo_wallets_json);
  const walletBucketVal = round2(Math.max(0, Number(wallets[bucket] ?? 0)));

  const accRes = await client.query<{ account_type: string | null; platform: string | null; last_known_balance: number }>(
    `SELECT account_type, platform, last_known_balance
     FROM connected_accounts
     WHERE user_id = $1 AND is_virtual = $2 AND status = 'active'`,
    [userId, mode === 'demo']
  );

  const bucketSum = round2(
    accRes.rows
      .filter((a) => {
        const s = `${a.platform || ''} ${a.account_type || ''}`.toLowerCase();
        const isGold = s.includes('gold') || s.includes('swap') || s.includes('ctrader');
        const isCfd = isGold || s.includes('mt5') || s.includes('cfd') || s.includes('standard') || s.includes('zero') || s.includes('fin');
        if (!isCfd) return false;
        return bucket === 'mt5_gold' ? isGold : !isGold;
      })
      .reduce((sum, a) => sum + Math.max(0, Number(a.last_known_balance || 0)), 0)
  );

  return bucketSum > 0 ? bucketSum : walletBucketVal;
}

async function appendLedgerEntry(
  client: PoolClient,
  params: {
    idempotencyKey: string;
    userId: number;
    accountId: number;
    accountMode: AccountMode;
    bucket: CfdBucket;
    entryType:
      | 'ALLOCATION_IN'
      | 'ALLOCATION_OUT'
      | 'MARGIN_RESERVE'
      | 'MARGIN_RELEASE'
      | 'TRADE_FEE'
      | 'REALIZED_PNL'
      | 'SWAP'
      | 'RECONCILIATION';
    direction: 'CREDIT' | 'DEBIT';
    amount: number;
    currency: string;
    balanceBefore: number;
    balanceAfter: number;
    reservedBefore: number;
    reservedAfter: number;
    referenceId: string;
    positionUid?: string | null;
    orderUid?: string | null;
    actor?: string;
    metadata?: Record<string, unknown>;
  }
): Promise<{ inserted: boolean; entry: any }> {
  const res = await client.query(
    `INSERT INTO metat5_financial_ledger (
      entry_uid, idempotency_key, user_id, account_id, account_mode, bucket,
      entry_type, direction, amount, currency,
      balance_before, balance_after, reserved_before, reserved_after,
      reference_id, position_uid, order_uid, actor, metadata_json
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING *`,
    [
      makeUid('LDG'),
      params.idempotencyKey,
      params.userId,
      params.accountId,
      params.accountMode,
      params.bucket,
      params.entryType,
      params.direction,
      round2(Math.max(0, params.amount)),
      params.currency || 'USD',
      round2(params.balanceBefore),
      round2(params.balanceAfter),
      round2(params.reservedBefore),
      round2(params.reservedAfter),
      params.referenceId,
      params.positionUid ?? null,
      params.orderUid ?? null,
      params.actor || 'metat5',
      JSON.stringify(params.metadata || {}),
    ]
  );

  if (res.rows[0]) {
    return { inserted: true, entry: res.rows[0] };
  }
  const existing = await client.query('SELECT * FROM metat5_financial_ledger WHERE idempotency_key = $1', [
    params.idempotencyKey,
  ]);
  return { inserted: false, entry: existing.rows[0] || null };
}

/**
 * Retrieves or initializes the user's broker-authoritative METAT5 account for (mode, bucket).
 * IMPORTANT: Never injects demo capital or overwrites existing CFD balances.
 */
export async function getOrEnsureMetat5AccountInTx(
  client: PoolClient,
  userId: number,
  accountMode: AccountMode,
  bucket: CfdBucket
): Promise<any> {
  const existing = await client.query(
    `SELECT * FROM metat5_accounts
     WHERE user_id = $1 AND account_mode = $2 AND bucket = $3
     FOR UPDATE`,
    [userId, accountMode, bucket]
  );
  if (existing.rows[0]) {
    return existing.rows[0];
  }

  // Pull ONLY the user's actual TRADE DERIV CFD wallet allocation (zero synthetic capital!)
  const actualBalance = await readAuthoritativeCfdWalletBalance(client, userId, accountMode, bucket);
  const uidPrefix = accountMode === 'real' ? (bucket === 'mt5_gold' ? 'MT5RG' : 'MT5RS') : bucket === 'mt5_gold' ? 'MT5DG' : 'MT5DS';
  const accountUid = makeUid(uidPrefix);
  const leverage = getDefaultLeverage(bucket);

  const inserted = await client.query(
    `INSERT INTO metat5_accounts (
      account_uid, user_id, account_mode, bucket, currency, leverage,
      allocated_balance, reserved_margin, realized_pnl, total_fees, status
    ) VALUES ($1,$2,$3,$4,'USD',$5,$6,0,0,0,'active')
    ON CONFLICT (user_id, account_mode, bucket) DO UPDATE SET updated_at = NOW()
    RETURNING *`,
    [accountUid, userId, accountMode, bucket, leverage, actualBalance]
  );
  const acc = inserted.rows[0];

  await appendLedgerEntry(client, {
    idempotencyKey: `init:${userId}:${accountMode}:${bucket}`,
    userId,
    accountId: acc.id,
    accountMode,
    bucket,
    entryType: 'RECONCILIATION',
    direction: 'CREDIT',
    amount: actualBalance,
    currency: acc.currency || 'USD',
    balanceBefore: 0,
    balanceAfter: actualBalance,
    reservedBefore: 0,
    reservedAfter: 0,
    referenceId: `INIT-${acc.account_uid}`,
    actor: 'tradederiv_broker',
    metadata: { reason: 'Initial link from authoritative TRADE DERIV CFD wallet' },
  });

  return acc;
}

export async function buildAccountSummaryInTx(client: PoolClient, acc: any): Promise<Metat5AccountSummary> {
  const posRes = await client.query<any>(
    `SELECT * FROM metat5_positions WHERE account_id = $1 AND status = 'OPEN'`,
    [acc.id]
  );
  const ordRes = await client.query<any>(
    `SELECT margin_reserved FROM metat5_orders WHERE account_id = $1 AND status = 'PENDING'`,
    [acc.id]
  );

  let floatingPnl = 0;
  let positionMargin = 0;
  for (const p of posRes.rows) {
    const livePrice = resolvePublicMarketPrice(p.symbol, p.current_price) || Number(p.entry_price);
    const pnl = computeFloatingPnl({
      side: p.side as OrderSide,
      volume: Number(p.volume_open),
      entryPrice: Number(p.entry_price),
      currentPrice: livePrice,
      contractSize: Number(p.contract_size),
    });
    floatingPnl += pnl;
    positionMargin += Number(p.margin_reserved);
  }
  const pendingOrderMargin = ordRes.rows.reduce((s, o) => s + Number(o.margin_reserved || 0), 0);
  const usedMargin = round2(positionMargin + pendingOrderMargin);
  const balance = round2(Number(acc.allocated_balance));
  floatingPnl = round2(floatingPnl);
  const equity = round2(balance + floatingPnl);
  const freeMargin = round2(equity - usedMargin);
  const availableToWithdraw = round2(Math.max(0, Math.min(balance, equity) - usedMargin));
  const marginLevel = usedMargin > 0 ? round2((equity / usedMargin) * 100) : null;

  return {
    accountUid: acc.account_uid,
    userId: Number(acc.user_id),
    accountMode: acc.account_mode,
    bucket: acc.bucket,
    currency: acc.currency || 'USD',
    leverage: Number(acc.leverage),
    balance,
    equity,
    usedMargin,
    positionMargin: round2(positionMargin),
    pendingOrderMargin: round2(pendingOrderMargin),
    freeMargin,
    availableToWithdraw,
    marginLevel,
    floatingPnl,
    realizedPnl: round2(Number(acc.realized_pnl || 0)),
    totalFees: round2(Number(acc.total_fees || 0)),
    openPositionsCount: posRes.rows.length,
    pendingOrdersCount: ordRes.rows.length,
    status: acc.status,
  };
}

/**
 * Called atomically inside TRADE DERIV's POST /api/cashier/transfer transaction when moving funds INTO a CFD bucket.
 */
export async function syncAllocationInTx(
  client: PoolClient,
  params: {
    userId: number;
    mode: AccountMode;
    bucket: CfdBucket;
    amount: number;
    currency: string;
    referenceId: string;
    idempotencyKey: string;
    actor?: string;
    targetTotalBalance?: number;
  }
): Promise<{ ok: boolean; duplicate: boolean; account: Metat5AccountSummary }> {
  const amt = round2(params.amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new Error('Allocation amount must be positive.');
  }

  const acc = await getOrEnsureMetat5AccountInTx(client, params.userId, params.mode, params.bucket);
  const dupCheck = await client.query('SELECT id FROM metat5_financial_ledger WHERE idempotency_key = $1', [
    params.idempotencyKey,
  ]);
  if (dupCheck.rows[0]) {
    return { ok: true, duplicate: true, account: await buildAccountSummaryInTx(client, acc) };
  }

  const balanceBefore = round2(Number(acc.allocated_balance));
  const reserved = round2(Number(acc.reserved_margin));
  const balanceAfter = round2(balanceBefore + amt);

  const updated = await client.query(
    'UPDATE metat5_accounts SET allocated_balance = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
    [balanceAfter, acc.id]
  );

  await appendLedgerEntry(client, {
    idempotencyKey: params.idempotencyKey,
    userId: params.userId,
    accountId: acc.id,
    accountMode: params.mode,
    bucket: params.bucket,
    entryType: 'ALLOCATION_IN',
    direction: 'CREDIT',
    amount: amt,
    currency: params.currency || 'USD',
    balanceBefore,
    balanceAfter,
    reservedBefore: reserved,
    reservedAfter: reserved,
    referenceId: params.referenceId,
    actor: params.actor || 'cashier_transfer',
    metadata: { source: 'tradederiv_cfd_wallet' },
  });

  return { ok: true, duplicate: false, account: await buildAccountSummaryInTx(client, updated.rows[0]) };
}

/**
 * Called atomically inside TRADE DERIV's POST /api/cashier/transfer transaction when moving funds OUT of a CFD bucket.
 * Blocks withdrawal of funds committed to active positions or pending orders.
 */
export async function verifyAndDebitAllocationInTx(
  client: PoolClient,
  params: {
    userId: number;
    mode: AccountMode;
    bucket: CfdBucket;
    amount: number;
    currency: string;
    referenceId: string;
    idempotencyKey: string;
    actor?: string;
  }
): Promise<{ ok: boolean; duplicate?: boolean; error?: string; account?: Metat5AccountSummary }> {
  const amt = round2(params.amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    return { ok: false, error: 'Withdrawal amount must be positive.' };
  }

  const acc = await getOrEnsureMetat5AccountInTx(client, params.userId, params.mode, params.bucket);
  const dupCheck = await client.query('SELECT id FROM metat5_financial_ledger WHERE idempotency_key = $1', [
    params.idempotencyKey,
  ]);
  if (dupCheck.rows[0]) {
    return { ok: true, duplicate: true, account: await buildAccountSummaryInTx(client, acc) };
  }

  const summary = await buildAccountSummaryInTx(client, acc);
  if (summary.usedMargin > 0 && amt > summary.availableToWithdraw + 1e-6) {
    return {
      ok: false,
      error: `Cannot withdraw $${amt.toFixed(2)}: $${summary.usedMargin.toFixed(2)} is committed to active positions/pending orders ($${summary.availableToWithdraw.toFixed(2)} available to withdraw).`,
      account: summary,
    };
  }
  if (amt > summary.balance + 1e-6) {
    return {
      ok: false,
      error: `Insufficient ${params.mode.toUpperCase()} CFD allocation ($${summary.balance.toFixed(2)} available).`,
      account: summary,
    };
  }

  const balanceBefore = summary.balance;
  const balanceAfter = round2(Math.max(0, balanceBefore - amt));
  const reserved = summary.usedMargin;

  const updated = await client.query(
    'UPDATE metat5_accounts SET allocated_balance = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
    [balanceAfter, acc.id]
  );

  await appendLedgerEntry(client, {
    idempotencyKey: params.idempotencyKey,
    userId: params.userId,
    accountId: acc.id,
    accountMode: params.mode,
    bucket: params.bucket,
    entryType: 'ALLOCATION_OUT',
    direction: 'DEBIT',
    amount: amt,
    currency: params.currency || 'USD',
    balanceBefore,
    balanceAfter,
    reservedBefore: reserved,
    reservedAfter: reserved,
    referenceId: params.referenceId,
    actor: params.actor || 'cashier_transfer',
    metadata: { destination: 'tradederiv_wallet' },
  });

  return { ok: true, duplicate: false, account: await buildAccountSummaryInTx(client, updated.rows[0]) };
}

export async function getMetat5AccountSummary(
  userId: number,
  mode: AccountMode,
  bucket: CfdBucket
): Promise<Metat5AccountSummary> {
  return withTransaction(async (client) => {
    const acc = await getOrEnsureMetat5AccountInTx(client, userId, mode, bucket);
    return buildAccountSummaryInTx(client, acc);
  });
}

export async function openMetat5Position(params: {
  userId: number;
  accountMode: AccountMode;
  bucket: CfdBucket;
  symbol: string;
  side: OrderSide;
  volume: number;
  entryPrice?: number;
  slPrice?: number | null;
  tpPrice?: number | null;
  externalRef?: string;
}): Promise<{ position: any; account: Metat5AccountSummary; duplicate: boolean }> {
  const symbol = String(params.symbol || '').trim().toUpperCase();
  if (!VALID_SYMBOL_RE.test(symbol)) throw new Error('Invalid trading symbol.');
  const side: OrderSide = String(params.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const volume = Number(params.volume);
  if (!Number.isFinite(volume) || volume < MIN_VOLUME || volume > MAX_VOLUME) {
    throw new Error(`Volume must be between ${MIN_VOLUME} and ${MAX_VOLUME} lots.`);
  }
  const externalRef = params.externalRef ? String(params.externalRef).trim().slice(0, 120) : makeUid('REF');
  const price = resolvePublicMarketPrice(symbol, params.entryPrice);
  if (price <= 0) {
    throw new Error('Live public market price unavailable for this symbol.');
  }

  const slPrice = params.slPrice !== undefined && params.slPrice !== null ? round6(Number(params.slPrice)) : null;
  const tpPrice = params.tpPrice !== undefined && params.tpPrice !== null ? round6(Number(params.tpPrice)) : null;
  const slTpErr = validateSlTp(side, price, slPrice, tpPrice);
  if (slTpErr) throw new Error(slTpErr);

  return withTransaction(async (client) => {
    const dupPos = await client.query('SELECT * FROM metat5_positions WHERE external_ref = $1', [externalRef]);
    if (dupPos.rows[0]) {
      if (Number(dupPos.rows[0].user_id) !== params.userId) {
        throw new Error('Reference conflict with another account.');
      }
      const acc = await getOrEnsureMetat5AccountInTx(client, params.userId, params.accountMode, params.bucket);
      return { position: dupPos.rows[0], account: await buildAccountSummaryInTx(client, acc), duplicate: true };
    }

    const acc = await getOrEnsureMetat5AccountInTx(client, params.userId, params.accountMode, params.bucket);
    if (acc.status !== 'active') throw new Error(`CFD account is ${acc.status}.`);

    const contractSize = getContractSizeForSymbol(symbol);
    const leverage = Number(acc.leverage);
    const requiredMargin = computeRequiredMargin({ volume, price, contractSize, leverage });
    const fee = computeTradeFee({ volume, price, contractSize });
    const summaryBefore = await buildAccountSummaryInTx(client, acc);

    if (summaryBefore.freeMargin + 1e-6 < requiredMargin + fee) {
      throw new Error(
        `Insufficient free margin: need $${(requiredMargin + fee).toFixed(2)} (margin $${requiredMargin.toFixed(2)} + fee $${fee.toFixed(2)}), available $${summaryBefore.freeMargin.toFixed(2)}.`
      );
    }

    const positionUid = makeUid('POS');
    const balanceBefore = round2(Number(acc.allocated_balance));
    const balanceAfter = round2(balanceBefore - fee);
    const reservedBefore = summaryBefore.usedMargin;
    const reservedAfter = round2(reservedBefore + requiredMargin);

    const insertedPos = await client.query(
      `INSERT INTO metat5_positions (
        position_uid, account_id, user_id, account_mode, bucket, symbol, side,
        volume_initial, volume_open, contract_size, leverage, entry_price, current_price,
        margin_reserved, sl_price, tp_price, floating_pnl, realized_pnl, fees_total, status, external_ref
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11,$11,$12,$13,$14,0,0,$15,'OPEN',$16)
      RETURNING *`,
      [
        positionUid,
        acc.id,
        params.userId,
        params.accountMode,
        params.bucket,
        symbol,
        side,
        volume,
        contractSize,
        leverage,
        price,
        requiredMargin,
        slPrice,
        tpPrice,
        fee,
        externalRef,
      ]
    );

    const updatedAcc = await client.query(
      `UPDATE metat5_accounts
       SET allocated_balance = $1,
           reserved_margin = $2,
           total_fees = total_fees + $3,
           updated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [balanceAfter, reservedAfter, fee, acc.id]
    );

    await appendLedgerEntry(client, {
      idempotencyKey: `pos-open-margin:${externalRef}`,
      userId: params.userId,
      accountId: acc.id,
      accountMode: params.accountMode,
      bucket: params.bucket,
      entryType: 'MARGIN_RESERVE',
      direction: 'DEBIT',
      amount: requiredMargin,
      currency: acc.currency || 'USD',
      balanceBefore,
      balanceAfter: balanceBefore,
      reservedBefore,
      reservedAfter,
      referenceId: externalRef,
      positionUid,
      metadata: { symbol, side, volume, price, leverage, contractSize },
    });

    if (fee > 0) {
      await appendLedgerEntry(client, {
        idempotencyKey: `pos-open-fee:${externalRef}`,
        userId: params.userId,
        accountId: acc.id,
        accountMode: params.accountMode,
        bucket: params.bucket,
        entryType: 'TRADE_FEE',
        direction: 'DEBIT',
        amount: fee,
        currency: acc.currency || 'USD',
        balanceBefore,
        balanceAfter,
        reservedBefore: reservedAfter,
        reservedAfter,
        referenceId: externalRef,
        positionUid,
        metadata: { symbol, side, volume, price },
      });
    }

    return {
      position: insertedPos.rows[0],
      account: await buildAccountSummaryInTx(client, updatedAcc.rows[0]),
      duplicate: false,
    };
  });
}

export async function modifyMetat5Position(params: {
  userId: number;
  positionUid: string;
  slPrice?: number | null;
  tpPrice?: number | null;
}): Promise<{ position: any }> {
  return withTransaction(async (client) => {
    const res = await client.query('SELECT * FROM metat5_positions WHERE position_uid = $1 FOR UPDATE', [
      params.positionUid,
    ]);
    const pos = res.rows[0];
    if (!pos) throw new Error('Position not found.');
    if (Number(pos.user_id) !== params.userId) throw new Error('Forbidden: position belongs to another user.');
    if (pos.status !== 'OPEN') throw new Error('Only open positions can be modified.');

    const nextSl = params.slPrice === undefined ? (pos.sl_price !== null ? Number(pos.sl_price) : null) : params.slPrice === null ? null : round6(Number(params.slPrice));
    const nextTp = params.tpPrice === undefined ? (pos.tp_price !== null ? Number(pos.tp_price) : null) : params.tpPrice === null ? null : round6(Number(params.tpPrice));
    const refPrice = resolvePublicMarketPrice(pos.symbol, pos.current_price) || Number(pos.entry_price);
    const err = validateSlTp(pos.side as OrderSide, refPrice, nextSl, nextTp);
    if (err) throw new Error(err);

    const updated = await client.query(
      'UPDATE metat5_positions SET sl_price = $1, tp_price = $2, updated_at = NOW() WHERE id = $3 RETURNING *',
      [nextSl, nextTp, pos.id]
    );
    return { position: updated.rows[0] };
  });
}

/**
 * Supports both FULL and PARTIAL position closing with atomic P&L settlement,
 * proportional margin release, fee recording, and append-only ledger entries.
 */
export async function closeMetat5Position(params: {
  userId: number;
  positionUid: string;
  closeVolume?: number;
  exitPrice?: number;
  externalRef?: string;
}): Promise<{ position: any; closedVolume: number; realizedPnl: number; releasedMargin: number; fee: number; account: Metat5AccountSummary; duplicate: boolean }> {
  const closeRef = params.externalRef ? String(params.externalRef).trim().slice(0, 120) : makeUid('CLS');

  return withTransaction(async (client) => {
    const posRes = await client.query('SELECT * FROM metat5_positions WHERE position_uid = $1 FOR UPDATE', [
      params.positionUid,
    ]);
    const pos = posRes.rows[0];
    if (!pos) throw new Error('Position not found.');
    if (Number(pos.user_id) !== params.userId) throw new Error('Forbidden: position belongs to another user.');

    const dup = await client.query('SELECT id FROM metat5_financial_ledger WHERE idempotency_key = $1', [
      `pos-close-margin:${closeRef}`,
    ]);
    const accRes = await client.query('SELECT * FROM metat5_accounts WHERE id = $1 FOR UPDATE', [pos.account_id]);
    const acc = accRes.rows[0];
    if (dup.rows[0]) {
      return {
        position: pos,
        closedVolume: 0,
        realizedPnl: 0,
        releasedMargin: 0,
        fee: 0,
        account: await buildAccountSummaryInTx(client, acc),
        duplicate: true,
      };
    }

    if (pos.status !== 'OPEN' || Number(pos.volume_open) <= 0) {
      throw new Error('Position is already closed.');
    }

    const openVol = Number(pos.volume_open);
    const requestedVol = params.closeVolume !== undefined ? Number(params.closeVolume) : openVol;
    if (!Number.isFinite(requestedVol) || requestedVol <= 0 || requestedVol > openVol + 1e-8) {
      throw new Error(`Close volume must be between 0.01 and ${openVol}.`);
    }
    const closedVolume = Number(Math.min(openVol, requestedVol).toFixed(4));
    const remainingVolume = Number(Math.max(0, openVol - closedVolume).toFixed(4));
    const isFullClose = remainingVolume <= 1e-8;

    const exitPrice = resolvePublicMarketPrice(pos.symbol, params.exitPrice ?? pos.current_price);
    if (exitPrice <= 0) throw new Error('Exit market price unavailable.');

    const ratio = openVol > 0 ? closedVolume / openVol : 1;
    const prevMargin = round2(Number(pos.margin_reserved));
    const releasedMargin = isFullClose ? prevMargin : round2(prevMargin * ratio);
    const remainingMargin = round2(Math.max(0, prevMargin - releasedMargin));

    const realizedPnl = computeFloatingPnl({
      side: pos.side as OrderSide,
      volume: closedVolume,
      entryPrice: Number(pos.entry_price),
      currentPrice: exitPrice,
      contractSize: Number(pos.contract_size),
    });
    const fee = computeTradeFee({
      volume: closedVolume,
      price: exitPrice,
      contractSize: Number(pos.contract_size),
    });

    const summaryBefore = await buildAccountSummaryInTx(client, acc);
    const balanceBefore = round2(Number(acc.allocated_balance));
    const balanceAfter = round2(Math.max(0, balanceBefore + realizedPnl - fee));
    const reservedBefore = summaryBefore.usedMargin;
    const reservedAfter = round2(Math.max(0, reservedBefore - releasedMargin));

    const nextStatus = isFullClose ? 'CLOSED' : 'OPEN';
    const updatedPos = await client.query(
      `UPDATE metat5_positions
       SET volume_open = $1,
           margin_reserved = $2,
           current_price = $3,
           exit_price = CASE WHEN $4 = 'CLOSED' THEN $3 ELSE exit_price END,
           realized_pnl = realized_pnl + $5,
           fees_total = fees_total + $6,
           floating_pnl = CASE WHEN $4 = 'CLOSED' THEN 0 ELSE floating_pnl END,
           status = $4,
           closed_at = CASE WHEN $4 = 'CLOSED' THEN NOW() ELSE closed_at END,
           updated_at = NOW()
       WHERE id = $7
       RETURNING *`,
      [remainingVolume, remainingMargin, exitPrice, nextStatus, realizedPnl, fee, pos.id]
    );

    const updatedAcc = await client.query(
      `UPDATE metat5_accounts
       SET allocated_balance = $1,
           reserved_margin = $2,
           realized_pnl = realized_pnl + $3,
           total_fees = total_fees + $4,
           updated_at = NOW()
       WHERE id = $5
       RETURNING *`,
      [balanceAfter, reservedAfter, realizedPnl, fee, acc.id]
    );

    await appendLedgerEntry(client, {
      idempotencyKey: `pos-close-margin:${closeRef}`,
      userId: params.userId,
      accountId: acc.id,
      accountMode: pos.account_mode,
      bucket: pos.bucket,
      entryType: 'MARGIN_RELEASE',
      direction: 'CREDIT',
      amount: releasedMargin,
      currency: acc.currency || 'USD',
      balanceBefore,
      balanceAfter: balanceBefore,
      reservedBefore,
      reservedAfter,
      referenceId: closeRef,
      positionUid: pos.position_uid,
      metadata: { closedVolume, remainingVolume, isFullClose, exitPrice },
    });

    await appendLedgerEntry(client, {
      idempotencyKey: `pos-close-pnl:${closeRef}`,
      userId: params.userId,
      accountId: acc.id,
      accountMode: pos.account_mode,
      bucket: pos.bucket,
      entryType: 'REALIZED_PNL',
      direction: realizedPnl >= 0 ? 'CREDIT' : 'DEBIT',
      amount: Math.abs(realizedPnl),
      currency: acc.currency || 'USD',
      balanceBefore,
      balanceAfter: round2(Math.max(0, balanceBefore + realizedPnl)),
      reservedBefore: reservedAfter,
      reservedAfter,
      referenceId: closeRef,
      positionUid: pos.position_uid,
      metadata: { closedVolume, entryPrice: Number(pos.entry_price), exitPrice, signedPnl: realizedPnl },
    });

    if (fee > 0) {
      await appendLedgerEntry(client, {
        idempotencyKey: `pos-close-fee:${closeRef}`,
        userId: params.userId,
        accountId: acc.id,
        accountMode: pos.account_mode,
        bucket: pos.bucket,
        entryType: 'TRADE_FEE',
        direction: 'DEBIT',
        amount: fee,
        currency: acc.currency || 'USD',
        balanceBefore: round2(Math.max(0, balanceBefore + realizedPnl)),
        balanceAfter,
        reservedBefore: reservedAfter,
        reservedAfter,
        referenceId: closeRef,
        positionUid: pos.position_uid,
        metadata: { closedVolume, exitPrice },
      });
    }

    return {
      position: updatedPos.rows[0],
      closedVolume,
      realizedPnl,
      releasedMargin,
      fee,
      account: await buildAccountSummaryInTx(client, updatedAcc.rows[0]),
      duplicate: false,
    };
  });
}

export async function createPendingMetat5Order(params: {
  userId: number;
  accountMode: AccountMode;
  bucket: CfdBucket;
  symbol: string;
  orderType: PendingOrderType;
  volume: number;
  triggerPrice: number;
  slPrice?: number | null;
  tpPrice?: number | null;
  externalRef?: string;
}): Promise<{ order: any; account: Metat5AccountSummary; duplicate: boolean }> {
  const symbol = String(params.symbol || '').trim().toUpperCase();
  if (!VALID_SYMBOL_RE.test(symbol)) throw new Error('Invalid trading symbol.');
  const orderType = String(params.orderType || '').toUpperCase() as PendingOrderType;
  if (!['BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP'].includes(orderType)) {
    throw new Error('Invalid pending order type.');
  }
  const side: OrderSide = orderType.startsWith('SELL') ? 'SELL' : 'BUY';
  const volume = Number(params.volume);
  if (!Number.isFinite(volume) || volume < MIN_VOLUME || volume > MAX_VOLUME) {
    throw new Error(`Volume must be between ${MIN_VOLUME} and ${MAX_VOLUME} lots.`);
  }
  const triggerPrice = round6(Number(params.triggerPrice));
  if (!Number.isFinite(triggerPrice) || triggerPrice <= 0) {
    throw new Error('Trigger price must be positive.');
  }
  const slPrice = params.slPrice !== undefined && params.slPrice !== null ? round6(Number(params.slPrice)) : null;
  const tpPrice = params.tpPrice !== undefined && params.tpPrice !== null ? round6(Number(params.tpPrice)) : null;
  const err = validateSlTp(side, triggerPrice, slPrice, tpPrice);
  if (err) throw new Error(err);

  const externalRef = params.externalRef ? String(params.externalRef).trim().slice(0, 120) : makeUid('ORDREF');

  return withTransaction(async (client) => {
    const dup = await client.query('SELECT * FROM metat5_orders WHERE external_ref = $1', [externalRef]);
    if (dup.rows[0]) {
      if (Number(dup.rows[0].user_id) !== params.userId) {
        throw new Error('Reference conflict with another account.');
      }
      const acc = await getOrEnsureMetat5AccountInTx(client, params.userId, params.accountMode, params.bucket);
      return { order: dup.rows[0], account: await buildAccountSummaryInTx(client, acc), duplicate: true };
    }

    const acc = await getOrEnsureMetat5AccountInTx(client, params.userId, params.accountMode, params.bucket);
    const contractSize = getContractSizeForSymbol(symbol);
    const leverage = Number(acc.leverage);
    const requiredMargin = computeRequiredMargin({ volume, price: triggerPrice, contractSize, leverage });
    const summaryBefore = await buildAccountSummaryInTx(client, acc);
    if (summaryBefore.freeMargin + 1e-6 < requiredMargin) {
      throw new Error(`Insufficient free margin for pending order ($${requiredMargin.toFixed(2)} required, $${summaryBefore.freeMargin.toFixed(2)} free).`);
    }

    const orderUid = makeUid('ORD');
    const reservedAfter = round2(summaryBefore.usedMargin + requiredMargin);

    const inserted = await client.query(
      `INSERT INTO metat5_orders (
        order_uid, account_id, user_id, account_mode, bucket, symbol, side, order_type,
        volume, contract_size, leverage, trigger_price, sl_price, tp_price, margin_reserved, status, external_ref
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'PENDING',$16)
      RETURNING *`,
      [
        orderUid,
        acc.id,
        params.userId,
        params.accountMode,
        params.bucket,
        symbol,
        side,
        orderType,
        volume,
        contractSize,
        leverage,
        triggerPrice,
        slPrice,
        tpPrice,
        requiredMargin,
        externalRef,
      ]
    );

    const updatedAcc = await client.query(
      'UPDATE metat5_accounts SET reserved_margin = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [reservedAfter, acc.id]
    );

    await appendLedgerEntry(client, {
      idempotencyKey: `ord-open-margin:${externalRef}`,
      userId: params.userId,
      accountId: acc.id,
      accountMode: params.accountMode,
      bucket: params.bucket,
      entryType: 'MARGIN_RESERVE',
      direction: 'DEBIT',
      amount: requiredMargin,
      currency: acc.currency || 'USD',
      balanceBefore: summaryBefore.balance,
      balanceAfter: summaryBefore.balance,
      reservedBefore: summaryBefore.usedMargin,
      reservedAfter,
      referenceId: externalRef,
      orderUid,
      metadata: { symbol, orderType, volume, triggerPrice },
    });

    return {
      order: inserted.rows[0],
      account: await buildAccountSummaryInTx(client, updatedAcc.rows[0]),
      duplicate: false,
    };
  });
}

export async function modifyPendingMetat5Order(params: {
  userId: number;
  orderUid: string;
  triggerPrice?: number;
  slPrice?: number | null;
  tpPrice?: number | null;
}): Promise<{ order: any }> {
  return withTransaction(async (client) => {
    const res = await client.query('SELECT * FROM metat5_orders WHERE order_uid = $1 FOR UPDATE', [params.orderUid]);
    const ord = res.rows[0];
    if (!ord) throw new Error('Order not found.');
    if (Number(ord.user_id) !== params.userId) throw new Error('Forbidden: order belongs to another user.');
    if (ord.status !== 'PENDING') throw new Error('Only pending orders can be modified.');

    const nextTrigger = params.triggerPrice !== undefined ? round6(Number(params.triggerPrice)) : Number(ord.trigger_price);
    if (!Number.isFinite(nextTrigger) || nextTrigger <= 0) throw new Error('Trigger price must be positive.');
    const nextSl = params.slPrice === undefined ? (ord.sl_price !== null ? Number(ord.sl_price) : null) : params.slPrice === null ? null : round6(Number(params.slPrice));
    const nextTp = params.tpPrice === undefined ? (ord.tp_price !== null ? Number(ord.tp_price) : null) : params.tpPrice === null ? null : round6(Number(params.tpPrice));
    const err = validateSlTp(ord.side as OrderSide, nextTrigger, nextSl, nextTp);
    if (err) throw new Error(err);

    const updated = await client.query(
      'UPDATE metat5_orders SET trigger_price = $1, sl_price = $2, tp_price = $3, updated_at = NOW() WHERE id = $4 RETURNING *',
      [nextTrigger, nextSl, nextTp, ord.id]
    );
    return { order: updated.rows[0] };
  });
}

export async function cancelPendingMetat5Order(params: {
  userId: number;
  orderUid: string;
  externalRef?: string;
}): Promise<{ order: any; account: Metat5AccountSummary }> {
  const ref = params.externalRef ? String(params.externalRef).trim().slice(0, 120) : makeUid('CNL');
  return withTransaction(async (client) => {
    const res = await client.query('SELECT * FROM metat5_orders WHERE order_uid = $1 FOR UPDATE', [params.orderUid]);
    const ord = res.rows[0];
    if (!ord) throw new Error('Order not found.');
    if (Number(ord.user_id) !== params.userId) throw new Error('Forbidden: order belongs to another user.');
    if (ord.status !== 'PENDING') throw new Error(`Order is already ${ord.status}.`);

    const accRes = await client.query('SELECT * FROM metat5_accounts WHERE id = $1 FOR UPDATE', [ord.account_id]);
    const acc = accRes.rows[0];
    const summaryBefore = await buildAccountSummaryInTx(client, acc);
    const released = round2(Number(ord.margin_reserved));
    const reservedAfter = round2(Math.max(0, summaryBefore.usedMargin - released));

    const updatedOrd = await client.query(
      "UPDATE metat5_orders SET status = 'CANCELLED', margin_reserved = 0, updated_at = NOW() WHERE id = $1 RETURNING *",
      [ord.id]
    );
    const updatedAcc = await client.query(
      'UPDATE metat5_accounts SET reserved_margin = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [reservedAfter, acc.id]
    );

    await appendLedgerEntry(client, {
      idempotencyKey: `ord-cancel-margin:${ord.order_uid}`,
      userId: params.userId,
      accountId: acc.id,
      accountMode: ord.account_mode,
      bucket: ord.bucket,
      entryType: 'MARGIN_RELEASE',
      direction: 'CREDIT',
      amount: released,
      currency: acc.currency || 'USD',
      balanceBefore: summaryBefore.balance,
      balanceAfter: summaryBefore.balance,
      reservedBefore: summaryBefore.usedMargin,
      reservedAfter,
      referenceId: ref,
      orderUid: ord.order_uid,
      metadata: { reason: 'pending_order_cancelled' },
    });

    return { order: updatedOrd.rows[0], account: await buildAccountSummaryInTx(client, updatedAcc.rows[0]) };
  });
}

export async function reconcileMetat5Account(userId: number, mode: AccountMode, bucket: CfdBucket) {
  return withTransaction(async (client) => {
    const acc = await getOrEnsureMetat5AccountInTx(client, userId, mode, bucket);
    const summary = await buildAccountSummaryInTx(client, acc);

    // Sync cached reserved_margin on metat5_accounts to exact sum of open positions + pending orders
    if (Math.abs(round2(Number(acc.reserved_margin)) - summary.usedMargin) > 0.009) {
      await client.query('UPDATE metat5_accounts SET reserved_margin = $1, updated_at = NOW() WHERE id = $2', [
        summary.usedMargin,
        acc.id,
      ]);
    }

    const ledgerRes = await client.query<{ entry_type: string; direction: string; total: string }>(
      `SELECT entry_type, direction, COALESCE(SUM(amount), 0)::text as total
       FROM metat5_financial_ledger
       WHERE account_id = $1 AND entry_type IN ('RECONCILIATION','ALLOCATION_IN','ALLOCATION_OUT','TRADE_FEE','REALIZED_PNL','SWAP')
       GROUP BY entry_type, direction`,
      [acc.id]
    );

    let ledgerBalance = 0;
    for (const row of ledgerRes.rows) {
      const amt = Number(row.total || 0);
      ledgerBalance += row.direction === 'CREDIT' ? amt : -amt;
    }
    ledgerBalance = round2(ledgerBalance);
    const drift = round2(summary.balance - ledgerBalance);

    return {
      account: summary,
      ledgerBalance,
      drift,
      balanced: Math.abs(drift) <= 0.01,
      reconciledAt: new Date().toISOString(),
    };
  });
}

export async function listMetat5Positions(userId: number, mode?: AccountMode, status?: 'OPEN' | 'CLOSED') {
  const params: unknown[] = [userId];
  const where = ['user_id = $1'];
  if (mode) {
    params.push(mode);
    where.push(`account_mode = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  const rows = await query(
    `SELECT * FROM metat5_positions WHERE ${where.join(' AND ')} ORDER BY opened_at DESC LIMIT 200`,
    params
  );
  return rows.map((p: any) => {
    if (p.status !== 'OPEN') return p;
    const livePrice = resolvePublicMarketPrice(p.symbol, p.current_price) || Number(p.entry_price);
    return {
      ...p,
      current_price: livePrice,
      floating_pnl: computeFloatingPnl({
        side: p.side as OrderSide,
        volume: Number(p.volume_open),
        entryPrice: Number(p.entry_price),
        currentPrice: livePrice,
        contractSize: Number(p.contract_size),
      }),
    };
  });
}

export async function listMetat5Orders(userId: number, mode?: AccountMode, status?: string) {
  const params: unknown[] = [userId];
  const where = ['user_id = $1'];
  if (mode) {
    params.push(mode);
    where.push(`account_mode = $${params.length}`);
  }
  if (status) {
    params.push(status.toUpperCase());
    where.push(`status = $${params.length}`);
  }
  return query(`SELECT * FROM metat5_orders WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 200`, params);
}

export async function listMetat5Ledger(userId: number, limit = 100, offset = 0) {
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit) || 100));
  const safeOffset = Math.max(0, Math.trunc(offset) || 0);
  const countRow = await queryOne<{ cnt: string }>(
    'SELECT COUNT(*)::text as cnt FROM metat5_financial_ledger WHERE user_id = $1',
    [userId]
  );
  const rows = await query(
    `SELECT * FROM metat5_financial_ledger WHERE user_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3`,
    [userId, safeLimit, safeOffset]
  );
  return { total: Number(countRow?.cnt || 0), limit: safeLimit, offset: safeOffset, entries: rows };
}
