import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import { config } from './config.ts';
import { CURATED_DERIV_INSTRUMENTS, SEEDED_BOT_STRATEGIES } from './catalog.ts';
import { hashPasswordArgon2id } from './password-hash.ts';
import { randomId } from './crypto.ts';
import { backfillAllClientAndAccountIds, generateUniqueUserClientIds } from './client-ids.ts';

function isNonLocalDatabase(connectionString: string): boolean {
  if (!connectionString) return false;
  if (connectionString.includes('/cloudsql/')) return false;
  try {
    const normalized = connectionString.replace(/^postgres(ql)?:\/\//i, 'http://');
    const url = new URL(normalized);
    const host = url.hostname.toLowerCase();
    return Boolean(host) && host !== 'localhost' && host !== '127.0.0.1';
  } catch {
    return !connectionString.includes('localhost') && !connectionString.includes('127.0.0.1');
  }
}

function sanitizeConnectionStringForPg(connectionString: string): string {
  if (!connectionString) return connectionString;
  try {
    const u = new URL(connectionString);
    if (u.searchParams.has('sslmode')) {
      u.searchParams.delete('sslmode');
    }
    if (u.searchParams.has('uselibpqcompat')) {
      u.searchParams.delete('uselibpqcompat');
    }
    return u.toString();
  } catch {
    return connectionString.replace(/([?&])(sslmode|uselibpqcompat)=[^&]*(&|$)/gi, '$1').replace(/[?&]$/, '');
  }
}

function createEmbeddedPglitePool(dataDir: string): Pool {
  fs.mkdirSync(dataDir, { recursive: true });
  const pgInstance = new PGlite(dataDir);
  const readyPromise = pgInstance.waitReady;
  const txStorage = new AsyncLocalStorage<symbol>();
  let mutexTail: Promise<void> = Promise.resolve();
  let activeLockOwner: symbol | null = null;

  async function withExclusiveLock<T>(fn: () => Promise<T>): Promise<T> {
    const currentStore = txStorage.getStore();
    if (currentStore && currentStore === activeLockOwner) {
      return fn();
    }
    const prev = mutexTail;
    let release!: () => void;
    mutexTail = new Promise<void>((res) => {
      release = res;
    });
    await prev;
    const owner = Symbol('pglite-lock');
    activeLockOwner = owner;
    try {
      return await fn();
    } finally {
      if (activeLockOwner === owner) {
        activeLockOwner = null;
      }
      release();
    }
  }

  function hasMultipleStatements(sql: string, params?: unknown[]): boolean {
    if (params && params.length > 0) return false;
    // Strip single-quoted strings and comments before checking semicolons
    const stripped = sql
      .replace(/--[^\n]*/g, '')
      .replace(/'(?:''|[^'])*'/g, "''");
    const statements = stripped
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return statements.length > 1;
  }

  async function runSingleOrExec(sql: string, params?: unknown[]) {
    await readyPromise;
    if (hasMultipleStatements(sql, params)) {
      const results = await pgInstance.exec(sql);
      const last = results[results.length - 1];
      return {
        rows: (last?.rows ?? []) as any[],
        rowCount: last?.affectedRows ?? last?.rows?.length ?? 0,
      };
    }
    const res = await pgInstance.query(sql, params);
    return {
      rows: (res.rows ?? []) as any[],
      rowCount: res.affectedRows ?? res.rows?.length ?? 0,
    };
  }

  const adapter: any = {
    query: (sql: string, params?: unknown[]) =>
      withExclusiveLock(() => runSingleOrExec(sql, params)),
    connect: async () => {
      const prev = mutexTail;
      let releaseMutex!: () => void;
      mutexTail = new Promise<void>((res) => {
        releaseMutex = res;
      });
      await prev;
      const clientOwner = Symbol('pglite-client');
      activeLockOwner = clientOwner;
      let released = false;
      const clientObj: any = {
        query: (sql: string, params?: unknown[]) =>
          txStorage.run(clientOwner, () => runSingleOrExec(sql, params)),
        release: () => {
          if (released) return;
          released = true;
          if (activeLockOwner === clientOwner) {
            activeLockOwner = null;
          }
          releaseMutex();
        },
        on: () => clientObj,
      };
      return clientObj as PoolClient;
    },
    on: () => adapter,
    end: async () => {
      await readyPromise;
      await pgInstance.close();
    },
    __isEmbeddedPglite: true,
    __txStorage: txStorage,
  };
  return adapter as Pool;
}

const pgConfigured = Boolean(config.databaseUrl);
const nonLocalDb = isNonLocalDatabase(config.databaseUrl);
const isNeonDb = nonLocalDb && /\.neon\.tech/i.test(config.databaseUrl);
const isPooledEndpoint = nonLocalDb && /-pooler\./i.test(config.databaseUrl);
const directMigrationUrl = (process.env.DATABASE_URL_DIRECT || '').trim();
let usingEmbeddedPglite = false;

const defaultPoolMax = nonLocalDb ? 5 : 10;
const configuredMax = Number(process.env.PG_POOL_MAX || defaultPoolMax);
const resolvedPoolMax = Math.min(
  10,
  Math.max(2, Number.isFinite(configuredMax) ? Math.floor(configuredMax) : defaultPoolMax)
);
const resolvedIdleTimeoutMs = nonLocalDb ? 8000 : 15000;

let initializedPool: Pool | null = null;
if (pgConfigured) {
  try {
    initializedPool = new Pool({
      connectionString: nonLocalDb ? sanitizeConnectionStringForPg(config.databaseUrl) : config.databaseUrl,
      ssl: nonLocalDb ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: resolvedIdleTimeoutMs,
      allowExitOnIdle: true,
      max: resolvedPoolMax,
      ...(nonLocalDb ? { statement_timeout: 15000 } : {}),
    });
  } catch (err) {
    console.warn('[DB] PostgreSQL Pool init failed — falling back to embedded PGlite:', err instanceof Error ? err.message : err);
    initializedPool = null;
  }
}

if (!initializedPool) {
  const dataDir = process.env.PGLITE_DATA_DIR
    ? path.resolve(process.env.PGLITE_DATA_DIR)
    : path.resolve(process.cwd(), 'data', 'pgdata');
  try {
    initializedPool = createEmbeddedPglitePool(dataDir);
    usingEmbeddedPglite = true;
    console.log(`[DB] Initialized persistent embedded PostgreSQL (PGlite) at ${dataDir}`);
  } catch (err) {
    console.error('[DB] Embedded PGlite initialization failed:', err instanceof Error ? err.message : err);
    initializedPool = null;
  }
}

export const databaseConfigured = Boolean(initializedPool);
export const pool: Pool | null = initializedPool;

// Bounded in-memory database resource metrics (zero DB writes)
const dbMetrics = {
  queryCount: 0,
  errorCount: 0,
  slowQueryCount: 0,
  totalLatencyMs: 0,
  schemaSyncRuns: 0,
  schemaCheckShortCircuits: 0,
  lastSchemaError: null as string | null,
  lastBrokerSchemaError: null as string | null,
  appliedMigrationsCount: 0,
};

function trackDbQuery(durationMs: number, errored: boolean): void {
  dbMetrics.queryCount += 1;
  dbMetrics.totalLatencyMs += durationMs;
  if (durationMs >= 500) dbMetrics.slowQueryCount += 1;
  if (errored) dbMetrics.errorCount += 1;
}

export function getDatabaseStats() {
  const p = pool as (Pool & { totalCount?: number; idleCount?: number; waitingCount?: number }) | null;
  return {
    engine: usingEmbeddedPglite ? 'pglite' : pgConfigured ? 'postgresql' : 'none',
    isNeon: isNeonDb,
    isPooled: isPooledEndpoint,
    directMigrationConfigured: Boolean(directMigrationUrl),
    poolMax: usingEmbeddedPglite ? 1 : resolvedPoolMax,
    idleTimeoutMs: resolvedIdleTimeoutMs,
    pool: {
      totalCount: Number(p?.totalCount ?? 0),
      idleCount: Number(p?.idleCount ?? 0),
      waitingCount: Number(p?.waitingCount ?? 0),
    },
    queryCount: dbMetrics.queryCount,
    errorCount: dbMetrics.errorCount,
    slowQueryCount: dbMetrics.slowQueryCount,
    avgLatencyMs:
      dbMetrics.queryCount > 0 ? Number((dbMetrics.totalLatencyMs / dbMetrics.queryCount).toFixed(1)) : 0,
    schemaReady,
    coreSchemaReady,
    brokerSchemaReady,
    appliedMigrationsCount: dbMetrics.appliedMigrationsCount,
    schemaSyncRuns: dbMetrics.schemaSyncRuns,
    schemaCheckShortCircuits: dbMetrics.schemaCheckShortCircuits,
    lastSchemaError: dbMetrics.lastSchemaError,
    lastBrokerSchemaError: dbMetrics.lastBrokerSchemaError,
    schemaValidation: lastSchemaValidationReport
      ? {
          ok: lastSchemaValidationReport.ok,
          coreOk: lastSchemaValidationReport.coreOk,
          brokerOk: lastSchemaValidationReport.brokerOk,
          missingTables: lastSchemaValidationReport.missingTables,
          missingColumns: lastSchemaValidationReport.missingColumns,
          typeMismatches: lastSchemaValidationReport.typeMismatches,
          missingConstraints: lastSchemaValidationReport.missingConstraints,
          missingIndexes: lastSchemaValidationReport.missingIndexes,
        }
      : null,
  };
}

export function isDatabaseReady(): boolean {
  return Boolean(pool);
}

if (pool && !usingEmbeddedPglite) {
  pool.on('error', (err) => {
    console.error('PostgreSQL pool idle client error:', err.message);
  });
}

let schemaPromise: Promise<void> | null = null;
let coreSchemaPromise: Promise<void> | null = null;
let schemaReady = false;
let coreSchemaReady = false;
let brokerSchemaReady = false;
let schemaFailedAtMs = 0;
let coreSchemaFailedAtMs = 0;
let lastSchemaErrorObj: unknown = null;
let lastCoreSchemaErrorObj: unknown = null;
let lastBrokerSchemaErrorObj: unknown = null;
let lastSchemaValidationReport: SchemaValidationReport | null = null;
const SCHEMA_FAILURE_COOLDOWN_MS = 15_000;
const SETTINGS_TTL_MS = 60_000;
const settingsCache = new Map<string, unknown>();
const settingsCacheAt = new Map<string, number>();

export function getCachedSetting<T>(key: string, fallback: T): T {
  if (settingsCache.has(key)) {
    return settingsCache.get(key) as T;
  }
  return fallback;
}

export async function query<T extends QueryResultRow = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  if (!pool) {
    throw new Error('DATABASE_URL is not configured');
  }
  const t0 = Date.now();
  try {
    const res = await pool.query<T>(sql, params);
    trackDbQuery(Date.now() - t0, false);
    return res.rows;
  } catch (err) {
    trackDbQuery(Date.now() - t0, true);
    throw err;
  }
}

export async function queryOne<T extends QueryResultRow = any>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await query<T>(sql, params);
  return rows[0] ?? null;
}

export async function execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
  if (!pool) {
    throw new Error('DATABASE_URL is not configured');
  }
  const t0 = Date.now();
  try {
    const res = await pool.query(sql, params);
    trackDbQuery(Date.now() - t0, false);
    return { rowCount: res.rowCount ?? 0 };
  } catch (err) {
    trackDbQuery(Date.now() - t0, true);
    throw err;
  }
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  if (!pool) {
    throw new Error('Database is not configured');
  }
  const client = await pool.connect();
  const txStorage: AsyncLocalStorage<symbol> | undefined = (pool as any).__txStorage;
  const runBody = async () => {
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  };
  if (txStorage) {
    return txStorage.run(Symbol('tx'), runBody);
  }
  return runBody();
}

export type DatabaseErrorKind = 'connection' | 'schema' | 'other';

export interface ClassifiedDatabaseError {
  kind: DatabaseErrorKind;
  httpStatus: number;
  errorCode: 'DATABASE_UNAVAILABLE' | 'DATABASE_SCHEMA_ERROR' | 'DATABASE_ERROR';
  publicMessage: string;
  pgCode?: string;
  table?: string;
  column?: string;
  constraint?: string;
  index?: string;
  step?: string;
  detail?: string;
  hint?: string;
  position?: string;
  message: string;
}

export interface MigrationDefinition {
  version: string;
  group: 'core' | 'broker';
  required: boolean;
}

export const ORDERED_MIGRATIONS: readonly MigrationDefinition[] = [
  { version: '001_initial_schema.sql', group: 'core', required: true },
  { version: '002_audit_and_trading_controls.sql', group: 'core', required: true },
  { version: '003_quantum_dbot_multiuser.sql', group: 'core', required: true },
  { version: '004_metat5_integration.sql', group: 'broker', required: true },
  { version: '005_metat5_broker_engine.sql', group: 'broker', required: true },
  { version: '006_schema_compat_status_repair.sql', group: 'core', required: true },
  { version: '007_metat5_sso_tickets_id_repair.sql', group: 'broker', required: true },
  { version: '008_metat5_account_ref_and_transfer_audit.sql', group: 'broker', required: true },
  { version: '009_metat5_legacy_account_uid_jti_repair.sql', group: 'broker', required: true },
  { version: '010_metat5_sso_tickets_code_hash_repair.sql', group: 'broker', required: true },
  { version: '011_metat5_accounts_account_mode_repair.sql', group: 'broker', required: true },
  { version: '012_metat5_accounts_mode_reconcile.sql', group: 'broker', required: true },
  { version: '013_mt5_terminal_consolidation.sql', group: 'broker', required: true },
  { version: '014_embedded_terminal.sql', group: 'broker', required: true },
  { version: '015_admin_scalper_bots.sql', group: 'broker', required: true },
  { version: '016_quantum_account_themes.sql', group: 'core', required: true },
  { version: '017_tool_access_and_quantum_users.sql', group: 'core', required: true },
] as const;

export interface SchemaValidationReport {
  ok: boolean;
  coreOk: boolean;
  brokerOk: boolean;
  missingTables: string[];
  missingColumns: string[];
  typeMismatches: Array<{ table: string; column: string; expected: string[]; actual: string }>;
  missingConstraints: string[];
  missingIndexes: string[];
}

interface TableSchemaExpectation {
  group: 'core' | 'broker';
  table: string;
  columns: Record<string, string[]>;
  constraints?: string[];
  indexes?: string[];
}

const REQUIRED_SCHEMA_EXPECTATIONS: readonly TableSchemaExpectation[] = [
  {
    group: 'core',
    table: 'users',
    columns: {
      id: ['integer'],
      email: ['text', 'character varying'],
      password_hash: ['text', 'character varying'],
      full_name: ['text', 'character varying'],
      role: ['text', 'character varying'],
      status: ['text', 'character varying'],
      trading_suspended: ['boolean'],
      locked_until: ['timestamp with time zone', 'timestamp without time zone'],
      email_verified: ['boolean'],
      poi_status: ['text', 'character varying'],
      poa_status: ['text', 'character varying'],
      profile_verification_status: ['text', 'character varying'],
      ownership_verification_status: ['text', 'character varying'],
      quantum_status: ['text', 'character varying'],
      quantum_suspended: ['boolean'],
      access_tradederiv: ['boolean'],
      access_quantum: ['boolean'],
      access_metat5: ['boolean'],
      user_origin: ['text', 'character varying'],
      subscription_fee_paid: ['double precision', 'numeric', 'real'],
      virtual_workspace_balance: ['double precision', 'numeric', 'real'],
      real_wallets_json: ['text', 'jsonb', 'json'],
      demo_wallets_json: ['text', 'jsonb', 'json'],
      exchange_balances_json: ['text', 'jsonb', 'json'],
      real_exchange_balances_json: ['text', 'jsonb', 'json'],
      last_login_at: ['timestamp with time zone', 'timestamp without time zone'],
    },
    indexes: ['idx_users_status'],
  },
  {
    group: 'core',
    table: 'connected_accounts',
    columns: {
      id: ['integer'],
      user_id: ['integer'],
      deriv_login_id: ['text', 'character varying'],
      deriv_account_id: ['text', 'character varying'],
      status: ['text', 'character varying'],
      balance: ['double precision', 'numeric', 'real'],
      last_known_balance: ['double precision', 'numeric', 'real'],
      balance_locked_by_admin: ['boolean'],
      is_virtual: ['boolean'],
    },
  },
  {
    group: 'core',
    table: 'virtual_orders',
    columns: {
      id: ['integer'],
      user_id: ['integer'],
      symbol: ['text', 'character varying'],
      status: ['text', 'character varying'],
      account_mode: ['text', 'character varying'],
    },
    indexes: ['idx_virtual_orders_user_status'],
  },
  {
    group: 'core',
    table: 'cashier_transactions',
    columns: {
      id: ['integer'],
      user_id: ['integer'],
      status: ['text', 'character varying'],
      account_mode: ['text', 'character varying'],
    },
  },
  {
    group: 'core',
    table: 'email_logs',
    columns: {
      id: ['integer'],
      status: ['text', 'character varying'],
    },
  },
  {
    group: 'core',
    table: 'smart_alerts',
    columns: {
      id: ['integer'],
      user_id: ['integer'],
      status: ['text', 'character varying'],
    },
    indexes: ['idx_smart_alerts_user_status'],
  },
  {
    group: 'core',
    table: 'administrators',
    columns: {
      user_id: ['integer'],
      status: ['text', 'character varying'],
    },
  },
  {
    group: 'core',
    table: 'admin_sessions',
    columns: {
      session_jti: ['text', 'character varying'],
      admin_user_id: ['integer'],
      status: ['text', 'character varying'],
    },
  },
  {
    group: 'core',
    table: 'quantum_sessions',
    columns: {
      session_jti: ['text', 'character varying'],
      user_id: ['integer'],
      status: ['text', 'character varying'],
    },
  },
  {
    group: 'core',
    table: 'analysis_sessions',
    columns: {
      id: ['integer'],
      user_id: ['integer'],
      status: ['text', 'character varying'],
    },
    indexes: ['idx_analysis_sessions_user_status'],
  },
  {
    group: 'core',
    table: 'bot_execution_runs',
    columns: {
      run_id: ['text', 'character varying'],
      user_id: ['integer'],
      status: ['text', 'character varying'],
      max_trades: ['integer'],
    },
    constraints: ['bot_execution_runs_max_trades_check'],
    indexes: ['idx_bot_execution_runs_user_status'],
  },
  {
    group: 'core',
    table: 'user_dbot_settings',
    columns: {
      user_id: ['integer'],
      max_trades: ['integer'],
    },
    constraints: ['user_dbot_settings_max_trades_check'],
  },
  {
    group: 'core',
    table: 'schema_migrations',
    columns: {
      version: ['text', 'character varying'],
      applied_at: ['timestamp with time zone', 'timestamp without time zone'],
      checksum: ['text', 'character varying'],
    },
  },
  {
    group: 'broker',
    table: 'metat5_accounts',
    columns: {
      id: ['integer'],
      account_uid: ['text', 'character varying', 'uuid'],
      metat5_account_ref: ['text', 'character varying'],
      user_id: ['integer'],
      status: ['text', 'character varying'],
      allocated_balance: ['numeric'],
      reserved_margin: ['numeric'],
      account_event_seq: ['bigint'],
      swap_free: ['boolean'],
    },
  },
  {
    group: 'broker',
    table: 'metat5_sso_tickets',
    columns: {
      id: ['integer'],
      jti: ['text', 'character varying', 'uuid'],
      ticket_id: ['text', 'character varying'],
      ticket_hash: ['text', 'character varying'],
      status: ['text', 'character varying'],
      issued_at: ['timestamp with time zone', 'timestamp without time zone'],
      expires_at: ['timestamp with time zone', 'timestamp without time zone'],
    },
    indexes: ['idx_metat5_sso_tickets_active'],
  },
  {
    group: 'broker',
    table: 'metat5_ledger_entries',
    columns: {
      id: ['bigint', 'integer'],
      entry_uid: ['text', 'character varying'],
      metat5_account_id: ['integer'],
      metat5_account_ref: ['text', 'character varying'],
      user_id: ['integer'],
      entry_type: ['text', 'character varying'],
      source_account: ['text', 'character varying'],
      destination_account: ['text', 'character varying'],
      transfer_status: ['text', 'character varying'],
      completed_at: ['timestamp with time zone', 'timestamp without time zone'],
    },
    constraints: ['metat5_ledger_entries_entry_type_check'],
  },
  {
    group: 'broker',
    table: 'metat5_reconciliations',
    columns: {
      id: ['bigint', 'integer'],
      metat5_account_id: ['integer'],
      metat5_account_ref: ['text', 'character varying'],
      status: ['text', 'character varying'],
    },
  },
  {
    group: 'broker',
    table: 'metat5_instruments',
    columns: {
      symbol: ['text', 'character varying'],
      is_tradable: ['boolean'],
    },
  },
  {
    group: 'broker',
    table: 'metat5_orders',
    columns: {
      id: ['bigint', 'integer'],
      order_uid: ['text', 'character varying'],
      metat5_account_ref: ['text', 'character varying'],
      symbol: ['text', 'character varying'],
      status: ['text', 'character varying'],
    },
    indexes: ['idx_metat5_orders_account_status', 'idx_metat5_orders_pending_symbol'],
  },
  {
    group: 'broker',
    table: 'metat5_positions',
    columns: {
      id: ['bigint', 'integer'],
      position_uid: ['text', 'character varying'],
      metat5_account_ref: ['text', 'character varying'],
      symbol: ['text', 'character varying'],
      status: ['text', 'character varying'],
    },
    indexes: ['idx_metat5_positions_account_status', 'idx_metat5_positions_open_symbol'],
  },
  {
    group: 'broker',
    table: 'metat5_deals',
    columns: {
      id: ['bigint', 'integer'],
      deal_uid: ['text', 'character varying'],
      metat5_account_ref: ['text', 'character varying'],
      user_id: ['integer'],
    },
  },
  {
    group: 'broker',
    table: 'metat5_broker_events',
    columns: {
      event_seq: ['bigint', 'integer'],
      metat5_account_ref: ['text', 'character varying'],
      account_seq: ['bigint', 'integer'],
    },
  },
  {
    group: 'broker',
    table: 'metat5_swap_rollovers',
    columns: {
      position_uid: ['text', 'character varying'],
      rollover_date: ['text', 'character varying'],
    },
  },
];

export function formatSchemaValidationReport(report: SchemaValidationReport): string {
  const parts: string[] = [];
  if (report.missingTables.length > 0) parts.push(`missingTables=[${report.missingTables.join(', ')}]`);
  if (report.missingColumns.length > 0) parts.push(`missingColumns=[${report.missingColumns.join(', ')}]`);
  if (report.typeMismatches.length > 0) {
    parts.push(
      `typeMismatches=[${report.typeMismatches
        .map((m) => `${m.table}.${m.column}(expected=${m.expected.join('|')},actual=${m.actual})`)
        .join(', ')}]`
    );
  }
  if (report.missingConstraints.length > 0) parts.push(`missingConstraints=[${report.missingConstraints.join(', ')}]`);
  if (report.missingIndexes.length > 0) parts.push(`missingIndexes=[${report.missingIndexes.join(', ')}]`);
  return parts.length > 0 ? parts.join(' ') : 'ok';
}

export async function validateDatabaseSchema(
  target?: Pool | PoolClient,
  groupFilter?: 'core' | 'broker'
): Promise<SchemaValidationReport> {
  const executor = target || pool;
  if (!executor) {
    throw new Error('DATABASE_URL is not configured');
  }
  const expectations = groupFilter
    ? REQUIRED_SCHEMA_EXPECTATIONS.filter((e) => e.group === groupFilter)
    : REQUIRED_SCHEMA_EXPECTATIONS;
  const tableNames = Array.from(new Set(expectations.map((e) => e.table)));

  // Execute sequentially so passing a single PoolClient never triggers pg's overlapping query warning
  const tablesRes = await executor.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = current_schema() AND table_name = ANY($1::text[])`,
    [tableNames]
  );
  const colsRes = await executor.query<{ table_name: string; column_name: string; data_type: string }>(
    `SELECT table_name, column_name, data_type FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = ANY($1::text[])`,
    [tableNames]
  );
  const constraintsRes = await executor.query<{ table_name: string; conname: string }>(
    `SELECT rel.relname AS table_name, con.conname
     FROM pg_constraint con
     JOIN pg_class rel ON rel.oid = con.conrelid
     JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = current_schema() AND rel.relname = ANY($1::text[])`,
    [tableNames]
  );
  const indexesRes = await executor.query<{ tablename: string; indexname: string }>(
    `SELECT tablename, indexname FROM pg_indexes
     WHERE schemaname = current_schema() AND tablename = ANY($1::text[])`,
    [tableNames]
  );

  const presentTables = new Set(tablesRes.rows.map((r) => r.table_name));
  const columnTypeMap = new Map<string, string>();
  for (const r of colsRes.rows) {
    columnTypeMap.set(`${r.table_name}.${r.column_name}`, String(r.data_type || '').toLowerCase());
  }
  const presentConstraints = new Set(constraintsRes.rows.map((r) => `${r.table_name}.${r.conname}`));
  const presentIndexes = new Set(indexesRes.rows.map((r) => `${r.tablename}.${r.indexname}`));

  const missingTables: string[] = [];
  const missingColumns: string[] = [];
  const typeMismatches: Array<{ table: string; column: string; expected: string[]; actual: string }> = [];
  const missingConstraints: string[] = [];
  const missingIndexes: string[] = [];
  let coreOk = true;
  let brokerOk = true;

  for (const exp of expectations) {
    let tableOk = true;
    if (!presentTables.has(exp.table)) {
      missingTables.push(exp.table);
      tableOk = false;
    } else {
      for (const [colName, expectedTypes] of Object.entries(exp.columns)) {
        const key = `${exp.table}.${colName}`;
        const actual = columnTypeMap.get(key);
        if (!actual) {
          missingColumns.push(key);
          tableOk = false;
        } else if (!expectedTypes.includes(actual)) {
          typeMismatches.push({ table: exp.table, column: colName, expected: expectedTypes, actual });
          tableOk = false;
        }
      }
      for (const conName of exp.constraints || []) {
        if (!presentConstraints.has(`${exp.table}.${conName}`)) {
          missingConstraints.push(`${exp.table}.${conName}`);
          tableOk = false;
        }
      }
      for (const idxName of exp.indexes || []) {
        if (!presentIndexes.has(`${exp.table}.${idxName}`)) {
          missingIndexes.push(`${exp.table}.${idxName}`);
          tableOk = false;
        }
      }
    }
    if (!tableOk) {
      if (exp.group === 'core') coreOk = false;
      else brokerOk = false;
    }
  }

  const report: SchemaValidationReport = {
    ok: coreOk && brokerOk,
    coreOk,
    brokerOk,
    missingTables,
    missingColumns,
    typeMismatches,
    missingConstraints,
    missingIndexes,
  };
  if (!groupFilter) {
    lastSchemaValidationReport = report;
  }
  return report;
}

export function getLastSchemaValidationReport(): SchemaValidationReport | null {
  return lastSchemaValidationReport;
}

const TRANSIENT_PG_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now (Neon wakeup)
  '08000', // connection_exception
  '08001', // sqlclient_unable_to_establish_sqlconnection
  '08003', // connection_does_not_exist
  '08004', // sqlserver_rejected_establishment_of_sqlconnection
  '08006', // connection_failure
  '08P01', // protocol_violation
  '53300', // too_many_connections
  '53400', // configuration_limit_exceeded
]);

const SCHEMA_PG_CODES = new Set([
  '42703', // undefined_column
  '42P01', // undefined_table
  '42701', // duplicate_column
  '42601', // syntax_error
  '42804', // datatype_mismatch
  '42883', // undefined_function
  '42P07', // duplicate_table
  '42P10', // invalid_column_reference
  '42809', // wrong_object_type
  '42501', // insufficient_privilege
  '22P02', // invalid_text_representation
]);

export function classifyDatabaseError(err: unknown): ClassifiedDatabaseError {
  const e = (err && typeof err === 'object' ? err : {}) as Record<string, unknown>;
  const pgCode = typeof e.code === 'string' ? e.code : undefined;
  const message =
    err instanceof Error ? err.message : typeof e.message === 'string' ? e.message : String(err ?? 'Unknown database error');
  const table = typeof e.table === 'string' ? e.table : undefined;
  const inferredColMatch = message.match(/column\s+"([^"]+)"\s+(?:of\s+relation\s+"([^"]+)"\s+)?does not exist/i);
  const column = typeof e.column === 'string' ? e.column : inferredColMatch?.[1];
  const inferredTable = table || inferredColMatch?.[2];
  const constraint = typeof e.constraint === 'string' ? e.constraint : undefined;
  const index = typeof e.index === 'string' ? e.index : undefined;
  const step = typeof e.migrationStep === 'string' ? e.migrationStep : undefined;
  const detail = typeof e.detail === 'string' ? e.detail : undefined;
  const hint = typeof e.hint === 'string' ? e.hint : undefined;
  const position = typeof e.position === 'string' ? e.position : undefined;

  const isSchemaCode = Boolean(pgCode && (SCHEMA_PG_CODES.has(pgCode) || pgCode.startsWith('42')));
  const isSchemaMsg = /\bcolumn\b.+\bdoes not exist\b|\brelation\b.+\bdoes not exist\b|\bfunction\b.+\bdoes not exist\b|schema validation failed/i.test(
    message
  );

  if (isSchemaCode || isSchemaMsg) {
    const publicTarget =
      inferredTable && column
        ? `missing column ${inferredTable}.${column}`
        : column
          ? `missing column "${column}"`
          : inferredTable
            ? `table "${inferredTable}"`
            : '';
    return {
      kind: 'schema',
      httpStatus: 500,
      errorCode: 'DATABASE_SCHEMA_ERROR',
      publicMessage: publicTarget
        ? `Database schema incompatibility detected (${publicTarget}). Please contact support or review server logs.`
        : 'Database schema incompatibility detected. Please contact support or review server logs.',
      pgCode,
      table: inferredTable,
      column,
      constraint,
      index,
      step,
      detail,
      hint,
      position,
      message,
    };
  }

  const isConnCode = Boolean(pgCode && TRANSIENT_PG_CODES.has(pgCode));
  const isConnMsg =
    /connection terminated|connection refused|timeout expired|timed out|econnreset|etimedout|socket hang up|neon|endpoint is disabled|cannot connect now|server closed the connection|too many clients|database_url is not configured/i.test(
      message
    );

  if (isConnCode || isConnMsg) {
    return {
      kind: 'connection',
      httpStatus: 503,
      errorCode: 'DATABASE_UNAVAILABLE',
      publicMessage: 'Database temporarily unavailable (Neon wakeup or connection error). Please retry.',
      pgCode,
      table: inferredTable,
      column,
      constraint,
      index,
      step,
      detail,
      hint,
      position,
      message,
    };
  }

  return {
    kind: 'other',
    httpStatus: 500,
    errorCode: 'DATABASE_ERROR',
    publicMessage: 'Database error occurred. Please retry or contact support.',
    pgCode,
    table: inferredTable,
    column,
    constraint,
    index,
    step,
    detail,
    hint,
    position,
    message,
  };
}

export function formatDatabaseErrorSummary(err: unknown): string {
  const info = classifyDatabaseError(err);
  const parts: string[] = [`kind=${info.kind}`];
  if (info.step) parts.push(`step=${info.step}`);
  if (info.pgCode) parts.push(`code=${info.pgCode}`);
  if (info.table) parts.push(`table=${info.table}`);
  if (info.column) parts.push(`column=${info.column}`);
  if (info.constraint) parts.push(`constraint=${info.constraint}`);
  if (info.index) parts.push(`index=${info.index}`);
  if (info.position) parts.push(`position=${info.position}`);
  parts.push(`message="${info.message}"`);
  if (info.detail) parts.push(`detail="${info.detail}"`);
  if (info.hint) parts.push(`hint="${info.hint}"`);
  return parts.join(' ');
}

async function connectWithWakeupRetry(targetPool: Pool, maxAttempts = 3): Promise<PoolClient> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await targetPool.connect();
    } catch (err) {
      lastErr = err;
      const info = classifyDatabaseError(err);
      if (info.kind !== 'connection' || attempt === maxAttempts) {
        throw err;
      }
      const delayMs = attempt * 750;
      console.warn(
        `[DB] Transient connection error during startup (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms: ${formatDatabaseErrorSummary(err)}`
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

async function runSchemaAndSeed(): Promise<void> {
  if (!pool) {
    throw new Error('DATABASE_URL is not configured');
  }

  let currentStep = 'connect';
  let directPool: Pool | null = null;
  if (!usingEmbeddedPglite && directMigrationUrl && isNonLocalDatabase(directMigrationUrl)) {
    directPool = new Pool({
      connectionString: sanitizeConnectionStringForPg(directMigrationUrl),
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 5000,
      max: 1,
    });
  }
  const migrationPool = directPool || pool;
  const client = await connectWithWakeupRetry(migrationPool);
  try {
    currentStep = 'core_tables';
    await client.query(`
      CREATE TABLE IF NOT EXISTS roles (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        country TEXT NOT NULL DEFAULT 'Kenya',
        role TEXT NOT NULL DEFAULT 'user',
        status TEXT NOT NULL DEFAULT 'active',
        email_verified BOOLEAN NOT NULL DEFAULT FALSE,
        email_verification_token TEXT,
        reset_token TEXT,
        preferred_currency TEXT NOT NULL DEFAULT 'USD',
        preferred_language TEXT NOT NULL DEFAULT 'EN',
        display_theme TEXT NOT NULL DEFAULT 'light',
        virtual_workspace_balance DOUBLE PRECISION NOT NULL DEFAULT 10000.00,
        exchange_balances_json TEXT NOT NULL DEFAULT '{"USDT":0,"USDC":0,"BTC":0,"ETH":0,"LTC":0,"DOGE":0,"XRP":0,"SOL":0,"ADA":0,"TRX":0}',
        deriv_nickname TEXT DEFAULT '',
        deriv_client_id TEXT DEFAULT '',
        demo_client_id TEXT DEFAULT '',
        last_login_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS connected_accounts (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        deriv_login_id TEXT NOT NULL,
        deriv_account_id TEXT NOT NULL,
        external_deriv_login_id TEXT DEFAULT '',
        account_type TEXT NOT NULL DEFAULT 'options',
        platform TEXT NOT NULL DEFAULT 'deriv',
        currency TEXT NOT NULL DEFAULT 'USD',
        is_virtual BOOLEAN NOT NULL DEFAULT TRUE,
        balance DOUBLE PRECISION NOT NULL DEFAULT 0,
        last_known_balance DOUBLE PRECISION NOT NULL DEFAULT 0,
        balance_locked_by_admin BOOLEAN NOT NULL DEFAULT FALSE,
        status TEXT NOT NULL DEFAULT 'active',
        scopes TEXT DEFAULT 'trade account_manage',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(user_id, deriv_login_id)
      );

      CREATE TABLE IF NOT EXISTS account_authorizations (
        id SERIAL PRIMARY KEY,
        connected_account_id INTEGER REFERENCES connected_accounts(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        auth_type TEXT NOT NULL DEFAULT 'oauth2',
        encrypted_token TEXT NOT NULL,
        token_iv TEXT NOT NULL,
        token_auth_tag TEXT NOT NULL,
        scopes TEXT DEFAULT 'trade account_manage',
        expires_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS market_instruments (
        symbol TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        category TEXT NOT NULL,
        market TEXT NOT NULL,
        submarket TEXT NOT NULL,
        pip_size DOUBLE PRECISION NOT NULL DEFAULT 0.01,
        min_stake DOUBLE PRECISION NOT NULL DEFAULT 0.35,
        max_stake DOUBLE PRECISION NOT NULL DEFAULT 50000,
        spread DOUBLE PRECISION NOT NULL DEFAULT 0.15,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS market_data_cache (
        symbol TEXT PRIMARY KEY,
        price DOUBLE PRECISION NOT NULL,
        change_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
        high_24h DOUBLE PRECISION NOT NULL DEFAULT 0,
        low_24h DOUBLE PRECISION NOT NULL DEFAULT 0,
        sparkline_json TEXT NOT NULL DEFAULT '[]',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS virtual_orders (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        connected_account_id INTEGER REFERENCES connected_accounts(id) ON DELETE SET NULL,
        deriv_contract_id TEXT,
        execution_mode TEXT NOT NULL DEFAULT 'virtual',
        source TEXT NOT NULL DEFAULT 'manual',
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        contract_type TEXT NOT NULL DEFAULT 'MULTUP',
        lots DOUBLE PRECISION NOT NULL DEFAULT 0.10,
        stake DOUBLE PRECISION NOT NULL DEFAULT 10.00,
        multiplier INTEGER NOT NULL DEFAULT 100,
        entry_price DOUBLE PRECISION NOT NULL,
        current_price DOUBLE PRECISION NOT NULL,
        exit_price DOUBLE PRECISION,
        sl_price DOUBLE PRECISION,
        tp_price DOUBLE PRECISION,
        sl_usd DOUBLE PRECISION,
        tp_usd DOUBLE PRECISION,
        barrier TEXT,
        duration INTEGER DEFAULT 5,
        duration_unit TEXT DEFAULT 't',
        payout DOUBLE PRECISION DEFAULT 0,
        pnl DOUBLE PRECISION NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'OPEN',
        opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        closed_at TIMESTAMPTZ
      );

      CREATE TABLE IF NOT EXISTS bot_strategies (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        slug TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL DEFAULT 'Free Bots',
        symbol TEXT NOT NULL DEFAULT '1HZ100V',
        contract_type TEXT NOT NULL DEFAULT 'DIGITOVER',
        description TEXT NOT NULL,
        win_rate_est DOUBLE PRECISION NOT NULL DEFAULT 72.0,
        rating DOUBLE PRECISION NOT NULL DEFAULT 4.8,
        is_premium BOOLEAN NOT NULL DEFAULT FALSE,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        config_json TEXT NOT NULL,
        xml_template TEXT DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS cashier_transactions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tx_type TEXT NOT NULL,
        method TEXT NOT NULL,
        provider TEXT DEFAULT 'deriv',
        account_from TEXT,
        account_to TEXT,
        amount DOUBLE PRECISION NOT NULL,
        currency TEXT NOT NULL DEFAULT 'USD',
        fee DOUBLE PRECISION NOT NULL DEFAULT 0,
        reference_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'completed',
        metadata_json TEXT DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS mpesa_sms_ledger (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        user_phone TEXT NOT NULL DEFAULT '',
        mpesa_code TEXT NOT NULL DEFAULT '',
        direction TEXT NOT NULL DEFAULT 'in',
        counterparty_name TEXT NOT NULL DEFAULT 'NIZOR LIMITED',
        counterparty_phone TEXT DEFAULT '',
        account_ref TEXT DEFAULT '',
        amount_ksh DOUBLE PRECISION NOT NULL DEFAULT 0,
        fee_ksh DOUBLE PRECISION NOT NULL DEFAULT 0,
        new_balance_ksh DOUBLE PRECISION,
        daily_limit_remaining DOUBLE PRECISION,
        sms_body TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'deriv',
        reference_id TEXT NOT NULL DEFAULT '',
        popup_dismissed BOOLEAN NOT NULL DEFAULT TRUE,
        tx_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS watchlists (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        symbol TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(user_id, symbol)
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'system',
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS email_logs (
        id SERIAL PRIMARY KEY,
        recipient_email TEXT NOT NULL,
        template TEXT NOT NULL,
        subject TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'sent',
        provider_response TEXT DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS application_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS administrator_audit_logs (
        id SERIAL PRIMARY KEY,
        admin_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT,
        details_json TEXT DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS security_logs (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        event_type TEXT NOT NULL,
        ip_address TEXT DEFAULT 'unknown',
        details_json TEXT DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS admin_login_attempts (
        id SERIAL PRIMARY KEY,
        email TEXT NOT NULL,
        ip_address TEXT DEFAULT 'unknown',
        success BOOLEAN NOT NULL DEFAULT FALSE,
        reason TEXT DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS system_error_logs (
        id SERIAL PRIMARY KEY,
        source TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'error',
        message TEXT NOT NULL,
        details_json TEXT DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS risk_settings (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        risk_per_trade_pct DOUBLE PRECISION NOT NULL DEFAULT 2.0,
        daily_loss_limit_usd DOUBLE PRECISION NOT NULL DEFAULT 10.0,
        max_exposure_usd DOUBLE PRECISION NOT NULL DEFAULT 15.0,
        max_consecutive_losses INTEGER NOT NULL DEFAULT 3,
        cooldown_minutes INTEGER NOT NULL DEFAULT 30,
        cooldown_until TIMESTAMPTZ,
        enforce_limits BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS user_strategies (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        strategy_key TEXT NOT NULL,
        name TEXT NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        execution_mode TEXT NOT NULL DEFAULT 'paper',
        symbol TEXT NOT NULL DEFAULT '1HZ100V',
        timeframe TEXT NOT NULL DEFAULT '15m',
        config_json TEXT NOT NULL DEFAULT '{}',
        risk_json TEXT NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(user_id, strategy_key)
      );

      CREATE TABLE IF NOT EXISTS strategy_backtest_runs (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        strategy_key TEXT NOT NULL,
        symbol TEXT NOT NULL,
        granularity INTEGER NOT NULL DEFAULT 900,
        candle_count INTEGER NOT NULL DEFAULT 300,
        spread_cost_pct DOUBLE PRECISION NOT NULL DEFAULT 0.06,
        in_sample_json TEXT NOT NULL DEFAULT '{}',
        out_of_sample_json TEXT NOT NULL DEFAULT '{}',
        full_metrics_json TEXT NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS trading_journal_entries (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        order_id INTEGER REFERENCES virtual_orders(id) ON DELETE SET NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL DEFAULT 'BUY',
        strategy_key TEXT DEFAULT '',
        timeframe TEXT DEFAULT '15m',
        rationale TEXT NOT NULL DEFAULT '',
        emotions TEXT DEFAULT 'Calm & Objective',
        discipline_score INTEGER NOT NULL DEFAULT 8,
        lessons TEXT DEFAULT '',
        image_url TEXT DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS smart_alerts (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        symbol TEXT NOT NULL,
        alert_type TEXT NOT NULL DEFAULT 'price_above',
        condition_json TEXT NOT NULL DEFAULT '{}',
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        triggered_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS user_workspace_preferences (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        layout_json TEXT NOT NULL DEFAULT '{}',
        chart_drawings_json TEXT NOT NULL DEFAULT '{}',
        chart_indicators_json TEXT NOT NULL DEFAULT '{}',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS admin_roles (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        slug TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        is_system BOOLEAN NOT NULL DEFAULT FALSE,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS permissions (
        id SERIAL PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        module TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS role_permissions (
        id SERIAL PRIMARY KEY,
        role_id INTEGER NOT NULL REFERENCES admin_roles(id) ON DELETE CASCADE,
        permission_key TEXT NOT NULL REFERENCES permissions(key) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(role_id, permission_key)
      );

      CREATE TABLE IF NOT EXISTS registered_devices (
        id SERIAL PRIMARY KEY,
        device_uid TEXT NOT NULL UNIQUE,
        device_name TEXT NOT NULL,
        device_type TEXT NOT NULL DEFAULT 'browser',
        platform TEXT NOT NULL DEFAULT 'web',
        credential_hash TEXT,
        enrollment_token_hash TEXT,
        enrollment_expires_at TIMESTAMPTZ,
        verification_status TEXT NOT NULL DEFAULT 'pending_enrollment',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        owner_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        registered_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        enrolled_at TIMESTAMPTZ,
        last_seen_at TIMESTAMPTZ,
        last_ip TEXT NOT NULL DEFAULT '',
        user_agent_hint TEXT NOT NULL DEFAULT '',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        revoked_at TIMESTAMPTZ,
        revoked_reason TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS administrators (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        admin_role_id INTEGER REFERENCES admin_roles(id) ON DELETE SET NULL,
        username TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        client_scope_mode TEXT NOT NULL DEFAULT 'device_and_direct',
        notes TEXT NOT NULL DEFAULT '',
        created_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS admin_devices (
        id SERIAL PRIMARY KEY,
        admin_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id INTEGER NOT NULL REFERENCES registered_devices(id) ON DELETE CASCADE,
        assigned_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked_at TIMESTAMPTZ,
        UNIQUE(admin_user_id, device_id)
      );

      CREATE TABLE IF NOT EXISTS client_device_assignments (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id INTEGER NOT NULL REFERENCES registered_devices(id) ON DELETE CASCADE,
        assigned_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        assignment_source TEXT NOT NULL DEFAULT 'super_admin',
        verification_status TEXT NOT NULL DEFAULT 'verified',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked_at TIMESTAMPTZ,
        UNIQUE(user_id, device_id)
      );

      CREATE TABLE IF NOT EXISTS client_admin_assignments (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        admin_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id INTEGER REFERENCES registered_devices(id) ON DELETE SET NULL,
        assigned_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        verification_status TEXT NOT NULL DEFAULT 'verified',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked_at TIMESTAMPTZ,
        UNIQUE(user_id, admin_user_id)
      );

      CREATE TABLE IF NOT EXISTS admin_sessions (
        id SERIAL PRIMARY KEY,
        session_jti TEXT NOT NULL UNIQUE,
        admin_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id INTEGER REFERENCES registered_devices(id) ON DELETE SET NULL,
        ip_address TEXT NOT NULL DEFAULT 'unknown',
        user_agent TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        revoked_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        revoke_reason TEXT NOT NULL DEFAULT '',
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS device_activity_logs (
        id SERIAL PRIMARY KEY,
        device_id INTEGER REFERENCES registered_devices(id) ON DELETE SET NULL,
        admin_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        actor_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        event_type TEXT NOT NULL,
        ip_address TEXT NOT NULL DEFAULT 'unknown',
        user_agent TEXT NOT NULL DEFAULT '',
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS quantum_predictions (
        prediction_id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_email TEXT NOT NULL DEFAULT '',
        instrument TEXT NOT NULL,
        contract_type TEXT NOT NULL,
        predicted_condition TEXT NOT NULL,
        barrier TEXT NOT NULL DEFAULT '',
        duration INTEGER NOT NULL DEFAULT 1,
        duration_unit TEXT NOT NULL DEFAULT 't',
        stake DOUBLE PRECISION NOT NULL DEFAULT 1.0,
        probability DOUBLE PRECISION NOT NULL DEFAULT 0,
        loss_risk_score DOUBLE PRECISION NOT NULL DEFAULT 0,
        spot_price DOUBLE PRECISION NOT NULL DEFAULT 0,
        generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        validity_status TEXT NOT NULL DEFAULT 'VALID',
        executed_count INTEGER NOT NULL DEFAULT 0,
        signature_hmac TEXT NOT NULL,
        rationale TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_quantum_predictions_user_time
        ON quantum_predictions (user_id, generated_at DESC);

      CREATE TABLE IF NOT EXISTS email_verification_codes (
        id SERIAL PRIMARY KEY,
        email TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'signup',
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at TIMESTAMPTZ NOT NULL,
        verified_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_email_verif_codes_lookup
        ON email_verification_codes (email, purpose, created_at DESC);

      CREATE TABLE IF NOT EXISTS quantum_device_assignments (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id INTEGER NOT NULL REFERENCES registered_devices(id) ON DELETE CASCADE,
        assigned_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked_at TIMESTAMPTZ,
        UNIQUE(user_id, device_id)
      );

      CREATE TABLE IF NOT EXISTS quantum_sessions (
        id SERIAL PRIMARY KEY,
        session_jti TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id INTEGER REFERENCES registered_devices(id) ON DELETE SET NULL,
        ip_address TEXT NOT NULL DEFAULT 'unknown',
        user_agent TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        revoked_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        revoke_reason TEXT NOT NULL DEFAULT '',
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS quantum_login_attempts (
        id SERIAL PRIMARY KEY,
        email TEXT NOT NULL,
        ip_address TEXT NOT NULL,
        success BOOLEAN NOT NULL DEFAULT FALSE,
        reason TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Idempotent column migrations for pre-existing tables
    currentStep = 'core_column_migrations';
    await client.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ;
      ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
      ALTER TABLE cashier_transactions ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE email_logs ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE smart_alerts ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE smart_alerts ADD COLUMN IF NOT EXISTS triggered_at TIMESTAMPTZ;
      ALTER TABLE administrators ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;
      ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
      ALTER TABLE quantum_sessions ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE quantum_sessions ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;
      ALTER TABLE quantum_sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

      -- Safely backfill NULL/blank statuses from existing authoritative records without overwriting restrictions
      UPDATE users SET status = CASE WHEN deactivated_at IS NOT NULL THEN 'deactivated' ELSE 'active' END
        WHERE status IS NULL OR BTRIM(status) = '';
      UPDATE connected_accounts SET status = 'active'
        WHERE status IS NULL OR BTRIM(status) = '';
      UPDATE virtual_orders SET status = CASE WHEN closed_at IS NOT NULL THEN 'CLOSED' ELSE 'OPEN' END
        WHERE status IS NULL OR BTRIM(status) = '';
      UPDATE cashier_transactions SET status = 'completed'
        WHERE status IS NULL OR BTRIM(status) = '';
      UPDATE email_logs SET status = 'sent'
        WHERE status IS NULL OR BTRIM(status) = '';
      UPDATE smart_alerts SET status = CASE WHEN triggered_at IS NOT NULL THEN 'triggered' ELSE 'active' END
        WHERE status IS NULL OR BTRIM(status) = '';
      UPDATE administrators a
        SET status = COALESCE(NULLIF(BTRIM(u.status), ''), 'active')
        FROM users u
        WHERE a.user_id = u.id
          AND (a.status IS NULL OR BTRIM(a.status) = '');
      UPDATE administrators SET status = 'active'
        WHERE status IS NULL OR BTRIM(status) = '';
      UPDATE admin_sessions SET status = CASE
        WHEN revoked_at IS NOT NULL THEN 'revoked'
        WHEN expires_at IS NOT NULL AND expires_at < NOW() THEN 'expired'
        ELSE 'active'
      END WHERE status IS NULL OR BTRIM(status) = '';
      UPDATE quantum_sessions SET status = CASE
        WHEN revoked_at IS NOT NULL THEN 'revoked'
        WHEN expires_at IS NOT NULL AND expires_at < NOW() THEN 'expired'
        ELSE 'active'
      END WHERE status IS NULL OR BTRIM(status) = '';

      ALTER TABLE users ALTER COLUMN status SET DEFAULT 'active';
      ALTER TABLE users ALTER COLUMN status SET NOT NULL;
      ALTER TABLE connected_accounts ALTER COLUMN status SET DEFAULT 'active';
      ALTER TABLE connected_accounts ALTER COLUMN status SET NOT NULL;
      ALTER TABLE virtual_orders ALTER COLUMN status SET DEFAULT 'OPEN';
      ALTER TABLE virtual_orders ALTER COLUMN status SET NOT NULL;
      ALTER TABLE cashier_transactions ALTER COLUMN status SET DEFAULT 'completed';
      ALTER TABLE cashier_transactions ALTER COLUMN status SET NOT NULL;
      ALTER TABLE email_logs ALTER COLUMN status SET DEFAULT 'sent';
      ALTER TABLE email_logs ALTER COLUMN status SET NOT NULL;
      ALTER TABLE smart_alerts ALTER COLUMN status SET DEFAULT 'active';
      ALTER TABLE smart_alerts ALTER COLUMN status SET NOT NULL;
      ALTER TABLE administrators ALTER COLUMN status SET DEFAULT 'active';
      ALTER TABLE administrators ALTER COLUMN status SET NOT NULL;
      ALTER TABLE admin_sessions ALTER COLUMN status SET DEFAULT 'active';
      ALTER TABLE admin_sessions ALTER COLUMN status SET NOT NULL;
      ALTER TABLE quantum_sessions ALTER COLUMN status SET DEFAULT 'active';
      ALTER TABLE quantum_sessions ALTER COLUMN status SET NOT NULL;

      ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS deriv_login_id TEXT;
      ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS deriv_account_id TEXT;
      ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS external_deriv_login_id TEXT DEFAULT '';
      ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS balance_locked_by_admin BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS last_known_balance DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS balance DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS scopes TEXT DEFAULT 'trade account_manage';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS virtual_workspace_balance DOUBLE PRECISION NOT NULL DEFAULT 10000.00;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS exchange_balances_json TEXT NOT NULL DEFAULT '{"USDT":0,"USDC":0,"BTC":0,"ETH":0,"LTC":0,"DOGE":0,"XRP":0,"SOL":0,"ADA":0,"TRX":0}';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS real_wallets_json TEXT NOT NULL DEFAULT '{"main_usd":0,"options":0,"mt5_standard":0,"mt5_gold":0,"exchange_usdt":0}';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS demo_wallets_json TEXT NOT NULL DEFAULT '{"main_usd":10000,"options":0,"mt5_standard":0,"mt5_gold":0,"exchange_usdt":0}';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS real_exchange_balances_json TEXT NOT NULL DEFAULT '{"USDT":0,"USDC":0,"BTC":0,"ETH":0,"LTC":0,"DOGE":0,"XRP":0,"SOL":0,"ADA":0,"TRX":0}';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS deriv_nickname TEXT DEFAULT '';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS deriv_client_id TEXT DEFAULT '';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS demo_client_id TEXT DEFAULT '';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
      UPDATE users SET last_login_at = COALESCE(last_login_at, updated_at, created_at, NOW()) WHERE last_login_at IS NULL;
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS strategy_key TEXT DEFAULT '';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS timeframe TEXT DEFAULT '';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS account_mode TEXT DEFAULT 'demo';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS wallet_bucket TEXT NOT NULL DEFAULT 'options';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT '';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS quantum_prediction_id TEXT DEFAULT '';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS original_predicted_digit TEXT DEFAULT '';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS original_contract_type TEXT DEFAULT '';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS actual_settlement_digit TEXT DEFAULT '';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS settlement_status TEXT DEFAULT '';
      ALTER TABLE cashier_transactions ADD COLUMN IF NOT EXISTS account_mode TEXT NOT NULL DEFAULT 'demo';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS trading_suspended BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
      ALTER TABLE administrator_audit_logs ADD COLUMN IF NOT EXISTS previous_value TEXT DEFAULT '';
      ALTER TABLE administrator_audit_logs ADD COLUMN IF NOT EXISTS new_value TEXT DEFAULT '';
      ALTER TABLE administrator_audit_logs ADD COLUMN IF NOT EXISTS ip_address TEXT DEFAULT 'unknown';
      ALTER TABLE administrator_audit_logs ADD COLUMN IF NOT EXISTS action_result TEXT NOT NULL DEFAULT 'success';
      ALTER TABLE administrator_audit_logs ADD COLUMN IF NOT EXISTS device_id INTEGER REFERENCES registered_devices(id) ON DELETE SET NULL;
      ALTER TABLE administrator_audit_logs ADD COLUMN IF NOT EXISTS session_jti TEXT DEFAULT '';
      ALTER TABLE administrator_audit_logs ADD COLUMN IF NOT EXISTS actor_role TEXT DEFAULT '';

      ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_role_id INTEGER REFERENCES admin_roles(id) ON DELETE SET NULL;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS originating_device_id INTEGER REFERENCES registered_devices(id) ON DELETE SET NULL;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS assigned_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS created_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS ownership_verification_status TEXT NOT NULL DEFAULT 'verified';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS poi_status TEXT NOT NULL DEFAULT 'verified';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS poa_status TEXT NOT NULL DEFAULT 'verified';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_verification_status TEXT NOT NULL DEFAULT 'verified';
      ALTER TABLE users ALTER COLUMN ownership_verification_status SET DEFAULT 'verified';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by_code TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_fee_paid DOUBLE PRECISION NOT NULL DEFAULT 0.00;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS quantum_fee_paid DOUBLE PRECISION NOT NULL DEFAULT 0.00;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS quantum_suspended BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS quantum_status TEXT NOT NULL DEFAULT 'active';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS access_tradederiv BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS access_quantum BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS access_metat5 BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS user_origin TEXT NOT NULL DEFAULT 'tradederiv';
      UPDATE users SET user_origin = 'tradederiv' WHERE user_origin IS NULL OR TRIM(user_origin) = '';
      CREATE INDEX IF NOT EXISTS idx_users_user_origin ON users (user_origin);
      ALTER TABLE quantum_predictions ADD COLUMN IF NOT EXISTS user_email TEXT NOT NULL DEFAULT '';
      UPDATE quantum_predictions qp
      SET user_email = LOWER(u.email)
      FROM users u
      WHERE qp.user_id = u.id AND (qp.user_email IS NULL OR qp.user_email = '');
      CREATE INDEX IF NOT EXISTS idx_quantum_predictions_email_active
        ON quantum_predictions (LOWER(user_email), validity_status, generated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_quantum_predictions_valid_only
        ON quantum_predictions (user_id, generated_at DESC)
        WHERE validity_status = 'VALID';
      CREATE INDEX IF NOT EXISTS idx_virtual_orders_bot_open
        ON virtual_orders (user_id, account_mode, source, status)
        WHERE status = 'OPEN';
      CREATE INDEX IF NOT EXISTS idx_virtual_orders_status_mtm
        ON virtual_orders (status, contract_type)
        WHERE status = 'OPEN';

      -- Migration 003: Multi-user Quantum Analyser sessions, DBOT settings, execution runs, stake progression
      CREATE TABLE IF NOT EXISTS analysis_sessions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        symbol TEXT NOT NULL,
        contract_type TEXT NOT NULL DEFAULT 'DIGITMATCH',
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        source_tick_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        active_prediction_id TEXT DEFAULT '',
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        stopped_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE analysis_sessions ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE analysis_sessions ADD COLUMN IF NOT EXISTS stopped_at TIMESTAMPTZ;
      UPDATE analysis_sessions SET status = CASE WHEN stopped_at IS NOT NULL THEN 'STOPPED' ELSE 'ACTIVE' END
        WHERE status IS NULL OR BTRIM(status) = '';
      ALTER TABLE analysis_sessions ALTER COLUMN status SET DEFAULT 'ACTIVE';
      ALTER TABLE analysis_sessions ALTER COLUMN status SET NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_analysis_sessions_user_status
        ON analysis_sessions (user_id, status, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_analysis_sessions_active_only
        ON analysis_sessions (user_id)
        WHERE status = 'ACTIVE';

      ALTER TABLE quantum_predictions ADD COLUMN IF NOT EXISTS predicted_digit TEXT NOT NULL DEFAULT '';
      ALTER TABLE quantum_predictions ADD COLUMN IF NOT EXISTS target_digit TEXT NOT NULL DEFAULT '';
      ALTER TABLE quantum_predictions ADD COLUMN IF NOT EXISTS source_tick_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW();
      ALTER TABLE quantum_predictions ADD COLUMN IF NOT EXISTS stopped_at TIMESTAMPTZ;
      ALTER TABLE quantum_predictions ADD COLUMN IF NOT EXISTS session_id INTEGER;

      UPDATE quantum_predictions
      SET predicted_digit = COALESCE(NULLIF(predicted_digit, ''), barrier, ''),
          source_tick_timestamp = COALESCE(source_tick_timestamp, generated_at, NOW())
      WHERE predicted_digit = '' OR source_tick_timestamp IS NULL;

      CREATE TABLE IF NOT EXISTS quantum_prediction_events (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        prediction_id TEXT NOT NULL DEFAULT '',
        event_type TEXT NOT NULL,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_quantum_prediction_events_user_time
        ON quantum_prediction_events (user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS user_dbot_settings (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        instrument TEXT NOT NULL DEFAULT '1HZ100V',
        contract_type TEXT NOT NULL DEFAULT 'DIGITMATCH',
        target_digit TEXT NOT NULL DEFAULT '0',
        stake_amount DOUBLE PRECISION NOT NULL DEFAULT 1.0,
        duration INTEGER NOT NULL DEFAULT 1,
        duration_unit TEXT NOT NULL DEFAULT 't',
        take_profit DOUBLE PRECISION NOT NULL DEFAULT 10.0,
        stop_loss DOUBLE PRECISION NOT NULL DEFAULT 5.0,
        max_stake DOUBLE PRECISION NOT NULL DEFAULT 5.0,
        max_trades INTEGER NOT NULL DEFAULT 3 CHECK (max_trades >= 1 AND max_trades <= 3),
        auto_trade BOOLEAN NOT NULL DEFAULT FALSE,
        demo_net_profit_pct DOUBLE PRECISION NOT NULL DEFAULT 90.0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS bot_execution_runs (
        run_id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account_mode TEXT NOT NULL DEFAULT 'demo',
        execution_mode TEXT NOT NULL DEFAULT 'virtual',
        symbol TEXT NOT NULL,
        contract_type TEXT NOT NULL DEFAULT 'DIGITMATCH',
        target_digit TEXT NOT NULL DEFAULT '',
        prediction_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'RUNNING',
        completed_trade_count INTEGER NOT NULL DEFAULT 0,
        failed_trade_count INTEGER NOT NULL DEFAULT 0,
        max_trades INTEGER NOT NULL DEFAULT 3 CHECK (max_trades >= 1 AND max_trades <= 3),
        pending_order_id INTEGER,
        initial_stake DOUBLE PRECISION NOT NULL DEFAULT 1.0,
        current_stake DOUBLE PRECISION NOT NULL DEFAULT 1.0,
        max_stake DOUBLE PRECISION NOT NULL DEFAULT 5.0,
        progression_active BOOLEAN NOT NULL DEFAULT FALSE,
        progression_trades_remaining INTEGER NOT NULL DEFAULT 0,
        last_outcome TEXT NOT NULL DEFAULT '',
        stop_reason TEXT NOT NULL DEFAULT '',
        last_settled_at TIMESTAMPTZ,
        next_trade_eligible_at TIMESTAMPTZ,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE bot_execution_runs ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE bot_execution_runs ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
      ALTER TABLE bot_execution_runs ADD COLUMN IF NOT EXISTS stop_reason TEXT NOT NULL DEFAULT '';
      UPDATE bot_execution_runs SET status = CASE
        WHEN completed_at IS NOT NULL THEN 'COMPLETED'
        WHEN COALESCE(BTRIM(stop_reason), '') <> '' THEN 'STOPPED'
        ELSE 'RUNNING'
      END WHERE status IS NULL OR BTRIM(status) = '';
      ALTER TABLE bot_execution_runs ALTER COLUMN status SET DEFAULT 'RUNNING';
      ALTER TABLE bot_execution_runs ALTER COLUMN status SET NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_bot_execution_runs_user_status
        ON bot_execution_runs (user_id, status, started_at DESC);

      DO $$
      DECLARE r RECORD;
      BEGIN
        FOR r IN
          SELECT conrelid::regclass::text AS tbl, conname
          FROM pg_constraint
          WHERE contype = 'c'
            AND conrelid IN ('user_dbot_settings'::regclass, 'bot_execution_runs'::regclass)
            AND pg_get_constraintdef(oid) ILIKE '%max_trades%'
        LOOP
          EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', r.tbl, r.conname);
        END LOOP;
      END $$;
      UPDATE user_dbot_settings SET max_trades = 3 WHERE max_trades > 3;
      UPDATE bot_execution_runs SET max_trades = 3 WHERE max_trades > 3;
      ALTER TABLE user_dbot_settings ALTER COLUMN max_trades SET DEFAULT 3;
      ALTER TABLE bot_execution_runs ALTER COLUMN max_trades SET DEFAULT 3;
      ALTER TABLE user_dbot_settings ADD CONSTRAINT user_dbot_settings_max_trades_check CHECK (max_trades >= 1 AND max_trades <= 3);
      ALTER TABLE bot_execution_runs ADD CONSTRAINT bot_execution_runs_max_trades_check CHECK (max_trades >= 1 AND max_trades <= 3);

      CREATE TABLE IF NOT EXISTS stake_progression_logs (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        order_id INTEGER,
        previous_stake DOUBLE PRECISION NOT NULL,
        next_stake DOUBLE PRECISION NOT NULL,
        delta DOUBLE PRECISION NOT NULL,
        reason TEXT NOT NULL,
        trades_remaining INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_stake_progression_logs_user_run
        ON stake_progression_logs (user_id, run_id, created_at DESC);

      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS target_digit TEXT DEFAULT '';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS run_id TEXT DEFAULT '';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT DEFAULT '';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS net_profit DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS gross_payout DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS is_demo_simulated BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS result_visible_until TIMESTAMPTZ;
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS execution_error TEXT DEFAULT '';
      ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS demo_force_outcome TEXT NOT NULL DEFAULT '';

      CREATE UNIQUE INDEX IF NOT EXISTS idx_virtual_orders_idempotency
        ON virtual_orders (user_id, idempotency_key)
        WHERE idempotency_key <> '';
      CREATE INDEX IF NOT EXISTS idx_virtual_orders_run_id
        ON virtual_orders (user_id, run_id, id DESC)
        WHERE run_id <> '';
    `);

    // Backfill separated main_usd / options keys on existing users without overwriting existing wallet buckets
    await client.query(`
      UPDATE users
      SET real_wallets_json = (
        jsonb_build_object('main_usd', 0, 'options', 0, 'mt5_standard', 0, 'mt5_gold', 0, 'exchange_usdt', 0) || COALESCE(NULLIF(real_wallets_json, '')::jsonb, '{}'::jsonb)
      )::text
      WHERE real_wallets_json IS NULL OR real_wallets_json = '' OR NOT (real_wallets_json::jsonb ? 'main_usd');

      UPDATE users
      SET demo_wallets_json = (
        jsonb_build_object('main_usd', COALESCE(virtual_workspace_balance, 10000.00), 'options', 0, 'mt5_standard', 0, 'mt5_gold', 0, 'exchange_usdt', 0) || COALESCE(NULLIF(demo_wallets_json, '')::jsonb, '{}'::jsonb)
      )::text
      WHERE demo_wallets_json IS NULL OR demo_wallets_json = '' OR NOT (demo_wallets_json::jsonb ? 'main_usd') OR NOT (demo_wallets_json::jsonb ? 'options');
    `);

    // Auto-heal misclassified DOT.../VR... demo Deriv accounts from earlier OAuth saves
    await client.query(`
      UPDATE connected_accounts
      SET is_virtual = TRUE,
          account_type = CASE WHEN account_type = 'Real Options' THEN 'Demo Options' ELSE account_type END,
          updated_at = NOW()
      WHERE is_virtual = FALSE
        AND (
          UPPER(COALESCE(deriv_login_id, '')) LIKE 'DOT%'
          OR UPPER(COALESCE(deriv_login_id, '')) LIKE 'VR%'
          OR LOWER(COALESCE(account_type, '')) LIKE '%demo%'
        );
    `);

    await client.query(`
      UPDATE connected_accounts
      SET deriv_login_id = deriv_account_id
      WHERE deriv_login_id IS NULL AND deriv_account_id IS NOT NULL;

      UPDATE connected_accounts
      SET deriv_account_id = deriv_login_id
      WHERE deriv_account_id IS NULL AND deriv_login_id IS NOT NULL;
    `);

    await backfillAllClientAndAccountIds(client);

    currentStep = 'indexes_and_risk_defaults';
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_connected_accounts_user_login
      ON connected_accounts (user_id, deriv_login_id);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_deriv_client_id_uidx
      ON users (deriv_client_id) WHERE deriv_client_id <> '';

      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_demo_client_id_uidx
      ON users (demo_client_id) WHERE demo_client_id <> '';

      CREATE INDEX IF NOT EXISTS idx_virtual_orders_user_status ON virtual_orders (user_id, status, opened_at DESC);
      CREATE INDEX IF NOT EXISTS idx_virtual_orders_open_mtm ON virtual_orders (symbol, id) WHERE status = 'OPEN';
      CREATE INDEX IF NOT EXISTS idx_smart_alerts_user_status ON smart_alerts (user_id, status);
      CREATE INDEX IF NOT EXISTS idx_smart_alerts_active_symbol ON smart_alerts (symbol, id) WHERE status = 'active';
      CREATE INDEX IF NOT EXISTS idx_admin_login_attempts_email_time ON admin_login_attempts (email, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_journal_user_time ON trading_journal_entries (user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_cashier_tx_user_time ON cashier_transactions (user_id, created_at DESC);
      ALTER TABLE mpesa_sms_ledger ADD COLUMN IF NOT EXISTS popup_dismissed BOOLEAN NOT NULL DEFAULT TRUE;
      CREATE INDEX IF NOT EXISTS idx_mpesa_sms_user_time ON mpesa_sms_ledger (user_id, tx_timestamp DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_mpesa_sms_phone_time ON mpesa_sms_ledger (user_phone, tx_timestamp DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_mpesa_sms_popup_pending ON mpesa_sms_ledger (user_id, created_at ASC) WHERE popup_dismissed = FALSE;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_mpesa_sms_user_ref_uidx ON mpesa_sms_ledger (COALESCE(user_id, 0), user_phone, reference_id) WHERE reference_id <> '';
      CREATE INDEX IF NOT EXISTS idx_audit_logs_time ON administrator_audit_logs (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_security_logs_time ON security_logs (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_system_error_logs_time ON system_error_logs (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_email_logs_time ON email_logs (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_admin_login_attempts_time ON admin_login_attempts (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_stake_progression_logs_time ON stake_progression_logs (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_quantum_prediction_events_time ON quantum_prediction_events (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_users_ownership_scope ON users (assigned_admin_id, originating_device_id) WHERE role NOT IN ('owner', 'admin');
      CREATE INDEX IF NOT EXISTS idx_admin_devices_active ON admin_devices (admin_user_id, device_id) WHERE is_active = TRUE AND revoked_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_client_device_active ON client_device_assignments (device_id, user_id) WHERE is_active = TRUE AND revoked_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_client_admin_active ON client_admin_assignments (admin_user_id, user_id) WHERE is_active = TRUE AND revoked_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_admin_sessions_jti ON admin_sessions (session_jti) WHERE revoked_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin ON admin_sessions (admin_user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_device_activity_device ON device_activity_logs (device_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_device_activity_time ON device_activity_logs (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_registered_devices_uid ON registered_devices (device_uid) WHERE is_active = TRUE;
      CREATE INDEX IF NOT EXISTS idx_quantum_device_assign_active ON quantum_device_assignments (user_id, device_id) WHERE is_active = TRUE AND revoked_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_quantum_sessions_jti ON quantum_sessions (session_jti) WHERE revoked_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_quantum_sessions_user ON quantum_sessions (user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_quantum_login_attempts_lookup ON quantum_login_attempts (email, ip_address, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_quantum_login_attempts_time ON quantum_login_attempts (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_users_quantum_status ON users (quantum_status) WHERE quantum_status <> 'active';

      ALTER TABLE risk_settings ALTER COLUMN risk_per_trade_pct SET DEFAULT 2.0;
      ALTER TABLE risk_settings ALTER COLUMN daily_loss_limit_usd SET DEFAULT 10.0;
      ALTER TABLE risk_settings ALTER COLUMN max_exposure_usd SET DEFAULT 15.0;
      ALTER TABLE risk_settings ALTER COLUMN max_consecutive_losses SET DEFAULT 3;

      UPDATE risk_settings
      SET risk_per_trade_pct = 2.0,
          daily_loss_limit_usd = 10.0,
          max_exposure_usd = 15.0,
          max_consecutive_losses = 3,
          updated_at = NOW()
      WHERE risk_per_trade_pct = 1.5
        AND daily_loss_limit_usd = 150.0
        AND max_exposure_usd = 500.0
        AND max_consecutive_losses = 4;
    `);

    // One-time durable fresh-start wipe: runs strictly ONCE and NEVER wipes a database with existing users.
    const FRESH_WIPE_FLAG_KEY = 'fresh_start_wipe_2026_12_02_v1';
    const wipeCheck = await client.query<{ key: string }>(
      'SELECT key FROM application_settings WHERE key = $1 LIMIT 1',
      [FRESH_WIPE_FLAG_KEY]
    );
    if (wipeCheck.rows.length === 0) {
      await client.query('BEGIN');
      try {
        const existingUsersRes = await client.query<{ c: number }>('SELECT COUNT(*)::int AS c FROM users');
        const hasExistingUsers = Number(existingUsersRes.rows[0]?.c || 0) > 0;
        const claim = await client.query<{ key: string }>(
          `INSERT INTO application_settings (key, value_json, updated_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (key) DO NOTHING
           RETURNING key`,
          [
            FRESH_WIPE_FLAG_KEY,
            JSON.stringify({
              completedAt: new Date().toISOString(),
              version: 1,
              mode: hasExistingUsers ? 'skipped_existing_users_preserved' : 'one_time_deploy_wipe',
            }),
          ]
        );
        if (claim.rows.length > 0 && !hasExistingUsers) {
          await executeFreshStartDataWipe(client);
        }
        await client.query('COMMIT');
      } catch (wipeErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw wipeErr;
      }
    }

    // One-time durable session revocation so all existing user/admin/quantum sessions start afresh
    currentStep = 'session_revocation_flag';
    const SESSION_REVOKE_FLAG_KEY = 'fresh_session_revoke_quantum_auth_v1';
    const revokeFlagCheck = await client.query<{ key: string }>(
      'SELECT key FROM application_settings WHERE key = $1 LIMIT 1',
      [SESSION_REVOKE_FLAG_KEY]
    );
    if (revokeFlagCheck.rows.length === 0) {
      const cutoffEpoch = Math.floor(Date.now() / 1000);
      await client.query('BEGIN');
      try {
        const claim = await client.query<{ key: string }>(
          `INSERT INTO application_settings (key, value_json, updated_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (key) DO NOTHING
           RETURNING key`,
          [
            SESSION_REVOKE_FLAG_KEY,
            JSON.stringify({ completedAt: new Date().toISOString(), cutoffEpoch }),
          ]
        );
        if (claim.rows.length > 0) {
          await client.query(
            `INSERT INTO application_settings (key, value_json, updated_at)
             VALUES ('auth_sessions_revoked_before', $1, NOW())
             ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
            [JSON.stringify({ epoch: cutoffEpoch, reason: 'quantum_security_upgrade_reset' })]
          );
          await client.query(
            `UPDATE admin_sessions
             SET status = 'revoked', revoked_at = NOW(), revoke_reason = 'quantum_security_upgrade_reset'
             WHERE revoked_at IS NULL`
          );
          await client.query(
            `UPDATE quantum_sessions
             SET status = 'revoked', revoked_at = NOW(), revoke_reason = 'quantum_security_upgrade_reset'
             WHERE revoked_at IS NULL`
          );
        }
        await client.query('COMMIT');
      } catch (revErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw revErr;
      }
    }

    // Seed roles
    await client.query(
      `INSERT INTO roles (name, description) VALUES
        ('user', 'Standard trader account'),
        ('admin', 'Platform administrator'),
        ('owner', 'Platform owner with MIS & commission access')
       ON CONFLICT (name) DO NOTHING`
    );

    // Seed granular RBAC permissions catalog & default admin roles
    const permissionCatalog: Array<[string, string, string, string]> = [
      ['dashboard.view', 'Dashboard', 'View MIS Dashboard', 'Access scoped KPIs and cluster overview'],
      ['users.view', 'Users', 'View Users', 'View trader records within authorized scope'],
      ['users.create', 'Users', 'Create Users', 'Create new trader accounts bound to verified scope'],
      ['users.edit', 'Users', 'Edit Users & Balances', 'Edit scoped trader profiles, statuses, and balances'],
      ['users.delete', 'Users', 'Delete Users', 'Delete trader accounts within authorized scope'],
      ['users.search', 'Users', 'Search & Filter Users', 'Search and filter scoped trader listings'],
      ['users.export', 'Users', 'Export Users', 'Export scoped trader records to CSV/JSON'],
      ['clients.view', 'Clients', 'View Connected Clients', 'View connected Deriv accounts and client ownership info'],
      ['clients.manage', 'Clients', 'Manage Connected Clients', 'Manage client Deriv connections, freezes, and balances within scope'],
      ['devices.view', 'Devices', 'View Assigned Devices', 'View assigned devices and access history'],
      ['devices.manage', 'Devices', 'Manage Devices', 'Register, verify, assign, reassign, and revoke devices'],
      ['transactions.view', 'Cashier', 'View Cashier Logs', 'View cashier and adjustment ledger within scope'],
      ['reports.view', 'Reports', 'View Orders & Commissions', 'View scoped orders oversight and performance analytics'],
      ['reports.export', 'Reports', 'Export Trade Reports', 'Export scoped order and transaction reports'],
      ['strategies.manage', 'Trading', 'Manage Bot Strategies', 'Create, update, and remove automated bot strategies'],
      ['markets.manage', 'Trading', 'Manage Instruments & Pricing', 'Update market instrument spreads, stake limits, and spot overrides'],
      ['engine.manage', 'Trading', 'Manage Trading Engine', 'Configure execution engine win-rate and settlement policies'],
      ['settings.manage', 'Settings', 'Manage Branding & Announcements', 'Edit branding, ticker, announcements, and platform parameters'],
      ['audit_logs.view', 'Security', 'View Audit Logs', 'View administrator and security audit logs'],
      ['admins.manage', 'Administration', 'Manage Administrators', 'Create, edit, suspend, and delete delegated administrators'],
      ['roles.manage', 'Administration', 'Manage RBAC Roles', 'Create custom RBAC roles and assign granular permissions'],
    ];

    for (const [key, mod, label, desc] of permissionCatalog) {
      await client.query(
        `INSERT INTO permissions (key, module, label, description)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (key) DO UPDATE SET module = EXCLUDED.module, label = EXCLUDED.label, description = EXCLUDED.description`,
        [key, mod, label, desc]
      );
    }

    const defaultAdminRoles: Array<{
      name: string;
      slug: string;
      description: string;
      isSystem: boolean;
      perms: string[];
    }> = [
      {
        name: 'Super Admin',
        slug: 'super_admin',
        description: 'Unrestricted platform owner with full system, RBAC, device, and ownership authority',
        isSystem: true,
        perms: permissionCatalog.map((p) => p[0]),
      },
      {
        name: 'Delegated Operations Admin',
        slug: 'delegated_operator',
        description: 'Standard delegated administrator scoped strictly to assigned devices and clients',
        isSystem: false,
        perms: [
          'dashboard.view',
          'users.view',
          'users.create',
          'users.edit',
          'users.delete',
          'users.search',
          'users.export',
          'clients.view',
          'clients.manage',
          'devices.view',
          'transactions.view',
          'reports.view',
          'reports.export',
        ],
      },
      {
        name: 'Client Onboarding Specialist',
        slug: 'onboarding_specialist',
        description: 'Onboards and inspects assigned clients without deletion or financial mutation privileges',
        isSystem: false,
        perms: ['dashboard.view', 'users.view', 'users.create', 'users.search', 'clients.view', 'devices.view'],
      },
      {
        name: 'Scoped Read-Only Auditor',
        slug: 'scoped_auditor',
        description: 'Read-only access to scoped clients, orders, and cashier logs',
        isSystem: false,
        perms: ['dashboard.view', 'users.view', 'users.search', 'clients.view', 'transactions.view', 'reports.view'],
      },
    ];

    for (const r of defaultAdminRoles) {
      const roleRow = await client.query<{ id: number }>(
        `INSERT INTO admin_roles (name, slug, description, is_system, is_active)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description
         RETURNING id`,
        [r.name, r.slug, r.description, r.isSystem]
      );
      const roleId = roleRow.rows[0]?.id;
      if (roleId && r.isSystem) {
        // Super Admin system role always retains all permissions
        for (const pKey of r.perms) {
          await client.query(
            `INSERT INTO role_permissions (role_id, permission_key) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [roleId, pKey]
          );
        }
      } else if (roleId) {
        // Seed default permissions only when newly created role has zero permissions
        const existingPerms = await client.query<{ c: number }>(
          'SELECT COUNT(*)::int as c FROM role_permissions WHERE role_id = $1',
          [roleId]
        );
        if ((existingPerms.rows[0]?.c || 0) === 0) {
          for (const pKey of r.perms) {
            await client.query(
              `INSERT INTO role_permissions (role_id, permission_key) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
              [roleId, pKey]
            );
          }
        }
      }
    }

    // Backward-compatible admin synchronization (never auto-assign historical trader clients to arbitrary delegated admins)
    currentStep = 'admin_role_sync';
    await client.query(`
      ALTER TABLE administrators ADD COLUMN IF NOT EXISTS admin_role_id INTEGER REFERENCES admin_roles(id) ON DELETE SET NULL;
      ALTER TABLE administrators ADD COLUMN IF NOT EXISTS username TEXT NOT NULL DEFAULT '';
      ALTER TABLE administrators ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
      ALTER TABLE administrators ADD COLUMN IF NOT EXISTS client_scope_mode TEXT NOT NULL DEFAULT 'device_and_direct';
      ALTER TABLE administrators ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
      ALTER TABLE administrators ADD COLUMN IF NOT EXISTS created_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
      ALTER TABLE administrators ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

      UPDATE users
      SET admin_role_id = (SELECT id FROM admin_roles WHERE slug = 'super_admin' LIMIT 1)
      WHERE role = 'owner' AND admin_role_id IS NULL;

      UPDATE users
      SET admin_role_id = (SELECT id FROM admin_roles WHERE slug = 'delegated_operator' LIMIT 1)
      WHERE role = 'admin' AND admin_role_id IS NULL;

      INSERT INTO administrators (user_id, admin_role_id, username, status)
      SELECT u.id,
             u.admin_role_id,
             COALESCE(NULLIF(u.deriv_nickname, ''), SPLIT_PART(u.email, '@', 1)),
             u.status
      FROM users u
      WHERE u.role IN ('owner', 'admin')
      ON CONFLICT (user_id) DO UPDATE SET
        admin_role_id = COALESCE(administrators.admin_role_id, EXCLUDED.admin_role_id),
        status = EXCLUDED.status;
    `);

    // Seed curated Deriv instruments only when table is empty
    const instCountRes = await client.query<{ c: number }>('SELECT COUNT(*)::int as c FROM market_instruments');
    if ((instCountRes.rows[0]?.c || 0) === 0) {
      for (const inst of CURATED_DERIV_INSTRUMENTS) {
        await client.query(
          `INSERT INTO market_instruments (symbol, display_name, category, market, submarket, pip_size, spread)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (symbol) DO NOTHING`,
          [inst.symbol, inst.display_name, inst.category, inst.market, inst.submarket, inst.pip_size, inst.spread]
        );

        const spark: number[] = [];
        let p = inst.base_price;
        for (let i = 0; i < 24; i++) {
          const drift = Math.sin(i * 0.7 + inst.symbol.length) * 0.0025 * inst.base_price;
          p = Number((inst.base_price + drift).toFixed(inst.pip_size < 0.001 ? 5 : 2));
          spark.push(p);
        }
        const chg = Number((((spark[spark.length - 1] - spark[0]) / (spark[0] || 1)) * 100).toFixed(2));
        await client.query(
          `INSERT INTO market_data_cache (symbol, price, change_pct, high_24h, low_24h, sparkline_json)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (symbol) DO NOTHING`,
          [inst.symbol, spark[spark.length - 1], chg, Math.max(...spark), Math.min(...spark), JSON.stringify(spark)]
        );
      }
    }

    // Seed bot strategies only when table is empty
    const stratCountRes = await client.query<{ c: number }>('SELECT COUNT(*)::int as c FROM bot_strategies');
    if ((stratCountRes.rows[0]?.c || 0) === 0) {
      for (const s of SEEDED_BOT_STRATEGIES) {
        await client.query(
          `INSERT INTO bot_strategies (name, slug, category, symbol, contract_type, description, win_rate_est, rating, is_premium, config_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (slug) DO NOTHING`,
          [
            s.name,
            s.slug,
            s.category,
            s.symbol,
            s.contract_type,
            s.description,
            s.win_rate_est,
            s.rating,
            Boolean(s.is_premium),
            JSON.stringify(s.config),
          ]
        );
      }
    }

    // Seed default settings
    const defaultSettings: Array<[string, Record<string, unknown>]> = [
      [
        'branding',
        {
          appName: 'DERIV',
          supportEmail: 'support@deriv.com',
          supportPhone: '+254 700 000 000',
          tagline: 'Trading for Anyone Anywhere Anytime',
          heroTitle: 'Trading for',
          heroSubtitle: 'Anyone Anywhere Anytime',
          heroDescription: 'Widest range of products, markets, platforms with 24/7 customer support.',
        },
      ],
      [
        'global',
        {
          kesRate: 130.0,
          tickerText:
            'BTC/USD +2.18% · Volatility 100 (1s) Live · XAU/USD $3,735.00 · Instant M-Pesa & Crypto Cashier · Zero-Delay Deriv Bot Engine Active',
          maintenanceMode: false,
          allowRegistration: true,
          defaultVirtualBalance: 10000.0,
          adminPrivateSlug: config.adminPrivateSlug,
          derivAppId: config.derivAppId,
        },
      ],
      [
        'commissions',
        {
          derivAppId: config.derivAppId,
          markupPercentage: 3.0,
          affiliateLink: 'https://t.deriv.link?t=FSDRTFVTSKPA',
          affiliateCode: 'VNMH2VHBRTFN',
          affiliateToken: 'FSDRTFVTSKPA',
          affiliateTierRate: 30.0,
          hasOwnerToken: false,
        },
      ],
      [
        'trading_engine',
        {
          botWinRatePct: 76,
          analyserWinRatePct: 82,
          accuWinRatePct: 78,
          manualOptionsWinRatePct: 68,
          siteSettlementForLockedReal: true,
          liveMicroTickEnabled: true,
        },
      ],
      [
        'announcements',
        {
          items: [
            {
              id: 'ann-1',
              title: 'New Crash/Boom & 1s Volatility Liquidity',
              message: 'Trade spikes with Rise/Fall, Over/Under, Accumulators, and Multipliers directly on Deriv.',
              severity: 'info',
              createdAt: new Date().toISOString(),
            },
          ],
        },
      ],
    ];

    for (const [key, value] of defaultSettings) {
      await client.query(
        `INSERT INTO application_settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
        [key, JSON.stringify(value)]
      );
    }

    // Populate in-memory settings cache & auto-heal invalid or placeholder '1089' derivAppIds when a real App ID is configured
    const isValidAppId = (v: unknown) =>
      typeof v === 'string' && /^[A-Za-z0-9_-]{2,64}$/.test(v.trim());

    const cachedRows = await client.query<{ key: string; value_json: string }>(
      'SELECT key, value_json FROM application_settings'
    );
    const parsedMap = new Map<string, any>();
    for (const row of cachedRows.rows) {
      try {
        parsedMap.set(row.key, JSON.parse(row.value_json));
      } catch {
        // ignore invalid JSON
      }
    }

    const envAppId = isValidAppId(config.derivAppId) ? String(config.derivAppId).trim() : '1089';
    const globalAppId = isValidAppId(parsedMap.get('global')?.derivAppId)
      ? String(parsedMap.get('global').derivAppId).trim()
      : '';
    const commAppId = isValidAppId(parsedMap.get('commissions')?.derivAppId)
      ? String(parsedMap.get('commissions').derivAppId).trim()
      : '';
    const preferredAppId =
      [commAppId, globalAppId, envAppId].find((id) => isValidAppId(id) && id !== '1089') ||
      [commAppId, globalAppId, envAppId].find(isValidAppId) ||
      '1089';

    for (const [key, parsed] of parsedMap.entries()) {
      if (key === 'branding' && parsed && typeof parsed === 'object') {
        let bChanged = false;
        if (parsed.appName === 'TradeDeriv' || !parsed.appName) {
          parsed.appName = 'DERIV';
          bChanged = true;
        }
        if (parsed.supportEmail === 'support@tradederiv.app' || !parsed.supportEmail) {
          parsed.supportEmail = 'support@deriv.com';
          bChanged = true;
        }
        if (!parsed.heroTitle) {
          parsed.heroTitle = 'Trading for';
          bChanged = true;
        }
        if (!parsed.heroSubtitle) {
          parsed.heroSubtitle = 'Anyone Anywhere Anytime';
          bChanged = true;
        }
        if (!parsed.heroDescription) {
          parsed.heroDescription = 'Widest range of products, markets, platforms with 24/7 customer support.';
          bChanged = true;
        }
        if (bChanged) {
          await client.query(
            'UPDATE application_settings SET value_json = $1, updated_at = NOW() WHERE key = $2',
            [JSON.stringify(parsed), key]
          );
        }
      }
      if ((key === 'global' || key === 'commissions') && parsed && typeof parsed === 'object') {
        let changed = false;
        const currentId = typeof parsed.derivAppId === 'string' ? parsed.derivAppId.trim() : '';
        const shouldHeal =
          !isValidAppId(currentId) || (currentId === '1089' && preferredAppId !== '1089');
        if (shouldHeal) {
          parsed.derivAppId = preferredAppId;
          changed = true;
        }
        if (key === 'commissions') {
          const curLink = typeof parsed.affiliateLink === 'string' ? parsed.affiliateLink.trim() : '';
          if (!curLink || curLink === 'https://track.deriv.com/_tradederiv_ib/') {
            parsed.affiliateLink = 'https://t.deriv.link?t=FSDRTFVTSKPA';
            changed = true;
          }
          if (!parsed.affiliateCode) {
            parsed.affiliateCode = 'VNMH2VHBRTFN';
            changed = true;
          }
          if (!parsed.affiliateToken) {
            parsed.affiliateToken = 'FSDRTFVTSKPA';
            changed = true;
          }
          if (!parsed.affiliateTierRate) {
            parsed.affiliateTierRate = 30.0;
            changed = true;
          }
        }
        if (changed) {
          await client.query(
            'UPDATE application_settings SET value_json = $1, updated_at = NOW() WHERE key = $2',
            [JSON.stringify(parsed), key]
          );
        }
      }
      settingsCache.set(key, parsed);
      settingsCacheAt.set(key, Date.now());
    }

    // Optional env-var Owner bootstrap when ADMIN_EMAIL and ADMIN_PASSWORD are provided
    if (config.adminBootstrapEmail && config.adminBootstrapPassword.length >= 8) {
      const existingOwner = await client.query("SELECT id FROM users WHERE role IN ('admin', 'owner') LIMIT 1");
      if (existingOwner.rows.length === 0) {
        const hash = await hashPasswordArgon2id(config.adminBootstrapPassword);
        const superRoleRes = await client.query<{ id: number }>(
          "SELECT id FROM admin_roles WHERE slug = 'super_admin' LIMIT 1"
        );
        const superRoleId = superRoleRes.rows[0]?.id ?? null;
        const ownerDemoWallets = JSON.stringify({
          main_usd: 10000,
          options: 0,
          mt5_standard: 0,
          mt5_gold: 0,
          exchange_usdt: 0,
        });
        const ownerRealWallets = JSON.stringify({
          main_usd: 0,
          options: 0,
          mt5_standard: 0,
          mt5_gold: 0,
          exchange_usdt: 0,
        });
        const { realClientId: ownerRealClientId, demoClientId: ownerDemoClientId } =
          await generateUniqueUserClientIds(client);
        const inserted = await client.query<{ id: number }>(
          `INSERT INTO users (email, password_hash, full_name, role, admin_role_id, status, email_verified, poi_status, poa_status, profile_verification_status, ownership_verification_status, virtual_workspace_balance, demo_wallets_json, real_wallets_json, deriv_client_id, demo_client_id)
           VALUES ($1, $2, $3, 'owner', $4, 'active', TRUE, 'verified', 'verified', 'verified', 'verified', 10000.00, $5, $6, $7, $8)
           ON CONFLICT (email) DO NOTHING
           RETURNING id`,
          [
            config.adminBootstrapEmail,
            hash,
            config.adminBootstrapFullName || 'Platform Owner',
            superRoleId,
            ownerDemoWallets,
            ownerRealWallets,
            ownerRealClientId,
            ownerDemoClientId,
          ]
        );
        if (inserted.rows[0]?.id) {
          await client.query(
            `INSERT INTO administrators (user_id, admin_role_id, username, status)
             VALUES ($1, $2, $3, 'active')
             ON CONFLICT (user_id) DO NOTHING`,
            [inserted.rows[0].id, superRoleId, config.adminBootstrapEmail.split('@')[0]]
          );
          await client.query(
            `INSERT INTO administrator_audit_logs (admin_user_id, action, target_type, target_id, previous_value, new_value, ip_address, action_result, actor_role, details_json)
             VALUES ($1, 'owner_env_bootstrap', 'users', $2, '', $3, 'system', 'success', 'owner', $4)`,
            [
              inserted.rows[0].id,
              String(inserted.rows[0].id),
              config.adminBootstrapEmail,
              JSON.stringify({ email: config.adminBootstrapEmail, via: 'env_bootstrap' }),
            ]
          );
        }
      }
    }

    // Track applied SQL migrations deterministically inside per-migration transactions
    currentStep = 'schema_migrations_table';
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        checksum TEXT NOT NULL DEFAULT ''
      );
      ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum TEXT NOT NULL DEFAULT '';
    `);

    const applyOrderedMigrations = async (groupFilter?: 'core' | 'broker'): Promise<void> => {
      const migrationsDir = path.resolve(process.cwd(), 'server', 'migrations');
      const entries = groupFilter
        ? ORDERED_MIGRATIONS.filter((m) => m.group === groupFilter)
        : ORDERED_MIGRATIONS;
      for (const entry of entries) {
        currentStep = entry.version;
        const migrationFilePath = path.join(migrationsDir, entry.version);
        if (!fs.existsSync(migrationFilePath)) {
          if (entry.required) {
            throw Object.assign(new Error(`Required migration file missing: ${entry.version}`), {
              migrationStep: entry.version,
            });
          }
          continue;
        }
        const sqlText = fs.readFileSync(migrationFilePath, 'utf8');
        if (!sqlText.trim()) continue;
        const checksum = crypto.createHash('sha256').update(sqlText, 'utf8').digest('hex').slice(0, 16);

        await client.query('BEGIN');
        try {
          await client.query(sqlText);
          await client.query(
            `INSERT INTO schema_migrations (version, checksum, applied_at)
             VALUES ($1, $2, NOW())
             ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum`,
            [entry.version, checksum]
          );
          await client.query('COMMIT');
        } catch (migErr) {
          await client.query('ROLLBACK').catch(() => {});
          if (migErr && typeof migErr === 'object') {
            (migErr as Record<string, unknown>).migrationStep = entry.version;
          }
          throw migErr;
        }
      }
    };

    // Phase 1: Core migrations (001..003 + 006 compatibility repair)
    await applyOrderedMigrations('core');

    // Verify core authentication & account schema right away so broker issues cannot mask/block core auth
    const coreCheck = await validateDatabaseSchema(client, 'core');
    coreSchemaReady = coreCheck.coreOk;
    if (!coreCheck.coreOk) {
      const msg = `Core schema validation failed: ${formatSchemaValidationReport(coreCheck)}`;
      const err = Object.assign(new Error(msg), { migrationStep: 'validate_core_schema' });
      lastCoreSchemaErrorObj = err;
      throw err;
    }
    lastCoreSchemaErrorObj = null;

    // Phase 2: Authoritative METAT5 broker migrations (004..005) — isolated so broker errors never block core auth
    let brokerErrToThrow: unknown = null;
    try {
      await applyOrderedMigrations('broker');
      const fullReport = await validateDatabaseSchema(client);
      brokerSchemaReady = fullReport.brokerOk;
      if (!fullReport.brokerOk) {
        const msg = `Broker schema validation failed: ${formatSchemaValidationReport(fullReport)}`;
        brokerErrToThrow = Object.assign(new Error(msg), { migrationStep: 'validate_broker_schema' });
      } else {
        lastBrokerSchemaErrorObj = null;
        dbMetrics.lastBrokerSchemaError = null;
      }
    } catch (brokerErr) {
      brokerSchemaReady = false;
      brokerErrToThrow = brokerErr;
      lastBrokerSchemaErrorObj = brokerErr;
      dbMetrics.lastBrokerSchemaError = formatDatabaseErrorSummary(brokerErr);
      console.error(
        `[DB] Broker migration/validation failed (core auth remains available): ${dbMetrics.lastBrokerSchemaError}`
      );
    }

    const appliedCountRes = await client.query<{ c: number }>('SELECT COUNT(*)::int AS c FROM schema_migrations');
    dbMetrics.appliedMigrationsCount = Number(appliedCountRes.rows[0]?.c || 0);

    if (brokerErrToThrow) {
      throw brokerErrToThrow;
    }
  } catch (err) {
    if (err && typeof err === 'object' && !(err as Record<string, unknown>).migrationStep) {
      (err as Record<string, unknown>).migrationStep = currentStep;
    }
    console.error(`[DB] Schema initialization failed at step "${currentStep}": ${formatDatabaseErrorSummary(err)}`);
    throw err;
  } finally {
    client.release();
    if (directPool) {
      await directPool.end().catch(() => {});
    }
  }
}

const REQUIRED_MIGRATION_VERSIONS = ORDERED_MIGRATIONS.map((m) => m.version);

async function checkMigrationsAlreadyApplied(groupFilter?: 'core' | 'broker'): Promise<boolean> {
  if (!pool || String(process.env.FORCE_SCHEMA_SYNC || '').toLowerCase() === 'true') {
    return false;
  }
  try {
    const requiredVersions = groupFilter
      ? ORDERED_MIGRATIONS.filter((m) => m.group === groupFilter).map((m) => m.version)
      : REQUIRED_MIGRATION_VERSIONS;
    const res = await pool.query<{ version: string }>(
      'SELECT version FROM schema_migrations WHERE version = ANY($1::text[])',
      [requiredVersions]
    );
    const applied = new Set(res.rows.map((r) => r.version));
    dbMetrics.appliedMigrationsCount = Math.max(dbMetrics.appliedMigrationsCount, res.rows.length);
    if (!requiredVersions.every((v) => applied.has(v))) {
      return false;
    }

    // Never trust schema_migrations blindly: verify live tables, columns, types, constraints, and indexes exist
    const report = await validateDatabaseSchema(pool, groupFilter);
    if (groupFilter === 'core') {
      return report.coreOk;
    }
    if (!report.ok) {
      console.warn(
        `[DB] schema_migrations marked complete, but live schema validation detected drift: ${formatSchemaValidationReport(report)}. Re-running additive compatibility sync.`
      );
    }
    return report.ok;
  } catch {
    return false;
  }
}

export async function ensureCoreDatabaseSchema(): Promise<void> {
  if (!pool) {
    throw new Error('DATABASE_URL is not configured');
  }
  if (coreSchemaReady) {
    return;
  }
  if (lastCoreSchemaErrorObj && Date.now() - coreSchemaFailedAtMs < SCHEMA_FAILURE_COOLDOWN_MS) {
    throw lastCoreSchemaErrorObj;
  }
  if (!coreSchemaPromise) {
    coreSchemaPromise = (async () => {
      const coreOk = await checkMigrationsAlreadyApplied('core');
      if (coreOk) {
        dbMetrics.schemaCheckShortCircuits += 1;
        coreSchemaReady = true;
        lastCoreSchemaErrorObj = null;
        return;
      }
      try {
        await ensureDatabaseSchema();
      } catch (err) {
        // If full sync failed ONLY in broker phase while core auth schema validated cleanly, allow core auth to proceed
        if (coreSchemaReady) {
          lastCoreSchemaErrorObj = null;
          return;
        }
        throw err;
      }
    })().catch((err) => {
      coreSchemaFailedAtMs = Date.now();
      lastCoreSchemaErrorObj = err;
      coreSchemaPromise = null;
      throw err;
    });
  }
  return coreSchemaPromise;
}

export async function ensureDatabaseSchema(): Promise<void> {
  if (!pool) {
    throw new Error('DATABASE_URL is not configured');
  }
  if (schemaReady) {
    return;
  }
  if (lastSchemaErrorObj && Date.now() - schemaFailedAtMs < SCHEMA_FAILURE_COOLDOWN_MS) {
    throw lastSchemaErrorObj;
  }
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const alreadyApplied = await checkMigrationsAlreadyApplied();
      if (alreadyApplied) {
        dbMetrics.schemaCheckShortCircuits += 1;
        schemaReady = true;
        coreSchemaReady = true;
        brokerSchemaReady = true;
        dbMetrics.lastSchemaError = null;
        dbMetrics.lastBrokerSchemaError = null;
        lastSchemaErrorObj = null;
        lastCoreSchemaErrorObj = null;
        lastBrokerSchemaErrorObj = null;
        return;
      }
      dbMetrics.schemaSyncRuns += 1;
      await runSchemaAndSeed();
      schemaReady = true;
      coreSchemaReady = true;
      brokerSchemaReady = true;
      dbMetrics.lastSchemaError = null;
      dbMetrics.lastBrokerSchemaError = null;
      lastSchemaErrorObj = null;
      lastCoreSchemaErrorObj = null;
      lastBrokerSchemaErrorObj = null;
    })().catch((err) => {
      schemaFailedAtMs = Date.now();
      lastSchemaErrorObj = err;
      dbMetrics.lastSchemaError = formatDatabaseErrorSummary(err);
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

export async function requireCoreDb(_req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!pool) {
    res.status(503).json({
      error: 'PostgreSQL DATABASE_URL is not configured on the server.',
      code: 'DATABASE_UNAVAILABLE',
    });
    return;
  }
  try {
    await ensureCoreDatabaseSchema();
    next();
  } catch (err) {
    const info = classifyDatabaseError(err);
    console.error(`Core database availability check failed: ${formatDatabaseErrorSummary(err)}`);
    res.status(info.httpStatus).json({
      error: info.publicMessage,
      code: info.errorCode,
    });
  }
}

export async function requireDb(_req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!pool) {
    res.status(503).json({
      error: 'PostgreSQL DATABASE_URL is not configured on the server.',
      code: 'DATABASE_UNAVAILABLE',
    });
    return;
  }
  try {
    await ensureDatabaseSchema();
    next();
  } catch (err) {
    const info = classifyDatabaseError(err);
    console.error(`Database availability check failed: ${formatDatabaseErrorSummary(err)}`);
    res.status(info.httpStatus).json({
      error: info.publicMessage,
      code: info.errorCode,
    });
  }
}

let lastHealthCheckResult: {
  ok: boolean;
  configured: boolean;
  connected: boolean;
  latencyMs: number;
  schemaReady?: boolean;
  coreSchemaReady?: boolean;
  brokerSchemaReady?: boolean;
  isNeon?: boolean;
  isPooled?: boolean;
  errorCode?: string;
} | null = null;
let lastHealthCheckAt = 0;

export function getCachedDatabaseHealth() {
  return lastHealthCheckResult;
}

export async function checkDatabaseHealth(
  force = false,
  opts?: { allowWake?: boolean }
): Promise<{
  ok: boolean;
  configured: boolean;
  connected: boolean;
  latencyMs: number;
  skippedWake?: boolean;
  schemaReady?: boolean;
  coreSchemaReady?: boolean;
  brokerSchemaReady?: boolean;
  isNeon?: boolean;
  isPooled?: boolean;
  errorCode?: string;
}> {
  if (!pool) {
    return { ok: false, configured: false, connected: false, latencyMs: 0, errorCode: 'DATABASE_UNAVAILABLE' };
  }
  if (!force && lastHealthCheckResult && Date.now() - lastHealthCheckAt < 60_000) {
    return lastHealthCheckResult;
  }
  // On Render/Neon liveness probes, avoid waking a sleeping Neon compute instance unless explicitly requested
  // or already initialized/active.
  const allowWake = opts?.allowWake ?? force;
  if (!allowWake && isNeonDb && !schemaReady) {
    return {
      ok: !lastSchemaErrorObj && !lastCoreSchemaErrorObj,
      configured: true,
      connected: Boolean(lastHealthCheckResult?.connected),
      latencyMs: 0,
      skippedWake: true,
      schemaReady,
      coreSchemaReady,
      brokerSchemaReady,
      isNeon: isNeonDb,
      isPooled: isPooledEndpoint,
      ...(lastSchemaErrorObj
        ? { errorCode: classifyDatabaseError(lastSchemaErrorObj).errorCode }
        : lastBrokerSchemaErrorObj
          ? { errorCode: classifyDatabaseError(lastBrokerSchemaErrorObj).errorCode }
          : {}),
    };
  }
  const t0 = Date.now();
  try {
    // Cheap connectivity check only — NEVER trigger multi-second schema migrations from /api/health
    await pool.query('SELECT 1');
    const info = {
      ok: schemaReady || (!lastSchemaErrorObj && !lastCoreSchemaErrorObj),
      configured: true,
      connected: true,
      latencyMs: Date.now() - t0,
      schemaReady,
      coreSchemaReady,
      brokerSchemaReady,
      isNeon: isNeonDb,
      isPooled: isPooledEndpoint,
      ...(lastSchemaErrorObj && !schemaReady
        ? { errorCode: classifyDatabaseError(lastSchemaErrorObj).errorCode }
        : lastBrokerSchemaErrorObj && !brokerSchemaReady
          ? { errorCode: classifyDatabaseError(lastBrokerSchemaErrorObj).errorCode }
          : {}),
    };
    lastHealthCheckResult = info;
    lastHealthCheckAt = Date.now();
    return info;
  } catch (err) {
    const info = classifyDatabaseError(err);
    lastHealthCheckResult = {
      ok: false,
      configured: true,
      connected: info.kind === 'schema',
      latencyMs: Date.now() - t0,
      schemaReady,
      coreSchemaReady,
      brokerSchemaReady,
      isNeon: isNeonDb,
      isPooled: isPooledEndpoint,
      errorCode: info.errorCode,
    };
    lastHealthCheckAt = Date.now();
    return lastHealthCheckResult;
  }
}

export async function getSetting<T = Record<string, unknown>>(key: string, fallback: T): Promise<T> {
  if (!pool) return getCachedSetting(key, fallback);
  const cachedAt = settingsCacheAt.get(key) || 0;
  if (settingsCache.has(key) && Date.now() - cachedAt < SETTINGS_TTL_MS) {
    return settingsCache.get(key) as T;
  }
  try {
    const row = await queryOne<{ value_json: string }>('SELECT value_json FROM application_settings WHERE key = $1', [
      key,
    ]);
    if (!row) return fallback;
    const parsed = JSON.parse(row.value_json) as T;
    settingsCache.set(key, parsed);
    settingsCacheAt.set(key, Date.now());
    return parsed;
  } catch {
    return getCachedSetting(key, fallback);
  }
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  settingsCache.set(key, value);
  settingsCacheAt.set(key, Date.now());
  await execute(
    `INSERT INTO application_settings (key, value_json, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
}

function escapeHtmlText(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function addNotification(
  userId: number,
  title: string,
  message: string,
  category = 'system',
  options?: { skipEmail?: boolean }
): Promise<void> {
  if (!pool) return;
  await execute(
    'INSERT INTO notifications (user_id, title, message, category) VALUES ($1, $2, $3, $4)',
    [userId, title, message, category]
  );

  // Never send Brevo emails on bot start/stop, individual trade events, or callers with explicit branded email
  if (category === 'bot' || category === 'trading' || options?.skipEmail) {
    return;
  }

  // Fire-and-forget Brevo transactional email copy for active users with valid real email
  void (async () => {
    try {
      const user = await queryOne<{ email: string; full_name: string; status: string }>(
        'SELECT email, full_name, status FROM users WHERE id = $1',
        [userId]
      );
      if (!user || user.status !== 'active') return;
      const cleanEmail = String(user.email || '').trim();
      if (!cleanEmail || !cleanEmail.includes('@') || cleanEmail.endsWith('.local')) return;

      const { sendTransactionalEmail } = await import('./email-service.ts');
      const { buildDerivDarkEmailHtml } = await import('./deriv-email-template.ts');
      const safeTitle = escapeHtmlText(title);
      const safeMessage = escapeHtmlText(message);
      const safeCategory = escapeHtmlText(category.toUpperCase());
      const safeName = escapeHtmlText(user.full_name || 'Trader');

      const htmlContent = buildDerivDarkEmailHtml({
        title: safeTitle,
        bodyHtml: `
          <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;color:#FF444F;margin-bottom:10px;text-align:center;">${safeCategory} NOTIFICATION</div>
          <h1 style="margin:0 0 18px;font-size:21px;font-weight:700;text-align:center;color:#FFFFFF;">${safeTitle}</h1>
          <p style="margin:0 0 12px;font-size:14px;color:#E5E7EB;">Hi ${safeName},</p>
          <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#D1D5DB;">${safeMessage}</p>
        `,
      });

      await sendTransactionalEmail({
        to: cleanEmail,
        toName: user.full_name || cleanEmail,
        template: 'system_alert',
        subject: title,
        htmlContent,
      });
    } catch {
      // Never block app flows if Brevo dispatch fails
    }
  })();
}

export async function logSecurityEvent(
  userId: number | null,
  eventType: string,
  ipAddress = 'unknown',
  details: Record<string, unknown> = {}
): Promise<void> {
  if (!pool) return;
  await execute(
    'INSERT INTO security_logs (user_id, event_type, ip_address, details_json) VALUES ($1, $2, $3, $4)',
    [userId, eventType, ipAddress, JSON.stringify(details)]
  );
}

export async function logAdminAction(
  adminUserId: number | null,
  action: string,
  targetType: string,
  targetId = '',
  details: Record<string, unknown> = {},
  meta?: {
    previousValue?: string;
    newValue?: string;
    ipAddress?: string;
    actionResult?: 'success' | 'denied' | 'error';
    deviceId?: number | null;
    sessionJti?: string;
    actorRole?: string;
  }
): Promise<void> {
  if (!pool) return;
  const prevVal = meta?.previousValue ?? (details.previousValue !== undefined ? String(details.previousValue) : '');
  const nextVal = meta?.newValue ?? (details.newValue !== undefined ? String(details.newValue) : '');
  const ip = meta?.ipAddress ?? (details.ipAddress !== undefined ? String(details.ipAddress) : 'unknown');
  const result = meta?.actionResult ?? 'success';
  const deviceId = meta?.deviceId ?? (typeof details.deviceId === 'number' ? details.deviceId : null);
  const sessionJti = meta?.sessionJti ?? (typeof details.sessionJti === 'string' ? details.sessionJti : '');
  const actorRole = meta?.actorRole ?? (typeof details.actorRole === 'string' ? details.actorRole : '');
  await execute(
    `INSERT INTO administrator_audit_logs
      (admin_user_id, action, target_type, target_id, previous_value, new_value, ip_address, action_result, device_id, session_jti, actor_role, details_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      adminUserId,
      action,
      targetType,
      targetId,
      prevVal,
      nextVal,
      ip,
      result,
      deviceId,
      sessionJti,
      actorRole,
      JSON.stringify(details),
    ]
  );
}

export async function logSystemError(
  source: string,
  message: string,
  severity: 'warn' | 'error' | 'critical' = 'error',
  details: Record<string, unknown> = {}
): Promise<void> {
  if (!pool) return;
  try {
    await execute(
      'INSERT INTO system_error_logs (source, severity, message, details_json) VALUES ($1, $2, $3, $4)',
      [source, severity, message.slice(0, 500), JSON.stringify(details)]
    );
  } catch {
    // avoid recursive error loops if DB is down
  }
}

const PRUNE_INTERVAL_MS = 30 * 60 * 1000;
let lastPruneAt = 0;
let pruneInProgress = false;
let logRetentionSchedulerStarted = false;

/**
 * Automatically purges all database log entries exceeding 24 hours (and expired transient records)
 * so the main database never fills up while keeping all user accounts, trades, wallets, and settings intact.
 */
export async function pruneStaleOperationalData(force = false): Promise<{ prunedRows: number }> {
  if (!pool || pruneInProgress) return { prunedRows: 0 };
  const now = Date.now();
  if (!force && lastPruneAt > 0 && now - lastPruneAt < PRUNE_INTERVAL_MS) {
    return { prunedRows: 0 };
  }
  pruneInProgress = true;
  let prunedRows = 0;
  const prunedTables = new Set<string>();
  try {
    await ensureDatabaseSchema();
    const retentionTasks: Array<{ table: string; sql: string; vacuumOnDelete?: boolean }> = [
      // All database logs strictly expire and delete completely after 24 hours
      {
        table: 'administrator_audit_logs',
        sql: `DELETE FROM administrator_audit_logs WHERE created_at < NOW() - INTERVAL '24 hours'`,
        vacuumOnDelete: true,
      },
      {
        table: 'security_logs',
        sql: `DELETE FROM security_logs WHERE created_at < NOW() - INTERVAL '24 hours'`,
        vacuumOnDelete: true,
      },
      {
        table: 'system_error_logs',
        sql: `DELETE FROM system_error_logs WHERE created_at < NOW() - INTERVAL '24 hours'`,
        vacuumOnDelete: true,
      },
      {
        table: 'email_logs',
        sql: `DELETE FROM email_logs WHERE created_at < NOW() - INTERVAL '24 hours'`,
        vacuumOnDelete: true,
      },
      {
        table: 'device_activity_logs',
        sql: `DELETE FROM device_activity_logs WHERE created_at < NOW() - INTERVAL '24 hours'`,
        vacuumOnDelete: true,
      },
      {
        table: 'admin_login_attempts',
        sql: `DELETE FROM admin_login_attempts WHERE created_at < NOW() - INTERVAL '24 hours'`,
        vacuumOnDelete: true,
      },
      {
        table: 'stake_progression_logs',
        sql: `DELETE FROM stake_progression_logs WHERE created_at < NOW() - INTERVAL '24 hours'`,
        vacuumOnDelete: true,
      },
      {
        table: 'quantum_prediction_events',
        sql: `DELETE FROM quantum_prediction_events WHERE created_at < NOW() - INTERVAL '24 hours'`,
        vacuumOnDelete: true,
      },
      {
        table: 'email_verification_codes',
        sql: `DELETE FROM email_verification_codes WHERE COALESCE(expires_at, created_at) < NOW() - INTERVAL '24 hours'`,
      },
      {
        table: 'admin_sessions',
        sql: `DELETE FROM admin_sessions
              WHERE (revoked_at IS NOT NULL AND revoked_at < NOW() - INTERVAL '24 hours')
                 OR expires_at < NOW() - INTERVAL '24 hours'`,
      },
      {
        table: 'quantum_sessions',
        sql: `DELETE FROM quantum_sessions
              WHERE (revoked_at IS NOT NULL AND revoked_at < NOW() - INTERVAL '24 hours')
                 OR expires_at < NOW() - INTERVAL '24 hours'`,
      },
      {
        table: 'quantum_login_attempts',
        sql: `DELETE FROM quantum_login_attempts WHERE created_at < NOW() - INTERVAL '24 hours'`,
        vacuumOnDelete: true,
      },
      {
        table: 'quantum_predictions',
        sql: `DELETE FROM quantum_predictions
              WHERE validity_status IN ('EXPIRED', 'REPLACED', 'STOPPED')
                AND COALESCE(expires_at, generated_at) < NOW() - INTERVAL '14 days'`,
      },
      {
        table: 'analysis_sessions',
        sql: `DELETE FROM analysis_sessions
              WHERE status IN ('EXPIRED', 'REPLACED', 'STOPPED')
                AND updated_at < NOW() - INTERVAL '14 days'`,
      },
      {
        table: 'notifications',
        sql: `DELETE FROM notifications WHERE created_at < NOW() - INTERVAL '30 days'`,
      },
      {
        table: 'strategy_backtest_runs',
        sql: `DELETE FROM strategy_backtest_runs WHERE created_at < NOW() - INTERVAL '30 days'`,
      },
    ];

    for (const task of retentionTasks) {
      const res = await execute(task.sql).catch(() => ({ rowCount: 0 }));
      const count = Number(res.rowCount || 0);
      prunedRows += count;
      if (count > 0 && task.vacuumOnDelete) {
        prunedTables.add(task.table);
      }
    }

    // Reclaim freed disk pages on log tables that had rows deleted
    for (const table of prunedTables) {
      await execute(`VACUUM ${table}`).catch(() => {});
    }

    lastPruneAt = Date.now();
  } finally {
    pruneInProgress = false;
  }
  return { prunedRows };
}

let logRetentionTimer: ReturnType<typeof setInterval> | null = null;

export function startLogRetentionScheduler(): void {
  if (logRetentionSchedulerStarted || !pool) return;
  if (isNeonDb && !config.enableBackgroundStrategyEngine) {
    // Avoid waking sleeping Neon compute every 30 minutes when idle
    return;
  }
  logRetentionSchedulerStarted = true;

  logRetentionTimer = setInterval(() => {
    pruneStaleOperationalData().catch(() => {});
  }, PRUNE_INTERVAL_MS);
  if (typeof logRetentionTimer.unref === 'function') logRetentionTimer.unref();
}

export function stopLogRetentionScheduler(): void {
  if (logRetentionTimer) {
    clearInterval(logRetentionTimer);
    logRetentionTimer = null;
  }
  logRetentionSchedulerStarted = false;
}

export async function closeDatabasePool(): Promise<void> {
  stopLogRetentionScheduler();
  if (!pool) return;
  try {
    await pool.end();
  } catch (err) {
    console.warn('[DB] Error closing database pool:', formatDatabaseErrorSummary(err));
  }
}

export async function executeFreshStartDataWipe(
  client: PoolClient,
  opts?: { preserveOwnerId?: number | null }
): Promise<void> {
  const preserveId = opts?.preserveOwnerId ? Number(opts.preserveOwnerId) : null;
  if (!preserveId) {
    await client.query(`
      TRUNCATE TABLE
        stake_progression_logs,
        bot_execution_runs,
        user_dbot_settings,
        quantum_prediction_events,
        quantum_predictions,
        analysis_sessions,
        trading_journal_entries,
        strategy_backtest_runs,
        user_strategies,
        risk_settings,
        smart_alerts,
        user_workspace_preferences,
        mpesa_sms_ledger,
        cashier_transactions,
        virtual_orders,
        watchlists,
        notifications,
        account_authorizations,
        connected_accounts,
        client_admin_assignments,
        client_device_assignments,
        admin_sessions,
        quantum_sessions,
        quantum_device_assignments,
        admin_devices,
        device_activity_logs,
        administrator_audit_logs,
        admin_login_attempts,
        quantum_login_attempts,
        email_verification_codes,
        email_logs,
        security_logs,
        system_error_logs,
        registered_devices,
        administrators,
        users
      RESTART IDENTITY CASCADE;
    `);
    return;
  }

  await client.query(`
    TRUNCATE TABLE
      stake_progression_logs,
      bot_execution_runs,
      user_dbot_settings,
      quantum_prediction_events,
      quantum_predictions,
      analysis_sessions,
      trading_journal_entries,
      strategy_backtest_runs,
      user_strategies,
      risk_settings,
      smart_alerts,
      user_workspace_preferences,
      mpesa_sms_ledger,
      cashier_transactions,
      virtual_orders,
      watchlists,
      notifications,
      account_authorizations,
      connected_accounts,
      client_admin_assignments,
      client_device_assignments,
      admin_devices,
      quantum_device_assignments,
      quantum_sessions,
      device_activity_logs,
      administrator_audit_logs,
      admin_login_attempts,
      quantum_login_attempts,
      email_verification_codes,
      email_logs,
      security_logs,
      system_error_logs
    RESTART IDENTITY CASCADE;
  `);

  await client.query('DELETE FROM admin_sessions WHERE admin_user_id <> $1', [preserveId]);
  await client.query('UPDATE admin_sessions SET device_id = NULL WHERE admin_user_id = $1', [preserveId]);
  await client.query('DELETE FROM registered_devices');
  await client.query('DELETE FROM administrators WHERE user_id <> $1', [preserveId]);
  await client.query('DELETE FROM users WHERE id <> $1', [preserveId]);

  const freshDemo = JSON.stringify({ main_usd: 10000, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 });
  const freshReal = JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 });
  const emptyEx = JSON.stringify({ USDT: 0, USDC: 0, BTC: 0, ETH: 0, LTC: 0, DOGE: 0, XRP: 0, SOL: 0, ADA: 0, TRX: 0 });
  await client.query(
    `UPDATE users
     SET virtual_workspace_balance = 10000.00,
         demo_wallets_json = $1,
         real_wallets_json = $2,
         exchange_balances_json = $3,
         real_exchange_balances_json = $3,
         updated_at = NOW()
     WHERE id = $4`,
    [freshDemo, freshReal, emptyEx, preserveId]
  );
}

