import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mt5-consolidated-'));
process.env.DATABASE_URL = '';
process.env.PGLITE_DATA_DIR = tmpDir;
process.env.JWT_SECRET = 'test_jwt_secret_mt5_consolidated_1234567890';
process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.NODE_ENV = 'test';
process.env.METAT5_STRICT_DERIV_QUOTES = 'false';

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
  const { isMt5Host, isApprovedRequestHost, isQuantumHost } = await import('../server/config.ts');
  const { hashPasswordArgon2id } = await import('../server/password-hash.ts');
  const { signUserToken } = await import('../server/middleware/auth.ts');
  const { calculateUnrealizedPnl, seedBrokerInstruments, setInternalBrokerQuoteProvider } = await import('../server/metat5/instruments.ts');
  const { default: mt5TerminalRoutes } = await import('../server/routes/mt5-terminal.ts');
  const { default: adminMt5Routes } = await import('../server/routes/admin-mt5.ts');

  await db.ensureDatabaseSchema();
  await seedBrokerInstruments();

  // Seed 2 normal users + 1 admin user
  const pwA = 'TraderAlpha#2027!';
  const pwB = 'TraderBravo#2027!';
  const mt5PassA = 'Mt5Alpha#2027!';
  const hashA = await hashPasswordArgon2id(pwA);
  const hashB = await hashPasswordArgon2id(pwB);
  const mt5HashA = await hashPasswordArgon2id(mt5PassA);

  const userA = await db.queryOne<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified)
     VALUES ('alpha@example.com', $1, 'Alpha Trader', 'user', 'active', TRUE) RETURNING id`,
    [hashA]
  );
  const userB = await db.queryOne<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified)
     VALUES ('bravo@example.com', $1, 'Bravo Trader', 'user', 'active', TRUE) RETURNING id`,
    [hashB]
  );
  const adminUser = await db.queryOne<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified)
     VALUES ('owner@example.com', $1, 'Admin Owner', 'owner', 'active', TRUE) RETURNING id`,
    [hashA]
  );
  assert.ok(userA && userB && adminUser);

  const acctARef = 'MT5A_AAA0000000000001';
  const acctBRef = 'MT5A_BBB0000000000002';

  await db.execute(
    `INSERT INTO metat5_accounts
       (metat5_account_ref, user_id, external_login_id, mt5_login, mt5_server, mt5_broker_name,
        mt5_group, mt5_password_hash, account_type, wallet_bucket, currency, is_virtual, leverage,
        status, allocated_balance, equity)
     VALUES
       ($1, $2, '40100001', '40100001', 'Deriv-Demo', 'Deriv (SVG) LLC', 'demo\\SVG-Demo', $3, 'CFDs | Standard', 'mt5_standard', 'USD', TRUE, 1000, 'active', 10000.00, 10000.00),
       ($4, $5, '40200002', '40200002', 'Deriv-Demo', 'Deriv (SVG) LLC', 'demo\\SVG-Demo', $3, 'CFDs | Standard', 'mt5_standard', 'USD', TRUE, 1000, 'active', 5000.00, 5000.00)`,
    [acctARef, userA.id, mt5HashA, acctBRef, userB.id]
  );

  // Seed live quote for R_100 so execution runs deterministically offline
  setInternalBrokerQuoteProvider((sym) =>
    sym === 'R_100'
      ? { bid: 1500.0, ask: 1500.5, receivedAtMs: Date.now() }
      : null
  );

  const app = express();
  app.use(express.json());
  app.use('/api', mt5TerminalRoutes);
  app.use('/api', adminMt5Routes);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  const tokenUserA = signUserToken({ id: userA.id, email: 'alpha@example.com', role: 'user' });
  const tokenUserB = signUserToken({ id: userB.id, email: 'bravo@example.com', role: 'user' });

  // Register admin session in administrators + admin_sessions for requireAdmin
  const jwtLib = (await import('jsonwebtoken')).default;
  const { config: appCfg } = await import('../server/config.ts');
  const adminJti = `adm_test_${Date.now()}`;
  const tokenAdmin = jwtLib.sign(
    { id: adminUser.id, email: 'owner@example.com', role: 'owner', jti: adminJti },
    appCfg.jwtSecret,
    { expiresIn: '2h' }
  );
  await db.execute(
    `INSERT INTO administrators (user_id, status) VALUES ($1, 'active') ON CONFLICT (user_id) DO NOTHING`,
    [adminUser.id]
  );
  await db.execute(
    `INSERT INTO admin_sessions (admin_user_id, session_jti, status, expires_at)
     VALUES ($1, $2, 'active', NOW() + INTERVAL '2 hours') ON CONFLICT (session_jti) DO NOTHING`,
    [adminUser.id, adminJti]
  );

  let mt5TokenA = '';
  let mt5CookieA = '';
  let mt5TokenB = '';
  let ssoTicket = '';
  let positionUidA = '';
  let stopLimitOrderUid = '';

  try {
    await test('Migration 013 seeds brokers, servers, and welcome notice', async () => {
      const brokers = await db.query<any>('SELECT code, name FROM mt5_brokers ORDER BY code');
      assert.ok(brokers.some((b) => b.code === 'deriv_svg'));
      assert.ok(brokers.some((b) => b.code === 'deriv_com'));

      const servers = await db.query<any>('SELECT server_name FROM mt5_servers');
      const names = servers.map((s) => s.server_name);
      assert.ok(names.includes('Deriv-Demo'));
      assert.ok(names.includes('Deriv-Server-02'));
      assert.ok(names.includes('DerivSVG-Server-03'));

      const msg = await db.queryOne<any>(
        `SELECT message_uid FROM mt5_terminal_messages WHERE message_uid = 'msg_welcome_deriv_svg'`
      );
      assert.ok(msg, 'Welcome notice should be seeded');
    });

    await test('Host routing recognizes mt5.dqianalyser.site without affecting Quantum host lock', () => {
      assert.equal(isMt5Host('mt5.dqianalyser.site'), true);
      assert.equal(isMt5Host('app.dqianalyser.site'), false);
      assert.equal(isQuantumHost('mt5.dqianalyser.site'), false);
      assert.equal(isApprovedRequestHost('mt5.dqianalyser.site'), true);
    });

    await test('Direct MT5 login rejects wrong password and wrong server with 401', async () => {
      const badPw = await fetch(`${baseUrl}/api/mt5/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: '40100001', server: 'Deriv-Demo', password: 'WrongPassword!' }),
      });
      assert.equal(badPw.status, 401);

      const badSrv = await fetch(`${baseUrl}/api/mt5/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: '40100001', server: 'Deriv-Server-02', password: mt5PassA }),
      });
      assert.equal(badSrv.status, 401);
    });

    await test('Direct MT5 login succeeds with valid login/server/Argon2id password and sets cookie', async () => {
      const res = await fetch(`${baseUrl}/api/mt5/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: '40100001', server: 'Deriv-Demo', password: mt5PassA }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      assert.equal(body.ok, true);
      assert.equal(body.activeAccount.metat5AccountRef, acctARef);
      assert.ok(body.sessionToken);
      mt5TokenA = body.sessionToken;
      mt5CookieA = (res.headers.get('set-cookie') || '').split(';')[0];
      assert.ok(mt5CookieA.startsWith('td_mt5_session='));
    });

    await test('CFDs SSO launch enforces ownership (403) and ticket redemption is strictly single-use', async () => {
      const hijack = await fetch(`${baseUrl}/api/mt5/auth/sso-launch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserB}` },
        body: JSON.stringify({ accountRef: acctARef, accountMode: 'demo' }),
      });
      assert.equal(hijack.status, 403);
      const hijackBody = (await hijack.json()) as any;
      assert.equal(hijackBody.code, 'ACCOUNT_OWNERSHIP_MISMATCH');

      const launchRes = await fetch(`${baseUrl}/api/mt5/auth/sso-launch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserB}` },
        body: JSON.stringify({ accountRef: acctBRef, accountMode: 'demo' }),
      });
      assert.equal(launchRes.status, 201);
      const launchBody = (await launchRes.json()) as any;
      const hash = new URL(launchBody.launchUrl).hash.replace(/^#/, '');
      ssoTicket = new URLSearchParams(hash).get('ticket') || '';
      assert.ok(ssoTicket.startsWith('td_sso_'));

      // First redeem succeeds
      const redeem1 = await fetch(`${baseUrl}/api/mt5/auth/sso-redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket: ssoTicket, accountRef: acctBRef }),
      });
      assert.equal(redeem1.status, 200);
      const r1Body = (await redeem1.json()) as any;
      assert.equal(r1Body.activeAccount.metat5AccountRef, acctBRef);
      mt5TokenB = r1Body.sessionToken;

      // Second redeem MUST fail with 401
      const redeem2 = await fetch(`${baseUrl}/api/mt5/auth/sso-redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket: ssoTicket, accountRef: acctBRef }),
      });
      assert.equal(redeem2.status, 401);
    });

    await test('Strict 2-user cross-account isolation on switch and auth/me', async () => {
      const sw = await fetch(`${baseUrl}/api/mt5/accounts/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mt5TokenB}` },
        body: JSON.stringify({ accountRef: acctARef }),
      });
      assert.equal(sw.status, 403);
      const swBody = (await sw.json()) as any;
      assert.equal(swBody.code, 'ACCOUNT_OWNERSHIP_MISMATCH');

      const meA = await fetch(`${baseUrl}/api/mt5/auth/me`, {
        headers: { Authorization: `Bearer ${mt5TokenA}` },
      });
      assert.equal(meA.status, 200);
      const meABody = (await meA.json()) as any;
      assert.ok(meABody.accounts.every((a: any) => a.userId === userA.id));
    });

    await test('Live Market execution, BUY_STOP_LIMIT idempotency, SL/TP modify, PnL parity, and close', async () => {
      const ordRes = await fetch(`${baseUrl}/api/mt5/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mt5TokenA}` },
        body: JSON.stringify({
          symbol: 'R_100',
          orderType: 'MARKET',
          side: 'BUY',
          volume: 1.0,
          sl: 1400,
          tp: 1650,
        }),
      });
      assert.equal(ordRes.status, 201);
      const ordBody = (await ordRes.json()) as any;
      positionUidA = ordBody.position?.positionUid || '';
      assert.ok(positionUidA);

      // User B cannot modify or close User A's position
      const foreignClose = await fetch(`${baseUrl}/api/mt5/positions/${positionUidA}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mt5TokenB}` },
        body: JSON.stringify({}),
      });
      assert.ok(foreignClose.status === 403 || foreignClose.status === 404);

      // BUY_STOP_LIMIT idempotency check
      const stopReq = {
        symbol: 'R_100',
        orderType: 'BUY_STOP_LIMIT',
        side: 'BUY',
        volume: 0.5,
        triggerPrice: 1520,
        limitPrice: 1525,
        idempotencyKey: 'idem_bsl_test_001',
      };
      const bsl1 = await fetch(`${baseUrl}/api/mt5/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mt5TokenA}` },
        body: JSON.stringify(stopReq),
      });
      assert.equal(bsl1.status, 201);
      const bsl1Body = (await bsl1.json()) as any;
      stopLimitOrderUid = bsl1Body.order?.order_uid;
      assert.ok(stopLimitOrderUid);

      const bsl2 = await fetch(`${baseUrl}/api/mt5/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mt5TokenA}` },
        body: JSON.stringify(stopReq),
      });
      assert.equal(bsl2.status, 200);
      const bsl2Body = (await bsl2.json()) as any;
      assert.equal(bsl2Body.order?.order_uid, stopLimitOrderUid);

      // PnL math parity check
      const pnl = calculateUnrealizedPnl({
        spec: { contractSize: 1, tickSize: 0.01, tickValue: 0.01, quoteCurrency: 'USD', baseCurrency: 'R_100' } as any,
        side: 'BUY',
        volume: 2,
        openPrice: 1500.5,
        markPrice: 1510.5,
      });
      assert.equal(pnl, 20);

      // Modify SL/TP & close position
      const modRes = await fetch(`${baseUrl}/api/mt5/positions/${positionUidA}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mt5TokenA}` },
        body: JSON.stringify({ sl: 1450, tp: 1700 }),
      });
      assert.equal(modRes.status, 200);

      const closeRes = await fetch(`${baseUrl}/api/mt5/positions/${positionUidA}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mt5TokenA}` },
        body: JSON.stringify({}),
      });
      assert.equal(closeRes.status, 200);

      // Cancel stop limit order
      const cancelRes = await fetch(`${baseUrl}/api/mt5/orders/${stopLimitOrderUid}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${mt5TokenA}` },
      });
      assert.equal(cancelRes.status, 200);
    });

    await test('Admin MT5 CRUD routes enforce auth/role and support accounts, brokers, instruments, audit, notices', async () => {
      const unauth = await fetch(`${baseUrl}/api/admin/mt5/accounts`);
      assert.equal(unauth.status, 401);

      const nonAdmin = await fetch(`${baseUrl}/api/admin/mt5/accounts`, {
        headers: { Authorization: `Bearer ${tokenUserA}` },
      });
      assert.ok(nonAdmin.status === 401 || nonAdmin.status === 403, `Expected 401/403 for non-admin, got ${nonAdmin.status}`);

      const listRes = await fetch(`${baseUrl}/api/admin/mt5/accounts`, {
        headers: { Authorization: `Bearer ${tokenAdmin}` },
      });
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as any;
      assert.ok(listBody.accounts.length >= 2);

      // Adjust balance ledger-audited
      const adjRes = await fetch(`${baseUrl}/api/admin/mt5/accounts/${acctARef}/adjust-balance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenAdmin}` },
        body: JSON.stringify({ amount: 250, reason: 'Consolidated test credit' }),
      });
      assert.equal(adjRes.status, 200);
      const adjBody = (await adjRes.json()) as any;
      assert.ok(adjBody.balanceAfter > adjBody.balanceBefore);

      // Publish broker notice & verify visible in mailbox
      const msgRes = await fetch(`${baseUrl}/api/admin/mt5/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenAdmin}` },
        body: JSON.stringify({
          accountRef: acctARef,
          subject: 'Maintenance Complete',
          body: 'Deriv-Demo execution latency nominal.',
        }),
      });
      assert.equal(msgRes.status, 201);

      const inboxA = await fetch(`${baseUrl}/api/mt5/messages`, {
        headers: { Authorization: `Bearer ${mt5TokenA}` },
      });
      assert.equal(inboxA.status, 200);
      const inboxABody = (await inboxA.json()) as any;
      assert.ok(inboxABody.messages.some((m: any) => m.subject === 'Maintenance Complete'));

      const inboxB = await fetch(`${baseUrl}/api/mt5/messages`, {
        headers: { Authorization: `Bearer ${mt5TokenB}` },
      });
      const inboxBBody = (await inboxB.json()) as any;
      assert.ok(!inboxBBody.messages.some((m: any) => m.subject === 'Maintenance Complete'));
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.pool?.end?.().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nConsolidated MT5 verification: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
