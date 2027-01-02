import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { query, queryOne, execute, withTransaction } from '../db.ts';
import { derivWs } from '../deriv-client.ts';
import { invalidateAuthUserCache } from '../middleware/auth.ts';
import { derivFeed, type LiveQuote, type TerminalInstrumentRecord } from './deriv-feed.ts';
import {
  calculateAccountMetrics,
  calculatePnl,
  calculateRequiredMargin,
  getExitPrice,
  getFillPrice,
  roundToDigits,
  validateOrderVolume,
  type Mt5OrderType,
  type Mt5Side,
} from '../../src/terminal/utils/mt5Math.ts';

export const terminalEvents = new EventEmitter();

const DEFAULT_WATCHLIST = [
  'Volatility 10 Index',
  'Volatility 25 Index',
  'Volatility 50 Index',
  'Volatility 75 Index',
  'Volatility 100 Index',
  'Volatility 10 (1s) Index',
  'Volatility 15 (1s) Index',
  'Volatility 25 (1s) Index',
  'Volatility 30 (1s) Index',
  'Volatility 50 (1s) Index',
  'Volatility 75 (1s) Index',
  'Volatility 90 (1s) Index',
  'Volatility 100 (1s) Index',
  'Volatility 150 (1s) Index',
  'Volatility 200 (1s) Index',
  'Volatility 250 (1s) Index',
  'Volatility 300 (1s) Index',
];

function generateTicketNumber(): number {
  const tsPart = Date.now() % 1_000_000_000;
  const randPart = crypto.randomInt(100, 999);
  return tsPart * 1000 + randPart;
}

function generateDemoAccountNumber(): string {
  return String(crypto.randomInt(40_000_000, 49_999_999));
}

function generateNumericRealAccountNumber(): string {
  return String(crypto.randomInt(10_000_000, 39_999_999));
}

export async function allocateUniqueNumericAccountNumber(
  serverName: string,
  classification: 'real' | 'demo',
  preferredSeed?: string | number
): Promise<string> {
  if (preferredSeed !== undefined && preferredSeed !== null) {
    const digitsOnly = String(preferredSeed).replace(/\D+/g, '');
    if (digitsOnly.length >= 6 && digitsOnly.length <= 12) {
      const candidate = digitsOnly.slice(-8).padStart(8, '1');
      const taken = await queryOne<{ id: number }>(
        `SELECT id FROM terminal_accounts WHERE LOWER(account_number) = LOWER($1) AND LOWER(server_name) = LOWER($2) LIMIT 1`,
        [candidate, serverName]
      );
      if (!taken) return candidate;
    }
  }
  for (let attempt = 0; attempt < 25; attempt++) {
    const candidate = classification === 'demo' ? generateDemoAccountNumber() : generateNumericRealAccountNumber();
    const taken = await queryOne<{ id: number }>(
      `SELECT id FROM terminal_accounts WHERE LOWER(account_number) = LOWER($1) AND LOWER(server_name) = LOWER($2) LIMIT 1`,
      [candidate, serverName]
    );
    if (!taken) return candidate;
  }
  return String(crypto.randomInt(50_000_000, 89_999_999));
}

function parseWalletJsonSafe(raw: unknown): Record<string, any> {
  const base = { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
  if (raw && typeof raw === 'object') return { ...base, ...(raw as Record<string, any>) };
  if (typeof raw === 'string') {
    try {
      return { ...base, ...(JSON.parse(raw) || {}) };
    } catch {
      return base;
    }
  }
  return base;
}

export async function emitMainSiteBalanceSync(userId: number, extraAccountId?: number): Promise<void> {
  try {
    invalidateAuthUserCache(userId);
    const uRow = await queryOne<{
      virtual_workspace_balance: number;
      real_wallets_json: string | null;
      demo_wallets_json: string | null;
    }>(
      `SELECT virtual_workspace_balance, real_wallets_json, demo_wallets_json FROM users WHERE id = $1`,
      [userId]
    );
    if (!uRow) return;
    const realWallets = parseWalletJsonSafe(uRow.real_wallets_json);
    const demoWallets = parseWalletJsonSafe(uRow.demo_wallets_json);
    derivWs.emitUserEvent(userId, 'balance_updated', {
      virtual_workspace_balance: Number(uRow.virtual_workspace_balance ?? 0),
      real_wallets: realWallets,
      realWallets,
      demo_wallets: demoWallets,
      demoWallets,
    });
    if (extraAccountId) {
      derivWs.emitUserEvent(userId, 'account_updated', { userId, accountId: extraAccountId });
    }
  } catch {
    // non-fatal main-site WS emit
  }
}

export function emitTerminalAccountSync(userId: number, accountId: number, overview: any): void {
  terminalEvents.emit('trade:update', { userId, accountId, overview });
  if (overview?.metrics) {
    terminalEvents.emit('account:equity', {
      userId,
      accountId,
      metrics: overview.metrics,
      positions: overview.positions || [],
    });
    terminalEvents.emit('balance:update', {
      userId,
      accountId,
      account: overview.account || null,
      balance: overview.metrics.balance,
      equity: overview.metrics.equity,
      margin: overview.metrics.margin,
      freeMargin: overview.metrics.freeMargin,
      marginLevelPct: overview.metrics.marginLevelPct,
      metrics: overview.metrics,
      timestamp: Date.now(),
    });
  }
  void emitMainSiteBalanceSync(userId);
}

export function serializeTerminalAccount(row: any) {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    accountNumber: String(row.account_number),
    serverName: String(row.server_name),
    brokerCode: String(row.broker_code),
    brokerName: String(row.broker_name),
    holderName: String(row.holder_name || 'DERIV TRADER'),
    classification: (row.classification === 'real' ? 'real' : 'demo') as 'real' | 'demo',
    region: String(row.region || 'SVG'),
    marginMode: String(row.margin_mode || 'Hedging'),
    currency: String(row.currency || 'USD'),
    leverage: Number(row.leverage || 1000),
    balance: Number(row.balance ?? 0),
    credit: Number(row.credit ?? 0),
    tradingEnabled: Boolean(row.trading_enabled),
    status: String(row.status || 'active'),
    notificationsEnabled: Boolean(row.notifications_enabled ?? true),
    hasPassword: Boolean(row.password_hash),
    linkedMetaT5Ref: row.linked_metat5_ref || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function appendJournalLog(params: {
  userId?: number | null;
  accountId?: number | null;
  level?: 'info' | 'warn' | 'error';
  source?: string;
  message: string;
}): Promise<void> {
  try {
    await execute(
      `INSERT INTO terminal_journal_logs (user_id, account_id, level, source, message)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        params.userId ?? null,
        params.accountId ?? null,
        params.level || 'info',
        (params.source || 'Terminal').slice(0, 60),
        String(params.message).slice(0, 600),
      ]
    );
  } catch {
    // non-fatal logging
  }
}

export async function ensureDemoTerminalAccount(userId: number, holderName?: string) {
  const existing = await queryOne<any>(
    `SELECT * FROM terminal_accounts
     WHERE user_id = $1 AND classification = 'demo' AND server_name = 'Deriv-Demo'
     ORDER BY id ASC LIMIT 1`,
    [userId]
  );
  if (existing) return serializeTerminalAccount(existing);

  let resolvedHolder = (holderName || '').trim().toUpperCase();
  if (!resolvedHolder) {
    const u = await queryOne<any>('SELECT full_name, email FROM users WHERE id = $1', [userId]);
    resolvedHolder = String(u?.full_name || u?.email?.split('@')[0] || 'DERIV TRADER')
      .trim()
      .toUpperCase();
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    const accNum = await allocateUniqueNumericAccountNumber('Deriv-Demo', 'demo');
    const row = await queryOne<any>(
      `INSERT INTO terminal_accounts (
         user_id, account_number, server_name, broker_code, broker_name, holder_name,
         classification, region, margin_mode, currency, leverage, balance, credit, trading_enabled, status
       )
       VALUES ($1, $2, 'Deriv-Demo', 'DerivSVG', 'Deriv (SVG) LLC', $3, 'demo', 'SVG', 'Hedging', 'USD', 1000, 10000.00, 0.00, TRUE, 'active')
       ON CONFLICT (user_id, account_number, server_name) DO NOTHING
       RETURNING *`,
      [userId, accNum, resolvedHolder]
    );
    if (row) {
      await appendJournalLog({
        userId,
        accountId: Number(row.id),
        source: 'Accounts',
        message: `Demo account ${accNum} provisioned on Deriv-Demo (10,000.00 USD)`,
      });
      return serializeTerminalAccount(row);
    }
  }
  const fallback = await queryOne<any>(
    `SELECT * FROM terminal_accounts WHERE user_id = $1 AND classification = 'demo' ORDER BY id ASC LIMIT 1`,
    [userId]
  );
  return fallback ? serializeTerminalAccount(fallback) : null;
}

export async function createDemoTerminalAccount(
  userId: number,
  opts?: { holderName?: string; serverName?: string; leverage?: number; initialBalance?: number; currency?: string }
) {
  let resolvedHolder = (opts?.holderName || '').trim().toUpperCase();
  if (!resolvedHolder) {
    const u = await queryOne<any>('SELECT full_name, email FROM users WHERE id = $1', [userId]);
    resolvedHolder = String(u?.full_name || u?.email?.split('@')[0] || 'DERIV TRADER')
      .trim()
      .toUpperCase();
  }
  const serverName = String(opts?.serverName || 'Deriv-Demo').trim() || 'Deriv-Demo';
  const leverage = [100, 200, 500, 1000].includes(Number(opts?.leverage)) ? Number(opts?.leverage) : 1000;
  const currency = ['USD', 'EUR', 'GBP'].includes(String(opts?.currency || 'USD').toUpperCase())
    ? String(opts?.currency || 'USD').toUpperCase()
    : 'USD';
  const initialBalance = Math.max(100, Math.min(100000, Number(opts?.initialBalance ?? 10000)));
  const accNum = await allocateUniqueNumericAccountNumber(serverName, 'demo');
  const row = await queryOne<any>(
    `INSERT INTO terminal_accounts (
       user_id, account_number, server_name, broker_code, broker_name, holder_name,
       classification, region, margin_mode, currency, leverage, balance, credit, trading_enabled, status
     )
     VALUES ($1, $2, $3, 'DerivSVG', 'Deriv (SVG) LLC', $4, 'demo', 'SVG', 'Hedging', $5, $6, $7, 0.00, TRUE, 'active')
     RETURNING *`,
    [userId, accNum, serverName, resolvedHolder, currency, leverage, initialBalance]
  );
  if (row) {
    await appendJournalLog({
      userId,
      accountId: Number(row.id),
      source: 'Accounts',
      message: `Demo account ${accNum} opened on ${serverName} (${initialBalance.toFixed(2)} ${currency})`,
    });
  }
  return row ? serializeTerminalAccount(row) : null;
}

function deriveEightDigitAccountNumber(seed: string, fallbackOffset = 0): string {
  const digitsOnly = String(seed || '').replace(/\D+/g, '');
  if (digitsOnly.length >= 6 && digitsOnly.length <= 12) {
    return digitsOnly.slice(-8);
  }
  const hash = crypto.createHash('sha256').update(String(seed || fallbackOffset)).digest();
  const num = 20_000_000 + (hash.readUInt32BE(0) % 19_999_999);
  return String(num);
}

/**
 * Idempotently synchronizes all active authoritative `metat5_accounts` rows
 * (both Real CFD and Demo) for a user into `terminal_accounts` via `linked_metat5_ref`.
 * Never mixes accounts across users; strictly scoped to WHERE user_id = $1.
 */
export async function syncUserTerminalAccountsFromAuthoritative(
  userId: number,
  holderName?: string
): Promise<any[]> {
  let resolvedHolder = (holderName || '').trim().toUpperCase();
  if (!resolvedHolder) {
    const u = await queryOne<any>('SELECT full_name, email FROM users WHERE id = $1', [userId]);
    resolvedHolder = String(u?.full_name || u?.email?.split('@')[0] || 'DERIV TRADER')
      .trim()
      .toUpperCase();
  }

  let m5Rows: any[] = [];
  try {
    m5Rows = await query<any>(
      `SELECT id, metat5_account_ref, user_id, connected_account_id, external_login_id,
              account_type, wallet_bucket, currency, is_virtual, leverage, status,
              allocated_balance, reserved_margin, last_synced_at, updated_at
       FROM metat5_accounts
       WHERE user_id = $1 AND status = 'active'
       ORDER BY is_virtual ASC, id ASC`,
      [userId]
    );
  } catch {
    // Graceful fallback if running on a minimal schema without metat5_accounts or last_synced_at
    try {
      m5Rows = await query<any>(
        `SELECT id, metat5_account_ref, user_id, connected_account_id, external_login_id,
                account_type, wallet_bucket, currency, is_virtual, leverage, status,
                allocated_balance, reserved_margin
         FROM metat5_accounts
         WHERE user_id = $1 AND status = 'active'
         ORDER BY is_virtual ASC, id ASC`,
        [userId]
      );
    } catch {
      m5Rows = [];
    }
  }

  for (const m5 of m5Rows) {
    const ref = String(m5.metat5_account_ref || '').trim();
    if (!ref) continue;
    const isDemo = Boolean(m5.is_virtual);
    const serverName = isDemo ? 'Deriv-Demo' : 'Deriv-Server-02';
    const classification = isDemo ? 'demo' : 'real';
    const accNum = deriveEightDigitAccountNumber(m5.external_login_id || ref, Number(m5.id));
    const authBal = Number(m5.allocated_balance ?? 0);
    const leverage = Number(m5.leverage || 1000);
    const currency = String(m5.currency || 'USD').toUpperCase();

    let existing = await queryOne<any>(
      `SELECT * FROM terminal_accounts WHERE user_id = $1 AND linked_metat5_ref = $2 LIMIT 1`,
      [userId, ref]
    );

    if (!existing && isDemo && authBal <= 0) {
      // Leave standalone Deriv-Demo virtual balance intact when authoritative demo row is unfunded
      continue;
    }

    if (!existing) {
      // Auto-link an unlinked terminal account for the same classification when unambiguous
      const unlinkedCandidate = isDemo
        ? await queryOne<any>(
            `SELECT * FROM terminal_accounts
             WHERE user_id = $1 AND classification = 'demo' AND server_name = 'Deriv-Demo'
               AND (linked_metat5_ref IS NULL OR BTRIM(linked_metat5_ref) = '')
             ORDER BY id ASC LIMIT 1`,
            [userId]
          )
        : await queryOne<any>(
            `SELECT * FROM terminal_accounts
             WHERE user_id = $1 AND classification = 'real'
               AND (linked_metat5_ref IS NULL OR BTRIM(linked_metat5_ref) = '')
             ORDER BY (account_number = $2) DESC, id ASC
             LIMIT 1`,
            [userId, accNum]
          );

      if (unlinkedCandidate) {
        const unlinkedCountRow = !isDemo
          ? await queryOne<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM terminal_accounts
               WHERE user_id = $1 AND classification = 'real'
                 AND (linked_metat5_ref IS NULL OR BTRIM(linked_metat5_ref) = '')`,
              [userId]
            )
          : { cnt: '1' };
        if (isDemo || unlinkedCandidate.account_number === accNum || Number(unlinkedCountRow?.cnt || 0) === 1) {
          existing = await queryOne<any>(
            `UPDATE terminal_accounts SET linked_metat5_ref = $1, updated_at = NOW()
             WHERE id = $2 AND user_id = $3 RETURNING *`,
            [ref, unlinkedCandidate.id, userId]
          );
        }
      }
    }

    if (existing) {
      if (isDemo && authBal <= 0 && Number(existing.balance ?? 0) > 0) {
        continue;
      }
      // If terminal_accounts has newer closed trades than metat5_accounts.last_synced_at,
      // push the authoritative post-trade terminal balance back to TradeDeriv instead of overwriting it!
      const latestDeal = await queryOne<{ last_deal_at: string | Date | null }>(
        `SELECT MAX(closed_at) AS last_deal_at
         FROM terminal_history_deals
         WHERE account_id = $1 AND user_id = $2 AND entry_type = 'out'`,
        [existing.id, userId]
      ).catch(() => null);
      const lastDealMs = latestDeal?.last_deal_at ? new Date(latestDeal.last_deal_at).getTime() : 0;
      const m5SyncMs = m5.last_synced_at
        ? new Date(m5.last_synced_at).getTime()
        : m5.updated_at
          ? new Date(m5.updated_at).getTime()
          : 0;
      const existingBal = Number(existing.balance ?? 0);

      // Push post-trade terminal balance back to TradeDeriv ONLY if a trade closed strictly AFTER the last authoritative sync.
      // Otherwise pull TradeDeriv's exact authoritative balance down to MT5.
      if (lastDealMs > 0 && m5SyncMs > 0 && lastDealMs > m5SyncMs + 1000 && Math.abs(existingBal - authBal) > 0.005) {
        await withTransaction(async (client) => {
          await syncLinkedMetaT5StateInTx(client, { ...existing, linked_metat5_ref: ref }, existingBal, currency, leverage);
        }).catch(() => {});
      } else if (
        Math.abs(existingBal - authBal) > 0.005 ||
        Number(existing.leverage) !== leverage ||
        String(existing.classification) !== classification
      ) {
        await execute(
          `UPDATE terminal_accounts
           SET balance = $1, leverage = $2, classification = $3, server_name = $4,
               currency = $5, holder_name = $6, updated_at = NOW()
           WHERE id = $7 AND user_id = $8`,
          [authBal, leverage, classification, serverName, currency, resolvedHolder, existing.id, userId]
        );
      }
    } else {
      if (isDemo && authBal <= 0) {
        // Leave standalone Deriv-Demo virtual balance intact when authoritative demo row is unfunded
        continue;
      }
      const uniqueNum = await allocateUniqueNumericAccountNumber(serverName, classification, accNum);
      await execute(
        `INSERT INTO terminal_accounts (
           user_id, account_number, server_name, broker_code, broker_name, holder_name,
           classification, region, margin_mode, currency, leverage, balance, credit,
           trading_enabled, status, linked_metat5_ref
         )
         VALUES ($1,$2,$3,'DerivSVG','Deriv (SVG) LLC',$4,$5,'SVG','Hedging',$6,$7,$8,0.00,TRUE,'active',$9)
         ON CONFLICT (user_id, account_number, server_name) DO UPDATE
           SET linked_metat5_ref = EXCLUDED.linked_metat5_ref,
               balance = EXCLUDED.balance,
               leverage = EXCLUDED.leverage,
               updated_at = NOW()`,
        [userId, uniqueNum, serverName, resolvedHolder, classification, currency, leverage, authBal, ref]
      );
    }
  }

  // Always guarantee every user has at least one Deriv-Demo account
  const hasDemo = await queryOne<any>(
    `SELECT id FROM terminal_accounts WHERE user_id = $1 AND classification = 'demo' LIMIT 1`,
    [userId]
  );
  if (!hasDemo) {
    await ensureDemoTerminalAccount(userId, resolvedHolder);
  }

  return query<any>(
    `SELECT * FROM terminal_accounts WHERE user_id = $1 ORDER BY (classification = 'demo') ASC, id ASC`,
    [userId]
  );
}

/**
 * Updates `terminal_accounts.balance` and appends a `balance` deal inside the SAME PostgreSQL
 * transaction as a Wallet <-> CFD transfer, returning the touched `accountId` so callers can
 * immediately broadcast `balance:update` + `account:equity` after COMMIT (zero polling delay).
 */
export async function syncTerminalAccountBalanceInTx(
  client: any,
  params: {
    userId: number;
    accountRef: string;
    delta: number;
    mode: 'real' | 'demo';
    referenceId: string;
    comment?: string;
  }
): Promise<number | null> {
  if (!params.accountRef) return null;
  const m5Res = await client.query(
    `SELECT allocated_balance, external_login_id, leverage, currency, is_virtual
     FROM metat5_accounts
     WHERE metat5_account_ref = $1 AND user_id = $2
     LIMIT 1`,
    [params.accountRef, params.userId]
  );
  if (m5Res.rows.length === 0) return null;
  const authBal = Number(m5Res.rows[0].allocated_balance ?? 0);

  const termRes = await client.query(
    `SELECT id, balance FROM terminal_accounts
     WHERE user_id = $1 AND linked_metat5_ref = $2
     FOR UPDATE`,
    [params.userId, params.accountRef]
  );
  if (termRes.rows.length === 0) return null;
  const termAccId = Number(termRes.rows[0].id);

  await client.query(
    `UPDATE terminal_accounts SET balance = $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
    [authBal, termAccId, params.userId]
  );

  if (Math.abs(params.delta) > 0.001) {
    const ticket = generateTicketNumber();
    await client.query(
      `INSERT INTO terminal_history_deals (
         deal_ticket, account_id, user_id, symbol, side, entry_type, volume, open_price, close_price, profit, comment
       )
       VALUES ($1,$2,$3,'BALANCE',$4,'balance',0,0,0,$5,$6)`,
      [
        ticket,
        termAccId,
        params.userId,
        params.delta >= 0 ? 'buy' : 'sell',
        Number(params.delta.toFixed(2)),
        String(params.comment || `Transfer ${params.referenceId}`).slice(0, 120),
      ]
    );
  }
  return termAccId;
}

export async function broadcastTerminalAccountBalanceSync(userId: number, accountId: number): Promise<void> {
  try {
    const overview = await getAccountOverview(userId, accountId);
    emitTerminalAccountSync(userId, accountId, overview);
  } catch {
    // non-fatal WS emit
  }
}

/**
 * Propagates an authoritative connected_accounts balance update (e.g. from Admin adjustment
 * or live Deriv sync) into matching metat5_accounts and terminal_accounts rows and pushes
 * immediate updates to `/ws/terminal` and the main TradeDeriv UI.
 */
export async function syncConnectedAccountBalanceToTerminal(params: {
  userId: number;
  connectedAccountId: number;
  newBalance: number;
  comment?: string;
}): Promise<number[]> {
  const cleanBal = Number(Number(params.newBalance).toFixed(2));
  if (!Number.isFinite(cleanBal)) return [];

  const updatedTermIds: number[] = [];
  try {
    const m5Rows = await query<any>(
      `SELECT id, metat5_account_ref, unrealized_pnl
       FROM metat5_accounts
       WHERE user_id = $1 AND connected_account_id = $2`,
      [params.userId, params.connectedAccountId]
    );

    for (const m5 of m5Rows) {
      const ref = String(m5.metat5_account_ref || '').trim();
      const unrealized = Number(m5.unrealized_pnl ?? 0);
      const nextEquity = Number((cleanBal + unrealized).toFixed(2));
      await execute(
        `UPDATE metat5_accounts
         SET allocated_balance = $1, equity = $2, sync_sequence = sync_sequence + 1,
             last_synced_at = NOW(), updated_at = NOW()
         WHERE id = $3 AND user_id = $4`,
        [cleanBal, nextEquity, m5.id, params.userId]
      );

      if (ref) {
        const termRows = await query<{ id: number }>(
          `UPDATE terminal_accounts
           SET balance = $1, updated_at = NOW()
           WHERE user_id = $2 AND linked_metat5_ref = $3
           RETURNING id`,
          [cleanBal, params.userId, ref]
        );
        for (const tr of termRows) {
          updatedTermIds.push(Number(tr.id));
        }
      }
    }

    for (const termAccId of updatedTermIds) {
      await broadcastTerminalAccountBalanceSync(params.userId, termAccId);
    }
  } catch {
    // Non-fatal if terminal/metat5 schema is not present for this account
  }
  return updatedTermIds;
}

/**
 * Mirrors an authoritative Wallet <-> CFD transfer immediately into `terminal_accounts`,
 * appends a `balance` deal in `terminal_history_deals`, and broadcasts `trade:update` + `balance:update` on `/ws/terminal`.
 */
export async function syncTerminalAccountBalanceAfterTransfer(params: {
  userId: number;
  accountRef: string;
  delta: number;
  mode: 'real' | 'demo';
  referenceId: string;
  comment?: string;
}): Promise<void> {
  if (!params.accountRef) return;
  try {
    await syncUserTerminalAccountsFromAuthoritative(params.userId);
    const termAcc = await queryOne<any>(
      `SELECT * FROM terminal_accounts WHERE user_id = $1 AND linked_metat5_ref = $2 LIMIT 1`,
      [params.userId, params.accountRef]
    );
    if (!termAcc) return;

    if (Math.abs(params.delta) > 0.001) {
      const ticket = generateTicketNumber();
      await execute(
        `INSERT INTO terminal_history_deals (
           deal_ticket, account_id, user_id, symbol, side, entry_type, volume, open_price, close_price, profit, comment
         )
         VALUES ($1,$2,$3,'BALANCE',$4,'balance',0,0,0,$5,$6)`,
        [
          ticket,
          termAcc.id,
          params.userId,
          params.delta >= 0 ? 'buy' : 'sell',
          Number(params.delta.toFixed(2)),
          String(params.comment || `Transfer ${params.referenceId}`).slice(0, 120),
        ]
      );
    }

    const overview = await getAccountOverview(params.userId, Number(termAcc.id));
    emitTerminalAccountSync(params.userId, Number(termAcc.id), overview);
  } catch {
    // Non-fatal real-time broadcast sync
  }
}

function normalizeWalletBucket(raw: unknown): 'mt5_standard' | 'mt5_gold' | null {
  const b = String(raw || '').trim().toLowerCase();
  if (!b || b === 'mt5_standard' || b === 'standard' || b === 'swap_free' || b === 'swf' || b === 'std') {
    return 'mt5_standard';
  }
  if (b === 'mt5_gold' || b === 'gold') return 'mt5_gold';
  return null;
}

async function syncLinkedMetaT5StateInTx(
  client: any,
  terminalAccRow: any,
  nextBalance: number | null,
  currency: string,
  leverage: number
): Promise<void> {
  const userId = Number(terminalAccRow.user_id);
  const isDemoTerm = String(terminalAccRow?.classification || '').toLowerCase() === 'demo';
  let ref = String(terminalAccRow?.linked_metat5_ref || '').trim();

  // If terminal_accounts row lacks linked_metat5_ref, resolve unambiguous metat5_accounts row for (user_id, is_virtual)
  if (!ref) {
    const candidateRes = await client.query(
      `SELECT metat5_account_ref FROM metat5_accounts
       WHERE user_id = $1 AND is_virtual = $2 AND status = 'active'
       ORDER BY id ASC LIMIT 2`,
      [userId, isDemoTerm]
    ).catch(() => ({ rows: [] }));
    if (candidateRes.rows.length === 1 && candidateRes.rows[0]?.metat5_account_ref) {
      ref = String(candidateRes.rows[0].metat5_account_ref).trim();
      await client.query(
        `UPDATE terminal_accounts SET linked_metat5_ref = $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
        [ref, terminalAccRow.id, userId]
      ).catch(() => {});
    }
  }
  if (!ref) return;

  const m5Res = await client.query(
    `SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1 AND user_id = $2 FOR UPDATE`,
    [ref, userId]
  );
  if (m5Res.rows.length === 0) return;
  const m5 = m5Res.rows[0];

  const posRes = await client.query(
    `SELECT * FROM terminal_positions WHERE account_id = $1 AND user_id = $2`,
    [terminalAccRow.id, userId]
  );
  let managedSet = new Set<number>();
  try {
    const mRes = await client.query(
      `SELECT DISTINCT position_id FROM terminal_scalper_bot_logs WHERE account_id = $1 AND action = 'open' AND position_id IS NOT NULL`,
      [terminalAccRow.id]
    );
    managedSet = new Set(mRes.rows.map((r: any) => Number(r.position_id)));
  } catch {
    managedSet = new Set();
  }
  const enriched = posRes.rows.map((p: any) =>
    enrichPosition(p, currency, leverage, managedSet.has(Number(p.id)))
  );
  const usedMargin = Number(enriched.reduce((s: number, p: any) => s + Number(p.margin || 0), 0).toFixed(2));
  const unrealizedPnl = Number(enriched.reduce((s: number, p: any) => s + Number(p.profit || 0), 0).toFixed(2));
  const finalBalance = nextBalance !== null ? Number(nextBalance.toFixed(2)) : Number(m5.allocated_balance ?? 0);
  const equity = Number((finalBalance + unrealizedPnl).toFixed(2));

  await client.query(
    `UPDATE metat5_accounts
     SET allocated_balance = $1, reserved_margin = $2, unrealized_pnl = $3, equity = $4,
         sync_sequence = sync_sequence + 1, last_synced_at = NOW(), updated_at = NOW()
     WHERE id = $5 AND user_id = $6`,
    [finalBalance, usedMargin, unrealizedPnl, equity, m5.id, userId]
  );

  // If balance changed (trade close/SL/TP/stop-out), mirror cleanly to connected_accounts + wallet bucket JSON
  if (nextBalance !== null) {
    let connectedAccId = m5.connected_account_id ? Number(m5.connected_account_id) : 0;
    if (!connectedAccId) {
      const caRes = await client.query(
        `SELECT id FROM connected_accounts
         WHERE user_id = $1 AND is_virtual = $2 AND status = 'active'
           AND LOWER(COALESCE(platform, '')) LIKE '%mt5%'
         ORDER BY id ASC LIMIT 2`,
        [userId, Boolean(m5.is_virtual)]
      ).catch(() => ({ rows: [] }));
      if (caRes.rows.length === 1) {
        connectedAccId = Number(caRes.rows[0].id);
      }
    }
    if (connectedAccId) {
      await client.query(
        `UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW()
         WHERE id = $2 AND user_id = $3`,
        [finalBalance, connectedAccId, userId]
      );
    }
    const bucket = normalizeWalletBucket(m5.wallet_bucket);
    const isDemo = Boolean(m5.is_virtual);
    const uRes = await client.query(
      `SELECT real_wallets_json, demo_wallets_json FROM users WHERE id = $1 FOR UPDATE`,
      [userId]
    );
    if (uRes.rows.length > 0 && bucket) {
      const col = isDemo ? 'demo_wallets_json' : 'real_wallets_json';
      const wallets = parseWalletJsonSafe(uRes.rows[0][col]);
      const sumRes = await client.query(
        `SELECT COALESCE(SUM(allocated_balance), 0)::numeric(18,2) AS total
         FROM metat5_accounts
         WHERE user_id = $1 AND is_virtual = $2 AND status = 'active'
           AND (
             wallet_bucket = $3
             OR ($3 = 'mt5_standard' AND LOWER(COALESCE(wallet_bucket, '')) IN ('', 'standard', 'std', 'swap_free', 'swf'))
             OR ($3 = 'mt5_gold' AND LOWER(COALESCE(wallet_bucket, '')) = 'gold')
           )`,
        [userId, isDemo, bucket]
      );
      wallets[bucket] = Number(sumRes.rows[0]?.total ?? finalBalance);
      await client.query(
        `UPDATE users SET ${col} = $1, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(wallets), userId]
      );
    }
  }
}

export async function ensureUserPreferences(userId: number) {
  let row = await queryOne<any>(
    'SELECT * FROM terminal_user_preferences WHERE user_id = $1',
    [userId]
  );
  if (!row) {
    row = await queryOne<any>(
      `INSERT INTO terminal_user_preferences (user_id, watchlist_json, default_lot, quote_mode, timeframe, indicators_json)
       VALUES ($1, $2::jsonb, 0.01, 'advanced', 'M5', '[]'::jsonb)
       ON CONFLICT (user_id) DO UPDATE SET updated_at = NOW()
       RETURNING *`,
      [userId, JSON.stringify(DEFAULT_WATCHLIST)]
    );
  }
  return {
    watchlist: Array.isArray(row?.watchlist_json) ? row.watchlist_json : DEFAULT_WATCHLIST,
    defaultLot: Number(row?.default_lot ?? 0.01),
    quoteMode: (row?.quote_mode === 'simple' ? 'simple' : 'advanced') as 'simple' | 'advanced',
    timeframe: String(row?.timeframe || 'M5'),
    indicators: Array.isArray(row?.indicators_json) ? row.indicators_json : [],
    consentAcceptedAt: row?.consent_accepted_at || null,
  };
}

export async function assertOwnedAccount(userId: number, accountId: number) {
  const row = await queryOne<any>(
    'SELECT * FROM terminal_accounts WHERE id = $1 AND user_id = $2',
    [accountId, userId]
  );
  if (!row) {
    const err = new Error('Account not found or access denied') as Error & { status?: number; code?: string };
    err.status = 403;
    err.code = 'ACCOUNT_OWNERSHIP_MISMATCH';
    throw err;
  }
  return row;
}

export async function resolveActiveUserAccount(userId: number, requestedAccountId?: number | null) {
  if (requestedAccountId && Number.isInteger(requestedAccountId) && requestedAccountId > 0) {
    return assertOwnedAccount(userId, requestedAccountId);
  }
  const existing = await queryOne<any>(
    `SELECT * FROM terminal_accounts WHERE user_id = $1 ORDER BY (classification = 'demo') ASC, id ASC LIMIT 1`,
    [userId]
  );
  if (existing) return existing;
  await ensureDemoTerminalAccount(userId);
  return queryOne<any>(
    `SELECT * FROM terminal_accounts WHERE user_id = $1 ORDER BY id ASC LIMIT 1`,
    [userId]
  );
}

function getSpecOrThrow(symbol: string): TerminalInstrumentRecord {
  const spec = derivFeed.getInstrument(symbol);
  if (!spec) {
    const err = new Error(`Instrument ${symbol} is not available`) as Error & { status?: number };
    err.status = 404;
    throw err;
  }
  return spec;
}

async function getManagedBotPositionIds(accountId: number): Promise<Set<number>> {
  try {
    const rows = await query<{ position_id: number | string }>(
      `SELECT DISTINCT position_id
       FROM terminal_scalper_bot_logs
       WHERE account_id = $1 AND action = 'open' AND position_id IS NOT NULL`,
      [accountId]
    );
    return new Set(rows.map((r) => Number(r.position_id)));
  } catch {
    return new Set();
  }
}

function enrichPosition(row: any, accountCurrency: string, leverage: number, useStoredPrice = false) {
  const spec = derivFeed.getInstrument(String(row.symbol));
  const quote = useStoredPrice ? null : derivFeed.getQuote(String(row.symbol));
  const side: Mt5Side = row.side === 'sell' ? 'sell' : 'buy';
  const openPrice = Number(row.open_price);
  const volume = Number(row.volume);
  const exitPrice = useStoredPrice
    ? Number(row.current_price ?? openPrice)
    : quote
      ? getExitPrice(side, quote)
      : Number(row.current_price || openPrice);
  const profit = useStoredPrice && row.profit !== null && row.profit !== undefined
    ? Number(row.profit)
    : spec
      ? calculatePnl({
          side,
          openPrice,
          closePrice: exitPrice,
          volume,
          spec,
          accountCurrency,
          getFxBid: (pair) => derivFeed.getFxBid(pair),
        })
      : Number(row.profit ?? 0);
  const margin = spec
    ? calculateRequiredMargin({
        spec,
        volume,
        price: openPrice,
        leverage,
        accountCurrency,
        getFxBid: (pair) => derivFeed.getFxBid(pair),
      })
    : 0;
  return {
    id: Number(row.id),
    ticketNumber: String(row.ticket_number),
    accountId: Number(row.account_id),
    symbol: String(row.symbol),
    side,
    volume,
    openPrice,
    currentPrice: exitPrice,
    stopLoss: row.stop_loss !== null && row.stop_loss !== undefined ? Number(row.stop_loss) : null,
    takeProfit: row.take_profit !== null && row.take_profit !== undefined ? Number(row.take_profit) : null,
    swap: Number(row.swap ?? 0),
    commission: Number(row.commission ?? 0),
    profit,
    margin,
    digits: spec?.digits ?? 2,
    volumeStep: spec?.volumeStep ?? 0.01,
    comment: String(row.comment || ''),
    openedAt: row.opened_at,
  };
}

function serializeOrder(row: any) {
  const spec = derivFeed.getInstrument(String(row.symbol));
  return {
    id: Number(row.id),
    ticketNumber: String(row.ticket_number),
    accountId: Number(row.account_id),
    symbol: String(row.symbol),
    side: row.side === 'sell' ? 'sell' : 'buy',
    type: String(row.type) as Mt5OrderType,
    volume: Number(row.volume),
    requestedPrice: row.requested_price !== null && row.requested_price !== undefined ? Number(row.requested_price) : null,
    limitPrice: row.limit_price !== null && row.limit_price !== undefined ? Number(row.limit_price) : null,
    stopTriggeredAt: row.stop_triggered_at || null,
    stopLoss: row.stop_loss !== null && row.stop_loss !== undefined ? Number(row.stop_loss) : null,
    takeProfit: row.take_profit !== null && row.take_profit !== undefined ? Number(row.take_profit) : null,
    deviation: Number(row.deviation ?? 20),
    comment: String(row.comment || ''),
    status: String(row.status),
    filledPrice: row.filled_price !== null && row.filled_price !== undefined ? Number(row.filled_price) : null,
    filledAt: row.filled_at || null,
    digits: spec?.digits ?? 2,
    volumeStep: spec?.volumeStep ?? 0.01,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getAccountOverview(userId: number, accountId: number) {
  const accRow = await assertOwnedAccount(userId, accountId);
  const account = serializeTerminalAccount(accRow);
  const posRows = await query<any>(
    `SELECT * FROM terminal_positions WHERE account_id = $1 AND user_id = $2 ORDER BY id DESC`,
    [account.id, userId]
  );
  const ordRows = await query<any>(
    `SELECT * FROM terminal_orders WHERE account_id = $1 AND user_id = $2 AND status = 'pending' ORDER BY id DESC`,
    [account.id, userId]
  );
  const managedIds = await getManagedBotPositionIds(account.id);
  const positions = posRows.map((p) =>
    enrichPosition(p, account.currency, account.leverage, managedIds.has(Number(p.id)))
  );
  const pendingOrders = ordRows.map(serializeOrder);
  const metrics = calculateAccountMetrics({
    balance: account.balance,
    credit: account.credit,
    positions,
  });

  return {
    account,
    metrics,
    positions,
    pendingOrders,
  };
}

export interface PlaceOrderInput {
  userId: number;
  accountId: number;
  symbol: string;
  side: Mt5Side;
  type: Mt5OrderType;
  volume: number;
  price?: number | null;
  limitPrice?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  deviation?: number;
  comment?: string;
  overrideOpenPrice?: number | null;
  skipLiveQuoteCheck?: boolean;
}

const VALID_ORDER_TYPES = new Set<Mt5OrderType>([
  'market',
  'buy_limit',
  'sell_limit',
  'buy_stop',
  'sell_stop',
  'buy_stop_limit',
  'sell_stop_limit',
]);

export async function placeTerminalOrder(input: PlaceOrderInput) {
  const accRow = await assertOwnedAccount(input.userId, input.accountId);
  if (accRow.status !== 'active' || !accRow.trading_enabled) {
    const err = new Error('Trading is disabled on this account') as Error & { status?: number };
    err.status = 403;
    throw err;
  }

  const orderType = VALID_ORDER_TYPES.has(input.type) ? input.type : 'market';
  const side: Mt5Side =
    orderType.startsWith('sell') ? 'sell' : orderType.startsWith('buy') ? 'buy' : input.side === 'sell' ? 'sell' : 'buy';

  const spec = getSpecOrThrow(input.symbol);
  if (!spec.isActive || spec.tradeMode !== 'full') {
    const err = new Error(`${spec.symbol} is currently not open for new orders`) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const volume = Number(input.volume);
  const volErr = validateOrderVolume(volume, spec);
  if (volErr) {
    const err = new Error(volErr) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const quote = input.skipLiveQuoteCheck
    ? derivFeed.getReferenceQuote(spec.symbol, input.overrideOpenPrice)
    : derivFeed.getQuote(spec.symbol);
  if (!quote) {
    const err = new Error(`Waiting for live market quote for ${spec.symbol}`) as Error & { status?: number };
    err.status = 503;
    throw err;
  }

  const stopLoss =
    input.stopLoss !== null && input.stopLoss !== undefined && Number(input.stopLoss) > 0
      ? roundToDigits(Number(input.stopLoss), spec.digits)
      : null;
  const takeProfit =
    input.takeProfit !== null && input.takeProfit !== undefined && Number(input.takeProfit) > 0
      ? roundToDigits(Number(input.takeProfit), spec.digits)
      : null;
  const requestedPrice =
    input.price !== null && input.price !== undefined && Number(input.price) > 0
      ? roundToDigits(Number(input.price), spec.digits)
      : null;
  const limitPrice =
    input.limitPrice !== null && input.limitPrice !== undefined && Number(input.limitPrice) > 0
      ? roundToDigits(Number(input.limitPrice), spec.digits)
      : null;

  if (orderType !== 'market' && (!requestedPrice || requestedPrice <= 0)) {
    const err = new Error('Pending orders require a valid trigger price') as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  if ((orderType === 'buy_stop_limit' || orderType === 'sell_stop_limit') && (!limitPrice || limitPrice <= 0)) {
    const err = new Error('Stop Limit orders require both stop price and limit price') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const comment = String(input.comment || '').slice(0, 120);
  const deviation = Math.max(0, Math.min(500, Math.round(Number(input.deviation ?? 20))));
  const currency = String(accRow.currency || 'USD');
  const leverage = Number(accRow.leverage || 1000);

  if (orderType === 'market') {
    const fillPrice =
      input.overrideOpenPrice !== null &&
      input.overrideOpenPrice !== undefined &&
      Number.isFinite(input.overrideOpenPrice) &&
      input.overrideOpenPrice > 0
        ? roundToDigits(input.overrideOpenPrice, spec.digits)
        : getFillPrice(side, quote);
    const reqMargin = calculateRequiredMargin({
      spec,
      volume,
      price: fillPrice,
      leverage,
      accountCurrency: currency,
      getFxBid: (pair) => derivFeed.getFxBid(pair),
    });

    const result = await withTransaction(async (client) => {
      const freshAcc = await client.query(
        'SELECT * FROM terminal_accounts WHERE id = $1 AND user_id = $2 FOR UPDATE',
        [input.accountId, input.userId]
      );
      if (freshAcc.rows.length === 0) {
        const err = new Error('Account not found') as Error & { status?: number };
        err.status = 404;
        throw err;
      }
      const existingPos = await client.query(
        'SELECT * FROM terminal_positions WHERE account_id = $1 AND user_id = $2',
        [input.accountId, input.userId]
      );
      const enriched = existingPos.rows.map((p: any) => enrichPosition(p, currency, leverage));
      const metrics = calculateAccountMetrics({
        balance: Number(freshAcc.rows[0].balance),
        credit: Number(freshAcc.rows[0].credit),
        positions: enriched,
      });

      if (metrics.freeMargin + 0.001 < reqMargin) {
        const err = new Error(
          `Not enough free margin. Required ${reqMargin.toFixed(2)} ${currency}, available ${metrics.freeMargin.toFixed(2)} ${currency}.`
        ) as Error & { status?: number; code?: string };
        err.status = 400;
        err.code = 'INSUFFICIENT_MARGIN';
        throw err;
      }

      const orderTicket = generateTicketNumber();
      const posTicket = generateTicketNumber() + 1;
      const dealTicket = generateTicketNumber() + 2;

      const ordRes = await client.query(
        `INSERT INTO terminal_orders (
           ticket_number, account_id, user_id, symbol, side, type, volume,
           requested_price, stop_loss, take_profit, deviation, comment, status, filled_price, filled_at
         )
         VALUES ($1,$2,$3,$4,$5,'market',$6,$7,$8,$9,$10,$11,'filled',$7,NOW())
         RETURNING *`,
        [orderTicket, input.accountId, input.userId, spec.symbol, side, volume, fillPrice, stopLoss, takeProfit, deviation, comment]
      );

      const posRes = await client.query(
        `INSERT INTO terminal_positions (
           ticket_number, account_id, user_id, order_id, symbol, side, volume,
           open_price, current_price, stop_loss, take_profit, swap, commission, profit, comment
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,0,$12,$13)
         RETURNING *`,
        [
          posTicket,
          input.accountId,
          input.userId,
          ordRes.rows[0].id,
          spec.symbol,
          side,
          volume,
          fillPrice,
          getExitPrice(side, quote),
          stopLoss,
          takeProfit,
          calculatePnl({
            side,
            openPrice: fillPrice,
            closePrice: getExitPrice(side, quote),
            volume,
            spec,
            accountCurrency: currency,
            getFxBid: (pair) => derivFeed.getFxBid(pair),
          }),
          comment,
        ]
      );

      await client.query(
        `INSERT INTO terminal_history_deals (
           deal_ticket, order_ticket, position_ticket, account_id, user_id, symbol, side, entry_type,
           volume, open_price, close_price, stop_loss, take_profit, swap, commission, profit, comment
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,'in',$8,$9,$9,$10,$11,0,0,0,$12)`,
        [dealTicket, orderTicket, posTicket, input.accountId, input.userId, spec.symbol, side, volume, fillPrice, stopLoss, takeProfit, comment]
      );

      await syncLinkedMetaT5StateInTx(client, freshAcc.rows[0], null, currency, leverage);

      return { order: ordRes.rows[0], position: posRes.rows[0] };
    });

    await appendJournalLog({
      userId: input.userId,
      accountId: input.accountId,
      source: 'Orders',
      message: `${side.toUpperCase()} ${volume} ${spec.symbol} filled at ${fillPrice.toFixed(spec.digits)} (#${result.position.ticket_number})`,
    });

    const overview = await getAccountOverview(input.userId, input.accountId);
    emitTerminalAccountSync(input.userId, input.accountId, overview);
    return {
      order: serializeOrder(result.order),
      position: enrichPosition(result.position, currency, leverage),
      overview,
    };
  }

  // Pending Order — validate available Free Margin before accepting
  const pendingReqMargin = calculateRequiredMargin({
    spec,
    volume,
    price: Number(requestedPrice),
    leverage,
    accountCurrency: currency,
    getFxBid: (pair) => derivFeed.getFxBid(pair),
  });
  const preOverview = await getAccountOverview(input.userId, input.accountId);
  if (preOverview.metrics.freeMargin + 0.001 < pendingReqMargin) {
    const err = new Error(
      `Not enough free margin for pending order. Required ${pendingReqMargin.toFixed(2)} ${currency}, available ${preOverview.metrics.freeMargin.toFixed(2)} ${currency}.`
    ) as Error & { status?: number; code?: string };
    err.status = 400;
    err.code = 'INSUFFICIENT_MARGIN';
    throw err;
  }

  const orderTicket = generateTicketNumber();
  const inserted = await queryOne<any>(
    `INSERT INTO terminal_orders (
       ticket_number, account_id, user_id, symbol, side, type, volume,
       requested_price, limit_price, stop_loss, take_profit, deviation, comment, status
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'pending')
     RETURNING *`,
    [
      orderTicket,
      input.accountId,
      input.userId,
      spec.symbol,
      side,
      orderType,
      volume,
      requestedPrice,
      limitPrice,
      stopLoss,
      takeProfit,
      deviation,
      comment,
    ]
  );

  await appendJournalLog({
    userId: input.userId,
    accountId: input.accountId,
    source: 'Orders',
    message: `Pending ${orderType.replace(/_/g, ' ').toUpperCase()} ${volume} ${spec.symbol} @ ${requestedPrice?.toFixed(spec.digits)} (#${orderTicket})`,
  });

  const overview = await getAccountOverview(input.userId, input.accountId);
  terminalEvents.emit('trade:update', { userId: input.userId, accountId: input.accountId, overview });
  return { order: serializeOrder(inserted), position: null, overview };
}

export async function modifyTerminalPosition(params: {
  userId: number;
  positionId: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
}) {
  const existing = await queryOne<any>(
    'SELECT * FROM terminal_positions WHERE id = $1 AND user_id = $2',
    [params.positionId, params.userId]
  );
  if (!existing) {
    const err = new Error('Position not found or access denied') as Error & { status?: number };
    err.status = 404;
    throw err;
  }
  const spec = derivFeed.getInstrument(String(existing.symbol));
  const digits = spec?.digits ?? 2;
  const sl =
    params.stopLoss !== undefined
      ? params.stopLoss && Number(params.stopLoss) > 0
        ? roundToDigits(Number(params.stopLoss), digits)
        : null
      : existing.stop_loss;
  const tp =
    params.takeProfit !== undefined
      ? params.takeProfit && Number(params.takeProfit) > 0
        ? roundToDigits(Number(params.takeProfit), digits)
        : null
      : existing.take_profit;

  const updated = await queryOne<any>(
    `UPDATE terminal_positions SET stop_loss = $1, take_profit = $2, updated_at = NOW()
     WHERE id = $3 AND user_id = $4 RETURNING *`,
    [sl, tp, params.positionId, params.userId]
  );
  const overview = await getAccountOverview(params.userId, Number(existing.account_id));
  terminalEvents.emit('trade:update', {
    userId: params.userId,
    accountId: Number(existing.account_id),
    overview,
  });
  return { position: updated, overview };
}

export async function closeTerminalPosition(params: {
  userId: number;
  positionId: number;
  volume?: number;
  reason?: string;
  overrideClosePrice?: number;
  adminBypass?: boolean;
}) {
  const posQuery = params.adminBypass
    ? await queryOne<any>('SELECT * FROM terminal_positions WHERE id = $1', [params.positionId])
    : await queryOne<any>('SELECT * FROM terminal_positions WHERE id = $1 AND user_id = $2', [
        params.positionId,
        params.userId,
      ]);

  if (!posQuery) {
    const err = new Error('Position not found or access denied') as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  const ownerUserId = Number(posQuery.user_id);
  const accountId = Number(posQuery.account_id);
  const spec = getSpecOrThrow(String(posQuery.symbol));
  const fullVol = Number(posQuery.volume);
  const closeVol =
    params.volume !== undefined && Number(params.volume) > 0
      ? Math.min(fullVol, Number(params.volume))
      : fullVol;
  const isPartial = closeVol + 1e-9 < fullVol;

  const managedIds = await getManagedBotPositionIds(accountId);
  const isManagedPos = managedIds.has(Number(posQuery.id));
  const quote = isManagedPos ? null : derivFeed.getQuote(spec.symbol);
  const side: Mt5Side = posQuery.side === 'sell' ? 'sell' : 'buy';
  const closePrice =
    params.overrideClosePrice !== undefined && Number.isFinite(params.overrideClosePrice)
      ? roundToDigits(params.overrideClosePrice, spec.digits)
      : isManagedPos
        ? roundToDigits(Number(posQuery.current_price || posQuery.open_price), spec.digits)
        : quote
          ? getExitPrice(side, quote)
          : Number(posQuery.current_price || posQuery.open_price);

  const result = await withTransaction(async (client) => {
    const accRes = await client.query('SELECT * FROM terminal_accounts WHERE id = $1 FOR UPDATE', [accountId]);
    const posRes = await client.query('SELECT * FROM terminal_positions WHERE id = $1 FOR UPDATE', [params.positionId]);
    if (accRes.rows.length === 0 || posRes.rows.length === 0) {
      const err = new Error('Position already closed') as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    const p = posRes.rows[0];
    const currency = String(accRes.rows[0].currency || 'USD');
    const realizedProfit = calculatePnl({
      side,
      openPrice: Number(p.open_price),
      closePrice,
      volume: closeVol,
      spec,
      accountCurrency: currency,
      getFxBid: (pair) => derivFeed.getFxBid(pair),
    });
    const ratio = closeVol / Number(p.volume);
    const closedSwap = Number((Number(p.swap || 0) * ratio).toFixed(2));
    const closedComm = Number((Number(p.commission || 0) * ratio).toFixed(2));
    const netDelta = Number((realizedProfit + closedSwap + closedComm).toFixed(2));

    const newBalance = Number((Number(accRes.rows[0].balance) + netDelta).toFixed(2));
    await client.query(
      'UPDATE terminal_accounts SET balance = $1, updated_at = NOW() WHERE id = $2',
      [newBalance, accountId]
    );

    if (isPartial) {
      const remainVol = Number((Number(p.volume) - closeVol).toFixed(6));
      await client.query(
        'UPDATE terminal_positions SET volume = $1, swap = $2, commission = $3, updated_at = NOW() WHERE id = $4',
        [
          remainVol,
          Number((Number(p.swap || 0) - closedSwap).toFixed(2)),
          Number((Number(p.commission || 0) - closedComm).toFixed(2)),
          p.id,
        ]
      );
    } else {
      await client.query('DELETE FROM terminal_positions WHERE id = $1', [p.id]);
    }

    const dealTicket = generateTicketNumber();
    const dealRes = await client.query(
      `INSERT INTO terminal_history_deals (
         deal_ticket, order_ticket, position_ticket, account_id, user_id, symbol, side, entry_type,
         volume, open_price, close_price, stop_loss, take_profit, swap, commission, profit, comment, opened_at, closed_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,'out',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,NOW())
       RETURNING *`,
      [
        dealTicket,
        p.order_id,
        p.ticket_number,
        accountId,
        ownerUserId,
        spec.symbol,
        side,
        closeVol,
        Number(p.open_price),
        closePrice,
        p.stop_loss,
        p.take_profit,
        closedSwap,
        closedComm,
        realizedProfit,
        (params.reason || p.comment || '').slice(0, 120),
        p.opened_at,
      ]
    );

    await syncLinkedMetaT5StateInTx(
      client,
      accRes.rows[0],
      newBalance,
      currency,
      Number(accRes.rows[0].leverage || 1000)
    );

    return { deal: dealRes.rows[0], realizedProfit, newBalance };
  });

  await appendJournalLog({
    userId: ownerUserId,
    accountId,
    source: 'Trades',
    message: `Closed ${isPartial ? 'partial ' : ''}${closeVol} ${spec.symbol} @ ${closePrice.toFixed(spec.digits)} · P/L ${result.realizedProfit >= 0 ? '+' : ''}${result.realizedProfit.toFixed(2)} ${params.reason ? `(${params.reason})` : ''}`,
  });

  const overview = await getAccountOverview(ownerUserId, accountId);
  emitTerminalAccountSync(ownerUserId, accountId, overview);
  return { deal: result.deal, realizedProfit: result.realizedProfit, newBalance: result.newBalance, overview };
}

export async function bulkCloseTerminalPositions(params: {
  userId: number;
  accountId: number;
  scope: 'all' | 'profitable' | 'losing';
}) {
  const overviewBefore = await getAccountOverview(params.userId, params.accountId);
  const targets = overviewBefore.positions.filter((p) => {
    if (params.scope === 'profitable') return p.profit > 0;
    if (params.scope === 'losing') return p.profit < 0;
    return true;
  });
  let closedCount = 0;
  let totalRealizedProfit = 0;
  for (const pos of targets) {
    try {
      const r = await closeTerminalPosition({
        userId: params.userId,
        positionId: pos.id,
        reason: params.scope === 'all' ? 'Close All' : params.scope === 'profitable' ? 'Close Profitable' : 'Close Losing',
      });
      closedCount++;
      totalRealizedProfit += Number(r.realizedProfit || 0);
    } catch {
      // skip already closed positions
    }
  }
  const overview = await getAccountOverview(params.userId, params.accountId);
  emitTerminalAccountSync(params.userId, params.accountId, overview);
  return {
    closedCount,
    totalRealizedProfit: Number(totalRealizedProfit.toFixed(2)),
    overview,
  };
}

export async function cancelTerminalOrder(params: {
  userId: number;
  orderId: number;
  adminBypass?: boolean;
}) {
  const row = params.adminBypass
    ? await queryOne<any>(
        `UPDATE terminal_orders SET status = 'cancelled', updated_at = NOW()
         WHERE id = $1 AND status = 'pending' RETURNING *`,
        [params.orderId]
      )
    : await queryOne<any>(
        `UPDATE terminal_orders SET status = 'cancelled', updated_at = NOW()
         WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING *`,
        [params.orderId, params.userId]
      );
  if (!row) {
    const err = new Error('Pending order not found or already closed') as Error & { status?: number };
    err.status = 404;
    throw err;
  }
  const ownerUserId = Number(row.user_id);
  const accountId = Number(row.account_id);
  await appendJournalLog({
    userId: ownerUserId,
    accountId,
    source: 'Orders',
    message: `Cancelled pending order #${row.ticket_number} (${row.symbol})`,
  });
  const overview = await getAccountOverview(ownerUserId, accountId);
  terminalEvents.emit('trade:update', { userId: ownerUserId, accountId, overview });
  return { order: serializeOrder(row), overview };
}

const triggerLocks = new Set<string>();

export async function processTickTriggers(symbol: string, quote: LiveQuote): Promise<void> {
  if (triggerLocks.has(symbol)) return;
  triggerLocks.add(symbol);
  try {
    const spec = derivFeed.getInstrument(symbol);
    if (!spec) return;

    // 1. Check Pending Orders on this symbol
    const pendingRows = await query<any>(
      `SELECT * FROM terminal_orders WHERE symbol = $1 AND status = 'pending' ORDER BY id ASC`,
      [symbol]
    );

    for (const ord of pendingRows) {
      const type = String(ord.type) as Mt5OrderType;
      const triggerPrice = Number(ord.requested_price);
      const limitPrice = ord.limit_price !== null && ord.limit_price !== undefined ? Number(ord.limit_price) : null;
      const side: Mt5Side = ord.side === 'sell' ? 'sell' : 'buy';

      if (type === 'buy_stop_limit' && !ord.stop_triggered_at) {
        if (quote.ask >= triggerPrice) {
          await execute(
            `UPDATE terminal_orders SET type = 'buy_limit', requested_price = $1, stop_triggered_at = NOW(), updated_at = NOW()
             WHERE id = $2 AND status = 'pending'`,
            [limitPrice ?? triggerPrice, ord.id]
          );
          await appendJournalLog({
            userId: Number(ord.user_id),
            accountId: Number(ord.account_id),
            source: 'Orders',
            message: `Buy Stop Limit #${ord.ticket_number} activated -> Buy Limit @ ${(limitPrice ?? triggerPrice).toFixed(spec.digits)}`,
          });
        }
        continue;
      }

      if (type === 'sell_stop_limit' && !ord.stop_triggered_at) {
        if (quote.bid <= triggerPrice) {
          await execute(
            `UPDATE terminal_orders SET type = 'sell_limit', requested_price = $1, stop_triggered_at = NOW(), updated_at = NOW()
             WHERE id = $2 AND status = 'pending'`,
            [limitPrice ?? triggerPrice, ord.id]
          );
          await appendJournalLog({
            userId: Number(ord.user_id),
            accountId: Number(ord.account_id),
            source: 'Orders',
            message: `Sell Stop Limit #${ord.ticket_number} activated -> Sell Limit @ ${(limitPrice ?? triggerPrice).toFixed(spec.digits)}`,
          });
        }
        continue;
      }

      let shouldFill = false;
      let fillPrice = getFillPrice(side, quote);
      if (type === 'buy_limit' && quote.ask <= triggerPrice) shouldFill = true;
      if (type === 'sell_limit' && quote.bid >= triggerPrice) shouldFill = true;
      if (type === 'buy_stop' && quote.ask >= triggerPrice) shouldFill = true;
      if (type === 'sell_stop' && quote.bid <= triggerPrice) shouldFill = true;

      if (shouldFill) {
        await withTransaction(async (client) => {
          const locked = await client.query(
            `UPDATE terminal_orders SET status = 'filled', filled_price = $1, filled_at = NOW(), updated_at = NOW()
             WHERE id = $2 AND status = 'pending' RETURNING *`,
            [fillPrice, ord.id]
          );
          if (locked.rows.length === 0) return;
          const posTicket = generateTicketNumber();
          const dealTicket = generateTicketNumber() + 1;
          await client.query(
            `INSERT INTO terminal_positions (
               ticket_number, account_id, user_id, order_id, symbol, side, volume,
               open_price, current_price, stop_loss, take_profit, swap, commission, profit, comment
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,0,0,$12)`,
            [
              posTicket,
              ord.account_id,
              ord.user_id,
              ord.id,
              symbol,
              side,
              Number(ord.volume),
              fillPrice,
              getExitPrice(side, quote),
              ord.stop_loss,
              ord.take_profit,
              String(ord.comment || ''),
            ]
          );
          await client.query(
            `INSERT INTO terminal_history_deals (
               deal_ticket, order_ticket, position_ticket, account_id, user_id, symbol, side, entry_type,
               volume, open_price, close_price, stop_loss, take_profit, swap, commission, profit, comment
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,'in',$8,$9,$9,$10,$11,0,0,0,$12)`,
            [
              dealTicket,
              ord.ticket_number,
              posTicket,
              ord.account_id,
              ord.user_id,
              symbol,
              side,
              Number(ord.volume),
              fillPrice,
              ord.stop_loss,
              ord.take_profit,
              `Triggered ${type}`,
            ]
          );
          const accRes = await client.query(
            `SELECT * FROM terminal_accounts WHERE id = $1 AND user_id = $2`,
            [ord.account_id, ord.user_id]
          );
          if (accRes.rows.length > 0) {
            const acc = accRes.rows[0];
            await syncLinkedMetaT5StateInTx(
              client,
              acc,
              null,
              String(acc.currency || 'USD'),
              Number(acc.leverage || 1000)
            ).catch(() => {});
          }
        });
        const overview = await getAccountOverview(Number(ord.user_id), Number(ord.account_id));
        emitTerminalAccountSync(Number(ord.user_id), Number(ord.account_id), overview);
      }
    }

    // 2. Check Open Positions for SL/TP triggers
    const posRows = await query<any>(
      `SELECT * FROM terminal_positions WHERE symbol = $1`,
      [symbol]
    );
    const touchedAccounts = new Set<string>();
    const managedPosIdsCache = new Map<number, Set<number>>();
    for (const pos of posRows) {
      const aid = Number(pos.account_id);
      if (!managedPosIdsCache.has(aid)) {
        managedPosIdsCache.set(aid, await getManagedBotPositionIds(aid));
      }
      if (managedPosIdsCache.get(aid)!.has(Number(pos.id))) {
        continue;
      }
      const side: Mt5Side = pos.side === 'sell' ? 'sell' : 'buy';
      const exitPrice = getExitPrice(side, quote);
      const sl = pos.stop_loss !== null && pos.stop_loss !== undefined ? Number(pos.stop_loss) : null;
      const tp = pos.take_profit !== null && pos.take_profit !== undefined ? Number(pos.take_profit) : null;

      let reason: string | null = null;
      if (side === 'buy') {
        if (sl !== null && exitPrice <= sl) reason = 'Stop Loss';
        else if (tp !== null && exitPrice >= tp) reason = 'Take Profit';
      } else {
        if (sl !== null && exitPrice >= sl) reason = 'Stop Loss';
        else if (tp !== null && exitPrice <= tp) reason = 'Take Profit';
      }

      if (reason) {
        await closeTerminalPosition({
          userId: Number(pos.user_id),
          positionId: Number(pos.id),
          reason,
          overrideClosePrice: exitPrice,
          adminBypass: true,
        });
      } else {
        touchedAccounts.add(`${pos.user_id}:${pos.account_id}`);
      }
    }

    // 3. Emit live equity snapshots & enforce Stop-Out (margin level <= 20%)
    for (const pair of touchedAccounts) {
      const [uidStr, aidStr] = pair.split(':');
      const uid = Number(uidStr);
      const aid = Number(aidStr);
      const overview = await getAccountOverview(uid, aid);
      if (overview.metrics.margin > 0 && overview.metrics.marginLevelPct <= 20 && overview.positions.length > 0) {
        const worst = [...overview.positions].sort((a, b) => a.profit - b.profit)[0];
        if (worst) {
          await closeTerminalPosition({
            userId: uid,
            positionId: worst.id,
            reason: 'Stop Out (20%)',
            adminBypass: true,
          });
          continue;
        }
      }
      terminalEvents.emit('account:equity', {
        userId: uid,
        accountId: aid,
        metrics: overview.metrics,
        positions: overview.positions,
      });
    }
  } catch {
    // keep feed loop resilient
  } finally {
    triggerLocks.delete(symbol);
  }
}

let engineHookInstalled = false;
export function initTerminalEngine(): void {
  if (engineHookInstalled) return;
  engineHookInstalled = true;
  derivFeed.onTick((quote) => {
    void processTickTriggers(quote.symbol, quote);
  });
}
