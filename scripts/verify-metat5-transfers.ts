import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'metat5-transfers-verify-'));
const testSecret = crypto.randomBytes(32).toString('hex');
const testKeyId = 'metat5-transfer-test-key';
const testBaseUrl = 'https://metat5.onrender.com';

// Configure isolated runtime BEFORE importing server modules
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
process.env.PGLITE_DATA_DIR = tmpDir;
process.env.JWT_SECRET = `test_jwt_${crypto.randomBytes(24).toString('hex')}`;
process.env.BOT_GATE_JWT_SECRET = `test_bot_${crypto.randomBytes(24).toString('hex')}`;
process.env.TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.METAT5_BASE_URL = testBaseUrl;
process.env.METAT5_HMAC_SECRET = testSecret;
process.env.METAT5_SERVICE_KEY_ID = testKeyId;
process.env.METAT5_SSO_CALLBACK_PATH = '/sso/callback';
process.env.METAT5_SSO_TICKET_TTL_SECONDS = '90';
process.env.BROKER_COMPANY_NAME = 'DERIV SVG LLC';
process.env.BROKER_REAL_SERVER = 'Deriv-Server-02';
process.env.BROKER_DEMO_SERVER = 'Deriv-Demo';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${name}`);
    console.error('      ', err instanceof Error ? err.stack || err.message : err);
  }
}

function makeNonce(): string {
  return crypto.randomBytes(16).toString('hex');
}

async function main() {
  let server: http.Server | null = null;
  let dbModule: typeof import('../server/db.ts') | null = null;

  try {
    const [dbMod, pwdMod, authMod, cryptoMod, metat5RoutesMod, cashierRoutesMod, serviceMod] = await Promise.all([
      import('../server/db.ts'),
      import('../server/password-hash.ts'),
      import('../server/middleware/auth.ts'),
      import('../server/metat5/crypto.ts'),
      import('../server/routes/metat5.ts'),
      import('../server/routes/cashier.ts'),
      import('../server/metat5/service.ts'),
    ]);

    dbModule = dbMod;
    await dbMod.ensureDatabaseSchema();

    const app = express();
    app.use(
      express.json({
        limit: '2mb',
        verify: (req, _res, buf) => {
          const url = (req as express.Request).originalUrl || '';
          if (url.startsWith('/api/integrations/metat5')) {
            (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
          }
        },
      })
    );
    app.use('/api', metat5RoutesMod.default);
    app.use('/api', cashierRoutesMod.default);

    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert(addr && typeof addr === 'object', 'Expected ephemeral server address');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    async function userReq(
      token: string,
      method: string,
      reqPath: string,
      body?: Record<string, unknown>,
      extraHeaders: Record<string, string> = {}
    ) {
      const res = await fetch(`${baseUrl}${reqPath}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...extraHeaders,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10000),
      });
      const json = (await res.json()) as any;
      return { status: res.status, json };
    }

    async function svcReq(
      method: string,
      reqPath: string,
      body?: Record<string, unknown> | string,
      opts: {
        secret?: string;
        keyId?: string;
        timestamp?: string;
        nonce?: string;
        extraHeaders?: Record<string, string>;
      } = {}
    ) {
      const rawBody =
        body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
      const timestamp = opts.timestamp ?? String(Math.floor(Date.now() / 1000));
      const nonce = opts.nonce ?? makeNonce();
      const signature = cryptoMod.signMetaT5Request({
        secret: opts.secret ?? testSecret,
        method,
        pathWithQuery: reqPath,
        timestamp,
        nonce,
        rawBody,
      });

      const res = await fetch(`${baseUrl}${reqPath}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-MetaT5-Key-Id': opts.keyId ?? testKeyId,
          'X-MetaT5-Timestamp': timestamp,
          'X-MetaT5-Nonce': nonce,
          'X-MetaT5-Signature': signature,
          ...(opts.extraHeaders || {}),
        },
        body: body === undefined ? undefined : rawBody,
        signal: AbortSignal.timeout(10000),
      });
      const json = (await res.json()) as any;
      return { status: res.status, json };
    }

    // Seed two real customers: Alice & Bob
    const hash = await pwdMod.hashPasswordArgon2id('StrongPass!234');
    const alice = await dbMod.queryOne<{ id: number; email: string; role: string }>(
      `INSERT INTO users (email, full_name, password_hash, status, email_verified, role, virtual_workspace_balance, real_wallets_json, demo_wallets_json, trading_suspended)
       VALUES ($1, $2, $3, 'active', TRUE, 'user', 500.00, $4::jsonb, $5::jsonb, FALSE)
       RETURNING id, email, role`,
      [
        'alice.transfer@example.com',
        'Alice Trader',
        hash,
        JSON.stringify({ main_usd: 1000, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
        JSON.stringify({ main_usd: 500, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
      ]
    );
    const bob = await dbMod.queryOne<{ id: number; email: string; role: string }>(
      `INSERT INTO users (email, full_name, password_hash, status, email_verified, role, virtual_workspace_balance, real_wallets_json, demo_wallets_json, trading_suspended)
       VALUES ($1, $2, $3, 'active', TRUE, 'user', 200.00, $4::jsonb, $5::jsonb, FALSE)
       RETURNING id, email, role`,
      [
        'bob.transfer@example.com',
        'Bob Trader',
        hash,
        JSON.stringify({ main_usd: 400, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
        JSON.stringify({ main_usd: 200, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
      ]
    );
    assert(alice && bob, 'Seed users failed');

    const aliceToken = authMod.signUserToken(alice);
    const bobToken = authMod.signUserToken(bob);

    // Create 3 real connected accounts for Alice (2 standard + 1 gold) and 1 for Bob
    const aliceStd1 = await dbMod.queryOne<{ id: number }>(
      `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status)
       VALUES ($1, 'MT5-R-1001', 'MT5-R-1001', 'Standard', 'mt5', 'USD', FALSE, 0.00, 0.00, 'active') RETURNING id`,
      [alice.id]
    );
    const aliceStd2 = await dbMod.queryOne<{ id: number }>(
      `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status)
       VALUES ($1, 'MT5-R-1002', 'MT5-R-1002', 'Standard 2', 'mt5', 'USD', FALSE, 0.00, 0.00, 'active') RETURNING id`,
      [alice.id]
    );
    const aliceGold = await dbMod.queryOne<{ id: number }>(
      `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status)
       VALUES ($1, 'MT5-G-2001', 'MT5-G-2001', 'Gold Swap-Free', 'mt5_gold', 'USD', FALSE, 0.00, 0.00, 'active') RETURNING id`,
      [alice.id]
    );
    const aliceDemo = await dbMod.queryOne<{ id: number }>(
      `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status)
       VALUES ($1, 'MT5-D-3001', 'MT5-D-3001', 'Demo Standard', 'mt5', 'USD', TRUE, 0.00, 0.00, 'active') RETURNING id`,
      [alice.id]
    );
    const bobStd = await dbMod.queryOne<{ id: number }>(
      `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status)
       VALUES ($1, 'MT5-R-9001', 'MT5-R-9001', 'Standard', 'mt5', 'USD', FALSE, 0.00, 0.00, 'active') RETURNING id`,
      [bob.id]
    );
    assert(aliceStd1 && aliceStd2 && aliceGold && aliceDemo && bobStd);

    // Explicitly create persistent METAT5 account mappings via wallet_to_metat5 / account listing
    let aliceStd1Ref = '';
    let aliceStd2Ref = '';
    let aliceGoldRef = '';
    let aliceDemoRef = '';
    let bobStdRef = '';

    await test('1. Public broker-info and status return DERIV SVG LLC and authoritative servers', async () => {
      const infoRes = await fetch(`${baseUrl}/api/integrations/metat5/broker-info`);
      assert.equal(infoRes.status, 200);
      const info = (await infoRes.json()) as any;
      assert.equal(info.companyName, 'DERIV SVG LLC');
      assert.equal(info.brokerName, 'DERIV SVG LLC');
      assert.equal(info.realServer, 'Deriv-Server-02');
      assert.equal(info.demoServer, 'Deriv-Demo');
      assert.equal(info.realServerRegion, 'SVG');
      assert.equal(info.demoServerRegion, 'SVG');

      const statusRes = await fetch(`${baseUrl}/api/metat5/status`);
      assert.equal(statusRes.status, 200);
      const status = (await statusRes.json()) as any;
      assert.equal(status.brokerIdentity.companyName, 'DERIV SVG LLC');
      assert.equal(status.brokerIdentity.realServer, 'Deriv-Server-02');
      assert.equal(status.brokerIdentity.demoServer, 'Deriv-Demo');
      assert.equal(status.brokerIdentity.realServerRegion, 'SVG');
      assert.equal(status.brokerIdentity.demoServerRegion, 'SVG');
    });

    await test('2. assertValidPersistedAccountRef rejects NULL/blank refs explicitly with 422', async () => {
      assert.throws(
        () => serviceMod.assertValidPersistedAccountRef({ metat5_account_ref: null, id: 99 } as any),
        (err: any) => err?.status === 422 && err?.code === 'MISSING_ACCOUNT_REFERENCE'
      );
      assert.throws(
        () => serviceMod.assertValidPersistedAccountRef({ metat5_account_ref: '   ', id: 99 } as any),
        (err: any) => err?.status === 422 && err?.code === 'MISSING_ACCOUNT_REFERENCE'
      );
      assert.equal(
        serviceMod.assertValidPersistedAccountRef({ metat5_account_ref: 'mt5a_0123456789abcdef', id: 1 } as any),
        'MT5A_0123456789ABCDEF'
      );
    });

    await test('3. Wallet -> METAT5 transfer (real) resolves unique ref and writes full audit trail', async () => {
      const res = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'wallet_to_metat5',
          connectedAccountId: aliceStd1.id,
          sourceBucket: 'main_usd',
          amount: 300,
          currency: 'USD',
        },
        { 'Idempotency-Key': 'w2m-alice-std1-001' }
      );
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.equal(res.json.ok, true);
      assert.equal(res.json.customerId, alice.id);
      assert.match(res.json.metat5AccountRef, /^MT5A_[0-9A-F]{16}$/);
      assert.equal(res.json.sourceAccount, 'wallet:real:main_usd');
      assert.equal(res.json.destinationAccount, res.json.metat5AccountRef);
      assert.equal(res.json.currency, 'USD');
      assert.equal(res.json.status, 'completed');
      assert.ok(res.json.transactionId);
      assert.ok(res.json.completedAt);
      assert.equal(res.json.account.broker, 'DERIV SVG LLC');
      assert.equal(res.json.account.server, 'Deriv-Server-02');
      assert.equal(res.json.account.accountHolderName, 'Alice Trader');
      assert.equal(res.json.account.allocatedBalance, 300);
      aliceStd1Ref = res.json.metat5AccountRef;

      // Fund aliceStd2, aliceGold, aliceDemo, bobStd for subsequent tests
      const r2 = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        { transferType: 'wallet_to_metat5', connectedAccountId: aliceStd2.id, amount: 100, currency: 'USD' },
        { 'Idempotency-Key': 'w2m-alice-std2-001' }
      );
      assert.equal(r2.status, 200, JSON.stringify(r2.json));
      aliceStd2Ref = r2.json.metat5AccountRef;
      assert.notEqual(aliceStd2Ref, aliceStd1Ref);

      const rGold = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        { transferType: 'wallet_to_metat5', connectedAccountId: aliceGold.id, amount: 150, currency: 'USD' },
        { 'Idempotency-Key': 'w2m-alice-gold-001' }
      );
      assert.equal(rGold.status, 200, JSON.stringify(rGold.json));
      aliceGoldRef = rGold.json.metat5AccountRef;

      const rDemo = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        { transferType: 'wallet_to_metat5', connectedAccountId: aliceDemo.id, isVirtual: true, amount: 200, currency: 'USD' },
        { 'Idempotency-Key': 'w2m-alice-demo-001' }
      );
      assert.equal(rDemo.status, 200, JSON.stringify(rDemo.json));
      assert.equal(rDemo.json.account.server, 'Deriv-Demo');
      assert.equal(rDemo.json.account.broker, 'DERIV SVG LLC');
      aliceDemoRef = rDemo.json.metat5AccountRef;

      const rBob = await userReq(
        bobToken,
        'POST',
        '/api/integrations/metat5/transfers',
        { transferType: 'wallet_to_metat5', connectedAccountId: bobStd.id, amount: 100, currency: 'USD' },
        { 'Idempotency-Key': 'w2m-bob-std-001' }
      );
      assert.equal(rBob.status, 200, JSON.stringify(rBob.json));
      bobStdRef = rBob.json.metat5AccountRef;

      // Alice real main_usd should be 1000 - 300 - 100 - 150 = 450
      const u = await dbMod.queryOne<any>('SELECT real_wallets_json, demo_wallets_json FROM users WHERE id = $1', [alice.id]);
      const rw = typeof u.real_wallets_json === 'string' ? JSON.parse(u.real_wallets_json) : u.real_wallets_json;
      assert.equal(Number(rw.main_usd), 450);
      assert.equal(Number(rw.mt5_standard), 400);
      assert.equal(Number(rw.mt5_gold), 150);

      // Cashier audit row must store non-null metat5_account_ref & idempotency_key
      const ctx = await dbMod.queryOne<any>(
        'SELECT metat5_account_ref, idempotency_key, completed_at FROM cashier_transactions WHERE idempotency_key = $1',
        ['alloc:w2m-alice-std1-001']
      );
      assert.equal(ctx.metat5_account_ref, aliceStd1Ref);
      assert.ok(ctx.completed_at);
    });

    await test('4. METAT5 -> Wallet withdrawal updates wallet, account, ledger, and broker events', async () => {
      const res = await svcReq(
        'POST',
        '/api/integrations/metat5/s2s/transfers',
        {
          transferType: 'metat5_to_wallet',
          externalUserId: alice.id,
          sourceAccountRef: aliceStd1Ref,
          destinationBucket: 'main_usd',
          amount: 50,
          currency: 'USD',
        },
        { extraHeaders: { 'Idempotency-Key': 'm2w-alice-std1-001' } }
      );
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.equal(res.json.account.allocatedBalance, 250);
      assert.equal(res.json.sourceAccount, aliceStd1Ref);
      assert.equal(res.json.destinationAccount, 'wallet:real:main_usd');
      assert.equal(res.json.status, 'completed');

      const u = await dbMod.queryOne<any>('SELECT real_wallets_json FROM users WHERE id = $1', [alice.id]);
      const rw = typeof u.real_wallets_json === 'string' ? JSON.parse(u.real_wallets_json) : u.real_wallets_json;
      assert.equal(Number(rw.main_usd), 500);
      assert.equal(Number(rw.mt5_standard), 350);
    });

    await test('5. Account-to-account (metat5_to_metat5) same-bucket & cross-bucket atomic transfers', async () => {
      // Cross-bucket: aliceStd1 (250) -> aliceGold (150) : move 40 => 210 / 190
      const crossRes = await svcReq(
        'POST',
        '/api/integrations/metat5/s2s/transfers',
        {
          transferType: 'metat5_to_metat5',
          externalUserId: alice.id,
          sourceAccountRef: aliceStd1Ref,
          destinationAccountRef: aliceGoldRef,
          amount: 40,
          currency: 'USD',
        },
        { extraHeaders: { 'Idempotency-Key': 'a2a-cross-001' } }
      );
      assert.equal(crossRes.status, 200, JSON.stringify(crossRes.json));
      assert.equal(crossRes.json.source.allocatedBalance, 210);
      assert.equal(crossRes.json.destination.allocatedBalance, 190);
      assert.equal(crossRes.json.sourceAccount, aliceStd1Ref);
      assert.equal(crossRes.json.destinationAccount, aliceGoldRef);

      // Same-bucket: aliceStd1 (210) -> aliceStd2 (100) : move 30 => 180 / 130
      const sameRes = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'metat5_to_metat5',
          sourceAccountRef: aliceStd1Ref,
          destinationAccountRef: aliceStd2Ref,
          amount: 30,
          currency: 'USD',
        },
        { 'Idempotency-Key': 'a2a-same-001' }
      );
      assert.equal(sameRes.status, 200, JSON.stringify(sameRes.json));
      assert.equal(sameRes.json.source.allocatedBalance, 180);
      assert.equal(sameRes.json.destination.allocatedBalance, 130);

      // Reject cross-customer A2A
      const crossUser = await svcReq(
        'POST',
        '/api/integrations/metat5/s2s/transfers',
        {
          transferType: 'metat5_to_metat5',
          externalUserId: alice.id,
          sourceAccountRef: aliceStd1Ref,
          destinationAccountRef: bobStdRef,
          amount: 10,
          currency: 'USD',
        },
        { extraHeaders: { 'Idempotency-Key': 'a2a-cross-user-001' } }
      );
      assert.equal(crossUser.status, 403);
      assert.equal(crossUser.json.code, 'ACCOUNT_OWNERSHIP_MISMATCH');

      // Reject cross-mode (real <-> demo)
      const crossMode = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'metat5_to_metat5',
          sourceAccountRef: aliceStd1Ref,
          destinationAccountRef: aliceDemoRef,
          amount: 10,
          currency: 'USD',
        },
        { 'Idempotency-Key': 'a2a-cross-mode-001' }
      );
      assert.equal(crossMode.status, 400);
      assert.equal(crossMode.json.code, 'CROSS_MODE_TRANSFER_NOT_ALLOWED');

      // Reject same-account transfer
      const sameAcct = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'metat5_to_metat5',
          sourceAccountRef: aliceStd1Ref,
          destinationAccountRef: aliceStd1Ref,
          amount: 10,
          currency: 'USD',
        },
        { 'Idempotency-Key': 'a2a-same-acct-001' }
      );
      assert.equal(sameAcct.status, 400);
      assert.equal(sameAcct.json.code, 'SAME_ACCOUNT_TRANSFER');

      // Reject currency mismatch
      const currMismatch = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'metat5_to_metat5',
          sourceAccountRef: aliceStd1Ref,
          destinationAccountRef: aliceStd2Ref,
          amount: 10,
          currency: 'EUR',
        },
        { 'Idempotency-Key': 'a2a-currency-001' }
      );
      assert.equal(currMismatch.status, 400);
      assert.equal(currMismatch.json.code, 'CURRENCY_MISMATCH');
    });

    await test('6. Insufficient funds and negative/zero amounts rejected cleanly with zero mutation', async () => {
      const before = await dbMod.queryOne<any>('SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1', [aliceStd1Ref]);

      const insuf = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'metat5_to_metat5',
          sourceAccountRef: aliceStd1Ref,
          destinationAccountRef: aliceStd2Ref,
          amount: 99999,
          currency: 'USD',
        },
        { 'Idempotency-Key': 'a2a-insuf-001' }
      );
      assert.equal(insuf.status, 409);
      assert.equal(insuf.json.code, 'INSUFFICIENT_AVAILABLE_BALANCE');

      const neg = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'wallet_to_metat5',
          destinationAccountRef: aliceStd1Ref,
          amount: -25,
          currency: 'USD',
        },
        { 'Idempotency-Key': 'w2m-neg-001' }
      );
      assert.equal(neg.status, 400);
      assert.equal(neg.json.code, 'INVALID_AMOUNT');

      const after = await dbMod.queryOne<any>('SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1', [aliceStd1Ref]);
      assert.equal(Number(after.allocated_balance), Number(before.allocated_balance));
    });

    await test('7. Duplicate Idempotency-Key replays cleanly and conflicting payload returns 409', async () => {
      const first = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'wallet_to_metat5',
          destinationAccountRef: aliceStd1Ref,
          amount: 20,
          currency: 'USD',
        },
        { 'Idempotency-Key': 'dup-key-test-001' }
      );
      assert.equal(first.status, 200);
      assert.equal(first.json.idempotentReplay, false);
      assert.equal(first.json.account.allocatedBalance, 200);

      const replay = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'wallet_to_metat5',
          destinationAccountRef: aliceStd1Ref,
          amount: 20,
          currency: 'USD',
        },
        { 'Idempotency-Key': 'dup-key-test-001' }
      );
      assert.equal(replay.status, 200);
      assert.equal(replay.json.idempotentReplay, true);
      assert.equal(replay.json.transactionId, first.json.transactionId);

      const conflict = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'wallet_to_metat5',
          destinationAccountRef: aliceStd1Ref,
          amount: 25,
          currency: 'USD',
        },
        { 'Idempotency-Key': 'dup-key-test-001' }
      );
      assert.equal(conflict.status, 409);
      assert.equal(conflict.json.code, 'IDEMPOTENCY_KEY_CONFLICT');

      const bal = await dbMod.queryOne<any>('SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1', [aliceStd1Ref]);
      assert.equal(Number(bal.allocated_balance), 200);
    });

    await test('8. Concurrent identical Idempotency-Key and competing debits preserve exact consistency', async () => {
      // 4 parallel identical requests with same key -> exactly one debit (10)
      const dupResults = await Promise.all(
        [1, 2, 3, 4].map(() =>
          userReq(
            aliceToken,
            'POST',
            '/api/integrations/metat5/transfers',
            {
              transferType: 'metat5_to_metat5',
              sourceAccountRef: aliceStd1Ref,
              destinationAccountRef: aliceStd2Ref,
              amount: 10,
              currency: 'USD',
            },
            { 'Idempotency-Key': 'concurrent-idem-001' }
          )
        )
      );
      assert.ok(dupResults.every((r) => r.status === 200), JSON.stringify(dupResults.map((r) => r.status)));
      assert.equal(dupResults.filter((r) => r.json.idempotentReplay === false).length, 1);
      assert.equal(dupResults.filter((r) => r.json.idempotentReplay === true).length, 3);

      // Balance now: std1 = 190, std2 = 140. Fire 3 competing withdrawals of 100 each from std1.
      const raceResults = await Promise.all(
        [1, 2, 3].map((i) =>
          userReq(
            aliceToken,
            'POST',
            '/api/integrations/metat5/transfers',
            {
              transferType: 'metat5_to_wallet',
              sourceAccountRef: aliceStd1Ref,
              destinationBucket: 'main_usd',
              amount: 100,
              currency: 'USD',
            },
            { 'Idempotency-Key': `concurrent-debit-00${i}` }
          )
        )
      );
      const okCount = raceResults.filter((r) => r.status === 200).length;
      const failCount = raceResults.filter((r) => r.status === 409).length;
      assert.equal(okCount, 1, JSON.stringify(raceResults));
      assert.equal(failCount, 2, JSON.stringify(raceResults));

      const std1After = await dbMod.queryOne<any>('SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1', [aliceStd1Ref]);
      assert.equal(Number(std1After.allocated_balance), 90);
    });

    await test('9. Cashier POST /cashier/transfer handles Idempotency-Key, distinct same-bucket A2A, and persists refs', async () => {
      const c1 = await userReq(
        aliceToken,
        'POST',
        '/api/cashier/transfer',
        {
          account_from: 'Standard',
          account_to: 'Standard 2',
          account_from_id: aliceStd1.id,
          account_to_id: aliceStd2.id,
          sourceAccountRef: aliceStd1Ref,
          destinationAccountRef: aliceStd2Ref,
          amount: 15,
          currency: 'USD',
          accountMode: 'real',
        },
        { 'Idempotency-Key': 'cashier-idem-a2a-001' }
      );
      assert.equal(c1.status, 200, JSON.stringify(c1.json));
      assert.equal(c1.json.idempotentReplay, false);
      assert.equal(c1.json.sourceAccountRef, aliceStd1Ref);
      assert.equal(c1.json.destinationAccountRef, aliceStd2Ref);

      // Replay returns exact same transaction with 0 double-debit
      const cReplay = await userReq(
        aliceToken,
        'POST',
        '/api/cashier/transfer',
        {
          account_from: 'Standard',
          account_to: 'Standard 2',
          account_from_id: aliceStd1.id,
          account_to_id: aliceStd2.id,
          sourceAccountRef: aliceStd1Ref,
          destinationAccountRef: aliceStd2Ref,
          amount: 15,
          currency: 'USD',
          accountMode: 'real',
        },
        { 'Idempotency-Key': 'cashier-idem-a2a-001' }
      );
      assert.equal(cReplay.status, 200);
      assert.equal(cReplay.json.idempotentReplay, true);
      assert.equal(cReplay.json.transaction.reference_id, c1.json.transaction.reference_id);

      // Conflicting payload with same key -> 409
      const cConflict = await userReq(
        aliceToken,
        'POST',
        '/api/cashier/transfer',
        {
          account_from: 'Standard',
          account_to: 'Standard 2',
          account_from_id: aliceStd1.id,
          account_to_id: aliceStd2.id,
          amount: 25,
          currency: 'USD',
          accountMode: 'real',
        },
        { 'Idempotency-Key': 'cashier-idem-a2a-001' }
      );
      assert.equal(cConflict.status, 409);
      assert.equal(cConflict.json.code, 'IDEMPOTENCY_KEY_CONFLICT');

      const std1Bal = await dbMod.queryOne<any>('SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1', [aliceStd1Ref]);
      const std2Bal = await dbMod.queryOne<any>('SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1', [aliceStd2Ref]);
      assert.equal(Number(std1Bal.allocated_balance), 75);
      assert.equal(Number(std2Bal.allocated_balance), 155);
    });

    await test('10. Database rollback safety when ledger/operation fails mid-transaction', async () => {
      const beforeStd1 = await dbMod.queryOne<any>('SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1', [aliceStd1Ref]);
      const beforeStd2 = await dbMod.queryOne<any>('SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1', [aliceStd2Ref]);

      // Attempt A2A inside a transaction and throw after updating source balance
      await assert.rejects(
        () =>
          dbMod.withTransaction(async (client) => {
            await client.query(
              'UPDATE metat5_accounts SET allocated_balance = allocated_balance - 50 WHERE metat5_account_ref = $1',
              [aliceStd1Ref]
            );
            throw new Error('simulated_mid_transfer_failure');
          }),
        /simulated_mid_transfer_failure/
      );

      const afterStd1 = await dbMod.queryOne<any>('SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1', [aliceStd1Ref]);
      const afterStd2 = await dbMod.queryOne<any>('SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1', [aliceStd2Ref]);
      assert.equal(Number(afterStd1.allocated_balance), Number(beforeStd1.allocated_balance));
      assert.equal(Number(afterStd2.allocated_balance), Number(beforeStd2.allocated_balance));
    });

    await test('11. Reconciliation drift is 0.00 across all Alice accounts after mixed transfers', async () => {
      for (const ref of [aliceStd1Ref, aliceStd2Ref, aliceGoldRef, aliceDemoRef]) {
        const acctRow = await dbMod.queryOne<any>(
          'SELECT allocated_balance, reserved_margin, equity FROM metat5_accounts WHERE metat5_account_ref = $1',
          [ref]
        );
        const rec = await svcReq('POST', `/api/integrations/metat5/accounts/${ref}/reconcile`, {
          reportedBalance: Number(acctRow.allocated_balance),
          reportedReservedMargin: Number(acctRow.reserved_margin),
          reportedEquity: Number(acctRow.equity),
          reportedOpenPositionsCount: 0,
        });
        assert.equal(rec.status, 200, JSON.stringify(rec.json));
        assert.equal(rec.json.status, 'matched', `Drift on ${ref}: ${JSON.stringify(rec.json)}`);
        assert.equal(Number(rec.json.driftAmount), 0);
      }
    });

    await test('12. Live account info, HMAC enforcement, transfer history, and event catch-up', async () => {
      // Invalid HMAC rejected with 401
      const badHmac = await svcReq('GET', `/api/integrations/metat5/accounts/${aliceStd1Ref}/transfers`, undefined, {
        secret: 'wrong_secret_0000000000000000000000000000000000000000000000000000',
      });
      assert.equal(badHmac.status, 401);

      // Account lookup returns live holder name, account number, DERIV SVG LLC & Deriv-Server-02
      const acctRes = await svcReq('GET', `/api/integrations/metat5/accounts/${aliceStd1Ref}`);
      assert.equal(acctRes.status, 200);
      assert.equal(acctRes.json.broker.companyName, 'DERIV SVG LLC');
      assert.equal(acctRes.json.broker.server, 'Deriv-Server-02');
      assert.equal(acctRes.json.broker.serverRegion, 'SVG');
      assert.equal(acctRes.json.broker.environment, 'real');
      assert.equal(acctRes.json.account.serverRegion, 'SVG');
      assert.equal(acctRes.json.account.environment, 'real');
      assert.equal(acctRes.json.account.accountHolderName, 'Alice Trader');
      assert.equal(acctRes.json.account.accountNumber, 'MT5-R-1001');
      assert.equal(acctRes.json.account.allocatedBalance, 75);

      // Snapshot returns DERIV SVG LLC broker + region + environment + live holder name
      const snapRes = await svcReq('GET', `/api/integrations/metat5/accounts/${aliceStd1Ref}/snapshot`);
      assert.equal(snapRes.status, 200);
      assert.equal(snapRes.json.broker.companyName, 'DERIV SVG LLC');
      assert.equal(snapRes.json.broker.serverRegion, 'SVG');
      assert.equal(snapRes.json.broker.environment, 'real');
      assert.equal(snapRes.json.account.serverRegion, 'SVG');
      assert.equal(snapRes.json.account.environment, 'real');
      assert.equal(snapRes.json.account.accountHolderName, 'Alice Trader');
      assert.equal(snapRes.json.account.allocatedBalance, 75);

      // Demo account lookup returns demo environment & Deriv-Demo
      const demoAcctRes = await svcReq('GET', `/api/integrations/metat5/accounts/${aliceDemoRef}`);
      assert.equal(demoAcctRes.status, 200);
      assert.equal(demoAcctRes.json.broker.server, 'Deriv-Demo');
      assert.equal(demoAcctRes.json.broker.serverRegion, 'SVG');
      assert.equal(demoAcctRes.json.broker.environment, 'demo');
      assert.equal(demoAcctRes.json.account.environment, 'demo');

      // Transfer history lists allocation, withdrawal, transfer_out entries
      const histRes = await svcReq('GET', `/api/integrations/metat5/accounts/${aliceStd1Ref}/transfers?limit=20`);
      assert.equal(histRes.status, 200);
      assert.equal(histRes.json.broker.companyName, 'DERIV SVG LLC');
      assert.ok(histRes.json.transfers.length >= 4);
      const types = new Set(histRes.json.transfers.map((t: any) => t.entryType));
      assert.ok(types.has('allocation'));
      assert.ok(types.has('withdrawal'));
      assert.ok(types.has('transfer_out'));

      // Persisted broker events captured ledger.entry & account.updated for transfers
      const evtRes = await svcReq('GET', `/api/integrations/metat5/accounts/${aliceStd1Ref}/events?sinceSeq=0`);
      assert.equal(evtRes.status, 200);
      const evtTypes = new Set(evtRes.json.events.map((e: any) => e.eventType));
      assert.ok(evtTypes.has('ledger.entry'));
      assert.ok(evtTypes.has('account.updated'));
    });

    await test('13. Reject invalid environment, environment mismatch, invalid currency, and bad account refs with zero mutation', async () => {
      const before = await dbMod.queryOne<any>(
        'SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1',
        [aliceStd1Ref]
      );

      const badEnv = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'wallet_to_metat5',
          destinationAccountRef: aliceStd1Ref,
          environment: 'staging',
          amount: 10,
          currency: 'USD',
        },
        { 'Idempotency-Key': 'bad-env-001' }
      );
      assert.equal(badEnv.status, 400);
      assert.equal(badEnv.json.code, 'INVALID_ENVIRONMENT');

      const conflictEnv = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'wallet_to_metat5',
          destinationAccountRef: aliceStd1Ref,
          environment: 'real',
          isVirtual: true,
          amount: 10,
          currency: 'USD',
        },
        { 'Idempotency-Key': 'conflict-env-001' }
      );
      assert.equal(conflictEnv.status, 400);
      assert.equal(conflictEnv.json.code, 'INVALID_ENVIRONMENT');

      const envMismatch = await svcReq(
        'POST',
        '/api/integrations/metat5/s2s/transfers',
        {
          transferType: 'wallet_to_metat5',
          externalUserId: alice.id,
          destinationAccountRef: aliceStd1Ref,
          environment: 'demo',
          amount: 10,
          currency: 'USD',
        },
        { extraHeaders: { 'Idempotency-Key': 'env-mismatch-001' } }
      );
      assert.equal(envMismatch.status, 400);
      assert.equal(envMismatch.json.code, 'ENVIRONMENT_MISMATCH');

      const badCurrency = await userReq(
        aliceToken,
        'POST',
        '/api/integrations/metat5/transfers',
        {
          transferType: 'wallet_to_metat5',
          destinationAccountRef: aliceStd1Ref,
          amount: 10,
          currency: 'INVALID_123',
        },
        { 'Idempotency-Key': 'bad-currency-001' }
      );
      assert.equal(badCurrency.status, 400);
      assert.equal(badCurrency.json.code, 'INVALID_CURRENCY');

      const badRef = await svcReq(
        'POST',
        '/api/integrations/metat5/s2s/transfers',
        {
          transferType: 'metat5_to_wallet',
          externalUserId: alice.id,
          sourceAccountRef: 'NOT_A_VALID_REF',
          amount: 10,
          currency: 'USD',
        },
        { extraHeaders: { 'Idempotency-Key': 'bad-ref-001' } }
      );
      assert.equal(badRef.status, 400);
      assert.equal(badRef.json.code, 'INVALID_ACCOUNT_REF');

      const missingRef = await svcReq(
        'POST',
        '/api/integrations/metat5/s2s/transfers',
        {
          transferType: 'metat5_to_wallet',
          externalUserId: alice.id,
          sourceAccountRef: 'MT5A_0000000000000000',
          amount: 10,
          currency: 'USD',
        },
        { extraHeaders: { 'Idempotency-Key': 'missing-ref-001' } }
      );
      assert.equal(missingRef.status, 404);
      assert.equal(missingRef.json.code, 'ACCOUNT_NOT_FOUND');

      const after = await dbMod.queryOne<any>(
        'SELECT allocated_balance FROM metat5_accounts WHERE metat5_account_ref = $1',
        [aliceStd1Ref]
      );
      assert.equal(Number(after.allocated_balance), Number(before.allocated_balance));
    });

    await test('14. Strict auth boundary: customer endpoints reject HMAC-only; S2S endpoints reject customer JWT', async () => {
      const unauthAccts = await fetch(`${baseUrl}/api/integrations/metat5/accounts`);
      assert.equal(unauthAccts.status, 401);

      const hmacOnUserAccts = await svcReq('GET', '/api/integrations/metat5/accounts');
      assert.equal(hmacOnUserAccts.status, 401);

      const hmacOnUserTransfer = await svcReq('POST', '/api/integrations/metat5/transfers', {
        transferType: 'wallet_to_metat5',
        destinationAccountRef: aliceStd1Ref,
        amount: 5,
        currency: 'USD',
      });
      assert.equal(hmacOnUserTransfer.status, 401);

      const userAccts = await userReq(aliceToken, 'GET', '/api/integrations/metat5/accounts');
      assert.equal(userAccts.status, 200);
      assert.ok(Array.isArray(userAccts.json.accounts) && userAccts.json.accounts.length >= 4);
      const stdAcct = userAccts.json.accounts.find((a: any) => a.metat5AccountRef === aliceStd1Ref);
      assert.equal(stdAcct.broker, 'DERIV SVG LLC');
      assert.equal(stdAcct.server, 'Deriv-Server-02');
      assert.equal(stdAcct.serverRegion, 'SVG');
      assert.equal(stdAcct.environment, 'real');

      const s2sStreamTokenWithUser = await userReq(aliceToken, 'POST', '/api/integrations/metat5/stream/token', {
        externalUserId: alice.id,
        accountRef: aliceStd1Ref,
      });
      assert.equal(s2sStreamTokenWithUser.status, 401);

      const s2sEventsWithUser = await userReq(
        aliceToken,
        'GET',
        `/api/integrations/metat5/accounts/${aliceStd1Ref}/events?sinceSeq=0`
      );
      assert.equal(s2sEventsWithUser.status, 401);

      const s2sTransferWithUser = await userReq(aliceToken, 'POST', '/api/integrations/metat5/s2s/transfers', {
        transferType: 'wallet_to_metat5',
        externalUserId: alice.id,
        destinationAccountRef: aliceStd1Ref,
        amount: 5,
        currency: 'USD',
      });
      assert.equal(s2sTransferWithUser.status, 401);

      const s2sTransfersHistWithUser = await userReq(
        aliceToken,
        'GET',
        `/api/integrations/metat5/accounts/${aliceStd1Ref}/transfers`
      );
      assert.equal(s2sTransfersHistWithUser.status, 401);

      const streamOk = await svcReq('POST', '/api/integrations/metat5/stream/token', {
        externalUserId: alice.id,
        accountRef: aliceStd1Ref,
      });
      assert.equal(streamOk.status, 200);
      assert.ok(typeof streamOk.json.token === 'string' && streamOk.json.token.length > 20);
      assert.ok(streamOk.json.expiresAt);
      assert.ok(streamOk.json.expiresInSeconds > 0);

      const streamWrongOwner = await svcReq('POST', '/api/integrations/metat5/stream/token', {
        externalUserId: bob.id,
        accountRef: aliceStd1Ref,
      });
      assert.equal(streamWrongOwner.status, 403);
    });

    await test('15. Account ref integrity, cross-user ownership isolation, and environment checks on read/SSO/login/legacy routes', async () => {
      // serializeMetaT5Account rejects NULL/blank metat5_account_ref explicitly with 422
      assert.throws(
        () =>
          serviceMod.serializeMetaT5Account({
            id: 77,
            metat5_account_ref: null,
            user_id: alice.id,
            connected_account_id: aliceStd1.id,
            external_login_id: 'MT5-R-1001',
            account_type: 'Standard',
            wallet_bucket: 'mt5_standard',
            currency: 'USD',
            is_virtual: false,
            leverage: 1000,
            status: 'active',
            allocated_balance: 0,
            reserved_margin: 0,
            unrealized_pnl: 0,
            equity: 0,
            sync_sequence: 0,
            last_synced_at: null,
            last_reconciled_at: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          } as any),
        (err: any) => err?.status === 422 && err?.code === 'MISSING_ACCOUNT_REFERENCE'
      );

      // /config exposes accurate availability status + broker region metadata
      const cfgRes = await userReq(aliceToken, 'GET', '/api/integrations/metat5/config');
      assert.equal(cfgRes.status, 200);
      assert.equal(cfgRes.json.enabled, true);
      assert.equal(cfgRes.json.status, 'available');
      assert.equal(cfgRes.json.broker.companyName, 'DERIV SVG LLC');
      assert.equal(cfgRes.json.broker.realServerRegion, 'SVG');
      assert.equal(cfgRes.json.broker.demoServerRegion, 'SVG');

      // GET /accounts/:ref rejects cross-user externalUserId and wrong environment
      const acctCrossUser = await svcReq(
        'GET',
        `/api/integrations/metat5/accounts/${aliceStd1Ref}?externalUserId=${bob.id}`
      );
      assert.equal(acctCrossUser.status, 403);
      assert.equal(acctCrossUser.json.code, 'ACCOUNT_OWNERSHIP_MISMATCH');

      const acctWrongEnv = await svcReq(
        'GET',
        `/api/integrations/metat5/accounts/${aliceStd1Ref}?environment=demo`
      );
      assert.equal(acctWrongEnv.status, 400);
      assert.equal(acctWrongEnv.json.code, 'ENVIRONMENT_MISMATCH');

      // GET /accounts/:ref/snapshot rejects wrong environment
      const snapWrongEnv = await svcReq(
        'GET',
        `/api/integrations/metat5/accounts/${aliceStd1Ref}/snapshot?environment=demo`
      );
      assert.equal(snapWrongEnv.status, 400);
      assert.equal(snapWrongEnv.json.code, 'ENVIRONMENT_MISMATCH');

      // GET /accounts/:ref/ledger rejects cross-user externalUserId
      const ledgerCrossUser = await svcReq(
        'GET',
        `/api/integrations/metat5/accounts/${aliceStd1Ref}/ledger?externalUserId=${bob.id}`
      );
      assert.equal(ledgerCrossUser.status, 403);
      assert.equal(ledgerCrossUser.json.code, 'ACCOUNT_OWNERSHIP_MISMATCH');

      // Legacy S2S allocation/withdrawal enforce currency & environment validation
      const s2sAllocBadEnv = await svcReq(
        'POST',
        `/api/integrations/metat5/accounts/${aliceStd1Ref}/allocations`,
        { externalUserId: alice.id, amount: 5, currency: 'USD', environment: 'demo' },
        { extraHeaders: { 'Idempotency-Key': 's2s-alloc-bad-env-001' } }
      );
      assert.equal(s2sAllocBadEnv.status, 400);
      assert.equal(s2sAllocBadEnv.json.code, 'ENVIRONMENT_MISMATCH');

      const s2sWithdrawBadCur = await svcReq(
        'POST',
        `/api/integrations/metat5/accounts/${aliceStd1Ref}/withdrawals`,
        { externalUserId: alice.id, amount: 5, currency: 'BAD_123' },
        { extraHeaders: { 'Idempotency-Key': 's2s-wd-bad-cur-001' } }
      );
      assert.equal(s2sWithdrawBadCur.status, 400);
      assert.equal(s2sWithdrawBadCur.json.code, 'INVALID_CURRENCY');

      // SSO ticket rejects mismatched real accountRef + environment=demo
      const ssoMismatch = await userReq(aliceToken, 'POST', '/api/integrations/metat5/sso/tickets', {
        accountRef: aliceStd1Ref,
        environment: 'demo',
      });
      assert.equal(ssoMismatch.status, 400);
      assert.equal(ssoMismatch.json.code, 'ENVIRONMENT_MISMATCH');

      // verify-credentials rejects invalid environment and real/demo mismatch
      const loginBadEnv = await svcReq('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'alice.transfer@example.com',
        password: 'StrongPass!234',
        environment: 'sandbox',
      });
      assert.equal(loginBadEnv.status, 400);
      assert.equal(loginBadEnv.json.code, 'INVALID_ENVIRONMENT');

      const loginEnvMismatch = await svcReq('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'alice.transfer@example.com',
        password: 'StrongPass!234',
        accountRef: aliceStd1Ref,
        environment: 'demo',
      });
      assert.equal(loginEnvMismatch.status, 400);
      assert.equal(loginEnvMismatch.json.code, 'ENVIRONMENT_MISMATCH');
    });

    await test('16. Customer integration routes verify auth before DB and never substitute external_account_ref/external_user_id', async () => {
      // Unauthenticated calls to all 8 customer integration endpoints return 401
      const customerChecks: Array<[string, string]> = [
        ['GET', '/api/integrations/metat5/config'],
        ['GET', '/api/integrations/metat5/accounts'],
        ['POST', '/api/integrations/metat5/sso/tickets'],
        ['POST', '/api/integrations/metat5/sso/tickets/m5sso_test/revoke'],
        ['POST', '/api/integrations/metat5/allocations'],
        ['POST', '/api/integrations/metat5/withdrawals'],
        ['POST', '/api/integrations/metat5/transfers'],
        ['GET', '/api/integrations/metat5/ledger'],
        ['POST', `/api/integrations/metat5/accounts/${aliceStd1Ref}/stream-token`],
      ];
      for (const [method, url] of customerChecks) {
        const res = await fetch(`${baseUrl}${url}`, {
          method,
          headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
          body: method === 'POST' ? '{}' : undefined,
        });
        assert.equal(res.status, 401, `Expected 401 for unauthenticated ${method} ${url}, got ${res.status}`);
      }

      // Passing unverified external_account_ref or external_user_id instead of accountRef never resolves an account
      const badSub1 = await svcReq(
        'POST',
        '/api/integrations/metat5/s2s/transfers',
        {
          transferType: 'metat5_to_wallet',
          externalUserId: alice.id,
          sourceAccountRef: String(alice.id),
          amount: 5,
          currency: 'USD',
        },
        { extraHeaders: { 'Idempotency-Key': 'no-sub-userid-001' } }
      );
      assert.equal(badSub1.status, 400);
      assert.equal(badSub1.json.code, 'INVALID_ACCOUNT_REF');

      const badSub2 = await svcReq(
        'POST',
        '/api/integrations/metat5/s2s/transfers',
        {
          transferType: 'metat5_to_wallet',
          externalUserId: alice.id,
          sourceAccountRef: 'MT5-R-1001',
          amount: 5,
          currency: 'USD',
        },
        { extraHeaders: { 'Idempotency-Key': 'no-sub-tdnum-001' } }
      );
      assert.equal(badSub2.status, 400);
      assert.equal(badSub2.json.code, 'INVALID_ACCOUNT_REF');
    });

    await test('17. Real & Demo snapshot parity, SSO/stream/events alignment, malformed ref rejections, and CFD balance reconciliation', async () => {
      // Malformed/non-MT5A_ refs rejected explicitly with 400 INVALID_ACCOUNT_REF
      for (const badRef of ['TRADE-DERIV-CFD', 'TD123456']) {
        const badSnap = await svcReq('GET', `/api/integrations/metat5/accounts/${badRef}/snapshot`);
        assert.equal(badSnap.status, 400);
        assert.equal(badSnap.json.code, 'INVALID_ACCOUNT_REF');

        const badEvents = await svcReq('GET', `/api/integrations/metat5/accounts/${badRef}/events?sinceSeq=0`);
        assert.equal(badEvents.status, 400);
        assert.equal(badEvents.json.code, 'INVALID_ACCOUNT_REF');

        const badStream = await svcReq('POST', '/api/integrations/metat5/stream/token', {
          externalUserId: alice.id,
          accountRef: badRef,
        });
        assert.equal(badStream.status, 400);
        assert.equal(badStream.json.code, 'INVALID_ACCOUNT_REF');

        const badRedeemHint = await svcReq('POST', '/api/integrations/metat5/sso/redeem', {
          ticket: 'td_sso_placeholder_ticket_0123456789abcdef',
          accountRef: badRef,
        });
        assert.equal(badRedeemHint.status, 400);
        assert.equal(badRedeemHint.json.code, 'INVALID_ACCOUNT_REF');
      }

      // Real & Demo snapshots expose all canonical fields consistently
      for (const [ref, expectedEnv, expectedServer] of [
        [aliceStd1Ref, 'real', 'Deriv-Server-02'],
        [aliceDemoRef, 'demo', 'Deriv-Demo'],
      ] as const) {
        const snap = await svcReq('GET', `/api/integrations/metat5/accounts/${ref}/snapshot?environment=${expectedEnv}`);
        assert.equal(snap.status, 200, JSON.stringify(snap.json));
        assert.equal(snap.json.broker.server, expectedServer);
        assert.equal(snap.json.broker.region, 'SVG');
        assert.equal(snap.json.broker.environment, expectedEnv);
        assert.equal(snap.json.broker.brokerName, 'DERIV SVG LLC');

        const acct = snap.json.account;
        assert.equal(typeof acct.balance, 'number');
        assert.equal(typeof acct.equity, 'number');
        assert.equal(typeof acct.margin, 'number');
        assert.equal(typeof acct.freeMargin, 'number');
        assert.ok(acct.marginLevel === null || typeof acct.marginLevel === 'number');
        assert.equal(typeof acct.leverage, 'number');
        assert.equal(acct.marginMode, 'hedging');
        assert.equal(acct.server, expectedServer);
        assert.equal(acct.region, 'SVG');
        assert.equal(acct.brokerName, 'DERIV SVG LLC');
        assert.equal(acct.cfdAccountId, ref);
        assert.equal(acct.tradeDerivUserId, alice.id);
        assert.equal(acct.metat5AccountRef, ref);
        assert.equal(acct.accountMode, expectedEnv);

        const streamRes = await svcReq('POST', '/api/integrations/metat5/stream/token', {
          externalUserId: alice.id,
          accountRef: ref,
          environment: expectedEnv,
        });
        assert.equal(streamRes.status, 200, JSON.stringify(streamRes.json));
        assert.equal(streamRes.json.cfdAccountId, ref);
        assert.equal(streamRes.json.tradeDerivUserId, alice.id);
        assert.equal(streamRes.json.server, expectedServer);
        assert.equal(streamRes.json.region, 'SVG');
        assert.equal(streamRes.json.marginMode, 'hedging');

        const eventsRes = await svcReq('GET', `/api/integrations/metat5/accounts/${ref}/events?sinceSeq=0`);
        assert.equal(eventsRes.status, 200, JSON.stringify(eventsRes.json));
        assert.equal(eventsRes.json.cfdAccountId, ref);
        assert.equal(eventsRes.json.tradeDerivUserId, alice.id);
        assert.equal(eventsRes.json.broker.server, expectedServer);
        assert.equal(eventsRes.json.broker.region, 'SVG');
      }

      // Environment filter on by-user endpoint isolates real vs demo cleanly
      const demoOnly = await svcReq('GET', `/api/integrations/metat5/accounts/by-user/${alice.id}?environment=demo`);
      assert.equal(demoOnly.status, 200);
      assert.ok(demoOnly.json.accounts.length >= 1);
      assert.ok(demoOnly.json.accounts.every((a: any) => a.isVirtual === true && a.server === 'Deriv-Demo'));

      // Non-destructive Demo SSO ticket issuance + redeem for user with NO pre-existing demo CFD row
      const charlie = await dbMod.queryOne<{ id: number; email: string; role: string }>(
        `INSERT INTO users (email, full_name, password_hash, status, email_verified, role, virtual_workspace_balance, real_wallets_json, demo_wallets_json, trading_suspended)
         VALUES ($1, $2, $3, 'active', TRUE, 'user', 0.00, $4::jsonb, $5::jsonb, FALSE)
         RETURNING id, email, role`,
        [
          'charlie.demo@example.com',
          'Charlie Demo',
          hash,
          JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
          JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
        ]
      );
      assert(charlie);
      const charlieToken = authMod.signUserToken(charlie);
      const issuedDemo = await userReq(charlieToken, 'POST', '/api/integrations/metat5/sso/tickets', {
        environment: 'demo',
        preferredBucket: 'mt5_standard',
      });
      assert.equal(issuedDemo.status, 201, JSON.stringify(issuedDemo.json));
      assert.equal(issuedDemo.json.broker.server, 'Deriv-Demo');
      assert.equal(issuedDemo.json.broker.region, 'SVG');
      assert.equal(issuedDemo.json.account.accountMode, 'demo');
      assert.match(issuedDemo.json.account.metat5AccountRef, /^MT5A_[A-F0-9]{12,32}$/);
      assert.equal(issuedDemo.json.account.balance, 0);

      // Extract ticket from launchUrl hash and redeem it
      const launchUrl = new URL(issuedDemo.json.launchUrl);
      const hashParams = new URLSearchParams(launchUrl.hash.replace(/^#/, ''));
      const demoTicket = hashParams.get('ticket');
      assert(demoTicket);
      const redeemedDemo = await svcReq('POST', '/api/integrations/metat5/sso/redeem', {
        ticket: demoTicket,
        accountRef: issuedDemo.json.account.metat5AccountRef,
      });
      assert.equal(redeemedDemo.status, 200, JSON.stringify(redeemedDemo.json));
      assert.equal(redeemedDemo.json.user.tradeDerivUserId, charlie.id);
      assert.equal(redeemedDemo.json.user.cfdAccountId, issuedDemo.json.account.metat5AccountRef);
      assert.equal(redeemedDemo.json.user.server, 'Deriv-Demo');
      assert.equal(redeemedDemo.json.user.region, 'SVG');
      assert.equal(redeemedDemo.json.user.marginMode, 'hedging');

      // CFD balance reconciliation: stale connected_accounts.last_known_balance (0.00) reconciles to synced 71.59
      const dave = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO users (email, full_name, password_hash, status, email_verified, role, virtual_workspace_balance, real_wallets_json, demo_wallets_json, trading_suspended)
         VALUES ($1, $2, $3, 'active', TRUE, 'user', 0.00, $4::jsonb, $5::jsonb, FALSE)
         RETURNING id`,
        [
          'dave.reconcile@example.com',
          'Dave Reconcile',
          hash,
          JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 71.59, mt5_gold: 0, exchange_usdt: 0 }),
          JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
        ]
      );
      assert(dave);
      const daveCa1 = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status)
         VALUES ($1, 'MT5-R-7159', 'MT5-R-7159', 'Standard', 'mt5', 'USD', FALSE, 0.00, 0.00, 'active') RETURNING id`,
        [dave.id]
      );
      const daveCa2 = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status)
         VALUES ($1, 'MT5-R-7160', 'MT5-R-7160', 'Standard 2', 'mt5', 'USD', FALSE, 71.59, 71.59, 'active') RETURNING id`,
        [dave.id]
      );
      assert(daveCa1 && daveCa2);
      const ref1 = 'MT5A_1111111111111111';
      const ref2 = 'MT5A_2222222222222222';
      await dbMod.execute(
        `INSERT INTO metat5_accounts (
           metat5_account_ref, user_id, connected_account_id, external_login_id,
           account_type, wallet_bucket, currency, is_virtual, leverage, status,
           allocated_balance, reserved_margin, unrealized_pnl, equity, sync_sequence
         ) VALUES
         ($1, $2, $3, 'MT5-R-7159', 'Standard', 'mt5_standard', 'USD', FALSE, 1000, 'active', 71.59, 0.00, 0.00, 71.59, 1),
         ($4, $2, $5, 'MT5-R-7160', 'Standard 2', 'mt5_standard', 'USD', FALSE, 1000, 'active', 0.00, 0.00, 0.00, 0.00, 0)`,
        [ref1, dave.id, daveCa1.id, ref2, daveCa2.id]
      );
      const reconciled = await serviceMod.listConnectedAccountsWithMetaT5(dave.id);
      const r1 = reconciled.find((r) => r.id === daveCa1.id);
      const r2 = reconciled.find((r) => r.id === daveCa2.id);
      assert.equal(r1.metat5_account_ref, ref1);
      assert.equal(Number(r1.balance), 71.59);
      assert.equal(Number(r1.allocated_balance), 71.59);
      assert.equal(r2.metat5_account_ref, ref2);
      assert.equal(Number(r2.balance), 71.59); // Preserved un-synced last_known_balance instead of drifting to 0.00
    });

    await test('18. SSO mint-to-redeem returns full Real (71.59) + Demo accounts, selectedAccount, stream JWT, and verify-credentials handles success & rejections', async () => {
      const evePassword = 'EveStrong!Password#2026';
      const eveHash = await pwdMod.hashPasswordArgon2id(evePassword);
      const eve = await dbMod.queryOne<{ id: number; email: string; role: string }>(
        `INSERT INTO users (email, full_name, password_hash, status, email_verified, role, virtual_workspace_balance, real_wallets_json, demo_wallets_json, trading_suspended)
         VALUES ($1, $2, $3, 'active', TRUE, 'user', 0.00, $4::jsonb, $5::jsonb, FALSE)
         RETURNING id, email, role`,
        [
          'eve.sso@example.com',
          'Eve Full Accounts',
          eveHash,
          JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 71.59, mt5_gold: 0, exchange_usdt: 0 }),
          JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
        ]
      );
      assert(eve);

      const eveRealCa = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status)
         VALUES ($1, 'MT5-EVE-STD3', 'MT5-EVE-STD3', 'CFDs | Standard 3', 'mt5', 'USD', FALSE, 71.59, 71.59, 'active')
         RETURNING id`,
        [eve.id]
      );
      const eveDemoCa = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status)
         VALUES ($1, 'MT5-EVE-DEMO', 'MT5-EVE-DEMO', 'CFDs | Demo', 'mt5', 'USD', TRUE, 0.00, 0.00, 'active')
         RETURNING id`,
        [eve.id]
      );
      assert(eveRealCa && eveDemoCa);

      const eveRealRef = 'MT5A_3333333333333333';
      const eveDemoRef = 'MT5A_4444444444444444';
      await dbMod.execute(
        `INSERT INTO metat5_accounts (
           metat5_account_ref, user_id, connected_account_id, external_login_id,
           account_type, wallet_bucket, currency, is_virtual, leverage, status,
           allocated_balance, reserved_margin, unrealized_pnl, equity, sync_sequence
         ) VALUES
         ($1, $2, $3, 'MT5-EVE-STD3', 'CFDs | Standard 3', 'mt5_standard', 'USD', FALSE, 1000, 'active', 71.59, 0.00, 0.00, 71.59, 1),
         ($4, $2, $5, 'MT5-EVE-DEMO', 'CFDs | Demo', 'mt5_standard', 'USD', TRUE, 1000, 'active', 0.00, 0.00, 0.00, 0.00, 1)`,
        [eveRealRef, eve.id, eveRealCa.id, eveDemoRef, eveDemoCa.id]
      );

      // (a) Mint -> redeem SSO round-trip from Real CFDs | Standard 3 (71.59)
      const eveToken = authMod.signUserToken(eve);
      const issuedReal = await userReq(eveToken, 'POST', '/api/integrations/metat5/sso/tickets', {
        accountRef: eveRealRef,
        environment: 'real',
      });
      assert.equal(issuedReal.status, 201, JSON.stringify(issuedReal.json));
      const realTicket = new URLSearchParams(new URL(issuedReal.json.launchUrl).hash.replace(/^#/, '')).get('ticket');
      assert(realTicket);

      const redeemed = await svcReq('POST', '/api/integrations/metat5/sso/redeem', {
        ticket: realTicket,
        accountRef: eveRealRef,
      });
      assert.equal(redeemed.status, 200, JSON.stringify(redeemed.json));
      assert.equal(redeemed.json.user.tradeDerivUserId, eve.id);
      assert.equal(redeemed.json.user.email, 'eve.sso@example.com');
      assert.equal(redeemed.json.user.fullName, 'Eve Full Accounts');
      assert.equal(redeemed.json.metat5AccountRef, eveRealRef);
      assert.equal(redeemed.json.selectedAccount.metat5AccountRef, eveRealRef);
      assert.equal(redeemed.json.selectedAccount.balance, 71.59);
      assert.equal(redeemed.json.selectedAccount.server, 'Deriv-Server-02');
      assert.equal(redeemed.json.selectedAccount.region, 'SVG');
      assert.equal(redeemed.json.selectedAccount.brokerName, 'DERIV SVG LLC');
      assert.equal(redeemed.json.primaryAccount.metat5AccountRef, eveRealRef);
      assert.ok(Array.isArray(redeemed.json.accounts) && redeemed.json.accounts.length === 2);

      const realInList = redeemed.json.accounts.find((a: any) => a.metat5AccountRef === eveRealRef);
      const demoInList = redeemed.json.accounts.find((a: any) => a.metat5AccountRef === eveDemoRef);
      assert.ok(realInList, 'Expected Real CFDs | Standard 3 account in SSO redeem accounts list');
      assert.equal(realInList.balance, 71.59);
      assert.equal(realInList.accountType, 'CFDs | Standard 3');
      assert.equal(realInList.server, 'Deriv-Server-02');
      assert.ok(demoInList, 'Expected Demo Deriv-Demo account in SSO redeem accounts list');
      assert.equal(demoInList.isVirtual, true);
      assert.equal(demoInList.server, 'Deriv-Demo');

      const redeemJwtPayload = JSON.parse(Buffer.from(redeemed.json.stream.token.split('.')[1], 'base64url').toString('utf8'));
      assert.equal(redeemJwtPayload.iss, 'trade-deriv-broker');
      assert.equal(redeemJwtPayload.aud, 'metat5-stream');
      assert.equal(redeemJwtPayload.scope, 'metat5_stream');
      assert.equal(redeemJwtPayload.accountRef, eveRealRef);
      assert.equal(redeemJwtPayload.userId, eve.id);

      // SSO explicit rejection codes
      const replayRedeem = await svcReq('POST', '/api/integrations/metat5/sso/redeem', { ticket: realTicket });
      assert.equal(replayRedeem.status, 401);
      assert.equal(replayRedeem.json.code, 'TICKET_ALREADY_REDEEMED');

      const invalidRedeem = await svcReq('POST', '/api/integrations/metat5/sso/redeem', {
        ticket: 'td_sso_nonexistent_ticket_0123456789abcdef',
      });
      assert.equal(invalidRedeem.status, 401);
      assert.equal(invalidRedeem.json.code, 'TICKET_INVALID');

      const shortRedeem = await svcReq('POST', '/api/integrations/metat5/sso/redeem', { ticket: 'bad' });
      assert.equal(shortRedeem.status, 400);
      assert.equal(shortRedeem.json.code, 'INVALID_TICKET_FORMAT');

      const issuedExp = await userReq(eveToken, 'POST', '/api/integrations/metat5/sso/tickets', {
        accountRef: eveDemoRef,
        environment: 'demo',
      });
      assert.equal(issuedExp.status, 201);
      const expTicket = new URLSearchParams(new URL(issuedExp.json.launchUrl).hash.replace(/^#/, '')).get('ticket');
      assert(expTicket);
      await dbMod.execute(
        `UPDATE metat5_sso_tickets SET expires_at = NOW() - INTERVAL '5 minutes' WHERE ticket_id = $1`,
        [issuedExp.json.ticketId]
      );
      const expiredRedeem = await svcReq('POST', '/api/integrations/metat5/sso/redeem', { ticket: expTicket });
      assert.equal(expiredRedeem.status, 401);
      assert.equal(expiredRedeem.json.code, 'TICKET_EXPIRED');

      // (b) verify-credentials login success & explicit rejection codes
      const loginOk = await svcReq('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'eve.sso@example.com',
        password: evePassword,
        accountRef: eveRealRef,
        environment: 'real',
      });
      assert.equal(loginOk.status, 200, JSON.stringify(loginOk.json));
      assert.equal(loginOk.json.user.tradeDerivUserId, eve.id);
      assert.equal(loginOk.json.user.email, 'eve.sso@example.com');
      assert.equal(loginOk.json.user.fullName, 'Eve Full Accounts');
      assert.equal(loginOk.json.user.metat5AccountRef, eveRealRef);
      assert.equal(loginOk.json.user.server, 'Deriv-Server-02');
      assert.equal(loginOk.json.user.region, 'SVG');
      assert.equal(loginOk.json.user.brokerName, 'DERIV SVG LLC');
      assert.equal(loginOk.json.metat5AccountRef, eveRealRef);
      assert.equal(loginOk.json.selectedAccount.metat5AccountRef, eveRealRef);
      assert.equal(loginOk.json.primaryAccount.balance, 71.59);
      assert.equal(loginOk.json.accounts.length, 2);

      const loginStreamPayload = JSON.parse(Buffer.from(loginOk.json.stream.token.split('.')[1], 'base64url').toString('utf8'));
      assert.equal(loginStreamPayload.iss, 'trade-deriv-broker');
      assert.equal(loginStreamPayload.aud, 'metat5-stream');

      const loginBadPass = await svcReq('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'eve.sso@example.com',
        password: 'wrong-password-123',
      });
      assert.equal(loginBadPass.status, 401);
      assert.equal(loginBadPass.json.code, 'INVALID_CREDENTIALS');

      const loginBadFormat = await svcReq('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'not-an-email',
        password: '',
      });
      assert.equal(loginBadFormat.status, 400);
      assert.equal(loginBadFormat.json.code, 'INVALID_CREDENTIALS_FORMAT');

      await dbMod.execute(`UPDATE users SET status = 'suspended' WHERE id = $1`, [eve.id]);
      const loginInactive = await svcReq('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'eve.sso@example.com',
        password: evePassword,
      });
      assert.equal(loginInactive.status, 403);
      assert.equal(loginInactive.json.code, 'USER_ACCOUNT_INACTIVE');
      await dbMod.execute(`UPDATE users SET status = 'active' WHERE id = $1`, [eve.id]);

      // (c) Direct stream/token JWT claims check
      const streamRes = await svcReq('POST', '/api/integrations/metat5/stream/token', {
        externalUserId: eve.id,
        accountRef: eveDemoRef,
        environment: 'demo',
      });
      assert.equal(streamRes.status, 200, JSON.stringify(streamRes.json));
      const directJwtPayload = JSON.parse(Buffer.from(streamRes.json.token.split('.')[1], 'base64url').toString('utf8'));
      assert.equal(directJwtPayload.iss, 'trade-deriv-broker');
      assert.equal(directJwtPayload.aud, 'metat5-stream');
      assert.equal(directJwtPayload.scope, 'metat5_stream');
      assert.equal(directJwtPayload.accountRef, eveDemoRef);
      assert.equal(directJwtPayload.userId, eve.id);
    });
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (dbModule?.pool) {
      await dbModule.pool.end();
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nMETAT5 Transfer Verification Results: ${passed} passed, ${failed} failed`);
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
