import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import bcrypt from 'bcryptjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-schema-compat-'));
process.env.DATABASE_URL = '';
process.env.PGLITE_DATA_DIR = tmpDir;
process.env.JWT_SECRET = 'test_jwt_secret_for_schema_compat_1234567890';
process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.NODE_ENV = 'test';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

async function main() {
  const db = await import('../server/db.ts');
  const { hashPasswordArgon2id } = await import('../server/password-hash.ts');
  const { default: authRoutes } = await import('../server/routes/auth.ts');

  const pool = db.pool;
  assert.ok(pool, 'Embedded PGlite pool must initialize');

  // Seed a legacy schema simulating an older production Neon DB missing `status` columns
  // on both core tables and pre-existing metat5_* tables, AND pre-poison schema_migrations
  // with 004 & 005 already recorded to verify that startup never short-circuits on stale metadata.
  // Intentionally omit fresh_start_wipe_2026_12_02_v1 to verify existing users are never wiped.
  const activePass = 'StrongPass#2026!';
  const legacyBcryptPass = 'LegacyBcrypt#2026!';
  const newResetPass = 'UpdatedReset#2026!';
  const rawResetToken = 'reset_tok_compat_test_001';
  const resetTokenHash = crypto.createHash('sha256').update(rawResetToken).digest('hex');

  const activeHash = await hashPasswordArgon2id(activePass);
  const bcryptHash = await bcrypt.hash(legacyBcryptPass, 4);

  await pool.query(`
    CREATE TABLE schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO schema_migrations (version) VALUES
      ('004_metat5_integration.sql'),
      ('005_metat5_broker_engine.sql');

    CREATE TABLE application_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO application_settings (key, value_json) VALUES
      ('fresh_session_revoke_quantum_auth_v1', '{"completedAt":"2026-12-02T00:00:00.000Z","cutoffEpoch":1}');

    -- Legacy users table missing status column
    CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      country TEXT NOT NULL DEFAULT 'Kenya',
      role TEXT NOT NULL DEFAULT 'user',
      email_verified BOOLEAN NOT NULL DEFAULT TRUE,
      preferred_currency TEXT NOT NULL DEFAULT 'USD',
      preferred_language TEXT NOT NULL DEFAULT 'EN',
      display_theme TEXT NOT NULL DEFAULT 'light',
      virtual_workspace_balance DOUBLE PRECISION NOT NULL DEFAULT 10000.00,
      deactivated_at TIMESTAMPTZ,
      quantum_suspended BOOLEAN NOT NULL DEFAULT FALSE,
      reset_token TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy connected_accounts missing status column
    CREATE TABLE connected_accounts (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      deriv_login_id TEXT,
      deriv_account_id TEXT,
      account_type TEXT NOT NULL DEFAULT 'options',
      platform TEXT NOT NULL DEFAULT 'deriv',
      currency TEXT NOT NULL DEFAULT 'USD',
      is_virtual BOOLEAN NOT NULL DEFAULT TRUE,
      balance DOUBLE PRECISION NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy virtual_orders missing status column
    CREATE TABLE virtual_orders (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source TEXT NOT NULL DEFAULT 'manual',
      symbol TEXT NOT NULL,
      side TEXT NOT NULL,
      contract_type TEXT NOT NULL DEFAULT 'MULTUP',
      stake DOUBLE PRECISION NOT NULL DEFAULT 10.00,
      entry_price DOUBLE PRECISION NOT NULL DEFAULT 100.00,
      current_price DOUBLE PRECISION NOT NULL DEFAULT 100.00,
      opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at TIMESTAMPTZ
    );

    -- Legacy cashier_transactions missing status column
    CREATE TABLE cashier_transactions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      amount DOUBLE PRECISION NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      method TEXT NOT NULL DEFAULT 'mpesa',
      reference TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy email_logs missing status column
    CREATE TABLE email_logs (
      id SERIAL PRIMARY KEY,
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      template TEXT NOT NULL DEFAULT 'notification',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy smart_alerts missing status column
    CREATE TABLE smart_alerts (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      message TEXT NOT NULL,
      triggered_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy administrators missing status column
    CREATE TABLE administrators (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy admin_sessions missing status column
    CREATE TABLE admin_sessions (
      id SERIAL PRIMARY KEY,
      admin_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_jti TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy quantum_sessions missing status column
    CREATE TABLE quantum_sessions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_jti TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy analysis_sessions missing status column
    CREATE TABLE analysis_sessions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      stopped_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy bot_execution_runs missing status column
    CREATE TABLE bot_execution_runs (
      run_id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      max_trades INTEGER NOT NULL DEFAULT 3,
      stop_reason TEXT,
      completed_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy metat5_accounts missing status column
    CREATE TABLE metat5_accounts (
      id SERIAL PRIMARY KEY,
      metat5_account_ref TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      external_login_id TEXT NOT NULL,
      allocated_balance NUMERIC(18, 2) NOT NULL DEFAULT 250.50
    );

    -- Legacy metat5_sso_tickets missing status & issued_at columns
    CREATE TABLE metat5_sso_tickets (
      id SERIAL PRIMARY KEY,
      ticket_id TEXT NOT NULL UNIQUE,
      ticket_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      redeemed_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ
    );

    -- Legacy metat5_reconciliations missing status column
    CREATE TABLE metat5_reconciliations (
      id SERIAL PRIMARY KEY,
      reconciliation_id TEXT NOT NULL UNIQUE,
      drift_amount NUMERIC(18, 2) NOT NULL DEFAULT 0,
      ledger_drift_amount NUMERIC(18, 2) NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy metat5_orders missing status column
    CREATE TABLE metat5_orders (
      id SERIAL PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE,
      metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL DEFAULT '1HZ100V',
      volume NUMERIC(18, 4) NOT NULL DEFAULT 0.1000,
      filled_at TIMESTAMPTZ,
      cancelled_at TIMESTAMPTZ,
      rejection_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy metat5_positions missing status column
    CREATE TABLE metat5_positions (
      id SERIAL PRIMARY KEY,
      position_id TEXT NOT NULL UNIQUE,
      metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL DEFAULT '1HZ100V',
      open_volume NUMERIC(18, 4) NOT NULL DEFAULT 0.1000,
      closed_at TIMESTAMPTZ,
      opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const activeUserRes = await pool.query<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, virtual_workspace_balance, reset_token)
     VALUES ($1, $2, 'Legacy Active Trader', 12345.67, $3) RETURNING id`,
    ['legacy.active@example.com', activeHash, resetTokenHash]
  );
  const bcryptUserRes = await pool.query<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, virtual_workspace_balance)
     VALUES ($1, $2, 'Legacy Bcrypt Trader', 5432.10) RETURNING id`,
    ['legacy.bcrypt@example.com', bcryptHash]
  );
  const deactivatedUserRes = await pool.query<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, deactivated_at)
     VALUES ($1, $2, 'Legacy Deactivated Trader', NOW() - INTERVAL '1 day') RETURNING id`,
    ['legacy.deactivated@example.com', activeHash]
  );
  const suspendedUserRes = await pool.query<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name)
     VALUES ($1, $2, 'Legacy Suspended Trader') RETURNING id`,
    ['legacy.suspended@example.com', activeHash]
  );
  const closedUserRes = await pool.query<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name)
     VALUES ($1, $2, 'Legacy Closed Trader') RETURNING id`,
    ['legacy.closed@example.com', activeHash]
  );

  const activeUserId = activeUserRes.rows[0].id;
  const deactivatedUserId = deactivatedUserRes.rows[0].id;

  await pool.query(`INSERT INTO administrators (user_id) VALUES ($1)`, [deactivatedUserId]);
  await pool.query(
    `INSERT INTO admin_sessions (admin_user_id, session_jti, expires_at, revoked_at) VALUES
      ($1, 'adm_jti_revoked', NOW() + INTERVAL '1 hour', NOW() - INTERVAL '1 minute'),
      ($1, 'adm_jti_active', NOW() + INTERVAL '1 hour', NULL)`,
    [activeUserId]
  );
  await pool.query(
    `INSERT INTO quantum_sessions (user_id, session_jti, expires_at, revoked_at) VALUES
      ($1, 'q_jti_expired', NOW() - INTERVAL '1 hour', NULL),
      ($1, 'q_jti_active', NOW() + INTERVAL '1 hour', NULL)`,
    [activeUserId]
  );
  await pool.query(
    `INSERT INTO virtual_orders (user_id, symbol, side, stake, closed_at) VALUES
      ($1, '1HZ100V', 'BUY', 25.00, NULL),
      ($1, 'R_75', 'SELL', 15.00, NOW() - INTERVAL '10 minutes')`,
    [activeUserId]
  );
  await pool.query(
    `INSERT INTO cashier_transactions (user_id, type, amount, reference)
     VALUES ($1, 'deposit', 500.00, 'TX-LEGACY-001')`,
    [activeUserId]
  );
  await pool.query(
    `INSERT INTO smart_alerts (user_id, symbol, message, triggered_at) VALUES
      ($1, '1HZ100V', 'Active alert', NULL),
      ($1, 'R_50', 'Triggered alert', NOW() - INTERVAL '5 minutes')`,
    [activeUserId]
  );
  await pool.query(
    `INSERT INTO analysis_sessions (user_id, symbol, stopped_at) VALUES
      ($1, '1HZ100V', NULL),
      ($1, 'R_75', NOW() - INTERVAL '2 minutes')`,
    [activeUserId]
  );
  await pool.query(
    `INSERT INTO bot_execution_runs (run_id, user_id, symbol, stop_reason, completed_at) VALUES
      ('run_active', $1, '1HZ100V', NULL, NULL),
      ('run_done', $1, 'R_75', 'completed', NOW() - INTERVAL '3 minutes')`,
    [activeUserId]
  );
  await pool.query(
    `INSERT INTO email_logs (recipient, subject) VALUES ('legacy.active@example.com', 'Welcome')`
  );

  const acctRes = await pool.query<{ id: number }>(
    `INSERT INTO metat5_accounts (metat5_account_ref, user_id, external_login_id, allocated_balance)
     VALUES ('mt5_legacy_ref_1', $1, 'MT5-90001', 250.50) RETURNING id`,
    [activeUserId]
  );
  const acctId = acctRes.rows[0].id;

  await pool.query(
    `INSERT INTO metat5_sso_tickets (ticket_id, ticket_hash, user_id, metat5_account_id, expires_at, redeemed_at, revoked_at) VALUES
      ('t_issued', 'hash_issued', $1, $2, NOW() + INTERVAL '5 minutes', NULL, NULL),
      ('t_redeemed', 'hash_redeemed', $1, $2, NOW() + INTERVAL '5 minutes', NOW() - INTERVAL '1 minute', NULL),
      ('t_revoked', 'hash_revoked', $1, $2, NOW() + INTERVAL '5 minutes', NULL, NOW() - INTERVAL '1 minute'),
      ('t_expired', 'hash_expired', $1, $2, NOW() - INTERVAL '5 minutes', NULL, NULL)`,
    [activeUserId, acctId]
  );

  await pool.query(
    `INSERT INTO metat5_reconciliations (reconciliation_id, drift_amount, ledger_drift_amount) VALUES
      ('rec_ok', 0, 0),
      ('rec_drift', 12.50, 0)`
  );

  await pool.query(
    `INSERT INTO metat5_orders (order_id, metat5_account_id, user_id, filled_at, cancelled_at) VALUES
      ('ord_pending', $1, $2, NULL, NULL),
      ('ord_filled', $1, $2, NOW() - INTERVAL '2 minutes', NULL),
      ('ord_cancelled', $1, $2, NULL, NOW() - INTERVAL '1 minute')`,
    [acctId, activeUserId]
  );

  await pool.query(
    `INSERT INTO metat5_positions (position_id, metat5_account_id, user_id, open_volume, closed_at) VALUES
      ('pos_open', $1, $2, 0.2500, NULL),
      ('pos_closed', $1, $2, 0.0000, NOW() - INTERVAL '1 minute')`,
    [acctId, activeUserId]
  );

  await test('server/db.ts contains no duplicate metat5MigrationPath or brokerEngineMigrationPath declarations', () => {
    const dbSource = fs.readFileSync(path.resolve(process.cwd(), 'server', 'db.ts'), 'utf8');
    assert.equal((dbSource.match(/metat5MigrationPath/g) || []).length, 0);
    assert.equal((dbSource.match(/brokerEngineMigrationPath/g) || []).length, 0);
    assert.equal(db.ORDERED_MIGRATIONS.length, 15);
  });

  await test('ensureDatabaseSchema repairs poisoned schema_migrations + missing status columns without wiping data', async () => {
    // Confirm the pre-repair failure matches production error 42703: column "status" does not exist
    let preRepairErr: any = null;
    try {
      await pool.query(`SELECT status FROM users LIMIT 1`);
    } catch (err) {
      preRepairErr = err;
    }
    assert.equal(preRepairErr?.code, '42703');
    assert.match(String(preRepairErr?.message), /column "status" does not exist/i);

    await db.ensureDatabaseSchema();

    const userCount = await db.queryOne<{ c: number }>(`SELECT COUNT(*)::int AS c FROM users`);
    assert.equal(userCount?.c, 5, 'Startup must never wipe existing users');

    const userRow = await db.queryOne<any>(
      `SELECT id, status, virtual_workspace_balance FROM users WHERE id = $1`,
      [activeUserId]
    );
    assert.equal(userRow.status, 'active');
    assert.equal(Number(userRow.virtual_workspace_balance), 12345.67);

    const deactivatedRow = await db.queryOne<any>(`SELECT status FROM users WHERE id = $1`, [deactivatedUserId]);
    assert.equal(deactivatedRow.status, 'deactivated', 'deactivated_at must backfill status=deactivated');

    const adminRow = await db.queryOne<any>(`SELECT status FROM administrators WHERE user_id = $1`, [deactivatedUserId]);
    assert.equal(adminRow.status, 'deactivated', 'administrators.status must derive from users.status');

    const adminSessions = await db.query<any>(`SELECT session_jti, status FROM admin_sessions ORDER BY session_jti`);
    assert.deepEqual(
      Object.fromEntries(adminSessions.map((r: any) => [r.session_jti, r.status])),
      { adm_jti_active: 'active', adm_jti_revoked: 'revoked' }
    );

    const quantumSessions = await db.query<any>(`SELECT session_jti, status FROM quantum_sessions ORDER BY session_jti`);
    assert.deepEqual(
      Object.fromEntries(quantumSessions.map((r: any) => [r.session_jti, r.status])),
      { q_jti_active: 'active', q_jti_expired: 'expired' }
    );

    const orders = await db.query<any>(`SELECT symbol, status, stake FROM virtual_orders WHERE user_id = $1 ORDER BY symbol`, [activeUserId]);
    const ordersBySym = Object.fromEntries(orders.map((o: any) => [o.symbol, o.status]));
    assert.equal(ordersBySym['1HZ100V'], 'OPEN');
    assert.equal(ordersBySym['R_75'], 'CLOSED');

    const txRow = await db.queryOne<any>(`SELECT amount, status FROM cashier_transactions WHERE reference = 'TX-LEGACY-001'`);
    assert.equal(Number(txRow.amount), 500);
    assert.ok(txRow.status);

    const alerts = await db.query<any>(`SELECT symbol, status FROM smart_alerts ORDER BY symbol`);
    assert.deepEqual(
      Object.fromEntries(alerts.map((a: any) => [a.symbol, a.status])),
      { '1HZ100V': 'active', R_50: 'triggered' }
    );

    const analysis = await db.query<any>(`SELECT symbol, status FROM analysis_sessions ORDER BY symbol`);
    assert.deepEqual(
      Object.fromEntries(analysis.map((a: any) => [a.symbol, a.status])),
      { '1HZ100V': 'ACTIVE', R_75: 'STOPPED' }
    );

    const botRuns = await db.query<any>(`SELECT run_id, status FROM bot_execution_runs ORDER BY run_id`);
    assert.equal(botRuns.find((r: any) => r.run_id === 'run_active')?.status, 'RUNNING');
    assert.equal(botRuns.find((r: any) => r.run_id === 'run_done')?.status, 'COMPLETED');

    const acctRow = await db.queryOne<any>(
      `SELECT status, allocated_balance FROM metat5_accounts WHERE id = $1`,
      [acctId]
    );
    assert.equal(acctRow.status, 'active');
    assert.equal(Number(acctRow.allocated_balance), 250.5);

    const tickets = await db.query<any>(
      `SELECT ticket_id, status FROM metat5_sso_tickets ORDER BY ticket_id ASC`
    );
    assert.deepEqual(
      Object.fromEntries(tickets.map((t: any) => [t.ticket_id, t.status])),
      { t_expired: 'expired', t_issued: 'issued', t_redeemed: 'redeemed', t_revoked: 'revoked' }
    );

    const recs = await db.query<any>(`SELECT reconciliation_id, status FROM metat5_reconciliations ORDER BY reconciliation_id`);
    assert.deepEqual(
      Object.fromEntries(recs.map((r: any) => [r.reconciliation_id, r.status])),
      { rec_drift: 'drift_detected', rec_ok: 'matched' }
    );

    const mt5Orders = await db.query<any>(`SELECT order_id, status FROM metat5_orders ORDER BY order_id`);
    assert.equal(mt5Orders.find((o: any) => o.order_id === 'ord_filled')?.status, 'filled');
    assert.equal(mt5Orders.find((o: any) => o.order_id === 'ord_cancelled')?.status, 'cancelled');
    assert.ok(mt5Orders.find((o: any) => o.order_id === 'ord_pending')?.status);

    const mt5Positions = await db.query<any>(`SELECT position_id, status FROM metat5_positions ORDER BY position_id`);
    assert.equal(mt5Positions.find((p: any) => p.position_id === 'pos_open')?.status, 'open');
    assert.equal(mt5Positions.find((p: any) => p.position_id === 'pos_closed')?.status, 'closed');

    const migRows = await db.query<{ version: string; checksum: string }>(
      `SELECT version, checksum FROM schema_migrations ORDER BY version ASC`
    );
    const versions = migRows.map((m) => m.version);
    for (const def of db.ORDERED_MIGRATIONS) {
      assert.ok(versions.includes(def.version), `Missing migration record ${def.version}`);
    }
    const mig007 = migRows.find((m) => m.version === '007_metat5_sso_tickets_id_repair.sql');
    assert.ok(mig007 && mig007.checksum.length > 0, 'Migration 007 checksum must be recorded');
  });

  await test('004, 005, 006, and 007 migrations are idempotent when re-executed', async () => {
    for (const file of [
      '004_metat5_integration.sql',
      '005_metat5_broker_engine.sql',
      '006_schema_compat_status_repair.sql',
      '007_metat5_sso_tickets_id_repair.sql',
    ]) {
      const sqlPath = path.resolve(process.cwd(), 'server', 'migrations', file);
      const sql = fs.readFileSync(sqlPath, 'utf8');
      await pool.query(sql);
    }
    const countRow = await db.queryOne<any>(`SELECT COUNT(*)::int AS c FROM metat5_sso_tickets`);
    assert.equal(countRow.c, 4);
    const orderCount = await db.queryOne<any>(`SELECT COUNT(*)::int AS c FROM metat5_orders`);
    assert.equal(orderCount.c, 3);
  });

  await test('007 repairs production-like metat5_sso_tickets missing id column while preserving rows and existing PK', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const legacyTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-ticket-id-repair-'));
    const legacyPg = new PGlite(legacyTmpDir);
    try {
      await legacyPg.exec(`
        CREATE TABLE schema_migrations (
          version TEXT PRIMARY KEY,
          checksum TEXT,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        INSERT INTO schema_migrations (version) VALUES
          ('004_metat5_integration.sql'),
          ('005_metat5_broker_engine.sql'),
          ('006_schema_compat_status_repair.sql');

        CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE);
        CREATE TABLE metat5_accounts (id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id));
        INSERT INTO users (email) VALUES ('ticket.owner@example.com');
        INSERT INTO metat5_accounts (user_id) VALUES (1);

        -- Exact failing production table shape: PK on ticket_id, NO id column
        CREATE TABLE metat5_sso_tickets (
          ticket_id TEXT PRIMARY KEY,
          ticket_hash TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'issued',
          issued_at TIMESTAMPTZ NOT NULL DEFAULT '2026-12-01T00:00:00Z',
          expires_at TIMESTAMPTZ NOT NULL DEFAULT '2026-12-01T00:05:00Z',
          redeemed_at TIMESTAMPTZ,
          revoked_at TIMESTAMPTZ
        );

        INSERT INTO metat5_sso_tickets (ticket_id, ticket_hash, user_id, metat5_account_id, status, issued_at, expires_at) VALUES
          ('legacy_tkt_1', 'legacy_hash_1', 1, 1, 'issued', '2026-12-01T01:00:00Z', '2026-12-01T01:05:00Z'),
          ('legacy_tkt_2', 'legacy_hash_2', 1, 1, 'redeemed', '2026-12-01T02:00:00Z', '2026-12-01T02:05:00Z'),
          ('legacy_tkt_3', 'legacy_hash_3', 1, 1, 'revoked', '2026-12-01T03:00:00Z', '2026-12-01T03:05:00Z');
      `);

      const queryable = {
        query: (text: string, values?: unknown[]) => legacyPg.query(text, values as any[]),
      } as any;

      // Confirm validator catches the EXACT production error before repair
      const beforeReport = await db.validateDatabaseSchema(queryable, 'broker');
      assert.equal(beforeReport.brokerOk, false);
      assert.ok(
        beforeReport.missingColumns.includes('metat5_sso_tickets.id'),
        `Expected metat5_sso_tickets.id in missingColumns, got ${JSON.stringify(beforeReport.missingColumns)}`
      );

      // Apply 007 repair migration
      const mig007Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'migrations', '007_metat5_sso_tickets_id_repair.sql'),
        'utf8'
      );
      await legacyPg.exec(mig007Sql);

      // Verify rows preserved and assigned sequential unique non-null integer IDs
      const rowsAfter = await legacyPg.query<{ id: number; ticket_id: string; ticket_hash: string; status: string }>(
        `SELECT id, ticket_id, ticket_hash, status FROM metat5_sso_tickets ORDER BY id ASC`
      );
      assert.deepEqual(
        rowsAfter.rows.map((r) => ({ id: r.id, ticket_id: r.ticket_id, status: r.status })),
        [
          { id: 1, ticket_id: 'legacy_tkt_1', status: 'issued' },
          { id: 2, ticket_id: 'legacy_tkt_2', status: 'redeemed' },
          { id: 3, ticket_id: 'legacy_tkt_3', status: 'revoked' },
        ]
      );

      // Verify validator no longer flags metat5_sso_tickets.id as missing or mistyped
      const afterReport = await db.validateDatabaseSchema(queryable, 'broker');
      assert.ok(!afterReport.missingColumns.includes('metat5_sso_tickets.id'));
      assert.ok(!afterReport.typeMismatches.some((m) => m.table === 'metat5_sso_tickets' && m.column === 'id'));

      // Verify existing PK on ticket_id is intact and unique index exists on id
      const pkCols = await legacyPg.query<{ attname: string }>(`
        SELECT a.attname
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(c.conkey)
        WHERE t.relname = 'metat5_sso_tickets' AND c.contype = 'p'
      `);
      assert.deepEqual(pkCols.rows.map((r) => r.attname), ['ticket_id']);

      // Verify new inserts without explicit id auto-assign next sequential id (4)
      const inserted = await legacyPg.query<{ id: number }>(`
        INSERT INTO metat5_sso_tickets (ticket_id, ticket_hash, user_id, metat5_account_id, status)
        VALUES ('new_tkt_4', 'new_hash_4', 1, 1, 'issued')
        RETURNING id
      `);
      assert.equal(inserted.rows[0].id, 4);

      // Verify idempotency on re-run (existing IDs untouched, sequence stays >= 5)
      await legacyPg.exec(mig007Sql);
      const inserted5 = await legacyPg.query<{ id: number }>(`
        INSERT INTO metat5_sso_tickets (ticket_id, ticket_hash, user_id, metat5_account_id, status)
        VALUES ('new_tkt_5', 'new_hash_5', 1, 1, 'issued')
        RETURNING id
      `);
      assert.equal(inserted5.rows[0].id, 5);

      const migCheck = await legacyPg.query<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version = '007_metat5_sso_tickets_id_repair.sql'`
      );
      assert.equal(migCheck.rows.length, 1);
    } finally {
      await legacyPg.close();
      fs.rmSync(legacyTmpDir, { recursive: true, force: true });
    }
  });

  await test('validateDatabaseSchema reports missing column, index, constraint, type mismatch, and table accurately', async () => {
    const cleanReport = await db.validateDatabaseSchema(pool);
    assert.equal(cleanReport.ok, true, `Expected clean schema, got: ${db.formatSchemaValidationReport(cleanReport)}`);
    assert.equal(cleanReport.coreOk, true);
    assert.equal(cleanReport.brokerOk, true);

    await pool.query(`DROP INDEX IF EXISTS idx_users_status`);
    const missingIdxReport = await db.validateDatabaseSchema(pool, 'core');
    assert.equal(missingIdxReport.coreOk, false);
    assert.ok(missingIdxReport.missingIndexes.some((idx) => idx.includes('idx_users_status')));
    assert.match(db.formatSchemaValidationReport(missingIdxReport), /missingIndexes=\[.*idx_users_status/);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_users_status ON users(status)`);

    // Verify missing column detection using a temporary rename rolled back inside a transaction
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`ALTER TABLE users RENAME COLUMN status TO status_tmp_missing_check`);
      const missingColReport = await db.validateDatabaseSchema(client, 'core');
      assert.equal(missingColReport.coreOk, false);
      assert.ok(missingColReport.missingColumns.includes('users.status'));
      assert.match(db.formatSchemaValidationReport(missingColReport), /users\.status/);
      await client.query('ROLLBACK');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    // Verify type mismatch detection via rolled-back transaction on a nullable optional column
    const client2 = await pool.connect();
    try {
      await client2.query('BEGIN');
      await client2.query(`ALTER TABLE users ALTER COLUMN status DROP DEFAULT`);
      await client2.query(`ALTER TABLE users ALTER COLUMN status TYPE integer USING 1`);
      const mismatchReport = await db.validateDatabaseSchema(client2, 'core');
      assert.equal(mismatchReport.coreOk, false);
      assert.ok(mismatchReport.typeMismatches.some((m) => m.table === 'users' && m.column === 'status'));
      assert.match(db.formatSchemaValidationReport(mismatchReport), /typeMismatches=\[.*users\.status/);
      await client2.query('ROLLBACK');
    } catch (err) {
      await client2.query('ROLLBACK');
      throw err;
    } finally {
      client2.release();
    }

    // Verify ensureCoreDatabaseSchema stays healthy even when checked directly
    await db.ensureCoreDatabaseSchema();
  });

  // Mark suspended & closed users using real DB status column
  await db.execute(`UPDATE users SET status = 'suspended' WHERE id = $1`, [suspendedUserRes.rows[0].id]);
  await db.execute(`UPDATE users SET status = 'closed' WHERE id = $1`, [closedUserRes.rows[0].id]);

  // Mount authRoutes on an ephemeral HTTP server with trust proxy enabled (matching production server.ts)
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/api', authRoutes);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    let sessionCookie = '';

    await test('POST /api/auth/login succeeds for valid existing user (mixed case/spaces) and sets session cookie', async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: '  Legacy.Active@EXAMPLE.com  ', password: activePass }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      assert.equal(body.ok, true);
      assert.equal(body.user.email, 'legacy.active@example.com');
      const setCookie = res.headers.get('set-cookie') || '';
      assert.ok(setCookie.includes('td_user_session='), 'Expected session cookie');
      sessionCookie = setCookie.split(';')[0];
    });

    await test('GET /api/auth/me loads authenticated account using session cookie', async () => {
      const res = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { cookie: sessionCookie },
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      assert.equal(body.user.email, 'legacy.active@example.com');
    });

    await test('POST /api/auth/login verifies legacy bcrypt password and upgrades hash to Argon2id', async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'legacy.bcrypt@example.com', password: legacyBcryptPass }),
      });
      assert.equal(res.status, 200);
      // Allow background fire-and-forget rehash update to finish
      await new Promise((r) => setTimeout(r, 250));
      const updated = await db.queryOne<{ password_hash: string }>(
        `SELECT password_hash FROM users WHERE id = $1`,
        [bcryptUserRes.rows[0].id]
      );
      assert.ok(updated?.password_hash.startsWith('$argon2id$'), 'Expected bcrypt hash upgrade to Argon2id');
    });

    await test('POST /api/auth/login rejects wrong password with 401', async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'legacy.active@example.com', password: 'WrongPassword#999' }),
      });
      assert.equal(res.status, 401);
      const body = (await res.json()) as any;
      assert.equal(body.error, 'Invalid credentials');
    });

    await test('POST /api/auth/login blocks suspended, closed, and deactivated users with 403', async () => {
      for (const [email, pattern] of [
        ['legacy.suspended@example.com', /suspended/i],
        ['legacy.closed@example.com', /closed/i],
        ['legacy.deactivated@example.com', /deactivated/i],
      ] as const) {
        const res = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, password: activePass }),
        });
        assert.equal(res.status, 403, `Expected 403 for ${email}`);
        const body = (await res.json()) as any;
        assert.match(String(body.error), pattern);
      }
    });

    await test('POST /api/auth/reset-password resets password and allows login with new password', async () => {
      const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: rawResetToken, password: newResetPass }),
      });
      assert.equal(resetRes.status, 200);

      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'legacy.active@example.com', password: newResetPass }),
      });
      assert.equal(loginRes.status, 200);
    });

    await test('Session cookie uses SameSite=Lax; Secure on first-party production host and Partitioned only on AI Studio preview hosts', async () => {
      const { getUserCookieOptions, getAdminCookieOptions, getQuantumCookieOptions } = await import('../server/middleware/auth.ts');
      const { getDeviceCookieOptions } = await import('../server/rbac-device.ts');

      const makeReq = (host: string, xfProto = 'https') =>
        ({
          secure: false,
          headers: { host, 'x-forwarded-proto': xfProto },
          get: (name: string) => {
            const k = name.toLowerCase();
            if (k === 'host') return host;
            if (k === 'x-forwarded-proto') return xfProto;
            return undefined;
          },
        }) as any;

      const prodReq = makeReq('app.dqianalyser.site', 'https');
      for (const opts of [
        getUserCookieOptions(prodReq),
        getAdminCookieOptions(prodReq),
        getQuantumCookieOptions(prodReq),
        getDeviceCookieOptions(prodReq),
      ]) {
        assert.equal(opts.httpOnly, true);
        assert.equal(opts.secure, true);
        assert.equal(opts.sameSite, 'lax');
        assert.equal((opts as any).partitioned, undefined, 'First-party production host must NOT set Partitioned');
      }

      const previewReq = makeReq('ais-dev-abc123.europe-west2.run.app', 'https');
      for (const opts of [
        getUserCookieOptions(previewReq),
        getAdminCookieOptions(previewReq),
        getQuantumCookieOptions(previewReq),
        getDeviceCookieOptions(previewReq),
      ]) {
        assert.equal(opts.httpOnly, true);
        assert.equal(opts.secure, true);
        assert.equal(opts.sameSite, 'none');
        assert.equal((opts as any).partitioned, true, 'AI Studio preview iframe host must keep SameSite=None; Partitioned');
      }
    });

    await test('POST /api/auth/refresh enforces CSRF origin, renews cookie, and GET /api/auth/me auto-renews near-expiry tokens', async () => {
      // Cross-site Origin must remain rejected (403)
      const csrfFail = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { cookie: sessionCookie, origin: 'https://evil.example.com' },
      });
      assert.equal(csrfFail.status, 403);

      // Same-origin refresh succeeds and emits fresh cookie
      const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { cookie: sessionCookie, origin: baseUrl },
      });
      assert.equal(refreshRes.status, 200);
      const refreshBody = (await refreshRes.json()) as any;
      assert.equal(refreshBody.ok, true);
      assert.equal(refreshBody.refreshed, true);
      assert.equal(refreshBody.expiresInSeconds, 7 * 24 * 60 * 60);
      assert.ok((refreshRes.headers.get('set-cookie') || '').includes('td_user_session='));

      // Near-expiry valid token (< 3.5 days left) triggers sliding cookie renewal on /api/auth/me
      const jwt = (await import('jsonwebtoken')).default;
      const { config } = await import('../server/config.ts');
      const nearExpiryToken = jwt.sign(
        { id: activeUserId, email: 'legacy.active@example.com', role: 'user' },
        config.jwtSecret,
        { expiresIn: '2h' }
      );
      const renewRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { cookie: `td_user_session=${nearExpiryToken}` },
      });
      assert.equal(renewRes.status, 200);
      assert.ok(
        (renewRes.headers.get('set-cookie') || '').includes('td_user_session='),
        'Expected sliding cookie renewal on /api/auth/me for near-expiry token'
      );

      // Clock tolerance accepts token issued 10s ahead of server clock
      const slightlyExpiredToken = jwt.sign(
        { id: activeUserId, email: 'legacy.active@example.com', role: 'user', exp: Math.floor(Date.now() / 1000) - 10 },
        config.jwtSecret
      );
      const tolRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { cookie: `td_user_session=${slightlyExpiredToken}` },
      });
      assert.equal(tolRes.status, 200, 'Expected 30s clockTolerance to accept slightly skewed token');

      // Genuinely expired token (-120s) is strictly rejected with 401
      const expiredToken = jwt.sign(
        { id: activeUserId, email: 'legacy.active@example.com', role: 'user', exp: Math.floor(Date.now() / 1000) - 120 },
        config.jwtSecret
      );
      const expRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { cookie: `td_user_session=${expiredToken}` },
      });
      assert.equal(expRes.status, 401);

      // Logout clears both lax and legacy partitioned cookie variants over HTTPS
      const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          host: 'app.dqianalyser.site',
          'x-forwarded-proto': 'https',
          origin: 'https://app.dqianalyser.site',
          cookie: sessionCookie,
        },
      });
      assert.equal(logoutRes.status, 200);
      const logoutCookieHeader = logoutRes.headers.get('set-cookie') || '';
      assert.ok(logoutCookieHeader.includes('td_user_session=;'), 'Expected logout to clear session cookie');
      assert.match(logoutCookieHeader, /SameSite=Lax/i);
      assert.match(logoutCookieHeader, /SameSite=None/i);
      assert.match(logoutCookieHeader, /Partitioned/i);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  await test('classifyDatabaseError distinguishes schema errors from Neon wakeup/connection errors', () => {
    const schemaErr = Object.assign(new Error('column "status" does not exist'), {
      code: '42703',
      position: '104',
    });
    const schemaInfo = db.classifyDatabaseError(schemaErr);
    assert.equal(schemaInfo.kind, 'schema');
    assert.equal(schemaInfo.httpStatus, 500);
    assert.equal(schemaInfo.errorCode, 'DATABASE_SCHEMA_ERROR');
    assert.doesNotMatch(schemaInfo.publicMessage, /neon wakeup/i);

    const summary = db.formatDatabaseErrorSummary(schemaErr);
    assert.match(summary, /kind=schema/);
    assert.match(summary, /code=42703/);
    assert.match(summary, /column=status/);
    assert.match(summary, /position=104/);

    const connErr = Object.assign(new Error('Connection terminated unexpectedly'), {
      code: '57P03',
    });
    const connInfo = db.classifyDatabaseError(connErr);
    assert.equal(connInfo.kind, 'connection');
    assert.equal(connInfo.httpStatus, 503);
    assert.equal(connInfo.errorCode, 'DATABASE_UNAVAILABLE');
    assert.match(connInfo.publicMessage, /neon wakeup/i);
  });

  await test('008 repairs NULL/blank metat5_account_ref, keeps valid refs, adds audit cols, and re-enables ledger immutability trigger', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const tmp008 = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mig008-repair-'));
    const pg008 = new PGlite(tmp008);
    try {
      await pg008.exec(`
        CREATE TABLE schema_migrations (
          version TEXT PRIMARY KEY,
          checksum TEXT,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE);
        CREATE TABLE connected_accounts (id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id));
        CREATE TABLE cashier_transactions (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id),
          tx_type TEXT,
          amount NUMERIC(18,2),
          reference_id TEXT,
          status TEXT DEFAULT 'completed'
        );
        CREATE TABLE metat5_accounts (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id),
          connected_account_id INTEGER REFERENCES connected_accounts(id),
          metat5_account_ref TEXT,
          allocated_balance NUMERIC(18,2) NOT NULL DEFAULT 0.00
        );
        CREATE TABLE metat5_sso_tickets (
          id SERIAL PRIMARY KEY,
          ticket_id TEXT UNIQUE NOT NULL,
          metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id),
          metat5_account_ref TEXT
        );
        CREATE TABLE metat5_reconciliations (
          id SERIAL PRIMARY KEY,
          metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id),
          metat5_account_ref TEXT
        );
        CREATE TABLE metat5_orders (
          id SERIAL PRIMARY KEY,
          metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id),
          metat5_account_ref TEXT
        );
        CREATE TABLE metat5_positions (
          id SERIAL PRIMARY KEY,
          metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id),
          metat5_account_ref TEXT
        );
        CREATE TABLE metat5_ledger_entries (
          id SERIAL PRIMARY KEY,
          entry_uid TEXT UNIQUE NOT NULL,
          metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id),
          metat5_account_ref TEXT,
          user_id INTEGER NOT NULL REFERENCES users(id),
          entry_type TEXT NOT NULL CHECK (entry_type IN ('allocation', 'withdrawal', 'realized_pnl', 'margin_reserve', 'margin_release', 'commission', 'swap', 'stop_out', 'adjustment')),
          amount NUMERIC(18,2) NOT NULL
        );

        CREATE OR REPLACE FUNCTION metat5_prevent_mutation() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'append-only table % cannot be modified', TG_TABLE_NAME;
        END;
        $$ LANGUAGE plpgsql;

        CREATE TRIGGER trg_metat5_ledger_no_update
        BEFORE UPDATE ON metat5_ledger_entries
        FOR EACH ROW EXECUTE FUNCTION metat5_prevent_mutation();

        INSERT INTO users (email) VALUES ('a@example.com'), ('b@example.com');
        INSERT INTO connected_accounts (user_id) VALUES (1), (1), (2);
        INSERT INTO metat5_accounts (user_id, connected_account_id, metat5_account_ref, allocated_balance) VALUES
          (1, 1, 'MT5A_VALID0000000001', 100.00),
          (1, 2, NULL, 50.00),
          (2, 3, '   ', 75.00);
        INSERT INTO metat5_sso_tickets (ticket_id, metat5_account_id, metat5_account_ref) VALUES
          ('tkt_null_ref', 2, NULL),
          ('tkt_valid_ref', 1, 'MT5A_VALID0000000001');
        INSERT INTO metat5_ledger_entries (entry_uid, metat5_account_id, metat5_account_ref, user_id, entry_type, amount) VALUES
          ('led_null', 2, NULL, 1, 'allocation', 50.00),
          ('led_blank', 3, '', 2, 'allocation', 75.00),
          ('led_valid', 1, 'MT5A_VALID0000000001', 1, 'allocation', 100.00);
      `);

      const mig008Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'migrations', '008_metat5_account_ref_and_transfer_audit.sql'),
        'utf8'
      );
      await pg008.exec(mig008Sql);

      // Valid ref preserved untouched; NULL and blank backfilled with unique MT5A_<16-HEX>
      const accts = await pg008.query<{ id: number; metat5_account_ref: string; allocated_balance: string }>(
        `SELECT id, metat5_account_ref, allocated_balance FROM metat5_accounts ORDER BY id ASC`
      );
      assert.equal(accts.rows[0].metat5_account_ref, 'MT5A_VALID0000000001');
      assert.match(accts.rows[1].metat5_account_ref, /^MT5A_[0-9A-F]{16}$/);
      assert.match(accts.rows[2].metat5_account_ref, /^MT5A_[0-9A-F]{16}$/);
      assert.notEqual(accts.rows[1].metat5_account_ref, accts.rows[2].metat5_account_ref);
      assert.equal(Number(accts.rows[1].allocated_balance), 50);

      // Child tables backfilled strictly by metat5_account_id
      const tkt = await pg008.query<{ metat5_account_ref: string }>(
        `SELECT metat5_account_ref FROM metat5_sso_tickets WHERE ticket_id = 'tkt_null_ref'`
      );
      assert.equal(tkt.rows[0].metat5_account_ref, accts.rows[1].metat5_account_ref);

      const led = await pg008.query<{ entry_uid: string; metat5_account_ref: string }>(
        `SELECT entry_uid, metat5_account_ref FROM metat5_ledger_entries ORDER BY entry_uid ASC`
      );
      assert.equal(led.rows.find((r) => r.entry_uid === 'led_null')?.metat5_account_ref, accts.rows[1].metat5_account_ref);
      assert.equal(led.rows.find((r) => r.entry_uid === 'led_blank')?.metat5_account_ref, accts.rows[2].metat5_account_ref);
      assert.equal(led.rows.find((r) => r.entry_uid === 'led_valid')?.metat5_account_ref, 'MT5A_VALID0000000001');

      // Ledger immutability trigger MUST be active again after migration
      await assert.rejects(
        () => pg008.query(`UPDATE metat5_ledger_entries SET amount = 999 WHERE entry_uid = 'led_valid'`),
        /append-only/i
      );

      // NULL insert into metat5_accounts.metat5_account_ref MUST be rejected
      await assert.rejects(
        () => pg008.query(`INSERT INTO metat5_accounts (user_id, metat5_account_ref) VALUES (1, NULL)`),
        /null|not-null/i
      );

      // transfer_in & transfer_out entry types MUST be allowed
      await pg008.query(
        `INSERT INTO metat5_ledger_entries (entry_uid, metat5_account_id, metat5_account_ref, user_id, entry_type, amount, source_account, destination_account, transfer_status)
         VALUES ('led_tin', 1, 'MT5A_VALID0000000001', 1, 'transfer_in', 25.00, $1, 'MT5A_VALID0000000001', 'completed')`,
        [accts.rows[1].metat5_account_ref]
      );

      // Idempotency: re-running 008 changes nothing
      await pg008.exec(mig008Sql);
      const acctsReRun = await pg008.query<{ id: number; metat5_account_ref: string }>(
        `SELECT id, metat5_account_ref FROM metat5_accounts ORDER BY id ASC`
      );
      assert.deepEqual(
        acctsReRun.rows.map((r) => r.metat5_account_ref),
        accts.rows.map((r) => r.metat5_account_ref)
      );

      // Schema validator confirms no missing columns on repaired tables
      const queryable = { query: (text: string, values?: unknown[]) => pg008.query(text, values as any[]) } as any;
      const report = await db.validateDatabaseSchema(queryable, 'broker');
      assert.ok(!report.missingColumns.some((c: string) => c.startsWith('metat5_ledger_entries.')));
      assert.ok(!report.missingColumns.includes('metat5_reconciliations.metat5_account_ref'));
    } finally {
      await pg008.close();
      fs.rmSync(tmp008, { recursive: true, force: true });
    }
  });

  await test('008 succeeds on legacy production metat5_orders/positions missing metat5_account_id (code 42703 regression)', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const tmpLegacy = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mig008-legacy-'));
    const pgLegacy = new PGlite(tmpLegacy);
    try {
      await pgLegacy.exec(`
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE);
        CREATE TABLE metat5_accounts (id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), metat5_account_ref TEXT);
        -- Exact production-like metat5_orders with metat5_account_ref and NO metat5_account_id column
        CREATE TABLE metat5_orders (
          id BIGSERIAL PRIMARY KEY,
          order_uid TEXT NOT NULL UNIQUE,
          metat5_account_ref TEXT,
          user_id INTEGER NOT NULL REFERENCES users(id)
        );
        CREATE TABLE metat5_positions (
          id BIGSERIAL PRIMARY KEY,
          position_uid TEXT NOT NULL UNIQUE,
          metat5_account_ref TEXT,
          user_id INTEGER NOT NULL REFERENCES users(id)
        );
        INSERT INTO users (email) VALUES ('prod.legacy@example.com');
        INSERT INTO metat5_accounts (user_id, metat5_account_ref) VALUES (1, 'MT5A_PRODLEGACY0001');
        INSERT INTO metat5_orders (order_uid, metat5_account_ref, user_id) VALUES ('ord_legacy_1', 'MT5A_PRODLEGACY0001', 1);
      `);

      const mig008Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'migrations', '008_metat5_account_ref_and_transfer_audit.sql'),
        'utf8'
      );
      await pgLegacy.exec(mig008Sql);

      const ord = await pgLegacy.query<{ metat5_account_ref: string }>(
        `SELECT metat5_account_ref FROM metat5_orders WHERE order_uid = 'ord_legacy_1'`
      );
      assert.equal(ord.rows[0].metat5_account_ref, 'MT5A_PRODLEGACY0001');

      const migRow = await pgLegacy.query<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version = '008_metat5_account_ref_and_transfer_audit.sql'`
      );
      assert.equal(migRow.rows.length, 1);
    } finally {
      await pgLegacy.close();
      fs.rmSync(tmpLegacy, { recursive: true, force: true });
    }
  });

  await test('009 repairs legacy NOT NULL account_uid and jti columns (text variant, idempotent)', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const tmp009Text = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mig009-text-'));
    const pg009 = new PGlite(tmp009Text);
    try {
      await pg009.exec(`
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE);
        CREATE TABLE metat5_accounts (
          id SERIAL PRIMARY KEY,
          account_uid TEXT NOT NULL,
          metat5_account_ref TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id)
        );
        CREATE TABLE metat5_sso_tickets (
          id BIGSERIAL PRIMARY KEY,
          jti TEXT NOT NULL,
          ticket_id TEXT NOT NULL UNIQUE,
          ticket_hash TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id),
          metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id),
          metat5_account_ref TEXT NOT NULL
        );
        INSERT INTO users (email) VALUES ('mig009.text@example.com');
        INSERT INTO metat5_accounts (account_uid, metat5_account_ref, user_id)
          VALUES ('LEGACY_UID_1', 'MT5A_LEGACY000001', 1);
        INSERT INTO metat5_accounts (account_uid, metat5_account_ref, user_id)
          VALUES ('', 'MT5A_BLANKUID0002', 1);
        INSERT INTO metat5_sso_tickets (jti, ticket_id, ticket_hash, user_id, metat5_account_id, metat5_account_ref)
          VALUES ('', 'm5sso_blank_1', 'hash_blank_1', 1, 1, 'MT5A_LEGACY000001');
      `);

      const mig009Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'migrations', '009_metat5_legacy_account_uid_jti_repair.sql'),
        'utf8'
      );
      await pg009.exec(mig009Sql);
      // Re-run to verify idempotency
      await pg009.exec(mig009Sql);

      // Existing non-empty value preserved; blank value deterministically backfilled
      const accts = await pg009.query<{ metat5_account_ref: string; account_uid: string }>(
        `SELECT metat5_account_ref, account_uid FROM metat5_accounts ORDER BY id ASC`
      );
      assert.equal(accts.rows[0].account_uid, 'LEGACY_UID_1');
      assert.equal(accts.rows[1].account_uid, 'MT5A_BLANKUID0002');

      // Blank jti backfilled with non-empty value
      const tickets = await pg009.query<{ ticket_id: string; jti: string }>(
        `SELECT ticket_id, jti FROM metat5_sso_tickets WHERE ticket_id = 'm5sso_blank_1'`
      );
      assert.ok(tickets.rows[0].jti.trim().length > 0);

      // INSERT omitting account_uid and jti must now succeed via DEFAULT safeguards
      const insAcct = await pg009.query<{ account_uid: string }>(
        `INSERT INTO metat5_accounts (metat5_account_ref, user_id) VALUES ('MT5A_OMITTED00003', 1) RETURNING account_uid`
      );
      assert.ok(insAcct.rows[0].account_uid.trim().length > 0);

      const insTicket = await pg009.query<{ jti: string }>(
        `INSERT INTO metat5_sso_tickets (ticket_id, ticket_hash, user_id, metat5_account_id, metat5_account_ref)
         VALUES ('m5sso_omitted_2', 'hash_omitted_2', 1, 1, 'MT5A_LEGACY000001') RETURNING jti`
      );
      assert.ok(insTicket.rows[0].jti.trim().length > 0);

      const migRow = await pg009.query<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version = '009_metat5_legacy_account_uid_jti_repair.sql'`
      );
      assert.equal(migRow.rows.length, 1);
    } finally {
      await pg009.close();
      fs.rmSync(tmp009Text, { recursive: true, force: true });
    }
  });

  await test('009 repairs legacy NOT NULL account_uid and jti columns (uuid variant)', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const tmp009Uuid = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mig009-uuid-'));
    const pg009 = new PGlite(tmp009Uuid);
    try {
      await pg009.exec(`
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE);
        CREATE TABLE metat5_accounts (
          id SERIAL PRIMARY KEY,
          account_uid UUID NOT NULL,
          metat5_account_ref TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id)
        );
        CREATE TABLE metat5_sso_tickets (
          id BIGSERIAL PRIMARY KEY,
          jti UUID NOT NULL,
          ticket_id TEXT NOT NULL UNIQUE,
          ticket_hash TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id),
          metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id),
          metat5_account_ref TEXT NOT NULL
        );
        INSERT INTO users (email) VALUES ('mig009.uuid@example.com');
      `);

      const mig009Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'migrations', '009_metat5_legacy_account_uid_jti_repair.sql'),
        'utf8'
      );
      await pg009.exec(mig009Sql);

      // INSERT omitting uuid account_uid and jti succeeds via gen_random_uuid() default
      const insAcct = await pg009.query<{ id: number; account_uid: string }>(
        `INSERT INTO metat5_accounts (metat5_account_ref, user_id) VALUES ('MT5A_UUIDTEST0001', 1) RETURNING id, account_uid`
      );
      assert.match(insAcct.rows[0].account_uid, /^[0-9a-f-]{36}$/i);

      const insTicket = await pg009.query<{ jti: string }>(
        `INSERT INTO metat5_sso_tickets (ticket_id, ticket_hash, user_id, metat5_account_id, metat5_account_ref)
         VALUES ('m5sso_uuid_1', 'hash_uuid_1', 1, $1, 'MT5A_UUIDTEST0001') RETURNING jti`,
        [insAcct.rows[0].id]
      );
      assert.match(insTicket.rows[0].jti, /^[0-9a-f-]{36}$/i);
    } finally {
      await pg009.close();
      fs.rmSync(tmp009Uuid, { recursive: true, force: true });
    }
  });

  await test('010 repairs legacy NOT NULL code_hash, jti default, and unused NOT NULL columns on metat5_sso_tickets (idempotent)', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const tmp010 = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mig010-'));
    const pg010 = new PGlite(tmp010);
    try {
      await pg010.exec(`
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE);
        CREATE TABLE metat5_accounts (
          id SERIAL PRIMARY KEY,
          account_uid TEXT NOT NULL,
          metat5_account_ref TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id)
        );
        CREATE TABLE metat5_sso_tickets (
          id BIGSERIAL PRIMARY KEY,
          jti TEXT NOT NULL,
          code_hash TEXT NOT NULL,
          legacy_unused_col TEXT NOT NULL,
          ticket_id TEXT NOT NULL UNIQUE,
          ticket_hash TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id),
          metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id),
          metat5_account_ref TEXT NOT NULL
        );
        INSERT INTO users (email) VALUES ('mig010@example.com');
        INSERT INTO metat5_accounts (account_uid, metat5_account_ref, user_id)
          VALUES ('MT5A_MIG010000001', 'MT5A_MIG010000001', 1);
        INSERT INTO metat5_sso_tickets (jti, code_hash, legacy_unused_col, ticket_id, ticket_hash, user_id, metat5_account_id, metat5_account_ref)
          VALUES
            ('11111111-1111-4111-8111-111111111111', 'existing_code_hash_1', 'keep_me', 'm5sso_existing_1', 'ticket_hash_1', 1, 1, 'MT5A_MIG010000001'),
            ('22222222-2222-4222-8222-222222222222', '', 'keep_me_2', 'm5sso_blank_2', 'ticket_hash_2', 1, 1, 'MT5A_MIG010000001');
      `);

      const mig010Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'migrations', '010_metat5_sso_tickets_code_hash_repair.sql'),
        'utf8'
      );
      await pg010.exec(mig010Sql);
      // Re-run to verify idempotency
      await pg010.exec(mig010Sql);

      // Existing non-empty code_hash preserved; blank code_hash backfilled from ticket_hash
      const rows = await pg010.query<{ ticket_id: string; code_hash: string }>(
        `SELECT ticket_id, code_hash FROM metat5_sso_tickets ORDER BY id ASC`
      );
      assert.equal(rows.rows[0].code_hash, 'existing_code_hash_1');
      assert.equal(rows.rows[1].code_hash, 'ticket_hash_2');

      // Insert explicitly setting code_hash = ticketHash (omitting legacy_unused_col & jti) must succeed
      const ins1 = await pg010.query<{ jti: string; code_hash: string }>(
        `INSERT INTO metat5_sso_tickets (code_hash, ticket_id, ticket_hash, user_id, metat5_account_id, metat5_account_ref)
         VALUES ('sha256_new_ticket_3', 'm5sso_new_3', 'sha256_new_ticket_3', 1, 1, 'MT5A_MIG010000001')
         RETURNING jti, code_hash`
      );
      assert.ok(ins1.rows[0].jti.trim().length > 0);
      assert.equal(ins1.rows[0].code_hash, 'sha256_new_ticket_3');

      // Insert omitting code_hash, jti, and legacy_unused_col must also never throw 23502
      const ins2 = await pg010.query<{ jti: string; code_hash: string | null }>(
        `INSERT INTO metat5_sso_tickets (ticket_id, ticket_hash, user_id, metat5_account_id, metat5_account_ref)
         VALUES ('m5sso_new_4', 'sha256_new_ticket_4', 1, 1, 'MT5A_MIG010000001')
         RETURNING jti, code_hash`
      );
      assert.ok(ins2.rows[0].jti.trim().length > 0);

      const migRow = await pg010.query<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version = '010_metat5_sso_tickets_code_hash_repair.sql'`
      );
      assert.equal(migRow.rows.length, 1);
    } finally {
      await pg010.close();
      fs.rmSync(tmp010, { recursive: true, force: true });
    }
  });

  await test('validateDatabaseSchema executes catalog queries sequentially on a single PoolClient', async () => {
    const client = await pool.connect();
    try {
      let inFlight = 0;
      let maxConcurrent = 0;
      const origQuery = client.query.bind(client);
      const wrappedClient = {
        query: async (...args: any[]) => {
          inFlight++;
          if (inFlight > maxConcurrent) maxConcurrent = inFlight;
          try {
            return await (origQuery as any)(...args);
          } finally {
            inFlight--;
          }
        },
      } as any;

      const report = await db.validateDatabaseSchema(wrappedClient, 'broker');
      assert.equal(maxConcurrent, 1, `Expected sequential PoolClient queries, saw maxConcurrent=${maxConcurrent}`);
      assert.equal(report.brokerOk, true);
    } finally {
      client.release();
    }
  });

  await test('011 repairs legacy NOT NULL metat5_accounts.account_mode (text + CHECK, idempotent)', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const tmp011 = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mig011-'));
    const pg011 = new PGlite(tmp011);
    try {
      await pg011.exec(`
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE);
        CREATE TABLE metat5_accounts (
          id SERIAL PRIMARY KEY,
          account_uid TEXT NOT NULL,
          metat5_account_ref TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id),
          is_virtual BOOLEAN NOT NULL DEFAULT FALSE,
          account_mode TEXT NOT NULL
        );
        INSERT INTO users (email) VALUES ('mig011@example.com');
        INSERT INTO metat5_accounts (account_uid, metat5_account_ref, user_id, is_virtual, account_mode)
          VALUES
            ('MT5A_MIG011000001', 'MT5A_MIG011000001', 1, TRUE, 'demo'),
            ('MT5A_MIG011000002', 'MT5A_MIG011000002', 1, TRUE, ''),
            ('MT5A_MIG011000003', 'MT5A_MIG011000003', 1, FALSE, '');
        ALTER TABLE metat5_accounts ADD CONSTRAINT chk_test_account_mode CHECK (account_mode IN ('demo', 'real', ''));
      `);

      const mig011Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'migrations', '011_metat5_accounts_account_mode_repair.sql'),
        'utf8'
      );
      await pg011.exec(mig011Sql);
      // Re-run to verify idempotency
      await pg011.exec(mig011Sql);

      const rows = await pg011.query<{ metat5_account_ref: string; account_mode: string }>(
        `SELECT metat5_account_ref, account_mode FROM metat5_accounts ORDER BY id ASC`
      );
      assert.equal(rows.rows[0].account_mode, 'demo');
      assert.equal(rows.rows[1].account_mode, 'demo');
      assert.equal(rows.rows[2].account_mode, 'real');

      // INSERT omitting account_mode must succeed via DEFAULT without 23502
      const insOmitted = await pg011.query<{ account_mode: string }>(
        `INSERT INTO metat5_accounts (account_uid, metat5_account_ref, user_id, is_virtual)
         VALUES ('MT5A_MIG011000004', 'MT5A_MIG011000004', 1, FALSE)
         RETURNING account_mode`
      );
      assert.equal(insOmitted.rows[0].account_mode, 'real');

      const migRow = await pg011.query<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version = '011_metat5_accounts_account_mode_repair.sql'`
      );
      assert.equal(migRow.rows.length, 1);
    } finally {
      await pg011.close();
      fs.rmSync(tmp011, { recursive: true, force: true });
    }
  });

  await test('011 repairs legacy NOT NULL metat5_accounts.account_mode (uppercase ENUM variant)', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const tmp011Enum = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mig011-enum-'));
    const pg011 = new PGlite(tmp011Enum);
    try {
      await pg011.exec(`
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE);
        CREATE TYPE legacy_account_mode_enum AS ENUM ('DEMO', 'REAL');
        CREATE TABLE metat5_accounts (
          id SERIAL PRIMARY KEY,
          account_uid TEXT NOT NULL,
          metat5_account_ref TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id),
          is_virtual BOOLEAN NOT NULL DEFAULT FALSE,
          account_mode legacy_account_mode_enum
        );
        INSERT INTO users (email) VALUES ('mig011.enum@example.com');
        INSERT INTO metat5_accounts (account_uid, metat5_account_ref, user_id, is_virtual, account_mode)
          VALUES
            ('MT5A_ENUM00000001', 'MT5A_ENUM00000001', 1, TRUE, NULL),
            ('MT5A_ENUM00000002', 'MT5A_ENUM00000002', 1, FALSE, NULL);
        ALTER TABLE metat5_accounts ALTER COLUMN account_mode DROP DEFAULT;
      `);

      const mig011Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'migrations', '011_metat5_accounts_account_mode_repair.sql'),
        'utf8'
      );
      await pg011.exec(mig011Sql);

      const rows = await pg011.query<{ account_mode: string }>(
        `SELECT account_mode::text AS account_mode FROM metat5_accounts ORDER BY id ASC`
      );
      assert.equal(rows.rows[0].account_mode, 'DEMO');
      assert.equal(rows.rows[1].account_mode, 'REAL');

      const insOmitted = await pg011.query<{ account_mode: string }>(
        `INSERT INTO metat5_accounts (account_uid, metat5_account_ref, user_id, is_virtual)
         VALUES ('MT5A_ENUM00000003', 'MT5A_ENUM00000003', 1, FALSE)
         RETURNING account_mode::text AS account_mode`
      );
      assert.equal(insOmitted.rows[0].account_mode, 'REAL');
    } finally {
      await pg011.close();
      fs.rmSync(tmp011Enum, { recursive: true, force: true });
    }
  });

  await test('012 reconciles stale non-null metat5_accounts.account_mode safely (text + ENUM + cross-env guard)', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const tmp012 = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mig012-text-'));
    const pg012 = new PGlite(tmp012);
    try {
      await pg012.exec(`
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE);
        CREATE TABLE connected_accounts (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id),
          is_virtual BOOLEAN NOT NULL DEFAULT FALSE
        );
        CREATE TABLE metat5_accounts (
          id SERIAL PRIMARY KEY,
          metat5_account_ref TEXT NOT NULL,
          user_id INTEGER NOT NULL REFERENCES users(id),
          connected_account_id INTEGER REFERENCES connected_accounts(id),
          is_virtual BOOLEAN NOT NULL DEFAULT FALSE,
          account_mode TEXT NOT NULL DEFAULT 'real',
          allocated_balance NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
          account_event_seq BIGINT
        );
        INSERT INTO users (email) VALUES ('mig012@example.com');
        INSERT INTO connected_accounts (user_id, is_virtual) VALUES
          (1, TRUE),  -- id 1: demo
          (1, FALSE), -- id 2: real
          (1, FALSE); -- id 3: real (deliberate cross-env mismatch target)
        INSERT INTO metat5_accounts (metat5_account_ref, user_id, connected_account_id, is_virtual, account_mode, allocated_balance, account_event_seq)
          VALUES
            ('MT5A_3B7623A62B26C58C', 1, 1, TRUE, 'real', 10000.00, NULL),
            ('MT5A_3B7623A62B26C58D', 1, 2, FALSE, 'demo', 2.50, 4),
            ('MT5A_3B7623A62B26C58E', 1, 3, TRUE, 'real', 50.00, 0),
            ('MT5A_3B7623A62B26C58F', 1, NULL, TRUE, 'custom_legacy', 0.00, 0);
      `);

      const mig012Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'migrations', '012_metat5_accounts_mode_reconcile.sql'),
        'utf8'
      );
      await pg012.exec(mig012Sql);
      await pg012.exec(mig012Sql);

      const rows = await pg012.query<{
        metat5_account_ref: string;
        is_virtual: boolean;
        account_mode: string;
        allocated_balance: string;
        account_event_seq: string;
      }>(
        `SELECT metat5_account_ref, is_virtual, account_mode, allocated_balance::text, account_event_seq::text
           FROM metat5_accounts ORDER BY id ASC`
      );
      assert.equal(rows.rows.length, 4);
      assert.equal(rows.rows[0].metat5_account_ref, 'MT5A_3B7623A62B26C58C');
      assert.equal(rows.rows[0].account_mode, 'demo');
      assert.equal(rows.rows[0].is_virtual, true);
      assert.equal(rows.rows[0].allocated_balance, '10000.00');
      assert.equal(rows.rows[0].account_event_seq, '0');
      assert.equal(rows.rows[1].account_mode, 'real');
      assert.equal(rows.rows[1].is_virtual, false);
      assert.equal(rows.rows[1].allocated_balance, '2.50');
      assert.equal(rows.rows[1].account_event_seq, '4');
      assert.equal(rows.rows[2].account_mode, 'real');
      assert.equal(rows.rows[2].allocated_balance, '50.00');
      assert.equal(rows.rows[3].account_mode, 'custom_legacy');

      const migRow = await pg012.query<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version = '012_metat5_accounts_mode_reconcile.sql'`
      );
      assert.equal(migRow.rows.length, 1);

      const uqIdx = await pg012.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'metat5_accounts' AND indexname = 'idx_metat5_accounts_ref_uq'`
      );
      assert.equal(uqIdx.rows.length, 1);
    } finally {
      await pg012.close();
      fs.rmSync(tmp012, { recursive: true, force: true });
    }
  });

  await test('012 reconciles stale non-null metat5_accounts.account_mode (uppercase ENUM variant)', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const tmp012Enum = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mig012-enum-'));
    const pg012 = new PGlite(tmp012Enum);
    try {
      await pg012.exec(`
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE);
        CREATE TYPE legacy_mode_012 AS ENUM ('DEMO', 'REAL');
        CREATE TABLE metat5_accounts (
          id SERIAL PRIMARY KEY,
          metat5_account_ref TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id),
          is_virtual BOOLEAN NOT NULL DEFAULT FALSE,
          account_mode legacy_mode_012 NOT NULL DEFAULT 'REAL'
        );
        INSERT INTO users (email) VALUES ('mig012.enum@example.com');
        INSERT INTO metat5_accounts (metat5_account_ref, user_id, is_virtual, account_mode)
          VALUES
            ('MT5A_ENUM01200001', 1, TRUE, 'REAL'),
            ('MT5A_ENUM01200002', 1, FALSE, 'DEMO');
      `);

      const mig012Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'migrations', '012_metat5_accounts_mode_reconcile.sql'),
        'utf8'
      );
      await pg012.exec(mig012Sql);

      const rows = await pg012.query<{ account_mode: string }>(
        `SELECT account_mode::text AS account_mode FROM metat5_accounts ORDER BY id ASC`
      );
      assert.equal(rows.rows[0].account_mode, 'DEMO');
      assert.equal(rows.rows[1].account_mode, 'REAL');
    } finally {
      await pg012.close();
      fs.rmSync(tmp012Enum, { recursive: true, force: true });
    }
  });

  await pool.end();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log(`\nSchema Compatibility Results: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
  process.exit(1);
});
