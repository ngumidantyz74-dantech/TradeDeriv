import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../config.ts';
import { execute, query, queryOne, withTransaction } from '../db.ts';
import { generateUniqueAccountId } from '../client-ids.ts';
import { hashPasswordArgon2id, verifyPasswordHash } from '../password-hash.ts';
import {
  ACCOUNT_REF_RE,
  buildMetaT5LaunchUrl,
  computeRequestFingerprint,
  fromCents,
  generateMetaT5AccountRef,
  generateSsoTicket,
  generateUid,
  hashSsoTicket,
  IDEMPOTENCY_KEY_RE,
  parseStrictMoneyAmount,
  toCents,
} from './crypto.ts';

export interface PublishedBrokerEvent {
  eventSeq: number;
  eventUid: string;
  accountRef: string;
  accountSeq: number;
  userId: number;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

type BrokerEventPublisher = (events: PublishedBrokerEvent[]) => void;
let brokerEventPublisher: BrokerEventPublisher | null = null;

export function registerBrokerEventPublisher(fn: BrokerEventPublisher): void {
  brokerEventPublisher = fn;
}

type LegacyColumnKind = 'uuid' | 'text' | 'missing';
let cachedAccountUidKind: LegacyColumnKind | null = null;
let cachedSsoJtiKind: LegacyColumnKind | null = null;
let cachedSsoCodeHashKind: LegacyColumnKind | null = null;
let cachedSsoAccountRefKind: LegacyColumnKind | null = null;

export function resetMetaT5SchemaCaches(): void {
  cachedAccountUidKind = null;
  cachedSsoJtiKind = null;
  cachedSsoCodeHashKind = null;
  cachedSsoAccountRefKind = null;
  cachedAccountModeConfig = null;
}

async function resolveLegacyColumnKind(
  client: PoolClient,
  tableName: 'metat5_accounts' | 'metat5_sso_tickets',
  columnName: 'account_uid' | 'jti' | 'code_hash' | 'account_ref'
): Promise<LegacyColumnKind> {
  if (tableName === 'metat5_accounts' && columnName === 'account_uid' && cachedAccountUidKind) {
    return cachedAccountUidKind;
  }
  if (tableName === 'metat5_sso_tickets' && columnName === 'jti' && cachedSsoJtiKind) {
    return cachedSsoJtiKind;
  }
  if (tableName === 'metat5_sso_tickets' && columnName === 'code_hash' && cachedSsoCodeHashKind) {
    return cachedSsoCodeHashKind;
  }
  if (tableName === 'metat5_sso_tickets' && columnName === 'account_ref' && cachedSsoAccountRefKind) {
    return cachedSsoAccountRefKind;
  }

  const res = await client.query<{ data_type: string }>(
    `SELECT data_type
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = $1
        AND column_name = $2
      LIMIT 1`,
    [tableName, columnName]
  );
  const dt = String(res.rows[0]?.data_type || '').toLowerCase();
  const kind: LegacyColumnKind = !dt ? 'missing' : dt === 'uuid' ? 'uuid' : 'text';
  if (tableName === 'metat5_accounts' && columnName === 'account_uid') cachedAccountUidKind = kind;
  else if (tableName === 'metat5_sso_tickets' && columnName === 'jti') cachedSsoJtiKind = kind;
  else if (tableName === 'metat5_sso_tickets' && columnName === 'code_hash') cachedSsoCodeHashKind = kind;
  else if (tableName === 'metat5_sso_tickets' && columnName === 'account_ref') cachedSsoAccountRefKind = kind;
  return kind;
}

function logMetaT5AuthRejection(params: {
  endpoint: 'sso/redeem' | 'auth/verify-credentials' | 'sso/tickets';
  code: string;
  keyId?: string | null;
  userId?: number | null;
  accountRef?: string | null;
  ticketId?: string | null;
  ipAddress?: string | null;
  detail?: string | null;
}): void {
  console.warn('[METAT5] Auth/SSO rejected', {
    endpoint: params.endpoint,
    code: params.code,
    keyId: params.keyId ?? null,
    userId: params.userId ?? null,
    accountRef: params.accountRef ?? null,
    ticketId: params.ticketId ?? null,
    ip: params.ipAddress ?? '',
    ...(params.detail ? { detail: params.detail } : {}),
  });
}

interface LegacyAccountModeConfig {
  present: boolean;
  demoValue: string;
  realValue: string;
}

let cachedAccountModeConfig: LegacyAccountModeConfig | null = null;

async function resolveAccountModeConfig(client: PoolClient): Promise<LegacyAccountModeConfig> {
  if (cachedAccountModeConfig) return cachedAccountModeConfig;

  const colRes = await client.query<{ data_type: string; udt_schema: string; udt_name: string }>(
    `SELECT data_type, udt_schema, udt_name
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'metat5_accounts'
        AND column_name = 'account_mode'
      LIMIT 1`
  );
  const col = colRes.rows[0];
  if (!col) {
    cachedAccountModeConfig = { present: false, demoValue: 'demo', realValue: 'real' };
    return cachedAccountModeConfig;
  }

  let demoValue = 'demo';
  let realValue = 'real';

  if (String(col.data_type).toLowerCase() === 'user-defined') {
    const enumRes = await client.query<{ enumlabel: string }>(
      `SELECT e.enumlabel
         FROM pg_enum e
         JOIN pg_type t ON t.oid = e.enumtypid
         JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = $1
          AND t.typname = $2
        ORDER BY e.enumsortorder ASC`,
      [col.udt_schema, col.udt_name]
    );
    const labels = enumRes.rows.map((r) => r.enumlabel);
    if (labels.length > 0) {
      demoValue =
        labels.find((l) => l === 'demo') ??
        labels.find((l) => l === 'DEMO') ??
        labels.find((l) => l === 'virtual') ??
        labels.find((l) => l === 'VIRTUAL') ??
        labels[0];
      realValue =
        labels.find((l) => l === 'real') ??
        labels.find((l) => l === 'REAL') ??
        labels.find((l) => l === 'live') ??
        labels.find((l) => l === 'LIVE') ??
        labels[0];
    }
  } else {
    const chkRes = await client.query<{ def: string }>(
      `SELECT pg_get_constraintdef(con.oid) AS def
         FROM pg_constraint con
         JOIN pg_class rel ON rel.oid = con.conrelid
         JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
        WHERE nsp.nspname = current_schema()
          AND rel.relname = 'metat5_accounts'
          AND con.contype = 'c'
          AND pg_get_constraintdef(con.oid) ILIKE '%account_mode%'`
    );
    const checkText = chkRes.rows.map((r) => r.def).join(' ');
    if (checkText) {
      if (/'DEMO'/.test(checkText) && !/'demo'/.test(checkText)) demoValue = 'DEMO';
      else if (/'virtual'/.test(checkText) && !/'demo'/.test(checkText)) demoValue = 'virtual';
      else if (/'VIRTUAL'/.test(checkText) && !/'demo'/.test(checkText)) demoValue = 'VIRTUAL';

      if (/'REAL'/.test(checkText) && !/'real'/.test(checkText)) realValue = 'REAL';
      else if (/'live'/.test(checkText) && !/'real'/.test(checkText)) realValue = 'live';
      else if (/'LIVE'/.test(checkText) && !/'real'/.test(checkText)) realValue = 'LIVE';
    }
  }

  cachedAccountModeConfig = { present: true, demoValue, realValue };
  return cachedAccountModeConfig;
}

const ACCOUNT_CACHE_TTL_MS = 5_000;
const userAccountsCache = new Map<number, { expiresAt: number; value: SerializedMetaT5Account[] }>();
const userAccountsInFlight = new Map<number, Promise<SerializedMetaT5Account[]>>();

type AccountByRefResult = {
  account: SerializedMetaT5Account;
  owner: {
    userId: number;
    email: string;
    fullName: string;
    country: string;
    status: string;
    emailVerified: boolean;
    tradingSuspended: boolean;
  };
  balanceLockedByAdmin: boolean;
};

const accountByRefCache = new Map<string, { expiresAt: number; value: AccountByRefResult }>();
const accountByRefInFlight = new Map<string, Promise<AccountByRefResult>>();

export function invalidateMetaT5AccountCaches(opts?: { accountRef?: string; userId?: number }): void {
  if (!opts || (!opts.accountRef && opts.userId === undefined)) {
    userAccountsCache.clear();
    accountByRefCache.clear();
    return;
  }
  if (opts.userId !== undefined) {
    userAccountsCache.delete(opts.userId);
    for (const [ref, entry] of accountByRefCache.entries()) {
      if (entry.value.owner.userId === opts.userId) {
        accountByRefCache.delete(ref);
      }
    }
  }
  if (opts.accountRef) {
    const ref = opts.accountRef.toUpperCase();
    const existing = accountByRefCache.get(ref);
    accountByRefCache.delete(ref);
    if (existing) {
      userAccountsCache.delete(existing.value.owner.userId);
    }
  }
}

function publishPostCommitBrokerEvents(events: PublishedBrokerEvent[]): void {
  if (events.length === 0) return;
  for (const evt of events) {
    invalidateMetaT5AccountCaches({ accountRef: evt.accountRef, userId: evt.userId });
  }
  if (!brokerEventPublisher) return;
  try {
    brokerEventPublisher(events);
  } catch {
    // Non-fatal post-commit WS fan-out
  }
}

export function getBrokerIdentityForAccount(isVirtual: boolean): {
  companyName: string;
  brokerName: string;
  server: string;
  serverName: string;
  serverRegion: string;
  region: string;
  environment: 'real' | 'demo';
} {
  const companyName = config.metat5.brokerCompanyName || 'DERIV SVG LLC';
  const server = isVirtual
    ? config.metat5.demoServerName || 'Deriv-Demo'
    : config.metat5.realServerName || 'Deriv-Server-02';
  const serverRegion = isVirtual
    ? config.metat5.demoServerRegion || 'SVG'
    : config.metat5.realServerRegion || 'SVG';
  return {
    companyName,
    brokerName: companyName,
    server,
    serverName: server,
    serverRegion,
    region: serverRegion,
    environment: isVirtual ? 'demo' : 'real',
  };
}

export function assertValidPersistedAccountRef(
  account: { id?: number | string; metat5_account_ref?: string | null },
  context = 'account operation'
): string {
  const ref = String(account?.metat5_account_ref || '').trim().toUpperCase();
  if (!ref || !ACCOUNT_REF_RE.test(ref)) {
    throw new MetaT5Error(
      422,
      'MISSING_ACCOUNT_REFERENCE',
      `CFD account (id=${account?.id ?? 'unknown'}) is missing a valid persistent metat5_account_ref for ${context}. Run database migration 008 or resolve via the authenticated integration.`
    );
  }
  return ref;
}

async function appendBrokerEventInServiceTx(
  client: PoolClient,
  params: {
    accountId: number;
    accountRef: string;
    userId: number;
    eventType: string;
    payload: Record<string, unknown>;
  }
): Promise<PublishedBrokerEvent> {
  const safeRef = assertValidPersistedAccountRef({ id: params.accountId, metat5_account_ref: params.accountRef }, 'event emission');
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
    [eventUid, safeRef, accountSeq, params.userId, params.eventType, JSON.stringify(params.payload)]
  );
  return {
    eventSeq: Number(inserted.rows[0].event_seq),
    eventUid,
    accountRef: safeRef,
    accountSeq,
    userId: params.userId,
    eventType: params.eventType,
    payload: params.payload,
    createdAt: inserted.rows[0].created_at,
  };
}

function assertCurrencyMatches(requested: unknown, accountCurrency: string, context: string): string {
  const acctCur = String(accountCurrency || 'USD').trim().toUpperCase();
  if (requested === undefined || requested === null || String(requested).trim() === '') {
    return acctCur;
  }
  const reqCur = String(requested).trim().toUpperCase();
  if (!/^[A-Z]{3,6}$/.test(reqCur)) {
    throw new MetaT5Error(400, 'INVALID_CURRENCY', `Invalid currency code "${reqCur}" for ${context}.`);
  }
  if (reqCur !== acctCur) {
    throw new MetaT5Error(
      400,
      'CURRENCY_MISMATCH',
      `Currency mismatch for ${context}: requested ${reqCur}, account currency is ${acctCur}.`
    );
  }
  return acctCur;
}

async function syncWalletBucketFromConnectedAccountsTx(
  client: PoolClient,
  userId: number,
  isVirtual: boolean,
  bucket: 'mt5_standard' | 'mt5_gold',
  wallets: Record<string, number>
): Promise<void> {
  const rows = await client.query<{ allocated_balance: string | number }>(
    `SELECT allocated_balance FROM metat5_accounts
     WHERE user_id = $1 AND is_virtual = $2 AND wallet_bucket = $3`,
    [userId, isVirtual, bucket]
  );
  const sumCents = rows.rows.reduce((s, r) => s + toCents(Number(r.allocated_balance || 0)), 0);
  wallets[bucket] = fromCents(sumCents);
}

export class MetaT5Error extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type MetaT5WalletBucket = 'main_usd' | 'mt5_standard' | 'mt5_gold';
export type MetaT5AccountStatus = 'active' | 'frozen' | 'suspended' | 'closed';

export interface MetaT5AccountRow {
  id: number;
  metat5_account_ref: string;
  user_id: number;
  connected_account_id: number | null;
  external_login_id: string;
  account_type: string;
  wallet_bucket: string;
  currency: string;
  is_virtual: boolean;
  leverage: number;
  status: MetaT5AccountStatus;
  allocated_balance: string | number;
  reserved_margin: string | number;
  unrealized_pnl: string | number;
  equity: string | number;
  sync_sequence: string | number;
  last_synced_at: string | null;
  last_reconciled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SerializedMetaT5Account {
  id: number;
  metat5AccountRef: string;
  cfdAccountId: string;
  externalUserId: number;
  tradeDerivUserId: number;
  customerId: number;
  connectedAccountId: number | null;
  accountId: number | null;
  externalLoginId: string;
  accountNumber: string;
  accountHolderName?: string;
  accountType: string;
  walletBucket: MetaT5WalletBucket;
  currency: string;
  isVirtual: boolean;
  leverage: number;
  marginMode: 'hedging';
  status: MetaT5AccountStatus;
  broker: string;
  brokerName: string;
  server: string;
  serverName: string;
  serverRegion: string;
  region: string;
  environment: 'real' | 'demo';
  accountMode: 'real' | 'demo';
  allocatedBalance: number;
  balance: number;
  reservedMargin: number;
  margin: number;
  availableBalance: number;
  freeMargin: number;
  marginLevel: number | null;
  marginLevelPct: number | null;
  unrealizedPnl: number;
  equity: number;
  syncSequence: number;
  lastSyncedAt: string | null;
  lastReconciledAt: string | null;
  updatedAt: string;
}

export function serializeMetaT5Account(
  row: MetaT5AccountRow & { u_full_name?: string | null }
): SerializedMetaT5Account {
  const allocatedCents = toCents(Number(row.allocated_balance || 0));
  const reservedCents = toCents(Number(row.reserved_margin || 0));
  const unrealizedCents = toCents(Number(row.unrealized_pnl || 0));
  const equityCents = toCents(Number(row.equity || 0));
  const resolvedEquityCents = equityCents || allocatedCents + unrealizedCents;
  const availableCents = Math.max(0, allocatedCents - reservedCents);
  const freeMarginCents = Math.max(0, resolvedEquityCents - reservedCents);
  const marginLevelPct =
    reservedCents > 0 ? Number(((resolvedEquityCents / reservedCents) * 100).toFixed(2)) : null;
  const bucket: MetaT5WalletBucket =
    row.wallet_bucket === 'mt5_gold' ? 'mt5_gold' : 'mt5_standard';
  const isVirtual = Boolean(row.is_virtual);
  const brokerInfo = getBrokerIdentityForAccount(isVirtual);
  const accountRef = assertValidPersistedAccountRef(row, 'account synchronization');
  const allocated = fromCents(allocatedCents);
  const reserved = fromCents(reservedCents);

  return {
    id: Number(row.id),
    metat5AccountRef: accountRef,
    cfdAccountId: accountRef,
    externalUserId: Number(row.user_id),
    tradeDerivUserId: Number(row.user_id),
    customerId: Number(row.user_id),
    connectedAccountId: row.connected_account_id ? Number(row.connected_account_id) : null,
    accountId: row.connected_account_id ? Number(row.connected_account_id) : null,
    externalLoginId: row.external_login_id,
    accountNumber: row.external_login_id,
    ...(row.u_full_name ? { accountHolderName: String(row.u_full_name) } : {}),
    accountType: row.account_type,
    walletBucket: bucket,
    currency: row.currency || 'USD',
    isVirtual,
    leverage: Number(row.leverage || 1000),
    marginMode: 'hedging',
    status: row.status,
    broker: brokerInfo.companyName,
    brokerName: brokerInfo.companyName,
    server: brokerInfo.server,
    serverName: brokerInfo.server,
    serverRegion: brokerInfo.serverRegion,
    region: brokerInfo.serverRegion,
    environment: brokerInfo.environment,
    accountMode: brokerInfo.environment,
    allocatedBalance: allocated,
    balance: allocated,
    reservedMargin: reserved,
    margin: reserved,
    availableBalance: fromCents(availableCents),
    freeMargin: fromCents(freeMarginCents),
    marginLevel: marginLevelPct,
    marginLevelPct,
    unrealizedPnl: fromCents(unrealizedCents),
    equity: fromCents(resolvedEquityCents),
    syncSequence: Number(row.sync_sequence || 0),
    lastSyncedAt: row.last_synced_at,
    lastReconciledAt: row.last_reconciled_at,
    updatedAt: row.updated_at,
  };
}

function parseWalletJson(raw: string | null | undefined): Record<string, number> {
  const base = { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
  try {
    const parsed = JSON.parse(raw || '{}');
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        const n = Number(v);
        if (Number.isFinite(n)) (base as Record<string, number>)[k] = fromCents(toCents(n));
      }
    }
  } catch {
    // keep zeroed defaults
  }
  return base;
}

function isCfdPlatform(platform: string | null | undefined, accountType?: string | null): boolean {
  const s = `${platform || ''} ${accountType || ''}`.toLowerCase();
  return (
    s.includes('mt5') ||
    s.includes('ctrader') ||
    s.includes('cfd') ||
    s.includes('standard') ||
    s.includes('swap') ||
    s.includes('zero') ||
    s.includes('gold') ||
    s.includes('fin')
  );
}

function bucketForCfdAccount(accountType: string | null | undefined, platform?: string | null): 'mt5_standard' | 'mt5_gold' {
  const s = `${accountType || ''} ${platform || ''}`.toLowerCase();
  return s.includes('gold') || s.includes('swap') || s.includes('ctrader') ? 'mt5_gold' : 'mt5_standard';
}

export function assertIdempotencyKey(raw: unknown): string {
  const key = String(raw || '').trim();
  if (!IDEMPOTENCY_KEY_RE.test(key)) {
    throw new MetaT5Error(
      400,
      'INVALID_IDEMPOTENCY_KEY',
      'A valid Idempotency-Key (8-128 chars: letters, digits, ., _, :, -) is required.'
    );
  }
  return key;
}

export async function appendMetaT5AuditLog(
  client: PoolClient | null,
  params: {
    eventType: string;
    actorType: 'user' | 'service' | 'admin' | 'system';
    actorId: string;
    userId?: number | null;
    accountRef?: string | null;
    ipAddress?: string;
    outcome: 'success' | 'rejected' | 'error';
    reason?: string;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  const sql = `
    INSERT INTO metat5_audit_logs
      (event_uid, event_type, actor_type, actor_id, user_id, metat5_account_ref, ip_address, outcome, reason, details_json)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
  `;
  const values = [
    generateUid('m5aud'),
    params.eventType.slice(0, 80),
    params.actorType,
    String(params.actorId || 'unknown').slice(0, 120),
    params.userId ?? null,
    params.accountRef ?? null,
    String(params.ipAddress || '').slice(0, 80),
    params.outcome,
    String(params.reason || '').slice(0, 200),
    JSON.stringify(params.details || {}),
  ];
  try {
    if (client) {
      await client.query(sql, values);
    } else {
      await execute(sql, values);
    }
  } catch (err: any) {
    // Do not mask primary financial/auth errors if audit log write experiences transient issue inside non-tx context
    if (client) {
      console.error('[METAT5] Audit log write failed inside transaction:', {
        eventType: params.eventType.slice(0, 80),
        actorType: params.actorType,
        outcome: params.outcome,
        pgCode: typeof err?.code === 'string' ? err.code : null,
        table: typeof err?.table === 'string' ? err.table : null,
        column: typeof err?.column === 'string' ? err.column : null,
        constraint: typeof err?.constraint === 'string' ? err.constraint : null,
      });
      const wrapped = new Error('Failed to write required METAT5 audit log record') as Error & {
        code?: string;
        table?: string;
        column?: string;
        constraint?: string;
        detail?: string;
        hint?: string;
        cause?: unknown;
      };
      if (typeof err?.code === 'string') wrapped.code = err.code;
      if (typeof err?.table === 'string') wrapped.table = err.table;
      if (typeof err?.column === 'string') wrapped.column = err.column;
      if (typeof err?.constraint === 'string') wrapped.constraint = err.constraint;
      if (typeof err?.detail === 'string') wrapped.detail = err.detail;
      if (typeof err?.hint === 'string') wrapped.hint = err.hint;
      wrapped.cause = err;
      throw wrapped;
    }
  }
}

export async function consumeRequestNonce(keyId: string, nonce: string): Promise<boolean> {
  // Opportunistically prune expired nonces with low overhead
  if (Math.random() < 0.05) {
    execute('DELETE FROM metat5_request_nonces WHERE expires_at <= NOW()').catch(() => {});
  }
  const inserted = await queryOne<{ nonce: string }>(
    `INSERT INTO metat5_request_nonces (key_id, nonce, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '10 minutes')
     ON CONFLICT (key_id, nonce) DO NOTHING
     RETURNING nonce`,
    [keyId, nonce]
  );
  return Boolean(inserted?.nonce);
}

export function assertUserCanTransact(user: {
  status: string;
  trading_suspended?: boolean;
  locked_until?: string | null;
}, action: 'sso' | 'allocate' | 'withdraw' | 'trade'): void {
  const status = String(user.status || '').toLowerCase();
  if (status !== 'active') {
    throw new MetaT5Error(403, 'USER_ACCOUNT_INACTIVE', `User account is ${status}.`);
  }
  if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    throw new MetaT5Error(403, 'USER_ACCOUNT_LOCKED', 'User account is temporarily locked.');
  }
  if ((action === 'sso' || action === 'allocate' || action === 'trade') && Boolean(user.trading_suspended)) {
    throw new MetaT5Error(403, 'TRADING_SUSPENDED', 'Trading is currently suspended for this account.');
  }
}

function assertAccountModeConsistent(params: {
  account: MetaT5AccountRow;
  endpoint: 'sso/tickets' | 'auth/verify-credentials';
  userId: number;
  keyId?: string | null;
  ipAddress?: string | null;
}): void {
  const rowAccountModeRaw = String((params.account as unknown as { account_mode?: unknown }).account_mode ?? '')
    .trim()
    .toLowerCase();
  const rowModeIsVirtual =
    rowAccountModeRaw === 'demo' || rowAccountModeRaw === 'virtual' || rowAccountModeRaw === 'paper'
      ? true
      : rowAccountModeRaw === 'real' || rowAccountModeRaw === 'live'
        ? false
        : undefined;
  const effectiveIsVirtual = Boolean(params.account.is_virtual);
  if (rowModeIsVirtual !== undefined && rowModeIsVirtual !== effectiveIsVirtual) {
    logMetaT5AuthRejection({
      endpoint: params.endpoint,
      code: 'ACCOUNT_MODE_CONFLICT',
      keyId: params.keyId ?? null,
      userId: params.userId,
      accountRef: params.account.metat5_account_ref,
      ipAddress: params.ipAddress ?? null,
      detail: `account_mode_conflict mode=${rowAccountModeRaw} isVirtual=${effectiveIsVirtual}`,
    });
    throw new MetaT5Error(
      409,
      'ACCOUNT_MODE_CONFLICT',
      `Account ${params.account.metat5_account_ref} has conflicting account_mode metadata (mode=${rowAccountModeRaw}, environment=${effectiveIsVirtual ? 'demo' : 'real'}).`,
      {
        accountRef: params.account.metat5_account_ref,
        accountMode: rowAccountModeRaw,
        isVirtual: effectiveIsVirtual,
      }
    );
  }
}

export async function resolveOrCreateMappingTx(
  client: PoolClient,
  userId: number,
  opts: {
    connectedAccountId?: number | null;
    accountRef?: string | null;
    isVirtual?: boolean;
    preferredBucket?: 'mt5_standard' | 'mt5_gold';
  }
): Promise<{ account: MetaT5AccountRow; balanceLockedByAdmin: boolean }> {
  if (opts.accountRef) {
    const existingRes = await client.query<MetaT5AccountRow>(
      'SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1 FOR UPDATE',
      [opts.accountRef]
    );
    if (existingRes.rows.length > 1) {
      throw new MetaT5Error(
        409,
        'DUPLICATE_ACCOUNT_REFERENCE',
        `Multiple account records share reference ${opts.accountRef}. Manual reconciliation is required.`
      );
    }
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
    }
    if (Number(existing.user_id) !== userId) {
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to the authenticated user.');
    }
    if (
      opts.connectedAccountId &&
      opts.connectedAccountId > 0 &&
      Number(existing.connected_account_id) !== Number(opts.connectedAccountId)
    ) {
      throw new MetaT5Error(
        409,
        'ACCOUNT_MAPPING_CONFLICT',
        `Account reference ${opts.accountRef} does not match connected CFD account ID ${opts.connectedAccountId}.`
      );
    }
    assertValidPersistedAccountRef(existing, 'account lookup');
    let locked = false;
    if (existing.connected_account_id) {
      const caRes = await client.query<{
        id: number;
        user_id: number;
        is_virtual: boolean;
        balance_locked_by_admin: boolean;
      }>(
        'SELECT id, user_id, COALESCE(is_virtual, FALSE) AS is_virtual, COALESCE(balance_locked_by_admin, FALSE) AS balance_locked_by_admin FROM connected_accounts WHERE id = $1',
        [existing.connected_account_id]
      );
      const caRow = caRes.rows[0];
      if (caRow) {
        if (Number(caRow.user_id) !== userId) {
          throw new MetaT5Error(
            403,
            'ACCOUNT_OWNERSHIP_MISMATCH',
            'Linked CFD account does not belong to the authenticated user.'
          );
        }
        if (Boolean(caRow.is_virtual) !== Boolean(existing.is_virtual)) {
          throw new MetaT5Error(
            409,
            'ACCOUNT_ENVIRONMENT_CONFLICT',
            `Account ${existing.metat5_account_ref} has conflicting environment state with its linked CFD account.`,
            {
              accountRef: existing.metat5_account_ref,
              accountIsVirtual: Boolean(existing.is_virtual),
              connectedAccountIsVirtual: Boolean(caRow.is_virtual),
            }
          );
        }
        locked = Boolean(caRow.balance_locked_by_admin);
      }
    }
    return { account: existing, balanceLockedByAdmin: locked };
  }

  let connectedRow: any = null;
  if (opts.connectedAccountId && opts.connectedAccountId > 0) {
    const caRes = await client.query<any>(
      'SELECT * FROM connected_accounts WHERE id = $1 FOR UPDATE',
      [opts.connectedAccountId]
    );
    connectedRow = caRes.rows[0];
    if (!connectedRow) {
      throw new MetaT5Error(404, 'CONNECTED_ACCOUNT_NOT_FOUND', 'CFD trading account not found.');
    }
    if (Number(connectedRow.user_id) !== userId) {
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'CFD account does not belong to the authenticated user.');
    }
    if (!isCfdPlatform(connectedRow.platform, connectedRow.account_type)) {
      throw new MetaT5Error(400, 'INVALID_CFD_ACCOUNT', 'Selected account is not a CFD account.');
    }
  } else {
    const wantVirtual = opts.isVirtual === true;
    const caRes = await client.query<any>(
      `SELECT * FROM connected_accounts
       WHERE user_id = $1 AND is_virtual = $2 AND status = 'active'
         AND (
           LOWER(platform) LIKE '%mt5%'
           OR LOWER(platform) LIKE '%cfd%'
           OR LOWER(platform) = 'ctrader'
           OR LOWER(account_type) LIKE '%cfd%'
           OR LOWER(account_type) LIKE '%standard%'
           OR LOWER(account_type) LIKE '%gold%'
           OR LOWER(account_type) LIKE '%swap%'
           OR LOWER(account_type) LIKE '%zero%'
           OR LOWER(account_type) LIKE '%fin%'
         )
       ORDER BY id ASC
       FOR UPDATE`,
      [userId, wantVirtual]
    );
    if (opts.preferredBucket && caRes.rows.length > 0) {
      connectedRow =
        caRes.rows.find((row) => bucketForCfdAccount(row.account_type, row.platform) === opts.preferredBucket) ||
        caRes.rows[0];
    } else {
      connectedRow = caRes.rows[0] || null;
    }

    if (!connectedRow) {
      // Check if user already has a mapped metat5_account with matching mode (without fabricating capital)
      const existingMapRes = await client.query<MetaT5AccountRow>(
        opts.preferredBucket
          ? `SELECT * FROM metat5_accounts
             WHERE user_id = $1 AND is_virtual = $2
             ORDER BY CASE WHEN wallet_bucket = $3 THEN 0 ELSE 1 END, id ASC
             LIMIT 1
             FOR UPDATE`
          : `SELECT * FROM metat5_accounts
             WHERE user_id = $1 AND is_virtual = $2
             ORDER BY id ASC LIMIT 1
             FOR UPDATE`,
        opts.preferredBucket ? [userId, wantVirtual, opts.preferredBucket] : [userId, wantVirtual]
      );
      if (existingMapRes.rows[0]) {
        assertValidPersistedAccountRef(existingMapRes.rows[0], 'account resolution');
        return { account: existingMapRes.rows[0], balanceLockedByAdmin: false };
      }

      // Create an authoritative zero-balance CFD account mapping (never injects synthetic or automatic demo capital)
      const bucket = opts.preferredBucket || 'mt5_standard';
      const accountType = bucket === 'mt5_gold' ? 'Gold' : 'CFDs | Standard';
      const loginId = await generateUniqueAccountId(wantVirtual, client);
      const insertedCa = await client.query<any>(
        `INSERT INTO connected_accounts (
          user_id, deriv_login_id, deriv_account_id, external_deriv_login_id,
          account_type, platform, currency, is_virtual, balance, last_known_balance,
          balance_locked_by_admin, status, scopes
        ) VALUES ($1, $2, $2, '', $3, $4, 'USD', $5, 0, 0, FALSE, 'active', 'trade account_manage')
        RETURNING *`,
        [userId, loginId, accountType, bucket === 'mt5_gold' ? 'mt5_gold' : 'mt5', wantVirtual]
      );
      connectedRow = insertedCa.rows[0];
    }
  }

  // Check if mapping already exists for this connected_account_id
  const mappedRes = await client.query<MetaT5AccountRow>(
    'SELECT * FROM metat5_accounts WHERE connected_account_id = $1 FOR UPDATE',
    [connectedRow.id]
  );
  if (mappedRes.rows.length > 1) {
    throw new MetaT5Error(
      409,
      'DUPLICATE_ACCOUNT_MAPPING',
      `Multiple METAT5 account mappings exist for CFD account ID ${connectedRow.id}. Manual reconciliation is required.`
    );
  }
  if (mappedRes.rows[0]) {
    if (Number(mappedRes.rows[0].user_id) !== userId) {
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Mapped METAT5 account does not belong to the authenticated user.');
    }
    if (Boolean(connectedRow.is_virtual) !== Boolean(mappedRes.rows[0].is_virtual)) {
      throw new MetaT5Error(
        409,
        'ACCOUNT_ENVIRONMENT_CONFLICT',
        `Account ${mappedRes.rows[0].metat5_account_ref} has conflicting environment state with its linked CFD account.`,
        {
          accountRef: mappedRes.rows[0].metat5_account_ref,
          accountIsVirtual: Boolean(mappedRes.rows[0].is_virtual),
          connectedAccountIsVirtual: Boolean(connectedRow.is_virtual),
        }
      );
    }
    assertValidPersistedAccountRef(mappedRes.rows[0], 'connected account mapping');
    return {
      account: mappedRes.rows[0],
      balanceLockedByAdmin: Boolean(connectedRow.balance_locked_by_admin),
    };
  }

  // Zero-synthetic-capital rule: new mappings ALWAYS start at 0.00 allocated_balance.
  // Funds only enter METAT5 through explicit atomic idempotent allocations from actual TRADE DERIV wallets.
  const bucket = bucketForCfdAccount(connectedRow.account_type, connectedRow.platform);
  const leverage = bucket === 'mt5_gold' ? 500 : 1000;
  const accountRef = generateMetaT5AccountRef();
  const isVirtual = Boolean(connectedRow.is_virtual);
  const accountUidKind = await resolveLegacyColumnKind(client, 'metat5_accounts', 'account_uid');
  const accountModeCfg = await resolveAccountModeConfig(client);

  const insertCols: string[] = [];
  const insertVals: unknown[] = [];
  if (accountUidKind !== 'missing') {
    insertCols.push('account_uid');
    insertVals.push(accountUidKind === 'uuid' ? crypto.randomUUID() : accountRef);
  }
  if (accountModeCfg.present) {
    insertCols.push('account_mode');
    insertVals.push(isVirtual ? accountModeCfg.demoValue : accountModeCfg.realValue);
  }
  insertCols.push(
    'metat5_account_ref',
    'user_id',
    'connected_account_id',
    'external_login_id',
    'account_type',
    'wallet_bucket',
    'currency',
    'is_virtual',
    'leverage',
    'status'
  );
  insertVals.push(
    accountRef,
    userId,
    connectedRow.id,
    String(connectedRow.deriv_account_id || connectedRow.deriv_login_id),
    String(connectedRow.account_type || 'CFDs | Standard'),
    bucket,
    String(connectedRow.currency || 'USD').toUpperCase(),
    isVirtual,
    leverage,
    connectedRow.status === 'active' ? 'active' : 'frozen'
  );

  const placeholders = insertVals.map((_, idx) => `$${idx + 1}`).join(', ');
  let inserted;
  try {
    inserted = await client.query<MetaT5AccountRow>(
      `INSERT INTO metat5_accounts (
        ${insertCols.join(', ')},
        allocated_balance, reserved_margin, unrealized_pnl, equity, sync_sequence
      ) VALUES (${placeholders}, 0.00, 0.00, 0.00, 0.00, 0)
      RETURNING *`,
      insertVals
    );
  } catch (err: any) {
    if (String(err?.code || '') === '23505') {
      throw new MetaT5Error(
        409,
        'ACCOUNT_MAPPING_CONFLICT',
        'A concurrent or duplicate account mapping conflict occurred. Please retry.'
      );
    }
    throw err;
  }

  invalidateMetaT5AccountCaches({ userId, accountRef });

  return {
    account: inserted.rows[0],
    balanceLockedByAdmin: Boolean(connectedRow.balance_locked_by_admin),
  };
}

export const DEFAULT_DEMO_CFD_BALANCE_USD = 10000;

/**
 * Idempotently ensures a user has an active Deriv-Demo CFD account in metat5_accounts
 * compatible with legacy migrations 009-011 (account_uid, account_mode = 'demo').
 * Never resets or modifies an existing Demo account.
 * When seedDefaultBalance is true and the newly created account is at 0.00, it seeds
 * the virtual balance with a matching immutable ledger allocation so drift remains 0.00.
 */
export async function ensureDemoMetaT5AccountTx(
  client: PoolClient,
  userId: number,
  opts?: { seedDefaultBalance?: boolean; defaultBalance?: number }
): Promise<{ account: MetaT5AccountRow; created: boolean; event?: PublishedBrokerEvent }> {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`demo_ensure:${userId}`]);
  const existingRes = await client.query<MetaT5AccountRow>(
    `SELECT * FROM metat5_accounts
     WHERE user_id = $1 AND is_virtual = TRUE
     ORDER BY id ASC
     LIMIT 1
     FOR UPDATE`,
    [userId]
  );
  if (existingRes.rows[0]) {
    assertValidPersistedAccountRef(existingRes.rows[0], 'demo account lookup');
    return { account: existingRes.rows[0], created: false };
  }

  const { account: createdRow } = await resolveOrCreateMappingTx(client, userId, {
    isVirtual: true,
    preferredBucket: 'mt5_standard',
  });

  if (opts?.seedDefaultBalance && toCents(Number(createdRow.allocated_balance || 0)) === 0) {
    const rawTarget = Number(opts.defaultBalance ?? DEFAULT_DEMO_CFD_BALANCE_USD);
    const seedAmount =
      Number.isFinite(rawTarget) && rawTarget > 0
        ? fromCents(toCents(rawTarget))
        : DEFAULT_DEMO_CFD_BALANCE_USD;
    const updatedRes = await client.query<MetaT5AccountRow>(
      `UPDATE metat5_accounts
       SET allocated_balance = $1,
           equity = $1,
           sync_sequence = COALESCE(sync_sequence, 0) + 1,
           last_synced_at = NOW(),
           updated_at = NOW()
       WHERE id = $2 AND is_virtual = TRUE
       RETURNING *`,
      [seedAmount.toFixed(2), createdRow.id]
    );
    const updated = updatedRes.rows[0];
    if (!updated) {
      throw new MetaT5Error(500, 'DEMO_PROVISION_GUARD_FAILED', 'Refused to apply demo balance to a non-demo account.');
    }

    if (createdRow.connected_account_id) {
      await client.query(
        `UPDATE connected_accounts
         SET balance = $1, last_known_balance = $1, updated_at = NOW()
         WHERE id = $2 AND is_virtual = TRUE`,
        [seedAmount, createdRow.connected_account_id]
      );
    }

    await client.query(
      `INSERT INTO metat5_ledger_entries (
        entry_uid, metat5_account_id, metat5_account_ref, user_id,
        entry_type, direction, amount, signed_amount,
        balance_before, balance_after, reserved_margin_before, reserved_margin_after,
        currency, source_bucket, reference_id,
        actor_type, actor_id, metadata_json
      ) VALUES (
        $1, $2, $3, $4,
        'allocation', 'credit', $5, $5,
        0.00, $5, 0.00, 0.00,
        $6, $7, $8,
        'system', 'demo-provision', $9::jsonb
      )`,
      [
        generateUid('m5led'),
        updated.id,
        updated.metat5_account_ref,
        userId,
        seedAmount.toFixed(2),
        updated.currency || 'USD',
        updated.wallet_bucket || 'mt5_standard',
        `demo_initial_provision:${userId}`,
        JSON.stringify({ server: config.metat5.demoServerName, environment: 'demo', reason: 'initial_demo_provision' }),
      ]
    );

    const event = await appendBrokerEventInServiceTx(client, {
      accountId: updated.id,
      accountRef: updated.metat5_account_ref,
      userId,
      eventType: 'account.updated',
      payload: {
        account: serializeMetaT5Account(updated),
        reason: 'initial_demo_provision',
        balanceBefore: 0,
        balanceAfter: seedAmount,
      },
    });

    invalidateMetaT5AccountCaches({ userId, accountRef: updated.metat5_account_ref });
    return { account: updated, created: true, event };
  }

  return { account: createdRow, created: true };
}

export async function ensureDemoMetaT5Account(
  userId: number,
  opts?: { seedDefaultBalance?: boolean; defaultBalance?: number }
): Promise<{ account: SerializedMetaT5Account; created: boolean }> {
  const postCommitEvents: PublishedBrokerEvent[] = [];
  const res = await withTransaction(async (client) => {
    const userRes = await client.query<{ id: number; full_name: string }>(
      'SELECT id, full_name FROM users WHERE id = $1 FOR UPDATE',
      [userId]
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new MetaT5Error(404, 'USER_NOT_FOUND', 'User account not found.');
    }
    const { account, created, event } = await ensureDemoMetaT5AccountTx(client, userId, {
      seedDefaultBalance: opts?.seedDefaultBalance ?? true,
      defaultBalance: opts?.defaultBalance,
    });
    if (event) postCommitEvents.push(event);
    return {
      account: serializeMetaT5Account({ ...account, u_full_name: user.full_name }),
      created,
    };
  });
  publishPostCommitBrokerEvents(postCommitEvents);
  return res;
}

export async function listUserMetaT5Accounts(userId: number): Promise<SerializedMetaT5Account[]> {
  const cached = userAccountsCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  const existing = userAccountsInFlight.get(userId);
  if (existing) return existing;

  const task = query<MetaT5AccountRow & { u_full_name: string }>(
    `SELECT m.*, u.full_name AS u_full_name
     FROM metat5_accounts m
     JOIN users u ON u.id = m.user_id
     WHERE m.user_id = $1
     ORDER BY m.is_virtual ASC, m.id ASC`,
    [userId]
  )
    .then((rows) => {
      const serialized = rows.map(serializeMetaT5Account);
      userAccountsCache.set(userId, { expiresAt: Date.now() + ACCOUNT_CACHE_TTL_MS, value: serialized });
      return serialized;
    })
    .finally(() => {
      userAccountsInFlight.delete(userId);
    });

  userAccountsInFlight.set(userId, task);
  return task;
}

export async function getMetaT5AccountByRef(accountRef: string): Promise<AccountByRefResult> {
  const key = String(accountRef || '').trim().toUpperCase();
  const cached = accountByRefCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  const existing = accountByRefInFlight.get(key);
  if (existing) return existing;

  const task = query<
    MetaT5AccountRow & {
      u_email: string;
      u_full_name: string;
      u_country: string;
      u_status: string;
      u_email_verified: boolean;
      u_trading_suspended: boolean;
      ca_locked: boolean | null;
    }
  >(
    `SELECT m.*, u.email AS u_email, u.full_name AS u_full_name, u.country AS u_country,
            u.status AS u_status, COALESCE(u.email_verified, FALSE) AS u_email_verified,
            COALESCE(u.trading_suspended, FALSE) AS u_trading_suspended,
            ca.balance_locked_by_admin AS ca_locked
     FROM metat5_accounts m
     JOIN users u ON u.id = m.user_id
     LEFT JOIN connected_accounts ca ON ca.id = m.connected_account_id
     WHERE m.metat5_account_ref = $1`,
    [key]
  )
    .then((rows) => {
      if (rows.length > 1) {
        throw new MetaT5Error(
          409,
          'DUPLICATE_ACCOUNT_REFERENCE',
          `Multiple account records share reference ${key}. Manual reconciliation is required.`
        );
      }
      const row = rows[0];
      if (!row) {
        throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
      }
      const result: AccountByRefResult = {
        account: serializeMetaT5Account(row),
        owner: {
          userId: Number(row.user_id),
          email: row.u_email,
          fullName: row.u_full_name,
          country: row.u_country || 'Kenya',
          status: row.u_status,
          emailVerified: Boolean(row.u_email_verified),
          tradingSuspended: Boolean(row.u_trading_suspended),
        },
        balanceLockedByAdmin: Boolean(row.ca_locked),
      };
      accountByRefCache.set(key, { expiresAt: Date.now() + ACCOUNT_CACHE_TTL_MS, value: result });
      return result;
    })
    .finally(() => {
      accountByRefInFlight.delete(key);
    });

  accountByRefInFlight.set(key, task);
  return task;
}

export async function issueMetaT5SsoTicket(params: {
  userId: number;
  connectedAccountId?: number | null;
  accountRef?: string | null;
  isVirtual?: boolean;
  expectedIsVirtual?: boolean;
  preferredBucket?: 'mt5_standard' | 'mt5_gold';
  originIp?: string;
  userAgent?: string;
}): Promise<{
  ticket: string;
  ticketId: string;
  launchUrl: string;
  expiresAt: string;
  expiresInSeconds: number;
  account: SerializedMetaT5Account;
}> {
  if (!config.metat5.enabled) {
    throw new MetaT5Error(
      503,
      'METAT5_NOT_CONFIGURED',
      'METAT5 integration is not configured on the server (METAT5_BASE_URL and METAT5_HMAC_SECRET required).'
    );
  }

  return withTransaction(async (client) => {
    const userRes = await client.query<any>(
      `SELECT id, email, full_name, role, status, locked_until,
              COALESCE(trading_suspended, FALSE) AS trading_suspended,
              COALESCE(access_metat5, TRUE) AS access_metat5
       FROM users WHERE id = $1 FOR UPDATE`,
      [params.userId]
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new MetaT5Error(404, 'USER_NOT_FOUND', 'User account not found.');
    }
    if (String(user.role || '').toLowerCase() !== 'owner' && user.access_metat5 === false) {
      throw new MetaT5Error(403, 'METAT5_ACCESS_DISABLED', 'METAT5 terminal access is disabled for this account.');
    }
    assertUserCanTransact(user, 'sso');

    let resolvedMapping: { account: MetaT5AccountRow; balanceLockedByAdmin: boolean };
    try {
      resolvedMapping = await resolveOrCreateMappingTx(client, params.userId, {
        connectedAccountId: params.connectedAccountId,
        accountRef: params.accountRef,
        isVirtual: params.isVirtual,
        preferredBucket: params.preferredBucket,
      });
    } catch (err) {
      if (err instanceof MetaT5Error) {
        logMetaT5AuthRejection({
          endpoint: 'sso/tickets',
          code: err.code,
          userId: params.userId,
          accountRef: params.accountRef ?? null,
          ipAddress: params.originIp,
          detail: err.code === 'ACCOUNT_OWNERSHIP_MISMATCH' ? 'ownership_denied' : undefined,
        });
      }
      throw err;
    }
    const { account, balanceLockedByAdmin } = resolvedMapping;

    if (Number(account.user_id) !== params.userId) {
      logMetaT5AuthRejection({
        endpoint: 'sso/tickets',
        code: 'ACCOUNT_OWNERSHIP_MISMATCH',
        userId: params.userId,
        accountRef: account.metat5_account_ref,
        ipAddress: params.originIp,
        detail: 'post_resolve_owner_mismatch',
      });
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to the authenticated user.');
    }

    const effectiveIsVirtual = Boolean(account.is_virtual);
    assertAccountModeConsistent({
      account,
      endpoint: 'sso/tickets',
      userId: params.userId,
      ipAddress: params.originIp,
    });

    if (params.expectedIsVirtual !== undefined && effectiveIsVirtual !== params.expectedIsVirtual) {
      logMetaT5AuthRejection({
        endpoint: 'sso/tickets',
        code: 'ENVIRONMENT_MISMATCH',
        userId: params.userId,
        accountRef: account.metat5_account_ref,
        ipAddress: params.originIp,
        detail: `requested=${params.expectedIsVirtual ? 'demo' : 'real'} actual=${effectiveIsVirtual ? 'demo' : 'real'}`,
      });
      throw new MetaT5Error(
        400,
        'ENVIRONMENT_MISMATCH',
        `Requested environment (${params.expectedIsVirtual ? 'demo' : 'real'}) does not match account ${account.metat5_account_ref} (${effectiveIsVirtual ? 'demo' : 'real'}).`
      );
    }

    if (account.status !== 'active') {
      throw new MetaT5Error(403, 'ACCOUNT_NOT_ACTIVE', `CFD account is ${account.status}.`);
    }
    if (balanceLockedByAdmin) {
      throw new MetaT5Error(403, 'ACCOUNT_LOCKED_BY_ADMIN', 'CFD account is temporarily locked by administration.');
    }

    const rawTicket = generateSsoTicket();
    const ticketHash = hashSsoTicket(rawTicket);
    const ticketId = generateUid('m5sso');
    const ttlSeconds = config.metat5.ssoTicketTtlSeconds;

    const jti = crypto.randomUUID();
    const ssoJtiKind = await resolveLegacyColumnKind(client, 'metat5_sso_tickets', 'jti');
    const ssoCodeHashKind = await resolveLegacyColumnKind(client, 'metat5_sso_tickets', 'code_hash');
    const ssoAccountRefKind = await resolveLegacyColumnKind(client, 'metat5_sso_tickets', 'account_ref');

    const insertCols: string[] = [];
    const insertVals: unknown[] = [];
    if (ssoJtiKind !== 'missing') {
      insertCols.push('jti');
      insertVals.push(jti);
    }
    if (ssoCodeHashKind !== 'missing') {
      insertCols.push('code_hash');
      insertVals.push(ticketHash);
    }
    if (ssoAccountRefKind !== 'missing') {
      insertCols.push('account_ref');
      insertVals.push(account.metat5_account_ref);
    }
    insertCols.push(
      'ticket_id',
      'ticket_hash',
      'user_id',
      'metat5_account_id',
      'metat5_account_ref',
      'status',
      'origin_ip',
      'user_agent'
    );
    insertVals.push(
      ticketId,
      ticketHash,
      params.userId,
      account.id,
      account.metat5_account_ref,
      'issued',
      String(params.originIp || '').slice(0, 80),
      String(params.userAgent || '').slice(0, 250)
    );
    const placeholders = insertVals.map((_, idx) => `$${idx + 1}`).join(', ');
    const ttlParamIdx = insertVals.length + 1;
    insertVals.push(ttlSeconds);

    const inserted = await client.query<{ expires_at: string }>(
      `INSERT INTO metat5_sso_tickets (${insertCols.join(', ')}, expires_at)
       VALUES (${placeholders}, NOW() + make_interval(secs => $${ttlParamIdx}))
       RETURNING expires_at`,
      insertVals
    );

    const launchBroker = getBrokerIdentityForAccount(Boolean(account.is_virtual));
    const launchUrl = buildMetaT5LaunchUrl({
      baseUrl: config.metat5.baseUrl,
      callbackPath: config.metat5.ssoCallbackPath,
      ticket: rawTicket,
      accountRef: account.metat5_account_ref,
      environment: launchBroker.environment,
      server: launchBroker.server,
    });

    await appendMetaT5AuditLog(client, {
      eventType: 'sso_ticket_issued',
      actorType: 'user',
      actorId: String(params.userId),
      userId: params.userId,
      accountRef: account.metat5_account_ref,
      ipAddress: params.originIp,
      outcome: 'success',
      details: { ticketId, ttlSeconds, isVirtual: account.is_virtual },
    });

    return {
      ticket: rawTicket,
      ticketId,
      launchUrl,
      expiresAt: inserted.rows[0].expires_at,
      expiresInSeconds: ttlSeconds,
      account: serializeMetaT5Account(account),
    };
  });
}

export async function redeemMetaT5SsoTicket(params: {
  rawTicket: string;
  keyId: string;
  ipAddress?: string;
}): Promise<{
  ticketId: string;
  redeemedAt: string;
  metat5AccountRef: string;
  user: {
    userId: number;
    tradeDerivUserId: number;
    externalUserId: string;
    email: string;
    fullName: string;
    country: string;
    status: string;
    emailVerified: boolean;
    cfdAccountId: string;
    metat5AccountRef: string;
    currency: string;
    leverage: number;
    marginMode: 'hedging';
    server: string;
    region: string;
    brokerName: string;
    environment: 'real' | 'demo';
  };
  account: SerializedMetaT5Account;
  selectedAccount: SerializedMetaT5Account;
  primaryAccount: SerializedMetaT5Account;
  accounts: SerializedMetaT5Account[];
}> {
  const cleanTicket = String(params.rawTicket || '').trim();
  if (!cleanTicket || cleanTicket.length < 20 || cleanTicket.length > 256) {
    logMetaT5AuthRejection({
      endpoint: 'sso/redeem',
      code: 'INVALID_TICKET_FORMAT',
      keyId: params.keyId,
      ipAddress: params.ipAddress,
    });
    throw new MetaT5Error(400, 'INVALID_TICKET_FORMAT', 'Invalid SSO ticket format.');
  }
  const ticketHash = hashSsoTicket(cleanTicket);

  const postCommitEvents: PublishedBrokerEvent[] = [];
  const result = await withTransaction(async (client) => {
    // Atomic single-use transition prevents double redemption under race conditions
    const redeemedRes = await client.query<{
      ticket_id: string;
      user_id: number;
      metat5_account_id: number;
      metat5_account_ref: string;
      redeemed_at: string;
    }>(
      `UPDATE metat5_sso_tickets
       SET status = 'redeemed', redeemed_at = NOW(), redeemed_by_key_id = $2
       WHERE ticket_hash = $1 AND status = 'issued' AND expires_at > NOW()
       RETURNING ticket_id, user_id, metat5_account_id, metat5_account_ref, redeemed_at`,
      [ticketHash, params.keyId]
    );

    const ticket = redeemedRes.rows[0];
    if (!ticket) {
      const inspectRes = await client.query<{
        ticket_id: string;
        status: string;
        expires_at: string;
        user_id: number;
        metat5_account_ref: string;
      }>(
        'SELECT ticket_id, status, expires_at, user_id, metat5_account_ref FROM metat5_sso_tickets WHERE ticket_hash = $1',
        [ticketHash]
      );
      const existing = inspectRes.rows[0];
      let code = 'TICKET_INVALID';
      let msg = 'SSO ticket not found or invalid.';
      if (existing) {
        if (existing.status === 'redeemed') {
          code = 'TICKET_ALREADY_REDEEMED';
          msg = 'SSO ticket has already been redeemed.';
        } else if (existing.status === 'revoked') {
          code = 'TICKET_REVOKED';
          msg = 'SSO ticket has been revoked.';
        } else if (new Date(existing.expires_at).getTime() <= Date.now()) {
          await client.query(
            "UPDATE metat5_sso_tickets SET status = 'expired' WHERE ticket_hash = $1 AND status = 'issued'",
            [ticketHash]
          );
          code = 'TICKET_EXPIRED';
          msg = 'SSO ticket has expired.';
        } else if (existing.status === 'expired') {
          code = 'TICKET_EXPIRED';
          msg = 'SSO ticket has expired.';
        }
      }
      logMetaT5AuthRejection({
        endpoint: 'sso/redeem',
        code,
        keyId: params.keyId,
        userId: existing?.user_id ?? null,
        accountRef: existing?.metat5_account_ref ?? null,
        ticketId: existing?.ticket_id ?? null,
        ipAddress: params.ipAddress,
        detail: existing ? `status=${existing.status}` : 'ticket_not_found',
      });
      await appendMetaT5AuditLog(client, {
        eventType: 'sso_ticket_redeem',
        actorType: 'service',
        actorId: params.keyId,
        userId: existing?.user_id ?? null,
        accountRef: existing?.metat5_account_ref ?? null,
        ipAddress: params.ipAddress,
        outcome: 'rejected',
        reason: code,
      });
      throw new MetaT5Error(401, code, msg);
    }

    const userRes = await client.query<any>(
      `SELECT id, email, full_name, country, status, locked_until,
              COALESCE(virtual_workspace_balance, 0) AS virtual_workspace_balance,
              COALESCE(email_verified, FALSE) AS email_verified,
              COALESCE(trading_suspended, FALSE) AS trading_suspended
       FROM users WHERE id = $1`,
      [ticket.user_id]
    );
    const user = userRes.rows[0];
    if (!user) {
      logMetaT5AuthRejection({
        endpoint: 'sso/redeem',
        code: 'USER_NOT_FOUND',
        keyId: params.keyId,
        userId: ticket.user_id,
        accountRef: ticket.metat5_account_ref,
        ticketId: ticket.ticket_id,
        ipAddress: params.ipAddress,
      });
      throw new MetaT5Error(404, 'USER_NOT_FOUND', 'Ticket user no longer exists.');
    }
    try {
      assertUserCanTransact(user, 'sso');
    } catch (err) {
      if (err instanceof MetaT5Error) {
        logMetaT5AuthRejection({
          endpoint: 'sso/redeem',
          code: err.code,
          keyId: params.keyId,
          userId: Number(user.id),
          accountRef: ticket.metat5_account_ref,
          ticketId: ticket.ticket_id,
          ipAddress: params.ipAddress,
        });
      }
      throw err;
    }

    const acctRes = await client.query<MetaT5AccountRow>(
      'SELECT * FROM metat5_accounts WHERE id = $1 FOR UPDATE',
      [ticket.metat5_account_id]
    );
    const account = acctRes.rows[0];
    if (!account || account.status !== 'active') {
      const reasonCode = !account ? 'ACCOUNT_NOT_FOUND' : 'ACCOUNT_NOT_ACTIVE';
      logMetaT5AuthRejection({
        endpoint: 'sso/redeem',
        code: reasonCode,
        keyId: params.keyId,
        userId: Number(user.id),
        accountRef: account?.metat5_account_ref ?? ticket.metat5_account_ref,
        ticketId: ticket.ticket_id,
        ipAddress: params.ipAddress,
        detail: account ? `status=${account.status}` : 'missing_account_row',
      });
      throw new MetaT5Error(403, 'ACCOUNT_NOT_ACTIVE', 'Associated CFD account is not active.');
    }

    if (
      Number(account.user_id) !== Number(ticket.user_id) ||
      String(account.metat5_account_ref || '').toUpperCase() !== String(ticket.metat5_account_ref || '').toUpperCase()
    ) {
      logMetaT5AuthRejection({
        endpoint: 'sso/redeem',
        code: 'ACCOUNT_OWNERSHIP_MISMATCH',
        keyId: params.keyId,
        userId: Number(ticket.user_id),
        accountRef: ticket.metat5_account_ref,
        ticketId: ticket.ticket_id,
        ipAddress: params.ipAddress,
        detail: 'ticket_account_owner_mismatch',
      });
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Ticket account does not belong to ticket owner.');
    }

    // Ensure every user also has a Deriv-Demo account visible in the account switcher
    const demoEnsured = await ensureDemoMetaT5AccountTx(client, Number(user.id), {
      seedDefaultBalance: Number(user.virtual_workspace_balance || 0) > 0,
    });
    if (demoEnsured.event) postCommitEvents.push(demoEnsured.event);

    const allAccountsRes = await client.query<MetaT5AccountRow>(
      'SELECT * FROM metat5_accounts WHERE user_id = $1 ORDER BY is_virtual ASC, id ASC',
      [user.id]
    );
    const ownedRows = allAccountsRes.rows.filter((r) => Number(r.user_id) === Number(user.id));
    const accounts = ownedRows.map((r) => serializeMetaT5Account({ ...r, u_full_name: user.full_name }));
    const serializedAccount = serializeMetaT5Account({ ...account, u_full_name: user.full_name });
    if (!accounts.some((a) => a.metat5AccountRef === serializedAccount.metat5AccountRef)) {
      accounts.push(serializedAccount);
    }

    await appendMetaT5AuditLog(client, {
      eventType: 'sso_ticket_redeem',
      actorType: 'service',
      actorId: params.keyId,
      userId: Number(user.id),
      accountRef: account.metat5_account_ref,
      ipAddress: params.ipAddress,
      outcome: 'success',
      details: { ticketId: ticket.ticket_id, accountCount: accounts.length },
    });

    return {
      ticketId: ticket.ticket_id,
      redeemedAt: ticket.redeemed_at,
      metat5AccountRef: serializedAccount.metat5AccountRef,
      user: {
        userId: Number(user.id),
        tradeDerivUserId: Number(user.id),
        externalUserId: String(user.id),
        email: user.email,
        fullName: user.full_name,
        country: user.country || 'Kenya',
        status: user.status,
        emailVerified: Boolean(user.email_verified),
        cfdAccountId: serializedAccount.metat5AccountRef,
        metat5AccountRef: serializedAccount.metat5AccountRef,
        currency: serializedAccount.currency,
        leverage: serializedAccount.leverage,
        marginMode: serializedAccount.marginMode,
        server: serializedAccount.server,
        region: serializedAccount.region,
        brokerName: serializedAccount.brokerName,
        environment: serializedAccount.environment,
      },
      account: serializedAccount,
      selectedAccount: serializedAccount,
      primaryAccount: serializedAccount,
      accounts,
    };
  });
  publishPostCommitBrokerEvents(postCommitEvents);
  return result;
}

export async function revokeMetaT5SsoTicket(params: {
  ticketId?: string;
  rawTicket?: string;
  ownerUserId?: number; // When set, enforces user ownership
  actorType: 'user' | 'service' | 'admin';
  actorId: string;
  reason?: string;
  ipAddress?: string;
}): Promise<{ ticketId: string; status: 'revoked'; revokedAt: string }> {
  const cleanId = params.ticketId ? String(params.ticketId).trim() : '';
  const cleanRaw = params.rawTicket ? String(params.rawTicket).trim() : '';
  if (!cleanId && !cleanRaw) {
    throw new MetaT5Error(400, 'MISSING_TICKET_IDENTIFIER', 'ticketId or ticket is required.');
  }

  return withTransaction(async (client) => {
    const existingRes = cleanId
      ? await client.query<any>('SELECT * FROM metat5_sso_tickets WHERE ticket_id = $1 FOR UPDATE', [cleanId])
      : await client.query<any>('SELECT * FROM metat5_sso_tickets WHERE ticket_hash = $1 FOR UPDATE', [
          hashSsoTicket(cleanRaw),
        ]);
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new MetaT5Error(404, 'TICKET_NOT_FOUND', 'SSO ticket not found.');
    }
    if (params.ownerUserId !== undefined && Number(existing.user_id) !== params.ownerUserId) {
      throw new MetaT5Error(403, 'TICKET_OWNERSHIP_MISMATCH', 'Cannot revoke a ticket belonging to another user.');
    }
    if (existing.status === 'redeemed') {
      throw new MetaT5Error(409, 'TICKET_ALREADY_REDEEMED', 'Cannot revoke a ticket that has already been redeemed.');
    }
    if (existing.status === 'revoked') {
      return {
        ticketId: existing.ticket_id,
        status: 'revoked',
        revokedAt: existing.revoked_at,
      };
    }

    const updated = await client.query<{ ticket_id: string; revoked_at: string }>(
      `UPDATE metat5_sso_tickets
       SET status = 'revoked', revoked_at = NOW(), revoke_reason = $2
       WHERE id = $1
       RETURNING ticket_id, revoked_at`,
      [existing.id, String(params.reason || 'revoked').slice(0, 160)]
    );

    await appendMetaT5AuditLog(client, {
      eventType: 'sso_ticket_revoked',
      actorType: params.actorType,
      actorId: params.actorId,
      userId: Number(existing.user_id),
      accountRef: existing.metat5_account_ref,
      ipAddress: params.ipAddress,
      outcome: 'success',
      details: { ticketId: existing.ticket_id, reason: params.reason || 'revoked' },
    });

    return {
      ticketId: updated.rows[0].ticket_id,
      status: 'revoked',
      revokedAt: updated.rows[0].revoked_at,
    };
  });
}

export async function checkIdempotencyTx(
  client: PoolClient,
  scope: string,
  idempotencyKey: string,
  fingerprint: string
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  // Serialize concurrent identical (scope, idempotencyKey) calls before checking the table,
  // because SELECT ... FOR UPDATE does not lock non-existent rows under race conditions.
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${scope}:${idempotencyKey}`]);

  const res = await client.query<{
    request_fingerprint: string;
    response_status: number;
    response_body_json: Record<string, unknown>;
  }>(
    'SELECT request_fingerprint, response_status, response_body_json FROM metat5_idempotency_keys WHERE scope = $1 AND idempotency_key = $2 FOR UPDATE',
    [scope, idempotencyKey]
  );
  const existing = res.rows[0];
  if (!existing) return null;
  if (existing.request_fingerprint !== fingerprint) {
    throw new MetaT5Error(
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
      'This Idempotency-Key was already used with different request parameters.'
    );
  }
  return {
    status: Number(existing.response_status),
    body: { ...(existing.response_body_json || {}), idempotentReplay: true },
  };
}

export async function allocateFundsToMetaT5Account(params: {
  actorType: 'user' | 'service' | 'admin';
  actorId: string;
  userId?: number;
  connectedAccountId?: number | null;
  accountRef?: string | null;
  isVirtual?: boolean;
  expectedIsVirtual?: boolean;
  amount: unknown;
  currency?: string;
  sourceBucket?: MetaT5WalletBucket;
  idempotencyKey: unknown;
  referenceId?: string;
  note?: string;
  ipAddress?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const amount = parseStrictMoneyAmount(params.amount);
  if (amount === null) {
    throw new MetaT5Error(400, 'INVALID_AMOUNT', 'Amount must be a positive value between 0.01 and 1,000,000.00.');
  }
  const amountCents = toCents(amount);
  const idempotencyKey = assertIdempotencyKey(params.idempotencyKey);
  const sourceBucket: MetaT5WalletBucket =
    params.sourceBucket === 'mt5_standard' || params.sourceBucket === 'mt5_gold'
      ? params.sourceBucket
      : 'main_usd';
  const requestedCurrency =
    params.currency !== undefined && params.currency !== null && String(params.currency).trim() !== ''
      ? String(params.currency).trim().toUpperCase()
      : null;

  const fingerprint = computeRequestFingerprint({
    op: 'allocation',
    userId: params.userId ?? null,
    accountRef: params.accountRef ?? null,
    connectedAccountId: params.connectedAccountId ?? null,
    amount,
    currency: requestedCurrency,
    sourceBucket,
  });

  const eventsToPublish: PublishedBrokerEvent[] = [];

  const result = await withTransaction(async (client) => {
    const replay = await checkIdempotencyTx(client, 'allocation', idempotencyKey, fingerprint);
    if (replay) return replay;

    // Resolve target userId from accountRef if called service-to-service without userId
    let resolvedUserId = params.userId;
    if (!resolvedUserId && params.accountRef) {
      const mRes = await client.query<{ user_id: number }>(
        'SELECT user_id FROM metat5_accounts WHERE metat5_account_ref = $1',
        [params.accountRef]
      );
      if (!mRes.rows[0]) {
        throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
      }
      resolvedUserId = Number(mRes.rows[0].user_id);
    }
    if (!resolvedUserId) {
      throw new MetaT5Error(400, 'USER_REQUIRED', 'Unable to determine account owner.');
    }

    const userRes = await client.query<any>(
      `SELECT id, full_name, status, locked_until, COALESCE(trading_suspended, FALSE) AS trading_suspended,
              virtual_workspace_balance, real_wallets_json, demo_wallets_json
       FROM users WHERE id = $1 FOR UPDATE`,
      [resolvedUserId]
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new MetaT5Error(404, 'USER_NOT_FOUND', 'User account not found.');
    }
    assertUserCanTransact(user, 'allocate');

    const { account, balanceLockedByAdmin } = await resolveOrCreateMappingTx(client, resolvedUserId, {
      connectedAccountId: params.connectedAccountId,
      accountRef: params.accountRef,
      isVirtual: params.isVirtual,
    });

    const safeAccountRef = assertValidPersistedAccountRef(account, 'wallet-to-METAT5 transfer');
    if (params.expectedIsVirtual !== undefined && Boolean(account.is_virtual) !== params.expectedIsVirtual) {
      throw new MetaT5Error(
        400,
        'ENVIRONMENT_MISMATCH',
        `Requested environment (${params.expectedIsVirtual ? 'demo' : 'real'}) does not match account ${safeAccountRef} (${account.is_virtual ? 'demo' : 'real'}).`
      );
    }
    const currency = assertCurrencyMatches(requestedCurrency, account.currency || 'USD', 'wallet-to-METAT5 transfer');

    if (account.status !== 'active') {
      throw new MetaT5Error(403, 'ACCOUNT_NOT_ACTIVE', `CFD account is ${account.status} and cannot receive allocations.`);
    }
    if (balanceLockedByAdmin) {
      throw new MetaT5Error(403, 'ACCOUNT_LOCKED_BY_ADMIN', 'CFD account balance is locked by administration.');
    }

    const isVirtual = Boolean(account.is_virtual);
    const wallets = parseWalletJson(isVirtual ? user.demo_wallets_json : user.real_wallets_json);
    const walletCol = isVirtual ? 'demo_wallets_json' : 'real_wallets_json';
    const walletBalanceCents = toCents(
      isVirtual && sourceBucket === 'main_usd'
        ? Number(user.virtual_workspace_balance ?? wallets.main_usd ?? 0)
        : Number(wallets[sourceBucket] || 0)
    );

    if (walletBalanceCents < amountCents) {
      await appendMetaT5AuditLog(client, {
        eventType: 'allocation',
        actorType: params.actorType,
        actorId: params.actorId,
        userId: resolvedUserId,
        accountRef: safeAccountRef,
        ipAddress: params.ipAddress,
        outcome: 'rejected',
        reason: 'INSUFFICIENT_WALLET_BALANCE',
        details: { amount, currency, sourceBucket, availableWallet: fromCents(walletBalanceCents), isVirtual },
      });
      throw new MetaT5Error(
        409,
        'INSUFFICIENT_WALLET_BALANCE',
        `Insufficient ${isVirtual ? 'demo' : 'real'} ${sourceBucket} balance (${fromCents(walletBalanceCents).toFixed(2)} ${currency} available).`
      );
    }

    wallets[sourceBucket] = fromCents(walletBalanceCents - amountCents);
    const nextVirtualWorkspace =
      isVirtual && sourceBucket === 'main_usd'
        ? wallets.main_usd
        : Number(user.virtual_workspace_balance || 0);

    const beforeCents = toCents(Number(account.allocated_balance || 0));
    const afterCents = beforeCents + amountCents;
    const reservedCents = toCents(Number(account.reserved_margin || 0));
    const unrealizedCents = toCents(Number(account.unrealized_pnl || 0));
    const nextEquityCents = afterCents + unrealizedCents;

    const updatedAcctRes = await client.query<MetaT5AccountRow>(
      `UPDATE metat5_accounts
       SET allocated_balance = $1, equity = $2, updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [fromCents(afterCents).toFixed(2), fromCents(nextEquityCents).toFixed(2), account.id]
    );
    const updatedAcct = updatedAcctRes.rows[0];

    if (account.connected_account_id) {
      await client.query(
        'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
        [fromCents(afterCents), account.connected_account_id]
      );
    }

    const destBucket: 'mt5_standard' | 'mt5_gold' =
      account.wallet_bucket === 'mt5_gold' ? 'mt5_gold' : 'mt5_standard';
    await syncWalletBucketFromConnectedAccountsTx(client, resolvedUserId, isVirtual, destBucket, wallets);

    await client.query(
      isVirtual
        ? `UPDATE users SET ${walletCol} = $1, virtual_workspace_balance = $2, updated_at = NOW() WHERE id = $3`
        : `UPDATE users SET ${walletCol} = $1, updated_at = NOW() WHERE id = $2`,
      isVirtual ? [JSON.stringify(wallets), nextVirtualWorkspace, resolvedUserId] : [JSON.stringify(wallets), resolvedUserId]
    );

    const referenceId = (params.referenceId || generateUid('M5ALLOC')).slice(0, 120);
    const entryUid = generateUid('m5led');
    const sourceAccount = `wallet:${isVirtual ? 'demo' : 'real'}:${sourceBucket}`;
    const destinationAccount = safeAccountRef;
    const ledgerRes = await client.query<any>(
      `INSERT INTO metat5_ledger_entries (
        entry_uid, metat5_account_id, metat5_account_ref, user_id,
        entry_type, direction, amount, signed_amount,
        balance_before, balance_after, reserved_margin_before, reserved_margin_after,
        currency, source_bucket, source_account, destination_account, transfer_status,
        idempotency_key, request_fingerprint, reference_id,
        actor_type, actor_id, metadata_json, completed_at
      ) VALUES ($1, $2, $3, $4, 'allocation', 'credit', $5, $5, $6, $7, $8, $8, $9, $10, $11, $12, 'completed', $13, $14, $15, $16, $17, $18::jsonb, NOW())
      RETURNING *`,
      [
        entryUid,
        account.id,
        safeAccountRef,
        resolvedUserId,
        amount.toFixed(2),
        fromCents(beforeCents).toFixed(2),
        fromCents(afterCents).toFixed(2),
        fromCents(reservedCents).toFixed(2),
        currency,
        sourceBucket,
        sourceAccount,
        destinationAccount,
        idempotencyKey,
        fingerprint,
        referenceId,
        params.actorType,
        params.actorId,
        JSON.stringify({ note: params.note || '', isVirtual }),
      ]
    );

    await client.query(
      `INSERT INTO cashier_transactions (
        user_id, tx_type, method, provider, account_from, account_to,
        amount, currency, fee, reference_id, idempotency_key, metat5_account_ref,
        status, account_mode, metadata_json, completed_at
      ) VALUES ($1, 'transfer', 'METAT5 Allocation', 'metat5', $2, $3, $4, $5, 0, $6, $7, $8, 'completed', $9, $10::jsonb, NOW())`,
      [
        resolvedUserId,
        sourceBucket,
        safeAccountRef,
        amount,
        currency,
        referenceId,
        `alloc:${idempotencyKey}`,
        safeAccountRef,
        isVirtual ? 'demo' : 'real',
        JSON.stringify({ entryUid, idempotencyKey, sourceAccount, destinationAccount }),
      ]
    );

    await appendMetaT5AuditLog(client, {
      eventType: 'allocation',
      actorType: params.actorType,
      actorId: params.actorId,
      userId: resolvedUserId,
      accountRef: safeAccountRef,
      ipAddress: params.ipAddress,
      outcome: 'success',
      details: { amount, currency, sourceBucket, sourceAccount, destinationAccount, referenceId, entryUid, isVirtual },
    });

    const serializedAccount = serializeMetaT5Account({ ...updatedAcct, u_full_name: user.full_name });
    const ledRow = ledgerRes.rows[0];
    const completedAt = ledRow.completed_at || ledRow.created_at;

    eventsToPublish.push(
      await appendBrokerEventInServiceTx(client, {
        accountId: Number(account.id),
        accountRef: safeAccountRef,
        userId: resolvedUserId,
        eventType: 'ledger.entry',
        payload: {
          entryUid,
          entryType: 'allocation',
          direction: 'credit',
          amount,
          currency,
          sourceAccount,
          destinationAccount,
          referenceId,
          balanceAfter: serializedAccount.allocatedBalance,
        },
      }),
      await appendBrokerEventInServiceTx(client, {
        accountId: Number(account.id),
        accountRef: safeAccountRef,
        userId: resolvedUserId,
        eventType: 'account.updated',
        payload: {
          accountRef: safeAccountRef,
          allocatedBalance: serializedAccount.allocatedBalance,
          availableBalance: serializedAccount.availableBalance,
          reservedMargin: serializedAccount.reservedMargin,
          equity: serializedAccount.equity,
          currency,
          reason: 'allocation',
        },
      })
    );

    const responseBody = {
      ok: true,
      idempotentReplay: false,
      transactionId: entryUid,
      referenceId,
      entryUid,
      customerId: resolvedUserId,
      metat5AccountRef: safeAccountRef,
      sourceAccount,
      destinationAccount,
      amount,
      currency,
      status: 'completed',
      createdAt: ledRow.created_at,
      completedAt,
      account: serializedAccount,
      sourceWallet: {
        bucket: sourceBucket,
        isVirtual,
        currency,
        balanceAfter: wallets[sourceBucket],
      },
      ledgerEntry: {
        entryUid: ledRow.entry_uid,
        entryType: ledRow.entry_type,
        direction: ledRow.direction,
        amount: Number(ledRow.amount),
        currency: ledRow.currency,
        sourceAccount,
        destinationAccount,
        status: 'completed',
        balanceBefore: Number(ledRow.balance_before),
        balanceAfter: Number(ledRow.balance_after),
        referenceId: ledRow.reference_id,
        createdAt: ledRow.created_at,
        completedAt,
      },
    };

    await client.query(
      `INSERT INTO metat5_idempotency_keys (scope, idempotency_key, request_fingerprint, response_status, response_body_json)
       VALUES ('allocation', $1, $2, 200, $3::jsonb)`,
      [idempotencyKey, fingerprint, JSON.stringify(responseBody)]
    );

    return { status: 200, body: responseBody };
  });

  publishPostCommitBrokerEvents(eventsToPublish);
  return result;
}

export async function withdrawFundsFromMetaT5Account(params: {
  actorType: 'user' | 'service' | 'admin';
  actorId: string;
  userId?: number;
  connectedAccountId?: number | null;
  accountRef?: string | null;
  expectedIsVirtual?: boolean;
  amount: unknown;
  currency?: string;
  destinationBucket?: MetaT5WalletBucket;
  idempotencyKey: unknown;
  referenceId?: string;
  note?: string;
  ipAddress?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const amount = parseStrictMoneyAmount(params.amount);
  if (amount === null) {
    throw new MetaT5Error(400, 'INVALID_AMOUNT', 'Amount must be a positive value between 0.01 and 1,000,000.00.');
  }
  const amountCents = toCents(amount);
  const idempotencyKey = assertIdempotencyKey(params.idempotencyKey);
  const destinationBucket: MetaT5WalletBucket =
    params.destinationBucket === 'mt5_standard' || params.destinationBucket === 'mt5_gold'
      ? params.destinationBucket
      : 'main_usd';
  const requestedCurrency =
    params.currency !== undefined && params.currency !== null && String(params.currency).trim() !== ''
      ? String(params.currency).trim().toUpperCase()
      : null;

  const fingerprint = computeRequestFingerprint({
    op: 'withdrawal',
    userId: params.userId ?? null,
    accountRef: params.accountRef ?? null,
    connectedAccountId: params.connectedAccountId ?? null,
    amount,
    currency: requestedCurrency,
    destinationBucket,
  });

  const eventsToPublish: PublishedBrokerEvent[] = [];

  const result = await withTransaction(async (client) => {
    const replay = await checkIdempotencyTx(client, 'withdrawal', idempotencyKey, fingerprint);
    if (replay) return replay;

    let resolvedUserId = params.userId;
    if (!resolvedUserId && params.accountRef) {
      const mRes = await client.query<{ user_id: number }>(
        'SELECT user_id FROM metat5_accounts WHERE metat5_account_ref = $1',
        [params.accountRef]
      );
      if (!mRes.rows[0]) {
        throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
      }
      resolvedUserId = Number(mRes.rows[0].user_id);
    }
    if (!resolvedUserId) {
      throw new MetaT5Error(400, 'USER_REQUIRED', 'Unable to determine account owner.');
    }

    const userRes = await client.query<any>(
      `SELECT id, full_name, status, locked_until, COALESCE(trading_suspended, FALSE) AS trading_suspended,
              virtual_workspace_balance, real_wallets_json, demo_wallets_json
       FROM users WHERE id = $1 FOR UPDATE`,
      [resolvedUserId]
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new MetaT5Error(404, 'USER_NOT_FOUND', 'User account not found.');
    }
    assertUserCanTransact(user, 'withdraw');

    const { account, balanceLockedByAdmin } = await resolveOrCreateMappingTx(client, resolvedUserId, {
      connectedAccountId: params.connectedAccountId,
      accountRef: params.accountRef,
    });

    const safeAccountRef = assertValidPersistedAccountRef(account, 'METAT5-to-wallet transfer');
    if (params.expectedIsVirtual !== undefined && Boolean(account.is_virtual) !== params.expectedIsVirtual) {
      throw new MetaT5Error(
        400,
        'ENVIRONMENT_MISMATCH',
        `Requested environment (${params.expectedIsVirtual ? 'demo' : 'real'}) does not match account ${safeAccountRef} (${account.is_virtual ? 'demo' : 'real'}).`
      );
    }
    const currency = assertCurrencyMatches(requestedCurrency, account.currency || 'USD', 'METAT5-to-wallet transfer');

    if (account.status !== 'active') {
      throw new MetaT5Error(403, 'ACCOUNT_NOT_ACTIVE', `CFD account is ${account.status}; withdrawals are restricted.`);
    }
    if (balanceLockedByAdmin) {
      throw new MetaT5Error(403, 'ACCOUNT_LOCKED_BY_ADMIN', 'CFD account balance is locked by administration.');
    }

    const beforeCents = toCents(Number(account.allocated_balance || 0));
    const reservedCents = toCents(Number(account.reserved_margin || 0));
    const availableCents = Math.max(0, beforeCents - reservedCents);

    if (amountCents > availableCents) {
      await appendMetaT5AuditLog(client, {
        eventType: 'withdrawal',
        actorType: params.actorType,
        actorId: params.actorId,
        userId: resolvedUserId,
        accountRef: safeAccountRef,
        ipAddress: params.ipAddress,
        outcome: 'rejected',
        reason: 'INSUFFICIENT_AVAILABLE_BALANCE',
        details: {
          amount,
          currency,
          allocatedBalance: fromCents(beforeCents),
          reservedMargin: fromCents(reservedCents),
          availableBalance: fromCents(availableCents),
        },
      });
      throw new MetaT5Error(
        409,
        'INSUFFICIENT_AVAILABLE_BALANCE',
        `Requested withdrawal exceeds available free balance (${fromCents(availableCents).toFixed(2)} ${currency} available after ${fromCents(reservedCents).toFixed(2)} ${currency} reserved margin).`
      );
    }

    const afterCents = beforeCents - amountCents;
    const unrealizedCents = toCents(Number(account.unrealized_pnl || 0));
    const nextEquityCents = afterCents + unrealizedCents;

    const updatedAcctRes = await client.query<MetaT5AccountRow>(
      `UPDATE metat5_accounts
       SET allocated_balance = $1, equity = $2, updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [fromCents(afterCents).toFixed(2), fromCents(nextEquityCents).toFixed(2), account.id]
    );
    const updatedAcct = updatedAcctRes.rows[0];

    if (account.connected_account_id) {
      await client.query(
        'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2',
        [fromCents(afterCents), account.connected_account_id]
      );
    }

    const isVirtual = Boolean(account.is_virtual);
    const wallets = parseWalletJson(isVirtual ? user.demo_wallets_json : user.real_wallets_json);
    const walletCol = isVirtual ? 'demo_wallets_json' : 'real_wallets_json';
    const currentDestCents = toCents(
      isVirtual && destinationBucket === 'main_usd'
        ? Number(user.virtual_workspace_balance ?? wallets.main_usd ?? 0)
        : Number(wallets[destinationBucket] || 0)
    );
    wallets[destinationBucket] = fromCents(currentDestCents + amountCents);
    const sourceBucketKey: 'mt5_standard' | 'mt5_gold' =
      account.wallet_bucket === 'mt5_gold' ? 'mt5_gold' : 'mt5_standard';
    if (destinationBucket !== sourceBucketKey) {
      await syncWalletBucketFromConnectedAccountsTx(client, resolvedUserId, isVirtual, sourceBucketKey, wallets);
    }
    const nextVirtualWorkspace =
      isVirtual && destinationBucket === 'main_usd'
        ? wallets.main_usd
        : Number(user.virtual_workspace_balance || 0);

    await client.query(
      isVirtual
        ? `UPDATE users SET ${walletCol} = $1, virtual_workspace_balance = $2, updated_at = NOW() WHERE id = $3`
        : `UPDATE users SET ${walletCol} = $1, updated_at = NOW() WHERE id = $2`,
      isVirtual ? [JSON.stringify(wallets), nextVirtualWorkspace, resolvedUserId] : [JSON.stringify(wallets), resolvedUserId]
    );

    const referenceId = (params.referenceId || generateUid('M5WDR')).slice(0, 120);
    const entryUid = generateUid('m5led');
    const signedAmount = (-amount).toFixed(2);
    const sourceAccount = safeAccountRef;
    const destinationAccount = `wallet:${isVirtual ? 'demo' : 'real'}:${destinationBucket}`;

    const ledgerRes = await client.query<any>(
      `INSERT INTO metat5_ledger_entries (
        entry_uid, metat5_account_id, metat5_account_ref, user_id,
        entry_type, direction, amount, signed_amount,
        balance_before, balance_after, reserved_margin_before, reserved_margin_after,
        currency, source_bucket, source_account, destination_account, transfer_status,
        idempotency_key, request_fingerprint, reference_id,
        actor_type, actor_id, metadata_json, completed_at
      ) VALUES ($1, $2, $3, $4, 'withdrawal', 'debit', $5, $6, $7, $8, $9, $9, $10, $11, $12, $13, 'completed', $14, $15, $16, $17, $18, $19::jsonb, NOW())
      RETURNING *`,
      [
        entryUid,
        account.id,
        safeAccountRef,
        resolvedUserId,
        amount.toFixed(2),
        signedAmount,
        fromCents(beforeCents).toFixed(2),
        fromCents(afterCents).toFixed(2),
        fromCents(reservedCents).toFixed(2),
        currency,
        destinationBucket,
        sourceAccount,
        destinationAccount,
        idempotencyKey,
        fingerprint,
        referenceId,
        params.actorType,
        params.actorId,
        JSON.stringify({ note: params.note || '', isVirtual }),
      ]
    );

    await client.query(
      `INSERT INTO cashier_transactions (
        user_id, tx_type, method, provider, account_from, account_to,
        amount, currency, fee, reference_id, idempotency_key, metat5_account_ref,
        status, account_mode, metadata_json, completed_at
      ) VALUES ($1, 'transfer', 'METAT5 Withdrawal', 'metat5', $2, $3, $4, $5, 0, $6, $7, $8, 'completed', $9, $10::jsonb, NOW())`,
      [
        resolvedUserId,
        safeAccountRef,
        destinationBucket,
        amount,
        currency,
        referenceId,
        `wdr:${idempotencyKey}`,
        safeAccountRef,
        isVirtual ? 'demo' : 'real',
        JSON.stringify({ entryUid, idempotencyKey, sourceAccount, destinationAccount }),
      ]
    );

    await appendMetaT5AuditLog(client, {
      eventType: 'withdrawal',
      actorType: params.actorType,
      actorId: params.actorId,
      userId: resolvedUserId,
      accountRef: safeAccountRef,
      ipAddress: params.ipAddress,
      outcome: 'success',
      details: { amount, currency, destinationBucket, sourceAccount, destinationAccount, referenceId, entryUid, isVirtual },
    });

    const serializedAccount = serializeMetaT5Account({ ...updatedAcct, u_full_name: user.full_name });
    const ledRow = ledgerRes.rows[0];
    const completedAt = ledRow.completed_at || ledRow.created_at;

    eventsToPublish.push(
      await appendBrokerEventInServiceTx(client, {
        accountId: Number(account.id),
        accountRef: safeAccountRef,
        userId: resolvedUserId,
        eventType: 'ledger.entry',
        payload: {
          entryUid,
          entryType: 'withdrawal',
          direction: 'debit',
          amount,
          currency,
          sourceAccount,
          destinationAccount,
          referenceId,
          balanceAfter: serializedAccount.allocatedBalance,
        },
      }),
      await appendBrokerEventInServiceTx(client, {
        accountId: Number(account.id),
        accountRef: safeAccountRef,
        userId: resolvedUserId,
        eventType: 'account.updated',
        payload: {
          accountRef: safeAccountRef,
          allocatedBalance: serializedAccount.allocatedBalance,
          availableBalance: serializedAccount.availableBalance,
          reservedMargin: serializedAccount.reservedMargin,
          equity: serializedAccount.equity,
          currency,
          reason: 'withdrawal',
        },
      })
    );

    const responseBody = {
      ok: true,
      idempotentReplay: false,
      transactionId: entryUid,
      referenceId,
      entryUid,
      customerId: resolvedUserId,
      metat5AccountRef: safeAccountRef,
      sourceAccount,
      destinationAccount,
      amount,
      currency,
      status: 'completed',
      createdAt: ledRow.created_at,
      completedAt,
      account: serializedAccount,
      destinationWallet: {
        bucket: destinationBucket,
        isVirtual,
        currency,
        balanceAfter: wallets[destinationBucket],
      },
      ledgerEntry: {
        entryUid: ledRow.entry_uid,
        entryType: ledRow.entry_type,
        direction: ledRow.direction,
        amount: Number(ledRow.amount),
        currency: ledRow.currency,
        sourceAccount,
        destinationAccount,
        status: 'completed',
        balanceBefore: Number(ledRow.balance_before),
        balanceAfter: Number(ledRow.balance_after),
        referenceId: ledRow.reference_id,
        createdAt: ledRow.created_at,
        completedAt,
      },
    };

    await client.query(
      `INSERT INTO metat5_idempotency_keys (scope, idempotency_key, request_fingerprint, response_status, response_body_json)
       VALUES ('withdrawal', $1, $2, 200, $3::jsonb)`,
      [idempotencyKey, fingerprint, JSON.stringify(responseBody)]
    );

    return { status: 200, body: responseBody };
  });

  publishPostCommitBrokerEvents(eventsToPublish);
  return result;
}

export async function transferBetweenMetaT5Accounts(params: {
  actorType: 'user' | 'service' | 'admin';
  actorId: string;
  userId?: number;
  sourceAccountRef?: string | null;
  sourceConnectedAccountId?: number | null;
  destinationAccountRef?: string | null;
  destinationConnectedAccountId?: number | null;
  amount: unknown;
  currency?: string;
  idempotencyKey: unknown;
  referenceId?: string;
  note?: string;
  ipAddress?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const amount = parseStrictMoneyAmount(params.amount);
  if (amount === null) {
    throw new MetaT5Error(400, 'INVALID_AMOUNT', 'Amount must be a positive value between 0.01 and 1,000,000.00.');
  }
  const amountCents = toCents(amount);
  const idempotencyKey = assertIdempotencyKey(params.idempotencyKey);
  const srcRefInput = params.sourceAccountRef ? String(params.sourceAccountRef).trim().toUpperCase() : null;
  const dstRefInput = params.destinationAccountRef ? String(params.destinationAccountRef).trim().toUpperCase() : null;
  if (!srcRefInput && !params.sourceConnectedAccountId) {
    throw new MetaT5Error(400, 'MISSING_SOURCE_ACCOUNT', 'A valid source account reference or account ID is required.');
  }
  if (!dstRefInput && !params.destinationConnectedAccountId) {
    throw new MetaT5Error(400, 'MISSING_DESTINATION_ACCOUNT', 'A valid destination account reference or account ID is required.');
  }
  if (srcRefInput && dstRefInput && srcRefInput === dstRefInput) {
    throw new MetaT5Error(400, 'SAME_ACCOUNT_TRANSFER', 'Source and destination accounts must be different.');
  }
  const requestedCurrency =
    params.currency !== undefined && params.currency !== null && String(params.currency).trim() !== ''
      ? String(params.currency).trim().toUpperCase()
      : null;

  const fingerprint = computeRequestFingerprint({
    op: 'transfer_a2a',
    userId: params.userId ?? null,
    sourceAccountRef: srcRefInput,
    sourceConnectedAccountId: params.sourceConnectedAccountId ?? null,
    destinationAccountRef: dstRefInput,
    destinationConnectedAccountId: params.destinationConnectedAccountId ?? null,
    amount,
    currency: requestedCurrency,
  });

  const eventsToPublish: PublishedBrokerEvent[] = [];

  const result = await withTransaction(async (client) => {
    const replay = await checkIdempotencyTx(client, 'transfer_a2a', idempotencyKey, fingerprint);
    if (replay) return replay;

    // Resolve row IDs first without locking so we can lock accounts in deterministic ASC id order (deadlock-free)
    const lookupAcct = async (ref: string | null, connId?: number | null, label = 'account') => {
      const r = ref
        ? await client.query<{ id: number; user_id: number; connected_account_id: number | null }>(
            'SELECT id, user_id, connected_account_id FROM metat5_accounts WHERE metat5_account_ref = $1',
            [ref]
          )
        : await client.query<{ id: number; user_id: number; connected_account_id: number | null }>(
            'SELECT id, user_id, connected_account_id FROM metat5_accounts WHERE connected_account_id = $1',
            [connId]
          );
      if (r.rows.length > 1) {
        throw new MetaT5Error(
          409,
          ref ? 'DUPLICATE_ACCOUNT_REFERENCE' : 'DUPLICATE_ACCOUNT_MAPPING',
          `Multiple METAT5 ${label} account records match the requested identifier. Manual reconciliation is required.`
        );
      }
      if (!r.rows[0]) {
        throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', `Mapped METAT5 ${label} account not found.`);
      }
      if (ref && connId && connId > 0 && Number(r.rows[0].connected_account_id) !== Number(connId)) {
        throw new MetaT5Error(
          409,
          'ACCOUNT_MAPPING_CONFLICT',
          `Account reference ${ref} does not match connected CFD account ID ${connId}.`
        );
      }
      return r.rows[0];
    };

    const srcMeta = await lookupAcct(srcRefInput, params.sourceConnectedAccountId, 'source');
    const dstMeta = await lookupAcct(dstRefInput, params.destinationConnectedAccountId, 'destination');
    if (Number(srcMeta.id) === Number(dstMeta.id)) {
      throw new MetaT5Error(400, 'SAME_ACCOUNT_TRANSFER', 'Source and destination accounts must be different.');
    }
    if (Number(srcMeta.user_id) !== Number(dstMeta.user_id)) {
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Cannot transfer between accounts belonging to different customers.');
    }
    const ownerUserId = Number(srcMeta.user_id);
    if (params.userId !== undefined && params.userId !== ownerUserId) {
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Accounts do not belong to the authenticated customer.');
    }

    const userRes = await client.query<any>(
      `SELECT id, full_name, status, locked_until, COALESCE(trading_suspended, FALSE) AS trading_suspended,
              real_wallets_json, demo_wallets_json
       FROM users WHERE id = $1 FOR UPDATE`,
      [ownerUserId]
    );
    const user = userRes.rows[0];
    if (!user) throw new MetaT5Error(404, 'USER_NOT_FOUND', 'User account not found.');
    assertUserCanTransact(user, 'allocate');

    const lockIds = [Number(srcMeta.id), Number(dstMeta.id)].sort((a, b) => a - b);
    const lockedRes = await client.query<MetaT5AccountRow>(
      'SELECT * FROM metat5_accounts WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE',
      [lockIds]
    );
    const srcAcct = lockedRes.rows.find((r) => Number(r.id) === Number(srcMeta.id))!;
    const dstAcct = lockedRes.rows.find((r) => Number(r.id) === Number(dstMeta.id))!;

    const safeSrcRef = assertValidPersistedAccountRef(srcAcct, 'account-to-account transfer (source)');
    const safeDstRef = assertValidPersistedAccountRef(dstAcct, 'account-to-account transfer (destination)');

    if (Boolean(srcAcct.is_virtual) !== Boolean(dstAcct.is_virtual)) {
      throw new MetaT5Error(400, 'CROSS_MODE_TRANSFER_NOT_ALLOWED', 'Transfers between demo and real CFD accounts are not allowed.');
    }
    const srcCur = String(srcAcct.currency || 'USD').toUpperCase();
    const dstCur = String(dstAcct.currency || 'USD').toUpperCase();
    if (srcCur !== dstCur) {
      throw new MetaT5Error(400, 'CURRENCY_MISMATCH', `Cannot transfer between ${srcCur} and ${dstCur} accounts.`);
    }
    const currency = assertCurrencyMatches(requestedCurrency, srcCur, 'account-to-account transfer');

    if (srcAcct.status !== 'active' || dstAcct.status !== 'active') {
      throw new MetaT5Error(403, 'ACCOUNT_NOT_ACTIVE', 'Both source and destination CFD accounts must be active.');
    }

    const connIds = [srcAcct.connected_account_id, dstAcct.connected_account_id].filter((x): x is number => Boolean(x));
    if (connIds.length > 0) {
      const caLock = await client.query<{ id: number; balance_locked_by_admin: boolean }>(
        'SELECT id, COALESCE(balance_locked_by_admin, FALSE) AS balance_locked_by_admin FROM connected_accounts WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE',
        [connIds]
      );
      if (caLock.rows.some((r) => r.balance_locked_by_admin)) {
        throw new MetaT5Error(403, 'ACCOUNT_LOCKED_BY_ADMIN', 'One of the CFD accounts is locked by administration.');
      }
    }

    const srcBeforeCents = toCents(Number(srcAcct.allocated_balance || 0));
    const srcReservedCents = toCents(Number(srcAcct.reserved_margin || 0));
    const srcAvailCents = Math.max(0, srcBeforeCents - srcReservedCents);
    if (amountCents > srcAvailCents) {
      throw new MetaT5Error(
        409,
        'INSUFFICIENT_AVAILABLE_BALANCE',
        `Insufficient free balance on ${safeSrcRef} (${fromCents(srcAvailCents).toFixed(2)} ${currency} available after ${fromCents(srcReservedCents).toFixed(2)} ${currency} reserved margin).`
      );
    }

    const srcAfterCents = srcBeforeCents - amountCents;
    const srcNextEquityCents = srcAfterCents + toCents(Number(srcAcct.unrealized_pnl || 0));
    const dstBeforeCents = toCents(Number(dstAcct.allocated_balance || 0));
    const dstReservedCents = toCents(Number(dstAcct.reserved_margin || 0));
    const dstAfterCents = dstBeforeCents + amountCents;
    const dstNextEquityCents = dstAfterCents + toCents(Number(dstAcct.unrealized_pnl || 0));

    const updatedSrc = (
      await client.query<MetaT5AccountRow>(
        'UPDATE metat5_accounts SET allocated_balance = $1, equity = $2, updated_at = NOW() WHERE id = $3 RETURNING *',
        [fromCents(srcAfterCents).toFixed(2), fromCents(srcNextEquityCents).toFixed(2), srcAcct.id]
      )
    ).rows[0];
    const updatedDst = (
      await client.query<MetaT5AccountRow>(
        'UPDATE metat5_accounts SET allocated_balance = $1, equity = $2, updated_at = NOW() WHERE id = $3 RETURNING *',
        [fromCents(dstAfterCents).toFixed(2), fromCents(dstNextEquityCents).toFixed(2), dstAcct.id]
      )
    ).rows[0];

    if (srcAcct.connected_account_id) {
      await client.query('UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2', [
        fromCents(srcAfterCents),
        srcAcct.connected_account_id,
      ]);
    }
    if (dstAcct.connected_account_id) {
      await client.query('UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2', [
        fromCents(dstAfterCents),
        dstAcct.connected_account_id,
      ]);
    }

    const isVirtual = Boolean(srcAcct.is_virtual);
    const wallets = parseWalletJson(isVirtual ? user.demo_wallets_json : user.real_wallets_json);
    const walletCol = isVirtual ? 'demo_wallets_json' : 'real_wallets_json';
    const srcBucket: 'mt5_standard' | 'mt5_gold' = srcAcct.wallet_bucket === 'mt5_gold' ? 'mt5_gold' : 'mt5_standard';
    const dstBucket: 'mt5_standard' | 'mt5_gold' = dstAcct.wallet_bucket === 'mt5_gold' ? 'mt5_gold' : 'mt5_standard';
    await syncWalletBucketFromConnectedAccountsTx(client, ownerUserId, isVirtual, srcBucket, wallets);
    if (dstBucket !== srcBucket) {
      await syncWalletBucketFromConnectedAccountsTx(client, ownerUserId, isVirtual, dstBucket, wallets);
    }
    await client.query(`UPDATE users SET ${walletCol} = $1, updated_at = NOW() WHERE id = $2`, [
      JSON.stringify(wallets),
      ownerUserId,
    ]);

    const referenceId = (params.referenceId || generateUid('M5XFER')).slice(0, 120);
    const outEntryUid = generateUid('m5led');
    const inEntryUid = generateUid('m5led');

    const outLed = (
      await client.query<any>(
        `INSERT INTO metat5_ledger_entries (
          entry_uid, metat5_account_id, metat5_account_ref, user_id,
          entry_type, direction, amount, signed_amount,
          balance_before, balance_after, reserved_margin_before, reserved_margin_after,
          currency, source_bucket, source_account, destination_account, transfer_status,
          idempotency_key, request_fingerprint, reference_id,
          actor_type, actor_id, metadata_json, completed_at
        ) VALUES ($1, $2, $3, $4, 'transfer_out', 'debit', $5, $6, $7, $8, $9, $9, $10, $11, $12, $13, 'completed', $14, $15, $16, $17, $18, $19::jsonb, NOW())
        RETURNING *`,
        [
          outEntryUid,
          srcAcct.id,
          safeSrcRef,
          ownerUserId,
          amount.toFixed(2),
          (-amount).toFixed(2),
          fromCents(srcBeforeCents).toFixed(2),
          fromCents(srcAfterCents).toFixed(2),
          fromCents(srcReservedCents).toFixed(2),
          currency,
          srcBucket,
          safeSrcRef,
          safeDstRef,
          idempotencyKey,
          fingerprint,
          referenceId,
          params.actorType,
          params.actorId,
          JSON.stringify({ note: params.note || '', counterpartyRef: safeDstRef, isVirtual }),
        ]
      )
    ).rows[0];

    const inLed = (
      await client.query<any>(
        `INSERT INTO metat5_ledger_entries (
          entry_uid, metat5_account_id, metat5_account_ref, user_id,
          entry_type, direction, amount, signed_amount,
          balance_before, balance_after, reserved_margin_before, reserved_margin_after,
          currency, source_bucket, source_account, destination_account, transfer_status,
          idempotency_key, request_fingerprint, reference_id,
          actor_type, actor_id, metadata_json, completed_at
        ) VALUES ($1, $2, $3, $4, 'transfer_in', 'credit', $5, $5, $6, $7, $8, $8, $9, $10, $11, $12, 'completed', $13, $14, $15, $16, $17, $18::jsonb, NOW())
        RETURNING *`,
        [
          inEntryUid,
          dstAcct.id,
          safeDstRef,
          ownerUserId,
          amount.toFixed(2),
          fromCents(dstBeforeCents).toFixed(2),
          fromCents(dstAfterCents).toFixed(2),
          fromCents(dstReservedCents).toFixed(2),
          currency,
          dstBucket,
          safeSrcRef,
          safeDstRef,
          idempotencyKey,
          fingerprint,
          referenceId,
          params.actorType,
          params.actorId,
          JSON.stringify({ note: params.note || '', counterpartyRef: safeSrcRef, isVirtual }),
        ]
      )
    ).rows[0];

    await client.query(
      `INSERT INTO cashier_transactions (
        user_id, tx_type, method, provider, account_from, account_to,
        amount, currency, fee, reference_id, idempotency_key, metat5_account_ref,
        status, account_mode, metadata_json, completed_at
      ) VALUES ($1, 'transfer', 'METAT5 Account Transfer', 'metat5', $2, $3, $4, $5, 0, $6, $7, $8, 'completed', $9, $10::jsonb, NOW())`,
      [
        ownerUserId,
        safeSrcRef,
        safeDstRef,
        amount,
        currency,
        referenceId,
        `a2a:${idempotencyKey}`,
        safeSrcRef,
        isVirtual ? 'demo' : 'real',
        JSON.stringify({ outEntryUid, inEntryUid, sourceAccountRef: safeSrcRef, destinationAccountRef: safeDstRef }),
      ]
    );

    await appendMetaT5AuditLog(client, {
      eventType: 'account_transfer',
      actorType: params.actorType,
      actorId: params.actorId,
      userId: ownerUserId,
      accountRef: safeSrcRef,
      ipAddress: params.ipAddress,
      outcome: 'success',
      details: { amount, currency, sourceAccountRef: safeSrcRef, destinationAccountRef: safeDstRef, referenceId, outEntryUid, inEntryUid },
    });

    const serSrc = serializeMetaT5Account({ ...updatedSrc, u_full_name: user.full_name });
    const serDst = serializeMetaT5Account({ ...updatedDst, u_full_name: user.full_name });

    eventsToPublish.push(
      await appendBrokerEventInServiceTx(client, {
        accountId: Number(srcAcct.id),
        accountRef: safeSrcRef,
        userId: ownerUserId,
        eventType: 'account.updated',
        payload: {
          accountRef: safeSrcRef,
          allocatedBalance: serSrc.allocatedBalance,
          availableBalance: serSrc.availableBalance,
          reservedMargin: serSrc.reservedMargin,
          equity: serSrc.equity,
          currency,
          reason: 'transfer_out',
        },
      }),
      await appendBrokerEventInServiceTx(client, {
        accountId: Number(dstAcct.id),
        accountRef: safeDstRef,
        userId: ownerUserId,
        eventType: 'account.updated',
        payload: {
          accountRef: safeDstRef,
          allocatedBalance: serDst.allocatedBalance,
          availableBalance: serDst.availableBalance,
          reservedMargin: serDst.reservedMargin,
          equity: serDst.equity,
          currency,
          reason: 'transfer_in',
        },
      })
    );

    const responseBody = {
      ok: true,
      idempotentReplay: false,
      transactionId: referenceId,
      referenceId,
      outEntryUid,
      inEntryUid,
      customerId: ownerUserId,
      metat5AccountRef: safeSrcRef,
      sourceAccountRef: safeSrcRef,
      destinationAccountRef: safeDstRef,
      sourceAccount: safeSrcRef,
      destinationAccount: safeDstRef,
      amount,
      currency,
      status: 'completed',
      createdAt: outLed.created_at,
      completedAt: outLed.completed_at || outLed.created_at,
      source: serSrc,
      destination: serDst,
      ledgerEntries: [
        {
          entryUid: outLed.entry_uid,
          entryType: outLed.entry_type,
          direction: outLed.direction,
          amount: Number(outLed.amount),
          balanceBefore: Number(outLed.balance_before),
          balanceAfter: Number(outLed.balance_after),
        },
        {
          entryUid: inLed.entry_uid,
          entryType: inLed.entry_type,
          direction: inLed.direction,
          amount: Number(inLed.amount),
          balanceBefore: Number(inLed.balance_before),
          balanceAfter: Number(inLed.balance_after),
        },
      ],
    };

    await client.query(
      `INSERT INTO metat5_idempotency_keys (scope, idempotency_key, request_fingerprint, response_status, response_body_json)
       VALUES ('transfer_a2a', $1, $2, 200, $3::jsonb)`,
      [idempotencyKey, fingerprint, JSON.stringify(responseBody)]
    );

    return { status: 200, body: responseBody };
  });

  publishPostCommitBrokerEvents(eventsToPublish);
  return result;
}

export async function syncMetaT5MarginAndEquity(params: {
  accountRef: string;
  reservedMargin: unknown;
  unrealizedPnl?: unknown;
  equity?: unknown;
  syncSequence: unknown;
  idempotencyKey?: unknown;
  keyId: string;
  ipAddress?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const reservedMargin = parseStrictMoneyAmount(params.reservedMargin, { allowZero: true });
  if (reservedMargin === null) {
    throw new MetaT5Error(400, 'INVALID_RESERVED_MARGIN', 'reservedMargin must be a non-negative number (max 2 decimals).');
  }
  const seq = Number(params.syncSequence);
  if (!Number.isSafeInteger(seq) || seq <= 0) {
    throw new MetaT5Error(400, 'INVALID_SYNC_SEQUENCE', 'syncSequence must be a positive integer.');
  }

  let unrealizedPnl = 0;
  if (params.unrealizedPnl !== undefined && params.unrealizedPnl !== null) {
    const parsed = Number(params.unrealizedPnl);
    if (!Number.isFinite(parsed) || Math.abs(parsed) > 10_000_000) {
      throw new MetaT5Error(400, 'INVALID_UNREALIZED_PNL', 'unrealizedPnl must be a valid finite amount.');
    }
    unrealizedPnl = fromCents(toCents(parsed));
  }

  const idemKey = params.idempotencyKey ? assertIdempotencyKey(params.idempotencyKey) : null;
  const fingerprint = computeRequestFingerprint({
    op: 'margin_sync',
    accountRef: params.accountRef,
    reservedMargin,
    unrealizedPnl,
    syncSequence: seq,
  });

  return withTransaction(async (client) => {
    if (idemKey) {
      const replay = await checkIdempotencyTx(client, 'margin_sync', idemKey, fingerprint);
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

    const currentSeq = Number(account.sync_sequence || 0);
    if (seq <= currentSeq) {
      throw new MetaT5Error(
        409,
        'STALE_SYNC_SEQUENCE',
        `Incoming syncSequence (${seq}) must exceed current sequence (${currentSeq}).`
      );
    }

    const allocatedCents = toCents(Number(account.allocated_balance || 0));
    const prevReservedCents = toCents(Number(account.reserved_margin || 0));
    const nextReservedCents = toCents(reservedMargin);
    if (nextReservedCents > allocatedCents && params.unrealizedPnl === undefined) {
      // Allow margin reporting up to equity if floating profit covers it, otherwise reject excess margin
      throw new MetaT5Error(
        409,
        'RESERVED_MARGIN_EXCEEDS_BALANCE',
        'reservedMargin exceeds allocatedBalance.'
      );
    }

    const computedEquityCents = allocatedCents + toCents(unrealizedPnl);
    const updatedRes = await client.query<MetaT5AccountRow>(
      `UPDATE metat5_accounts
       SET reserved_margin = $1, unrealized_pnl = $2, equity = $3,
           sync_sequence = $4, last_synced_at = NOW(), updated_at = NOW()
       WHERE id = $5
       RETURNING *`,
      [
        fromCents(nextReservedCents).toFixed(2),
        unrealizedPnl.toFixed(2),
        fromCents(computedEquityCents).toFixed(2),
        seq,
        account.id,
      ]
    );

    const entryUid = generateUid('m5sync');
    await client.query(
      `INSERT INTO metat5_ledger_entries (
        entry_uid, metat5_account_id, metat5_account_ref, user_id,
        entry_type, direction, amount, signed_amount,
        balance_before, balance_after, reserved_margin_before, reserved_margin_after,
        currency, source_bucket, idempotency_key, request_fingerprint, reference_id,
        actor_type, actor_id, metadata_json
      ) VALUES ($1, $2, $3, $4, 'margin_sync', 'neutral', 0.00, 0.00, $5, $5, $6, $7, $8, $9, $10, $11, $12, 'service', $13, $14::jsonb)`,
      [
        entryUid,
        account.id,
        account.metat5_account_ref,
        account.user_id,
        fromCents(allocatedCents).toFixed(2),
        fromCents(prevReservedCents).toFixed(2),
        fromCents(nextReservedCents).toFixed(2),
        account.currency || 'USD',
        account.wallet_bucket,
        idemKey,
        fingerprint,
        `SYNC-${seq}`,
        params.keyId,
        JSON.stringify({ syncSequence: seq, unrealizedPnl, reportedEquity: params.equity ?? null }),
      ]
    );

    const responseBody = {
      ok: true,
      idempotentReplay: false,
      account: serializeMetaT5Account(updatedRes.rows[0]),
    };

    if (idemKey) {
      await client.query(
        `INSERT INTO metat5_idempotency_keys (scope, idempotency_key, request_fingerprint, response_status, response_body_json)
         VALUES ('margin_sync', $1, $2, 200, $3::jsonb)`,
        [idemKey, fingerprint, JSON.stringify(responseBody)]
      );
    }

    invalidateMetaT5AccountCaches({ accountRef: account.metat5_account_ref, userId: Number(account.user_id) });

    return { status: 200, body: responseBody };
  });
}

export async function reconcileMetaT5Account(params: {
  accountRef: string;
  reportedBalance: unknown;
  reportedReservedMargin?: unknown;
  reportedEquity?: unknown;
  reportedOpenPositionsCount?: unknown;
  referenceId?: string;
  keyId: string;
  ipAddress?: string;
}): Promise<Record<string, unknown>> {
  const reportedBalance = parseStrictMoneyAmount(params.reportedBalance, { allowZero: true, max: 100_000_000 });
  if (reportedBalance === null) {
    throw new MetaT5Error(400, 'INVALID_REPORTED_BALANCE', 'reportedBalance must be a non-negative number.');
  }
  const reportedReserved =
    params.reportedReservedMargin !== undefined
      ? parseStrictMoneyAmount(params.reportedReservedMargin, { allowZero: true, max: 100_000_000 }) ?? 0
      : 0;
  const reportedEquity =
    params.reportedEquity !== undefined && Number.isFinite(Number(params.reportedEquity))
      ? fromCents(toCents(Number(params.reportedEquity)))
      : reportedBalance;

  return withTransaction(async (client) => {
    const acctRes = await client.query<MetaT5AccountRow>(
      'SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1 FOR UPDATE',
      [params.accountRef]
    );
    const account = acctRes.rows[0];
    if (!account) {
      throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
    }

    const ledgerSumRes = await client.query<{ total: string | number }>(
      `SELECT COALESCE(SUM(signed_amount), 0) AS total
       FROM metat5_ledger_entries
       WHERE metat5_account_id = $1
         AND entry_type IN ('allocation', 'withdrawal', 'transfer_in', 'transfer_out', 'realized_pnl', 'commission', 'swap', 'stop_out')`,
      [account.id]
    );
    const openPosAggRes = await client.query<{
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
    ).catch(() => ({ rows: [{ cnt: 0, margin_sum: 0, upnl_sum: 0 }] }));
    const openPosCount = Number(openPosAggRes.rows[0]?.cnt || 0);
    const openPosMargin = fromCents(toCents(Number(openPosAggRes.rows[0]?.margin_sum || 0)));
    const openPosUpnl = fromCents(toCents(Number(openPosAggRes.rows[0]?.upnl_sum || 0)));

    const ledgerCents = toCents(Number(ledgerSumRes.rows[0]?.total || 0));
    const accountCents = toCents(Number(account.allocated_balance || 0));
    const reportedCents = toCents(reportedBalance);

    const driftCents = reportedCents - accountCents;
    const ledgerDriftCents = accountCents - ledgerCents;
    const matched = Math.abs(driftCents) <= 1 && Math.abs(ledgerDriftCents) <= 1;
    const status = matched ? 'matched' : 'drift_detected';
    const reconciliationUid = generateUid('m5rec');

    await client.query(
      `INSERT INTO metat5_reconciliations (
        reconciliation_uid, metat5_account_id, metat5_account_ref, user_id,
        ledger_balance, account_balance, reported_balance, reported_reserved_margin, reported_equity,
        drift_amount, ledger_drift_amount, status, reference_id, details_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)`,
      [
        reconciliationUid,
        account.id,
        account.metat5_account_ref,
        account.user_id,
        fromCents(ledgerCents).toFixed(2),
        fromCents(accountCents).toFixed(2),
        reportedBalance.toFixed(2),
        reportedReserved.toFixed(2),
        reportedEquity.toFixed(2),
        fromCents(driftCents).toFixed(2),
        fromCents(ledgerDriftCents).toFixed(2),
        status,
        String(params.referenceId || '').slice(0, 120),
        JSON.stringify({
          reportedOpenPositionsCount: Number(params.reportedOpenPositionsCount || 0),
          keyId: params.keyId,
        }),
      ]
    );

    await client.query('UPDATE metat5_accounts SET last_reconciled_at = NOW(), updated_at = NOW() WHERE id = $1', [
      account.id,
    ]);

    await client.query(
      `INSERT INTO metat5_ledger_entries (
        entry_uid, metat5_account_id, metat5_account_ref, user_id,
        entry_type, direction, amount, signed_amount,
        balance_before, balance_after, reserved_margin_before, reserved_margin_after,
        currency, source_bucket, reference_id, actor_type, actor_id, metadata_json
      ) VALUES ($1, $2, $3, $4, 'reconciliation_note', 'neutral', 0.00, 0.00, $5, $5, $6, $6, $7, $8, $9, 'service', $10, $11::jsonb)`,
      [
        generateUid('m5rnote'),
        account.id,
        account.metat5_account_ref,
        account.user_id,
        fromCents(accountCents).toFixed(2),
        fromCents(toCents(Number(account.reserved_margin || 0))).toFixed(2),
        account.currency || 'USD',
        account.wallet_bucket,
        reconciliationUid,
        params.keyId,
        JSON.stringify({ status, driftAmount: fromCents(driftCents), ledgerDriftAmount: fromCents(ledgerDriftCents) }),
      ]
    );

    await appendMetaT5AuditLog(client, {
      eventType: 'reconciliation',
      actorType: 'service',
      actorId: params.keyId,
      userId: Number(account.user_id),
      accountRef: account.metat5_account_ref,
      ipAddress: params.ipAddress,
      outcome: 'success',
      reason: status,
      details: { reconciliationUid, driftAmount: fromCents(driftCents), ledgerDriftAmount: fromCents(ledgerDriftCents) },
    });

    return {
      ok: true,
      reconciliationUid,
      accountRef: account.metat5_account_ref,
      status,
      ledgerBalance: fromCents(ledgerCents),
      authoritativeBalance: fromCents(accountCents),
      reportedBalance,
      driftAmount: fromCents(driftCents),
      ledgerDriftAmount: fromCents(ledgerDriftCents),
      openPositionsCount: openPosCount,
      positionsMargin: openPosMargin,
      positionsUnrealizedPnl: openPosUpnl,
      authoritativeOverwritten: false,
    };
  });
}

/**
 * Server-to-server direct login credential verification for METAT5.
 * Verifies user's TRADE DERIV email/password strictly on TRADE DERIV using Argon2id/bcrypt.
 * Plaintext password is NEVER stored, logged, or returned.
 */
const directLoginFailures = new Map<string, { count: number; lockedUntilMs: number }>();

export async function verifyMetaT5DirectLogin(params: {
  email: string;
  password: string;
  accountRef?: string | null;
  isVirtual?: boolean;
  keyId: string;
  ipAddress?: string;
}): Promise<{
  metat5AccountRef: string;
  user: {
    userId: number;
    tradeDerivUserId: number;
    externalUserId: string;
    email: string;
    fullName: string;
    country: string;
    status: string;
    emailVerified: boolean;
    cfdAccountId: string;
    metat5AccountRef: string;
    currency: string;
    leverage: number;
    marginMode: 'hedging';
    server: string;
    region: string;
    brokerName: string;
    environment: 'real' | 'demo';
  };
  accounts: SerializedMetaT5Account[];
  primaryAccount: SerializedMetaT5Account;
  selectedAccount: SerializedMetaT5Account;
}> {
  const email = String(params.email || '').trim().toLowerCase();
  const password = String(params.password || '');
  if (!email || !email.includes('@') || email.length > 254 || !password || password.length > 256) {
    logMetaT5AuthRejection({
      endpoint: 'auth/verify-credentials',
      code: 'INVALID_CREDENTIALS_FORMAT',
      keyId: params.keyId,
      accountRef: params.accountRef ?? null,
      ipAddress: params.ipAddress,
    });
    throw new MetaT5Error(400, 'INVALID_CREDENTIALS_FORMAT', 'Valid email and password are required.');
  }

  const memLock = directLoginFailures.get(email);
  if (memLock && memLock.lockedUntilMs > Date.now()) {
    logMetaT5AuthRejection({
      endpoint: 'auth/verify-credentials',
      code: 'USER_ACCOUNT_LOCKED',
      keyId: params.keyId,
      accountRef: params.accountRef ?? null,
      ipAddress: params.ipAddress,
      detail: 'rate_lockout',
    });
    throw new MetaT5Error(403, 'USER_ACCOUNT_LOCKED', 'User account is temporarily locked.');
  }

  const postCommitEvents: PublishedBrokerEvent[] = [];
  const result = await withTransaction(async (client) => {
    const userRes = await client.query<any>(
      `SELECT id, email, password_hash, full_name, country, role, status, locked_until,
              COALESCE(virtual_workspace_balance, 0) AS virtual_workspace_balance,
              COALESCE(email_verified, FALSE) AS email_verified,
              COALESCE(trading_suspended, FALSE) AS trading_suspended,
              COALESCE(access_metat5, TRUE) AS access_metat5
       FROM users
       WHERE LOWER(TRIM(email)) = $1
       LIMIT 1
       FOR UPDATE`,
      [email]
    );
    const user = userRes.rows[0];

    if (!user) {
      logMetaT5AuthRejection({
        endpoint: 'auth/verify-credentials',
        code: 'INVALID_CREDENTIALS',
        keyId: params.keyId,
        accountRef: params.accountRef ?? null,
        ipAddress: params.ipAddress,
        detail: `emailHash=${computeRequestFingerprint({ email }).slice(0, 12)}`,
      });
      await appendMetaT5AuditLog(client, {
        eventType: 'direct_login_verify',
        actorType: 'service',
        actorId: params.keyId,
        ipAddress: params.ipAddress,
        outcome: 'rejected',
        reason: 'INVALID_CREDENTIALS',
        details: { emailHash: computeRequestFingerprint({ email }).slice(0, 16) },
      });
      throw new MetaT5Error(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      logMetaT5AuthRejection({
        endpoint: 'auth/verify-credentials',
        code: 'USER_ACCOUNT_LOCKED',
        keyId: params.keyId,
        userId: Number(user.id),
        accountRef: params.accountRef ?? null,
        ipAddress: params.ipAddress,
        detail: 'db_locked_until',
      });
      await appendMetaT5AuditLog(client, {
        eventType: 'direct_login_verify',
        actorType: 'service',
        actorId: params.keyId,
        userId: Number(user.id),
        ipAddress: params.ipAddress,
        outcome: 'rejected',
        reason: 'USER_ACCOUNT_LOCKED',
      });
      throw new MetaT5Error(403, 'USER_ACCOUNT_LOCKED', 'User account is temporarily locked.');
    }

    const { valid, needsRehash } = await verifyPasswordHash(password, String(user.password_hash || ''));
    if (!valid) {
      const prev = directLoginFailures.get(email);
      const nextAttempts = (prev?.count || 0) + 1;
      const shouldLock = nextAttempts >= 10;
      if (directLoginFailures.size >= 5000) {
        const nowTs = Date.now();
        for (const [k, v] of directLoginFailures.entries()) {
          if (v.lockedUntilMs > 0 && v.lockedUntilMs < nowTs) directLoginFailures.delete(k);
        }
      }
      // Keep direct-login lockouts strictly isolated from TradeDeriv's primary users.locked_until
      // so failed METAT5 terminal login attempts can never kick out or lock a TradeDeriv web session.
      directLoginFailures.set(email, {
        count: nextAttempts,
        lockedUntilMs: shouldLock ? Date.now() + 15 * 60_000 : 0,
      });
      logMetaT5AuthRejection({
        endpoint: 'auth/verify-credentials',
        code: shouldLock ? 'ACCOUNT_LOCKED_MAX_ATTEMPTS' : 'INVALID_CREDENTIALS',
        keyId: params.keyId,
        userId: Number(user.id),
        accountRef: params.accountRef ?? null,
        ipAddress: params.ipAddress,
        detail: `attempts=${nextAttempts}`,
      });
      await appendMetaT5AuditLog(client, {
        eventType: 'direct_login_verify',
        actorType: 'service',
        actorId: params.keyId,
        userId: Number(user.id),
        ipAddress: params.ipAddress,
        outcome: 'rejected',
        reason: shouldLock ? 'ACCOUNT_LOCKED_MAX_ATTEMPTS' : 'INVALID_CREDENTIALS',
      });
      throw new MetaT5Error(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    // Check account status & trading suspension after password verification
    try {
      assertUserCanTransact(user, 'sso');
    } catch (err) {
      if (err instanceof MetaT5Error) {
        logMetaT5AuthRejection({
          endpoint: 'auth/verify-credentials',
          code: err.code,
          keyId: params.keyId,
          userId: Number(user.id),
          accountRef: params.accountRef ?? null,
          ipAddress: params.ipAddress,
        });
      }
      throw err;
    }
    directLoginFailures.delete(email);

    if (String(user.role || '').toLowerCase() !== 'owner' && user.access_metat5 === false) {
      logMetaT5AuthRejection({
        endpoint: 'auth/verify-credentials',
        code: 'METAT5_ACCESS_DISABLED',
        keyId: params.keyId,
        userId: Number(user.id),
        accountRef: params.accountRef ?? null,
        ipAddress: params.ipAddress,
      });
      throw new MetaT5Error(403, 'METAT5_ACCESS_DISABLED', 'METAT5 terminal access is disabled for this account.');
    }

    // Transparently upgrade legacy bcrypt hashes to Argon2id without touching users.locked_until
    if (needsRehash) {
      const upgradedHash = await hashPasswordArgon2id(password);
      await client.query(
        `UPDATE users SET password_hash = $1, last_login_at = NOW(), updated_at = NOW() WHERE id = $2`,
        [upgradedHash, user.id]
      );
    } else {
      await client.query(
        `UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [user.id]
      );
    }

    // Resolve primary CFD account mapping (zero synthetic capital — never fabricates funds)
    let primaryRow: MetaT5AccountRow;
    try {
      const resolved = await resolveOrCreateMappingTx(client, Number(user.id), {
        accountRef: params.accountRef || undefined,
        isVirtual: params.isVirtual,
      });
      primaryRow = resolved.account;
    } catch (err) {
      if (err instanceof MetaT5Error) {
        logMetaT5AuthRejection({
          endpoint: 'auth/verify-credentials',
          code: err.code,
          keyId: params.keyId,
          userId: Number(user.id),
          accountRef: params.accountRef ?? null,
          ipAddress: params.ipAddress,
        });
      }
      throw err;
    }
    if (params.isVirtual !== undefined && Boolean(primaryRow.is_virtual) !== params.isVirtual) {
      logMetaT5AuthRejection({
        endpoint: 'auth/verify-credentials',
        code: 'ENVIRONMENT_MISMATCH',
        keyId: params.keyId,
        userId: Number(user.id),
        accountRef: primaryRow.metat5_account_ref,
        ipAddress: params.ipAddress,
        detail: `requested=${params.isVirtual ? 'demo' : 'real'} actual=${primaryRow.is_virtual ? 'demo' : 'real'}`,
      });
      throw new MetaT5Error(
        400,
        'ENVIRONMENT_MISMATCH',
        `Requested environment (${params.isVirtual ? 'demo' : 'real'}) does not match account ${primaryRow.metat5_account_ref} (${primaryRow.is_virtual ? 'demo' : 'real'}).`
      );
    }

    if (Number(primaryRow.user_id) !== Number(user.id)) {
      logMetaT5AuthRejection({
        endpoint: 'auth/verify-credentials',
        code: 'ACCOUNT_OWNERSHIP_MISMATCH',
        keyId: params.keyId,
        userId: Number(user.id),
        accountRef: primaryRow.metat5_account_ref,
        ipAddress: params.ipAddress,
        detail: 'post_resolve_owner_mismatch',
      });
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to the authenticated user.');
    }

    assertAccountModeConsistent({
      account: primaryRow,
      endpoint: 'auth/verify-credentials',
      userId: Number(user.id),
      keyId: params.keyId,
      ipAddress: params.ipAddress,
    });

    // Ensure every user also has a Deriv-Demo account visible in the account switcher
    const demoEnsured = await ensureDemoMetaT5AccountTx(client, Number(user.id), {
      seedDefaultBalance: Number(user.virtual_workspace_balance || 0) > 0,
    });
    if (demoEnsured.event) postCommitEvents.push(demoEnsured.event);

    const accountsRes = await client.query<MetaT5AccountRow>(
      'SELECT * FROM metat5_accounts WHERE user_id = $1 ORDER BY is_virtual ASC, id ASC',
      [user.id]
    );
    const ownedRows = accountsRes.rows.filter((r) => Number(r.user_id) === Number(user.id));
    const accounts = ownedRows.map((r) => serializeMetaT5Account({ ...r, u_full_name: user.full_name }));
    const primaryAccount = serializeMetaT5Account({ ...primaryRow, u_full_name: user.full_name });

    await appendMetaT5AuditLog(client, {
      eventType: 'direct_login_verify',
      actorType: 'service',
      actorId: params.keyId,
      userId: Number(user.id),
      accountRef: primaryAccount.metat5AccountRef,
      ipAddress: params.ipAddress,
      outcome: 'success',
      details: { accountCount: accounts.length, isVirtual: primaryAccount.isVirtual },
    });

    return {
      metat5AccountRef: primaryAccount.metat5AccountRef,
      user: {
        userId: Number(user.id),
        tradeDerivUserId: Number(user.id),
        externalUserId: String(user.id),
        email: user.email,
        fullName: user.full_name,
        country: user.country || 'Kenya',
        status: user.status,
        emailVerified: Boolean(user.email_verified),
        cfdAccountId: primaryAccount.metat5AccountRef,
        metat5AccountRef: primaryAccount.metat5AccountRef,
        currency: primaryAccount.currency,
        leverage: primaryAccount.leverage,
        marginMode: primaryAccount.marginMode,
        server: primaryAccount.server,
        region: primaryAccount.region,
        brokerName: primaryAccount.brokerName,
        environment: primaryAccount.environment,
      },
      accounts,
      primaryAccount,
      selectedAccount: primaryAccount,
    };
  });
  publishPostCommitBrokerEvents(postCommitEvents);
  return result;
}

export async function updateMetaT5AccountStatus(params: {
  accountRef: string;
  status: MetaT5AccountStatus;
  reason?: string;
  keyId: string;
  ipAddress?: string;
}): Promise<SerializedMetaT5Account> {
  if (!['active', 'frozen'].includes(params.status)) {
    throw new MetaT5Error(400, 'INVALID_STATUS', 'Service may only set status to active or frozen.');
  }

  return withTransaction(async (client) => {
    const acctRes = await client.query<MetaT5AccountRow>(
      'SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1 FOR UPDATE',
      [params.accountRef]
    );
    const account = acctRes.rows[0];
    if (!account) {
      throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Mapped METAT5 account not found.');
    }
    if (account.status === 'closed' || account.status === 'suspended') {
      throw new MetaT5Error(403, 'ACCOUNT_STATUS_LOCKED', `Cannot change status of ${account.status} account.`);
    }

    if (params.status === 'active' && account.connected_account_id) {
      const caRes = await client.query<{ balance_locked_by_admin: boolean }>(
        'SELECT COALESCE(balance_locked_by_admin, FALSE) AS balance_locked_by_admin FROM connected_accounts WHERE id = $1',
        [account.connected_account_id]
      );
      if (caRes.rows[0]?.balance_locked_by_admin) {
        throw new MetaT5Error(403, 'ADMIN_LOCK_ACTIVE', 'Cannot activate account while locked by administration.');
      }
    }

    const updated = await client.query<MetaT5AccountRow>(
      'UPDATE metat5_accounts SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [params.status, account.id]
    );

    await client.query(
      `INSERT INTO metat5_ledger_entries (
        entry_uid, metat5_account_id, metat5_account_ref, user_id,
        entry_type, direction, amount, signed_amount,
        balance_before, balance_after, reserved_margin_before, reserved_margin_after,
        currency, source_bucket, reference_id, actor_type, actor_id, metadata_json
      ) VALUES ($1, $2, $3, $4, 'status_change', 'neutral', 0.00, 0.00, $5, $5, $6, $6, $7, $8, $9, 'service', $10, $11::jsonb)`,
      [
        generateUid('m5stat'),
        account.id,
        account.metat5_account_ref,
        account.user_id,
        fromCents(toCents(Number(account.allocated_balance || 0))).toFixed(2),
        fromCents(toCents(Number(account.reserved_margin || 0))).toFixed(2),
        account.currency || 'USD',
        account.wallet_bucket,
        `STATUS-${params.status.toUpperCase()}`,
        params.keyId,
        JSON.stringify({ previousStatus: account.status, nextStatus: params.status, reason: params.reason || '' }),
      ]
    );

    await appendMetaT5AuditLog(client, {
      eventType: 'account_status_change',
      actorType: 'service',
      actorId: params.keyId,
      userId: Number(account.user_id),
      accountRef: account.metat5_account_ref,
      ipAddress: params.ipAddress,
      outcome: 'success',
      reason: params.reason || params.status,
      details: { previousStatus: account.status, nextStatus: params.status },
    });

    invalidateMetaT5AccountCaches({ accountRef: account.metat5_account_ref, userId: Number(account.user_id) });

    return serializeMetaT5Account(updated.rows[0]);
  });
}

export async function listLedgerEntries(params: {
  userId?: number;
  accountRef?: string;
  entryTypes?: string[];
  limit?: number;
  offset?: number;
}) {
  const limit = Math.min(100, Math.max(1, Math.trunc(params.limit || 50)));
  const offset = Math.max(0, Math.trunc(params.offset || 0));
  const conds: string[] = [];
  const vals: unknown[] = [];

  if (params.userId !== undefined) {
    vals.push(params.userId);
    conds.push(`user_id = $${vals.length}`);
  }
  if (params.accountRef) {
    vals.push(params.accountRef);
    conds.push(`metat5_account_ref = $${vals.length}`);
  }
  if (params.entryTypes && params.entryTypes.length > 0) {
    vals.push(params.entryTypes);
    conds.push(`entry_type = ANY($${vals.length}::text[])`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  vals.push(limit, offset);

  const rows = await query<any>(
    `SELECT entry_uid, metat5_account_ref, user_id, entry_type, direction, amount, signed_amount,
            balance_before, balance_after, reserved_margin_before, reserved_margin_after,
            currency, source_bucket, source_account, destination_account, transfer_status,
            idempotency_key, reference_id, actor_type, actor_id,
            metadata_json, created_at, completed_at
     FROM metat5_ledger_entries
     ${where}
     ORDER BY id DESC
     LIMIT $${vals.length - 1} OFFSET $${vals.length}`,
    vals
  );

  return rows.map((r) => ({
    entryUid: r.entry_uid,
    transactionId: r.entry_uid,
    accountRef: r.metat5_account_ref,
    metat5AccountRef: r.metat5_account_ref,
    userId: Number(r.user_id),
    customerId: Number(r.user_id),
    entryType: r.entry_type,
    direction: r.direction,
    amount: Number(r.amount),
    signedAmount: Number(r.signed_amount),
    balanceBefore: Number(r.balance_before),
    balanceAfter: Number(r.balance_after),
    reservedMarginBefore: Number(r.reserved_margin_before),
    reservedMarginAfter: Number(r.reserved_margin_after),
    currency: r.currency,
    sourceBucket: r.source_bucket,
    sourceAccount: r.source_account || '',
    destinationAccount: r.destination_account || '',
    transferStatus: r.transfer_status || 'completed',
    idempotencyKey: r.idempotency_key,
    referenceId: r.reference_id,
    actorType: r.actor_type,
    actorId: r.actor_id,
    metadata: r.metadata_json || {},
    createdAt: r.created_at,
    completedAt: r.completed_at || r.created_at,
  }));
}

export async function listReconciliationReports(params: {
  accountRef?: string;
  status?: string;
  limit?: number;
}) {
  const limit = Math.min(200, Math.max(1, Math.trunc(params.limit || 50)));
  const conds: string[] = [];
  const vals: unknown[] = [];

  if (params.accountRef) {
    vals.push(params.accountRef);
    conds.push(`metat5_account_ref = $${vals.length}`);
  }
  if (params.status === 'matched' || params.status === 'drift_detected') {
    vals.push(params.status);
    conds.push(`status = $${vals.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  vals.push(limit);

  const rows = await query<any>(
    `SELECT reconciliation_uid, metat5_account_ref, user_id, ledger_balance, account_balance,
            reported_balance, reported_reserved_margin, reported_equity,
            drift_amount, ledger_drift_amount, status, reference_id, details_json, created_at
     FROM metat5_reconciliations
     ${where}
     ORDER BY id DESC
     LIMIT $${vals.length}`,
    vals
  );

  return rows.map((r) => ({
    reconciliationUid: r.reconciliation_uid,
    accountRef: r.metat5_account_ref,
    userId: Number(r.user_id),
    ledgerBalance: Number(r.ledger_balance),
    accountBalance: Number(r.account_balance),
    reportedBalance: Number(r.reported_balance),
    reportedReservedMargin: Number(r.reported_reserved_margin),
    reportedEquity: Number(r.reported_equity),
    driftAmount: Number(r.drift_amount),
    ledgerDriftAmount: Number(r.ledger_drift_amount),
    status: r.status,
    referenceId: r.reference_id,
    details: r.details_json || {},
    createdAt: r.created_at,
  }));
}

export interface CashierMetaT5TransferParams {
  userId: number;
  mode: 'real' | 'demo';
  bucket: 'mt5_standard' | 'mt5_gold';
  connectedAccountId?: number | null;
  accountRef?: string | null;
  amount: number;
  currency?: string;
  referenceId: string;
  idempotencyKey: string;
  actor: string;
}

/**
 * Called inside an active cashier transfer transaction BEFORE debiting a CFD wallet bucket.
 * Enforces METAT5 account status and reserved-margin locks, debits allocated_balance only on
 * mapped accounts that hold allocated capital, and records immutable ledger + audit entries.
 * Never fabricates capital or blocks unallocated wallets that have no active METAT5 margin.
 */
export async function verifyAndDebitAllocationInTx(
  client: PoolClient,
  params: CashierMetaT5TransferParams
): Promise<{ ok: boolean; error?: string; accountRef?: string }> {
  const amount = parseStrictMoneyAmount(params.amount);
  if (amount === null) {
    return { ok: false, error: 'Invalid transfer amount.' };
  }
  const amountCents = toCents(amount);
  const isVirtual = params.mode === 'demo';
  const currency = String(params.currency || 'USD').toUpperCase();
  const idemKey = String(params.idempotencyKey || '').trim().slice(0, 128);
  const fingerprint = computeRequestFingerprint({
    op: 'cashier_out',
    userId: params.userId,
    isVirtual,
    bucket: params.bucket,
    connectedAccountId: params.connectedAccountId ?? null,
    accountRef: params.accountRef ?? null,
    amount,
    currency,
    referenceId: params.referenceId,
  });

  if (idemKey) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cashier_out:${idemKey}`]);
    const existing = await client.query<{ request_fingerprint: string; response_body_json: { ok?: boolean; error?: string; accountRef?: string } }>(
      'SELECT request_fingerprint, response_body_json FROM metat5_idempotency_keys WHERE scope = $1 AND idempotency_key = $2 FOR UPDATE',
      ['cashier_out', idemKey]
    );
    if (existing.rows[0]) {
      if (existing.rows[0].request_fingerprint !== fingerprint) {
        return { ok: false, error: 'Idempotency key conflict on cashier transfer.' };
      }
      return {
        ok: Boolean(existing.rows[0].response_body_json?.ok),
        error: existing.rows[0].response_body_json?.error,
        accountRef: existing.rows[0].response_body_json?.accountRef,
      };
    }
  }

  let mappedRes;
  if (params.accountRef) {
    mappedRes = await client.query<MetaT5AccountRow>(
      `SELECT * FROM metat5_accounts
       WHERE user_id = $1 AND is_virtual = $2 AND metat5_account_ref = $3
       FOR UPDATE`,
      [params.userId, isVirtual, params.accountRef]
    );
  } else if (params.connectedAccountId) {
    mappedRes = await client.query<MetaT5AccountRow>(
      `SELECT * FROM metat5_accounts
       WHERE user_id = $1 AND is_virtual = $2 AND connected_account_id = $3
       FOR UPDATE`,
      [params.userId, isVirtual, params.connectedAccountId]
    );
  } else {
    mappedRes = await client.query<MetaT5AccountRow>(
      `SELECT * FROM metat5_accounts
       WHERE user_id = $1 AND is_virtual = $2 AND wallet_bucket = $3
       ORDER BY id ASC
       FOR UPDATE`,
      [params.userId, isVirtual, params.bucket]
    );
  }

  if (mappedRes.rows.length === 0) {
    return { ok: true };
  }

  for (const acct of mappedRes.rows) {
    const safeRef = assertValidPersistedAccountRef(acct, 'cashier transfer debit');
    if (String(acct.currency || 'USD').toUpperCase() !== currency) {
      return { ok: false, error: `Currency mismatch: account ${safeRef} uses ${acct.currency || 'USD'}, not ${currency}.` };
    }
    const allocCents = toCents(Number(acct.allocated_balance || 0));
    const reservedCents = toCents(Number(acct.reserved_margin || 0));
    if (acct.status !== 'active' && (allocCents > 0 || reservedCents > 0)) {
      return {
        ok: false,
        error: `CFD account ${safeRef} is ${acct.status}; transfers out are restricted.`,
      };
    }
  }

  const totalAllocCents = mappedRes.rows.reduce((s, r) => s + toCents(Number(r.allocated_balance || 0)), 0);
  const totalReservedCents = mappedRes.rows.reduce((s, r) => s + toCents(Number(r.reserved_margin || 0)), 0);

  // If no funds are allocated or reserved in METAT5 yet, treat as an unallocated wallet transfer
  if (totalAllocCents === 0 && totalReservedCents === 0) {
    return { ok: true, accountRef: mappedRes.rows[0].metat5_account_ref };
  }

  const totalFreeCents = Math.max(0, totalAllocCents - totalReservedCents);
  if (amountCents > totalFreeCents) {
    await appendMetaT5AuditLog(client, {
      eventType: 'cashier_transfer_debit',
      actorType: 'system',
      actorId: params.actor,
      userId: params.userId,
      accountRef: mappedRes.rows[0].metat5_account_ref,
      outcome: 'rejected',
      reason: 'MARGIN_LOCKED',
      details: {
        amount,
        allocatedBalance: fromCents(totalAllocCents),
        reservedMargin: fromCents(totalReservedCents),
        availableBalance: fromCents(totalFreeCents),
        referenceId: params.referenceId,
      },
    });
    return {
      ok: false,
      error: `Only ${fromCents(totalFreeCents).toFixed(2)} ${currency} is free to transfer after ${fromCents(totalReservedCents).toFixed(2)} ${currency} reserved margin.`,
    };
  }

  // Debit free balance across mapped accounts deterministically inside the same transaction
  let remainingCents = amountCents;
  let lastDebitedRef: string | undefined;
  for (const acct of mappedRes.rows) {
    if (remainingCents <= 0) break;
    if (acct.status !== 'active') continue;
    const safeRef = assertValidPersistedAccountRef(acct, 'cashier transfer debit');
    const beforeCents = toCents(Number(acct.allocated_balance || 0));
    const reservedCents = toCents(Number(acct.reserved_margin || 0));
    const freeCents = Math.max(0, beforeCents - reservedCents);
    if (freeCents <= 0) continue;

    const takeCents = Math.min(freeCents, remainingCents);
    const afterCents = beforeCents - takeCents;
    const unrealizedCents = toCents(Number(acct.unrealized_pnl || 0));
    const nextEquityCents = afterCents + unrealizedCents;
    const takeAmt = fromCents(takeCents);

    await client.query(
      'UPDATE metat5_accounts SET allocated_balance = $1, equity = $2, updated_at = NOW() WHERE id = $3',
      [fromCents(afterCents).toFixed(2), fromCents(nextEquityCents).toFixed(2), acct.id]
    );

    await client.query(
      `INSERT INTO metat5_ledger_entries (
        entry_uid, metat5_account_id, metat5_account_ref, user_id,
        entry_type, direction, amount, signed_amount,
        balance_before, balance_after, reserved_margin_before, reserved_margin_after,
        currency, source_bucket, source_account, destination_account, transfer_status,
        idempotency_key, request_fingerprint, reference_id,
        actor_type, actor_id, metadata_json, completed_at
      ) VALUES ($1, $2, $3, $4, 'withdrawal', 'debit', $5, $6, $7, $8, $9, $9, $10, $11, $12, $13, 'completed', $14, $15, $16, 'system', $17, $18::jsonb, NOW())`,
      [
        generateUid('m5led'),
        acct.id,
        safeRef,
        params.userId,
        takeAmt.toFixed(2),
        (-takeAmt).toFixed(2),
        fromCents(beforeCents).toFixed(2),
        fromCents(afterCents).toFixed(2),
        fromCents(reservedCents).toFixed(2),
        currency,
        params.bucket,
        safeRef,
        `wallet:${isVirtual ? 'demo' : 'real'}`,
        idemKey || null,
        fingerprint,
        params.referenceId,
        params.actor,
        JSON.stringify({ via: 'cashier_transfer', isVirtual }),
      ]
    );

    await appendMetaT5AuditLog(client, {
      eventType: 'cashier_transfer_debit',
      actorType: 'system',
      actorId: params.actor,
      userId: params.userId,
      accountRef: safeRef,
      outcome: 'success',
      details: { amount: takeAmt, referenceId: params.referenceId, bucket: params.bucket, isVirtual },
    });

    lastDebitedRef = safeRef;
    remainingCents -= takeCents;
  }

  if (idemKey) {
    await client.query(
      `INSERT INTO metat5_idempotency_keys (scope, idempotency_key, request_fingerprint, response_status, response_body_json)
       VALUES ('cashier_out', $1, $2, 200, $3::jsonb)`,
      [idemKey, fingerprint, JSON.stringify({ ok: true, accountRef: lastDebitedRef })]
    );
  }

  invalidateMetaT5AccountCaches({ userId: params.userId, accountRef: lastDebitedRef });
  return { ok: true, accountRef: lastDebitedRef };
}

/**
 * Called inside an active cashier transfer transaction when moving funds INTO a CFD bucket.
 * Updates the existing active mapped METAT5 account (if one exists) and records immutable
 * ledger + audit entries. Does NOT touch users/connected_accounts (owned by the caller tx).
 */
export async function syncAllocationInTx(
  client: PoolClient,
  params: CashierMetaT5TransferParams
): Promise<{ synced: boolean; accountRef?: string }> {
  const amount = parseStrictMoneyAmount(params.amount);
  if (amount === null) {
    throw new MetaT5Error(400, 'INVALID_AMOUNT', 'Invalid transfer amount for METAT5 allocation sync.');
  }
  const amountCents = toCents(amount);
  const isVirtual = params.mode === 'demo';
  const currency = String(params.currency || 'USD').toUpperCase();
  const idemKey = String(params.idempotencyKey || '').trim().slice(0, 128);
  const fingerprint = computeRequestFingerprint({
    op: 'cashier_in',
    userId: params.userId,
    isVirtual,
    bucket: params.bucket,
    connectedAccountId: params.connectedAccountId ?? null,
    accountRef: params.accountRef ?? null,
    amount,
    currency,
    referenceId: params.referenceId,
  });

  if (idemKey) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cashier_in:${idemKey}`]);
    const existing = await client.query<{ request_fingerprint: string; response_body_json: { synced?: boolean; accountRef?: string } }>(
      'SELECT request_fingerprint, response_body_json FROM metat5_idempotency_keys WHERE scope = $1 AND idempotency_key = $2 FOR UPDATE',
      ['cashier_in', idemKey]
    );
    if (existing.rows[0]) {
      if (existing.rows[0].request_fingerprint !== fingerprint) {
        throw new MetaT5Error(409, 'IDEMPOTENCY_KEY_CONFLICT', 'Idempotency key conflict on cashier allocation sync.');
      }
      return {
        synced: Boolean(existing.rows[0].response_body_json?.synced),
        accountRef: existing.rows[0].response_body_json?.accountRef,
      };
    }
  }

  let acctRes;
  if (params.accountRef) {
    acctRes = await client.query<MetaT5AccountRow>(
      `SELECT * FROM metat5_accounts
       WHERE user_id = $1 AND is_virtual = $2 AND metat5_account_ref = $3 AND status = 'active'
       LIMIT 1 FOR UPDATE`,
      [params.userId, isVirtual, params.accountRef]
    );
  } else if (params.connectedAccountId) {
    acctRes = await client.query<MetaT5AccountRow>(
      `SELECT * FROM metat5_accounts
       WHERE user_id = $1 AND is_virtual = $2 AND connected_account_id = $3 AND status = 'active'
       LIMIT 1 FOR UPDATE`,
      [params.userId, isVirtual, params.connectedAccountId]
    );
  } else {
    acctRes = await client.query<MetaT5AccountRow>(
      `SELECT * FROM metat5_accounts
       WHERE user_id = $1 AND is_virtual = $2 AND wallet_bucket = $3 AND status = 'active'
       ORDER BY id ASC
       LIMIT 1
       FOR UPDATE`,
      [params.userId, isVirtual, params.bucket]
    );
  }

  const acct = acctRes.rows[0];
  if (!acct) {
    return { synced: false };
  }

  const safeRef = assertValidPersistedAccountRef(acct, 'cashier allocation sync');
  assertCurrencyMatches(currency, acct.currency || 'USD', 'cashier allocation sync');

  const beforeCents = toCents(Number(acct.allocated_balance || 0));
  const afterCents = beforeCents + amountCents;
  const reservedCents = toCents(Number(acct.reserved_margin || 0));
  const unrealizedCents = toCents(Number(acct.unrealized_pnl || 0));
  const nextEquityCents = afterCents + unrealizedCents;

  await client.query(
    'UPDATE metat5_accounts SET allocated_balance = $1, equity = $2, updated_at = NOW() WHERE id = $3',
    [fromCents(afterCents).toFixed(2), fromCents(nextEquityCents).toFixed(2), acct.id]
  );

  await client.query(
    `INSERT INTO metat5_ledger_entries (
      entry_uid, metat5_account_id, metat5_account_ref, user_id,
      entry_type, direction, amount, signed_amount,
      balance_before, balance_after, reserved_margin_before, reserved_margin_after,
      currency, source_bucket, source_account, destination_account, transfer_status,
      idempotency_key, request_fingerprint, reference_id,
      actor_type, actor_id, metadata_json, completed_at
    ) VALUES ($1, $2, $3, $4, 'allocation', 'credit', $5, $5, $6, $7, $8, $8, $9, $10, $11, $12, 'completed', $13, $14, $15, 'system', $16, $17::jsonb, NOW())`,
    [
      generateUid('m5led'),
      acct.id,
      safeRef,
      params.userId,
      amount.toFixed(2),
      fromCents(beforeCents).toFixed(2),
      fromCents(afterCents).toFixed(2),
      fromCents(reservedCents).toFixed(2),
      currency,
      params.bucket,
      `wallet:${isVirtual ? 'demo' : 'real'}`,
      safeRef,
      idemKey || null,
      fingerprint,
      params.referenceId,
      params.actor,
      JSON.stringify({ via: 'cashier_transfer', isVirtual }),
    ]
  );

  await appendMetaT5AuditLog(client, {
    eventType: 'cashier_transfer_credit',
    actorType: 'system',
    actorId: params.actor,
    userId: params.userId,
    accountRef: safeRef,
    outcome: 'success',
    details: { amount, referenceId: params.referenceId, bucket: params.bucket, isVirtual },
  });

  const payload = { synced: true, accountRef: safeRef };
  if (idemKey) {
    await client.query(
      `INSERT INTO metat5_idempotency_keys (scope, idempotency_key, request_fingerprint, response_status, response_body_json)
       VALUES ('cashier_in', $1, $2, 200, $3::jsonb)`,
      [idemKey, fingerprint, JSON.stringify(payload)]
    );
  }

  invalidateMetaT5AccountCaches({ userId: params.userId, accountRef: safeRef });
  return payload;
}

/**
 * Reconciles connected_accounts with any persisted metat5_accounts binding in a single query.
 * - Preserves connected_accounts.last_known_balance when a binding is newly initialized (zero balance, never synced).
 * - Uses authoritative metat5_accounts.allocated_balance when allocated/synced/active so CFD cards never drift to 0.00.
 * - Falls back cleanly to plain connected_accounts if metat5_accounts table/columns are unavailable on a bare core DB.
 */
export async function listConnectedAccountsWithMetaT5(
  userId: number,
  opts?: { includeExternalLoginId?: boolean }
): Promise<any[]> {
  const extCol = opts?.includeExternalLoginId ? 'ca.external_deriv_login_id,' : '';
  const fallbackExtCol = opts?.includeExternalLoginId ? 'external_deriv_login_id,' : '';
  try {
    return await query<any>(
      `SELECT ca.id, ca.deriv_login_id, ca.deriv_account_id, ${extCol}
              ca.account_type, ca.platform, ca.currency, ca.is_virtual,
              CASE
                WHEN ta.id IS NOT NULL AND ta.has_closed_deal AND (
                  m.id IS NULL
                  OR ta.updated_at > COALESCE(m.last_synced_at, '-infinity'::timestamptz)
                )
                THEN ta.balance::double precision
                WHEN m.id IS NOT NULL AND (
                  COALESCE(m.allocated_balance, 0) > 0
                  OR COALESCE(m.reserved_margin, 0) > 0
                  OR COALESCE(m.equity, 0) > 0
                  OR m.last_synced_at IS NOT NULL
                  OR COALESCE(m.sync_sequence, 0) > 0
                  OR COALESCE(m.account_event_seq, 0) > 0
                )
                THEN COALESCE(m.allocated_balance, 0)::double precision
                WHEN ta.id IS NOT NULL AND ta.has_closed_deal
                THEN ta.balance::double precision
                ELSE ca.last_known_balance
              END AS balance,
              CASE
                WHEN ta.id IS NOT NULL AND ta.has_closed_deal AND (
                  m.id IS NULL
                  OR ta.updated_at > COALESCE(m.last_synced_at, '-infinity'::timestamptz)
                )
                THEN ta.balance::double precision
                WHEN m.id IS NOT NULL AND (
                  COALESCE(m.allocated_balance, 0) > 0
                  OR COALESCE(m.reserved_margin, 0) > 0
                  OR COALESCE(m.equity, 0) > 0
                  OR m.last_synced_at IS NOT NULL
                  OR COALESCE(m.sync_sequence, 0) > 0
                  OR COALESCE(m.account_event_seq, 0) > 0
                )
                THEN COALESCE(m.allocated_balance, 0)::double precision
                WHEN ta.id IS NOT NULL AND ta.has_closed_deal
                THEN ta.balance::double precision
                ELSE ca.last_known_balance
              END AS last_known_balance,
              COALESCE(ca.balance_locked_by_admin, FALSE) AS balance_locked_by_admin,
              ca.status, ca.scopes, ca.updated_at,
              m.metat5_account_ref,
              CASE
                WHEN ta.id IS NOT NULL AND ta.has_closed_deal AND (
                  m.id IS NULL
                  OR ta.updated_at > COALESCE(m.last_synced_at, '-infinity'::timestamptz)
                )
                THEN ta.balance::double precision
                WHEN m.id IS NOT NULL THEN m.allocated_balance::double precision
                ELSE NULL
              END AS allocated_balance,
              CASE WHEN m.id IS NOT NULL THEN m.equity::double precision ELSE NULL END AS equity,
              CASE WHEN m.id IS NOT NULL THEN m.reserved_margin::double precision ELSE NULL END AS reserved_margin,
              CASE WHEN m.id IS NOT NULL THEN m.unrealized_pnl::double precision ELSE NULL END AS unrealized_pnl,
              m.leverage,
              m.last_synced_at AS metat5_last_synced_at
       FROM connected_accounts ca
       LEFT JOIN LATERAL (
         SELECT id, metat5_account_ref, allocated_balance, equity, reserved_margin,
                unrealized_pnl, leverage, last_synced_at, sync_sequence, account_event_seq
         FROM metat5_accounts
         WHERE connected_account_id = ca.id
         ORDER BY id ASC
         LIMIT 1
       ) m ON TRUE
       LEFT JOIN LATERAL (
         SELECT t.id, t.balance, t.updated_at,
                EXISTS (
                  SELECT 1 FROM terminal_history_deals d
                  WHERE d.account_id = t.id AND d.entry_type = 'out'
                ) AS has_closed_deal
         FROM terminal_accounts t
         WHERE t.user_id = ca.user_id
           AND (
             (m.metat5_account_ref IS NOT NULL AND BTRIM(m.metat5_account_ref) <> '' AND t.linked_metat5_ref = m.metat5_account_ref)
             OR (
               (t.linked_metat5_ref IS NULL OR BTRIM(t.linked_metat5_ref) = '')
               AND t.classification = CASE WHEN ca.is_virtual THEN 'demo' ELSE 'real' END
               AND LOWER(COALESCE(ca.platform, '')) LIKE '%mt5%'
               AND (
                 SELECT COUNT(*) FROM terminal_accounts tx
                 WHERE tx.user_id = ca.user_id
                   AND tx.classification = CASE WHEN ca.is_virtual THEN 'demo' ELSE 'real' END
               ) = 1
             )
           )
         ORDER BY t.updated_at DESC, t.id ASC
         LIMIT 1
       ) ta ON TRUE
       WHERE ca.user_id = $1
       ORDER BY ca.id ASC`,
      [userId]
    );
  } catch (err: any) {
    const code = String(err?.code || '');
    if (code === '42P01' || code === '42703') {
      return query<any>(
        `SELECT id, deriv_login_id, deriv_account_id, ${fallbackExtCol}
                account_type, platform, currency, is_virtual,
                last_known_balance AS balance, last_known_balance,
                COALESCE(balance_locked_by_admin, FALSE) AS balance_locked_by_admin,
                status, scopes, updated_at
         FROM connected_accounts
         WHERE user_id = $1
         ORDER BY id ASC`,
        [userId]
      );
    }
    throw err;
  }
}

