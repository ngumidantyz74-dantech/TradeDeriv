import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-sharp-bots-'));
process.env.DATABASE_URL = '';
process.env.PGLITE_DATA_DIR = tmpDir;
process.env.JWT_SECRET = 'test_jwt_secret_sharp_bots_1234567890';
process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.NODE_ENV = 'test';
process.env.DISABLE_TERMINAL_DERIV_WS = '1';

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

async function reqJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  opts?: { body?: any; token?: string; cookie?: string }
) {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (opts?.token) headers['Authorization'] = `Bearer ${opts.token}`;
  if (opts?.cookie) headers['Cookie'] = opts.cookie;
  if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
  const resp = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await resp.json().catch(() => ({}));
  return { status: resp.status, data, headers: resp.headers };
}

async function main() {
  const db = await import('../server/db.ts');
  const { hashPasswordArgon2id } = await import('../server/password-hash.ts');
  const { signAdminSessionToken } = await import('../server/middleware/auth.ts');
  const { createAdminSessionRecord } = await import('../server/rbac-device.ts');
  const { derivFeed } = await import('../server/terminal/deriv-feed.ts');
  const {
    ensureDemoTerminalAccount,
    allocateUniqueNumericAccountNumber,
    syncTerminalAccountBalanceInTx,
    broadcastTerminalAccountBalanceSync,
    terminalEvents,
  } = await import('../server/terminal/engine.ts');
  const { default: terminalRoutes } = await import('../server/routes/terminal.ts');
  const { default: adminTerminalRoutes } = await import('../server/routes/admin-terminal.ts');

  await db.ensureDatabaseSchema();
  await derivFeed.init({ connectWs: false });
  derivFeed.emitSyntheticTick('Volatility 75 Index', 450000.0, 450004.0);
  derivFeed.emitSyntheticTick('Step Index', 8200.0, 8200.1);

  const userPw = 'MainSitePass#2027!';
  const userHash = await hashPasswordArgon2id(userPw);

  const user = await db.queryOne<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified)
     VALUES ('sharp-user@example.com', $1, 'Sharp Trader', 'user', 'active', TRUE) RETURNING id`,
    [userHash]
  );
  const superRole = await db.queryOne<{ id: number }>(
    `SELECT id FROM admin_roles WHERE slug = 'super_admin' LIMIT 1`
  );
  const adminUser = await db.queryOne<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, role, admin_role_id, status, email_verified)
     VALUES ('sharp-admin@example.com', $1, 'Sharp Admin', 'owner', $2, 'active', TRUE) RETURNING id`,
    [userHash, superRole?.id ?? null]
  );
  await db.execute(
    `INSERT INTO administrators (user_id, admin_role_id, username, status)
     VALUES ($1, $2, 'sharpadmin', 'active') ON CONFLICT (user_id) DO NOTHING`,
    [adminUser!.id, superRole?.id ?? null]
  );
  const adminJti = await createAdminSessionRecord({
    adminUserId: adminUser!.id,
    deviceId: null,
    ipAddress: '127.0.0.1',
    userAgent: 'verify-sharp-bots',
  });
  const adminToken = signAdminSessionToken({
    id: adminUser!.id,
    email: 'sharp-admin@example.com',
    role: 'owner',
    jti: adminJti,
  });

  // Create a Real account with strictly numeric 8-digit account number (no TD prefix)
  const realNum = await allocateUniqueNumericAccountNumber('DerivSVG-Server-03', 'real');
  assert.match(realNum, /^\d{8}$/);
  const realAcc = await db.queryOne<any>(
    `INSERT INTO terminal_accounts (
       user_id, account_number, server_name, broker_code, broker_name, holder_name,
       classification, region, margin_mode, currency, leverage, balance, credit, trading_enabled, status, linked_metat5_ref
     )
     VALUES ($1, $2, 'DerivSVG-Server-03', 'DerivSVG', 'Deriv (SVG) LLC', 'SHARP TRADER', 'real', 'SVG', 'Hedging', 'USD', 1000, 500.00, 0.00, TRUE, 'active', 'MT5_REF_SHARP_1')
     RETURNING *`,
    [user!.id, realNum]
  );
  const demoAcc = await ensureDemoTerminalAccount(user!.id, 'SHARP TRADER');
  assert.ok(demoAcc, 'demo account must be provisioned');

  const app = express();
  app.use(express.json());
  app.use('/api', terminalRoutes);
  app.use('/api', adminTerminalRoutes);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  let userCookie = '';
  let botId = 0;

  try {
    await test('Unique numeric account IDs (no TD prefixes)', () => {
      assert.match(realNum, /^\d{8}$/);
      assert.match(demoAcc.accountNumber, /^\d{8}$/);
      assert.notEqual(realNum, demoAcc.accountNumber);
    });

    await test('Auth rejects alphanumeric TD... account number', async () => {
      const r = await reqJson(baseUrl, 'POST', '/api/terminal/auth/login', {
        body: { accountNumber: 'TD123456', serverName: 'DerivSVG-Server-03', password: userPw, savePassword: false },
      });
      assert.equal(r.status, 400);
    });

    await test('Auth succeeds with numeric account + exact main password and honors savePassword=false', async () => {
      const bad = await reqJson(baseUrl, 'POST', '/api/terminal/auth/login', {
        body: { accountNumber: realNum, serverName: 'DerivSVG-Server-03', password: 'WrongPassword!', savePassword: false },
      });
      assert.equal(bad.status, 401);

      const ok = await reqJson(baseUrl, 'POST', '/api/terminal/auth/login', {
        body: { accountNumber: realNum, serverName: 'DerivSVG-Server-03', password: userPw, savePassword: false },
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.data.activeAccount.accountNumber, realNum);
      const setCookie = ok.headers.getSetCookie?.() || [ok.headers.get('set-cookie') || ''];
      const termCookieLine = setCookie.find((c) => c.includes('td_terminal_session=')) || '';
      assert.ok(termCookieLine.length > 0, 'terminal session cookie must be issued');
      assert.ok(!/max-age=/i.test(termCookieLine), 'savePassword=false must issue session-only cookie without Max-Age');
      userCookie = setCookie.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
    });

    await test('Instant same-TX balance sync emits balance:update event immediately', async () => {
      let received: any = null;
      const onBal = (payload: any) => {
        if (payload.accountId === Number(realAcc.id)) received = payload;
      };
      terminalEvents.on('balance:update', onBal);
      try {
        await db.execute(
          `INSERT INTO metat5_accounts (
             user_id, metat5_account_ref, external_login_id, is_virtual, currency, leverage,
             allocated_balance, equity, status
           )
           VALUES ($1, 'MT5_REF_SHARP_1', $2, FALSE, 'USD', 1000, 750.25, 750.25, 'active')`,
          [user!.id, realNum]
        );
        let syncedId: number | null = null;
        await db.withTransaction(async (client) => {
          syncedId = await syncTerminalAccountBalanceInTx(client, {
            userId: user!.id,
            accountRef: 'MT5_REF_SHARP_1',
            delta: 250.25,
            mode: 'real',
            referenceId: 'TX_SHARP_SYNC_1',
            comment: 'Wallet -> CFD instant sync',
          });
        });
        assert.equal(syncedId, Number(realAcc.id), 'syncTerminalAccountBalanceInTx must return updated terminal accountId');
        await broadcastTerminalAccountBalanceSync(user!.id, Number(realAcc.id));
        assert.ok(received, 'balance:update event must fire');
        assert.equal(Number(received.balance), 750.25);
      } finally {
        terminalEvents.off('balance:update', onBal);
      }
    });

    await test('Instant 0.001 lot Volatility 75 Index order execution and bulk close', async () => {
      const placed = await reqJson(baseUrl, 'POST', '/api/terminal/orders', {
        cookie: userCookie,
        body: {
          accountId: Number(realAcc.id),
          symbol: 'Volatility 75 Index',
          side: 'buy',
          type: 'market',
          volume: 0.001,
        },
      });
      assert.equal(placed.status, 201);
      assert.equal(Number(placed.data.position.volume), 0.001);

      const bulk = await reqJson(baseUrl, 'POST', '/api/terminal/positions/bulk-close', {
        cookie: userCookie,
        body: { accountId: Number(realAcc.id), scope: 'all' },
      });
      assert.equal(bulk.status, 200);
      assert.equal(bulk.data.closedCount, 1);
    });

    await test('Admin Scalper Bot CRUD, account validation, automated open/close profit cycle, and hidden target_win_rate_pct', async () => {
      // Non-admin blocked
      const deny = await reqJson(baseUrl, 'GET', '/api/admin/terminal/scalper-bots', { cookie: userCookie });
      assert.ok(deny.status === 401 || deny.status === 403);

      // Invalid account rejected
      const create = await reqJson(baseUrl, 'POST', '/api/admin/terminal/scalper-bots', {
        token: adminToken,
        body: {
          name: 'V75 Precision Scalper',
          symbol: 'Volatility 75 Index',
          timeframe: 'M1',
          lot_size: 0.001,
          target_win_rate_pct: 100,
          min_profit_usd: 1.5,
          max_profit_usd: 2.5,
          status: 'active',
        },
      });
      assert.equal(create.status, 201);
      botId = Number(create.data.bot.id);
      assert.equal(Number(create.data.bot.target_win_rate_pct), 100);

      const badAssign = await reqJson(baseUrl, 'POST', `/api/admin/terminal/scalper-bots/${botId}/accounts`, {
        token: adminToken,
        body: { account_id: 999999 },
      });
      assert.equal(badAssign.status, 404);

      const assign = await reqJson(baseUrl, 'POST', `/api/admin/terminal/scalper-bots/${botId}/accounts`, {
        token: adminToken,
        body: { account_id: Number(realAcc.id), is_enabled: true },
      });
      assert.equal(assign.status, 201);

      // Trigger open + close cycle
      const openTick = await reqJson(baseUrl, 'POST', `/api/admin/terminal/scalper-bots/${botId}/run-tick`, {
        token: adminToken,
        body: { forceOpen: true },
      });
      assert.equal(openTick.status, 200);
      assert.equal(openTick.data.result.opened, 1);

      const closeTick = await reqJson(baseUrl, 'POST', `/api/admin/terminal/scalper-bots/${botId}/run-tick`, {
        token: adminToken,
        body: { forceCloseAll: true },
      });
      assert.equal(closeTick.status, 200);
      assert.equal(closeTick.data.result.closed, 1);

      const logs = await reqJson(baseUrl, 'GET', `/api/admin/terminal/scalper-bots/${botId}/logs`, {
        token: adminToken,
      });
      assert.equal(logs.status, 200);
      assert.equal(logs.data.summary.wins, 1);
      assert.ok(Number(logs.data.summary.total_profit) >= 1.0, 'realized profit should reflect target band');

      // STRICT PRIVACY CHECK: non-admin APIs must NEVER serialize target_win_rate_pct
      const algo = await reqJson(baseUrl, 'GET', `/api/terminal/algo-bots?accountId=${realAcc.id}`, {
        cookie: userCookie,
      });
      assert.equal(algo.status, 200);
      assert.equal(algo.data.bots.length, 1);
      assert.equal(algo.data.bots[0].botName, 'V75 Precision Scalper');
      assert.equal(algo.data.bots[0].status, 'Running');
      const algoStr = JSON.stringify(algo.data);
      assert.ok(!algoStr.includes('target_win_rate'), 'target_win_rate must NEVER leak to algo-bots');
      assert.ok(!algoStr.includes('min_profit'), 'min_profit must NEVER leak to algo-bots');
      assert.ok(!algoStr.includes('max_profit'), 'max_profit must NEVER leak to algo-bots');

      const overview = await reqJson(baseUrl, 'GET', `/api/terminal/overview?accountId=${realAcc.id}`, {
        cookie: userCookie,
      });
      assert.ok(!JSON.stringify(overview.data).includes('target_win_rate'));
      assert.ok(!JSON.stringify(overview.data).includes('V75 Precision Scalper'));

      const history = await reqJson(baseUrl, 'GET', `/api/terminal/history?accountId=${realAcc.id}`, {
        cookie: userCookie,
      });
      const histStr = JSON.stringify(history.data);
      assert.ok(!histStr.includes('target_win_rate'));
      assert.ok(!histStr.includes('V75 Precision Scalper'));

      // Clean delete
      const del = await reqJson(baseUrl, 'DELETE', `/api/admin/terminal/scalper-bots/${botId}`, {
        token: adminToken,
      });
      assert.equal(del.status, 200);
    });
  } finally {
    server.close();
    await db.closeDatabasePool().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
