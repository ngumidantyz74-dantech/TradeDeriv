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
    const [configMod, dbMod, authMod, cryptoMod, routesMod] = await Promise.all([
      import('../server/config.ts'),
      import('../server/db.ts'),
      import('../server/middleware/auth.ts'),
      import('../server/metat5/crypto.ts'),
      import('../server/routes/metat5.ts'),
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
