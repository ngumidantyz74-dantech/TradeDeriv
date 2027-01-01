import { EventEmitter } from 'node:events';
import type { PoolClient } from 'pg';
import { config } from '../config.ts';
import { query, queryOne, withTransaction } from '../db.ts';
import { computeRequestFingerprint, fromCents, generateUid, toCents } from './crypto.ts';
import {
  type BrokerInstrumentSpec,
  calculateCommission,
  calculateRequiredMargin,
  calculateUnrealizedPnl,
  getBrokerInstrument,
  getValidatedBrokerQuote,
  roundPrice,
  seedBrokerInstruments,
  validateVolume,
} from './instruments.ts';
import {
  appendMetaT5AuditLog,
  assertIdempotencyKey,
  assertUserCanTransact,
  checkIdempotencyTx,
  getBrokerIdentityForAccount,
  type MetaT5AccountRow,
  MetaT5Error,
  registerBrokerEventPublisher,
  serializeMetaT5Account,
} from './service.ts';

export type BrokerOrderType = 'MARKET' | 'BUY_LIMIT' | 'SELL_LIMIT' | 'BUY_STOP' | 'SELL_STOP';
export type BrokerSide = 'BUY' | 'SELL';
export type BrokerCloseReason = 'manual' | 'partial_close' | 'sl' | 'tp' | 'stop_out' | 'admin';

export interface PersistedBrokerEvent {
  eventSeq: number;
  eventUid: string;
  accountRef: string;
  accountSeq: number;
  userId: number;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface SerializedBrokerOrder {
  orderUid: string;
  accountRef: string;
  userId: number;
  symbol: string;
  orderType: BrokerOrderType;
  side: BrokerSide;
  volume: number;
  requestedPrice: number | null;
  triggerPrice: number | null;
  executedPrice: number | null;
  sl: number | null;
  tp: number | null;
  slippageMaxPoints: number;
  status: string;
  rejectionReason: string;
  positionUid: string | null;
  comment: string;
  quoteEpoch: number | null;
  quoteSource: string;
  createdAt: string;
  updatedAt: string;
  filledAt: string | null;
  cancelledAt: string | null;
}

export interface SerializedBrokerPosition {
  positionUid: string;
  accountRef: string;
  userId: number;
  symbol: string;
  side: BrokerSide;
  initialVolume: number;
  openVolume: number;
  contractSize: number;
  openPrice: number;
  currentPrice: number;
  closePrice: number | null;
  sl: number | null;
  tp: number | null;
  marginRequired: number;
  commissionPaid: number;
  swapAccrued: number;
  realizedPnl: number;
  unrealizedPnl: number;
  leverageUsed: number;
  status: 'open' | 'closed';
  closeReason: string;
  openOrderUid: string;
  comment: string;
  openedAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface SerializedBrokerDeal {
  dealUid: string;
  positionUid: string | null;
  orderUid: string | null;
  accountRef: string;
  userId: number;
  symbol: string;
  dealType: string;
  side: BrokerSide;
  volume: number;
  price: number;
  bid: number;
  ask: number;
  spread: number;
  quoteEpoch: number | null;
  quoteSource: string;
  grossPnl: number;
  commission: number;
  swap: number;
  netPnl: number;
  balanceAfter: number;
  ledgerEntryUid: string | null;
  actorType: string;
  actorId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

// In-process post-commit event bus consumed by server/metat5/realtime.ts (/ws/metat5)
export const brokerEventEmitter = new EventEmitter();
brokerEventEmitter.setMaxListeners(50);

const SNAPSHOT_CACHE_TTL_MS = 3_000;
type BrokerSnapshotResult = Awaited<ReturnType<typeof getBrokerAccountSnapshotUncached>>;
const snapshotCache = new Map<string, { expiresAt: number; value: BrokerSnapshotResult }>();
const snapshotInFlight = new Map<string, Promise<BrokerSnapshotResult>>();

export function invalidateBrokerSnapshotCache(accountRef?: string): void {
  if (!accountRef) {
    snapshotCache.clear();
    return;
  }
  snapshotCache.delete(accountRef.toUpperCase());
}

function emitPostCommitEvents(events: PersistedBrokerEvent[]): void {
  for (const evt of events) {
    invalidateBrokerSnapshotCache(evt.accountRef);
    brokerEventEmitter.emit('broker_event', evt);
  }
}

registerBrokerEventPublisher(emitPostCommitEvents);

function serializeOrder(row: any): SerializedBrokerOrder {
  return {
    orderUid: row.order_uid,
    accountRef: row.metat5_account_ref,
    userId: Number(row.user_id),
    symbol: row.symbol,
    orderType: row.order_type as BrokerOrderType,
    side: row.side as BrokerSide,
    volume: Number(row.volume),
    requestedPrice: row.requested_price !== null && row.requested_price !== undefined ? Number(row.requested_price) : null,
    triggerPrice: row.trigger_price !== null && row.trigger_price !== undefined ? Number(row.trigger_price) : null,
    executedPrice: row.executed_price !== null && row.executed_price !== undefined ? Number(row.executed_price) : null,
    sl: row.sl !== null && row.sl !== undefined ? Number(row.sl) : null,
    tp: row.tp !== null && row.tp !== undefined ? Number(row.tp) : null,
    slippageMaxPoints: Number(row.slippage_max_points || 0),
    status: row.status,
    rejectionReason: row.rejection_reason || '',
    positionUid: row.position_uid || null,
    comment: row.comment || '',
    quoteEpoch: row.quote_epoch !== null && row.quote_epoch !== undefined ? Number(row.quote_epoch) : null,
    quoteSource: row.quote_source || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    filledAt: row.filled_at || null,
    cancelledAt: row.cancelled_at || null,
  };
}

function serializePosition(row: any): SerializedBrokerPosition {
  return {
    positionUid: row.position_uid,
    accountRef: row.metat5_account_ref,
    userId: Number(row.user_id),
    symbol: row.symbol,
    side: row.side as BrokerSide,
    initialVolume: Number(row.initial_volume),
    openVolume: Number(row.open_volume),
    contractSize: Number(row.contract_size),
    openPrice: Number(row.open_price),
    currentPrice: Number(row.current_price || 0),
    closePrice: row.close_price !== null && row.close_price !== undefined ? Number(row.close_price) : null,
    sl: row.sl !== null && row.sl !== undefined ? Number(row.sl) : null,
    tp: row.tp !== null && row.tp !== undefined ? Number(row.tp) : null,
    marginRequired: Number(row.margin_required || 0),
    commissionPaid: Number(row.commission_paid || 0),
    swapAccrued: Number(row.swap_accrued || 0),
    realizedPnl: Number(row.realized_pnl || 0),
    unrealizedPnl: Number(row.unrealized_pnl || 0),
    leverageUsed: Number(row.leverage_used || 1000),
    status: row.status === 'closed' ? 'closed' : 'open',
    closeReason: row.close_reason || '',
    openOrderUid: row.open_order_uid,
    comment: row.comment || '',
    openedAt: row.opened_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at || null,
  };
}

function serializeDeal(row: any): SerializedBrokerDeal {
  return {
    dealUid: row.deal_uid,
    positionUid: row.position_uid || null,
    orderUid: row.order_uid || null,
    accountRef: row.metat5_account_ref,
    userId: Number(row.user_id),
    symbol: row.symbol,
    dealType: row.deal_type,
    side: row.side as BrokerSide,
    volume: Number(row.volume),
    price: Number(row.price),
    bid: Number(row.bid || 0),
    ask: Number(row.ask || 0),
    spread: Number(row.spread || 0),
    quoteEpoch: row.quote_epoch !== null && row.quote_epoch !== undefined ? Number(row.quote_epoch) : null,
    quoteSource: row.quote_source || '',
    grossPnl: Number(row.gross_pnl || 0),
    commission: Number(row.commission || 0),
    swap: Number(row.swap || 0),
    netPnl: Number(row.net_pnl || 0),
    balanceAfter: Number(row.balance_after || 0),
    ledgerEntryUid: row.ledger_entry_uid || null,
    actorType: row.actor_type,
    actorId: row.actor_id,
    metadata: row.metadata_json || {},
    createdAt: row.created_at,
  };
}

async function appendBrokerEventTx(
  client: PoolClient,
  params: {
    accountId: number;
    accountRef: string;
    userId: number;
    eventType: string;
    payload: Record<string, unknown>;
  }
): Promise<PersistedBrokerEvent> {
  const seqRes = await client.query<{ account_event_seq: string | number }>(
    `UPDATE metat5_accounts
     SET account_event_seq = COALESCE(account_event_seq, 0) + 1
     WHERE id = $1
     RETURNING account_event_seq`,
    [params.accountId]
  );
  const accountSeq = Number(seqRes.rows[0]?.account_event_seq || 1);
  const eventUid = generateUid('m5evt');
  const inserted = await client.query<{ event_seq: string | number; created_at: string }>(
    `INSERT INTO metat5_broker_events (
      event_uid, metat5_account_ref, account_seq, user_id, event_type, payload_json
    ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
    RETURNING event_seq, created_at`,
    [eventUid, params.accountRef, accountSeq, params.userId, params.eventType, JSON.stringify(params.payload)]
  );
  return {
    eventSeq: Number(inserted.rows[0].event_seq),
    eventUid,
    accountRef: params.accountRef,
    accountSeq,
    userId: params.userId,
    eventType: params.eventType,
    payload: params.payload,
    createdAt: inserted.rows[0].created_at,
  };
}

async function syncConnectedAccountBalanceTx(
  client: PoolClient,
  connectedAccountId: number | null,
  balance: number
): Promise<void> {
  if (!connectedAccountId) return;
  const formatted = fromCents(toCents(balance)).toFixed(2);
  await client.query(
    `UPDATE connected_accounts
     SET balance = $1, last_known_balance = $1, updated_at = NOW()
     WHERE id = $2`,
    [formatted, connectedAccountId]
  );
}

async function insertLedgerEntryTx(
  client: PoolClient,
  params: {
    account: MetaT5AccountRow;
    entryType: 'realized_pnl' | 'commission' | 'swap' | 'stop_out' | 'margin_lock' | 'margin_release';
    signedAmount: number;
    balanceBefore: number;
    balanceAfter: number;
    reservedBefore: number;
    reservedAfter: number;
    referenceId: string;
    idempotencyKey?: string | null;
    fingerprint?: string | null;
    actorType: 'user' | 'service' | 'admin' | 'system';
    actorId: string;
    metadata?: Record<string, unknown>;
  }
): Promise<string> {
  const entryUid = generateUid('m5led');
  const absAmt = Math.abs(fromCents(toCents(params.signedAmount)));
  const signedAmt = fromCents(toCents(params.signedAmount));
  const direction = signedAmt > 0 ? 'credit' : signedAmt < 0 ? 'debit' : 'neutral';

  await client.query(
    `INSERT INTO metat5_ledger_entries (
      entry_uid, metat5_account_id, metat5_account_ref, user_id,
      entry_type, direction, amount, signed_amount,
      balance_before, balance_after, reserved_margin_before, reserved_margin_after,
      currency, source_bucket, idempotency_key, request_fingerprint, reference_id,
      actor_type, actor_id, metadata_json
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20::jsonb)`,
    [
      entryUid,
      params.account.id,
      params.account.metat5_account_ref,
      params.account.user_id,
      params.entryType,
      direction,
      absAmt.toFixed(2),
      signedAmt.toFixed(2),
      fromCents(toCents(params.balanceBefore)).toFixed(2),
      fromCents(toCents(params.balanceAfter)).toFixed(2),
      fromCents(toCents(params.reservedBefore)).toFixed(2),
      fromCents(toCents(params.reservedAfter)).toFixed(2),
      params.account.currency || 'USD',
      params.account.wallet_bucket || 'mt5_standard',
      params.idempotencyKey || null,
      params.fingerprint || null,
      params.referenceId.slice(0, 120),
      params.actorType,
      String(params.actorId || 'broker').slice(0, 120),
      JSON.stringify(params.metadata || {}),
    ]
  );
  return entryUid;
}

function validateSlTp(params: {
  spec: BrokerInstrumentSpec;
  side: BrokerSide;
  referencePrice: number;
  sl?: number | null;
  tp?: number | null;
}): { sl: number | null; tp: number | null } {
  const minDist = params.spec.stopsLevelPoints * params.spec.pipSize;
  let sl: number | null = null;
  let tp: number | null = null;

  if (params.sl !== undefined && params.sl !== null && params.sl !== 0) {
    const parsedSl = Number(params.sl);
    if (!Number.isFinite(parsedSl) || parsedSl <= 0) {
      throw new MetaT5Error(400, 'INVALID_SL', 'Stop loss must be a positive price.');
    }
    if (params.side === 'BUY' && parsedSl >= params.referencePrice - minDist + 1e-12) {
      throw new MetaT5Error(
        400,
        'INVALID_SL',
        `BUY stop loss (${parsedSl}) must be below ${params.referencePrice} by at least ${params.spec.stopsLevelPoints} points.`
      );
    }
    if (params.side === 'SELL' && parsedSl <= params.referencePrice + minDist - 1e-12) {
      throw new MetaT5Error(
        400,
        'INVALID_SL',
        `SELL stop loss (${parsedSl}) must be above ${params.referencePrice} by at least ${params.spec.stopsLevelPoints} points.`
      );
    }
    sl = roundPrice(parsedSl, params.spec.digits);
  }

  if (params.tp !== undefined && params.tp !== null && params.tp !== 0) {
    const parsedTp = Number(params.tp);
    if (!Number.isFinite(parsedTp) || parsedTp <= 0) {
      throw new MetaT5Error(400, 'INVALID_TP', 'Take profit must be a positive price.');
    }
    if (params.side === 'BUY' && parsedTp <= params.referencePrice + minDist - 1e-12) {
      throw new MetaT5Error(
        400,
        'INVALID_TP',
        `BUY take profit (${parsedTp}) must be above ${params.referencePrice} by at least ${params.spec.stopsLevelPoints} points.`
      );
    }
    if (params.side === 'SELL' && parsedTp >= params.referencePrice - minDist + 1e-12) {
      throw new MetaT5Error(
        400,
        'INVALID_TP',
        `SELL take profit (${parsedTp}) must be below ${params.referencePrice} by at least ${params.spec.stopsLevelPoints} points.`
      );
    }
    tp = roundPrice(parsedTp, params.spec.digits);
  }

  return { sl, tp };
}

function deriveSideForOrderType(orderType: BrokerOrderType, explicitSide?: unknown): BrokerSide {
  if (orderType === 'BUY_LIMIT' || orderType === 'BUY_STOP') return 'BUY';
  if (orderType === 'SELL_LIMIT' || orderType === 'SELL_STOP') return 'SELL';
  const s = String(explicitSide || '').trim().toUpperCase();
  if (s === 'BUY' || s === 'SELL') return s;
  throw new MetaT5Error(400, 'INVALID_SIDE', 'Market order side must be BUY or SELL.');
}

async function recomputeAccountMetricsTx(
  client: PoolClient,
  account: MetaT5AccountRow
): Promise<{
  account: MetaT5AccountRow;
  marginLevelPct: number | null;
  freeMargin: number;
  openPositionsCount: number;
}> {
  const aggRes = await client.query<{
    cnt: string | number;
    margin_sum: string | number;
    upnl_sum: string | number;
  }>(
    `SELECT COUNT(*) AS cnt,
            COALESCE(SUM(margin_required), 0) AS margin_sum,
            COALESCE(SUM(unrealized_pnl), 0) AS upnl_sum
     FROM metat5_positions
     WHERE metat5_account_id = $1 AND status = 'open'`,
    [account.id]
  );
  const openPositionsCount = Number(aggRes.rows[0]?.cnt || 0);
  const reservedCents = toCents(Number(aggRes.rows[0]?.margin_sum || 0));
  const upnlCents = toCents(Number(aggRes.rows[0]?.upnl_sum || 0));
  const balanceCents = toCents(Number(account.allocated_balance || 0));
  const equityCents = balanceCents + upnlCents;

  const updatedRes = await client.query<MetaT5AccountRow>(
    `UPDATE metat5_accounts
     SET reserved_margin = $1, unrealized_pnl = $2, equity = $3,
         sync_sequence = COALESCE(sync_sequence, 0) + 1, updated_at = NOW()
     WHERE id = $4
     RETURNING *`,
    [
      fromCents(reservedCents).toFixed(2),
      fromCents(upnlCents).toFixed(2),
      fromCents(equityCents).toFixed(2),
      account.id,
    ]
  );
  const updated = updatedRes.rows[0];
  const freeMargin = fromCents(Math.max(0, equityCents - reservedCents));
  const marginLevelPct =
    reservedCents > 0 ? Number(((equityCents / reservedCents) * 100).toFixed(2)) : null;

  return { account: updated, marginLevelPct, freeMargin, openPositionsCount };
}

function buildAccountSummaryPayload(
  account: MetaT5AccountRow,
  marginLevelPct: number | null,
  freeMargin: number,
  openPositionsCount: number
): Record<string, unknown> {
  const serialized = serializeMetaT5Account(account);
  const reservedMargin = fromCents(toCents(Number(account.reserved_margin || 0)));
  return {
    ...serialized,
    reservedMargin,
    margin: reservedMargin,
    marginUsed: reservedMargin,
    floatingPnl: Number(serialized.unrealizedPnl || 0),
    freeMargin,
    marginLevel: marginLevelPct,
    marginLevelPct,
    marginMode: serialized.marginMode,
    region: serialized.serverRegion,
    cfdAccountId: serialized.metat5AccountRef,
    tradeDerivUserId: serialized.externalUserId,
    openPositionsCount,
    accountEventSeq: Number((account as any).account_event_seq || 0),
    marginCallPct: config.metat5.marginCallPct,
    stopOutPct: config.metat5.stopOutPct,
  };
}

/**
 * Returns authoritative live broker snapshot for an account including positions, pending orders,
 * recent deals, margin metrics, and latest event sequence for WebSocket resync.
 */
export async function getBrokerAccountSnapshot(accountRef: string, opts?: { userId?: number }) {
  const key = String(accountRef || '').trim().toUpperCase();
  const cached = snapshotCache.get(key);
  let snapshot: BrokerSnapshotResult;
  if (cached && cached.expiresAt > Date.now()) {
    snapshot = cached.value;
  } else {
    let task = snapshotInFlight.get(key);
    if (!task) {
      task = getBrokerAccountSnapshotUncached(key)
        .then((val) => {
          snapshotCache.set(key, { expiresAt: Date.now() + SNAPSHOT_CACHE_TTL_MS, value: val });
          return val;
        })
        .finally(() => {
          snapshotInFlight.delete(key);
        });
      snapshotInFlight.set(key, task);
    }
    snapshot = await task;
  }

  if (opts?.userId !== undefined && Number(snapshot.account.externalUserId) !== opts.userId) {
    console.warn('[METAT5] Ownership rejected', {
      op: 'snapshot',
      code: 'ACCOUNT_OWNERSHIP_MISMATCH',
      accountRef,
      expectedUserId: opts.userId,
    });
    throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to this user.');
  }
  return snapshot;
}

async function getBrokerAccountSnapshotUncached(accountRef: string) {
  const acctRow = await queryOne<MetaT5AccountRow & { u_full_name?: string | null }>(
    `SELECT m.*, u.full_name AS u_full_name
     FROM metat5_accounts m
     JOIN users u ON u.id = m.user_id
     WHERE m.metat5_account_ref = $1`,
    [accountRef]
  );
  if (!acctRow) {
    throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
  }

  const [positionsRows, ordersRows, dealsRows, maxSeqRow] = await Promise.all([
    query<any>(
      `SELECT * FROM metat5_positions
       WHERE metat5_account_ref = $1 AND status = 'open'
       ORDER BY id DESC`,
      [accountRef]
    ),
    query<any>(
      `SELECT * FROM metat5_orders
       WHERE metat5_account_ref = $1 AND status = 'pending'
       ORDER BY id DESC`,
      [accountRef]
    ),
    query<any>(
      `SELECT * FROM metat5_deals
       WHERE metat5_account_ref = $1
       ORDER BY id DESC
       LIMIT 50`,
      [accountRef]
    ),
    queryOne<{ max_seq: string | number }>(
      `SELECT COALESCE(MAX(event_seq), 0) AS max_seq FROM metat5_broker_events WHERE metat5_account_ref = $1`,
      [accountRef]
    ),
  ]);

  // Refresh live unrealized PnL read-only (does not mutate DB on read)
  let liveUpnlCents = 0;
  let liveMarginCents = 0;
  const openPositions = await Promise.all(
    positionsRows.map(async (row) => {
      const serialized = serializePosition(row);
      liveMarginCents += toCents(serialized.marginRequired);
      try {
        const spec = await getBrokerInstrument(serialized.symbol);
        const quote = await getValidatedBrokerQuote(spec, { allowStale: true, fetchIfMissing: false });
        const mark = serialized.side === 'BUY' ? quote.bid : quote.ask;
        const upnl = calculateUnrealizedPnl({
          spec,
          side: serialized.side,
          volume: serialized.openVolume,
          openPrice: serialized.openPrice,
          markPrice: mark,
        });
        serialized.currentPrice = mark;
        serialized.unrealizedPnl = upnl;
        liveUpnlCents += toCents(upnl);
      } catch {
        liveUpnlCents += toCents(serialized.unrealizedPnl);
      }
      return serialized;
    })
  );

  const balanceCents = toCents(Number(acctRow.allocated_balance || 0));
  const equityCents = balanceCents + liveUpnlCents;
  const freeMarginCents = Math.max(0, equityCents - liveMarginCents);
  const marginLevelPct =
    liveMarginCents > 0 ? Number(((equityCents / liveMarginCents) * 100).toFixed(2)) : null;

  const brokerIdentity = getBrokerIdentityForAccount(Boolean(acctRow.is_virtual));
  const serializedBase = serializeMetaT5Account(acctRow);
  const liveMargin = fromCents(liveMarginCents);
  const liveUpnl = fromCents(liveUpnlCents);
  const liveEquity = fromCents(equityCents);
  const liveFreeMargin = fromCents(freeMarginCents);

  return {
    broker: {
      companyName: brokerIdentity.companyName,
      brokerName: brokerIdentity.brokerName,
      server: brokerIdentity.server,
      serverName: brokerIdentity.serverName,
      serverRegion: brokerIdentity.serverRegion,
      region: brokerIdentity.serverRegion,
      environment: brokerIdentity.environment,
    },
    account: {
      ...serializedBase,
      reservedMargin: liveMargin,
      margin: liveMargin,
      marginUsed: liveMargin,
      unrealizedPnl: liveUpnl,
      floatingPnl: liveUpnl,
      equity: liveEquity,
      freeMargin: liveFreeMargin,
      marginLevel: marginLevelPct,
      marginLevelPct,
      marginMode: serializedBase.marginMode,
      region: brokerIdentity.serverRegion,
      cfdAccountId: serializedBase.metat5AccountRef,
      tradeDerivUserId: serializedBase.externalUserId,
      marginCallPct: config.metat5.marginCallPct,
      stopOutPct: config.metat5.stopOutPct,
    },
    openPositions,
    pendingOrders: ordersRows.map(serializeOrder),
    recentDeals: dealsRows.map(serializeDeal),
    latestEventSeq: Number(maxSeqRow?.max_seq || 0),
    accountEventSeq: Number((acctRow as any).account_event_seq || 0),
  };
}

/**
 * Core atomic market/pending order submission.
 * Enforces idempotency, ownership, instrument rules, live quote staleness/market-closure,
 * slippage tolerance, SL/TP distance, margin availability, commission debit, and append-only ledger integrity.
 */
export async function submitBrokerOrder(params: {
  accountRef: string;
  userId?: number;
  symbol: string;
  orderType: unknown;
  side?: unknown;
  volume: unknown;
  triggerPrice?: unknown;
  requestedPrice?: unknown;
  slippageMaxPoints?: unknown;
  sl?: unknown;
  tp?: unknown;
  comment?: unknown;
  idempotencyKey: unknown;
  actorType: 'user' | 'service' | 'admin';
  actorId: string;
  ipAddress?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const idemKey = assertIdempotencyKey(params.idempotencyKey);
  const rawOrderType = String(params.orderType || 'MARKET').trim().toUpperCase();
  const validTypes: BrokerOrderType[] = ['MARKET', 'BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP'];
  if (!validTypes.includes(rawOrderType as BrokerOrderType)) {
    throw new MetaT5Error(400, 'INVALID_ORDER_TYPE', `Unsupported orderType "${rawOrderType}".`);
  }
  const orderType = rawOrderType as BrokerOrderType;
  const side = deriveSideForOrderType(orderType, params.side);

  const spec = await getBrokerInstrument(params.symbol);
  if (!spec.isTradable) {
    throw new MetaT5Error(409, 'SYMBOL_NOT_TRADABLE', `Trading is currently disabled for ${spec.symbol}.`);
  }
  const volume = validateVolume(spec, params.volume);
  const comment = String(params.comment || '').trim().slice(0, 160);
  const slippageMaxPoints =
    params.slippageMaxPoints !== undefined && Number.isFinite(Number(params.slippageMaxPoints))
      ? Math.max(0, Math.min(5000, Number(params.slippageMaxPoints)))
      : Math.min(spec.slippageMaxPoints, config.metat5.defaultSlippagePoints);

  const fingerprint = computeRequestFingerprint({
    op: 'broker_order',
    accountRef: params.accountRef,
    symbol: spec.symbol,
    orderType,
    side,
    volume,
    triggerPrice: params.triggerPrice ?? null,
    requestedPrice: params.requestedPrice ?? null,
    sl: params.sl ?? null,
    tp: params.tp ?? null,
  });

  // Obtain validated live quote BEFORE opening DB transaction so network waits never hold row locks
  const quote = await getValidatedBrokerQuote(spec, { fetchIfMissing: true });

  const eventsToEmit: PersistedBrokerEvent[] = [];

  const result = await withTransaction(async (client) => {
    const replay = await checkIdempotencyTx(client, 'broker_order', idemKey, fingerprint);
    if (replay) return replay;

    const acctRes = await client.query<MetaT5AccountRow>(
      'SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1 FOR UPDATE',
      [params.accountRef]
    );
    const account = acctRes.rows[0];
    if (!account) {
      throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
    }
    if (params.userId !== undefined && Number(account.user_id) !== params.userId) {
      console.warn('[METAT5] Ownership rejected', {
        op: 'submit_order',
        code: 'ACCOUNT_OWNERSHIP_MISMATCH',
        accountRef: params.accountRef,
        expectedUserId: params.userId,
      });
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to the authenticated user.');
    }
    if (account.status !== 'active') {
      throw new MetaT5Error(403, 'ACCOUNT_NOT_ACTIVE', `CFD account is ${account.status}.`);
    }

    const userRes = await client.query<any>(
      `SELECT status, locked_until, COALESCE(trading_suspended, FALSE) AS trading_suspended
       FROM users WHERE id = $1`,
      [account.user_id]
    );
    if (!userRes.rows[0]) {
      throw new MetaT5Error(404, 'USER_NOT_FOUND', 'Account owner not found.');
    }
    assertUserCanTransact(userRes.rows[0], 'trade');

    const { marginLevelPct: _ml, freeMargin: currentFreeMargin } = await recomputeAccountMetricsTx(client, account);

    // Handle PENDING orders (BUY_LIMIT, SELL_LIMIT, BUY_STOP, SELL_STOP)
    if (orderType !== 'MARKET') {
      const triggerRaw = Number(params.triggerPrice);
      if (!Number.isFinite(triggerRaw) || triggerRaw <= 0) {
        throw new MetaT5Error(400, 'INVALID_TRIGGER_PRICE', 'Pending orders require a positive triggerPrice.');
      }
      const triggerPrice = roundPrice(triggerRaw, spec.digits);

      if (orderType === 'BUY_LIMIT' && triggerPrice >= quote.ask) {
        throw new MetaT5Error(400, 'INVALID_TRIGGER_PRICE', `BUY_LIMIT triggerPrice (${triggerPrice}) must be below current ask (${quote.ask}).`);
      }
      if (orderType === 'SELL_LIMIT' && triggerPrice <= quote.bid) {
        throw new MetaT5Error(400, 'INVALID_TRIGGER_PRICE', `SELL_LIMIT triggerPrice (${triggerPrice}) must be above current bid (${quote.bid}).`);
      }
      if (orderType === 'BUY_STOP' && triggerPrice <= quote.ask) {
        throw new MetaT5Error(400, 'INVALID_TRIGGER_PRICE', `BUY_STOP triggerPrice (${triggerPrice}) must be above current ask (${quote.ask}).`);
      }
      if (orderType === 'SELL_STOP' && triggerPrice >= quote.bid) {
        throw new MetaT5Error(400, 'INVALID_TRIGGER_PRICE', `SELL_STOP triggerPrice (${triggerPrice}) must be below current bid (${quote.bid}).`);
      }

      const { sl, tp } = validateSlTp({
        spec,
        side,
        referencePrice: triggerPrice,
        sl: params.sl !== undefined && params.sl !== null ? Number(params.sl) : null,
        tp: params.tp !== undefined && params.tp !== null ? Number(params.tp) : null,
      });

      const { marginRequired } = calculateRequiredMargin({
        spec,
        volume,
        price: triggerPrice,
        accountLeverage: Number(account.leverage || 1000),
      });
      if (toCents(currentFreeMargin) < toCents(marginRequired)) {
        throw new MetaT5Error(
          409,
          'INSUFFICIENT_MARGIN',
          `Insufficient free margin (${currentFreeMargin.toFixed(2)}) for estimated margin requirement (${marginRequired.toFixed(2)}).`
        );
      }

      const orderUid = generateUid('m5ord');
      const insertedOrder = await client.query<any>(
        `INSERT INTO metat5_orders (
          order_uid, metat5_account_id, metat5_account_ref, user_id, symbol,
          order_type, side, volume, requested_price, trigger_price, sl, tp,
          slippage_max_points, status, idempotency_key, request_fingerprint,
          comment, quote_epoch, quote_source, actor_type, actor_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11, $12, 'pending', $13, $14, $15, $16, $17, $18, $19)
        RETURNING *`,
        [
          orderUid,
          account.id,
          account.metat5_account_ref,
          account.user_id,
          spec.symbol,
          orderType,
          side,
          volume.toFixed(4),
          triggerPrice,
          sl,
          tp,
          slippageMaxPoints,
          idemKey,
          fingerprint,
          comment,
          quote.epoch,
          quote.source,
          params.actorType,
          params.actorId,
        ]
      );
      const order = serializeOrder(insertedOrder.rows[0]);
      eventsToEmit.push(
        await appendBrokerEventTx(client, {
          accountId: account.id,
          accountRef: account.metat5_account_ref,
          userId: Number(account.user_id),
          eventType: 'order.created',
          payload: { order },
        })
      );

      await appendMetaT5AuditLog(client, {
        eventType: 'broker_order_placed',
        actorType: params.actorType,
        actorId: params.actorId,
        userId: Number(account.user_id),
        accountRef: account.metat5_account_ref,
        ipAddress: params.ipAddress,
        outcome: 'success',
        details: { orderUid, symbol: spec.symbol, orderType, side, volume, triggerPrice },
      });

      const body = { ok: true, idempotentReplay: false, order, quote };
      await client.query(
        `INSERT INTO metat5_idempotency_keys (scope, idempotency_key, request_fingerprint, response_status, response_body_json)
         VALUES ('broker_order', $1, $2, 201, $3::jsonb)`,
        [idemKey, fingerprint, JSON.stringify(body)]
      );
      return { status: 201, body };
    }

    // MARKET order immediate fill
    const fillPrice = side === 'BUY' ? quote.ask : quote.bid;
    const requestedPrice =
      params.requestedPrice !== undefined && Number.isFinite(Number(params.requestedPrice)) && Number(params.requestedPrice) > 0
        ? roundPrice(Number(params.requestedPrice), spec.digits)
        : fillPrice;

    // Validate slippage tolerance if client supplied requestedPrice
    if (params.requestedPrice !== undefined && Number(params.requestedPrice) > 0 && slippageMaxPoints >= 0) {
      const slippagePoints = Math.abs(fillPrice - requestedPrice) / spec.pipSize;
      if (slippagePoints > slippageMaxPoints + 1e-6) {
        throw new MetaT5Error(
          409,
          'SLIPPAGE_EXCEEDED',
          `Live fill price (${fillPrice}) slipped ${slippagePoints.toFixed(1)} pts from requested (${requestedPrice}); max allowed is ${slippageMaxPoints} pts.`,
          { fillPrice, requestedPrice, slippagePoints, slippageMaxPoints }
        );
      }
    }

    const { sl, tp } = validateSlTp({
      spec,
      side,
      referencePrice: side === 'BUY' ? quote.bid : quote.ask,
      sl: params.sl !== undefined && params.sl !== null ? Number(params.sl) : null,
      tp: params.tp !== undefined && params.tp !== null ? Number(params.tp) : null,
    });

    const { marginRequired, effectiveLeverage } = calculateRequiredMargin({
      spec,
      volume,
      price: fillPrice,
      accountLeverage: Number(account.leverage || 1000),
    });
    const openCommission = calculateCommission(spec, volume);
    const totalNeededCents = toCents(marginRequired) + toCents(openCommission);

    if (toCents(currentFreeMargin) < totalNeededCents) {
      throw new MetaT5Error(
        409,
        'INSUFFICIENT_MARGIN',
        `Insufficient free margin (${currentFreeMargin.toFixed(2)}). Required: margin ${marginRequired.toFixed(2)} + commission ${openCommission.toFixed(2)}.`,
        {
          freeMargin: currentFreeMargin,
          marginRequired,
          commission: openCommission,
        }
      );
    }

    const balanceBeforeCents = toCents(Number(account.allocated_balance || 0));
    const reservedBeforeCents = toCents(Number(account.reserved_margin || 0));
    const balanceAfterCents = Math.max(0, balanceBeforeCents - toCents(openCommission));
    const actualCommDebitCents = balanceBeforeCents - balanceAfterCents;
    const balanceAfter = fromCents(balanceAfterCents);
    const actualCommDebit = fromCents(actualCommDebitCents);

    const orderUid = generateUid('m5ord');
    const positionUid = generateUid('m5pos');
    const dealUid = generateUid('m5deal');

    const insertedOrder = await client.query<any>(
      `INSERT INTO metat5_orders (
        order_uid, metat5_account_id, metat5_account_ref, user_id, symbol,
        order_type, side, volume, requested_price, executed_price, sl, tp,
        slippage_max_points, status, position_uid, idempotency_key, request_fingerprint,
        comment, quote_epoch, quote_source, actor_type, actor_id, filled_at
      ) VALUES ($1, $2, $3, $4, $5, 'MARKET', $6, $7, $8, $9, $10, $11, $12, 'filled', $13, $14, $15, $16, $17, $18, $19, $20, NOW())
      RETURNING *`,
      [
        orderUid,
        account.id,
        account.metat5_account_ref,
        account.user_id,
        spec.symbol,
        side,
        volume.toFixed(4),
        requestedPrice,
        fillPrice,
        sl,
        tp,
        slippageMaxPoints,
        positionUid,
        idemKey,
        fingerprint,
        comment,
        quote.epoch,
        quote.source,
        params.actorType,
        params.actorId,
      ]
    );

    const markPrice = side === 'BUY' ? quote.bid : quote.ask;
    const initialUpnl = calculateUnrealizedPnl({
      spec,
      side,
      volume,
      openPrice: fillPrice,
      markPrice,
    });

    const insertedPos = await client.query<any>(
      `INSERT INTO metat5_positions (
        position_uid, metat5_account_id, metat5_account_ref, user_id, symbol,
        side, initial_volume, open_volume, contract_size, open_price, current_price,
        sl, tp, margin_required, commission_paid, swap_accrued, realized_pnl, unrealized_pnl,
        leverage_used, status, open_order_uid, comment
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10, $11, $12, $13, $14, 0.00, 0.00, $15, $16, 'open', $17, $18)
      RETURNING *`,
      [
        positionUid,
        account.id,
        account.metat5_account_ref,
        account.user_id,
        spec.symbol,
        side,
        volume.toFixed(4),
        spec.contractSize,
        fillPrice,
        markPrice,
        sl,
        tp,
        marginRequired.toFixed(2),
        actualCommDebit.toFixed(2),
        initialUpnl.toFixed(2),
        effectiveLeverage,
        orderUid,
        comment,
      ]
    );

    // Update account balance (deduct opening commission)
    if (actualCommDebitCents > 0) {
      await client.query(
        'UPDATE metat5_accounts SET allocated_balance = $1, updated_at = NOW() WHERE id = $2',
        [balanceAfter.toFixed(2), account.id]
      );
      await syncConnectedAccountBalanceTx(client, account.connected_account_id, balanceAfter);
    }

    let commLedgerUid: string | null = null;
    if (actualCommDebitCents > 0) {
      commLedgerUid = await insertLedgerEntryTx(client, {
        account,
        entryType: 'commission',
        signedAmount: -actualCommDebit,
        balanceBefore: fromCents(balanceBeforeCents),
        balanceAfter,
        reservedBefore: fromCents(reservedBeforeCents),
        reservedAfter: fromCents(reservedBeforeCents) + marginRequired,
        referenceId: dealUid,
        idempotencyKey: idemKey,
        fingerprint,
        actorType: params.actorType,
        actorId: params.actorId,
        metadata: { symbol: spec.symbol, positionUid, orderUid, phase: 'open' },
      });
    }

    const insertedDeal = await client.query<any>(
      `INSERT INTO metat5_deals (
        deal_uid, position_uid, order_uid, metat5_account_id, metat5_account_ref, user_id,
        symbol, deal_type, side, volume, price, bid, ask, spread, quote_epoch, quote_source,
        gross_pnl, commission, swap, net_pnl, balance_after, ledger_entry_uid,
        idempotency_key, actor_type, actor_id, metadata_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'open', $8, $9, $10, $11, $12, $13, $14, $15, 0.00, $16, 0.00, $17, $18, $19, $20, $21, $22, $23::jsonb)
      RETURNING *`,
      [
        dealUid,
        positionUid,
        orderUid,
        account.id,
        account.metat5_account_ref,
        account.user_id,
        spec.symbol,
        side,
        volume.toFixed(4),
        fillPrice,
        quote.bid,
        quote.ask,
        quote.spread,
        quote.epoch,
        quote.source,
        actualCommDebit.toFixed(2),
        (-actualCommDebit).toFixed(2),
        balanceAfter.toFixed(2),
        commLedgerUid,
        idemKey,
        params.actorType,
        params.actorId,
        JSON.stringify({ effectiveLeverage, marginRequired }),
      ]
    );

    // Refresh authoritative account row & equity/margin
    const freshAcctRes = await client.query<MetaT5AccountRow>(
      'SELECT * FROM metat5_accounts WHERE id = $1',
      [account.id]
    );
    const metrics = await recomputeAccountMetricsTx(client, freshAcctRes.rows[0]);
    const order = serializeOrder(insertedOrder.rows[0]);
    const position = serializePosition(insertedPos.rows[0]);
    const deal = serializeDeal(insertedDeal.rows[0]);
    const accountPayload = buildAccountSummaryPayload(
      metrics.account,
      metrics.marginLevelPct,
      metrics.freeMargin,
      metrics.openPositionsCount
    );

    eventsToEmit.push(
      await appendBrokerEventTx(client, {
        accountId: account.id,
        accountRef: account.metat5_account_ref,
        userId: Number(account.user_id),
        eventType: 'order.filled',
        payload: { order, deal },
      }),
      await appendBrokerEventTx(client, {
        accountId: account.id,
        accountRef: account.metat5_account_ref,
        userId: Number(account.user_id),
        eventType: 'position.opened',
        payload: { position, deal },
      }),
      await appendBrokerEventTx(client, {
        accountId: account.id,
        accountRef: account.metat5_account_ref,
        userId: Number(account.user_id),
        eventType: 'account.updated',
        payload: { account: accountPayload },
      })
    );

    await appendMetaT5AuditLog(client, {
      eventType: 'broker_order_filled',
      actorType: params.actorType,
      actorId: params.actorId,
      userId: Number(account.user_id),
      accountRef: account.metat5_account_ref,
      ipAddress: params.ipAddress,
      outcome: 'success',
      details: { orderUid, positionUid, dealUid, symbol: spec.symbol, side, volume, fillPrice, marginRequired, commission: actualCommDebit },
    });

    const body = {
      ok: true,
      idempotentReplay: false,
      order,
      position,
      deal,
      account: accountPayload,
      quote,
    };
    await client.query(
      `INSERT INTO metat5_idempotency_keys (scope, idempotency_key, request_fingerprint, response_status, response_body_json)
       VALUES ('broker_order', $1, $2, 201, $3::jsonb)`,
      [idemKey, fingerprint, JSON.stringify(body)]
    );
    return { status: 201, body };
  });

  if (result.status === 201 && !result.body.idempotentReplay) {
    markBrokerExposureActive(spec.symbol);
  }
  emitPostCommitEvents(eventsToEmit);
  return result;
}

/**
 * Modifies SL/TP on an open position atomically with strict ownership and distance validation.
 */
export async function modifyBrokerPosition(params: {
  accountRef: string;
  positionUid: string;
  userId?: number;
  sl?: unknown;
  tp?: unknown;
  actorType: 'user' | 'service' | 'admin';
  actorId: string;
}): Promise<{ position: SerializedBrokerPosition }> {
  const eventsToEmit: PersistedBrokerEvent[] = [];

  const result = await withTransaction(async (client) => {
    const posRes = await client.query<any>(
      `SELECT * FROM metat5_positions
       WHERE position_uid = $1 AND metat5_account_ref = $2
       FOR UPDATE`,
      [params.positionUid, params.accountRef]
    );
    const pos = posRes.rows[0];
    if (!pos) {
      throw new MetaT5Error(404, 'POSITION_NOT_FOUND', 'Open position not found.');
    }
    if (params.userId !== undefined && Number(pos.user_id) !== params.userId) {
      console.warn('[METAT5] Ownership rejected', {
        op: 'modify_position',
        code: 'ACCOUNT_OWNERSHIP_MISMATCH',
        accountRef: params.accountRef,
        expectedUserId: params.userId,
      });
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Position does not belong to this user.');
    }
    if (pos.status !== 'open') {
      throw new MetaT5Error(409, 'POSITION_CLOSED', 'Cannot modify a closed position.');
    }

    const spec = await getBrokerInstrument(pos.symbol, client);
    const quote = await getValidatedBrokerQuote(spec, { allowStale: true, fetchIfMissing: false }).catch(() => null);
    const refPrice = quote ? (pos.side === 'BUY' ? quote.bid : quote.ask) : Number(pos.current_price || pos.open_price);

    const nextSlInput = params.sl === undefined ? (pos.sl !== null ? Number(pos.sl) : null) : params.sl === null || params.sl === '' || Number(params.sl) === 0 ? null : Number(params.sl);
    const nextTpInput = params.tp === undefined ? (pos.tp !== null ? Number(pos.tp) : null) : params.tp === null || params.tp === '' || Number(params.tp) === 0 ? null : Number(params.tp);

    const { sl, tp } = validateSlTp({
      spec,
      side: pos.side as BrokerSide,
      referencePrice: refPrice,
      sl: nextSlInput,
      tp: nextTpInput,
    });

    const updatedRes = await client.query<any>(
      `UPDATE metat5_positions SET sl = $1, tp = $2, updated_at = NOW() WHERE id = $3 RETURNING *`,
      [sl, tp, pos.id]
    );
    const position = serializePosition(updatedRes.rows[0]);

    eventsToEmit.push(
      await appendBrokerEventTx(client, {
        accountId: Number(pos.metat5_account_id),
        accountRef: pos.metat5_account_ref,
        userId: Number(pos.user_id),
        eventType: 'position.modified',
        payload: { position },
      })
    );

    return { position };
  });

  emitPostCommitEvents(eventsToEmit);
  return result;
}

/**
 * Modifies triggerPrice / SL / TP on a pending order.
 */
export async function modifyBrokerOrder(params: {
  accountRef: string;
  orderUid: string;
  userId?: number;
  triggerPrice?: unknown;
  sl?: unknown;
  tp?: unknown;
  actorType: 'user' | 'service' | 'admin';
  actorId: string;
}): Promise<{ order: SerializedBrokerOrder }> {
  const eventsToEmit: PersistedBrokerEvent[] = [];

  const result = await withTransaction(async (client) => {
    const ordRes = await client.query<any>(
      `SELECT * FROM metat5_orders
       WHERE order_uid = $1 AND metat5_account_ref = $2
       FOR UPDATE`,
      [params.orderUid, params.accountRef]
    );
    const ord = ordRes.rows[0];
    if (!ord) {
      throw new MetaT5Error(404, 'ORDER_NOT_FOUND', 'Pending order not found.');
    }
    if (params.userId !== undefined && Number(ord.user_id) !== params.userId) {
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Order does not belong to this user.');
    }
    if (ord.status !== 'pending') {
      throw new MetaT5Error(409, 'ORDER_NOT_PENDING', `Cannot modify order in status "${ord.status}".`);
    }

    const spec = await getBrokerInstrument(ord.symbol, client);
    const triggerPrice =
      params.triggerPrice !== undefined && Number(params.triggerPrice) > 0
        ? roundPrice(Number(params.triggerPrice), spec.digits)
        : Number(ord.trigger_price);

    const nextSlInput = params.sl === undefined ? (ord.sl !== null ? Number(ord.sl) : null) : params.sl === null || Number(params.sl) === 0 ? null : Number(params.sl);
    const nextTpInput = params.tp === undefined ? (ord.tp !== null ? Number(ord.tp) : null) : params.tp === null || Number(params.tp) === 0 ? null : Number(params.tp);

    const { sl, tp } = validateSlTp({
      spec,
      side: ord.side as BrokerSide,
      referencePrice: triggerPrice,
      sl: nextSlInput,
      tp: nextTpInput,
    });

    const updatedRes = await client.query<any>(
      `UPDATE metat5_orders
       SET trigger_price = $1, requested_price = $1, sl = $2, tp = $3, updated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [triggerPrice, sl, tp, ord.id]
    );
    const order = serializeOrder(updatedRes.rows[0]);

    eventsToEmit.push(
      await appendBrokerEventTx(client, {
        accountId: Number(ord.metat5_account_id),
        accountRef: ord.metat5_account_ref,
        userId: Number(ord.user_id),
        eventType: 'order.modified',
        payload: { order },
      })
    );

    return { order };
  });

  if (result.order?.symbol) {
    markBrokerExposureActive(result.order.symbol);
  }
  emitPostCommitEvents(eventsToEmit);
  return result;
}

/**
 * Cancels a pending order atomically.
 */
export async function cancelBrokerOrder(params: {
  accountRef: string;
  orderUid: string;
  userId?: number;
  actorType: 'user' | 'service' | 'admin';
  actorId: string;
}): Promise<{ order: SerializedBrokerOrder }> {
  const eventsToEmit: PersistedBrokerEvent[] = [];

  const result = await withTransaction(async (client) => {
    const ordRes = await client.query<any>(
      `SELECT * FROM metat5_orders
       WHERE order_uid = $1 AND metat5_account_ref = $2
       FOR UPDATE`,
      [params.orderUid, params.accountRef]
    );
    const ord = ordRes.rows[0];
    if (!ord) {
      throw new MetaT5Error(404, 'ORDER_NOT_FOUND', 'Pending order not found.');
    }
    if (params.userId !== undefined && Number(ord.user_id) !== params.userId) {
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Order does not belong to this user.');
    }
    if (ord.status !== 'pending') {
      throw new MetaT5Error(409, 'ORDER_NOT_PENDING', `Order is already "${ord.status}".`);
    }

    const updatedRes = await client.query<any>(
      `UPDATE metat5_orders
       SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [ord.id]
    );
    const order = serializeOrder(updatedRes.rows[0]);

    eventsToEmit.push(
      await appendBrokerEventTx(client, {
        accountId: Number(ord.metat5_account_id),
        accountRef: ord.metat5_account_ref,
        userId: Number(ord.user_id),
        eventType: 'order.cancelled',
        payload: { order },
      })
    );

    return { order };
  });

  emitPostCommitEvents(eventsToEmit);
  return result;
}

/**
 * Shared transactional partial/full close routine used by manual closes, SL/TP triggers, and stop-out liquidation.
 */
async function executePositionCloseTx(
  client: PoolClient,
  params: {
    account: MetaT5AccountRow;
    pos: any;
    spec: BrokerInstrumentSpec;
    closeVolume: number;
    closePrice: number;
    bid: number;
    ask: number;
    spread: number;
    quoteEpoch: number;
    quoteSource: string;
    reason: BrokerCloseReason;
    actorType: 'user' | 'service' | 'admin' | 'system';
    actorId: string;
    idempotencyKey?: string | null;
    fingerprint?: string | null;
  }
): Promise<{
  position: SerializedBrokerPosition;
  deal: SerializedBrokerDeal;
  accountPayload: Record<string, unknown>;
  events: PersistedBrokerEvent[];
}> {
  const { account, pos, spec } = params;
  const openVol = Number(pos.open_volume);
  const closeVol = Math.min(openVol, params.closeVolume);
  const isFullClose = Math.abs(openVol - closeVol) < 1e-6;
  const ratio = openVol > 0 ? closeVol / openVol : 1;

  const grossPnl = calculateUnrealizedPnl({
    spec,
    side: pos.side as BrokerSide,
    volume: closeVol,
    openPrice: Number(pos.open_price),
    markPrice: params.closePrice,
  });
  const closeCommission = calculateCommission(spec, closeVol);
  const settledSwap = fromCents(toCents(Number(pos.swap_accrued || 0) * ratio));
  const releasedMargin = isFullClose
    ? fromCents(toCents(Number(pos.margin_required || 0)))
    : fromCents(toCents(Number(pos.margin_required || 0) * ratio));

  const balanceBeforeCents = toCents(Number(account.allocated_balance || 0));
  const reservedBeforeCents = toCents(Number(account.reserved_margin || 0));

  // Negative balance protection: account balance never goes below 0.00
  const grossCents = toCents(grossPnl);
  const afterGrossCents = Math.max(0, balanceBeforeCents + grossCents);
  const effectiveGrossCents = afterGrossCents - balanceBeforeCents;

  const afterCommCents = Math.max(0, afterGrossCents - toCents(closeCommission));
  const effectiveCommCents = afterGrossCents - afterCommCents;

  const balanceAfter = fromCents(afterCommCents);
  const effectiveGross = fromCents(effectiveGrossCents);
  const effectiveComm = fromCents(effectiveCommCents);
  const netPnl = fromCents(effectiveGrossCents - effectiveCommCents);

  const dealUid = generateUid('m5deal');
  const dealType =
    params.reason === 'sl'
      ? 'sl'
      : params.reason === 'tp'
        ? 'tp'
        : params.reason === 'stop_out'
          ? 'stop_out'
          : isFullClose
            ? 'close'
            : 'partial_close';

  // Update account balance & sync connected_accounts.balance
  await client.query(
    'UPDATE metat5_accounts SET allocated_balance = $1, updated_at = NOW() WHERE id = $2',
    [balanceAfter.toFixed(2), account.id]
  );
  await syncConnectedAccountBalanceTx(client, account.connected_account_id, balanceAfter);

  const reservedAfterEstimate = Math.max(0, fromCents(reservedBeforeCents) - releasedMargin);
  const pnlLedgerUid = await insertLedgerEntryTx(client, {
    account,
    entryType: params.reason === 'stop_out' ? 'stop_out' : 'realized_pnl',
    signedAmount: effectiveGross,
    balanceBefore: fromCents(balanceBeforeCents),
    balanceAfter: fromCents(afterGrossCents),
    reservedBefore: fromCents(reservedBeforeCents),
    reservedAfter: reservedAfterEstimate,
    referenceId: dealUid,
    idempotencyKey: params.idempotencyKey,
    fingerprint: params.fingerprint,
    actorType: params.actorType,
    actorId: params.actorId,
    metadata: {
      positionUid: pos.position_uid,
      symbol: spec.symbol,
      reason: params.reason,
      closeVolume: closeVol,
      openPrice: Number(pos.open_price),
      closePrice: params.closePrice,
      isFullClose,
    },
  });

  if (effectiveCommCents > 0) {
    await insertLedgerEntryTx(client, {
      account,
      entryType: 'commission',
      signedAmount: -effectiveComm,
      balanceBefore: fromCents(afterGrossCents),
      balanceAfter,
      reservedBefore: reservedAfterEstimate,
      reservedAfter: reservedAfterEstimate,
      referenceId: dealUid,
      actorType: params.actorType,
      actorId: params.actorId,
      metadata: {
        positionUid: pos.position_uid,
        symbol: spec.symbol,
        phase: 'close',
      },
    });
  }

  const remainingVol = isFullClose ? 0 : Number((openVol - closeVol).toFixed(4));
  const remainingMargin = isFullClose
    ? 0
    : Math.max(0, fromCents(toCents(Number(pos.margin_required || 0)) - toCents(releasedMargin)));
  const remainingSwap = isFullClose
    ? 0
    : fromCents(toCents(Number(pos.swap_accrued || 0)) - toCents(settledSwap));
  const totalRealized = fromCents(toCents(Number(pos.realized_pnl || 0)) + toCents(netPnl));
  const totalComm = fromCents(toCents(Number(pos.commission_paid || 0)) + toCents(effectiveComm));

  const remainingUpnl = isFullClose
    ? 0
    : calculateUnrealizedPnl({
        spec,
        side: pos.side as BrokerSide,
        volume: remainingVol,
        openPrice: Number(pos.open_price),
        markPrice: params.closePrice,
      });

  const updatedPosRes = await client.query<any>(
    `UPDATE metat5_positions
     SET open_volume = $1,
         current_price = $2,
         close_price = CASE WHEN $3 THEN $2 ELSE close_price END,
         margin_required = $4,
         commission_paid = $5,
         swap_accrued = $6,
         realized_pnl = $7,
         unrealized_pnl = $8,
         status = CASE WHEN $3 THEN 'closed' ELSE 'open' END,
         close_reason = $9,
         updated_at = NOW(),
         closed_at = CASE WHEN $3 THEN NOW() ELSE closed_at END
     WHERE id = $10
     RETURNING *`,
    [
      remainingVol.toFixed(4),
      params.closePrice,
      isFullClose,
      remainingMargin.toFixed(2),
      totalComm.toFixed(2),
      remainingSwap.toFixed(2),
      totalRealized.toFixed(2),
      remainingUpnl.toFixed(2),
      isFullClose ? params.reason : 'partial_close',
      pos.id,
    ]
  );

  const insertedDeal = await client.query<any>(
    `INSERT INTO metat5_deals (
      deal_uid, position_uid, order_uid, metat5_account_id, metat5_account_ref, user_id,
      symbol, deal_type, side, volume, price, bid, ask, spread, quote_epoch, quote_source,
      gross_pnl, commission, swap, net_pnl, balance_after, ledger_entry_uid,
      idempotency_key, actor_type, actor_id, metadata_json
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26::jsonb)
    RETURNING *`,
    [
      dealUid,
      pos.position_uid,
      pos.open_order_uid,
      account.id,
      account.metat5_account_ref,
      account.user_id,
      spec.symbol,
      dealType,
      pos.side,
      closeVol.toFixed(4),
      params.closePrice,
      params.bid,
      params.ask,
      params.spread,
      params.quoteEpoch,
      params.quoteSource,
      effectiveGross.toFixed(2),
      effectiveComm.toFixed(2),
      settledSwap.toFixed(2),
      netPnl.toFixed(2),
      balanceAfter.toFixed(2),
      pnlLedgerUid,
      params.idempotencyKey || null,
      params.actorType,
      params.actorId,
      JSON.stringify({ reason: params.reason, isFullClose, releasedMargin }),
    ]
  );

  const freshAcctRes = await client.query<MetaT5AccountRow>(
    'SELECT * FROM metat5_accounts WHERE id = $1',
    [account.id]
  );
  const metrics = await recomputeAccountMetricsTx(client, freshAcctRes.rows[0]);
  const position = serializePosition(updatedPosRes.rows[0]);
  const deal = serializeDeal(insertedDeal.rows[0]);
  const accountPayload = buildAccountSummaryPayload(
    metrics.account,
    metrics.marginLevelPct,
    metrics.freeMargin,
    metrics.openPositionsCount
  );

  const events: PersistedBrokerEvent[] = [
    await appendBrokerEventTx(client, {
      accountId: account.id,
      accountRef: account.metat5_account_ref,
      userId: Number(account.user_id),
      eventType: isFullClose ? 'position.closed' : 'position.partially_closed',
      payload: { position, deal, reason: params.reason },
    }),
    await appendBrokerEventTx(client, {
      accountId: account.id,
      accountRef: account.metat5_account_ref,
      userId: Number(account.user_id),
      eventType: 'ledger.entry',
      payload: {
        entryUid: pnlLedgerUid,
        entryType: params.reason === 'stop_out' ? 'stop_out' : 'realized_pnl',
        signedAmount: effectiveGross,
        balanceAfter,
        dealUid,
      },
    }),
    await appendBrokerEventTx(client, {
      accountId: account.id,
      accountRef: account.metat5_account_ref,
      userId: Number(account.user_id),
      eventType: 'account.updated',
      payload: { account: accountPayload },
    }),
  ];

  return { position, deal, accountPayload, events };
}

/**
 * Closes an open position fully or partially with strict idempotency and live quote validation.
 */
export async function closeBrokerPosition(params: {
  accountRef: string;
  positionUid: string;
  userId?: number;
  volume?: unknown;
  idempotencyKey?: unknown;
  actorType: 'user' | 'service' | 'admin';
  actorId: string;
  ipAddress?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const idemKey = params.idempotencyKey ? assertIdempotencyKey(params.idempotencyKey) : null;
  const fingerprint = computeRequestFingerprint({
    op: 'broker_close',
    accountRef: params.accountRef,
    positionUid: params.positionUid,
    volume: params.volume ?? 'full',
  });

  // Lookup symbol & verify ownership outside tx so quote fetch never holds row locks or leaks foreign quotes
  const lookup = await queryOne<{ symbol: string; user_id: number }>(
    'SELECT symbol, user_id FROM metat5_positions WHERE position_uid = $1 AND metat5_account_ref = $2',
    [params.positionUid, params.accountRef]
  );
  if (!lookup) {
    throw new MetaT5Error(404, 'POSITION_NOT_FOUND', 'Position not found.');
  }
  if (params.userId !== undefined && Number(lookup.user_id) !== params.userId) {
    console.warn('[METAT5] Ownership rejected', {
      op: 'close_position',
      code: 'ACCOUNT_OWNERSHIP_MISMATCH',
      accountRef: params.accountRef,
      expectedUserId: params.userId,
    });
    throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Position does not belong to this user.');
  }
  const spec = await getBrokerInstrument(lookup.symbol);
  const quote = await getValidatedBrokerQuote(spec, { fetchIfMissing: true });

  const eventsToEmit: PersistedBrokerEvent[] = [];

  const result = await withTransaction(async (client) => {
    if (idemKey) {
      const replay = await checkIdempotencyTx(client, 'broker_close', idemKey, fingerprint);
      if (replay) return replay;
    }

    const acctRes = await client.query<MetaT5AccountRow>(
      'SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1 FOR UPDATE',
      [params.accountRef]
    );
    const account = acctRes.rows[0];
    if (!account) {
      throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
    }
    if (params.userId !== undefined && Number(account.user_id) !== params.userId) {
      console.warn('[METAT5] Ownership rejected', {
        op: 'close_position',
        code: 'ACCOUNT_OWNERSHIP_MISMATCH',
        accountRef: params.accountRef,
        expectedUserId: params.userId,
      });
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to this user.');
    }

    const posRes = await client.query<any>(
      `SELECT * FROM metat5_positions WHERE position_uid = $1 AND metat5_account_ref = $2 FOR UPDATE`,
      [params.positionUid, params.accountRef]
    );
    const pos = posRes.rows[0];
    if (!pos) {
      throw new MetaT5Error(404, 'POSITION_NOT_FOUND', 'Position not found.');
    }
    if (
      Number(pos.user_id) !== Number(account.user_id) ||
      (params.userId !== undefined && Number(pos.user_id) !== params.userId)
    ) {
      console.warn('[METAT5] Ownership rejected', {
        op: 'close_position',
        code: 'ACCOUNT_OWNERSHIP_MISMATCH',
        accountRef: params.accountRef,
        expectedUserId: params.userId ?? null,
      });
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Position does not belong to this user.');
    }
    if (pos.status !== 'open') {
      throw new MetaT5Error(409, 'POSITION_ALREADY_CLOSED', 'Position is already closed.');
    }

    const openVol = Number(pos.open_volume);
    let closeVol = openVol;
    if (params.volume !== undefined && params.volume !== null && params.volume !== '') {
      const requested = validateVolume(spec, params.volume);
      if (requested > openVol + 1e-6) {
        throw new MetaT5Error(
          400,
          'VOLUME_EXCEEDS_POSITION',
          `Close volume (${requested}) exceeds open volume (${openVol}).`
        );
      }
      closeVol = Math.min(openVol, requested);
    }

    const closePrice = pos.side === 'BUY' ? quote.bid : quote.ask;
    const isFullClose = Math.abs(openVol - closeVol) < 1e-6;
    const closed = await executePositionCloseTx(client, {
      account,
      pos,
      spec,
      closeVolume: closeVol,
      closePrice,
      bid: quote.bid,
      ask: quote.ask,
      spread: quote.spread,
      quoteEpoch: quote.epoch,
      quoteSource: quote.source,
      reason: isFullClose ? 'manual' : 'partial_close',
      actorType: params.actorType,
      actorId: params.actorId,
      idempotencyKey: idemKey,
      fingerprint,
    });
    eventsToEmit.push(...closed.events);

    await appendMetaT5AuditLog(client, {
      eventType: isFullClose ? 'broker_position_closed' : 'broker_position_partial_closed',
      actorType: params.actorType,
      actorId: params.actorId,
      userId: Number(account.user_id),
      accountRef: account.metat5_account_ref,
      ipAddress: params.ipAddress,
      outcome: 'success',
      details: {
        positionUid: pos.position_uid,
        dealUid: closed.deal.dealUid,
        closeVolume: closeVol,
        closePrice,
        netPnl: closed.deal.netPnl,
      },
    });

    const body = {
      ok: true,
      idempotentReplay: false,
      position: closed.position,
      deal: closed.deal,
      account: closed.accountPayload,
      quote,
    };

    if (idemKey) {
      await client.query(
        `INSERT INTO metat5_idempotency_keys (scope, idempotency_key, request_fingerprint, response_status, response_body_json)
         VALUES ('broker_close', $1, $2, 200, $3::jsonb)`,
        [idemKey, fingerprint, JSON.stringify(body)]
      );
    }
    return { status: 200, body };
  });

  emitPostCommitEvents(eventsToEmit);
  return result;
}

/**
 * Evaluates pending order triggers, live unrealized PnL, SL/TP triggers, margin call alerts,
 * and automatic stop-out liquidations for a specific account or all accounts with open exposure.
 */
export async function evaluateBrokerRiskAndTriggers(accountRef?: string): Promise<{
  triggeredOrders: number;
  triggeredSlTp: number;
  marginCalls: number;
  stopOuts: number;
}> {
  const summary = { triggeredOrders: 0, triggeredSlTp: 0, marginCalls: 0, stopOuts: 0 };

  const targetAccounts = accountRef
    ? await query<{ metat5_account_ref: string }>(
        'SELECT metat5_account_ref FROM metat5_accounts WHERE metat5_account_ref = $1',
        [accountRef]
      )
    : await query<{ metat5_account_ref: string }>(
        `SELECT DISTINCT metat5_account_ref FROM metat5_positions WHERE status = 'open'
         UNION
         SELECT DISTINCT metat5_account_ref FROM metat5_orders WHERE status = 'pending'`
      );

  for (const row of targetAccounts) {
    const ref = row.metat5_account_ref;
    const eventsToEmit: PersistedBrokerEvent[] = [];

    try {
      // Pre-load symbols and live quotes outside DB tx
      const [pendingRows, openPosRows] = await Promise.all([
        query<any>(`SELECT symbol FROM metat5_orders WHERE metat5_account_ref = $1 AND status = 'pending'`, [ref]),
        query<any>(`SELECT symbol FROM metat5_positions WHERE metat5_account_ref = $1 AND status = 'open'`, [ref]),
      ]);
      const uniqueSymbols = Array.from(new Set([...pendingRows, ...openPosRows].map((r) => String(r.symbol))));
      const specMap = new Map<string, BrokerInstrumentSpec>();
      const quoteMap = new Map<string, Awaited<ReturnType<typeof getValidatedBrokerQuote>>>();

      for (const sym of uniqueSymbols) {
        try {
          const spec = await getBrokerInstrument(sym);
          specMap.set(sym, spec);
          const q = await getValidatedBrokerQuote(spec, { allowStale: false, fetchIfMissing: false });
          quoteMap.set(sym, q);
        } catch {
          // Skip symbols without fresh live quote
        }
      }

      if (quoteMap.size === 0) continue;

      await withTransaction(async (client) => {
        const acctRes = await client.query<MetaT5AccountRow>(
          'SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1 FOR UPDATE',
          [ref]
        );
        let account = acctRes.rows[0];
        if (!account || account.status !== 'active') return;

        // 1. Trigger eligible pending orders
        const orders = await client.query<any>(
          `SELECT * FROM metat5_orders
           WHERE metat5_account_ref = $1 AND status = 'pending'
           ORDER BY id ASC
           FOR UPDATE`,
          [ref]
        );
        for (const ord of orders.rows) {
          const spec = specMap.get(ord.symbol);
          const quote = quoteMap.get(ord.symbol);
          if (!spec || !quote) continue;

          const trigger = Number(ord.trigger_price);
          const shouldFill =
            (ord.order_type === 'BUY_LIMIT' && quote.ask <= trigger) ||
            (ord.order_type === 'SELL_LIMIT' && quote.bid >= trigger) ||
            (ord.order_type === 'BUY_STOP' && quote.ask >= trigger) ||
            (ord.order_type === 'SELL_STOP' && quote.bid <= trigger);

          if (!shouldFill) continue;

          const fillPrice = ord.side === 'BUY' ? quote.ask : quote.bid;
          const volume = Number(ord.volume);
          const { marginRequired, effectiveLeverage } = calculateRequiredMargin({
            spec,
            volume,
            price: fillPrice,
            accountLeverage: Number(account.leverage || 1000),
          });
          const openComm = calculateCommission(spec, volume);
          const metricsBefore = await recomputeAccountMetricsTx(client, account);
          account = metricsBefore.account;

          if (toCents(metricsBefore.freeMargin) < toCents(marginRequired) + toCents(openComm)) {
            await client.query(
              `UPDATE metat5_orders SET status = 'rejected', rejection_reason = 'INSUFFICIENT_MARGIN_ON_TRIGGER', updated_at = NOW() WHERE id = $1`,
              [ord.id]
            );
            eventsToEmit.push(
              await appendBrokerEventTx(client, {
                accountId: account.id,
                accountRef: ref,
                userId: Number(account.user_id),
                eventType: 'order.rejected',
                payload: { orderUid: ord.order_uid, reason: 'INSUFFICIENT_MARGIN_ON_TRIGGER' },
              })
            );
            continue;
          }

          const balanceBeforeCents = toCents(Number(account.allocated_balance || 0));
          const reservedBeforeCents = toCents(Number(account.reserved_margin || 0));
          const balanceAfterCents = Math.max(0, balanceBeforeCents - toCents(openComm));
          const actualComm = fromCents(balanceBeforeCents - balanceAfterCents);
          const balanceAfter = fromCents(balanceAfterCents);
          const positionUid = generateUid('m5pos');
          const dealUid = generateUid('m5deal');

          await client.query(
            `UPDATE metat5_orders
             SET status = 'filled', executed_price = $1, position_uid = $2, quote_epoch = $3, quote_source = $4, filled_at = NOW(), updated_at = NOW()
             WHERE id = $5`,
            [fillPrice, positionUid, quote.epoch, quote.source, ord.id]
          );

          const mark = ord.side === 'BUY' ? quote.bid : quote.ask;
          const upnl = calculateUnrealizedPnl({
            spec,
            side: ord.side as BrokerSide,
            volume,
            openPrice: fillPrice,
            markPrice: mark,
          });

          const insertedPos = await client.query<any>(
            `INSERT INTO metat5_positions (
              position_uid, metat5_account_id, metat5_account_ref, user_id, symbol,
              side, initial_volume, open_volume, contract_size, open_price, current_price,
              sl, tp, margin_required, commission_paid, swap_accrued, realized_pnl, unrealized_pnl,
              leverage_used, status, open_order_uid, comment
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10, $11, $12, $13, $14, 0.00, 0.00, $15, $16, 'open', $17, $18)
            RETURNING *`,
            [
              positionUid,
              account.id,
              ref,
              account.user_id,
              spec.symbol,
              ord.side,
              volume.toFixed(4),
              spec.contractSize,
              fillPrice,
              mark,
              ord.sl,
              ord.tp,
              marginRequired.toFixed(2),
              actualComm.toFixed(2),
              upnl.toFixed(2),
              effectiveLeverage,
              ord.order_uid,
              ord.comment || '',
            ]
          );

          if (actualComm > 0) {
            await client.query('UPDATE metat5_accounts SET allocated_balance = $1 WHERE id = $2', [
              balanceAfter.toFixed(2),
              account.id,
            ]);
            await syncConnectedAccountBalanceTx(client, account.connected_account_id, balanceAfter);
          }

          let commLedgerUid: string | null = null;
          if (actualComm > 0) {
            commLedgerUid = await insertLedgerEntryTx(client, {
              account,
              entryType: 'commission',
              signedAmount: -actualComm,
              balanceBefore: fromCents(balanceBeforeCents),
              balanceAfter,
              reservedBefore: fromCents(reservedBeforeCents),
              reservedAfter: fromCents(reservedBeforeCents) + marginRequired,
              referenceId: dealUid,
              actorType: 'system',
              actorId: 'broker-engine',
              metadata: { symbol: spec.symbol, positionUid, orderUid: ord.order_uid, phase: 'pending_trigger' },
            });
          }

          const insertedDeal = await client.query<any>(
            `INSERT INTO metat5_deals (
              deal_uid, position_uid, order_uid, metat5_account_id, metat5_account_ref, user_id,
              symbol, deal_type, side, volume, price, bid, ask, spread, quote_epoch, quote_source,
              gross_pnl, commission, swap, net_pnl, balance_after, ledger_entry_uid,
              actor_type, actor_id, metadata_json
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'open', $8, $9, $10, $11, $12, $13, $14, $15, 0.00, $16, 0.00, $17, $18, $19, 'system', 'broker-engine', $20::jsonb)
            RETURNING *`,
            [
              dealUid,
              positionUid,
              ord.order_uid,
              account.id,
              ref,
              account.user_id,
              spec.symbol,
              ord.side,
              volume.toFixed(4),
              fillPrice,
              quote.bid,
              quote.ask,
              quote.spread,
              quote.epoch,
              quote.source,
              actualComm.toFixed(2),
              (-actualComm).toFixed(2),
              balanceAfter.toFixed(2),
              commLedgerUid,
              JSON.stringify({ triggerOrderType: ord.order_type, triggerPrice: trigger }),
            ]
          );

          const freshAcct = await client.query<MetaT5AccountRow>('SELECT * FROM metat5_accounts WHERE id = $1', [account.id]);
          account = freshAcct.rows[0];
          summary.triggeredOrders++;

          eventsToEmit.push(
            await appendBrokerEventTx(client, {
              accountId: account.id,
              accountRef: ref,
              userId: Number(account.user_id),
              eventType: 'order.filled',
              payload: { order: { ...serializeOrder(ord), status: 'filled', executedPrice: fillPrice, positionUid }, deal: serializeDeal(insertedDeal.rows[0]) },
            }),
            await appendBrokerEventTx(client, {
              accountId: account.id,
              accountRef: ref,
              userId: Number(account.user_id),
              eventType: 'position.opened',
              payload: { position: serializePosition(insertedPos.rows[0]), deal: serializeDeal(insertedDeal.rows[0]) },
            })
          );
        }

        // 2. Update live unrealized PnL & check SL / TP triggers on open positions
        const openPositions = await client.query<any>(
          `SELECT * FROM metat5_positions
           WHERE metat5_account_ref = $1 AND status = 'open'
           ORDER BY id ASC
           FOR UPDATE`,
          [ref]
        );

        let pnlChanged = false;
        let slTpTriggeredThisAccount = false;
        const updatedLivePositions: Array<{
          positionUid: string;
          symbol: string;
          side: BrokerSide;
          volume: number;
          openPrice: number;
          currentPrice: number;
          unrealizedPnl: number;
        }> = [];

        for (const pos of openPositions.rows) {
          const spec = specMap.get(pos.symbol);
          const quote = quoteMap.get(pos.symbol);
          if (!spec || !quote) continue;

          const mark = pos.side === 'BUY' ? quote.bid : quote.ask;
          const upnl = calculateUnrealizedPnl({
            spec,
            side: pos.side as BrokerSide,
            volume: Number(pos.open_volume),
            openPrice: Number(pos.open_price),
            markPrice: mark,
          });

          const prevPrice = Number(pos.current_price || 0);
          const prevUpnl = Number(pos.unrealized_pnl || 0);
          if (prevPrice !== mark || toCents(prevUpnl) !== toCents(upnl)) {
            pnlChanged = true;
          }

          await client.query(
            'UPDATE metat5_positions SET current_price = $1, unrealized_pnl = $2, updated_at = NOW() WHERE id = $3',
            [mark, upnl.toFixed(2), pos.id]
          );

          const sl = pos.sl !== null ? Number(pos.sl) : null;
          const tp = pos.tp !== null ? Number(pos.tp) : null;
          let triggerReason: BrokerCloseReason | null = null;

          if (pos.side === 'BUY') {
            if (sl !== null && quote.bid <= sl) triggerReason = 'sl';
            else if (tp !== null && quote.bid >= tp) triggerReason = 'tp';
          } else {
            if (sl !== null && quote.ask >= sl) triggerReason = 'sl';
            else if (tp !== null && quote.ask <= tp) triggerReason = 'tp';
          }

          if (triggerReason) {
            slTpTriggeredThisAccount = true;
            const freshAcct = await client.query<MetaT5AccountRow>('SELECT * FROM metat5_accounts WHERE id = $1', [account.id]);
            const closed = await executePositionCloseTx(client, {
              account: freshAcct.rows[0],
              pos,
              spec,
              closeVolume: Number(pos.open_volume),
              closePrice: mark,
              bid: quote.bid,
              ask: quote.ask,
              spread: quote.spread,
              quoteEpoch: quote.epoch,
              quoteSource: quote.source,
              reason: triggerReason,
              actorType: 'system',
              actorId: 'broker-risk-engine',
            });
            eventsToEmit.push(...closed.events);
            summary.triggeredSlTp++;
          } else {
            updatedLivePositions.push({
              positionUid: pos.position_uid,
              symbol: pos.symbol,
              side: pos.side as BrokerSide,
              volume: Number(pos.open_volume),
              openPrice: Number(pos.open_price),
              currentPrice: mark,
              unrealizedPnl: upnl,
            });
          }
        }

        // 3. Recompute account margin level, emit margin call if needed, execute stop-out liquidation
        const freshAcct2 = await client.query<MetaT5AccountRow>('SELECT * FROM metat5_accounts WHERE id = $1', [account.id]);
        let metrics = await recomputeAccountMetricsTx(client, freshAcct2.rows[0]);
        account = metrics.account;

        if (pnlChanged && !slTpTriggeredThisAccount && updatedLivePositions.length > 0) {
          eventsToEmit.push(
            await appendBrokerEventTx(client, {
              accountId: account.id,
              accountRef: ref,
              userId: Number(account.user_id),
              eventType: 'account.equity_updated',
              payload: {
                account: buildAccountSummaryPayload(account, metrics.marginLevelPct, metrics.freeMargin, metrics.openPositionsCount),
                positions: updatedLivePositions,
              },
            })
          );
        }

        if (metrics.marginLevelPct !== null && metrics.marginLevelPct <= config.metat5.marginCallPct) {
          const lastCallRaw = (account as any).margin_call_notified_at;
          const shouldNotify = !lastCallRaw || Date.now() - new Date(lastCallRaw).getTime() > 5 * 60_000;
          if (shouldNotify) {
            await client.query('UPDATE metat5_accounts SET margin_call_notified_at = NOW() WHERE id = $1', [account.id]);
            eventsToEmit.push(
              await appendBrokerEventTx(client, {
                accountId: account.id,
                accountRef: ref,
                userId: Number(account.user_id),
                eventType: 'account.margin_call',
                payload: {
                  account: buildAccountSummaryPayload(account, metrics.marginLevelPct, metrics.freeMargin, metrics.openPositionsCount),
                  marginLevelPct: metrics.marginLevelPct,
                  thresholdPct: config.metat5.marginCallPct,
                },
              })
            );
            summary.marginCalls++;
          }
        }

        // Stop-out: close worst losing position first until marginLevel > stopOutPct or no positions remain
        let safetyLoop = 0;
        while (
          metrics.marginLevelPct !== null &&
          metrics.marginLevelPct <= config.metat5.stopOutPct &&
          metrics.openPositionsCount > 0 &&
          safetyLoop < 25
        ) {
          safetyLoop++;
          const worstRes = await client.query<any>(
            `SELECT * FROM metat5_positions
             WHERE metat5_account_ref = $1 AND status = 'open'
             ORDER BY unrealized_pnl ASC, id ASC
             LIMIT 1
             FOR UPDATE`,
            [ref]
          );
          const worst = worstRes.rows[0];
          if (!worst) break;
          const spec = specMap.get(worst.symbol);
          const quote = quoteMap.get(worst.symbol);
          if (!spec || !quote) break;

          const closePrice = worst.side === 'BUY' ? quote.bid : quote.ask;
          const closed = await executePositionCloseTx(client, {
            account,
            pos: worst,
            spec,
            closeVolume: Number(worst.open_volume),
            closePrice,
            bid: quote.bid,
            ask: quote.ask,
            spread: quote.spread,
            quoteEpoch: quote.epoch,
            quoteSource: quote.source,
            reason: 'stop_out',
            actorType: 'system',
            actorId: 'broker-stop-out',
          });
          eventsToEmit.push(...closed.events);
          eventsToEmit.push(
            await appendBrokerEventTx(client, {
              accountId: account.id,
              accountRef: ref,
              userId: Number(account.user_id),
              eventType: 'account.stop_out',
              payload: {
                positionUid: worst.position_uid,
                symbol: worst.symbol,
                deal: closed.deal,
                marginLevelBeforePct: metrics.marginLevelPct,
                stopOutThresholdPct: config.metat5.stopOutPct,
              },
            })
          );
          summary.stopOuts++;

          const nextAcctRes = await client.query<MetaT5AccountRow>('SELECT * FROM metat5_accounts WHERE id = $1', [account.id]);
          metrics = await recomputeAccountMetricsTx(client, nextAcctRes.rows[0]);
          account = metrics.account;
        }
      });

      emitPostCommitEvents(eventsToEmit);
    } catch (err) {
      console.error(`[BrokerEngine] Risk evaluation error for ${ref}:`, (err as Error)?.message || err);
    }
  }

  return summary;
}

/**
 * Applies idempotent daily swap/financing rollover to open positions once per UTC trading date.
 */
export async function applyDailySwapRollover(opts?: {
  rolloverDate?: string;
  accountRef?: string;
}): Promise<{ appliedCount: number; totalSwapAmount: number; rolloverDate: string }> {
  if (!config.metat5.swapEnabled) {
    return { appliedCount: 0, totalSwapAmount: 0, rolloverDate: opts?.rolloverDate || new Date().toISOString().slice(0, 10) };
  }
  const rolloverDate = (opts?.rolloverDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  let appliedCount = 0;
  let totalSwapCents = 0;

  const targetPositions = await query<{ position_uid: string; metat5_account_ref: string; symbol: string }>(
    opts?.accountRef
      ? `SELECT position_uid, metat5_account_ref, symbol FROM metat5_positions WHERE status = 'open' AND metat5_account_ref = $1`
      : `SELECT position_uid, metat5_account_ref, symbol FROM metat5_positions WHERE status = 'open'`,
    opts?.accountRef ? [opts.accountRef] : []
  );

  for (const row of targetPositions) {
    const eventsToEmit: PersistedBrokerEvent[] = [];
    const spec = await getBrokerInstrument(row.symbol).catch(() => null);
    if (!spec) continue;

    await withTransaction(async (client) => {
      const acctRes = await client.query<MetaT5AccountRow>(
        'SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1 FOR UPDATE',
        [row.metat5_account_ref]
      );
      const account = acctRes.rows[0];
      if (!account || (account as any).swap_free) return;

      const posRes = await client.query<any>(
        `SELECT * FROM metat5_positions WHERE position_uid = $1 AND status = 'open' FOR UPDATE`,
        [row.position_uid]
      );
      const pos = posRes.rows[0];
      if (!pos) return;

      const already = await client.query(
        'SELECT 1 FROM metat5_swap_rollovers WHERE position_uid = $1 AND rollover_date = $2',
        [pos.position_uid, rolloverDate]
      );
      if (already.rows[0]) return;

      const ratePerLot = pos.side === 'BUY' ? spec.swapLong : spec.swapShort;
      const swapAmount = fromCents(toCents(ratePerLot * Number(pos.open_volume)));
      if (swapAmount === 0) return;

      const balanceBeforeCents = toCents(Number(account.allocated_balance || 0));
      const balanceAfterCents = Math.max(0, balanceBeforeCents + toCents(swapAmount));
      const actualSwap = fromCents(balanceAfterCents - balanceBeforeCents);
      const balanceAfter = fromCents(balanceAfterCents);
      const dealUid = generateUid('m5swp');

      await client.query('UPDATE metat5_accounts SET allocated_balance = $1, updated_at = NOW() WHERE id = $2', [
        balanceAfter.toFixed(2),
        account.id,
      ]);
      await syncConnectedAccountBalanceTx(client, account.connected_account_id, balanceAfter);

      const nextSwapAccrued = fromCents(toCents(Number(pos.swap_accrued || 0)) + toCents(actualSwap));
      await client.query('UPDATE metat5_positions SET swap_accrued = $1, updated_at = NOW() WHERE id = $2', [
        nextSwapAccrued.toFixed(2),
        pos.id,
      ]);

      const ledgerUid = await insertLedgerEntryTx(client, {
        account,
        entryType: 'swap',
        signedAmount: actualSwap,
        balanceBefore: fromCents(balanceBeforeCents),
        balanceAfter,
        reservedBefore: fromCents(toCents(Number(account.reserved_margin || 0))),
        reservedAfter: fromCents(toCents(Number(account.reserved_margin || 0))),
        referenceId: dealUid,
        actorType: 'system',
        actorId: 'broker-swap-rollover',
        metadata: { positionUid: pos.position_uid, symbol: spec.symbol, rolloverDate, ratePerLot },
      });

      await client.query(
        `INSERT INTO metat5_deals (
          deal_uid, position_uid, order_uid, metat5_account_id, metat5_account_ref, user_id,
          symbol, deal_type, side, volume, price, bid, ask, spread,
          gross_pnl, commission, swap, net_pnl, balance_after, ledger_entry_uid,
          actor_type, actor_id, metadata_json
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'swap', $8, $9, $10, 0, 0, 0, 0.00, 0.00, $11, $11, $12, $13, 'system', 'broker-swap-rollover', $14::jsonb)`,
        [
          dealUid,
          pos.position_uid,
          pos.open_order_uid,
          account.id,
          account.metat5_account_ref,
          account.user_id,
          spec.symbol,
          pos.side,
          Number(pos.open_volume).toFixed(4),
          Number(pos.current_price || pos.open_price),
          actualSwap.toFixed(2),
          balanceAfter.toFixed(2),
          ledgerUid,
          JSON.stringify({ rolloverDate, ratePerLot }),
        ]
      );

      await client.query(
        `INSERT INTO metat5_swap_rollovers (position_uid, rollover_date, swap_amount, deal_uid)
         VALUES ($1, $2, $3, $4)`,
        [pos.position_uid, rolloverDate, actualSwap.toFixed(2), dealUid]
      );

      eventsToEmit.push(
        await appendBrokerEventTx(client, {
          accountId: account.id,
          accountRef: account.metat5_account_ref,
          userId: Number(account.user_id),
          eventType: 'swap.applied',
          payload: { positionUid: pos.position_uid, symbol: spec.symbol, rolloverDate, swapAmount: actualSwap, balanceAfter },
        })
      );

      appliedCount++;
      totalSwapCents += toCents(actualSwap);
    });

    emitPostCommitEvents(eventsToEmit);
  }

  return { appliedCount, totalSwapAmount: fromCents(totalSwapCents), rolloverDate };
}

export async function listBrokerPositions(params: {
  accountRef: string;
  userId?: number;
  status?: 'open' | 'closed' | 'all';
  limit?: number;
}): Promise<SerializedBrokerPosition[]> {
  const acct = await queryOne<{ user_id: number }>('SELECT user_id FROM metat5_accounts WHERE metat5_account_ref = $1', [
    params.accountRef,
  ]);
  if (!acct) throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
  if (params.userId !== undefined && Number(acct.user_id) !== params.userId) {
    throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to this user.');
  }
  const limit = Math.min(200, Math.max(1, Math.trunc(params.limit || 100)));
  const statusFilter = params.status === 'closed' || params.status === 'all' ? params.status : 'open';
  const rows =
    statusFilter === 'all'
      ? await query<any>('SELECT * FROM metat5_positions WHERE metat5_account_ref = $1 ORDER BY id DESC LIMIT $2', [
          params.accountRef,
          limit,
        ])
      : await query<any>(
          'SELECT * FROM metat5_positions WHERE metat5_account_ref = $1 AND status = $2 ORDER BY id DESC LIMIT $3',
          [params.accountRef, statusFilter, limit]
        );
  return rows.map(serializePosition);
}

export async function listBrokerOrders(params: {
  accountRef: string;
  userId?: number;
  status?: 'pending' | 'filled' | 'cancelled' | 'rejected' | 'all';
  limit?: number;
}): Promise<SerializedBrokerOrder[]> {
  const acct = await queryOne<{ user_id: number }>('SELECT user_id FROM metat5_accounts WHERE metat5_account_ref = $1', [
    params.accountRef,
  ]);
  if (!acct) throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
  if (params.userId !== undefined && Number(acct.user_id) !== params.userId) {
    throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to this user.');
  }
  const limit = Math.min(200, Math.max(1, Math.trunc(params.limit || 100)));
  const statusFilter = params.status && params.status !== 'all' ? params.status : null;
  const rows = statusFilter
    ? await query<any>(
        'SELECT * FROM metat5_orders WHERE metat5_account_ref = $1 AND status = $2 ORDER BY id DESC LIMIT $3',
        [params.accountRef, statusFilter, limit]
      )
    : await query<any>('SELECT * FROM metat5_orders WHERE metat5_account_ref = $1 ORDER BY id DESC LIMIT $2', [
        params.accountRef,
        limit,
      ]);
  return rows.map(serializeOrder);
}

export async function listBrokerDeals(params: {
  accountRef: string;
  userId?: number;
  limit?: number;
  offset?: number;
}): Promise<SerializedBrokerDeal[]> {
  const acct = await queryOne<{ user_id: number }>('SELECT user_id FROM metat5_accounts WHERE metat5_account_ref = $1', [
    params.accountRef,
  ]);
  if (!acct) throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
  if (params.userId !== undefined && Number(acct.user_id) !== params.userId) {
    throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to this user.');
  }
  const limit = Math.min(100, Math.max(1, Math.trunc(params.limit || 50)));
  const offset = Math.max(0, Math.trunc(params.offset || 0));
  const rows = await query<any>(
    'SELECT * FROM metat5_deals WHERE metat5_account_ref = $1 ORDER BY id DESC LIMIT $2 OFFSET $3',
    [params.accountRef, limit, offset]
  );
  return rows.map(serializeDeal);
}

export async function listBrokerEvents(params: {
  accountRef: string;
  userId?: number;
  sinceSeq?: number;
  limit?: number;
}): Promise<PersistedBrokerEvent[]> {
  const acct = await queryOne<{ user_id: number }>('SELECT user_id FROM metat5_accounts WHERE metat5_account_ref = $1', [
    params.accountRef,
  ]);
  if (!acct) throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
  if (params.userId !== undefined && Number(acct.user_id) !== params.userId) {
    throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to this user.');
  }
  const sinceSeq = Math.max(0, Math.trunc(params.sinceSeq || 0));
  const limit = Math.min(200, Math.max(1, Math.trunc(params.limit || 100)));
  const rows = await query<any>(
    `SELECT event_seq, event_uid, metat5_account_ref, account_seq, user_id, event_type, payload_json, created_at
     FROM metat5_broker_events
     WHERE metat5_account_ref = $1 AND event_seq > $2
     ORDER BY event_seq ASC
     LIMIT $3`,
    [params.accountRef, sinceSeq, limit]
  );
  return rows.map((r) => ({
    eventSeq: Number(r.event_seq),
    eventUid: r.event_uid,
    accountRef: r.metat5_account_ref,
    accountSeq: Number(r.account_seq),
    userId: Number(r.user_id),
    eventType: r.event_type,
    payload: r.payload_json || {},
    createdAt: r.created_at,
  }));
}

let brokerStartupTimeout: ReturnType<typeof setTimeout> | null = null;
let brokerMonitorTimer: ReturnType<typeof setInterval> | null = null;
let brokerSwapTimer: ReturnType<typeof setInterval> | null = null;
let monitorRunning = false;
let hasActiveExposureHint = false;
const activeExposureSymbols = new Set<string>();

export function hasActiveBrokerExposure(symbol?: string): boolean {
  if (!hasActiveExposureHint) return false;
  if (!symbol) return true;
  return activeExposureSymbols.size === 0 || activeExposureSymbols.has(symbol);
}
const brokerStats = {
  riskSweepsExecuted: 0,
  riskSweepsSkippedIdle: 0,
  swapChecksSkippedIdle: 0,
  lastRiskSweepAt: null as string | null,
  lastExposureRefreshAt: 0,
};

export function markBrokerExposureActive(symbol?: string): void {
  hasActiveExposureHint = true;
  if (symbol) activeExposureSymbols.add(symbol);
}

export function getActiveExposureSymbols(): string[] {
  return Array.from(activeExposureSymbols);
}

export function getBrokerEngineStats() {
  return {
    hasActiveExposure: hasActiveExposureHint,
    activeExposureSymbolsCount: activeExposureSymbols.size,
    riskSweepsExecuted: brokerStats.riskSweepsExecuted,
    riskSweepsSkippedIdle: brokerStats.riskSweepsSkippedIdle,
    swapChecksSkippedIdle: brokerStats.swapChecksSkippedIdle,
    lastRiskSweepAt: brokerStats.lastRiskSweepAt,
  };
}

async function refreshExposureHintFromDb(): Promise<void> {
  try {
    const rows = await query<{ symbol: string }>(
      `SELECT DISTINCT symbol FROM metat5_positions WHERE status = 'open'
       UNION
       SELECT DISTINCT symbol FROM metat5_orders WHERE status = 'pending'`
    );
    activeExposureSymbols.clear();
    for (const r of rows) {
      if (r.symbol) activeExposureSymbols.add(String(r.symbol));
    }
    hasActiveExposureHint = activeExposureSymbols.size > 0;
    brokerStats.lastExposureRefreshAt = Date.now();
  } catch {
    // Keep existing hint if DB is temporarily waking up
  }
}

export function startMetaT5BrokerMonitor(): void {
  if (brokerMonitorTimer) return;

  // Respect ENABLE_BACKGROUND_STRATEGY_ENGINE=false to avoid waking idle Neon DBs on startup
  if (config.enableBackgroundStrategyEngine) {
    brokerStartupTimeout = setTimeout(() => {
      brokerStartupTimeout = null;
      refreshExposureHintFromDb().catch(() => {});
    }, 5000);
    brokerStartupTimeout.unref?.();
  }

  // Demand-driven risk/SL/TP/pending-order sweep every 5s ONLY when active exposure exists
  brokerMonitorTimer = setInterval(() => {
    if (!hasActiveExposureHint) {
      brokerStats.riskSweepsSkippedIdle += 1;
      return;
    }
    if (monitorRunning) return;
    monitorRunning = true;
    brokerStats.riskSweepsExecuted += 1;
    brokerStats.lastRiskSweepAt = new Date().toISOString();
    evaluateBrokerRiskAndTriggers()
      .then(async () => {
        if (Date.now() - brokerStats.lastExposureRefreshAt >= 60_000) {
          await refreshExposureHintFromDb();
        }
      })
      .catch(() => {})
      .finally(() => {
        monitorRunning = false;
      });
  }, 5000);
  brokerMonitorTimer.unref?.();

  // Daily UTC swap rollover check ONLY when active open exposure exists (idempotent per position & date)
  brokerSwapTimer = setInterval(() => {
    if (!hasActiveExposureHint) {
      brokerStats.swapChecksSkippedIdle += 1;
      return;
    }
    const now = new Date();
    if (now.getUTCHours() === 22 || now.getUTCHours() === 23) {
      applyDailySwapRollover().catch(() => {});
    }
  }, 15 * 60_000);
  brokerSwapTimer.unref?.();
}

export function stopMetaT5BrokerMonitor(): void {
  if (brokerStartupTimeout) {
    clearTimeout(brokerStartupTimeout);
    brokerStartupTimeout = null;
  }
  if (brokerMonitorTimer) {
    clearInterval(brokerMonitorTimer);
    brokerMonitorTimer = null;
  }
  if (brokerSwapTimer) {
    clearInterval(brokerSwapTimer);
    brokerSwapTimer = null;
  }
}
