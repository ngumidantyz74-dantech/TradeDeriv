import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  bandwidthMonitor,
  computeWeakEtag,
  checkNotModified,
} from '../server/bandwidth-monitor.js';

function testBudgetThresholds() {
  const prevBudget = process.env.RENDER_BANDWIDTH_BUDGET_GB;
  process.env.RENDER_BANDWIDTH_BUDGET_GB = '5';

  // Helper to simulate egress rate for a target monthly GB projection.
  // In getSnapshot(), uptimeSec = max(1, floor((Date.now() - startedAt) / 1000))
  // so setting startedAt 100s in the past makes the math deterministic.
  const GB = 1024 * 1024 * 1024;
  const setTargetMonthlyGb = (targetGb: number) => {
    bandwidthMonitor.reset();
    const uptimeSec = 1000;
    (bandwidthMonitor as any).startedAt = Date.now() - uptimeSec * 1000;
    const totalBytes = Math.round((targetGb * GB * uptimeSec) / (86400 * 30));
    bandwidthMonitor.recordWsOutbound('tick', totalBytes);
    return bandwidthMonitor.getSnapshot(2, {
      activeWsClients: 2,
      uniqueUsers: 1,
      maxConnectionsPerUser: 2,
      activeSubscriptions: 4,
    });
  };

  const okSnap = setTargetMonthlyGb(2.1);
  assert.equal(okSnap.budget.warningLevel, 'ok', '2.1 GB / 5 GB should be ok');
  assert.equal(okSnap.budget.warnings.length, 0);

  const w70 = setTargetMonthlyGb(3.6);
  assert.equal(w70.budget.warningLevel, '70%', '3.6 GB / 5 GB should trigger 70%');
  assert.equal(w70.budget.warnings.length, 1);

  const w85 = setTargetMonthlyGb(4.35);
  assert.equal(w85.budget.warningLevel, '85%', '4.35 GB / 5 GB should trigger 85%');

  const w95 = setTargetMonthlyGb(4.9);
  assert.equal(w95.budget.warningLevel, '95%', '4.9 GB / 5 GB should trigger 95%');

  if (prevBudget === undefined) delete process.env.RENDER_BANDWIDTH_BUDGET_GB;
  else process.env.RENDER_BANDWIDTH_BUDGET_GB = prevBudget;
  bandwidthMonitor.reset();
  console.log('PASS: budget warning thresholds (ok / 70% / 85% / 95%)');
}

function testWsAndCacheMetrics() {
  bandwidthMonitor.reset();
  bandwidthMonitor.recordWsInbound(128);
  bandwidthMonitor.recordWsInbound(256);
  bandwidthMonitor.recordWsOutbound('tick', 512);
  bandwidthMonitor.recordWsOutbound('exchange_ticks', 200);
  bandwidthMonitor.recordWsSuppressed(5);
  bandwidthMonitor.recordWsReconnect();
  bandwidthMonitor.recordCacheHit();
  bandwidthMonitor.recordCacheHit();
  bandwidthMonitor.recordCacheHit();
  bandwidthMonitor.recordCacheMiss();

  const snap = bandwidthMonitor.getSnapshot(3, {
    activeWsClients: 3,
    uniqueUsers: 2,
    maxConnectionsPerUser: 2,
    activeSubscriptions: 6,
  });

  assert.equal(snap.wsTopology.wsMessagesIn, 2);
  assert.equal(snap.wsTopology.wsBytesIn, 384);
  assert.equal(snap.totals.wsMessagesOut, 2);
  assert.equal(snap.totals.wsBytesOut, 712);
  assert.equal(snap.wsTopology.wsSuppressedTicks, 5);
  assert.equal(snap.wsTopology.wsReconnects, 1);
  assert.equal(snap.totals.cacheHits, 3);
  assert.equal(snap.totals.cacheMisses, 1);
  assert.equal(snap.totals.cacheHitRatePct, 75);
  assert.equal(snap.wsTopology.uniqueUsers, 2);
  assert.equal(snap.wsTopology.activeSubscriptions, 6);

  bandwidthMonitor.reset();
  const cleared = bandwidthMonitor.getSnapshot(0);
  assert.equal(cleared.totals.wsMessagesIn, 0);
  assert.equal(cleared.totals.wsSuppressedTicks, 0);
  assert.equal(cleared.totals.wsReconnects, 0);
  assert.equal(cleared.totals.cacheHits, 0);
  assert.equal(cleared.totals.cacheMisses, 0);
  console.log('PASS: WS topology, suppression, reconnect, cache hit/miss & reset metrics');
}

function testEtagAndNotModified() {
  const payload = JSON.stringify({ hello: 'tradederiv', count: 42 });
  const etag1 = computeWeakEtag(payload);
  const etag2 = computeWeakEtag(payload);
  const etag3 = computeWeakEtag(payload + ' ');
  assert.equal(etag1, etag2, 'ETag must be deterministic');
  assert.notEqual(etag1, etag3, 'Different payloads must produce different ETags');
  assert.match(etag1, /^W\/"[A-Za-z0-9_-]{16}"$/);

  let statusCode = 200;
  let ended = false;
  const mockRes = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    end() {
      ended = true;
      return this;
    },
  } as any;

  const matched = checkNotModified({ headers: { 'if-none-match': etag1 } } as any, mockRes, etag1);
  assert.equal(matched, true);
  assert.equal(statusCode, 304);
  assert.equal(ended, true);

  let missedEnded = false;
  const missed = checkNotModified(
    { headers: { 'if-none-match': '"stale"' } } as any,
    { status() { return this; }, end() { missedEnded = true; return this; } } as any,
    etag1
  );
  assert.equal(missed, false);
  assert.equal(missedEnded, false);
  console.log('PASS: computeWeakEtag & checkNotModified (304 / miss)');
}

function testQuantumSanitization() {
  const root = process.cwd();
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const loginStart = appSrc.indexOf('StandaloneQuantumLogin');
  const loginEnd = appSrc.indexOf('const MainRouter', loginStart);
  assert.ok(loginStart !== -1 && loginEnd > loginStart, 'StandaloneQuantumLogin block must exist');
  const loginBlock = appSrc.slice(loginStart, loginEnd);

  const forbidden = [/super\s*admin/i, /\bbypass\b/i, /\boperator\b/i, /\badmin\b/i];
  for (const re of forbidden) {
    assert.ok(!re.test(loginBlock), `StandaloneQuantumLogin must not match ${re}`);
  }
  assert.ok(loginBlock.includes('Verified') && loginBlock.includes('Unverified'));

  const quantumSrc = fs.readFileSync(path.join(root, 'server/routes/quantum.ts'), 'utf8');
  const errorLines = quantumSrc
    .split('\n')
    .filter((l) => /\b(?:error|message|reason)\s*:/.test(l));
  for (const line of errorLines) {
    assert.ok(!/super\s*admin|bypass|operator/i.test(line), `Leaked Quantum error string: ${line.trim()}`);
  }
  console.log('PASS: Quantum login UI & API error strings sanitized (strictly Verified/Unverified)');
}

testBudgetThresholds();
testWsAndCacheMetrics();
testEtagAndNotModified();
testQuantumSanitization();
console.log('ALL BANDWIDTH & QUANTUM CHECKS PASSED');
