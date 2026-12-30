import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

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
  // on both core tables and pre-existing metat5_* tables, with existing users/orders/tickets.
  const activePass = 'StrongPass#2026!';
  const activeHash = await hashPasswordArgon2id(activePass);

  await pool.query(`
    CREATE TABLE application_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO application_settings (key, value_json) VALUES
      ('fresh_start_wipe_2026_12_02_v1', '{"completedAt":"2026-12-02T00:00:00.000Z","version":1}'),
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
      opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy smart_alerts missing status column
    CREATE TABLE smart_alerts (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy analysis_sessions missing status column
    CREATE TABLE analysis_sessions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Legacy bot_execution_runs missing status column
    CREATE TABLE bot_execution_runs (
      run_id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      max_trades INTEGER NOT NULL DEFAULT 3,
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

    -- Legacy metat5_sso_tickets missing status & issued_at columns (prime suspect for 004:129 error!)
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
  `);

  const activeUserRes = await pool.query<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, virtual_workspace_balance)
     VALUES ($1, $2, 'Legacy Active Trader', 12345.67) RETURNING id`,
    ['legacy.active@example.com', activeHash]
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

  await pool.query(
    `INSERT INTO virtual_orders (user_id, symbol, side, stake) VALUES ($1, '1HZ100V', 'BUY', 25.00)`,
    [activeUserId]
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

  await test('ensureDatabaseSchema upgrades legacy tables missing status without errors or data loss', async () => {
    await db.ensureDatabaseSchema();

    const userRow = await db.queryOne<any>(
      `SELECT id, status, virtual_workspace_balance FROM users WHERE id = $1`,
      [activeUserId]
    );
    assert.equal(userRow.status, 'active');
    assert.equal(Number(userRow.virtual_workspace_balance), 12345.67);

    const orderRow = await db.queryOne<any>(
      `SELECT status, stake FROM virtual_orders WHERE user_id = $1`,
      [activeUserId]
    );
    assert.equal(orderRow.status, 'OPEN');
    assert.equal(Number(orderRow.stake), 25);

    const acctRow = await db.queryOne<any>(
      `SELECT status, allocated_balance FROM metat5_accounts WHERE id = $1`,
      [acctId]
    );
    assert.equal(acctRow.status, 'active');
    assert.equal(Number(acctRow.allocated_balance), 250.5);

    const tickets = await db.query<any>(
      `SELECT ticket_id, status FROM metat5_sso_tickets ORDER BY ticket_id ASC`
    );
    const byId = Object.fromEntries(tickets.map((t: any) => [t.ticket_id, t.status]));
    assert.equal(byId.t_issued, 'issued');
    assert.equal(byId.t_redeemed, 'redeemed');
    assert.equal(byId.t_revoked, 'revoked');
    assert.equal(byId.t_expired, 'expired');

    const migrationRow = await db.queryOne<any>(
      `SELECT version FROM schema_migrations WHERE version = '004_metat5_integration.sql'`
    );
    assert.equal(migrationRow?.version, '004_metat5_integration.sql');
  });

  await test('004_metat5_integration.sql is idempotent when re-executed', async () => {
    const sqlPath = path.resolve(process.cwd(), 'server', 'migrations', '004_metat5_integration.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    await pool.query(sql);

    const countRow = await db.queryOne<any>(`SELECT COUNT(*)::int AS c FROM metat5_sso_tickets`);
    assert.equal(countRow.c, 4);
  });

  // Mark suspended & closed users using real DB status column
  await db.execute(`UPDATE users SET status = 'suspended' WHERE id = $1`, [suspendedUserRes.rows[0].id]);
  await db.execute(`UPDATE users SET status = 'closed' WHERE id = $1`, [closedUserRes.rows[0].id]);

  // Mount authRoutes on an ephemeral HTTP server
  const app = express();
  app.use(express.json());
  app.use('/api', authRoutes);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await test('POST /api/auth/login succeeds for valid existing user and sets session cookie', async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'legacy.active@example.com', password: activePass }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      assert.equal(body.ok, true);
      assert.equal(body.user.email, 'legacy.active@example.com');
      const setCookie = res.headers.get('set-cookie') || '';
      assert.ok(setCookie.includes('td_user_session='), 'Expected session cookie');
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

    await test('POST /api/auth/login blocks suspended user with 403', async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'legacy.suspended@example.com', password: activePass }),
      });
      assert.equal(res.status, 403);
      const body = (await res.json()) as any;
      assert.match(String(body.error), /suspended/i);
    });

    await test('POST /api/auth/login blocks closed user with 403', async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'legacy.closed@example.com', password: activePass }),
      });
      assert.equal(res.status, 403);
      const body = (await res.json()) as any;
      assert.match(String(body.error), /closed/i);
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
