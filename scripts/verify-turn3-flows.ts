import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tradederiv-turn3-'));
  process.env.USE_EMBEDDED_PG = 'true';
  process.env.EMBEDDED_PG_DIR = tmpDir;
  process.env.JWT_SECRET = 'turn3_verify_secret_key_for_isolated_tests_123456';
  process.env.NODE_ENV = 'test';

  let server: any = null;
  let passed = 0;
  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  }

  const createdUserIds: number[] = [];
  let dbMod: any = null;

  try {
    const db = await import('../server/db.ts');
    dbMod = db;
    const auth = await import('../server/middleware/auth.ts');
    const rbac = await import('../server/rbac-device.ts');
    const pw = await import('../server/password-hash.ts');
    const adminQuantumRouter = (await import('../server/routes/admin-quantum.ts')).default;
    const quantumRouter = (await import('../server/routes/quantum.ts')).default;
    const engine = await import('../server/terminal/engine.ts');

    await db.ensureDatabaseSchema();

    const superRole = await db.queryOne<{ id: number }>(
      `SELECT id FROM admin_roles WHERE slug = 'super_admin' LIMIT 1`
    );
    const nonSuperRole = await db.queryOne<{ id: number }>(
      `SELECT id FROM admin_roles WHERE slug != 'super_admin' ORDER BY id ASC LIMIT 1`
    );
    assert(superRole?.id, 'super_admin role must exist');

    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const hash = await pw.hashPasswordArgon2id('StrongPass!123');

    const regularUser = await db.queryOne<{ id: number }>(
      `INSERT INTO users (email, full_name, password_hash, role, status, email_verified, quantum_status)
       VALUES ($1, 'Regular Trader', $2, 'user', 'active', TRUE, 'active')
       RETURNING id`,
      [`trader_${suffix}@example.com`, hash]
    );
    const delegatedAdmin = await db.queryOne<{ id: number }>(
      `INSERT INTO users (email, full_name, password_hash, role, admin_role_id, status, email_verified, quantum_status)
       VALUES ($1, 'Delegated Admin', $2, 'admin', $3, 'active', TRUE, 'active')
       RETURNING id`,
      [`delegated_${suffix}@example.com`, hash, nonSuperRole?.id ?? null]
    );
    const superAdmin = await db.queryOne<{ id: number }>(
      `INSERT INTO users (email, full_name, password_hash, role, admin_role_id, status, email_verified, quantum_status)
       VALUES ($1, 'Super Owner', $2, 'owner', $3, 'active', TRUE, 'active')
       RETURNING id`,
      [`owner_${suffix}@example.com`, hash, superRole.id]
    );
    assert(regularUser && delegatedAdmin && superAdmin);
    createdUserIds.push(regularUser.id, delegatedAdmin.id, superAdmin.id);

    if (nonSuperRole?.id) {
      await db.execute(
        `INSERT INTO administrators (user_id, admin_role_id, username, status)
         VALUES ($1, $2, $3, 'active') ON CONFLICT (user_id) DO NOTHING`,
        [delegatedAdmin.id, nonSuperRole.id, `del_${suffix}`]
      );
    }
    await db.execute(
      `INSERT INTO administrators (user_id, admin_role_id, username, status)
       VALUES ($1, $2, $3, 'active') ON CONFLICT (user_id) DO NOTHING`,
      [superAdmin.id, superRole.id, `sup_${suffix}`]
    );

    const regularToken = auth.signUserToken({ id: regularUser.id, email: `trader_${suffix}@example.com`, role: 'user' });
    const delegatedJti = await rbac.createAdminSessionRecord({
      adminUserId: delegatedAdmin.id,
      deviceId: null,
      ipAddress: '127.0.0.1',
      userAgent: 'verify-turn3',
    });
    const delegatedToken = auth.signAdminSessionToken({
      id: delegatedAdmin.id,
      email: `delegated_${suffix}@example.com`,
      role: 'admin',
      jti: delegatedJti,
    });
    const superJti = await rbac.createAdminSessionRecord({
      adminUserId: superAdmin.id,
      deviceId: null,
      ipAddress: '127.0.0.1',
      userAgent: 'verify-turn3',
    });
    const superToken = auth.signAdminSessionToken({
      id: superAdmin.id,
      email: `owner_${suffix}@example.com`,
      role: 'owner',
      jti: superJti,
    });

    const app = express();
    app.use(express.json());
    app.use('/api', adminQuantumRouter);
    app.use('/api', quantumRouter);

    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const base = `http://127.0.0.1:${addr.port}`;

    await test('Unauthenticated request to /api/admin/quantum/appearance returns 401/403', async () => {
      const res = await fetch(`${base}/api/admin/quantum/appearance`);
      assert.ok(res.status === 401 || res.status === 403, `Expected 401/403, got ${res.status}`);
    });

    await test('Regular user cannot read or mutate /api/admin/quantum/appearance', async () => {
      const rGet = await fetch(`${base}/api/admin/quantum/appearance`, {
        headers: { Authorization: `Bearer ${regularToken}` },
      });
      assert.ok(rGet.status === 401 || rGet.status === 403, `Expected 401/403, got ${rGet.status}`);
      const rPatch = await fetch(`${base}/api/admin/quantum/appearance/${regularUser.id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${regularToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: 'midnight-cyan', alignment: 'right' }),
      });
      assert.ok(rPatch.status === 401 || rPatch.status === 403, `Expected 401/403, got ${rPatch.status}`);
    });

    await test('Authenticated delegated non-super admin is denied (403) from Quantum appearance endpoints', async () => {
      const rGet = await fetch(`${base}/api/admin/quantum/appearance`, {
        headers: { Authorization: `Bearer ${delegatedToken}` },
      });
      assert.ok(rGet.status === 401 || rGet.status === 403, `Expected 401/403, got ${rGet.status}`);
      const rPatch = await fetch(`${base}/api/admin/quantum/appearance/${regularUser.id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${delegatedToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: 'amber-terminal' }),
      });
      assert.ok(rPatch.status === 401 || rPatch.status === 403, `Expected 401/403, got ${rPatch.status}`);
    });

    await test('Super Admin passes allowlist validation and updates per-account theme & alignment', async () => {
      const bad = await fetch(`${base}/api/admin/quantum/appearance/${regularUser.id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${superToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: 'invalid-theme', accent: 'javascript:alert(1)' }),
      });
      assert.equal(bad.status, 400, `Expected 400, got ${bad.status}`);

      const good = await fetch(`${base}/api/admin/quantum/appearance/${regularUser.id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${superToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          theme: 'midnight-cyan',
          alignment: 'right',
          accent: '#06b6d4',
          density: 'compact',
          panelOrder: 'chart-first',
        }),
      });
      assert.equal(good.status, 200, `Expected 200, got ${good.status}`);
      const data: any = await good.json();
      assert.equal(data.quantumUiConfig.theme, 'midnight-cyan');
      assert.equal(data.quantumUiConfig.alignment, 'right');
      assert.equal(data.quantumUiConfig.accent, '#06B6D4');
      assert.equal(data.quantumUiConfig.density, 'compact');
      assert.equal(data.quantumUiConfig.panelOrder, 'chart-first');

      const listRes = await fetch(`${base}/api/admin/quantum/appearance?search=${encodeURIComponent(`trader_${suffix}`)}`, {
        headers: { Authorization: `Bearer ${superToken}` },
      });
      assert.equal(listRes.status, 200);
      const listJson: any = await listRes.json();
      const matched = (listJson.accounts || []).find((a: any) => a.id === regularUser.id);
      assert(matched, 'Updated account must appear in appearance list');
      assert.equal(matched.quantumUiConfig.theme, 'midnight-cyan');
      assert.equal(matched.quantumUiConfig.alignment, 'right');
    });

    await test('Bulk close profitable, losing, and all reconcile positions cleanly', async () => {
      const { derivFeed } = await import('../server/terminal/deriv-feed.ts');
      await derivFeed.init({ connectWs: false });
      derivFeed.emitSyntheticTick('Step Index', 8200.0, 8200.1);

      const demo = await engine.ensureDemoTerminalAccount(regularUser.id, 'Regular Trader');
      assert(demo && demo.id);
      const balanceBefore = Number(demo.balance);

      const baseTicket = Math.floor(Date.now() / 10) * 10;
      await db.execute(
        `INSERT INTO terminal_positions (
           ticket_number, account_id, user_id, symbol, side, volume, open_price, current_price,
           profit, swap, commission, comment
         ) VALUES
         ($1, $4, $5, 'Step Index', 'buy', 0.1, 8190.0, 8200.0, 10.0, 0, 0, 'test_prof_1'),
         ($2, $4, $5, 'Step Index', 'sell', 0.1, 8195.0, 8200.1, -5.1, 0, 0, 'test_lose_1'),
         ($3, $4, $5, 'Step Index', 'buy', 0.1, 8192.0, 8200.0, 8.0, 0, 0, 'test_prof_2')`,
        [baseTicket + 1, baseTicket + 2, baseTicket + 3, demo.id, regularUser.id]
      );

      const profRes = await engine.bulkCloseTerminalPositions({
        userId: regularUser.id,
        accountId: demo.id,
        scope: 'profitable',
      });
      assert.equal(profRes.closedCount, 2, 'Expected 2 profitable positions closed');
      assert.equal(profRes.overview.positions.length, 1, '1 losing position should remain');

      const loseRes = await engine.bulkCloseTerminalPositions({
        userId: regularUser.id,
        accountId: demo.id,
        scope: 'losing',
      });
      assert.equal(loseRes.closedCount, 1, 'Expected 1 losing position closed');
      assert.equal(loseRes.overview.positions.length, 0, '0 positions should remain after losing close');

      await db.execute(
        `INSERT INTO terminal_positions (
           ticket_number, account_id, user_id, symbol, side, volume, open_price, current_price,
           profit, swap, commission, comment
         ) VALUES
         ($1, $3, $4, 'Step Index', 'buy', 0.1, 8198.0, 8200.0, 2.0, 0, 0, 'test_all_1'),
         ($2, $3, $4, 'Step Index', 'sell', 0.1, 8198.0, 8200.1, -2.1, 0, 0, 'test_all_2')`,
        [baseTicket + 4, baseTicket + 5, demo.id, regularUser.id]
      );

      const allRes = await engine.bulkCloseTerminalPositions({
        userId: regularUser.id,
        accountId: demo.id,
        scope: 'all',
      });
      assert.equal(allRes.closedCount, 2, 'Expected all 2 remaining positions closed');
      assert.equal(allRes.overview.positions.length, 0, 'All positions must be closed after scope=all');
      assert.ok(Number.isFinite(allRes.overview.account.balance) && allRes.overview.account.balance !== balanceBefore);

      const dealsCount = await db.queryOne<{ c: number }>(
        `SELECT COUNT(*)::int AS c FROM terminal_history_deals WHERE account_id = $1`,
        [demo.id]
      );
      assert.ok((dealsCount?.c || 0) >= 5, 'Expected >=5 closed history deals');
      derivFeed.shutdown();
    });

    console.log(`\nALL TURN 3 CHECKS PASSED (${passed}/${passed})`);
  } finally {
    if (server) server.close();
    if (dbMod && createdUserIds.length > 0) {
      try {
        await dbMod.execute('DELETE FROM admin_sessions WHERE admin_user_id = ANY($1::int[])', [createdUserIds]);
        await dbMod.execute('DELETE FROM administrators WHERE user_id = ANY($1::int[])', [createdUserIds]);
        await dbMod.execute('DELETE FROM terminal_history_deals WHERE user_id = ANY($1::int[])', [createdUserIds]);
        await dbMod.execute('DELETE FROM terminal_positions WHERE user_id = ANY($1::int[])', [createdUserIds]);
        await dbMod.execute('DELETE FROM terminal_accounts WHERE user_id = ANY($1::int[])', [createdUserIds]);
        await dbMod.execute('DELETE FROM users WHERE id = ANY($1::int[])', [createdUserIds]);
      } catch {
        // ignore cleanup error
      }
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Turn 3 verification failed:', err);
  process.exit(1);
});
