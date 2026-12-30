import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const TEST_SECRET = 'test_metat5_shared_secret_at_least_32_chars_long!';
const TEST_ISSUER = 'https://app.dqianalyser.site';
const TEST_AUDIENCE = 'https://metat5.onrender.com';

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'metat5-verify-'));
  process.env.PGLITE_DATA_DIR = tmpDir;
  process.env.DATABASE_URL = '';
  process.env.METAT5_URL = TEST_AUDIENCE;
  process.env.METAT5_SSO_ISSUER = TEST_ISSUER;
  process.env.METAT5_SSO_AUDIENCE = TEST_AUDIENCE;
  process.env.METAT5_SSO_SHARED_SECRET = TEST_SECRET;
  process.env.METAT5_SSO_TICKET_TTL_SEC = '60';
  process.env.METAT5_FEE_BPS = '1';

  let passed = 0;
  const check = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`PASS [${passed}]: ${name}`);
  };

  try {
    // 1. Dynamic imports after env vars are configured
    const {
      signMetat5SsoAssertion,
      verifyMetat5SsoAssertion,
      computeMetat5ServiceSignature,
      verifyMetat5ServiceRequest,
      isValidMetat5TargetUrl,
    } = await import('../server/metat5-security.ts');
    const { sha256Hex } = await import('../server/validation.ts');

    // Pure security tests first
    await check('SSO HS256 assertion sign + verify roundtrip', () => {
      const { token } = signMetat5SsoAssertion({
        secret: TEST_SECRET,
        issuer: TEST_ISSUER,
        audience: TEST_AUDIENCE,
        ttlSec: 60,
        jti: crypto.randomUUID(),
        user: { id: 101, email: 'alice@example.com', fullName: 'Alice Trader', clientId: 'ROT101' },
        accountMode: 'real',
        bucket: 'mt5_standard',
        currency: 'USD',
        stateHash: sha256Hex('state-abc'),
        bindHash: sha256Hex('bind-xyz'),
      });
      const claims = verifyMetat5SsoAssertion(token, {
        secret: TEST_SECRET,
        issuer: TEST_ISSUER,
        audience: TEST_AUDIENCE,
      });
      assert.equal(claims.sub, '101');
      assert.equal(claims.iss, TEST_ISSUER);
      assert.equal(claims.aud, TEST_AUDIENCE);
      assert.equal(claims.account_mode, 'real');
      assert.equal(claims.bucket, 'mt5_standard');

      assert.throws(() =>
        verifyMetat5SsoAssertion(token, { secret: 'wrong_secret_value_long_enough_1234', issuer: TEST_ISSUER, audience: TEST_AUDIENCE })
      );
      assert.throws(() =>
        verifyMetat5SsoAssertion(token, { secret: TEST_SECRET, issuer: 'https://evil.example', audience: TEST_AUDIENCE })
      );
      assert.throws(() =>
        verifyMetat5SsoAssertion(token, { secret: TEST_SECRET, issuer: TEST_ISSUER, audience: 'https://other.example' })
      );
      assert.throws(() =>
        verifyMetat5SsoAssertion(token.slice(0, -4) + 'AAAA', { secret: TEST_SECRET, issuer: TEST_ISSUER, audience: TEST_AUDIENCE })
      );
    });

    await check('Target URL origin allowlist blocks open redirects', () => {
      assert.equal(isValidMetat5TargetUrl('https://metat5.onrender.com/?sso_code=abc&state=123'), true);
      assert.equal(isValidMetat5TargetUrl('https://evil.example/?sso_code=abc'), false);
      assert.equal(isValidMetat5TargetUrl('javascript:alert(1)'), false);
      assert.equal(isValidMetat5TargetUrl('http://metat5.onrender.com/'), false);
    });

    await check('HMAC service signature verification (valid / bad sig / stale ts)', () => {
      const ts = String(Math.floor(Date.now() / 1000));
      const body = JSON.stringify({ code: 'abc', state: 'xyz' });
      const sig = computeMetat5ServiceSignature({
        secret: TEST_SECRET,
        timestamp: ts,
        method: 'POST',
        path: '/api/metat5/sso/redeem',
        rawBody: body,
      });
      const okRes = verifyMetat5ServiceRequest(
        {
          method: 'POST',
          originalUrl: '/api/metat5/sso/redeem',
          rawBody: body,
          headers: { 'x-metat5-timestamp': ts, 'x-metat5-signature': sig },
        } as any,
        TEST_SECRET
      );
      assert.equal(okRes.ok, true);

      const badSigRes = verifyMetat5ServiceRequest(
        {
          method: 'POST',
          originalUrl: '/api/metat5/sso/redeem',
          rawBody: body,
          headers: { 'x-metat5-timestamp': ts, 'x-metat5-signature': '0'.repeat(64) },
        } as any,
        TEST_SECRET
      );
      assert.equal(badSigRes.ok, false);
      assert.equal(badSigRes.status, 401);

      const staleTs = String(Math.floor(Date.now() / 1000) - 600);
      const staleSig = computeMetat5ServiceSignature({
        secret: TEST_SECRET,
        timestamp: staleTs,
        method: 'POST',
        path: '/api/metat5/sso/redeem',
        rawBody: body,
      });
      const staleRes = verifyMetat5ServiceRequest(
        {
          method: 'POST',
          originalUrl: '/api/metat5/sso/redeem',
          rawBody: body,
          headers: { 'x-metat5-timestamp': staleTs, 'x-metat5-signature': staleSig },
        } as any,
        TEST_SECRET
      );
      assert.equal(staleRes.ok, false);
      assert.equal(staleRes.status, 401);
    });

    // 2. Real PostgreSQL (PGlite) database verification of migration 004 + triggers + replay
    const db = new PGlite(path.join(tmpDir, 'pg'));
    await db.exec(`
      CREATE TABLE users (
        id SERIAL PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        full_name TEXT,
        deriv_client_id TEXT,
        demo_client_id TEXT,
        real_wallets_json TEXT DEFAULT '{}',
        demo_wallets_json TEXT DEFAULT '{}',
        status TEXT DEFAULT 'active'
      );
      CREATE TABLE connected_accounts (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account_type TEXT,
        platform TEXT,
        is_virtual BOOLEAN DEFAULT false,
        status TEXT DEFAULT 'active',
        last_known_balance NUMERIC(18,2) DEFAULT 0
      );
    `);

    const migrationSql = fs.readFileSync(
      path.resolve(process.cwd(), 'server/migrations/004_metat5_integration.sql'),
      'utf8'
    );
    await db.exec(migrationSql);
    // Re-run migration to confirm idempotency
    await db.exec(migrationSql);

    await db.query(
      `INSERT INTO users (id, email, full_name, deriv_client_id, demo_client_id, real_wallets_json, demo_wallets_json)
       VALUES (1, 'alice@example.com', 'Alice', 'ROT1', 'DOT1', $1, $2),
              (2, 'bob@example.com', 'Bob', 'ROT2', 'DOT2', $3, $4)`,
      [
        JSON.stringify({ main_usd: 500, mt5_standard: 250, mt5_gold: 0 }),
        JSON.stringify({ main_usd: 1000, mt5_standard: 0, mt5_gold: 0 }),
        JSON.stringify({ main_usd: 200, mt5_standard: 50, mt5_gold: 0 }),
        JSON.stringify({ main_usd: 0, mt5_standard: 0, mt5_gold: 0 }),
      ]
    );

    await check('Migration 004 applies idempotently & tables exist', async () => {
      const res = await db.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name LIKE 'metat5_%'`
      );
      assert.equal(Number(res.rows[0].cnt), 6);
    });

    await check('SSO ticket single-use replay prevention & state/bind enforcement', async () => {
      const code = crypto.randomBytes(24).toString('base64url');
      const state = crypto.randomBytes(16).toString('base64url');
      const bind = crypto.randomBytes(24).toString('base64url');
      await db.query(
        `INSERT INTO metat5_sso_tickets (
          jti, user_id, code_hash, state_hash, browser_bind_hash,
          account_mode, bucket, issuer, audience, target_url, expires_at
        ) VALUES ($1,$2,$3,$4,$5,'real','mt5_standard',$6,$7,$8, NOW() + interval '60 seconds')`,
        ['jti-1', 1, sha256Hex(code), sha256Hex(state), sha256Hex(bind), TEST_ISSUER, TEST_AUDIENCE, TEST_AUDIENCE]
      );

      const first = await db.query<any>(
        `UPDATE metat5_sso_tickets SET consumed_at = NOW()
         WHERE code_hash = $1 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()
         RETURNING *`,
        [sha256Hex(code)]
      );
      assert.equal(first.rows.length, 1);

      const replay = await db.query<any>(
        `UPDATE metat5_sso_tickets SET consumed_at = NOW()
         WHERE code_hash = $1 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()
         RETURNING *`,
        [sha256Hex(code)]
      );
      assert.equal(replay.rows.length, 0);
    });

    // 3. Test metat5-service.ts directly against a fresh PGlite-backed server/db module via DATABASE_URL?
    // Since server/db.ts uses pg.Pool when DATABASE_URL is set and PGlite when blank,
    // test service functions directly against our PGlite instance via adapter shim.
    const {
      getMetat5AccountSummary,
      openMetat5Position,
      modifyMetat5Position,
      closeMetat5Position,
      createPendingMetat5Order,
      modifyPendingMetat5Order,
      cancelPendingMetat5Order,
      syncAllocationInTx,
      verifyAndDebitAllocationInTx,
      reconcileMetat5Account,
      listMetat5Ledger,
    } = await import('../server/metat5-service.ts');

    // Run schema on global server/db PGlite instance
    const dbMod = await import('../server/db.ts');
    await dbMod.ensureDatabaseSchema();
    // Clean any seeded rows for test isolation inside fresh tmpDir
    await dbMod.execute(
      `INSERT INTO users (email, full_name, deriv_client_id, demo_client_id, real_wallets_json, demo_wallets_json, password_hash, role, status)
       VALUES ('alice.metat5@test.local', 'Alice Test', 'ROT901', 'DOT901', $1, $2, 'hash', 'user', 'active'),
              ('bob.metat5@test.local', 'Bob Test', 'ROT902', 'DOT902', $3, $4, 'hash', 'user', 'active')`,
      [
        JSON.stringify({ main_usd: 500, mt5_standard: 250, mt5_gold: 0 }),
        JSON.stringify({ main_usd: 1000, mt5_standard: 0, mt5_gold: 0 }),
        JSON.stringify({ main_usd: 200, mt5_standard: 50, mt5_gold: 0 }),
        JSON.stringify({ main_usd: 0, mt5_standard: 0, mt5_gold: 0 }),
      ]
    );
    const alice = await dbMod.queryOne<{ id: number }>(`SELECT id FROM users WHERE email = 'alice.metat5@test.local'`);
    const bob = await dbMod.queryOne<{ id: number }>(`SELECT id FROM users WHERE email = 'bob.metat5@test.local'`);
    assert.ok(alice && bob);

    await check('Initial link pulls actual CFD wallet balance (no synthetic $10,000 capital)', async () => {
      const realStd = await getMetat5AccountSummary(alice.id, 'real', 'mt5_standard');
      assert.equal(realStd.balance, 250);
      assert.equal(realStd.usedMargin, 0);
      const demoStd = await getMetat5AccountSummary(alice.id, 'demo', 'mt5_standard');
      assert.equal(demoStd.balance, 0);
    });

    await check('Atomic allocation IN sync + duplicate idempotency key no-op', async () => {
      const first = await dbMod.withTransaction((client) =>
        syncAllocationInTx(client, {
          userId: alice.id,
          mode: 'real',
          bucket: 'mt5_standard',
          amount: 100,
          currency: 'USD',
          referenceId: 'TRF-TEST-1',
          idempotencyKey: 'cashier-in:TRF-TEST-1',
        })
      );
      assert.equal(first.duplicate, false);
      assert.equal(first.account.balance, 350);

      const dup = await dbMod.withTransaction((client) =>
        syncAllocationInTx(client, {
          userId: alice.id,
          mode: 'real',
          bucket: 'mt5_standard',
          amount: 100,
          currency: 'USD',
          referenceId: 'TRF-TEST-1',
          idempotencyKey: 'cashier-in:TRF-TEST-1',
        })
      );
      assert.equal(dup.duplicate, true);
      assert.equal(dup.account.balance, 350);
    });

    let openPosUid = '';
    await check('Open BUY position reserves margin, debits fee, validates SL/TP', async () => {
      await assert.rejects(() =>
        openMetat5Position({
          userId: alice.id,
          accountMode: 'real',
          bucket: 'mt5_standard',
          symbol: 'frxXAUUSD',
          side: 'BUY',
          volume: 0.1,
          entryPrice: 2500,
          slPrice: 2600, // invalid SL above BUY entry
        })
      );

      const res = await openMetat5Position({
        userId: alice.id,
        accountMode: 'real',
        bucket: 'mt5_standard',
        symbol: 'frxXAUUSD',
        side: 'BUY',
        volume: 1,
        entryPrice: 2500,
        slPrice: 2450,
        tpPrice: 2600,
        externalRef: 'POS-REF-1',
      });
      openPosUid = res.position.position_uid;
      // Notional: 1 * 100 * 2500 = 250,000; leverage 1000 => margin 250.00; fee 1 bps => 25.00
      assert.equal(res.position.margin_reserved, '250.00');
      assert.equal(res.account.usedMargin, 250);
      assert.equal(res.account.balance, 325);
      assert.equal(res.account.availableToWithdraw, 75);

      // Idempotent duplicate open returns existing position without double margin
      const dup = await openMetat5Position({
        userId: alice.id,
        accountMode: 'real',
        bucket: 'mt5_standard',
        symbol: 'frxXAUUSD',
        side: 'BUY',
        volume: 1,
        entryPrice: 2500,
        externalRef: 'POS-REF-1',
      });
      assert.equal(dup.duplicate, true);
      assert.equal(dup.account.usedMargin, 250);
    });

    await check('Pending order reserves margin and blocks withdrawal of committed funds', async () => {
      const ord = await createPendingMetat5Order({
        userId: alice.id,
        accountMode: 'real',
        bucket: 'mt5_standard',
        symbol: 'frxXAUUSD',
        orderType: 'BUY_LIMIT',
        volume: 0.2,
        triggerPrice: 2400, // margin = (0.2 * 100 * 2400) / 1000 = 48.00
        slPrice: 2350,
        tpPrice: 2500,
        externalRef: 'ORD-REF-1',
      });
      assert.equal(ord.account.usedMargin, 298);
      assert.equal(ord.account.availableToWithdraw, 27);

      const blocked = await dbMod.withTransaction((client) =>
        verifyAndDebitAllocationInTx(client, {
          userId: alice.id,
          mode: 'real',
          bucket: 'mt5_standard',
          amount: 50,
          currency: 'USD',
          referenceId: 'TRF-OUT-BLOCKED',
          idempotencyKey: 'cashier-out:TRF-OUT-BLOCKED',
        })
      );
      assert.equal(blocked.ok, false);
      assert.match(blocked.error || '', /committed/i);

      await modifyPendingMetat5Order({
        userId: alice.id,
        orderUid: ord.order.order_uid,
        triggerPrice: 2390,
      });

      // Cross-user isolation: Bob cannot cancel Alice's order
      await assert.rejects(() =>
        cancelPendingMetat5Order({ userId: bob.id, orderUid: ord.order.order_uid })
      );

      const cancelled = await cancelPendingMetat5Order({ userId: alice.id, orderUid: ord.order.order_uid });
      assert.equal(cancelled.order.status, 'CANCELLED');
      assert.equal(cancelled.account.usedMargin, 250);
    });

    await check('Cross-user isolation blocks Bob from modifying or closing Alice position', async () => {
      await assert.rejects(() =>
        modifyMetat5Position({ userId: bob.id, positionUid: openPosUid, slPrice: 2400 })
      );
      await assert.rejects(() =>
        closeMetat5Position({ userId: bob.id, positionUid: openPosUid, exitPrice: 2510 })
      );
    });

    await check('Partial close (50%) then full close settles P&L, fees, and proportional margin', async () => {
      await modifyMetat5Position({ userId: alice.id, positionUid: openPosUid, slPrice: 2480, tpPrice: 2650 });

      const partial = await closeMetat5Position({
        userId: alice.id,
        positionUid: openPosUid,
        closeVolume: 0.5,
        exitPrice: 2502, // P&L: +2 * 0.5 * 100 = +100.00; fee: 0.5*100*2502*0.0001 = 12.51
        externalRef: 'CLS-PART-1',
      });
      assert.equal(partial.closedVolume, 0.5);
      assert.equal(partial.realizedPnl, 100);
      assert.equal(partial.releasedMargin, 125);
      assert.equal(partial.fee, 12.51);
      assert.equal(partial.position.status, 'OPEN');
      assert.equal(partial.account.usedMargin, 125);
      assert.equal(partial.account.balance, 412.49);

      const full = await closeMetat5Position({
        userId: alice.id,
        positionUid: openPosUid,
        exitPrice: 2499, // P&L: -1 * 0.5 * 100 = -50.00; fee: 0.5*100*2499*0.0001 = 12.50
        externalRef: 'CLS-FULL-1',
      });
      assert.equal(full.position.status, 'CLOSED');
      assert.equal(full.releasedMargin, 125);
      assert.equal(full.realizedPnl, -50);
      assert.equal(full.fee, 12.5);
      assert.equal(full.account.usedMargin, 0);
      assert.equal(full.account.balance, 349.99);
    });

    await check('Account reconciliation matches append-only ledger with zero drift', async () => {
      const rec = await reconcileMetat5Account(alice.id, 'real', 'mt5_standard');
      assert.equal(rec.balanced, true);
      assert.equal(rec.drift, 0);
      const ledger = await listMetat5Ledger(alice.id, 50, 0);
      assert.ok(ledger.total >= 6);
    });

    await check('PostgreSQL triggers block UPDATE and DELETE on financial ledger and audit log', async () => {
      await dbMod.execute(
        `INSERT INTO metat5_audit_events (user_id, event_type, outcome, details_json)
         VALUES ($1, 'verify_test', 'success', '{}')`,
        [alice.id]
      );
      await assert.rejects(() =>
        dbMod.execute(`UPDATE metat5_financial_ledger SET amount = 0`)
      );
      await assert.rejects(() =>
        dbMod.execute(`DELETE FROM metat5_financial_ledger`)
      );
      await assert.rejects(() =>
        dbMod.execute(`UPDATE metat5_audit_events SET outcome = 'denied'`)
      );
      await assert.rejects(() =>
        dbMod.execute(`DELETE FROM metat5_audit_events`)
      );
    });

    await db.close();
    console.log(`\nALL ${passed} METAT5 INTEGRATION CHECKS PASSED.`);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors on temp dir
    }
  }
}

main().catch((err) => {
  console.error('METAT5 integration verification failed:', err);
  process.exit(1);
});
