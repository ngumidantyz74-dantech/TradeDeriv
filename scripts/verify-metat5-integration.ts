import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'metat5-verify-'));
const testSecret = crypto.randomBytes(32).toString('hex');
const testKeyId = 'metat5-test-key';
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
    const [configMod, dbMod, authMod, cryptoMod, routesMod, pwMod, svcMod] = await Promise.all([
      import('../server/config.ts'),
      import('../server/db.ts'),
      import('../server/middleware/auth.ts'),
      import('../server/metat5/crypto.ts'),
      import('../server/routes/metat5.ts'),
      import('../server/password-hash.ts'),
      import('../server/metat5/service.ts'),
    ]);

    dbModule = dbMod;
    await dbMod.ensureDatabaseSchema();

    // Build Express app mirroring server.ts rawBody capture for /api/integrations/metat5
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
    app.use('/api', routesMod.default);

    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert(addr && typeof addr === 'object', 'Expected ephemeral server address');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Helpers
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
        signPath?: string;
        overrideSignature?: string;
        extraHeaders?: Record<string, string>;
      } = {}
    ) {
      const rawBody =
        body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
      const timestamp = opts.timestamp ?? String(Math.floor(Date.now() / 1000));
      const nonce = opts.nonce ?? makeNonce();
      const keyId = opts.keyId ?? testKeyId;
      const sig =
        opts.overrideSignature ??
        cryptoMod.signMetaT5Request({
          secret: opts.secret ?? testSecret,
          method,
          pathWithQuery: opts.signPath ?? reqPath,
          timestamp,
          nonce,
          rawBody,
        });

      const res = await fetch(`${baseUrl}${reqPath}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-MetaT5-Key-Id': keyId,
          'X-MetaT5-Timestamp': timestamp,
          'X-MetaT5-Nonce': nonce,
          'X-MetaT5-Signature': sig,
          ...(opts.extraHeaders || {}),
        },
        body: method === 'GET' ? undefined : rawBody || undefined,
        signal: AbortSignal.timeout(10000),
      });
      const json = (await res.json()) as any;
      return { status: res.status, json, nonce, timestamp, sig };
    }

    // Seed two isolated users + one suspended user with explicit wallets
    const realWalletA = JSON.stringify({
      main_usd: 250.0,
      options: 0,
      mt5_standard: 40.0,
      mt5_gold: 0,
      exchange_usdt: 0,
    });
    const realWalletB = JSON.stringify({
      main_usd: 100.0,
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    });
    const userA = await dbMod.queryOne<{ id: number; email: string; role: string }>(
      `INSERT INTO users (full_name, email, password_hash, status, email_verified, role, real_wallets_json, demo_wallets_json)
       VALUES ($1, $2, $3, 'active', TRUE, 'user', $4, $5) RETURNING id, email, role`,
      ['Alice Trader', 'alice@example.com', 'hash_a', realWalletA, JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 })]
    );
    const userB = await dbMod.queryOne<{ id: number; email: string; role: string }>(
      `INSERT INTO users (full_name, email, password_hash, status, email_verified, role, real_wallets_json, demo_wallets_json)
       VALUES ($1, $2, $3, 'active', TRUE, 'user', $4, $5) RETURNING id, email, role`,
      ['Bob Trader', 'bob@example.com', 'hash_b', realWalletB, JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 })]
    );
    const userSuspended = await dbMod.queryOne<{ id: number; email: string; role: string }>(
      `INSERT INTO users (full_name, email, password_hash, status, email_verified, role, trading_suspended, real_wallets_json)
       VALUES ($1, $2, $3, 'active', TRUE, 'user', TRUE, $4) RETURNING id, email, role`,
      ['Suspended User', 'suspended@example.com', 'hash_s', realWalletB]
    );

    assert(userA && userB && userSuspended, 'Seeded users must exist');
    const tokenA = authMod.signUserToken(userA);
    const tokenB = authMod.signUserToken(userB);
    const tokenSuspended = authMod.signUserToken(userSuspended);

    let accountRefA = '';
    let connectedAccountIdA = 0;
    let firstTicket = '';
    let firstTicketId = '';

    await test('1. Config endpoint returns safe metadata without exposing secrets', async () => {
      const { status, json } = await userReq(tokenA, 'GET', '/api/integrations/metat5/config');
      assert.equal(status, 200);
      assert.equal(json.ok, true);
      assert.equal(json.enabled, true);
      assert.equal(json.terminalUrl, testBaseUrl);
      assert.equal(json.callbackPath, '/sso/callback');
      assert.equal(json.ticketTtlSeconds, 90);
      assert(!JSON.stringify(json).includes(testSecret), 'Secret must never appear in config response');
    });

    await test('2. Unauthenticated config & ticket creation fail with 401', async () => {
      const r1 = await fetch(`${baseUrl}/api/integrations/metat5/config`);
      assert.equal(r1.status, 401);
      const r2 = await fetch(`${baseUrl}/api/integrations/metat5/sso/tickets`, { method: 'POST' });
      assert.equal(r2.status, 401);
    });

    await test('3. SSO ticket creation stores only SHA-256 hash, uses URL fragment, and starts account at 0.00 (no fake capital)', async () => {
      const { status, json } = await userReq(tokenA, 'POST', '/api/integrations/metat5/sso/tickets', {
        isVirtual: false,
        preferredBucket: 'mt5_standard',
      });
      assert.equal(status, 201);
      assert.equal(json.ok, true);
      assert.equal(json.account.allocatedBalance, 0, 'New mapped account MUST start at 0.00');
      assert.equal(json.account.availableBalance, 0);
      assert.equal(json.account.reservedMargin, 0);
      assert.equal(json.account.isVirtual, false);
      assert.equal('ticket' in json, false, 'Raw ticket should only ride inside launchUrl fragment');

      accountRefA = json.account.metat5AccountRef;
      connectedAccountIdA = json.account.connectedAccountId;
      firstTicketId = json.ticketId;

      const parsedUrl = new URL(json.launchUrl);
      assert.equal(parsedUrl.origin, testBaseUrl);
      assert.equal(parsedUrl.pathname, '/sso/callback');
      assert.equal(parsedUrl.search, '', 'Ticket must NOT be placed in query string');
      const fragParams = new URLSearchParams(parsedUrl.hash.replace(/^#/, ''));
      firstTicket = fragParams.get('ticket') || '';
      assert(firstTicket.startsWith('td_sso_'), 'Ticket format mismatch');
      assert.equal(fragParams.get('account'), accountRefA);

      const stored = await dbMod.queryOne<{ ticket_hash: string; status: string }>(
        'SELECT ticket_hash, status FROM metat5_sso_tickets WHERE ticket_id = $1',
        [firstTicketId]
      );
      assert(stored);
      assert.equal(stored.status, 'issued');
      assert.notEqual(stored.ticket_hash, firstTicket, 'Raw ticket must never be persisted');
      assert.equal(stored.ticket_hash, cryptoMod.hashSsoTicket(firstTicket));
    });

    await test('4. Demo ticket mapping also starts at 0.00 (no automatic demo capital)', async () => {
      const { status, json } = await userReq(tokenA, 'POST', '/api/integrations/metat5/sso/tickets', {
        isVirtual: true,
        preferredBucket: 'mt5_standard',
      });
      assert.equal(status, 201);
      assert.equal(json.account.isVirtual, true);
      assert.equal(json.account.allocatedBalance, 0);
    });

    await test('5. Trading-suspended user cannot issue SSO ticket', async () => {
      const { status, json } = await userReq(tokenSuspended, 'POST', '/api/integrations/metat5/sso/tickets', {
        isVirtual: false,
      });
      assert.equal(status, 403);
      assert.equal(json.code, 'TRADING_SUSPENDED');
    });

    await test('6. HMAC auth rejects tampered body, wrong path, expired/future timestamp, wrong keyId, and replayed nonce', async () => {
      // Wrong keyId
      const badKey = await svcReq('GET', `/api/integrations/metat5/accounts/${accountRefA}`, undefined, {
        keyId: 'wrong-key',
      });
      assert.equal(badKey.status, 401);
      assert.equal(badKey.json.code, 'INVALID_KEY_ID');

      // Wrong path signed
      const badPath = await svcReq('GET', `/api/integrations/metat5/accounts/${accountRefA}`, undefined, {
        signPath: '/api/integrations/metat5/accounts/OTHER',
      });
      assert.equal(badPath.status, 401);
      assert.equal(badPath.json.code, 'INVALID_SIGNATURE');

      // Tampered body
      const ts = String(Math.floor(Date.now() / 1000));
      const n = makeNonce();
      const origSig = cryptoMod.signMetaT5Request({
        secret: testSecret,
        method: 'POST',
        pathWithQuery: '/api/integrations/metat5/sso/redeem',
        timestamp: ts,
        nonce: n,
        rawBody: JSON.stringify({ ticket: firstTicket }),
      });
      const tampered = await svcReq(
        'POST',
        '/api/integrations/metat5/sso/redeem',
        JSON.stringify({ ticket: `${firstTicket}_x` }),
        { timestamp: ts, nonce: n, overrideSignature: origSig }
      );
      assert.equal(tampered.status, 401);
      assert.equal(tampered.json.code, 'INVALID_SIGNATURE');

      // Stale timestamp (-600s)
      const stale = await svcReq('GET', `/api/integrations/metat5/accounts/${accountRefA}`, undefined, {
        timestamp: String(Math.floor(Date.now() / 1000) - 600),
      });
      assert.equal(stale.status, 401);
      assert.equal(stale.json.code, 'TIMESTAMP_OUT_OF_RANGE');

      // Future timestamp (+600s)
      const future = await svcReq('GET', `/api/integrations/metat5/accounts/${accountRefA}`, undefined, {
        timestamp: String(Math.floor(Date.now() / 1000) + 600),
      });
      assert.equal(future.status, 401);
      assert.equal(future.json.code, 'TIMESTAMP_OUT_OF_RANGE');

      // Valid request followed by nonce replay
      const valid = await svcReq('GET', `/api/integrations/metat5/accounts/${accountRefA}`);
      assert.equal(valid.status, 200);
      assert.equal(valid.json.account.metat5AccountRef, accountRefA);

      const replayed = await svcReq('GET', `/api/integrations/metat5/accounts/${accountRefA}`, undefined, {
        timestamp: valid.timestamp,
        nonce: valid.nonce,
        overrideSignature: valid.sig,
      });
      assert.equal(replayed.status, 401);
      assert.equal(replayed.json.code, 'NONCE_REPLAYED');
    });

    await test('7. Concurrent SSO redemption allows exactly 1 winner and rejects replays', async () => {
      const results = await Promise.all([
        svcReq('POST', '/api/integrations/metat5/sso/redeem', { ticket: firstTicket }),
        svcReq('POST', '/api/integrations/metat5/sso/redeem', { ticket: firstTicket }),
        svcReq('POST', '/api/integrations/metat5/sso/redeem', { ticket: firstTicket }),
      ]);
      const successes = results.filter((r) => r.status === 200);
      const replays = results.filter((r) => r.status === 401 && r.json.code === 'TICKET_ALREADY_REDEEMED');
      assert.equal(successes.length, 1, 'Exactly one concurrent redemption must succeed');
      assert.equal(replays.length, 2, 'Remaining concurrent redemptions must fail as already redeemed');
      assert.equal(successes[0].json.user.userId, userA.id);
      assert.equal(successes[0].json.account.metat5AccountRef, accountRefA);

      // Post-redemption replay
      const after = await svcReq('POST', '/api/integrations/metat5/sso/redeem', { ticket: firstTicket });
      assert.equal(after.status, 401);
      assert.equal(after.json.code, 'TICKET_ALREADY_REDEEMED');
    });

    await test('8. Expired and revoked SSO tickets are rejected', async () => {
      // Expired
      const expIssued = await userReq(tokenA, 'POST', '/api/integrations/metat5/sso/tickets', {
        accountRef: accountRefA,
      });
      assert.equal(expIssued.status, 201);
      const expTicket = new URLSearchParams(new URL(expIssued.json.launchUrl).hash.slice(1)).get('ticket')!;
      await dbMod.execute(
        "UPDATE metat5_sso_tickets SET expires_at = NOW() - INTERVAL '5 seconds' WHERE ticket_id = $1",
        [expIssued.json.ticketId]
      );
      const expRedeem = await svcReq('POST', '/api/integrations/metat5/sso/redeem', { ticket: expTicket });
      assert.equal(expRedeem.status, 401);
      assert.equal(expRedeem.json.code, 'TICKET_EXPIRED');

      // User-revoked (also verify User B cannot revoke User A's ticket)
      const revIssued = await userReq(tokenA, 'POST', '/api/integrations/metat5/sso/tickets', {
        accountRef: accountRefA,
      });
      const revTicket = new URLSearchParams(new URL(revIssued.json.launchUrl).hash.slice(1)).get('ticket')!;
      const bobRevoke = await userReq(
        tokenB,
        'POST',
        `/api/integrations/metat5/sso/tickets/${revIssued.json.ticketId}/revoke`,
        {}
      );
      assert.equal(bobRevoke.status, 403);
      assert.equal(bobRevoke.json.code, 'TICKET_OWNERSHIP_MISMATCH');

      const aliceRevoke = await userReq(
        tokenA,
        'POST',
        `/api/integrations/metat5/sso/tickets/${revIssued.json.ticketId}/revoke`,
        {}
      );
      assert.equal(aliceRevoke.status, 200);
      assert.equal(aliceRevoke.json.status, 'revoked');

      const revRedeem = await svcReq('POST', '/api/integrations/metat5/sso/redeem', { ticket: revTicket });
      assert.equal(revRedeem.status, 401);
      assert.equal(revRedeem.json.code, 'TICKET_REVOKED');

      // Service-revoked
      const svcRevIssued = await userReq(tokenA, 'POST', '/api/integrations/metat5/sso/tickets', {
        accountRef: accountRefA,
      });
      const svcRevTicket = new URLSearchParams(new URL(svcRevIssued.json.launchUrl).hash.slice(1)).get('ticket')!;
      const svcRev = await svcReq('POST', '/api/integrations/metat5/sso/revoke', {
        ticketId: svcRevIssued.json.ticketId,
        reason: 'security_check',
      });
      assert.equal(svcRev.status, 200);
      const svcRevRedeem = await svcReq('POST', '/api/integrations/metat5/sso/redeem', { ticket: svcRevTicket });
      assert.equal(svcRevRedeem.status, 401);
      assert.equal(svcRevRedeem.json.code, 'TICKET_REVOKED');
    });

    await test('9. Strict user isolation blocks cross-user ticket, allocation, withdrawal, and ledger access', async () => {
      const t = await userReq(tokenB, 'POST', '/api/integrations/metat5/sso/tickets', { accountRef: accountRefA });
      assert.equal(t.status, 403);

      const a = await userReq(
        tokenB,
        'POST',
        '/api/integrations/metat5/allocations',
        { accountRef: accountRefA, amount: 10 },
        { 'Idempotency-Key': 'iso-alloc-0001' }
      );
      assert.equal(a.status, 403);

      const w = await userReq(
        tokenB,
        'POST',
        '/api/integrations/metat5/withdrawals',
        { accountRef: accountRefA, amount: 10 },
        { 'Idempotency-Key': 'iso-wdr-0001' }
      );
      assert.equal(w.status, 403);

      const l = await userReq(tokenB, 'GET', `/api/integrations/metat5/ledger?accountRef=${accountRefA}`);
      assert.equal(l.status, 403);

      const ac = await userReq(tokenB, 'GET', '/api/integrations/metat5/accounts');
      assert.equal(ac.status, 200);
      assert.equal(ac.json.accounts.length, 0);
    });

    await test('10. Insufficient wallet balance rejects allocation without moving funds', async () => {
      const res = await userReq(
        tokenA,
        'POST',
        '/api/integrations/metat5/allocations',
        { accountRef: accountRefA, amount: 500, sourceBucket: 'main_usd' },
        { 'Idempotency-Key': 'alloc-too-large-01' }
      );
      assert.equal(res.status, 409);
      assert.equal(res.json.code, 'INSUFFICIENT_WALLET_BALANCE');
    });

    await test('11. Atomic allocation debits wallet once, credits account + connected_accounts, and enforces idempotency', async () => {
      const res1 = await userReq(
        tokenA,
        'POST',
        '/api/integrations/metat5/allocations',
        { accountRef: accountRefA, amount: 120.5, sourceBucket: 'main_usd', note: 'Initial CFD capital' },
        { 'Idempotency-Key': 'alloc-alice-0001' }
      );
      assert.equal(res1.status, 200);
      assert.equal(res1.json.idempotentReplay, false);
      assert.equal(res1.json.account.allocatedBalance, 120.5);
      assert.equal(res1.json.sourceWallet.balanceAfter, 129.5);

      // Verify connected_accounts synced
      const ca = await dbMod.queryOne<{ balance: string | number }>(
        'SELECT balance FROM connected_accounts WHERE id = $1',
        [connectedAccountIdA]
      );
      assert.equal(Number(ca?.balance), 120.5);

      // Verify cashier_transactions row written
      const tx = await dbMod.queryOne<{ amount: string | number; provider: string }>(
        'SELECT amount, provider FROM cashier_transactions WHERE reference_id = $1',
        [res1.json.referenceId]
      );
      assert(tx);
      assert.equal(Number(tx.amount), 120.5);
      assert.equal(tx.provider, 'metat5');

      // Exact replay returns 200 with idempotentReplay: true and does NOT debit again
      const resReplay = await userReq(
        tokenA,
        'POST',
        '/api/integrations/metat5/allocations',
        { accountRef: accountRefA, amount: 120.5, sourceBucket: 'main_usd' },
        { 'Idempotency-Key': 'alloc-alice-0001' }
      );
      assert.equal(resReplay.status, 200);
      assert.equal(resReplay.json.idempotentReplay, true);
      assert.equal(resReplay.json.account.allocatedBalance, 120.5);

      // Same idempotency key with DIFFERENT amount returns 409 conflict
      const resConflict = await userReq(
        tokenA,
        'POST',
        '/api/integrations/metat5/allocations',
        { accountRef: accountRefA, amount: 99.0, sourceBucket: 'main_usd' },
        { 'Idempotency-Key': 'alloc-alice-0001' }
      );
      assert.equal(resConflict.status, 409);
      assert.equal(resConflict.json.code, 'IDEMPOTENCY_KEY_CONFLICT');
    });

    await test('12. Margin sync enforces monotonic sequence and rejects negative margin; withdrawal respects reserved margin', async () => {
      // Negative margin rejected
      const neg = await svcReq('POST', `/api/integrations/metat5/accounts/${accountRefA}/margin-sync`, {
        reservedMargin: -10,
        syncSequence: 1,
      });
      assert.equal(neg.status, 400);
      assert.equal(neg.json.code, 'INVALID_RESERVED_MARGIN');

      // Valid sync reserves 80.00 of 120.50 -> available 40.50
      const okSync = await svcReq('POST', `/api/integrations/metat5/accounts/${accountRefA}/margin-sync`, {
        reservedMargin: 80.0,
        unrealizedPnl: -5.25,
        syncSequence: 1,
      });
      assert.equal(okSync.status, 200);
      assert.equal(okSync.json.account.reservedMargin, 80);
      assert.equal(okSync.json.account.availableBalance, 40.5);
      assert.equal(okSync.json.account.equity, 115.25);

      // Stale sequence rejected
      const staleSync = await svcReq('POST', `/api/integrations/metat5/accounts/${accountRefA}/margin-sync`, {
        reservedMargin: 0,
        syncSequence: 1,
      });
      assert.equal(staleSync.status, 409);
      assert.equal(staleSync.json.code, 'STALE_SYNC_SEQUENCE');

      // Withdrawal > availableBalance (50 > 40.50) rejected
      const overWdr = await svcReq(
        'POST',
        `/api/integrations/metat5/accounts/${accountRefA}/withdrawals`,
        { amount: 50, destinationBucket: 'main_usd' },
        { extraHeaders: { 'Idempotency-Key': 'wdr-over-0001' } }
      );
      assert.equal(overWdr.status, 409);
      assert.equal(overWdr.json.code, 'INSUFFICIENT_AVAILABLE_BALANCE');

      // Withdrawal <= availableBalance (20.50 <= 40.50) succeeds atomically & idempotently
      const okWdr = await svcReq(
        'POST',
        `/api/integrations/metat5/accounts/${accountRefA}/withdrawals`,
        { amount: 20.5, destinationBucket: 'main_usd' },
        { extraHeaders: { 'Idempotency-Key': 'wdr-alice-0001' } }
      );
      assert.equal(okWdr.status, 200);
      assert.equal(okWdr.json.account.allocatedBalance, 100);
      assert.equal(okWdr.json.account.availableBalance, 20);
      assert.equal(okWdr.json.destinationWallet.balanceAfter, 150);

      const replayWdr = await svcReq(
        'POST',
        `/api/integrations/metat5/accounts/${accountRefA}/withdrawals`,
        { amount: 20.5, destinationBucket: 'main_usd' },
        { extraHeaders: { 'Idempotency-Key': 'wdr-alice-0001' } }
      );
      assert.equal(replayWdr.status, 200);
      assert.equal(replayWdr.json.idempotentReplay, true);
      assert.equal(replayWdr.json.account.allocatedBalance, 100);
    });

    await test('13. Frozen account and admin-locked account block allocations & withdrawals', async () => {
      const freeze = await svcReq('POST', `/api/integrations/metat5/accounts/${accountRefA}/status`, {
        status: 'frozen',
        reason: 'risk_review',
      });
      assert.equal(freeze.status, 200);
      assert.equal(freeze.json.account.status, 'frozen');

      const frozenAlloc = await userReq(
        tokenA,
        'POST',
        '/api/integrations/metat5/allocations',
        { accountRef: accountRefA, amount: 5 },
        { 'Idempotency-Key': 'alloc-frozen-01' }
      );
      assert.equal(frozenAlloc.status, 403);
      assert.equal(frozenAlloc.json.code, 'ACCOUNT_NOT_ACTIVE');

      const frozenWdr = await userReq(
        tokenA,
        'POST',
        '/api/integrations/metat5/withdrawals',
        { accountRef: accountRefA, amount: 5 },
        { 'Idempotency-Key': 'wdr-frozen-01' }
      );
      assert.equal(frozenWdr.status, 403);
      assert.equal(frozenWdr.json.code, 'ACCOUNT_NOT_ACTIVE');

      // Admin lock prevents service from reactivating
      await dbMod.execute('UPDATE connected_accounts SET balance_locked_by_admin = TRUE WHERE id = $1', [
        connectedAccountIdA,
      ]);
      const reactivateBlocked = await svcReq('POST', `/api/integrations/metat5/accounts/${accountRefA}/status`, {
        status: 'active',
      });
      assert.equal(reactivateBlocked.status, 403);
      assert.equal(reactivateBlocked.json.code, 'ADMIN_LOCK_ACTIVE');

      // Release lock & reactivate
      await dbMod.execute('UPDATE connected_accounts SET balance_locked_by_admin = FALSE WHERE id = $1', [
        connectedAccountIdA,
      ]);
      const reactivated = await svcReq('POST', `/api/integrations/metat5/accounts/${accountRefA}/status`, {
        status: 'active',
      });
      assert.equal(reactivated.status, 200);
      assert.equal(reactivated.json.account.status, 'active');
    });

    await test('14. Reconciliation matches ledger sum and reports drift without overwriting authoritative balance', async () => {
      const matched = await svcReq('POST', `/api/integrations/metat5/accounts/${accountRefA}/reconcile`, {
        reportedBalance: 100.0,
        reportedReservedMargin: 80.0,
        reportedEquity: 94.75,
        reportedOpenPositionsCount: 1,
      });
      assert.equal(matched.status, 200);
      assert.equal(matched.json.status, 'matched');
      assert.equal(matched.json.ledgerBalance, 100);
      assert.equal(matched.json.authoritativeBalance, 100);
      assert.equal(matched.json.driftAmount, 0);
      assert.equal(matched.json.authoritativeOverwritten, false);

      const drift = await svcReq('POST', `/api/integrations/metat5/accounts/${accountRefA}/reconcile`, {
        reportedBalance: 125.75,
        reportedReservedMargin: 80.0,
        reportedEquity: 125.75,
      });
      assert.equal(drift.status, 200);
      assert.equal(drift.json.status, 'drift_detected');
      assert.equal(drift.json.driftAmount, 25.75);
      assert.equal(drift.json.authoritativeBalance, 100);
      assert.equal(drift.json.authoritativeOverwritten, false);

      const reports = await svcReq(
        'GET',
        `/api/integrations/metat5/reconciliation/reports?accountRef=${accountRefA}&status=drift_detected`
      );
      assert.equal(reports.status, 200);
      assert.equal(reports.json.reports.length, 1);
      assert.equal(reports.json.reports[0].driftAmount, 25.75);
    });

    await test('15. by-user route matches BEFORE :accountRef route', async () => {
      const res = await svcReq('GET', `/api/integrations/metat5/accounts/by-user/${userA.id}`);
      assert.equal(res.status, 200);
      assert.equal(res.json.externalUserId, userA.id);
      assert(res.json.accounts.length >= 2);
    });

    await test('16. Append-only database triggers reject UPDATE and DELETE on ledger and audit tables', async () => {
      await assert.rejects(
        () => dbMod.execute("UPDATE metat5_ledger_entries SET amount = 999 WHERE entry_type = 'allocation'"),
        /append-only/i
      );
      await assert.rejects(
        () => dbMod.execute("DELETE FROM metat5_ledger_entries WHERE entry_type = 'allocation'"),
        /append-only/i
      );
      await assert.rejects(
        () => dbMod.execute("UPDATE metat5_audit_logs SET reason = 'tampered' WHERE actor_type = 'service'"),
        /append-only/i
      );
      await assert.rejects(
        () => dbMod.execute("DELETE FROM metat5_audit_logs WHERE actor_type = 'service'"),
        /append-only/i
      );
    });

    await test('17. Missing HMAC secret fails closed with 503 METAT5_NOT_CONFIGURED', async () => {
      const saved = configMod.config.metat5.hmacSecret;
      configMod.config.metat5.hmacSecret = '';
      try {
        const res = await svcReq('GET', `/api/integrations/metat5/accounts/${accountRefA}`);
        assert.equal(res.status, 503);
        assert.equal(res.json.code, 'METAT5_NOT_CONFIGURED');
      } finally {
        configMod.config.metat5.hmacSecret = saved;
      }
    });
    await test('18. SSO ticket mint rejects accountRef + connectedAccountId mismatch with 409 ACCOUNT_MAPPING_CONFLICT', async () => {
      const res = await userReq(tokenA, 'POST', '/api/integrations/metat5/sso/tickets', {
        accountRef: accountRefA,
        accountId: 999999,
        isVirtual: false,
        environment: 'real',
      });
      assert.equal(res.status, 409);
      assert.equal(res.json.code, 'ACCOUNT_MAPPING_CONFLICT');
      assert.equal(typeof res.json.requestId, 'string');
      assert(res.json.requestId.length > 0);
    });

    await test('19. SSO ticket mint rejects cross-environment connected_accounts mismatch with 409 ACCOUNT_ENVIRONMENT_CONFLICT', async () => {
      const acctRow = await dbMod.queryOne<{ id: number; connected_account_id: number; is_virtual: boolean }>(
        'SELECT id, connected_account_id, is_virtual FROM metat5_accounts WHERE metat5_account_ref = $1',
        [accountRefA]
      );
      assert.ok(acctRow && acctRow.connected_account_id);
      const origVirtual = Boolean(acctRow.is_virtual);
      await dbMod.execute('UPDATE connected_accounts SET is_virtual = $1 WHERE id = $2', [
        !origVirtual,
        acctRow.connected_account_id,
      ]);
      try {
        const res = await userReq(tokenA, 'POST', '/api/integrations/metat5/sso/tickets', {
          accountRef: accountRefA,
          isVirtual: origVirtual,
          environment: origVirtual ? 'demo' : 'real',
        });
        assert.equal(res.status, 409);
        assert.equal(res.json.code, 'ACCOUNT_ENVIRONMENT_CONFLICT');
      } finally {
        await dbMod.execute('UPDATE connected_accounts SET is_virtual = $1 WHERE id = $2', [
          origVirtual,
          acctRow.connected_account_id,
        ]);
      }
    });

    await test('20. Un-reconciled stale account_mode metadata returns 409 ACCOUNT_MODE_CONFLICT (not ownership mismatch)', async () => {
      await dbMod.execute(`ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS account_mode TEXT`);
      const acctRow = await dbMod.queryOne<{ id: number; is_virtual: boolean }>(
        'SELECT id, is_virtual FROM metat5_accounts WHERE metat5_account_ref = $1',
        [accountRefA]
      );
      assert.ok(acctRow);
      const conflictingMode = acctRow.is_virtual ? 'real' : 'demo';
      await dbMod.execute('UPDATE metat5_accounts SET account_mode = $1 WHERE id = $2', [
        conflictingMode,
        acctRow.id,
      ]);
      try {
        const res = await userReq(tokenA, 'POST', '/api/integrations/metat5/sso/tickets', {
          accountRef: accountRefA,
          isVirtual: Boolean(acctRow.is_virtual),
          environment: acctRow.is_virtual ? 'demo' : 'real',
        });
        assert.equal(res.status, 409);
        assert.equal(res.json.code, 'ACCOUNT_MODE_CONFLICT');
        assert.equal(res.json.details?.accountRef, accountRefA);
        assert.equal(res.json.details?.accountMode, conflictingMode);
      } finally {
        await dbMod.execute('ALTER TABLE metat5_accounts DROP COLUMN IF EXISTS account_mode');
      }
    });

    await test('21. Concurrent demo ensure calls serialize safely without duplicates or 500s', async () => {
      const demoEmail = `concurrent_demo_${crypto.randomBytes(4).toString('hex')}@example.com`;
      const uRes = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, virtual_workspace_balance)
         VALUES ($1, 'not_a_real_hash', 'Concurrent Demo User', 'user', 'active', TRUE, 10000)
         RETURNING id`,
        [demoEmail]
      );
      assert.ok(uRes);
      const tok = authMod.signUserToken({ id: uRes.id, email: demoEmail, role: 'user' });
      const results = await Promise.all([
        userReq(tok, 'POST', '/api/integrations/metat5/accounts/demo/ensure'),
        userReq(tok, 'POST', '/api/integrations/metat5/accounts/demo/ensure'),
        userReq(tok, 'POST', '/api/integrations/metat5/accounts/demo/ensure'),
      ]);
      for (const r of results) {
        assert(r.status === 200 || r.status === 201, `Expected 200/201, got ${r.status}: ${JSON.stringify(r.json)}`);
        assert.equal(r.json.ok, true);
        assert.equal(r.json.account.isVirtual, true);
      }
      const demoRows = await dbMod.query<{ metat5_account_ref: string }>(
        'SELECT metat5_account_ref FROM metat5_accounts WHERE user_id = $1 AND is_virtual = TRUE',
        [uRes.id]
      );
      assert.equal(demoRows.length, 1, 'Expected exactly one Demo account row');
      const uniqueRefs = new Set(results.map((r) => r.json.account.metat5AccountRef));
      assert.equal(uniqueRefs.size, 1, 'All concurrent callers must receive the exact same Demo accountRef');
    });

    await test('22. Multiple legitimate Real accounts for one user stay distinct and resolve by preferredBucket', async () => {
      const multiEmail = `multi_real_${crypto.randomBytes(4).toString('hex')}@example.com`;
      const uRes = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, virtual_workspace_balance)
         VALUES ($1, 'not_a_real_hash', 'Multi Real User', 'user', 'active', TRUE, 0)
         RETURNING id`,
        [multiEmail]
      );
      assert.ok(uRes);
      const tok = authMod.signUserToken({ id: uRes.id, email: multiEmail, role: 'user' });
      const stdCa = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status, scopes)
         VALUES ($1, 'CR_STD_9001', 'CR_STD_9001', 'CFDs | Standard', 'mt5', 'USD', FALSE, 0, 0, 'active', 'trade')
         RETURNING id`,
        [uRes.id]
      );
      const goldCa = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status, scopes)
         VALUES ($1, 'CR_GLD_9002', 'CR_GLD_9002', 'Gold', 'mt5_gold', 'USD', FALSE, 0, 0, 'active', 'trade')
         RETURNING id`,
        [uRes.id]
      );
      assert.ok(stdCa && goldCa);
      const tStd = await userReq(tok, 'POST', '/api/integrations/metat5/sso/tickets', {
        isVirtual: false,
        environment: 'real',
        preferredBucket: 'mt5_standard',
      });
      const tGold = await userReq(tok, 'POST', '/api/integrations/metat5/sso/tickets', {
        isVirtual: false,
        environment: 'real',
        preferredBucket: 'mt5_gold',
      });
      assert.equal(tStd.status, 201);
      assert.equal(tGold.status, 201);
      assert.notEqual(tStd.json.metat5AccountRef, tGold.json.metat5AccountRef);
      assert.equal(tStd.json.account.walletBucket, 'mt5_standard');
      assert.equal(tGold.json.account.walletBucket, 'mt5_gold');
      assert.equal(tStd.json.account.isVirtual, false);
      assert.equal(tGold.json.account.isVirtual, false);
      assert.equal(tStd.json.account.allocatedBalance, 0);
      assert.equal(tGold.json.account.allocatedBalance, 0);
    });

    await test('23. Duplicate metat5_account_ref without unique index fails closed with 409 DUPLICATE_ACCOUNT_REFERENCE', async () => {
      const dupRef = 'MT5A_DDDDDDDDDDDDDDDD';
      const dupEmail = `dup_ref_${crypto.randomBytes(4).toString('hex')}@example.com`;
      const uRes = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, virtual_workspace_balance)
         VALUES ($1, 'not_a_real_hash', 'Dup Ref User', 'user', 'active', TRUE, 0)
         RETURNING id`,
        [dupEmail]
      );
      assert.ok(uRes);
      const tok = authMod.signUserToken({ id: uRes.id, email: dupEmail, role: 'user' });
      const uqRow = await dbMod.queryOne<{ conname: string }>(
        `SELECT con.conname
           FROM pg_constraint con
           JOIN pg_class rel ON rel.oid = con.conrelid
           JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY(con.conkey)
          WHERE rel.relname = 'metat5_accounts' AND con.contype = 'u' AND att.attname = 'metat5_account_ref'`
      );
      if (uqRow?.conname) {
        await dbMod.execute(`ALTER TABLE metat5_accounts DROP CONSTRAINT ${uqRow.conname}`);
      }
      await dbMod.execute('DROP INDEX IF EXISTS idx_metat5_accounts_ref_uq');
      try {
        await dbMod.execute(
          `INSERT INTO metat5_accounts (metat5_account_ref, user_id, external_login_id, account_type, wallet_bucket, currency, is_virtual, leverage, status)
           VALUES ($1, $2, 'CR_DUP_1', 'CFDs | Standard', 'mt5_standard', 'USD', FALSE, 1000, 'active'),
                  ($1, $2, 'CR_DUP_2', 'CFDs | Standard', 'mt5_standard', 'USD', FALSE, 1000, 'active')`,
          [dupRef, uRes.id]
        );
        const ssoRes = await userReq(tok, 'POST', '/api/integrations/metat5/sso/tickets', {
          accountRef: dupRef,
          isVirtual: false,
          environment: 'real',
        });
        assert.equal(ssoRes.status, 409);
        assert.equal(ssoRes.json.code, 'DUPLICATE_ACCOUNT_REFERENCE');

        const s2sRes = await svcReq('GET', `/api/integrations/metat5/accounts/${dupRef}`);
        assert.equal(s2sRes.status, 409);
        assert.equal(s2sRes.json.code, 'DUPLICATE_ACCOUNT_REFERENCE');
      } finally {
        await dbMod.execute('DELETE FROM metat5_accounts WHERE metat5_account_ref = $1', [dupRef]);
        if (uqRow?.conname) {
          await dbMod.execute(`ALTER TABLE metat5_accounts ADD CONSTRAINT ${uqRow.conname} UNIQUE (metat5_account_ref)`);
        } else {
          await dbMod.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_metat5_accounts_ref_uq ON metat5_accounts (metat5_account_ref)');
        }
      }
    });

    await test('24. verify-credentials returns 409 ACCOUNT_MODE_CONFLICT on stale conflicting account_mode', async () => {
      const email = `mode_login_${crypto.randomBytes(4).toString('hex')}@example.com`;
      const password = `TestPass!${crypto.randomBytes(6).toString('hex')}`;
      const passwordHash = await pwMod.hashPasswordArgon2id(password);
      const uRes = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, virtual_workspace_balance)
         VALUES ($1, $2, 'Mode Login User', 'user', 'active', TRUE, 0)
         RETURNING id`,
        [email, passwordHash]
      );
      assert.ok(uRes);
      const tok = authMod.signUserToken({ id: uRes.id, email, role: 'user' });
      const issued = await userReq(tok, 'POST', '/api/integrations/metat5/sso/tickets', {
        isVirtual: false,
        preferredBucket: 'mt5_standard',
      });
      assert.equal(issued.status, 201);
      const targetRef = issued.json.account.metat5AccountRef as string;

      await dbMod.execute(`ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS account_mode TEXT`);
      await dbMod.execute(`UPDATE metat5_accounts SET account_mode = 'demo' WHERE metat5_account_ref = $1`, [targetRef]);
      try {
        const res = await svcReq('POST', '/api/integrations/metat5/auth/verify-credentials', {
          email,
          password,
          accountRef: targetRef,
          isVirtual: false,
          environment: 'real',
        });
        assert.equal(res.status, 409, `Expected 409 ACCOUNT_MODE_CONFLICT, got ${res.status}: ${JSON.stringify(res.json)}`);
        assert.equal(res.json.code, 'ACCOUNT_MODE_CONFLICT');
        assert.equal(typeof res.json.requestId, 'string');
        assert.equal(res.json.details?.accountRef, targetRef);
        assert.equal(res.json.details?.accountMode, 'demo');

        // Also confirm valid consistent mode succeeds
        await dbMod.execute(`UPDATE metat5_accounts SET account_mode = 'real' WHERE metat5_account_ref = $1`, [targetRef]);
        const okRes = await svcReq('POST', '/api/integrations/metat5/auth/verify-credentials', {
          email,
          password,
          accountRef: targetRef,
          isVirtual: false,
          environment: 'real',
        });
        assert.equal(okRes.status, 200, `Expected 200 on consistent account_mode, got ${okRes.status}: ${JSON.stringify(okRes.json)}`);
        assert.equal(okRes.json.ok, true);
        assert.equal(okRes.json.metat5AccountRef, targetRef);
      } finally {
        await dbMod.execute('ALTER TABLE metat5_accounts DROP COLUMN IF EXISTS account_mode');
      }
    });

    await test('25. verify-credentials returns 401 INVALID_CREDENTIALS (not 500) for malformed stored $argon2id$ hash', async () => {
      const email = `bad_hash_${crypto.randomBytes(4).toString('hex')}@example.com`;
      const password = 'AnyPassword!123';
      const malformedHashes = [
        '$argon2id$v=19$corrupt',
        '$argon2id$v=19$m=32768,t=3,p=1$short$short',
        '$argon2id$v=19$m=999999999,t=3,p=1$!!!invalid!!!$!!!invalid!!!',
      ];
      const uRes = await dbMod.queryOne<{ id: number }>(
        `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, virtual_workspace_balance)
         VALUES ($1, $2, 'Bad Hash User', 'user', 'active', TRUE, 0)
         RETURNING id`,
        [email, malformedHashes[0]]
      );
      assert.ok(uRes);
      for (const badHash of malformedHashes) {
        await dbMod.execute('UPDATE users SET password_hash = $1 WHERE id = $2', [badHash, uRes.id]);
        const res = await svcReq('POST', '/api/integrations/metat5/auth/verify-credentials', {
          email,
          password,
          isVirtual: false,
          environment: 'real',
        });
        assert.equal(res.status, 401, `Expected 401 for hash "${badHash}", got ${res.status}: ${JSON.stringify(res.json)}`);
        assert.equal(res.json.code, 'INVALID_CREDENTIALS');
      }
    });

    await test('26. appendMetaT5AuditLog preserves PostgreSQL error metadata inside transactions', async () => {
      const pgErr = Object.assign(new Error('null value in column "actor_id"'), {
        code: '23502',
        table: 'metat5_audit_logs',
        column: 'actor_id',
        constraint: 'metat5_audit_logs_actor_id_not_null',
        detail: 'Failing row contains (...)',
        hint: 'Check NOT NULL constraints',
      });
      const fakeClient = {
        query: async () => {
          throw pgErr;
        },
      } as any;

      let caught: any = null;
      const origErr = console.error;
      console.error = () => {};
      try {
        await svcMod.appendMetaT5AuditLog(fakeClient, {
          eventType: 'test.audit.failure',
          actorType: 'service',
          actorId: 'metat5-test',
          outcome: 'error',
          reason: 'Unit check',
        });
      } catch (err) {
        caught = err;
      } finally {
        console.error = origErr;
      }
      assert.ok(caught, 'Expected transactional audit failure to throw');
      assert.equal(caught.code, '23502');
      assert.equal(caught.table, 'metat5_audit_logs');
      assert.equal(caught.column, 'actor_id');
      assert.equal(caught.constraint, 'metat5_audit_logs_actor_id_not_null');
      assert.equal(caught.detail, 'Failing row contains (...)');
      assert.equal(caught.hint, 'Check NOT NULL constraints');
      assert.equal(caught.cause, pgErr);
    });
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (dbModule?.pool) {
      await (dbModule.pool as any).end?.().catch(() => {});
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
