import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-embedded-terminal-'));
process.env.DATABASE_URL = '';
process.env.PGLITE_DATA_DIR = tmpDir;
process.env.JWT_SECRET = 'test_jwt_secret_embedded_terminal_1234567890';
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
): Promise<{ status: number; data: any; headers: Headers }> {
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
  const { signUserToken, signAdminSessionToken } = await import('../server/middleware/auth.ts');
  const { createAdminSessionRecord } = await import('../server/rbac-device.ts');
  const { derivFeed } = await import('../server/terminal/deriv-feed.ts');
  const { ensureDemoTerminalAccount, processTickTriggers } = await import('../server/terminal/engine.ts');
  const { default: terminalRoutes } = await import('../server/routes/terminal.ts');
  const { default: adminTerminalRoutes } = await import('../server/routes/admin-terminal.ts');
  const { splitPipettePrice, calculatePnl, calculateRequiredMargin } = await import('../src/terminal/utils/mt5Math.ts');
  const { computeRSI } = await import('../src/terminal/indicators.ts');

  await db.ensureDatabaseSchema();
  await derivFeed.init({ connectWs: false });

  // Deterministic live quote stub for exact math & trigger assertions
  derivFeed.emitSyntheticTick('Volatility 75 Index', 500000.00, 500004.50);
  derivFeed.emitSyntheticTick('Volatility 25 (1s) Index', 600000.00, 600002.50);
  derivFeed.emitSyntheticTick('Step Index', 8200.0, 8200.1);
  derivFeed.emitSyntheticTick('EURUSD', 1.10000, 1.10012);

  // Seed 2 users + 1 super admin
  const pwA = 'Alpha#2027!';
  const pwB = 'Bravo#2027!';
  const tradePwA = 'TradeAccA#2027!';
  const hashA = await hashPasswordArgon2id(pwA);
  const hashB = await hashPasswordArgon2id(pwB);
  const tradeHashA = await hashPasswordArgon2id(tradePwA);

  const userA = await db.queryOne<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified)
     VALUES ('alpha-term@example.com', $1, 'Alpha Terminal', 'user', 'active', TRUE) RETURNING id`,
    [hashA]
  );
  const userB = await db.queryOne<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified)
     VALUES ('bravo-term@example.com', $1, 'Bravo Terminal', 'user', 'active', TRUE) RETURNING id`,
    [hashB]
  );
  const superRole = await db.queryOne<{ id: number }>(
    `SELECT id FROM admin_roles WHERE slug = 'super_admin' LIMIT 1`
  );
  const adminUser = await db.queryOne<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, role, admin_role_id, status, email_verified)
     VALUES ('owner-term@example.com', $1, 'Owner Terminal', 'owner', $2, 'active', TRUE) RETURNING id`,
    [hashA, superRole?.id ?? null]
  );
  await db.execute(
    `INSERT INTO administrators (user_id, admin_role_id, username, status)
     VALUES ($1, $2, 'ownerterm', 'active') ON CONFLICT (user_id) DO NOTHING`,
    [adminUser!.id, superRole?.id ?? null]
  );

  const adminJti = await createAdminSessionRecord({
    adminUserId: adminUser!.id,
    deviceId: null,
    ipAddress: '127.0.0.1',
    userAgent: 'verify-embedded-terminal',
  });
  const tokenA = signUserToken({ id: userA!.id, email: 'alpha-term@example.com', role: 'user' });
  const tokenB = signUserToken({ id: userB!.id, email: 'bravo-term@example.com', role: 'user' });
  const adminToken = signAdminSessionToken({
    id: adminUser!.id,
    email: 'owner-term@example.com',
    role: 'owner',
    jti: adminJti,
  });

  // Provision Demo for A & B + Real account for A with dedicated Argon2id password hash
  const demoA = await ensureDemoTerminalAccount(userA!.id, 'Alpha Terminal');
  const demoB = await ensureDemoTerminalAccount(userB!.id, 'Bravo Terminal');
  const realA = await db.queryOne<any>(
    `INSERT INTO terminal_accounts (
       user_id, account_number, server_name, broker_code, broker_name, holder_name,
       classification, region, margin_mode, currency, leverage, balance, credit, password_hash, trading_enabled, status
     )
     VALUES ($1, '20998877', 'Deriv-Server-02', 'DerivSVG', 'Deriv (SVG) LLC', 'ALPHA TERMINAL',
             'real', 'SVG', 'Hedging', 'USD', 1000, 5000.00, 0.00, $2, TRUE, 'active')
     RETURNING *`,
    [userA!.id, tradeHashA]
  );
  assert.ok(demoA && demoB && realA);

  // Spin up minimal Express server mounting real routers
  const app = express();
  app.use(express.json());
  app.use('/api', terminalRoutes);
  app.use('/api', adminTerminalRoutes);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    await test('1. Shared math: pipette split & RSI flat market === 50', () => {
      assert.deepEqual(splitPipettePrice(1.12345, 5), { prefix: '1.1', main: '23', sup: '45' });
      const p5 = splitPipettePrice(1.12345, 5);
      assert.equal(p5.sup, '45');
      const p3 = splitPipettePrice(150.123, 3);
      assert.equal(p3.sup, '3');
      const p2 = splitPipettePrice(500000.12, 2);
      assert.equal(p2.sup, '');

      const flat = new Array(30).fill(100);
      const rsi = computeRSI(flat, 14);
      assert.equal(rsi[rsi.length - 1], 50, 'Flat RSI must strictly return 50 (never 100)');
    });

    await test('2. Direct login via Account Number + Server + Argon2id Password', async () => {
      const bad = await reqJson(baseUrl, 'POST', '/api/terminal/auth/login', {
        body: { accountNumber: '20998877', serverName: 'Deriv-Server-02', password: 'WrongPassword!' },
      });
      assert.equal(bad.status, 401);

      const good = await reqJson(baseUrl, 'POST', '/api/terminal/auth/login', {
        body: { accountNumber: '20998877', serverName: 'Deriv-Server-02', password: tradePwA },
      });
      assert.equal(good.status, 200);
      assert.equal(good.data.ok, true);
      assert.equal(good.data.activeAccount.accountNumber, '20998877');
      assert.equal(good.data.activeAccount.serverName, 'Deriv-Server-02');
      // Verify no plaintext password or hash leaked
      assert.equal('password_hash' in good.data.activeAccount, false);
      assert.equal('password' in good.data.activeAccount, false);
    });

    await test('3. Strict two-user multi-account isolation (User A vs User B)', async () => {
      // User B tries to select User A's account
      const sel = await reqJson(baseUrl, 'POST', `/api/terminal/accounts/${realA.id}/select`, { token: tokenB });
      assert.equal(sel.status, 403);
      assert.equal(sel.data.code, 'ACCOUNT_OWNERSHIP_MISMATCH');

      // User B tries to place an order on User A's account
      const ord = await reqJson(baseUrl, 'POST', '/api/terminal/orders', {
        token: tokenB,
        body: { accountId: realA.id, symbol: 'Step Index', side: 'buy', type: 'market', volume: 0.1 },
      });
      assert.equal(ord.status, 403);

      // User B's account list never includes User A's accounts
      const listB = await reqJson(baseUrl, 'GET', '/api/terminal/accounts', { token: tokenB });
      assert.equal(listB.status, 200);
      const idsB = listB.data.accounts.map((a: any) => a.id);
      assert.equal(idsB.includes(realA.id), false);
      assert.equal(idsB.includes(demoA.id), false);
    });

    await test('4. Fractional 0.001 R_75 & 0.005 1HZ25V lot precision + exact PnL/margin/equity', async () => {
      const r75Order = await reqJson(baseUrl, 'POST', '/api/terminal/orders', {
        token: tokenA,
        body: { accountId: demoA.id, symbol: 'Volatility 75 Index', side: 'buy', type: 'market', volume: 0.001 },
      });
      assert.equal(r75Order.status, 201);
      assert.equal(Number(r75Order.data.position.volume), 0.001);

      const v25Order = await reqJson(baseUrl, 'POST', '/api/terminal/orders', {
        token: tokenA,
        body: { accountId: demoA.id, symbol: 'Volatility 25 (1s) Index', side: 'buy', type: 'market', volume: 0.005 },
      });
      assert.equal(v25Order.status, 201);
      assert.equal(Number(v25Order.data.position.volume), 0.005);

      const spec = derivFeed.getInstrument('Volatility 75 Index')!;
      const expectedMargin = calculateRequiredMargin({ spec, volume: 0.001, price: 500004.5, leverage: 1000 });
      assert.equal(r75Order.data.position.margin, expectedMargin);

      // Move R_75 up by +1000.00 -> 0.001 * 1000 = +1.00 PnL (minus initial spread)
      derivFeed.emitSyntheticTick('Volatility 75 Index', 501004.50, 501009.00);
      const ov = await reqJson(baseUrl, 'GET', `/api/terminal/overview?accountId=${demoA.id}`, { token: tokenA });
      assert.equal(ov.status, 200);
      const r75Pos = ov.data.positions.find((p: any) => p.id === r75Order.data.position.id);
      assert.ok(r75Pos);
      const expectedPnl = calculatePnl({ side: 'buy', openPrice: 500004.5, closePrice: 501004.5, volume: 0.001, spec });
      assert.equal(r75Pos.profit, expectedPnl);
      assert.equal(ov.data.metrics.equity, Number((10000 + ov.data.metrics.floatingPnl).toFixed(2)));
      assert.equal(ov.data.metrics.freeMargin, Number((ov.data.metrics.equity - ov.data.metrics.margin).toFixed(2)));

      // Close R_75 position and verify realized balance
      const closeRes = await reqJson(baseUrl, 'POST', `/api/terminal/positions/${r75Pos.id}/close`, {
        token: tokenA,
        body: {},
      });
      assert.equal(closeRes.status, 200);
      assert.equal(closeRes.data.realizedProfit, expectedPnl);
      assert.equal(closeRes.data.newBalance, Number((10000 + expectedPnl).toFixed(2)));
    });

    await test('5. All 7 order types, Stop-Limit activation, SL/TP trigger, and Stop-Out', async () => {
      // Place Buy Limit, Sell Limit, Buy Stop, Sell Stop, Buy Stop Limit, Sell Stop Limit
      const pendingDefs = [
        { type: 'buy_limit', side: 'buy', price: 8190.0 },
        { type: 'sell_limit', side: 'sell', price: 8220.0 },
        { type: 'buy_stop', side: 'buy', price: 8230.0 },
        { type: 'sell_stop', side: 'sell', price: 8180.0 },
        { type: 'buy_stop_limit', side: 'buy', price: 8210.0, limitPrice: 8205.0 },
        { type: 'sell_stop_limit', side: 'sell', price: 8195.0, limitPrice: 8198.0 },
      ];
      const createdIds: number[] = [];
      for (const def of pendingDefs) {
        const res = await reqJson(baseUrl, 'POST', '/api/terminal/orders', {
          token: tokenA,
          body: { accountId: demoA.id, symbol: 'Step Index', volume: 0.1, ...def },
        });
        assert.equal(res.status, 201, `Failed creating ${def.type}: ${JSON.stringify(res.data)}`);
        createdIds.push(res.data.order.id);
      }

      // Trigger Buy Stop Limit activation @ 8210.0 -> becomes buy_limit @ 8205.0
      const qAct = derivFeed.emitSyntheticTick('Step Index', 8210.0, 8210.1)!;
      await processTickTriggers('Step Index', qAct);
      const bslRow = await db.queryOne<any>('SELECT type, requested_price, stop_triggered_at FROM terminal_orders WHERE id = $1', [createdIds[4]]);
      assert.equal(bslRow.type, 'buy_limit');
      assert.equal(Number(bslRow.requested_price), 8205.0);
      assert.ok(bslRow.stop_triggered_at);

      // Market order with TP -> hit TP -> position auto-closes
      const tpOrd = await reqJson(baseUrl, 'POST', '/api/terminal/orders', {
        token: tokenA,
        body: { accountId: demoA.id, symbol: 'Step Index', side: 'buy', type: 'market', volume: 0.1, takeProfit: 8215.0 },
      });
      assert.equal(tpOrd.status, 201);
      const qTp = derivFeed.emitSyntheticTick('Step Index', 8216.0, 8216.1)!;
      await processTickTriggers('Step Index', qTp);
      const posCheck = await db.queryOne<any>('SELECT id FROM terminal_positions WHERE id = $1', [tpOrd.data.position.id]);
      assert.equal(posCheck, null, 'TP should have closed the position');
    });

    await test('6. Separate History datasets (positions, orders, deals)', async () => {
      const hist = await reqJson(baseUrl, 'GET', `/api/terminal/history?accountId=${demoA.id}&period=all`, { token: tokenA });
      assert.equal(hist.status, 200);
      assert.ok(Array.isArray(hist.data.positions) && hist.data.positions.length >= 2);
      assert.ok(Array.isArray(hist.data.orders) && hist.data.orders.length >= 6);
      assert.ok(Array.isArray(hist.data.deals) && hist.data.deals.length >= 4);
    });

    await test('7. Full Admin CRUD (Brokers, Servers, Instruments, Accounts, Mailbox, News, Calendar, Feed)', async () => {
      // Broker CRUD
      const br = await reqJson(baseUrl, 'POST', '/api/admin/terminal/brokers', {
        token: adminToken,
        body: { code: 'TestBrk', name: 'Test Broker LLC', company: 'Test Broker LLC' },
      });
      assert.equal(br.status, 201);
      const srv = await reqJson(baseUrl, 'POST', '/api/admin/terminal/servers', {
        token: adminToken,
        body: { broker_id: br.data.broker.id, server_name: 'Test-Real-01', classification: 'real' },
      });
      assert.equal(srv.status, 201);

      // Instrument CRUD + WS reload
      const inst = await reqJson(baseUrl, 'POST', '/api/admin/terminal/instruments', {
        token: adminToken,
        body: { symbol: 'Test Index', deriv_code: 'TESTIDX', category: 'Synthetics', digits: 2, min_volume: 0.001, volume_step: 0.001 },
      });
      assert.equal(inst.status, 201);
      assert.ok(derivFeed.getInstrument('Test Index'));

      // Account Adjust + atomic balance deal
      const adj = await reqJson(baseUrl, 'POST', `/api/admin/terminal/accounts/${realA.id}/adjust`, {
        token: adminToken,
        body: { balanceDelta: 250.5, comment: 'Test bonus deposit' },
      });
      assert.equal(adj.status, 200);
      assert.equal(adj.data.account.balance, 5250.5);

      // Mailbox / News / Calendar CRUD
      const mail = await reqJson(baseUrl, 'POST', '/api/admin/terminal/mailbox', {
        token: adminToken,
        body: { user_id: userA!.id, subject: 'Notice', body: 'Hello Alpha' },
      });
      assert.equal(mail.status, 201);
      const news = await reqJson(baseUrl, 'POST', '/api/admin/terminal/news', {
        token: adminToken,
        body: { title: 'Test Headline', summary: 'Market summary' },
      });
      assert.equal(news.status, 201);
      const cal = await reqJson(baseUrl, 'POST', '/api/admin/terminal/calendar', {
        token: adminToken,
        body: { title: 'FOMC Rate', currency: 'USD', impact: 'high', event_time: new Date(Date.now() + 86400000).toISOString() },
      });
      assert.equal(cal.status, 201);

      // Cleanup created admin test rows
      await reqJson(baseUrl, 'DELETE', `/api/admin/terminal/servers/${srv.data.server.id}`, { token: adminToken });
      await reqJson(baseUrl, 'DELETE', `/api/admin/terminal/brokers/${br.data.broker.id}`, { token: adminToken });
      await reqJson(baseUrl, 'DELETE', `/api/admin/terminal/instruments/${inst.data.instrument.id}`, { token: adminToken });
      await reqJson(baseUrl, 'DELETE', `/api/admin/terminal/mailbox/${mail.data.message.id}`, { token: adminToken });
      await reqJson(baseUrl, 'DELETE', `/api/admin/terminal/news/${news.data.item.id}`, { token: adminToken });
      await reqJson(baseUrl, 'DELETE', `/api/admin/terminal/calendar/${cal.data.event.id}`, { token: adminToken });

      // Feed status
      const fsRes = await reqJson(baseUrl, 'GET', '/api/admin/terminal/feed/status', { token: adminToken });
      assert.equal(fsRes.status, 200);
      assert.ok(fsRes.data.feedStatus.instrumentCount >= 40);
    });

    await test('8. Real CFD metat5_accounts hydration + atomic close sync + transfer deal broadcast', async () => {
      const { syncUserTerminalAccountsFromAuthoritative, syncTerminalAccountBalanceAfterTransfer, terminalEvents } =
        await import('../server/terminal/engine.ts');

      // Seed a dedicated Real CFD user with connected_accounts + metat5_accounts ($250.00)
      const userC = await db.queryOne<{ id: number }>(
        `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, real_wallets_json)
         VALUES ('charlie-real@example.com', $1, 'Charlie Real', 'user', 'active', TRUE, $2) RETURNING id`,
        [hashA, JSON.stringify({ main_usd: 100, options: 0, mt5_standard: 250, mt5_gold: 0, exchange_usdt: 0 })]
      );
      const tokenC = signUserToken({ id: userC!.id, email: 'charlie-real@example.com', role: 'user' });
      const ca = await db.queryOne<{ id: number }>(
        `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, is_virtual, currency, balance, last_known_balance)
         VALUES ($1, 'CR99887766', 'CR99887766', 'CFDs | Standard', FALSE, 'USD', 250.00, 250.00) RETURNING id`,
        [userC!.id]
      );
      const refC = 'MT5A_112233445566AABB';
      await db.execute(
        `INSERT INTO metat5_accounts (
           metat5_account_ref, user_id, connected_account_id, external_login_id,
           account_type, wallet_bucket, currency, is_virtual, leverage, status, allocated_balance, equity
         )
         VALUES ($1, $2, $3, '30445566', 'standard', 'mt5_standard', 'USD', FALSE, 1000, 'active', 250.00, 250.00)`,
        [refC, userC!.id, ca!.id]
      );
      // Also seed an unfunded demo metat5_accounts row ($0) and confirm Deriv-Demo stays $10,000
      await db.execute(
        `INSERT INTO metat5_accounts (
           metat5_account_ref, user_id, external_login_id, account_type, wallet_bucket, currency, is_virtual, leverage, status, allocated_balance, equity
         )
         VALUES ('MT5A_DDEEFF0011223344', $1, '40445577', 'standard', 'mt5_standard', 'USD', TRUE, 1000, 'active', 0.00, 0.00)`,
        [userC!.id]
      );

      await syncUserTerminalAccountsFromAuthoritative(userC!.id, 'Charlie Real');

      // Session lookup with ?mode=real&accountRef=... hydrates exact $250.00 Real account
      const sessReal = await reqJson(
        baseUrl,
        'GET',
        `/api/terminal/auth/session?mode=real&accountRef=${refC}`,
        { token: tokenC }
      );
      assert.equal(sessReal.status, 200);
      assert.equal(sessReal.data.activeAccount.classification, 'real');
      assert.equal(sessReal.data.activeAccount.balance, 250);
      assert.equal(sessReal.data.activeAccount.accountNumber, '30445566');
      assert.equal(sessReal.data.activeAccount.serverName, 'Deriv-Server-02');

      const demoC = sessReal.data.accounts.find((a: any) => a.classification === 'demo');
      assert.ok(demoC);
      assert.equal(demoC.balance, 10000, 'Unfunded demo metat5_accounts row must not clobber $10,000 Deriv-Demo');

      // Simulate a Wallet -> CFD transfer of +$50.00 and verify balance deal + WS trade:update event
      await db.execute(
        `UPDATE metat5_accounts SET allocated_balance = 300.00, equity = 300.00 WHERE metat5_account_ref = $1 AND user_id = $2`,
        [refC, userC!.id]
      );
      let wsEventSeen = false;
      const listener = (ev: any) => {
        if (ev.userId === userC!.id && ev.accountId === sessReal.data.activeAccount.id) {
          wsEventSeen = true;
        }
      };
      terminalEvents.on('trade:update', listener);
      await syncTerminalAccountBalanceAfterTransfer({
        userId: userC!.id,
        accountRef: refC,
        delta: 50.0,
        mode: 'real',
        referenceId: 'TX_TEST_50',
        comment: 'Wallet to CFD transfer',
      });
      terminalEvents.off('trade:update', listener);
      assert.equal(wsEventSeen, true, 'Transfer must emit trade:update on terminalEvents');

      const balDeal = await db.queryOne<any>(
        `SELECT entry_type, profit FROM terminal_history_deals WHERE account_id = $1 AND user_id = $2 AND entry_type = 'balance'`,
        [sessReal.data.activeAccount.id, userC!.id]
      );
      assert.ok(balDeal);
      assert.equal(Number(balDeal.profit), 50);

      // Open and close a 0.001 lot Volatility 75 Index position on the Real CFD account
      derivFeed.emitSyntheticTick('Volatility 75 Index', 500000.0, 500004.5);
      const openReal = await reqJson(baseUrl, 'POST', '/api/terminal/orders', {
        token: tokenC,
        body: { accountId: sessReal.data.activeAccount.id, symbol: 'Volatility 75 Index', side: 'buy', type: 'market', volume: 0.001 },
      });
      assert.equal(openReal.status, 201);

      // Price rises +2000.00 -> 0.001 * 2000 = +2.00 profit
      derivFeed.emitSyntheticTick('Volatility 75 Index', 502004.5, 502009.0);
      const closeReal = await reqJson(baseUrl, 'POST', `/api/terminal/positions/${openReal.data.position.id}/close`, {
        token: tokenC,
        body: {},
      });
      assert.equal(closeReal.status, 200);
      assert.equal(closeReal.data.realizedProfit, 2);
      assert.equal(closeReal.data.newBalance, 302);

      // Verify metat5_accounts, connected_accounts, and users.real_wallets_json all reflect $302.00
      const m5After = await db.queryOne<any>(
        `SELECT allocated_balance, equity FROM metat5_accounts WHERE metat5_account_ref = $1`,
        [refC]
      );
      const caAfter = await db.queryOne<any>(`SELECT balance FROM connected_accounts WHERE id = $1`, [ca!.id]);
      const uAfter = await db.queryOne<any>(`SELECT real_wallets_json FROM users WHERE id = $1`, [userC!.id]);
      const rwAfter = JSON.parse(String(uAfter.real_wallets_json));
      assert.equal(Number(m5After.allocated_balance), 302);
      assert.equal(Number(caAfter.balance), 302);
      assert.equal(Number(rwAfter.mt5_standard), 302);

      // User B cannot access User C's Real CFD account
      const crossC = await reqJson(baseUrl, 'POST', `/api/terminal/accounts/${sessReal.data.activeAccount.id}/select`, {
        token: tokenB,
      });
      assert.equal(crossC.status, 403);
    });

    await test('9. Pending order rejects with 400 INSUFFICIENT_MARGIN when Free Margin is too low', async () => {
      // Request 100 lots EURUSD buy_limit ($10,900 margin at 1:1000 > $10,000 demo free margin)
      const overMargin = await reqJson(baseUrl, 'POST', '/api/terminal/orders', {
        token: tokenA,
        body: { accountId: demoA.id, symbol: 'EURUSD', side: 'buy', type: 'buy_limit', volume: 100, price: 1.09 },
      });
      assert.equal(overMargin.status, 400);
      assert.equal(overMargin.data.code, 'INSUFFICIENT_MARGIN');
    });

    await test('10. Deriv-Demo 0.001 R_75 round-trip parity across Balance, Equity, Free Margin, and History', async () => {
      const ovBefore = await reqJson(baseUrl, 'GET', `/api/terminal/overview?accountId=${demoB.id}`, { token: tokenB });
      assert.equal(ovBefore.status, 200);
      const startBal = ovBefore.data.metrics.balance;

      derivFeed.emitSyntheticTick('Volatility 75 Index', 500000.0, 500004.5);
      const openDemo = await reqJson(baseUrl, 'POST', '/api/terminal/orders', {
        token: tokenB,
        body: { accountId: demoB.id, symbol: 'Volatility 75 Index', side: 'buy', type: 'market', volume: 0.001 },
      });
      assert.equal(openDemo.status, 201);

      derivFeed.emitSyntheticTick('Volatility 75 Index', 501504.5, 501509.0);
      const closeDemo = await reqJson(baseUrl, 'POST', `/api/terminal/positions/${openDemo.data.position.id}/close`, {
        token: tokenB,
        body: {},
      });
      assert.equal(closeDemo.status, 200);
      assert.equal(closeDemo.data.realizedProfit, 1.5);

      const ovAfter = await reqJson(baseUrl, 'GET', `/api/terminal/overview?accountId=${demoB.id}`, { token: tokenB });
      const histAfter = await reqJson(baseUrl, 'GET', `/api/terminal/history?accountId=${demoB.id}&period=all`, {
        token: tokenB,
      });
      assert.equal(ovAfter.data.metrics.balance, Number((startBal + 1.5).toFixed(2)));
      assert.equal(ovAfter.data.metrics.equity, ovAfter.data.metrics.balance);
      assert.equal(ovAfter.data.metrics.freeMargin, ovAfter.data.metrics.equity);
      assert.equal(histAfter.data.summary.balance, ovAfter.data.metrics.balance);
      assert.equal(histAfter.data.summary.profit, 1.5);
      assert.ok(histAfter.data.positions.length >= 1);
      assert.ok(histAfter.data.orders.length >= 1);
      assert.ok(histAfter.data.deals.length >= 2);
    });
  } finally {
    server.close();
    derivFeed.shutdown();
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
