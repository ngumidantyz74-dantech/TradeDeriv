import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import express from 'express';
import { WebSocket } from 'ws';

// Always isolate test DB in a fresh temporary directory so pre-existing local data/pgdata is untouched
const tempPgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-broker-verify-'));
process.env.DATABASE_URL = '';
process.env.PGLITE_DATA_DIR = tempPgDir;
process.env.METAT5_BASE_URL = 'https://metat5.onrender.com';
process.env.METAT5_HMAC_SECRET = 'test_metat5_hmac_secret_key_minimum_64_chars_0123456789abcdef0123';
process.env.METAT5_SERVICE_KEY_ID = 'metat5-primary';
process.env.METAT5_MAX_QUOTE_AGE_MS = '10000';
process.env.METAT5_COMMISSION_PER_LOT = '3.5';
process.env.METAT5_MARGIN_CALL_PCT = '120';
process.env.METAT5_STOP_OUT_PCT = '50';
process.env.METAT5_SLIPPAGE_DEFAULT_PIPS = '20';
process.env.METAT5_SWAP_ENABLED = 'true';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error('      ', err instanceof Error ? err.stack || err.message : err);
  }
}

async function main() {
  const { ensureDatabaseSchema, execute, queryOne, query } = await import('../server/db.ts');
  const { hashPasswordArgon2id } = await import('../server/password-hash.ts');
  const { signMetaT5Request } = await import('../server/metat5/crypto.ts');
  const { seedBrokerInstruments, setInternalBrokerQuoteProvider } = await import('../server/metat5/instruments.ts');
  const { issueMetaT5SsoTicket } = await import('../server/metat5/service.ts');
  const { createMetaT5BrokerWebSocketServer, shutdownMetaT5BrokerWebSocketServer } = await import(
    '../server/metat5/realtime.ts'
  );
  const { default: metat5Routes } = await import('../server/routes/metat5.ts');

  await ensureDatabaseSchema();
  await seedBrokerInstruments();

  // Build isolated HTTP + /ws/metat5 server matching server.ts upgrade & rawBody behavior
  const app = express();
  app.use(
    express.json({
      limit: '5mb',
      verify: (req, _res, buf) => {
        const url = (req as express.Request).originalUrl || '';
        if (url.startsWith('/api/integrations/metat5')) {
          (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
        }
      },
    })
  );
  app.use('/api', metat5Routes);

  const server = http.createServer(app);
  const metat5Wss = createMetaT5BrokerWebSocketServer();
  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    if (pathname === '/ws/metat5') {
      metat5Wss.handleUpgrade(req, socket, head, (ws) => metat5Wss.emit('connection', ws, req));
      return;
    }
    socket.destroy();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws/metat5`;

  const secret = process.env.METAT5_HMAC_SECRET!;
  const keyId = process.env.METAT5_SERVICE_KEY_ID!;

  async function signedFetch(
    method: string,
    apiPath: string,
    body?: Record<string, unknown>,
    extraHeaders?: Record<string, string>
  ): Promise<{ status: number; json: any }> {
    const rawBody = body ? JSON.stringify(body) : '';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomBytes(16).toString('hex');
    const signature = signMetaT5Request({
      secret,
      method,
      pathWithQuery: apiPath,
      timestamp,
      nonce,
      rawBody,
    });
    const res = await fetch(`${baseUrl}${apiPath}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        'X-MetaT5-Key-Id': keyId,
        'X-MetaT5-Timestamp': timestamp,
        'X-MetaT5-Nonce': nonce,
        'X-MetaT5-Signature': signature,
        ...(extraHeaders || {}),
      },
      body: body ? rawBody : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  // Deterministic live quotes controlled strictly in-process for verification
  const quotes: Record<string, { bid: number; ask: number; receivedAtMs?: number; marketClosedReason?: string }> = {
    frxEURUSD: { bid: 1.1, ask: 1.1001 },
    R_100: { bid: 1000.0, ask: 1000.2 },
    frxXAUUSD: { bid: 2500.0, ask: 2500.3 },
  };
  setInternalBrokerQuoteProvider((sym) => quotes[sym] || null);

  // Create test users: active Argon2id user, legacy bcrypt user, suspended user, second user for isolation
  const argonHash = await hashPasswordArgon2id('TraderPass!2026');
  const bcryptHash = await bcrypt.hash('LegacyPass!2026', 8);

  const u1Res = await queryOne<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, real_wallets_json, demo_wallets_json, deriv_client_id, demo_client_id)
     VALUES ($1, $2, 'Alice Broker', 'user', 'active', TRUE, $3, $4, 'CR900001', 'VRTC900001') RETURNING id`,
    [
      'alice.broker@example.com',
      argonHash,
      JSON.stringify({ main_usd: 5000, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
      JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
    ]
  );
  const u1Id = Number(u1Res!.id);

  const u2Res = await queryOne<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, real_wallets_json, demo_wallets_json, deriv_client_id, demo_client_id)
     VALUES ($1, $2, 'Bob Legacy', 'user', 'active', TRUE, $3, $4, 'CR900002', 'VRTC900002') RETURNING id`,
    [
      'bob.legacy@example.com',
      bcryptHash,
      JSON.stringify({ main_usd: 2000, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
      JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
    ]
  );
  const u2Id = Number(u2Res!.id);

  const uSuspRes = await queryOne<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, real_wallets_json, demo_wallets_json, deriv_client_id, demo_client_id)
     VALUES ($1, $2, 'Suspended User', 'user', 'suspended', TRUE, '{}', '{}', 'CR900003', 'VRTC900003') RETURNING id`,
    ['suspended.broker@example.com', argonHash]
  );
  assert.ok(uSuspRes?.id);

  let aliceAccountRef = '';
  let bobAccountRef = '';
  let aliceStreamToken = '';
  let openBuyPosUid = '';
  let pendingLimitOrderUid = '';

  try {
    await test('1. Migration 005 tracked in schema_migrations & idempotent re-run', async () => {
      const mig = await queryOne<{ version: string }>(
        'SELECT version FROM schema_migrations WHERE version = $1',
        ['005_metat5_broker_engine.sql']
      );
      assert.equal(mig?.version, '005_metat5_broker_engine.sql');
      const sql = fs.readFileSync(path.resolve(process.cwd(), 'server/migrations/005_metat5_broker_engine.sql'), 'utf8');
      await execute(sql);
    });

    await test('2. Direct login verifies Argon2id, enforces zero synthetic capital, returns stream token', async () => {
      const res = await signedFetch('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'alice.broker@example.com',
        password: 'TraderPass!2026',
        isVirtual: false,
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.user.userId, u1Id);
      assert.equal(res.json.primaryAccount.allocatedBalance, 0);
      assert.ok(res.json.stream?.token);
      aliceAccountRef = res.json.primaryAccount.metat5AccountRef;
      aliceStreamToken = res.json.stream.token;
    });

    await test('3. Direct login upgrades legacy bcrypt hash to Argon2id transparently', async () => {
      const res = await signedFetch('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'bob.legacy@example.com',
        password: 'LegacyPass!2026',
        isVirtual: false,
      });
      assert.equal(res.status, 200);
      bobAccountRef = res.json.primaryAccount.metat5AccountRef;
      const hashRow = await queryOne<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [u2Id]);
      assert.ok(hashRow?.password_hash.startsWith('$argon2id$'), 'Expected legacy bcrypt hash to upgrade to argon2id');
    });

    await test('4. Direct login rejects wrong password (401), unknown email (401), suspended user (403)', async () => {
      const badPwd = await signedFetch('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'alice.broker@example.com',
        password: 'WrongPassword!',
      });
      assert.equal(badPwd.status, 401);
      assert.equal(badPwd.json.code, 'INVALID_CREDENTIALS');

      const missing = await signedFetch('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'nobody@example.com',
        password: 'WrongPassword!',
      });
      assert.equal(missing.status, 401);

      const susp = await signedFetch('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'suspended.broker@example.com',
        password: 'TraderPass!2026',
      });
      assert.equal(susp.status, 403);
      assert.equal(susp.json.code, 'USER_ACCOUNT_INACTIVE');
    });

    await test('5. SSO launch ticket issuance, single-use redemption & cross-account isolation', async () => {
      const issued = await issueMetaT5SsoTicket({
        userId: u1Id,
        accountRef: aliceAccountRef,
      });
      const redeemed = await signedFetch('POST', '/api/integrations/metat5/sso/redeem', {
        ticket: issued.ticket,
      });
      assert.equal(redeemed.status, 200);
      assert.equal(redeemed.json.account.metat5AccountRef, aliceAccountRef);

      const replay = await signedFetch('POST', '/api/integrations/metat5/sso/redeem', {
        ticket: issued.ticket,
      });
      assert.equal(replay.status, 401);

      const crossUser = await signedFetch(
        'GET',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/snapshot?externalUserId=${u2Id}`
      );
      assert.equal(crossUser.status, 403);
      assert.equal(crossUser.json.code, 'ACCOUNT_OWNERSHIP_MISMATCH');
    });

    await test('6. Instrument specs seeded, queryable & ETag/304 cacheable', async () => {
      const list = await signedFetch('GET', '/api/integrations/metat5/instruments?category=Forex');
      assert.equal(list.status, 200);
      assert.ok(list.json.count >= 10);
      const eur = await signedFetch('GET', '/api/integrations/metat5/instruments/frxEURUSD');
      assert.equal(eur.status, 200);
      assert.equal(eur.json.instrument.contractSize, 100000);
      assert.equal(eur.json.instrument.commissionPerLot, 3.5);

      const pathWithQuery = '/api/integrations/metat5/instruments?category=Forex';
      const ts1 = String(Math.floor(Date.now() / 1000));
      const nonce1 = crypto.randomBytes(16).toString('hex');
      const sig1 = signMetaT5Request({ secret, method: 'GET', pathWithQuery, timestamp: ts1, nonce: nonce1, rawBody: '' });
      const r1 = await fetch(`${baseUrl}${pathWithQuery}`, {
        headers: {
          'X-MetaT5-Key-Id': keyId,
          'X-MetaT5-Timestamp': ts1,
          'X-MetaT5-Nonce': nonce1,
          'X-MetaT5-Signature': sig1,
        },
      });
      assert.equal(r1.status, 200);
      const etag = r1.headers.get('etag');
      assert.ok(etag && etag.startsWith('W/'), 'Expected weak ETag header on /instruments');

      const ts2 = String(Math.floor(Date.now() / 1000));
      const nonce2 = crypto.randomBytes(16).toString('hex');
      const sig2 = signMetaT5Request({ secret, method: 'GET', pathWithQuery, timestamp: ts2, nonce: nonce2, rawBody: '' });
      const r2 = await fetch(`${baseUrl}${pathWithQuery}`, {
        headers: {
          'X-MetaT5-Key-Id': keyId,
          'X-MetaT5-Timestamp': ts2,
          'X-MetaT5-Nonce': nonce2,
          'X-MetaT5-Signature': sig2,
          'If-None-Match': etag!,
        },
      });
      assert.equal(r2.status, 304, 'Expected 304 Not Modified when If-None-Match matches');
    });

    await test('7. Real wallet allocation funds Alice CFD account ($5000)', async () => {
      const alloc = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/allocations`,
        { externalUserId: u1Id, amount: 5000, sourceBucket: 'main_usd' },
        { 'Idempotency-Key': 'alloc-alice-5000-01' }
      );
      assert.equal(alloc.status, 200);
      assert.equal(alloc.json.account.allocatedBalance, 5000);
    });

    await test('8. Quote validation rejects stale quote, market closed & excess slippage', async () => {
      quotes.frxEURUSD = { bid: 1.1, ask: 1.1001, receivedAtMs: Date.now() - 60_000 };
      const stale = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        { symbol: 'frxEURUSD', orderType: 'MARKET', side: 'BUY', volume: 0.1 },
        { 'Idempotency-Key': 'ord-stale-reject-01' }
      );
      assert.equal(stale.status, 409);
      assert.equal(stale.json.code, 'STALE_PRICE');

      quotes.frxEURUSD = { bid: 1.1, ask: 1.1001, marketClosedReason: 'Weekend market close' };
      const closed = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        { symbol: 'frxEURUSD', orderType: 'MARKET', side: 'BUY', volume: 0.1 },
        { 'Idempotency-Key': 'ord-closed-reject-01' }
      );
      assert.equal(closed.status, 409);
      assert.equal(closed.json.code, 'MARKET_CLOSED');

      quotes.frxEURUSD = { bid: 1.1, ask: 1.1001 };
      const slip = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        {
          symbol: 'frxEURUSD',
          orderType: 'MARKET',
          side: 'BUY',
          volume: 0.1,
          requestedPrice: 1.095,
          slippageMaxPoints: 5,
        },
        { 'Idempotency-Key': 'ord-slip-reject-01' }
      );
      assert.equal(slip.status, 409);
      assert.equal(slip.json.code, 'SLIPPAGE_EXCEEDED');
    });

    await test('9. Market BUY executes atomically with commission, margin, idempotency & conflict check', async () => {
      const ord = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        { symbol: 'frxEURUSD', orderType: 'MARKET', side: 'BUY', volume: 1.0, sl: 1.095, tp: 1.11 },
        { 'Idempotency-Key': 'ord-buy-eur-1lot-01' }
      );
      assert.equal(ord.status, 201);
      assert.equal(ord.json.position.openPrice, 1.1001);
      assert.equal(ord.json.deal.commission, 3.5);
      // 1 lot EURUSD * 100000 * 1.1001 / 1000 = 110.01 margin
      assert.equal(ord.json.position.marginRequired, 110.01);
      assert.equal(ord.json.account.allocatedBalance, 4996.5);
      openBuyPosUid = ord.json.position.positionUid;

      // Exact replay returns original response
      const replay = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        { symbol: 'frxEURUSD', orderType: 'MARKET', side: 'BUY', volume: 1.0, sl: 1.095, tp: 1.11 },
        { 'Idempotency-Key': 'ord-buy-eur-1lot-01' }
      );
      assert.equal(replay.status, 201);
      assert.equal(replay.json.idempotentReplay, true);
      assert.equal(replay.json.position.positionUid, openBuyPosUid);

      // Same key with different volume conflicts
      const conflict = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        { symbol: 'frxEURUSD', orderType: 'MARKET', side: 'BUY', volume: 0.5 },
        { 'Idempotency-Key': 'ord-buy-eur-1lot-01' }
      );
      assert.equal(conflict.status, 409);
      assert.equal(conflict.json.code, 'IDEMPOTENCY_KEY_CONFLICT');
    });

    await test('10. Insufficient margin rejects oversized order (409 INSUFFICIENT_MARGIN)', async () => {
      const tooBig = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        { symbol: 'frxEURUSD', orderType: 'MARKET', side: 'BUY', volume: 60 },
        { 'Idempotency-Key': 'ord-insuff-margin-01' }
      );
      assert.equal(tooBig.status, 409);
      assert.equal(tooBig.json.code, 'INSUFFICIENT_MARGIN');
    });

    await test('11. Position SL/TP modification works and rejects invalid SL side', async () => {
      const bad = await signedFetch(
        'PATCH',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/positions/${openBuyPosUid}`,
        { sl: 1.15 }
      );
      assert.equal(bad.status, 400);
      assert.equal(bad.json.code, 'INVALID_SL');

      const good = await signedFetch(
        'PATCH',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/positions/${openBuyPosUid}`,
        { sl: 1.096, tp: 1.108 }
      );
      assert.equal(good.status, 200);
      assert.equal(good.json.position.sl, 1.096);
      assert.equal(good.json.position.tp, 1.108);
    });

    await test('12. Partial close (0.4 lot) then full close (0.6 lot) with exact PnL & commission', async () => {
      // Price moves up +0.0020 from 1.1001 fill to 1.1021 bid (+200 USD/lot gross)
      quotes.frxEURUSD = { bid: 1.1021, ask: 1.1022 };
      const part = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/positions/${openBuyPosUid}/close`,
        { volume: 0.4 },
        { 'Idempotency-Key': 'close-part-04-01' }
      );
      assert.equal(part.status, 200);
      assert.equal(part.json.position.status, 'open');
      assert.equal(part.json.position.openVolume, 0.6);
      assert.equal(part.json.deal.grossPnl, 80); // 0.0020 * 0.4 * 100000
      assert.equal(part.json.deal.commission, 1.4); // 3.5 * 0.4

      // Close remaining 0.6 at 1.1021 (+120 gross, -2.10 commission)
      const full = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/positions/${openBuyPosUid}/close`,
        {},
        { 'Idempotency-Key': 'close-full-06-01' }
      );
      assert.equal(full.status, 200);
      assert.equal(full.json.position.status, 'closed');
      assert.equal(full.json.deal.grossPnl, 120);
      assert.equal(full.json.deal.commission, 2.1);
      // 5000 - 3.50 (open comm) + 80 - 1.40 + 120 - 2.10 = 5193.00
      assert.equal(full.json.account.allocatedBalance, 5193);
    });

    await test('13. Pending BUY_LIMIT place, cancel, and second BUY_LIMIT trigger + TP fill', async () => {
      // Cancel flow
      const p1 = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        { symbol: 'frxEURUSD', orderType: 'BUY_LIMIT', volume: 0.2, triggerPrice: 1.095 },
        { 'Idempotency-Key': 'ord-lim-cancel-01' }
      );
      assert.equal(p1.status, 201);
      const cancelRes = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders/${p1.json.order.orderUid}/cancel`,
        {}
      );
      assert.equal(cancelRes.status, 200);
      assert.equal(cancelRes.json.order.status, 'cancelled');

      // Trigger + TP flow
      const p2 = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        { symbol: 'frxEURUSD', orderType: 'BUY_LIMIT', volume: 0.5, triggerPrice: 1.098, sl: 1.09, tp: 1.105 },
        { 'Idempotency-Key': 'ord-lim-trig-01' }
      );
      assert.equal(p2.status, 201);
      pendingLimitOrderUid = p2.json.order.orderUid;

      // Drop ask to 1.0979 so BUY_LIMIT triggers
      quotes.frxEURUSD = { bid: 1.0978, ask: 1.0979 };
      const rc1 = await signedFetch('POST', `/api/integrations/metat5/accounts/${aliceAccountRef}/risk-check`, {});
      assert.equal(rc1.status, 200);
      assert.equal(rc1.json.triggeredOrders, 1);

      const posAfterTrig = await signedFetch(
        'GET',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/positions?status=open`
      );
      assert.equal(posAfterTrig.json.positions.length, 1);
      assert.equal(posAfterTrig.json.positions[0].openOrderUid, pendingLimitOrderUid);

      // Push bid above TP (1.1055) so TP auto-closes
      quotes.frxEURUSD = { bid: 1.1055, ask: 1.1056 };
      const rc2 = await signedFetch('POST', `/api/integrations/metat5/accounts/${aliceAccountRef}/risk-check`, {});
      assert.equal(rc2.json.triggeredSlTp, 1);

      const posAfterTp = await signedFetch(
        'GET',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/positions?status=open`
      );
      assert.equal(posAfterTp.json.positions.length, 0);
    });

    await test('14. Daily swap rollover is idempotent per position & UTC date', async () => {
      quotes.R_100 = { bid: 1000.0, ask: 1000.2 };
      const buySynth = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        { symbol: 'R_100', orderType: 'MARKET', side: 'BUY', volume: 1.0 },
        { 'Idempotency-Key': 'ord-swap-r100-01' }
      );
      assert.equal(buySynth.status, 201);

      const r1 = await signedFetch('POST', '/api/integrations/metat5/rollover/swap', {
        rolloverDate: '2026-12-30',
        accountRef: aliceAccountRef,
      });
      assert.equal(r1.status, 200);
      assert.equal(r1.json.appliedCount, 1);
      assert.equal(r1.json.totalSwapAmount, -1.5);

      const r2 = await signedFetch('POST', '/api/integrations/metat5/rollover/swap', {
        rolloverDate: '2026-12-30',
        accountRef: aliceAccountRef,
      });
      assert.equal(r2.status, 200);
      assert.equal(r2.json.appliedCount, 0);
      assert.equal(r2.json.totalSwapAmount, 0);
    });

    await test('15. Margin call & automatic stop-out liquidate worst position with negative balance protection', async () => {
      // Allocate $500 to Bob so we can easily trigger stop-out on Gold
      await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${bobAccountRef}/allocations`,
        { externalUserId: u2Id, amount: 500, sourceBucket: 'main_usd' },
        { 'Idempotency-Key': 'alloc-bob-500-01' }
      );
      quotes.frxXAUUSD = { bid: 2500.0, ask: 2500.3 };
      // 0.5 lot Gold = 50 oz * 2500.3 / 500 = $250.03 margin required
      const goldOrd = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${bobAccountRef}/orders`,
        { symbol: 'frxXAUUSD', orderType: 'MARKET', side: 'BUY', volume: 0.5 },
        { 'Idempotency-Key': 'ord-bob-gold-stopout-01' }
      );
      assert.equal(goldOrd.status, 201);

      // Crash Gold by $10/oz → -$500 unrealized PnL → equity ~ -$1.75 → stop-out triggers & floors balance at >= 0
      quotes.frxXAUUSD = { bid: 2490.0, ask: 2490.3 };
      const rc = await signedFetch('POST', `/api/integrations/metat5/accounts/${bobAccountRef}/risk-check`, {});
      assert.equal(rc.status, 200);
      assert.ok(rc.json.marginCalls >= 1, 'Expected margin call event');
      assert.equal(rc.json.stopOuts, 1, 'Expected automatic stop-out liquidation');

      const snap = await signedFetch('GET', `/api/integrations/metat5/accounts/${bobAccountRef}/snapshot`);
      assert.equal(snap.json.openPositions.length, 0);
      assert.ok(snap.json.account.allocatedBalance >= 0, 'Negative balance protection failed');
    });

    await test('16. Append-only immutability on metat5_deals & full ledger reconciliation matches 0.00 drift', async () => {
      // Confirm UPDATE/DELETE blocked on metat5_deals
      await assert.rejects(
        () => execute(`UPDATE metat5_deals SET gross_pnl = 999999`),
        /append-only/i
      );

      for (const ref of [aliceAccountRef, bobAccountRef]) {
        const acctRow = await queryOne<{ allocated_balance: string; connected_account_id: number }>(
          'SELECT allocated_balance, connected_account_id FROM metat5_accounts WHERE metat5_account_ref = $1',
          [ref]
        );
        const caRow = await queryOne<{ balance: string }>(
          'SELECT balance FROM connected_accounts WHERE id = $1',
          [acctRow!.connected_account_id]
        );
        assert.equal(
          Number(caRow!.balance).toFixed(2),
          Number(acctRow!.allocated_balance).toFixed(2),
          `connected_accounts.balance must stay synced with metat5_accounts.allocated_balance for ${ref}`
        );

        const rec = await signedFetch('POST', `/api/integrations/metat5/accounts/${ref}/reconcile`, {
          reportedBalance: Number(acctRow!.allocated_balance),
        });
        assert.equal(rec.status, 200);
        assert.equal(rec.json.status, 'matched', `Expected matched reconciliation for ${ref}, got ${JSON.stringify(rec.json)}`);
        assert.equal(rec.json.ledgerDriftAmount, 0);
      }
    });

    await test('17. Real-time /ws/metat5 streaming, event ordering, and gapless sinceSeq disconnect recovery', async () => {
      assert.ok(aliceStreamToken, 'Missing stream token from direct login');
      const received: any[] = [];
      const ws1 = new WebSocket(wsUrl);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS1 welcome timeout')), 5000);
        ws1.on('open', () => {
          ws1.send(JSON.stringify({ type: 'auth', token: aliceStreamToken }));
        });
        ws1.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8'));
          received.push(msg);
          if (msg.type === 'broker.welcome') {
            clearTimeout(timer);
            resolve();
          } else if (msg.type === 'error') {
            clearTimeout(timer);
            reject(new Error(`WS1 error: ${msg.message}`));
          }
        });
        ws1.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      const welcome = received.find((m) => m.type === 'broker.welcome');
      assert.ok(welcome);
      const beforeSeq = Number(welcome.latestEventSeq);

      // Submit order while WS1 is connected
      const liveOrdPromise = new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS1 live event timeout')), 5000);
        const handler = (data: Buffer) => {
          const msg = JSON.parse(data.toString('utf8'));
          if (msg.type === 'broker.event' && msg.eventType === 'position.opened') {
            clearTimeout(timer);
            ws1.off('message', handler);
            resolve(msg);
          }
        };
        ws1.on('message', handler);
      });
      await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        { symbol: 'R_100', orderType: 'MARKET', side: 'SELL', volume: 0.5 },
        { 'Idempotency-Key': 'ord-ws-live-01' }
      );
      const liveEvt = await liveOrdPromise;
      assert.ok(liveEvt.eventSeq > beforeSeq);
      assert.ok(liveEvt.eventUid);
      ws1.close();

      // While disconnected, place another order & verify resync catches it gaplessly
      const missedOrd = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/orders`,
        { symbol: 'R_100', orderType: 'MARKET', side: 'BUY', volume: 0.2 },
        { 'Idempotency-Key': 'ord-ws-missed-01' }
      );
      assert.equal(missedOrd.status, 201);
      const missedPosUid = missedOrd.json.position.positionUid;

      const replayed: any[] = [];
      const ws2 = new WebSocket(wsUrl);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS2 resync timeout')), 5000);
        ws2.on('open', () => {
          ws2.send(JSON.stringify({ type: 'auth', token: aliceStreamToken, sinceSeq: liveEvt.eventSeq }));
        });
        ws2.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8'));
          if (msg.type === 'broker.event' && msg.replayed) replayed.push(msg);
          if (msg.type === 'broker.resync_complete') {
            clearTimeout(timer);
            resolve();
          } else if (msg.type === 'error') {
            clearTimeout(timer);
            reject(new Error(`WS2 error: ${msg.message}`));
          }
        });
        ws2.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      ws2.close();

      assert.ok(replayed.length >= 2, `Expected >=2 replayed events, got ${replayed.length}`);
      // Monotonic strictly increasing eventSeq
      for (let i = 1; i < replayed.length; i++) {
        assert.ok(replayed[i].eventSeq > replayed[i - 1].eventSeq, 'Events must be strictly ordered by eventSeq');
      }
      assert.ok(
        replayed.some((e) => e.eventType === 'position.opened' && e.payload?.position?.positionUid === missedPosUid),
        'Expected resync to replay missed position.opened event'
      );

      // Verify HTTP catch-up endpoint matches
      const catchup = await signedFetch(
        'GET',
        `/api/integrations/metat5/accounts/${aliceAccountRef}/events?sinceSeq=${liveEvt.eventSeq}`
      );
      assert.equal(catchup.status, 200);
      assert.equal(catchup.json.events.length, replayed.length);
    });

    await test('18. Zero-DB /api/metat5/status, auth-before-DB 401 & demand-driven exposure hint', async () => {
      const statusRes = await fetch(`${baseUrl}/api/metat5/status`);
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as any;
      assert.equal(statusJson.ok, true);
      assert.equal(statusJson.contractVersion, 'v2');
      assert.equal(statusJson.authLoginPath, '/api/integrations/metat5/auth/verify-credentials');
      assert.equal(statusJson.broker?.hasActiveExposure, true);
      assert.ok(statusJson.broker?.activeExposureSymbolsCount >= 1);
      assert.equal(statusJson.dbStats?.schemaReady, true);

      const aliasRes = await fetch(`${baseUrl}/api/integrations/metat5/status`);
      assert.equal(aliasRes.status, 200);

      // Unauthenticated probe must return 401 immediately without increasing dbStats.queryCount
      const queriesBefore = Number(statusJson.dbStats?.queryCount || 0);
      const unauthRes = await fetch(`${baseUrl}/api/integrations/metat5/auth/verify-credentials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(unauthRes.status, 401);
      const unauthJson = (await unauthRes.json()) as any;
      assert.equal(unauthJson.code, 'INVALID_KEY_ID');

      const statusAfter = (await (await fetch(`${baseUrl}/api/metat5/status`)).json()) as any;
      assert.equal(
        Number(statusAfter.dbStats?.queryCount || 0),
        queriesBefore,
        'Unauthenticated HMAC probe must not execute any database queries'
      );
    });

    await test('19. /ws/metat5 rejects invalid, forged, unauthenticated, and unauthorized tokens', async () => {
      // 19a. Unauthenticated frame commands return UNAUTHENTICATED
      const wsUnauth = new WebSocket(wsUrl);
      const unauthErr = await new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('wsUnauth timeout')), 4000);
        wsUnauth.on('open', () => {
          wsUnauth.send(JSON.stringify({ type: 'resync', sinceSeq: 0 }));
        });
        wsUnauth.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8'));
          if (msg.type === 'error') {
            clearTimeout(timer);
            resolve(msg);
          }
        });
        wsUnauth.on('error', reject);
      });
      wsUnauth.close();
      assert.equal(unauthErr.code, 'UNAUTHENTICATED');

      // 19b. Invalid stream token closes with 4001 INVALID_STREAM_TOKEN
      const wsInvalid = new WebSocket(`${wsUrl}?token=not_a_valid_jwt`);
      const invalidClose = await new Promise<{ code: number; errCode?: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('wsInvalid timeout')), 4000);
        let errCode: string | undefined;
        wsInvalid.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8'));
          if (msg.type === 'error') errCode = msg.code;
        });
        wsInvalid.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code, errCode });
        });
        wsInvalid.on('error', reject);
      });
      assert.equal(invalidClose.code, 4001);
      assert.equal(invalidClose.errCode, 'INVALID_STREAM_TOKEN');

      // 19c. Forged token claiming Alice's account signed with wrong secret closes with 4001
      const jwtMod = (await import('jsonwebtoken')).default;
      const forged = jwtMod.sign(
        { scope: 'metat5_stream', userId: 1, accountRef: 'MT5A_0000000000000000', jti: 'forged' },
        'wrong-signing-secret',
        { algorithm: 'HS256', issuer: 'trade-deriv-broker', audience: 'metat5-stream', expiresIn: 300 }
      );
      const wsForged = new WebSocket(`${wsUrl}?token=${encodeURIComponent(forged)}`);
      const forgedCloseCode = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('wsForged timeout')), 4000);
        wsForged.on('close', (code) => {
          clearTimeout(timer);
          resolve(code);
        });
        wsForged.on('error', reject);
      });
      assert.equal(forgedCloseCode, 4001);

      // 19d. Validly signed stream token whose userId does NOT own target account closes with 4003
      const { mintBrokerStreamToken } = await import('../server/metat5/realtime.ts');
      const existingAcct = await queryOne<{ metat5_account_ref: string; user_id: number }>(
        'SELECT metat5_account_ref, user_id FROM metat5_accounts LIMIT 1'
      );
      assert.ok(existingAcct?.metat5_account_ref);
      const mismatchToken = mintBrokerStreamToken({
        userId: Number(existingAcct!.user_id) + 99999,
        accountRef: existingAcct!.metat5_account_ref,
        keyId,
      }).token;
      const wsMismatch = new WebSocket(`${wsUrl}?token=${encodeURIComponent(mismatchToken)}`);
      const mismatchClose = await new Promise<{ code: number; errCode?: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('wsMismatch timeout')), 4000);
        let errCode: string | undefined;
        wsMismatch.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8'));
          if (msg.type === 'error') errCode = msg.code;
        });
        wsMismatch.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code, errCode });
        });
        wsMismatch.on('error', reject);
      });
      assert.equal(mismatchClose.code, 4003);
      assert.equal(mismatchClose.errCode, 'ACCOUNT_NOT_AUTHORIZED');
    });

    await test('20. Official Deriv public WS endpoint configured, red.derivws.com rejected, and direct login creates no duplicate users', async () => {
      const cfg = await import('../server/config.ts');
      const val = await import('../server/validation.ts');

      assert.equal(cfg.OFFICIAL_DERIV_PUBLIC_WS_URL, 'wss://api.derivws.com/trading/v1/options/ws/public');
      assert.equal(cfg.config.derivWsUrl, 'wss://api.derivws.com/trading/v1/options/ws/public');
      assert.ok(!cfg.config.derivWsClusters.some((u) => u.includes('red.derivws.com')));
      assert.equal(cfg.isDeprecatedDerivWsUrl('wss://red.derivws.com/websockets/v3'), true);
      assert.equal(cfg.buildPublicDerivWsUrl('wss://red.derivws.com/websockets/v3', '1089'), 'wss://api.derivws.com/trading/v1/options/ws/public');
      assert.equal(
        cfg.buildPublicDerivWsUrl('wss://api.derivws.com/trading/v1/options/ws/public', '1089'),
        'wss://api.derivws.com/trading/v1/options/ws/public'
      );
      assert.equal(val.isSafeDerivWssUrl('wss://red.derivws.com/websockets/v3'), false);
      assert.equal(val.isSafeDerivWssUrl('wss://api.derivws.com/trading/v1/options/ws/public'), true);

      const beforeUsers = await queryOne<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM users');
      const reLogin = await signedFetch('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: 'alice.broker@example.com',
        password: 'TraderPass!2026',
      });
      assert.equal(reLogin.status, 200);
      assert.equal(reLogin.json.ok, true);
      assert.equal(reLogin.json.user.email, 'alice.broker@example.com');
      assert.ok(typeof reLogin.json.user.country === 'string');
      assert.ok(typeof reLogin.json.stream?.token === 'string');
      const afterUsers = await queryOne<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM users');
      assert.equal(afterUsers?.cnt, beforeUsers?.cnt, 'Direct login must never create duplicate customer records');
    });

    await test('21. Transition alias HMAC headers (X-TradeDeriv-* + X-MetaT5-Service-Key-Id) work identically and enforce nonce replay protection', async () => {
      const apiPath = '/api/integrations/metat5/instruments?category=Forex';
      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = crypto.randomBytes(16).toString('hex');
      const sig = signMetaT5Request({ secret, method: 'GET', pathWithQuery: apiPath, timestamp: ts, nonce, rawBody: '' });

      const r1 = await fetch(`${baseUrl}${apiPath}`, {
        headers: {
          'X-MetaT5-Service-Key-Id': keyId,
          'X-TradeDeriv-Key-Id': keyId,
          'X-TradeDeriv-Timestamp': ts,
          'X-TradeDeriv-Nonce': nonce,
          'X-TradeDeriv-Signature': sig,
        },
      });
      assert.equal(r1.status, 200);

      // Replaying the exact same nonce under canonical X-MetaT5-* headers must still reject as NONCE_REPLAYED
      const r2 = await fetch(`${baseUrl}${apiPath}`, {
        headers: {
          'X-MetaT5-Key-Id': keyId,
          'X-MetaT5-Timestamp': ts,
          'X-MetaT5-Nonce': nonce,
          'X-MetaT5-Signature': sig,
        },
      });
      assert.equal(r2.status, 401);
      const r2Json = (await r2.json()) as any;
      assert.equal(r2Json.code, 'NONCE_REPLAYED');
    });

    await test('22. Conflicting or mixed HMAC header sets reject with 401 HEADER_CONFLICT and zero DB queries', async () => {
      const beforeStatus = (await (await fetch(`${baseUrl}/api/metat5/status`)).json()) as any;
      const queriesBefore = Number(beforeStatus.dbStats?.queryCount || 0);

      const apiPath = '/api/integrations/metat5/instruments?category=Forex';
      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = crypto.randomBytes(16).toString('hex');
      const sig = signMetaT5Request({ secret, method: 'GET', pathWithQuery: apiPath, timestamp: ts, nonce, rawBody: '' });

      // 22a. Conflicting key IDs
      const c1 = await fetch(`${baseUrl}${apiPath}`, {
        headers: {
          'X-MetaT5-Key-Id': keyId,
          'X-TradeDeriv-Key-Id': 'different-key-id',
          'X-MetaT5-Timestamp': ts,
          'X-MetaT5-Nonce': nonce,
          'X-MetaT5-Signature': sig,
        },
      });
      assert.equal(c1.status, 401);
      assert.equal(((await c1.json()) as any).code, 'HEADER_CONFLICT');

      // 22b. Mixed X-MetaT5-Timestamp + X-TradeDeriv-Signature
      const c2 = await fetch(`${baseUrl}${apiPath}`, {
        headers: {
          'X-MetaT5-Key-Id': keyId,
          'X-MetaT5-Timestamp': ts,
          'X-MetaT5-Nonce': nonce,
          'X-TradeDeriv-Signature': sig,
        },
      });
      assert.equal(c2.status, 401);
      assert.equal(((await c2.json()) as any).code, 'HEADER_CONFLICT');

      // 22c. Conflicting signatures across header tuples
      const c3 = await fetch(`${baseUrl}${apiPath}`, {
        headers: {
          'X-MetaT5-Key-Id': keyId,
          'X-MetaT5-Timestamp': ts,
          'X-MetaT5-Nonce': nonce,
          'X-MetaT5-Signature': sig,
          'X-TradeDeriv-Timestamp': ts,
          'X-TradeDeriv-Nonce': nonce,
          'X-TradeDeriv-Signature': `v1=${'0'.repeat(64)}`,
        },
      });
      assert.equal(c3.status, 401);
      assert.equal(((await c3.json()) as any).code, 'HEADER_CONFLICT');

      const afterStatus = (await (await fetch(`${baseUrl}/api/metat5/status`)).json()) as any;
      assert.equal(
        Number(afterStatus.dbStats?.queryCount || 0),
        queriesBefore,
        'HEADER_CONFLICT rejections must happen in pure CPU with 0 DB queries'
      );
    });

    await test('23. Unified user schema on verify-credentials and sso/redeem includes externalUserId, cfdAccountId, currency, leverage, and stream token', async () => {
      const loginRes = await signedFetch('POST', '/api/integrations/metat5/auth/verify-credentials', {
        email: '  ALICE.BROKER@EXAMPLE.COM ',
        password: 'TraderPass!2026',
        isVirtual: false,
      });
      assert.equal(loginRes.status, 200);
      assert.equal(loginRes.json.user.userId, u1Id);
      assert.equal(loginRes.json.user.externalUserId, String(u1Id));
      assert.equal(loginRes.json.user.email, 'alice.broker@example.com');
      assert.equal(loginRes.json.user.fullName, 'Alice Broker');
      assert.equal(loginRes.json.user.status, 'active');
      assert.equal(loginRes.json.user.cfdAccountId, loginRes.json.primaryAccount.metat5AccountRef);
      assert.equal(loginRes.json.user.currency, loginRes.json.primaryAccount.currency);
      assert.equal(loginRes.json.user.leverage, loginRes.json.primaryAccount.leverage);
      assert.ok(typeof loginRes.json.stream?.token === 'string' && loginRes.json.stream.token.length > 20);

      const issued = await issueMetaT5SsoTicket({ userId: u1Id, accountRef: aliceAccountRef });
      const ssoRes = await signedFetch('POST', '/api/integrations/metat5/sso/redeem', {
        ticket: issued.ticket,
      });
      assert.equal(ssoRes.status, 200);
      assert.equal(ssoRes.json.user.userId, u1Id);
      assert.equal(ssoRes.json.user.externalUserId, String(u1Id));
      assert.equal(ssoRes.json.user.cfdAccountId, ssoRes.json.account.metat5AccountRef);
      assert.equal(ssoRes.json.user.currency, ssoRes.json.account.currency);
      assert.equal(ssoRes.json.user.leverage, ssoRes.json.account.leverage);
      assert.ok(typeof ssoRes.json.stream?.token === 'string' && ssoRes.json.stream.token.length > 20);
      assert.ok(ssoRes.json.stream.expiresInSeconds === 300);
    });

    await test('24. /ws/metat5 accepts Authorization: Bearer auth, answers ping with pong, and rejects expired stream JWT with 4001', async () => {
      const wsBearer = new WebSocket(wsUrl, {
        headers: { Authorization: `Bearer ${aliceStreamToken}` },
      });
      const gotPong = await new Promise<boolean>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('wsBearer timeout')), 5000);
        wsBearer.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8'));
          if (msg.type === 'broker.welcome') {
            wsBearer.send(JSON.stringify({ type: 'ping' }));
          } else if (msg.type === 'pong') {
            clearTimeout(timer);
            resolve(Boolean(msg.serverTime));
          } else if (msg.type === 'error') {
            clearTimeout(timer);
            reject(new Error(`wsBearer error: ${msg.code} ${msg.message}`));
          }
        });
        wsBearer.on('error', reject);
      });
      wsBearer.close();
      assert.equal(gotPong, true);

      // Expired stream JWT signed with the real domain-separated key closes with 4001
      const jwtMod = (await import('jsonwebtoken')).default;
      const derivedKey = crypto.createHmac('sha256', secret).update('metat5-broker-stream-v2').digest('hex');
      const nowSec = Math.floor(Date.now() / 1000);
      const expiredToken = jwtMod.sign(
        {
          scope: 'metat5_stream',
          userId: u1Id,
          accountRef: aliceAccountRef,
          keyId,
          jti: 'expired-jti',
          iat: nowSec - 600,
          exp: nowSec - 60,
        },
        derivedKey,
        { algorithm: 'HS256', issuer: 'trade-deriv-broker', audience: 'metat5-stream' }
      );
      const wsExpired = new WebSocket(wsUrl);
      const expiredClose = await new Promise<{ code: number; errCode?: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('wsExpired timeout')), 4000);
        let errCode: string | undefined;
        wsExpired.on('open', () => {
          wsExpired.send(JSON.stringify({ type: 'auth', token: expiredToken }));
        });
        wsExpired.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8'));
          if (msg.type === 'error') errCode = msg.code;
        });
        wsExpired.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code, errCode });
        });
        wsExpired.on('error', reject);
      });
      assert.equal(expiredClose.code, 4001);
      assert.equal(expiredClose.errCode, 'INVALID_STREAM_TOKEN');
    });

    await test('25. Demo auto-provisioning (10000 USD) + SSO handoff, Deriv Volatility/Forex specs, and live R_75 floating/realized PnL cycle', async () => {
      const { signUserToken } = await import('../server/middleware/auth.ts');
      const { evaluateBrokerRiskAndTriggers } = await import('../server/metat5/broker-engine.ts');

      const demoUser = await queryOne<{ id: number; email: string; role: string }>(
        `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, virtual_workspace_balance, real_wallets_json, demo_wallets_json, deriv_client_id, demo_client_id)
         VALUES ('demo.e2e@example.com', $1, 'Demo E2E Trader', 'user', 'active', TRUE, 10000.00, $2, $3, 'CR900099', 'VRTC900099')
         RETURNING id, email, role`,
        [
          argonHash,
          JSON.stringify({ main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
          JSON.stringify({ main_usd: 10000, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
        ]
      );
      assert(demoUser);
      const demoJwt = signUserToken(demoUser);

      // (a) Idempotent Demo provisioning via user endpoint
      const ensure1 = await fetch(`${baseUrl}/api/integrations/metat5/accounts/demo/ensure`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${demoJwt}` },
      });
      const ensure1Json: any = await ensure1.json();
      assert.equal(ensure1.status, 201, JSON.stringify(ensure1Json));
      assert.equal(ensure1Json.created, true);
      assert.equal(ensure1Json.account.accountMode, 'demo');
      assert.equal(ensure1Json.account.server, 'Deriv-Demo');
      assert.equal(ensure1Json.account.region, 'SVG');
      assert.equal(ensure1Json.account.brokerName, 'DERIV SVG LLC');
      assert.equal(ensure1Json.account.balance, 10000);
      assert.match(ensure1Json.account.metat5AccountRef, /^MT5A_[A-F0-9]{12,32}$/);
      const demoRef: string = ensure1Json.account.metat5AccountRef;

      // Second call is idempotent (does not duplicate or reset)
      const ensure2 = await fetch(`${baseUrl}/api/integrations/metat5/accounts/demo/ensure`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${demoJwt}` },
      });
      const ensure2Json: any = await ensure2.json();
      assert.equal(ensure2.status, 200);
      assert.equal(ensure2Json.created, false);
      assert.equal(ensure2Json.account.metat5AccountRef, demoRef);
      assert.equal(ensure2Json.account.balance, 10000);

      // Demo SSO mint + redeem round-trip with mode/server hints in launch URL hash
      const ssoMint = await fetch(`${baseUrl}/api/integrations/metat5/sso/tickets`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${demoJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountRef: demoRef, environment: 'demo', accountMode: 'demo' }),
      });
      const ssoMintJson: any = await ssoMint.json();
      assert.equal(ssoMint.status, 201, JSON.stringify(ssoMintJson));
      assert.equal(ssoMintJson.metat5AccountRef, demoRef);
      assert.equal(ssoMintJson.server, 'Deriv-Demo');
      assert.equal(ssoMintJson.accountMode, 'demo');
      const launchHash = new URLSearchParams(new URL(ssoMintJson.launchUrl).hash.replace(/^#/, ''));
      assert.equal(launchHash.get('account'), demoRef);
      assert.equal(launchHash.get('mode'), 'demo');
      assert.equal(launchHash.get('server'), 'Deriv-Demo');
      const demoTicket = launchHash.get('ticket');
      assert(demoTicket);

      const ssoRedeem = await signedFetch('POST', '/api/integrations/metat5/sso/redeem', {
        ticket: demoTicket,
        accountRef: demoRef,
      });
      assert.equal(ssoRedeem.status, 200, JSON.stringify(ssoRedeem.json));
      assert.equal(ssoRedeem.json.selectedAccount.metat5AccountRef, demoRef);
      assert.equal(ssoRedeem.json.selectedAccount.balance, 10000);
      assert.ok(ssoRedeem.json.accounts.some((a: any) => a.metat5AccountRef === demoRef && a.server === 'Deriv-Demo'));

      // (b) Verify official Deriv Volatility & Forex catalog + canonical MT5 snake_case specs
      const catalogRes = await signedFetch('GET', '/api/integrations/metat5/instruments');
      assert.equal(catalogRes.status, 200);
      const bySymbol = new Map<string, any>(catalogRes.json.instruments.map((i: any) => [i.symbol, i]));
      for (const requiredSym of [
        'R_10', '1HZ10V', 'R_25', '1HZ25V', 'R_50', '1HZ50V', 'R_75', '1HZ75V', 'R_100', '1HZ100V',
        'BOOM1000', 'CRASH1000', 'stpRNG', 'JD75', 'frxEURUSD', 'frxGBPUSD', 'frxUSDJPY', 'frxXAUUSD',
      ]) {
        const spec = bySymbol.get(requiredSym);
        assert.ok(spec, `Missing required instrument ${requiredSym}`);
        for (const field of ['digits', 'tick_size', 'tick_value', 'contract_size', 'spread', 'stops_level', 'min_volume', 'max_volume', 'volume_step', 'margin_rate', 'trade_mode']) {
          assert.ok(spec[field] !== undefined, `Missing ${field} on ${requiredSym}`);
        }
        assert.equal(spec.trade_mode, 'full');
      }

      // (c) Open R_75 BUY 1.0 lot at live Bid/Ask, move tick, verify floating PnL/equity/freeMargin + WS event, then close
      quotes['R_75'] = { bid: 10000.0, ask: 10012.4, receivedAtMs: Date.now() };
      const openOrder = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${demoRef}/orders`,
        { symbol: 'R_75', orderType: 'MARKET', side: 'BUY', volume: 1.0 },
        { 'Idempotency-Key': `demo-r75-open-${crypto.randomBytes(6).toString('hex')}` }
      );
      assert.equal(openOrder.status, 201, JSON.stringify(openOrder.json));
      const posUid: string = openOrder.json.position.positionUid;
      assert.equal(openOrder.json.position.openPrice, 10012.4);

      // Move R_75 tick up by +50.00 -> Bid 10050.00 (BUY marks against Bid -> +37.60 floating PnL)
      quotes['R_75'] = { bid: 10050.0, ask: 10062.4, receivedAtMs: Date.now() };
      await evaluateBrokerRiskAndTriggers(demoRef);

      const snapLive = await signedFetch('GET', `/api/integrations/metat5/accounts/${demoRef}/snapshot`);
      assert.equal(snapLive.status, 200, JSON.stringify(snapLive.json));
      assert.equal(snapLive.json.account.balance, 10000);
      assert.equal(snapLive.json.account.floatingPnl, 37.6);
      assert.equal(snapLive.json.account.unrealizedPnl, 37.6);
      assert.equal(snapLive.json.account.equity, 10037.6);
      assert.equal(snapLive.json.account.marginUsed, openOrder.json.position.marginRequired);
      assert.equal(
        snapLive.json.account.freeMargin,
        Number((10037.6 - openOrder.json.position.marginRequired).toFixed(2))
      );
      assert.ok(snapLive.json.account.marginLevel > 100);

      const eqEvent = await queryOne<{ event_type: string }>(
        `SELECT event_type FROM metat5_broker_events WHERE metat5_account_ref = $1 AND event_type = 'account.equity_updated' ORDER BY event_seq DESC LIMIT 1`,
        [demoRef]
      );
      assert.equal(eqEvent?.event_type, 'account.equity_updated');

      // Close R_75 position at Bid 10050.00 -> realized PnL +37.60 persisted & balance 10037.60
      const closeRes = await signedFetch(
        'POST',
        `/api/integrations/metat5/accounts/${demoRef}/positions/${posUid}/close`,
        { volume: 1.0 },
        { 'Idempotency-Key': `demo-r75-close-${crypto.randomBytes(6).toString('hex')}` }
      );
      assert.equal(closeRes.status, 200, JSON.stringify(closeRes.json));
      assert.equal(closeRes.json.deal.grossPnl, 37.6);
      assert.equal(closeRes.json.deal.netPnl, 37.6);
      assert.equal(closeRes.json.account.balance, 10037.6);
      assert.equal(closeRes.json.account.equity, 10037.6);
      assert.equal(closeRes.json.account.marginUsed, 0);
      assert.equal(closeRes.json.position.status, 'closed');
      assert.equal(closeRes.json.position.realizedPnl, 37.6);

      // Verify full ledger reconciliation stays at exact 0.00 drift
      const recRes = await signedFetch('POST', `/api/integrations/metat5/accounts/${demoRef}/reconcile`, {
        reportedBalance: 10037.6,
        reportedReservedMargin: 0,
        reportedEquity: 10037.6,
      });
      assert.equal(recRes.status, 200, JSON.stringify(recRes.json));
      assert.equal(recRes.json.driftAmount, 0);
      assert.equal(recRes.json.ledgerDriftAmount, 0);
    });

    // Print concise summary of table row counts for confidence
    const counts = await query<{ tbl: string; cnt: string | number }>(`
      SELECT 'metat5_instruments' AS tbl, COUNT(*) AS cnt FROM metat5_instruments
      UNION ALL SELECT 'metat5_orders', COUNT(*) FROM metat5_orders
      UNION ALL SELECT 'metat5_positions', COUNT(*) FROM metat5_positions
      UNION ALL SELECT 'metat5_deals', COUNT(*) FROM metat5_deals
      UNION ALL SELECT 'metat5_ledger_entries', COUNT(*) FROM metat5_ledger_entries
      UNION ALL SELECT 'metat5_broker_events', COUNT(*) FROM metat5_broker_events
    `);
    console.log('\nDB counts:', Object.fromEntries(counts.map((c) => [c.tbl, Number(c.cnt)])));
  } finally {
    setInternalBrokerQuoteProvider(null);
    shutdownMetaT5BrokerWebSocketServer();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempPgDir, { recursive: true, force: true });
  }

  console.log(`\nBroker engine verification complete: ${passed} passed, ${failed} failed.`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
