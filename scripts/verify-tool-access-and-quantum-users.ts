import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { ensureDatabaseSchema, execute, queryOne } from '../server/db.ts';
import { hashPasswordArgon2id } from '../server/password-hash.ts';
import { createAdminSessionRecord } from '../server/rbac-device.ts';
import {
  signAdminSessionToken,
  ADMIN_SESSION_COOKIE,
  QUANTUM_SESSION_COOKIE,
} from '../server/middleware/auth.ts';
import authRoutes from '../server/routes/auth.ts';
import adminRoutes from '../server/routes/admin.ts';
import adminQuantumRoutes from '../server/routes/admin-quantum.ts';
import quantumRoutes from '../server/routes/quantum.ts';
import terminalRoutes from '../server/routes/terminal.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}`, err);
  }
}

async function reqJson(
  baseUrl: string,
  path: string,
  opts: { method?: string; body?: any; cookie?: string; headers?: Record<string, string> } = {}
): Promise<{ status: number; json: any; setCookies: string[] }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers: {
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      Origin: baseUrl,
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  const setCookies = typeof (res.headers as any).getSetCookie === 'function'
    ? (res.headers as any).getSetCookie()
    : res.headers.get('set-cookie')
      ? [res.headers.get('set-cookie') as string]
      : [];
  return { status: res.status, json, setCookies };
}

function cookiePairFromSetCookies(setCookies: string[], prefix: string): string {
  for (const c of setCookies) {
    const pair = c.split(';')[0].trim();
    if (pair.startsWith(`${prefix}=`)) return pair;
  }
  return '';
}

async function main() {
  if (!process.env.PGLITE_DATA_DIR) {
    throw new Error('PGLITE_DATA_DIR must be set to an isolated temp directory.');
  }

  await ensureDatabaseSchema();

  const app = express();
  app.use(express.json());
  app.use('/api', authRoutes);
  app.use('/api', adminRoutes);
  app.use('/api', adminQuantumRoutes);
  app.use('/api', quantumRoutes);
  app.use('/api', terminalRoutes);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const pw = 'StrongPass!123';
    const hash = await hashPasswordArgon2id(pw);

    // Seed an Owner (Super Admin) and an existing legacy TradeDeriv user
    const ownerRow = await queryOne<{ id: number }>(
      `INSERT INTO users (email, password_hash, full_name, role, status, email_verified)
       VALUES ('owner-toolcheck@example.com', $1, 'Owner Check', 'owner', 'active', TRUE)
       ON CONFLICT (email) DO UPDATE SET role = 'owner', status = 'active'
       RETURNING id`,
      [hash]
    );
    const ownerId = Number(ownerRow!.id);
    const jti = await createAdminSessionRecord({
      adminUserId: ownerId,
      deviceId: null,
      ipAddress: '127.0.0.1',
      userAgent: 'verify-tool-access',
    });
    const ownerToken = signAdminSessionToken({
      id: ownerId,
      email: 'owner-toolcheck@example.com',
      role: 'owner',
      jti,
    });
    const ownerCookie = `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(ownerToken)}`;

    const legacyUser = await queryOne<any>(
      `INSERT INTO users (email, password_hash, full_name, role, status, email_verified)
       VALUES ('legacy-trader@example.com', $1, 'Legacy Trader', 'user', 'active', TRUE)
       ON CONFLICT (email) DO UPDATE SET status = 'active'
       RETURNING id, access_tradederiv, access_quantum, access_metat5, user_origin`,
      [hash]
    );

    await test('Legacy user defaults to all 3 tools enabled and tradederiv origin', async () => {
      assert.equal(legacyUser.access_tradederiv, true);
      assert.equal(legacyUser.access_quantum, true);
      assert.equal(legacyUser.access_metat5, true);
      assert.equal(legacyUser.user_origin, 'tradederiv');
    });

    await test('Unauthenticated callers rejected on Quantum Users CRUD & tool-access', async () => {
      const r1 = await reqJson(baseUrl, '/api/admin/quantum/users');
      assert.equal(r1.status, 401);
      const r2 = await reqJson(baseUrl, `/api/admin/users/${legacyUser.id}/tool-access`, {
        method: 'PATCH',
        body: { access_quantum: false },
      });
      assert.equal(r2.status, 401);
    });

    let qUserId = 0;
    let qSessionCookie = '';

    await test('Super Admin creates Quantum-only user separated from main TradeDeriv list', async () => {
      const createRes = await reqJson(baseUrl, '/api/admin/quantum/users', {
        method: 'POST',
        cookie: ownerCookie,
        body: {
          full_name: 'Quantum Operator One',
          email: 'qa-only-user@example.com',
          password: pw,
          quantum_fee_paid: 20,
          quantum_status: 'active',
        },
      });
      assert.equal(createRes.status, 201, JSON.stringify(createRes.json));
      assert.equal(createRes.json.user.user_origin, 'quantum');
      assert.equal(createRes.json.user.access_tradederiv, false);
      assert.equal(createRes.json.user.access_quantum, true);
      assert.equal(createRes.json.user.access_metat5, false);
      qUserId = Number(createRes.json.user.id);

      // Appears in Quantum Users list
      const qList = await reqJson(baseUrl, '/api/admin/quantum/users?scope=quantum_only', {
        cookie: ownerCookie,
      });
      assert.equal(qList.status, 200);
      assert.ok(qList.json.users.some((u: any) => u.id === qUserId));

      // Does NOT appear in main TradeDeriv overview or default /admin/users
      const overview = await reqJson(baseUrl, '/api/admin/overview', { cookie: ownerCookie });
      assert.equal(overview.status, 200);
      assert.ok(!overview.json.users.some((u: any) => u.id === qUserId));

      const mainUsers = await reqJson(baseUrl, '/api/admin/users', { cookie: ownerCookie });
      assert.equal(mainUsers.status, 200);
      assert.ok(!mainUsers.json.users.some((u: any) => u.id === qUserId));

      // Appears when explicitly requesting origin=all
      const allUsers = await reqJson(baseUrl, '/api/admin/users?origin=all', { cookie: ownerCookie });
      assert.equal(allUsers.status, 200);
      assert.ok(allUsers.json.users.some((u: any) => u.id === qUserId));
    });

    await test('Quantum-only user can log in to Quantum, blocked from Main TradeDeriv & METAT5', async () => {
      const qaLogin = await reqJson(baseUrl, '/api/quantum/auth/login', {
        method: 'POST',
        body: { email: 'qa-only-user@example.com', password: pw },
      });
      assert.equal(qaLogin.status, 200, JSON.stringify(qaLogin.json));
      qSessionCookie = cookiePairFromSetCookies(qaLogin.setCookies, QUANTUM_SESSION_COOKIE);
      assert.ok(qSessionCookie, `Expected ${QUANTUM_SESSION_COOKIE} cookie`);

      const tdLogin = await reqJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'qa-only-user@example.com', password: pw },
      });
      assert.equal(tdLogin.status, 403, JSON.stringify(tdLogin.json));
      assert.equal(tdLogin.json.code, 'TRADEDERIV_ACCESS_DISABLED');

      const mt5Login = await reqJson(baseUrl, '/api/terminal/auth/login', {
        method: 'POST',
        body: { email: 'qa-only-user@example.com', password: pw },
      });
      assert.equal(mt5Login.status, 403, JSON.stringify(mt5Login.json));
      assert.equal(mt5Login.json.code, 'METAT5_ACCESS_DISABLED');
    });

    await test('PATCH /admin/users/:id/tool-access independently toggles all 3 tools and revokes sessions', async () => {
      // Enable Main TradeDeriv + METAT5, disable Quantum
      const patchRes = await reqJson(baseUrl, `/api/admin/users/${qUserId}/tool-access`, {
        method: 'PATCH',
        cookie: ownerCookie,
        body: { access_tradederiv: true, access_metat5: true, access_quantum: false },
      });
      assert.equal(patchRes.status, 200, JSON.stringify(patchRes.json));

      // Main TradeDeriv now works
      const tdLogin = await reqJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'qa-only-user@example.com', password: pw },
      });
      assert.equal(tdLogin.status, 200, JSON.stringify(tdLogin.json));

      // METAT5 now works
      const mt5Login = await reqJson(baseUrl, '/api/terminal/auth/login', {
        method: 'POST',
        body: { email: 'qa-only-user@example.com', password: pw },
      });
      assert.equal(mt5Login.status, 200, JSON.stringify(mt5Login.json));

      // Quantum login now blocked
      const qaLogin = await reqJson(baseUrl, '/api/quantum/auth/login', {
        method: 'POST',
        body: { email: 'qa-only-user@example.com', password: pw },
      });
      assert.equal(qaLogin.status, 403, JSON.stringify(qaLogin.json));
      assert.equal(qaLogin.json.code, 'QUANTUM_ACCESS_DISABLED');

      // Existing Quantum session cookie immediately blocked
      const qaMe = await reqJson(baseUrl, '/api/quantum/auth/me', {
        cookie: qSessionCookie,
      });
      assert.ok(qaMe.status === 401 || qaMe.status === 403, `Expected 401/403, got ${qaMe.status}`);
    });

    await test('Owner account cannot be locked out or deleted', async () => {
      const patchOwner = await reqJson(baseUrl, `/api/admin/users/${ownerId}/tool-access`, {
        method: 'PATCH',
        cookie: ownerCookie,
        body: { access_quantum: false },
      });
      assert.equal(patchOwner.status, 400);

      const delOwner = await reqJson(baseUrl, `/api/admin/quantum/users/${ownerId}`, {
        method: 'DELETE',
        cookie: ownerCookie,
      });
      assert.ok(delOwner.status === 400 || delOwner.status === 403);
    });

    await test('Edit and delete Quantum user via /api/admin/quantum/users/:id', async () => {
      const editRes = await reqJson(baseUrl, `/api/admin/quantum/users/${qUserId}`, {
        method: 'PATCH',
        cookie: ownerCookie,
        body: { full_name: 'Quantum Operator Updated', access_quantum: true, access_metat5: false },
      });
      assert.equal(editRes.status, 200, JSON.stringify(editRes.json));
      assert.equal(editRes.json.user.full_name, 'Quantum Operator Updated');
      assert.equal(editRes.json.user.access_quantum, true);
      assert.equal(editRes.json.user.access_metat5, false);

      const delRes = await reqJson(baseUrl, `/api/admin/quantum/users/${qUserId}`, {
        method: 'DELETE',
        cookie: ownerCookie,
      });
      assert.equal(delRes.status, 200, JSON.stringify(delRes.json));

      const after = await queryOne('SELECT id FROM users WHERE id = $1', [qUserId]);
      assert.equal(after, null);
    });

    await test('Legacy user retains full access across main TradeDeriv', async () => {
      const tdLogin = await reqJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'legacy-trader@example.com', password: pw },
      });
      assert.equal(tdLogin.status, 200);
      assert.equal(tdLogin.json.user.access_tradederiv, true);
      assert.equal(tdLogin.json.user.access_quantum, true);
      assert.equal(tdLogin.json.user.access_metat5, true);
    });

    // Ensure clean state
    await execute(`DELETE FROM users WHERE email IN ('legacy-trader@example.com', 'owner-toolcheck@example.com')`).catch(() => {});
  } finally {
    server.close();
  }

  console.log(`\nTool Access & Quantum Users Verification: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
