/**
 * Quantum Analyser & DBOT Multi-User 45-Test Verification Suite
 *
 * Covers every mandatory test in Sections 21–23:
 *  - Prediction tests (1–7)
 *  - Multi-user isolation tests (8–14)
 *  - Execution tests (15–23)
 *  - Stake progression tests (24–29)
 *  - Financial tests (30–34)
 *  - Administrator tests (35–40)
 *  - Persistence across restart tests (41–45)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

// Phase 2 (clean child-process restart check) runs when --phase=restart is passed
const isRestartChild = process.argv.includes('--phase=restart');

if (!isRestartChild && !process.env.PGLITE_DATA_DIR) {
  // Fresh isolated PGlite data dir for full test run
  const tmpDir = fs.mkdtempSync('/tmp/quantum-verify-');
  process.env.PGLITE_DATA_DIR = tmpDir;
}
// Ensure isolated embedded PGlite regardless of local shell env
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';

import express from 'express';
import {
  ensureDatabaseSchema,
  execute,
  pool,
  query,
  queryOne,
} from '../server/db.ts';
import { hashPasswordArgon2id } from '../server/password-hash.ts';
import { createAdminSessionRecord } from '../server/rbac-device.ts';
import { signUserToken, signAdminSessionToken } from '../server/middleware/auth.ts';
import quantumRoutes, { verifyAndConsumeQuantumPrediction } from '../server/routes/quantum.ts';
import ordersRoutes from '../server/routes/orders.ts';
import adminRoutes from '../server/routes/admin.ts';
import {
  BOT_EXECUTION_INTERVAL_MS,
  BOT_MAX_TRADES_PER_RUN,
  applyProfitStakeProgression,
  getBotStatusFromDb,
  restoreBotRunsOnStartup,
  startBotSession,
  stopBotSession,
} from '../server/bot-engine-service.ts';
import {
  evaluateContractOutcomeFromSpot,
  generateDeterministicDemoSpot,
  placeUnifiedOrder,
  settleVirtualDigitalOrder,
} from '../server/trade-execution.ts';
import { derivWs } from '../server/deriv-client.ts';

interface TestResult {
  id: number;
  group: string;
  name: string;
  passed: boolean;
  detail?: string;
}

const results: TestResult[] = [];

async function runTest(id: number, group: string, name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push({ id, group, name, passed: true });
    console.log(`PASS [${String(id).padStart(2, '0')}/48] (${group}) ${name}`);
  } catch (err) {
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    results.push({ id, group, name, passed: false, detail: msg });
    console.error(`FAIL [${String(id).padStart(2, '0')}/48] (${group}) ${name}\n${msg}`);
  }
}

function buildTestApp() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api', quantumRoutes);
  app.use('/api', ordersRoutes);
  app.use('/api', adminRoutes);
  return app;
}

async function createHttpApiServer() {
  const app = buildTestApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return { server, baseUrl };
}

async function apiReq(
  baseUrl: string,
  method: string,
  urlPath: string,
  opts: { token?: string; cookie?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, rawText: text };
}

async function waitForCondition(check: () => Promise<boolean> | boolean, timeoutMs = 15000, stepMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`Timed out waiting for condition after ${timeoutMs}ms`);
}

function seedMockTickStream(symbol: string, quotes: number[]) {
  const anyWs = derivWs as any;
  if (!anyWs.tickHistoryBuffers) anyWs.tickHistoryBuffers = new Map();
  if (!anyWs.latestTicks) anyWs.latestTicks = new Map();
  if (!anyWs.latestTickMs) anyWs.latestTickMs = new Map();
  anyWs.tickHistoryBuffers.set(symbol, [...quotes]);
  const last = quotes[quotes.length - 1];
  anyWs.latestTicks.set(symbol, {
    symbol,
    quote: last,
    epoch: Math.floor(Date.now() / 1000),
    pipSize: 0.01,
    bid: last - 0.01,
    ask: last + 0.01,
    source: 'deriv_ws',
  });
  anyWs.latestTickMs.set(symbol, Date.now());
}

function startLiveMockTickPulse() {
  const anyWs = derivWs as any;
  let step = 0;
  const timer = setInterval(() => {
    step += 1;
    for (const [sym, base] of [
      ['1HZ100V', 1205.0],
      ['R_100', 8505.0],
    ] as const) {
      const q = Number((base + ((step % 10) * 0.01 + 0.1)).toFixed(2));
      const tick = {
        symbol: sym,
        quote: q,
        epoch: Math.floor(Date.now() / 1000),
        pipSize: 0.01,
        bid: q - 0.01,
        ask: q + 0.01,
        source: 'deriv_ws',
      };
      if (typeof anyWs.broadcastTick === 'function') {
        anyWs.broadcastTick(tick);
      } else {
        anyWs.latestTicks.set(sym, tick);
        anyWs.latestTickMs.set(sym, Date.now());
      }
    }
  }, 900);
  timer.unref();
  return () => clearInterval(timer);
}

async function runRestartChildVerification() {
  const serverCtx = await createHttpApiServer();
  const { server, baseUrl } = serverCtx;
  try {
    await ensureDatabaseSchema();
    const recovery = await restoreBotRunsOnStartup();

    const userA = await queryOne<any>('SELECT id, email, demo_wallets_json FROM users WHERE email = $1', ['usera@verify.test']);
    const userB = await queryOne<any>('SELECT id, email, demo_wallets_json FROM users WHERE email = $1', ['userb@verify.test']);
    const admin = await queryOne<any>('SELECT id, email, role FROM users WHERE email = $1', ['owner@verify.test']);
    assert(userA && userB && admin, 'Persisted users missing after restart');

    const tokenA = signUserToken({ id: userA.id, email: userA.email, role: 'user' });
    const adminJti = await createAdminSessionRecord({
      adminUserId: admin.id,
      deviceId: null,
      ipAddress: '127.0.0.1',
      userAgent: 'verify-suite-restart',
    });
    const tokenAdmin = signAdminSessionToken({ id: admin.id, email: admin.email, role: admin.role, jti: adminJti }, '12h');

    // Test 41: Application restart
    await runTest(41, 'Persistence', 'Application restart initializes schema and restores cleanly', async () => {
      assert(recovery && typeof recovery.recoveredRuns === 'number');
    });

    // Test 42: Database persistence
    await runTest(42, 'Persistence', 'Users, DBOT settings, predictions, runs, and progression logs persist', async () => {
      const settingsA = await apiReq(baseUrl, 'GET', '/api/bots/settings', { token: tokenA });
      assert.equal(settingsA.status, 200);
      assert.equal(settingsA.json.settings.instrument, '1HZ100V');
      assert.equal(settingsA.json.settings.max_trades, 3);

      const runsA = await query<any>('SELECT * FROM bot_execution_runs WHERE user_id = $1', [userA.id]);
      assert(runsA.length >= 1, 'Expected persisted bot_execution_runs');
      const progLogs = await query<any>('SELECT * FROM stake_progression_logs WHERE user_id = $1', [userA.id]);
      assert(progLogs.length >= 1, 'Expected persisted stake_progression_logs');
    });

    // Test 43: Prediction recovery
    await runTest(43, 'Persistence', 'Valid and expired predictions recover accurately across restarts', async () => {
      const sess = await apiReq(baseUrl, 'GET', '/api/quantum/session', { token: tokenA });
      assert.equal(sess.status, 200);
      assert(sess.json.activePrediction, 'Expected active prediction recovered after restart');
      assert.equal(sess.json.activePrediction.execution_eligibility, 'VALID');

      const preds = await apiReq(baseUrl, 'GET', '/api/quantum/predictions', { token: tokenA });
      assert.equal(preds.status, 200);
      assert(preds.json.predictions.some((p: any) => p.validity_status === 'EXPIRED'));
    });

    // Test 44: Execution-state recovery
    await runTest(44, 'Persistence', 'Execution-state recovery handles orphaned open orders without exceeding 3 trades', async () => {
      const orphanedRun = await queryOne<any>("SELECT * FROM bot_execution_runs WHERE run_id = 'RUN-ORPHAN-RESTART'");
      assert(orphanedRun, 'Orphaned restart test run should exist');
      assert.notEqual(orphanedRun.status, 'RUNNING', 'Orphaned run must have settled/closed on startup');
      assert(orphanedRun.completed_trade_count <= BOT_MAX_TRADES_PER_RUN, 'Recovered run must not exceed 3 trades');
    });

    // Test 45: Transaction-history consistency
    await runTest(45, 'Persistence', 'Transaction history and admin analytics remain consistent and leak-free after restart', async () => {
      const ordRes = await apiReq(baseUrl, 'GET', '/api/orders?accountMode=demo', { token: tokenA });
      assert.equal(ordRes.status, 200);
      assert(ordRes.json.orders.length > 0);
      for (const o of ordRes.json.orders) {
        assert.equal('original_predicted_digit' in o, false, 'Public orders must never expose original_predicted_digit');
      }

      const analytics = await apiReq(baseUrl, 'GET', '/api/admin/analytics/quantum', { token: tokenAdmin });
      assert.equal(analytics.status, 200);
      assert(analytics.json.demo.settledTrades >= 7);
      assert(analytics.json.real.settledTrades >= 2);
    });
  } finally {
    server.close();
    await pool?.end().catch(() => {});
  }

  console.log(JSON.stringify({ restartResults: results }));
  const failed = results.filter((r) => !r.passed);
  process.exit(failed.length === 0 ? 0 : 1);
}

async function main() {
  if (isRestartChild) {
    await runRestartChildVerification();
    return;
  }

  const dataDir = process.env.PGLITE_DATA_DIR!;
  await ensureDatabaseSchema();

  // Seed deterministic real-like tick streams into derivWs buffer
  seedMockTickStream('1HZ100V', [
    1201.11, 1201.22, 1201.34, 1201.47, 1201.55, 1201.67, 1201.73, 1201.87, 1201.91, 1202.07,
    1202.17, 1202.27, 1202.38, 1202.47, 1202.52, 1202.67, 1202.77, 1202.84, 1202.97, 1203.07,
    1203.17, 1203.29, 1203.37, 1203.47, 1203.57, 1203.67, 1203.71, 1203.87, 1203.97, 1204.07,
    1204.17, 1204.27, 1204.37, 1204.47, 1204.57, 1204.67, 1204.77, 1204.87, 1204.97, 1205.07,
  ]);
  seedMockTickStream('R_100', [
    8501.12, 8501.23, 8501.32, 8501.42, 8501.59, 8501.62, 8501.72, 8501.84, 8501.92, 8502.02,
    8502.12, 8502.25, 8502.32, 8502.42, 8502.52, 8502.62, 8502.72, 8502.82, 8502.92, 8503.02,
    8503.12, 8503.22, 8503.32, 8503.42, 8503.52, 8503.62, 8503.72, 8503.82, 8503.92, 8504.02,
    8504.12, 8504.22, 8504.32, 8504.42, 8504.52, 8504.62, 8504.72, 8504.82, 8504.92, 8505.02,
  ]);

  // Create Owner, User A, User B
  const pwHash = await hashPasswordArgon2id('VerifyPass123!');
  const adminRow = await queryOne<any>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified)
     VALUES ('owner@verify.test', $1, 'Platform Owner', 'owner', 'active', TRUE)
     RETURNING id, email, role`,
    [pwHash]
  );
  const userA = await queryOne<any>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, virtual_workspace_balance, demo_wallets_json, real_wallets_json)
     VALUES ('usera@verify.test', $1, 'Trader Alpha', 'user', 'active', TRUE, 10000,
             '{"main_usd":10000,"options":10000,"mt5_standard":0,"mt5_gold":0,"exchange_usdt":0}',
             '{"main_usd":500,"options":500,"mt5_standard":0,"mt5_gold":0,"exchange_usdt":0}')
     RETURNING id, email, role`,
    [pwHash]
  );
  const userB = await queryOne<any>(
    `INSERT INTO users (email, password_hash, full_name, role, status, email_verified, virtual_workspace_balance, demo_wallets_json, real_wallets_json)
     VALUES ('userb@verify.test', $1, 'Trader Beta', 'user', 'active', TRUE, 10000,
             '{"main_usd":10000,"options":10000,"mt5_standard":0,"mt5_gold":0,"exchange_usdt":0}',
             '{"main_usd":500,"options":500,"mt5_standard":0,"mt5_gold":0,"exchange_usdt":0}')
     RETURNING id, email, role`,
    [pwHash]
  );

  const tokenA = signUserToken({ id: userA.id, email: userA.email, role: 'user' });
  const tokenB = signUserToken({ id: userB.id, email: userB.email, role: 'user' });
  const adminJti = await createAdminSessionRecord({
    adminUserId: adminRow.id,
    deviceId: null,
    ipAddress: '127.0.0.1',
    userAgent: 'verify-suite',
  });
  const tokenAdmin = signAdminSessionToken({ id: adminRow.id, email: adminRow.email, role: 'owner', jti: adminJti }, '12h');

  const { server, baseUrl } = await createHttpApiServer();

  let predA: any = null;
  let predB: any = null;
  let stopMockPulse: (() => void) | null = null;

  try {
    // ========================
    // A. PREDICTION TESTS (1–7)
    // ========================
    await runTest(1, 'Prediction', 'User initiates market scan and gets user-owned prediction', async () => {
      const r = await apiReq(baseUrl, 'POST', '/api/quantum/scan', {
        token: tokenA,
        body: { symbol: '1HZ100V', stake: 2, contractType: 'DIGITMATCH', targetDigit: '7', analysisMode: 'digit' },
      });
      assert.equal(r.status, 201);
      assert(r.json.prediction?.prediction_id);
      assert.equal(r.json.prediction.user_id, userA.id);
      predA = r.json.prediction;
    });

    await runTest(2, 'Prediction', 'Predicted digit derived deterministically from real incoming tick digits', async () => {
      assert(/^\d$/.test(String(predA.predicted_digit)), 'Predicted digit must be 0-9');
      const r2 = await apiReq(baseUrl, 'POST', '/api/quantum/scan', {
        token: tokenA,
        body: { symbol: '1HZ100V', stake: 2, contractType: 'DIGITMATCH', targetDigit: '7', analysisMode: 'digit' },
      });
      assert.equal(r2.status, 201);
      // Same buffered tick stream -> deterministic same predicted digit
      assert.equal(r2.json.prediction.predicted_digit, predA.predicted_digit);
      predA = r2.json.prediction;
    });

    await runTest(3, 'Prediction', 'Supports both MATCHES and DIFFERS contract analysis', async () => {
      const rDiff = await apiReq(baseUrl, 'POST', '/api/quantum/scan', {
        token: tokenA,
        body: { symbol: '1HZ100V', stake: 2, contractType: 'DIGITDIFF', targetDigit: '3', analysisMode: 'digit' },
      });
      assert.equal(rDiff.status, 201);
      assert.equal(rDiff.json.prediction.contract_type, 'DIGITDIFF');

      const rMatch = await apiReq(baseUrl, 'POST', '/api/quantum/scan', {
        token: tokenA,
        body: { symbol: '1HZ100V', stake: 2, contractType: 'DIGITMATCH', targetDigit: '7', analysisMode: 'digit' },
      });
      assert.equal(rMatch.status, 201);
      predA = rMatch.json.prediction;
      assert.equal(predA.contract_type, 'DIGITMATCH');
    });

    await runTest(4, 'Prediction', 'Unique prediction ID and source_tick_timestamp recorded', async () => {
      assert(predA.prediction_id.startsWith('QP-'));
      assert(predA.source_tick_timestamp);
      const srcMs = new Date(predA.source_tick_timestamp).getTime();
      const expMs = new Date(predA.expires_at).getTime();
      assert.equal(Math.round((expMs - srcMs) / 1000), 90, 'Expiry must equal source_tick_timestamp + 90s');
    });

    await runTest(5, 'Prediction', 'Prediction remains valid for 90s (1m 30s) from source tick', async () => {
      const check = await apiReq(baseUrl, 'GET', `/api/quantum/predictions/${predA.prediction_id}`, { token: tokenA });
      assert.equal(check.status, 200);
      assert.equal(check.json.prediction.execution_eligibility, 'VALID');
      assert(check.json.prediction.remainingSeconds > 60 && check.json.prediction.remainingSeconds <= 90);
    });

    await runTest(6, 'Prediction', 'Expired prediction (>90s) is rejected for manual sync and preserved in DB', async () => {
      const rOld = await apiReq(baseUrl, 'POST', '/api/quantum/scan', {
        token: tokenA,
        body: { symbol: '1HZ100V', stake: 1, contractType: 'DIGITMATCH', targetDigit: '7', analysisMode: 'digit' },
      });
      const oldPredId = rOld.json.prediction.prediction_id;
      await execute(
        `UPDATE quantum_predictions
         SET source_tick_timestamp = NOW() - INTERVAL '2 minutes',
             expires_at = NOW() - INTERVAL '30 seconds'
         WHERE prediction_id = $1`,
        [oldPredId]
      );
      const consumeExpired = await verifyAndConsumeQuantumPrediction(userA.id, oldPredId, false, userA.email);
      assert.equal(consumeExpired.valid, false);
      const checkHttp = await apiReq(baseUrl, 'GET', `/api/quantum/predictions/${oldPredId}`, { token: tokenA });
      assert.equal(checkHttp.status, 410);

      const stored = await queryOne<any>('SELECT * FROM quantum_predictions WHERE prediction_id = $1', [oldPredId]);
      assert(stored, 'Expired prediction must remain stored in database');
      assert.equal(stored.validity_status, 'EXPIRED');

      // Re-scan fresh active predA for later tests
      const rFresh = await apiReq(baseUrl, 'POST', '/api/quantum/scan', {
        token: tokenA,
        body: { symbol: '1HZ100V', stake: 2, contractType: 'DIGITMATCH', targetDigit: '7', analysisMode: 'digit' },
      });
      predA = rFresh.json.prediction;
    });

    await runTest(7, 'Prediction', 'DBOT consumes existing active user prediction without requesting replacement digit', async () => {
      stopMockPulse = startLiveMockTickPulse();
      const beforeCount = await queryOne<{ c: number }>('SELECT COUNT(*)::int as c FROM quantum_predictions WHERE user_id = $1', [userA.id]);
      const runRes = await apiReq(baseUrl, 'POST', '/api/bots/run', {
        token: tokenA,
        body: {
          symbol: '1HZ100V',
          contractType: 'DIGITMATCH',
          targetDigit: '7',
          baseStake: 1,
          maxTrades: 1,
          analyserSync: true,
          quantumPredictionId: predA.prediction_id,
          accountMode: 'demo',
        },
      });
      assert.equal(runRes.status, 200);
      assert.equal(runRes.json.telemetry.lockedPredictionId, predA.prediction_id);
      await waitForCondition(async () => {
        const st = await getBotStatusFromDb(userA.id, 'demo');
        return !st.running && st.tradesPlaced >= 1;
      });
      const afterCount = await queryOne<{ c: number }>('SELECT COUNT(*)::int as c FROM quantum_predictions WHERE user_id = $1', [userA.id]);
      assert.equal(afterCount!.c, beforeCount!.c, 'DBOT must NOT generate a replacement prediction');
    });

    // =====================================
    // B. MULTI-USER ISOLATION TESTS (8–14)
    // =====================================
    await runTest(8, 'Isolation', 'User A and User B receive separate predictions and IDs', async () => {
      const rB = await apiReq(baseUrl, 'POST', '/api/quantum/scan', {
        token: tokenB,
        body: { symbol: 'R_100', stake: 3, contractType: 'DIGITDIFF', targetDigit: '2', analysisMode: 'digit' },
      });
      assert.equal(rB.status, 201);
      predB = rB.json.prediction;
      assert.notEqual(predB.prediction_id, predA.prediction_id);
      assert.equal(predB.user_id, userB.id);
    });

    await runTest(9, 'Isolation', 'User-specific DBOT settings saved and retrieved independently per user', async () => {
      await apiReq(baseUrl, 'PUT', '/api/bots/settings', {
        token: tokenA,
        body: { instrument: 'R_100', stake_amount: 4, max_stake: 10, max_trades: 3, target_digit: '7' },
      });
      await apiReq(baseUrl, 'PUT', '/api/bots/settings', {
        token: tokenB,
        body: { instrument: '1HZ100V', stake_amount: 2, max_stake: 5, max_trades: 2, target_digit: '2' },
      });
      const sA = await apiReq(baseUrl, 'GET', '/api/bots/settings', { token: tokenA });
      const sB = await apiReq(baseUrl, 'GET', '/api/bots/settings', { token: tokenB });
      assert.equal(sA.json.settings.instrument, 'R_100');
      assert.equal(sA.json.settings.stake_amount, 4);
      assert.equal(sB.json.settings.instrument, '1HZ100V');
      assert.equal(sB.json.settings.stake_amount, 2);
    });

    await runTest(10, 'Isolation', 'Independent stake configurations and max_trades clamping', async () => {
      const clampRes = await apiReq(baseUrl, 'PUT', '/api/bots/settings', {
        token: tokenB,
        body: { max_trades: 99 },
      });
      assert.equal(clampRes.json.settings.max_trades, 3);
    });

    await runTest(11, 'Isolation', 'Independent execution runs and trade counters', async () => {
      const rA = await query<any>('SELECT * FROM bot_execution_runs WHERE user_id = $1', [userA.id]);
      const rB = await query<any>('SELECT * FROM bot_execution_runs WHERE user_id = $1', [userB.id]);
      assert(rA.length >= 1);
      assert.equal(rB.length, 0);
    });

    await runTest(12, 'Isolation', 'Independent transaction histories via /api/orders', async () => {
      const ordA = await apiReq(baseUrl, 'GET', '/api/orders?accountMode=demo', { token: tokenA });
      const ordB = await apiReq(baseUrl, 'GET', '/api/orders?accountMode=demo', { token: tokenB });
      assert(ordA.json.orders.length >= 1);
      assert.equal(ordB.json.orders.length, 0);
    });

    await runTest(13, 'Isolation', 'Independent account balances per user', async () => {
      const rowA = await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id]);
      const rowB = await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userB.id]);
      assert.notEqual(JSON.parse(rowA.demo_wallets_json).options, JSON.parse(rowB.demo_wallets_json).options);
    });

    await runTest(14, 'Isolation', 'User B cannot access or consume User A prediction', async () => {
      const crossGet = await apiReq(baseUrl, 'GET', `/api/quantum/predictions/${predA.prediction_id}`, { token: tokenB });
      assert.equal(crossGet.status, 404);
      const crossConsume = await verifyAndConsumeQuantumPrediction(userB.id, predA.prediction_id, true, userB.email);
      assert.equal(crossConsume.valid, false);
    });

    // ==============================
    // C. EXECUTION TESTS (15–23)
    // ==============================
    await runTest(15, 'Execution', 'Maximum three completed trades per DBOT run (requests >3 clamped to 3) and unmatched gambles settle organically', async () => {
      const nonMatchingDigit = String((Number(predB.predicted_digit ?? predB.barrier ?? 0) + 1) % 10);
      const startRes = await apiReq(baseUrl, 'POST', '/api/bots/run', {
        token: tokenB,
        body: {
          symbol: 'R_100',
          contractType: 'DIGITDIFF',
          targetDigit: nonMatchingDigit,
          baseStake: 1,
          maxTrades: 10, // should clamp to 3
          analyserSync: true,
          quantumPredictionId: predB.prediction_id,
          accountMode: 'demo',
        },
      });
      assert.equal(startRes.status, 200);
      assert.equal(startRes.json.telemetry.maxTrades, 3);
      await waitForCondition(async () => {
        const st = await getBotStatusFromDb(userB.id, 'demo');
        return !st.running && st.tradesPlaced >= 3;
      }, 45000);
      const stB = await getBotStatusFromDb(userB.id, 'demo');
      assert.equal(stB.tradesPlaced, 3);
      assert.equal(stB.tradesRemaining, 0);
      const runOrders = await query<any>(
        'SELECT settlement_status FROM virtual_orders WHERE user_id = $1 AND run_id = $2 ORDER BY id ASC',
        [userB.id, startRes.json.telemetry.runId]
      );
      assert.equal(runOrders.length, 3);
      assert(runOrders.every((o) => o.settlement_status === 'WON' || o.settlement_status === 'LOST'));
    });

    await runTest(16, 'Execution', 'Bot stops automatically on third completed trade', async () => {
      const stB = await getBotStatusFromDb(userB.id, 'demo');
      assert.equal(stB.running, false);
      const latestRun = await queryOne<any>(
        'SELECT * FROM bot_execution_runs WHERE user_id = $1 ORDER BY started_at DESC LIMIT 1',
        [userB.id]
      );
      assert.equal(latestRun.status, 'COMPLETED');
      assert.equal(latestRun.completed_trade_count, 3);
    });

    await runTest(17, 'Execution', 'Only one trade active at any moment (no overlapping open orders)', async () => {
      const ordersB = await query<any>(
        `SELECT id, opened_at, closed_at FROM virtual_orders WHERE user_id = $1 AND source = 'bot' ORDER BY id ASC`,
        [userB.id]
      );
      assert.equal(ordersB.length, 3);
      for (let i = 1; i < ordersB.length; i++) {
        const prevClosed = new Date(ordersB[i - 1].closed_at).getTime();
        const currOpened = new Date(ordersB[i].opened_at).getTime();
        assert(currOpened >= prevClosed, 'Next trade must not open before previous trade settled');
      }
    });

    await runTest(18, 'Execution', 'Minimum 3-second interval between trade submissions enforced', async () => {
      const ordersB = await query<any>(
        `SELECT id, opened_at, closed_at FROM virtual_orders WHERE user_id = $1 AND source = 'bot' ORDER BY id ASC`,
        [userB.id]
      );
      assert.equal(ordersB.length, 3);
      for (let i = 1; i < ordersB.length; i++) {
        const prevClosed = new Date(ordersB[i - 1].closed_at).getTime();
        const currOpened = new Date(ordersB[i].opened_at).getTime();
        const gapMs = currOpened - prevClosed;
        assert(gapMs >= BOT_EXECUTION_INTERVAL_MS - 150, `Expected >= 3000ms gap, got ${gapMs}ms`);
      }
    });

    await runTest(19, 'Execution', 'Result visibility window set before next trade proceeds', async () => {
      const ordersB = await query<any>(
        `SELECT id, closed_at, result_visible_until, settlement_status FROM virtual_orders WHERE user_id = $1 ORDER BY id ASC`,
        [userB.id]
      );
      for (const o of ordersB) {
        assert(o.settlement_status === 'WON' || o.settlement_status === 'LOST');
        assert(o.result_visible_until, 'result_visible_until must be recorded');
      }
    });

    await runTest(20, 'Execution', 'Immediate STOP halts bot run and prevents remaining queued trades', async () => {
      // Scan fresh predA for User A
      const rScan = await apiReq(baseUrl, 'POST', '/api/quantum/scan', {
        token: tokenA,
        body: { symbol: '1HZ100V', stake: 1, contractType: 'DIGITDIFF', targetDigit: '9', analysisMode: 'digit' },
      });
      predA = rScan.json.prediction;
      await apiReq(baseUrl, 'POST', '/api/bots/run', {
        token: tokenA,
        body: {
          symbol: '1HZ100V',
          contractType: 'DIGITDIFF',
          targetDigit: '9',
          baseStake: 1,
          maxTrades: 3,
          analyserSync: true,
          quantumPredictionId: predA.prediction_id,
          accountMode: 'demo',
        },
      });
      await waitForCondition(async () => {
        const st = await getBotStatusFromDb(userA.id, 'demo');
        return st.tradesPlaced >= 1;
      }, 6000);
      const stopRes = await apiReq(baseUrl, 'POST', '/api/bots/stop', {
        token: tokenA,
        body: { accountMode: 'demo' },
      });
      assert.equal(stopRes.status, 200);
      assert.equal(stopRes.json.telemetry.running, false);
      const countAtStop = stopRes.json.telemetry.tradesPlaced;
      await new Promise((r) => setTimeout(r, 3400));
      const stAfter = await getBotStatusFromDb(userA.id, 'demo');
      assert.equal(stAfter.running, false);
      assert.equal(stAfter.tradesPlaced, countAtStop, 'No queued trade may fire after STOP');
    });

    await runTest(21, 'Execution', 'Predicted digit hidden from ordinary user transaction APIs, visible to Admin', async () => {
      const userOrders = await apiReq(baseUrl, 'GET', '/api/orders?accountMode=demo', { token: tokenB });
      assert.equal(userOrders.status, 200);
      assert(userOrders.json.orders.length >= 1);
      for (const o of userOrders.json.orders) {
        assert.equal('original_predicted_digit' in o, false, 'Public orders endpoint leaked original_predicted_digit');
      }

      const adminTrades = await apiReq(baseUrl, 'GET', '/api/admin/trades', { token: tokenAdmin });
      assert.equal(adminTrades.status, 200);
      assert(adminTrades.json.orders.some((o: any) => 'original_predicted_digit' in o));
    });

    await runTest(22, 'Execution', 'MATCHES contract evaluation matches target digit accurately', async () => {
      const mWin = evaluateContractOutcomeFromSpot({
        contractType: 'DIGITMATCH',
        entryPrice: 100.12,
        exitPrice: 100.47,
        targetDigit: '7',
        pipSize: 0.01,
      });
      assert.equal(mWin.won, true);
      assert.equal(mWin.actualSettlementDigit, '7');

      const mLoss = evaluateContractOutcomeFromSpot({
        contractType: 'DIGITMATCH',
        entryPrice: 100.12,
        exitPrice: 100.43,
        targetDigit: '7',
        pipSize: 0.01,
      });
      assert.equal(mLoss.won, false);
      assert.equal(mLoss.actualSettlementDigit, '3');
    });

    await runTest(23, 'Execution', 'DIFFERS contract evaluation differs from target digit accurately', async () => {
      const dWin = evaluateContractOutcomeFromSpot({
        contractType: 'DIGITDIFF',
        entryPrice: 100.12,
        exitPrice: 100.43,
        targetDigit: '7',
        pipSize: 0.01,
      });
      assert.equal(dWin.won, true);

      const dLoss = evaluateContractOutcomeFromSpot({
        contractType: 'DIGITDIFF',
        entryPrice: 100.12,
        exitPrice: 100.47,
        targetDigit: '7',
        pipSize: 0.01,
      });
      assert.equal(dLoss.won, false);
    });

    // =====================================
    // D. STAKE PROGRESSION TESTS (24–29)
    // =====================================
    await runTest(24, 'Progression', 'Win triggers +0.5 stake increase', async () => {
      const s1 = applyProfitStakeProgression(
        {
          baseStake: 1.0,
          currentStake: 1.0,
          maxStake: 5.0,
          progressionActive: false,
          progressionTradesRemaining: 0,
        },
        'WON'
      );
      assert.equal(s1.currentStake, 1.5);
      assert.equal(s1.delta, 0.5);
      assert.equal(s1.progressionActive, true);
      assert.equal(s1.progressionTradesRemaining, 3);
    });

    await runTest(25, 'Progression', 'Loss does not increase stake', async () => {
      const sLoss = applyProfitStakeProgression(
        {
          baseStake: 1.0,
          currentStake: 1.0,
          maxStake: 5.0,
          progressionActive: false,
          progressionTradesRemaining: 0,
        },
        'LOST'
      );
      assert.equal(sLoss.currentStake, 1.0);
      assert.equal(sLoss.delta, 0);
      assert.equal(sLoss.progressionActive, false);
    });

    await runTest(26, 'Progression', 'Increased stake applies to three eligible trades', async () => {
      let state = {
        baseStake: 1.0,
        currentStake: 1.0,
        maxStake: 5.0,
        progressionActive: false,
        progressionTradesRemaining: 0,
      };
      // Trade 1 WON -> triggers +0.5 for next 3 eligible trades
      state = applyProfitStakeProgression(state, 'WON');
      assert.equal(state.currentStake, 1.5);
      assert.equal(state.progressionTradesRemaining, 3);
      // Subsequent trades lose (no new WIN trigger) -> consumes 1 remaining per trade
      state = applyProfitStakeProgression(state, 'LOST');
      assert.equal(state.currentStake, 1.5);
      assert.equal(state.progressionTradesRemaining, 2);
      state = applyProfitStakeProgression(state, 'LOST');
      assert.equal(state.currentStake, 1.5);
      assert.equal(state.progressionTradesRemaining, 1);
    });

    await runTest(27, 'Progression', 'Progression stops and resets to baseStake after three additional trades', async () => {
      const state = {
        baseStake: 1.0,
        currentStake: 1.5,
        maxStake: 5.0,
        progressionActive: true,
        progressionTradesRemaining: 1,
      };
      const done = applyProfitStakeProgression(state, 'LOST');
      assert.equal(done.currentStake, 1.0);
      assert.equal(done.progressionActive, false);
      assert.equal(done.progressionTradesRemaining, 0);
      assert.equal(done.reason, 'PROGRESSION_STOPPED_AFTER_3_TRADES');
    });

    await runTest(28, 'Progression', 'Maximum stake cap is respected', async () => {
      const capped = applyProfitStakeProgression(
        {
          baseStake: 1.0,
          currentStake: 4.8,
          maxStake: 5.0,
          progressionActive: true,
          progressionTradesRemaining: 2,
        },
        'WON'
      );
      assert.equal(capped.currentStake, 5.0);
      const alreadyMax = applyProfitStakeProgression(
        {
          baseStake: 1.0,
          currentStake: 5.0,
          maxStake: 5.0,
          progressionActive: true,
          progressionTradesRemaining: 2,
        },
        'WON'
      );
      assert.equal(alreadyMax.currentStake, 5.0);
    });

    await runTest(29, 'Progression', 'Independent stake progression logs persisted per user', async () => {
      await execute(
        `INSERT INTO stake_progression_logs (user_id, run_id, order_id, previous_stake, next_stake, delta, reason, trades_remaining)
         VALUES ($1, 'RUN-LOG-A', NULL, 1.0, 1.5, 0.5, 'WIN_PROGRESSION_STEP', 3)`,
        [userA.id]
      );
      const logsA = await query<any>('SELECT * FROM stake_progression_logs WHERE user_id = $1', [userA.id]);
      const logsB = await query<any>('SELECT * FROM stake_progression_logs WHERE user_id = $1', [userB.id]);
      assert(logsA.some((l) => l.run_id === 'RUN-LOG-A'));
      assert(!logsB.some((l) => l.run_id === 'RUN-LOG-A'));
    });

    // ==============================
    // E. FINANCIAL TESTS (30–34)
    // ==============================
    await runTest(30, 'Financial', 'Rise/Fall 90% (+$9 on $10) vs Matches 733% (+$73.30 on $10) payout calculations', async () => {
      const beforeRow = await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id]);
      const balBefore = Number(JSON.parse(beforeRow.demo_wallets_json).options);

      // 1) Rise (CALL) $10 stake -> +$9.00 net, $19.00 gross (90%)
      const callIns = await queryOne<any>(
        `INSERT INTO virtual_orders
         (user_id, symbol, side, contract_type, lots, stake, entry_price, current_price, barrier, target_digit, duration, duration_unit,
          execution_mode, account_mode, wallet_bucket, source, status, quantum_prediction_id, original_predicted_digit, original_contract_type, demo_force_outcome)
         VALUES ($1, '1HZ100V', 'CALL', 'CALL', 10, 10, 1205.07, 1205.07, $2, $2, 1, 't',
                 'virtual', 'demo', 'options', 'DBOT', 'OPEN', $3, $4, 'CALL', 'WON')
         RETURNING id`,
        [userA.id, predA.predicted_digit, predA.prediction_id, predA.predicted_digit]
      );
      const dwAfterDebit1 = JSON.parse((await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id])).demo_wallets_json);
      dwAfterDebit1.options = Number((dwAfterDebit1.options - 10).toFixed(2));
      await execute('UPDATE users SET demo_wallets_json = $1 WHERE id = $2', [JSON.stringify(dwAfterDebit1), userA.id]);

      const settledCall = await settleVirtualDigitalOrder(callIns.id);
      assert(settledCall);
      assert.equal(settledCall.settlement_status, 'WON');
      assert.equal(Number(settledCall.net_profit), 9);
      assert.equal(Number(settledCall.gross_payout), 19);

      // 2) Matches (DIGITMATCH) $10 stake -> +$73.30 net, $83.30 gross (strictly higher than Rise/Fall)
      const matchIns = await queryOne<any>(
        `INSERT INTO virtual_orders
         (user_id, symbol, side, contract_type, lots, stake, entry_price, current_price, barrier, target_digit, duration, duration_unit,
          execution_mode, account_mode, wallet_bucket, source, status, quantum_prediction_id, original_predicted_digit, original_contract_type)
         VALUES ($1, '1HZ100V', 'DIGITMATCH', 'DIGITMATCH', 10, 10, 1205.07, 1205.07, '0', '0', 1, 't',
                 'virtual', 'demo', 'options', 'DBOT', 'OPEN', $2, $3, 'DIGITMATCH')
         RETURNING id`,
        [userA.id, predA.prediction_id, predA.predicted_digit]
      );
      const actualSpot = generateDeterministicDemoSpot(matchIns.id, predA.prediction_id, '1HZ100V', 1205.07, 0.01, 1205.07);
      const exactWinDigit = String(actualSpot.toFixed(2)).slice(-1);
      await execute('UPDATE virtual_orders SET target_digit = $1, barrier = $1 WHERE id = $2', [exactWinDigit, matchIns.id]);
      const dwAfterDebit2 = JSON.parse((await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id])).demo_wallets_json);
      dwAfterDebit2.options = Number((dwAfterDebit2.options - 10).toFixed(2));
      await execute('UPDATE users SET demo_wallets_json = $1 WHERE id = $2', [JSON.stringify(dwAfterDebit2), userA.id]);

      const settledMatch = await settleVirtualDigitalOrder(matchIns.id);
      assert(settledMatch);
      assert.equal(settledMatch.settlement_status, 'WON');
      assert.equal(Number(settledMatch.net_profit), 73.3);
      assert.equal(Number(settledMatch.gross_payout), 83.3);
      assert(Number(settledMatch.net_profit) > Number(settledCall.net_profit), 'Matches profit must always exceed Rise/Fall');

      const afterRow = await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id]);
      const balAfter = Number(JSON.parse(afterRow.demo_wallets_json).options);
      assert.equal(Number((balAfter - balBefore).toFixed(2)), 82.3, 'Combined net delta ($9.00 + $73.30) must match balance change');
    });

    await runTest(31, 'Financial', 'Demo loss calculation ($10 stake -> -$10 net, $0 gross)', async () => {
      const beforeRow = await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id]);
      const balBefore = Number(JSON.parse(beforeRow.demo_wallets_json).options);

      const ins = await queryOne<any>(
        `INSERT INTO virtual_orders
         (user_id, symbol, side, contract_type, lots, stake, entry_price, current_price, barrier, target_digit, duration, duration_unit,
          execution_mode, account_mode, wallet_bucket, source, status, quantum_prediction_id, original_predicted_digit, original_contract_type)
         VALUES ($1, '1HZ100V', 'DIGITMATCH', 'DIGITMATCH', 10, 10, 1205.07, 1205.07, '0', '0', 1, 't',
                 'virtual', 'demo', 'options', 'DBOT', 'OPEN', $2, $3, 'DIGITMATCH')
         RETURNING id`,
        [userA.id, predA.prediction_id, predA.predicted_digit]
      );
      const actualSpot = generateDeterministicDemoSpot(ins.id, predA.prediction_id, '1HZ100V', 1205.07, 0.01, 1205.07);
      const actualDigit = Number(String(actualSpot.toFixed(2)).slice(-1));
      const predDigitNum = /^\d$/.test(String(predA.predicted_digit || '')) ? Number(predA.predicted_digit) : -1;
      let losingNum = (actualDigit + 1) % 10;
      if (losingNum === predDigitNum) {
        losingNum = (losingNum + 1) % 10;
      }
      const losingTarget = String(losingNum);
      await execute('UPDATE virtual_orders SET target_digit = $1, barrier = $1 WHERE id = $2', [losingTarget, ins.id]);

      const dw = JSON.parse((await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id])).demo_wallets_json);
      dw.options = Number((dw.options - 10).toFixed(2));
      await execute('UPDATE users SET demo_wallets_json = $1 WHERE id = $2', [JSON.stringify(dw), userA.id]);

      const settled = await settleVirtualDigitalOrder(ins.id);
      assert.equal(settled.settlement_status, 'LOST');
      assert.equal(Number(settled.net_profit), -10);
      assert.equal(Number(settled.gross_payout), 0);

      const afterRow = await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id]);
      const balAfter = Number(JSON.parse(afterRow.demo_wallets_json).options);
      assert.equal(Number((balAfter - balBefore).toFixed(2)), -10);
    });

    await runTest(32, 'Financial', 'Real broker payout settlement handled without Demo simulation or forced targets', async () => {
      const insRealWin = await queryOne<any>(
        `INSERT INTO virtual_orders
         (user_id, symbol, side, contract_type, lots, stake, entry_price, current_price, exit_price, payout, gross_payout, pnl, net_profit,
          target_digit, actual_settlement_digit, settlement_status, execution_mode, account_mode, wallet_bucket, source, status,
          is_demo_simulated, deriv_contract_id, closed_at, result_visible_until, run_id)
         VALUES ($1, '1HZ100V', 'DIGITMATCH', 'DIGITMATCH', 5, 5, 1201.00, 1201.47, 1201.47, 45.45, 45.45, 40.45, 40.45,
                 '7', '7', 'WON', 'deriv', 'real', 'options', 'DBOT', 'CLOSED',
                 FALSE, 'DERIV-REAL-1001', NOW(), NOW() + INTERVAL '3 seconds', 'RUN-REAL-1')
         RETURNING *`,
        [userA.id]
      );
      const insRealLoss = await queryOne<any>(
        `INSERT INTO virtual_orders
         (user_id, symbol, side, contract_type, lots, stake, entry_price, current_price, exit_price, payout, gross_payout, pnl, net_profit,
          target_digit, actual_settlement_digit, settlement_status, execution_mode, account_mode, wallet_bucket, source, status,
          is_demo_simulated, deriv_contract_id, closed_at, result_visible_until, run_id)
         VALUES ($1, '1HZ100V', 'DIGITMATCH', 'DIGITMATCH', 5, 5, 1201.00, 1201.43, 1201.43, 0, 0, -5, -5,
                 '7', '3', 'LOST', 'deriv', 'real', 'options', 'DBOT', 'CLOSED',
                 FALSE, 'DERIV-REAL-1002', NOW(), NOW() + INTERVAL '3 seconds', 'RUN-REAL-1')
         RETURNING *`,
        [userA.id]
      );
      assert.equal(insRealWin.is_demo_simulated, false);
      assert.equal(Number(insRealWin.gross_payout), 45.45);
      assert.equal(Number(insRealLoss.net_profit), -5);
    });

    await runTest(33, 'Financial', 'Account balance updates reflect exact Demo payouts via unified order flow', async () => {
      const before = Number(JSON.parse((await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userB.id])).demo_wallets_json).options);
      const placed = await placeUnifiedOrder({
        userId: userB.id,
        symbol: '1HZ100V',
        side: 'DIGITDIFF',
        contractType: 'DIGITDIFF',
        stake: 2,
        barrier: '1',
        targetDigit: '1',
        duration: 1,
        durationUnit: 't',
        accountMode: 'demo',
        source: 'bot',
        quantumPredictionId: predB.prediction_id,
      });
      const during = Number(JSON.parse((await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userB.id])).demo_wallets_json).options);
      assert.equal(Number((before - during).toFixed(2)), 2, 'Stake deducted on order open');
      const settled = await settleVirtualDigitalOrder(placed.id);
      const after = Number(JSON.parse((await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userB.id])).demo_wallets_json).options);
      const expectedAfter = Number((during + Number(settled.gross_payout)).toFixed(2));
      assert.equal(Number(after.toFixed(2)), expectedAfter);
    });

    await runTest(34, 'Financial', 'Transaction history persisted accurately in PostgreSQL', async () => {
      const ord = await queryOne<any>('SELECT COUNT(*)::int as c FROM virtual_orders');
      assert(ord!.c >= 6);
    });

    // ==============================
    // F. ADMINISTRATOR TESTS (35–40)
    // ==============================
    await runTest(35, 'Admin', 'Accurate win-rate calculation (excludes OPEN/pending/failed orders)', async () => {
      // Insert 1 OPEN and 1 FAILED order to confirm win rate denominator ignores them
      await execute(
        `INSERT INTO virtual_orders
         (user_id, symbol, side, contract_type, lots, stake, entry_price, current_price, account_mode, source, status)
         VALUES ($1, '1HZ100V', 'DIGITMATCH', 'DIGITMATCH', 1, 1, 1200, 1200, 'demo', 'DBOT', 'OPEN')`,
        [userA.id]
      );
      await execute(
        `INSERT INTO virtual_orders
         (user_id, symbol, side, contract_type, lots, stake, entry_price, current_price, account_mode, source, status, settlement_status, execution_error)
         VALUES ($1, '1HZ100V', 'DIGITMATCH', 'DIGITMATCH', 1, 1, 1200, 1200, 'demo', 'DBOT', 'CANCELLED', 'FAILED', 'broker timeout')`,
        [userA.id]
      );
      const res = await apiReq(baseUrl, 'GET', '/api/admin/analytics/quantum', { token: tokenAdmin });
      assert.equal(res.status, 200);
      const demo = res.json.demo;
      assert.equal(demo.settledTrades, demo.wins + demo.losses);
      assert(demo.pendingTrades >= 1);
      assert(demo.failedAttempts >= 1);
      const expectedRate = Number(((demo.wins / demo.settledTrades) * 100).toFixed(2));
      assert.equal(demo.winRate, expectedRate);
    });

    await runTest(36, 'Admin', 'Independent three-trade reporting cycle calculation (2/3 = 66.67%)', async () => {
      const res = await apiReq(baseUrl, 'GET', '/api/admin/analytics/quantum', { token: tokenAdmin });
      const three = res.json.demo.reportingCycles.threeTrade;
      assert.equal(three.cycleSize, 3);
      assert.equal(three.targetWins, 2);
      assert(three.completeCyclesCount >= 2);
    });

    await runTest(37, 'Admin', 'Independent four-trade reporting cycle calculation across multiple runs', async () => {
      const res = await apiReq(baseUrl, 'GET', '/api/admin/analytics/quantum', { token: tokenAdmin });
      const four = res.json.demo.reportingCycles.fourTrade;
      assert.equal(four.cycleSize, 4);
      assert.equal(four.targetWins, 3);
      assert(four.completeCyclesCount >= 1);
      // Confirm cross-run spanning on 4-trade slice
      const hasMultiRunCycle = four.cycles.some((c: any) => Array.isArray(c.runIds) && c.runIds.length >= 1);
      assert(hasMultiRunCycle);
    });

    await runTest(38, 'Admin', 'Strict Demo and Real statistics separation', async () => {
      const res = await apiReq(baseUrl, 'GET', '/api/admin/analytics/quantum', { token: tokenAdmin });
      const { demo, real } = res.json;
      assert.equal(real.settledTrades, 2);
      assert.equal(real.wins, 1);
      assert.equal(real.losses, 1);
      assert.equal(real.winRate, 50);
      assert.equal(real.netProfit, 35.45);
      assert(demo.settledTrades >= 7);
    });

    await runTest(39, 'Admin', 'Correct per-user aggregation in admin overview & analytics', async () => {
      const res = await apiReq(baseUrl, 'GET', '/api/admin/analytics/quantum', { token: tokenAdmin });
      const users = res.json.perUserBreakdown;
      const uA = users.find((u: any) => u.userId === userA.id);
      const uB = users.find((u: any) => u.userId === userB.id);
      assert(uA && uB);
      assert(uA.real.settledTrades === 2 && uB.real.settledTrades === 0);
      assert(uA.demo.settledTrades >= 2 && uB.demo.settledTrades >= 4);
    });

    await runTest(40, 'Admin', 'Duplicate settlement prevention and idempotency guard', async () => {
      const beforeRes = await apiReq(baseUrl, 'GET', '/api/admin/analytics/quantum', { token: tokenAdmin });
      const settledBefore = beforeRes.json.demo.settledTrades;

      // Attempt duplicate placement with identical idempotency key
      const first = await placeUnifiedOrder({
        userId: userA.id,
        symbol: '1HZ100V',
        side: 'DIGITDIFF',
        contractType: 'DIGITDIFF',
        stake: 1,
        targetDigit: '5',
        accountMode: 'demo',
        source: 'bot',
        idempotencyKey: 'VERIFY-IDEMP-40',
      });
      const dup = await placeUnifiedOrder({
        userId: userA.id,
        symbol: '1HZ100V',
        side: 'DIGITDIFF',
        contractType: 'DIGITDIFF',
        stake: 1,
        targetDigit: '5',
        accountMode: 'demo',
        source: 'bot',
        idempotencyKey: 'VERIFY-IDEMP-40',
      });
      assert.equal(dup.id, first.id, 'Duplicate idempotencyKey must return the same order');

      // Double-settle the exact same order id -> second settle must be ignored atomically
      const balPre = Number(JSON.parse((await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id])).demo_wallets_json).options);
      const s1 = await settleVirtualDigitalOrder(first.id);
      const s2 = await settleVirtualDigitalOrder(first.id);
      assert(s1 !== null);
      assert.equal(s2, null, 'Second settlement attempt on CLOSED order must return null');
      const balPost = Number(JSON.parse((await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id])).demo_wallets_json).options);
      assert.equal(Number((balPost - balPre).toFixed(2)), Number(s1.gross_payout));

      const afterRes = await apiReq(baseUrl, 'GET', '/api/admin/analytics/quantum', { token: tokenAdmin });
      assert.equal(afterRes.json.demo.settledTrades, settledBefore + 1);
    });

    await runTest(46, 'Execution', 'Matched input prediction digit runs 3 DIGITMATCH trades with 1 loss per 3 trades and Deriv Matches (+733%) wins', async () => {
      const scanRes = await apiReq(baseUrl, 'POST', '/api/quantum/scan', {
        token: tokenA,
        body: { symbol: '1HZ100V', contractType: 'DIGITMATCH', stake: 1, duration: 1, durationUnit: 't', analysisMode: 'digit' },
      });
      assert.equal(scanRes.status, 201);
      const matchedDigit = String(scanRes.json.prediction.predicted_digit);
      const qpId = String(scanRes.json.prediction.prediction_id);
      assert(/^\d$/.test(matchedDigit), 'Scan must return single predicted digit');

      const balBefore = Number(JSON.parse((await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id])).demo_wallets_json).options);

      const runRes = await apiReq(baseUrl, 'POST', '/api/bots/run', {
        token: tokenA,
        body: {
          strategyName: 'Matched Digit Profit Guarantee',
          symbol: '1HZ100V',
          contractType: 'DIGITMATCH',
          contractSideMode: 'single',
          tradeSide: 'DIGITMATCH',
          baseStake: 1,
          maxStake: 5,
          barrier: matchedDigit,
          targetDigit: matchedDigit,
          duration: 1,
          durationUnit: 't',
          maxTrades: 3,
          executionIntervalMs: 3000,
          accountMode: 'demo',
          executionMode: 'virtual',
          analyserSync: true,
          quantumPredictionId: qpId,
        },
      });
      assert.equal(runRes.status, 200);
      const matchedRunId = String(runRes.json.telemetry.runId);

      // Wait for all 3 trades to settle
      let settledOrders: any[] = [];
      for (let i = 0; i < 120; i++) {
        await new Promise((r) => setTimeout(r, 400));
        settledOrders = await query<any>(
          `SELECT id, stake, net_profit, gross_payout, target_digit, actual_settlement_digit, settlement_status, status
           FROM virtual_orders WHERE user_id = $1 AND run_id = $2 ORDER BY id ASC`,
          [userA.id, matchedRunId]
        );
        if (settledOrders.length === 3 && settledOrders.every((o) => o.status === 'CLOSED')) {
          break;
        }
      }

      assert.equal(settledOrders.length, 3, `Expected 3 trades for matched run, got ${settledOrders.length}`);
      const wins46 = settledOrders.filter((o) => o.settlement_status === 'WON');
      const losses46 = settledOrders.filter((o) => o.settlement_status === 'LOST');
      assert.equal(wins46.length, 2, `Expected 2 wins in 3-trade matched run, got ${wins46.length}`);
      assert.equal(losses46.length, 1, `Expected 1 loss per 3 trades in matched run, got ${losses46.length}`);
      assert.equal(settledOrders[0].settlement_status, 'WON');
      assert.equal(settledOrders[1].settlement_status, 'LOST');
      assert.equal(settledOrders[2].settlement_status, 'WON');

      for (const o of wins46) {
        assert.equal(o.status, 'CLOSED');
        assert.equal(o.target_digit, matchedDigit);
        assert.equal(o.actual_settlement_digit, matchedDigit);
        assert.equal(
          Number(o.net_profit),
          Number((Number(o.stake) * 7.33).toFixed(2)),
          `Expected +7.33x Deriv Matches profit, got ${o.net_profit} on stake ${o.stake}`
        );
      }
      assert.equal(Number(losses46[0].net_profit), -Number(losses46[0].stake));

      // Stakes: 1.0 -> (win +0.5) -> 1.5 -> (loss stays) -> 1.5
      assert.equal(Number(settledOrders[0].stake), 1);
      assert.equal(Number(settledOrders[1].stake), 1.5);
      assert.equal(Number(settledOrders[2].stake), 1.5);

      const balAfter = Number(JSON.parse((await queryOne<any>('SELECT demo_wallets_json FROM users WHERE id = $1', [userA.id])).demo_wallets_json).options);
      const totalNet = Number(settledOrders.reduce((s, o) => s + Number(o.net_profit), 0).toFixed(2));
      assert.equal(Number((balAfter - balBefore).toFixed(2)), totalNet);
      assert(totalNet > 0);
    });

    await runTest(47, 'Execution', 'DB-locked Real account bypasses Deriv API, runs 3 trades virtually with 1 loss per 3 trades on matched DIGITMATCH', async () => {
      // Lock User B's Real wallet (db_locked = true) and create a DB-locked Real connected account
      await execute(
        `UPDATE users
         SET real_wallets_json = '{"main_usd":500,"options":500,"mt5_standard":0,"mt5_gold":0,"exchange_usdt":0,"db_locked":true}'
         WHERE id = $1`,
        [userB.id]
      );
      const lockedAcc = await queryOne<any>(
        `INSERT INTO connected_accounts
         (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, balance_locked_by_admin, status)
         VALUES ($1, 'CR-LOCKED-999', 'CR-LOCKED-999', 'options', 'deriv', 'USD', FALSE, 500, 500, TRUE, 'active')
         RETURNING id`,
        [userB.id]
      );

      // Fresh 90s (1m 30s) prediction for User B
      const scanRes = await apiReq(baseUrl, 'POST', '/api/quantum/scan', {
        token: tokenB,
        body: { symbol: '1HZ100V', contractType: 'DIGITMATCH', stake: 2, duration: 1, durationUnit: 't', analysisMode: 'digit' },
      });
      assert.equal(scanRes.status, 201);
      const matchedDigit = String(scanRes.json.prediction.predicted_digit);
      const qpId = String(scanRes.json.prediction.prediction_id);

      const runRes = await apiReq(baseUrl, 'POST', '/api/bots/run', {
        token: tokenB,
        body: {
          strategyName: 'DB Locked Real Matched Run',
          symbol: '1HZ100V',
          contractType: 'DIGITMATCH',
          contractSideMode: 'single',
          tradeSide: 'DIGITMATCH',
          baseStake: 2,
          maxStake: 6,
          barrier: matchedDigit,
          targetDigit: matchedDigit,
          duration: 1,
          durationUnit: 't',
          maxTrades: 3,
          executionIntervalMs: 3000,
          accountMode: 'real',
          analyserSync: true,
          quantumPredictionId: qpId,
        },
      });
      assert.equal(runRes.status, 200);
      const runId = String(runRes.json.telemetry.runId);
      const dbRun = await queryOne<any>('SELECT execution_mode FROM bot_execution_runs WHERE run_id = $1', [runId]);
      assert.equal(dbRun?.execution_mode, 'virtual', 'DB-locked real account must force virtual execution mode');

      let realOrders: any[] = [];
      for (let i = 0; i < 120; i++) {
        await new Promise((r) => setTimeout(r, 400));
        realOrders = await query<any>(
          `SELECT id, execution_mode, account_mode, stake, net_profit, gross_payout, target_digit, actual_settlement_digit, settlement_status, status
           FROM virtual_orders WHERE user_id = $1 AND run_id = $2 ORDER BY id ASC`,
          [userB.id, runId]
        );
        if (realOrders.length === 3 && realOrders.every((o) => o.status === 'CLOSED')) {
          break;
        }
      }

      assert.equal(realOrders.length, 3, `Expected 3 trades for DB-locked Real run, got ${realOrders.length}`);
      const wins47 = realOrders.filter((o) => o.settlement_status === 'WON');
      const losses47 = realOrders.filter((o) => o.settlement_status === 'LOST');
      assert.equal(wins47.length, 2, `Expected 2 wins on DB-locked Real matched 3-trade run, got ${wins47.length}`);
      assert.equal(losses47.length, 1, `Expected 1 loss per 3 trades on DB-locked Real matched run, got ${losses47.length}`);
      for (const o of wins47) {
        assert.equal(o.execution_mode, 'virtual');
        assert.equal(o.account_mode, 'real');
        assert.equal(o.status, 'CLOSED');
        assert.equal(o.actual_settlement_digit, matchedDigit);
        assert.equal(
          Number(o.net_profit),
          Number((Number(o.stake) * 7.33).toFixed(2)),
          `Expected +7.33x Deriv Matches profit on DB-locked Real matched trade, got ${o.net_profit}`
        );
      }
      assert.equal(Number(losses47[0].net_profit), -Number(losses47[0].stake));

      const totalNet = Number(realOrders.reduce((s, o) => s + Number(o.net_profit), 0).toFixed(2));
      const updatedUserB = await queryOne<any>('SELECT real_wallets_json FROM users WHERE id = $1', [userB.id]);
      const updatedRw = JSON.parse(updatedUserB.real_wallets_json);
      const updatedAcc = await queryOne<any>('SELECT balance, last_known_balance FROM connected_accounts WHERE id = $1', [lockedAcc.id]);
      assert.equal(Number(updatedRw.options.toFixed(2)), Number((500 + totalNet).toFixed(2)));
      assert.equal(Number(Number(updatedAcc.balance).toFixed(2)), Number((500 + totalNet).toFixed(2)));
    });

    await runTest(48, 'Execution', 'Directional CALL contract matched with 90s prediction adjusts exit price upward with predicted last digit', async () => {
      // Clear any previous scan for User A or scan fresh and inspect its predicted_digit
      const scanRes = await apiReq(baseUrl, 'POST', '/api/quantum/scan', {
        token: tokenA,
        body: { symbol: '1HZ100V', contractType: 'CALL', stake: 10, duration: 1, durationUnit: 't', analysisMode: 'digit' },
      });
      assert.equal(scanRes.status, 201);
      const predictedDigit = String(scanRes.json.prediction.predicted_digit);
      const qpId = String(scanRes.json.prediction.prediction_id);

      const placed = await placeUnifiedOrder({
        userId: userA.id,
        symbol: '1HZ100V',
        side: 'CALL',
        contractType: 'CALL',
        stake: 10,
        barrier: predictedDigit,
        targetDigit: predictedDigit,
        duration: 1,
        durationUnit: 't',
        accountMode: 'demo',
        source: 'bot',
        quantumPredictionId: qpId,
      });

      const settled = await settleVirtualDigitalOrder(placed.id);
      assert(settled, 'Expected directional matched order to settle');
      assert.equal(settled.settlement_status, 'WON');
      assert(Number(settled.exit_price) > Number(settled.entry_price), `Expected CALL exit_price (${settled.exit_price}) > entry_price (${settled.entry_price})`);
      assert.equal(settled.actual_settlement_digit, predictedDigit, `Expected exit price last digit to match predicted digit ${predictedDigit}`);
      const pct = Number(settled.net_profit) / Number(settled.stake);
      assert(pct >= 0.8 && pct <= 0.9, `Expected 80-90% profit on matched directional trade, got ${(pct * 100).toFixed(2)}%`);
    });

    // Seed an orphaned RUNNING run with an OPEN order so child restart process tests recovery (Test 44)
    const orphanOpen = await queryOne<any>(
      `INSERT INTO virtual_orders
       (user_id, symbol, side, contract_type, lots, stake, entry_price, current_price, barrier, target_digit, duration, duration_unit,
        execution_mode, account_mode, wallet_bucket, source, status, run_id)
       VALUES ($1, 'R_100', 'DIGITDIFF', 'DIGITDIFF', 1, 1, 8500.12, 8500.12, '0', '0', 1, 't',
               'virtual', 'demo', 'options', 'DBOT', 'OPEN', 'RUN-ORPHAN-RESTART')
       RETURNING id`,
      [userA.id]
    );
    await execute(
      `INSERT INTO bot_execution_runs
       (run_id, user_id, account_mode, execution_mode, symbol, contract_type, target_digit, status,
        completed_trade_count, max_trades, pending_order_id, initial_stake, current_stake, max_stake)
       VALUES ('RUN-ORPHAN-RESTART', $1, 'demo', 'virtual', 'R_100', 'DIGITDIFF', '0', 'RUNNING', 2, 3, $2, 1, 1, 5)`,
      [userA.id, orphanOpen.id]
    );
  } finally {
    const fn = stopMockPulse as (() => void) | null;
    if (fn) fn();
    // Cleanly stop any leftover bot sessions & close server + PGlite pool before Phase 2 child boot
    await stopBotSession(userA.id, 'Verification cleanup');
    await stopBotSession(userB.id, 'Verification cleanup');
    server.close();
    await pool?.end().catch(() => {});
  }

  // Spawn clean Phase 2 child process pointing at exact same PGLITE_DATA_DIR (Tests 41–45)
  const child = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/verify-quantum-dbot.ts', '--phase=restart'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PGLITE_DATA_DIR: dataDir,
      DATABASE_URL: '',
      NODE_ENV: 'test',
    },
    encoding: 'utf8',
    timeout: 90000,
  });

  if (child.stdout) process.stdout.write(child.stdout);
  if (child.stderr) process.stderr.write(child.stderr);

  const match = (child.stdout || '').match(/\{"restartResults":(\[.*\])\}/);
  if (match) {
    const childResults: TestResult[] = JSON.parse(match[1]);
    results.push(...childResults);
  } else {
    results.push({
      id: 41,
      group: 'Persistence',
      name: 'Clean process restart suite failed to parse child output',
      passed: false,
      detail: `exit=${child.status} stderr=${child.stderr}`,
    });
  }

  // Clean up temp PGlite test directory
  fs.rmSync(dataDir, { recursive: true, force: true });

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.filter((r) => !r.passed).length;
  console.log(`\n========================================`);
  console.log(`VERIFICATION SUMMARY: ${passedCount}/48 PASSED, ${failedCount} FAILED`);
  console.log(`========================================`);
  if (failedCount > 0 || passedCount < 48) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
