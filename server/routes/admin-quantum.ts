import { Router } from 'express';
import { query, queryOne, execute, withTransaction, requireDb, logAdminAction, pruneStaleOperationalData } from '../db.ts';
import { randomId } from '../crypto.ts';
import { requireAdmin, type AuthRequest } from '../middleware/auth.ts';
import {
  bumpSessionRevokedBeforeEpoch,
  getAdminRequestContext,
  invalidateAllDeviceCaches,
  invalidateQuantumSecurityCaches,
  logDeviceActivity,
  requireSuperAdmin,
  revokeAllQuantumSessions,
  revokeQuantumSessionByJti,
  revokeSessionsForDevice,
  sha256Hex,
} from '../rbac-device.ts';
import {
  QUANTUM_VALIDITY_SECONDS,
  clearUserPredictionCache,
  computeQuantumHmac,
  recordQuantumPredictionEvent,
} from './quantum.ts';
import { parseBoundedInt, parsePositiveIntId } from '../validation.ts';
import {
  QUANTUM_MONTHLY_FEE_USD,
  computeQuantumSubscriptionBalances,
  sendQuantumFrozenScanReminderEmail,
  sendQuantumSuspendedPaymentEmail,
} from '../billing-email.ts';
import { revokeAllQuantumSessionsForUser } from '../rbac-device.ts';

function parseIntIds(raw: unknown, max = 500): number[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<number>();
  for (const item of raw) {
    const n = parsePositiveIntId(item);
    if (n) out.add(n);
    if (out.size >= max) break;
  }
  return Array.from(out);
}

function parseStrIds(raw: unknown, max = 500, re?: RegExp): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const item of raw) {
    const s = String(item || '').trim();
    if (!s || s.length > 100) continue;
    if (re && !re.test(s)) continue;
    out.add(s);
    if (out.size >= max) break;
  }
  return Array.from(out);
}

const VALID_QUANTUM_BILLING_STATUSES = new Set(['active', 'frozen', 'suspended']);

const router = Router();

const VALID_PREDICTION_STATUSES = new Set(['VALID', 'EXPIRED', 'STOPPED', 'REPLACED']);
const VALID_SESSION_STATUSES = new Set(['ACTIVE', 'EXPIRED', 'STOPPED', 'REPLACED']);
const VALID_CONTRACT_TYPES = new Set([
  'DIGITMATCH',
  'DIGITDIFF',
  'DIGITOVER',
  'DIGITUNDER',
  'DIGITEVEN',
  'DIGITODD',
  'CALL',
  'PUT',
  'HIGHER',
  'LOWER',
  'ACCU',
  'MULTUP',
  'MULTDOWN',
]);

const reqIp = (req: AuthRequest): string =>
  String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim();

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (m) => `\\${m}`);
}

// Short-lived overview cache to protect free-tier DB limits
const OVERVIEW_CACHE_TTL_MS = 15_000;
let overviewCache: { data: any; cachedAt: number } | null = null;
function invalidateQuantumAdminCache() {
  overviewCache = null;
}

// =========================================================================
// 1. OVERVIEW & GLOBAL MAINTENANCE (SINGLE BATCHED QUERY)
// =========================================================================

router.get('/admin/quantum/overview', requireDb, requireAdmin, requireSuperAdmin, async (_req, res) => {
  if (overviewCache && Date.now() - overviewCache.cachedAt < OVERVIEW_CACHE_TTL_MS) {
    res.json({ ...overviewCache.data, cached: true });
    return;
  }

  const row = await queryOne<any>(`
    SELECT
      (SELECT COUNT(*)::int FROM quantum_sessions WHERE revoked_at IS NULL AND status = 'active' AND expires_at > NOW()) AS active_sessions,
      (SELECT COUNT(*)::int FROM quantum_sessions WHERE revoked_at IS NOT NULL OR status = 'revoked') AS revoked_sessions,
      (SELECT COUNT(*)::int FROM registered_devices WHERE is_active = TRUE AND revoked_at IS NULL AND verification_status = 'verified' AND device_uid LIKE 'QTM-%') AS verified_devices,
      (SELECT COUNT(*)::int FROM registered_devices WHERE verification_status IN ('pending_enrollment', 're_enrollment_required') AND is_active = TRUE AND revoked_at IS NULL AND device_uid LIKE 'QTM-%') AS pending_devices,
      (SELECT COUNT(*)::int FROM quantum_device_assignments qda JOIN registered_devices rd ON rd.id = qda.device_id WHERE qda.is_active = TRUE AND qda.revoked_at IS NULL AND rd.device_uid LIKE 'QTM-%') AS assigned_operators,
      (SELECT COUNT(*)::int FROM quantum_predictions WHERE validity_status = 'VALID' AND expires_at > NOW()) AS active_predictions,
      (SELECT COUNT(*)::int FROM quantum_predictions) AS total_predictions,
      (SELECT COUNT(*)::int FROM analysis_sessions WHERE status = 'ACTIVE') AS active_analysis_sessions,
      (SELECT COUNT(*)::int FROM quantum_login_attempts WHERE success = FALSE AND created_at > NOW() - INTERVAL '24 hours') AS failed_logins_24h,
      (SELECT COUNT(*)::int FROM quantum_login_attempts WHERE success = TRUE AND created_at > NOW() - INTERVAL '24 hours') AS successful_logins_24h
  `);

  const data = {
    generatedAt: new Date().toISOString(),
    kpis: {
      activeSessions: Number(row?.active_sessions || 0),
      revokedSessions: Number(row?.revoked_sessions || 0),
      verifiedDevices: Number(row?.verified_devices || 0),
      pendingDevices: Number(row?.pending_devices || 0),
      assignedOperators: Number(row?.assigned_operators || 0),
      activePredictions: Number(row?.active_predictions || 0),
      totalPredictions: Number(row?.total_predictions || 0),
      activeAnalysisSessions: Number(row?.active_analysis_sessions || 0),
      failedLogins24h: Number(row?.failed_logins_24h || 0),
      successfulLogins24h: Number(row?.successful_logins_24h || 0),
    },
  };

  overviewCache = { data, cachedAt: Date.now() };
  res.json(data);
});

router.post('/admin/quantum/maintenance/prune', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const result = await pruneStaleOperationalData(true);
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'quantum_maintenance_prune',
    'quantum_system',
    'prune',
    { prunedRows: result.prunedRows },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});
  res.json({ ok: true, prunedRows: result.prunedRows });
});

// =========================================================================
// 2. QUANTUM SESSIONS MONITORING & REVOCATION
// =========================================================================

router.get('/admin/quantum/sessions', requireDb, requireAdmin, requireSuperAdmin, async (req, res) => {
  const statusFilter = String(req.query.status || 'all').toLowerCase();
  const limit = parseBoundedInt(req.query.limit, 1, 100, 40);
  const rawSearch = String(req.query.search || '').trim();

  const whereParts: string[] = ['1=1'];
  const params: unknown[] = [];

  if (statusFilter === 'active') {
    whereParts.push("qs.revoked_at IS NULL AND qs.status = 'active' AND qs.expires_at > NOW()");
  } else if (statusFilter === 'revoked') {
    whereParts.push("(qs.revoked_at IS NOT NULL OR qs.status = 'revoked')");
  } else if (statusFilter === 'expired') {
    whereParts.push('qs.revoked_at IS NULL AND qs.expires_at <= NOW()');
  }

  if (rawSearch) {
    params.push(`%${escapeLikePattern(rawSearch)}%`);
    const p = `$${params.length}`;
    whereParts.push(`(LOWER(u.email) LIKE LOWER(${p}) ESCAPE '\\' OR LOWER(qs.ip_address) LIKE LOWER(${p}) ESCAPE '\\' OR LOWER(COALESCE(rd.device_uid, '')) LIKE LOWER(${p}) ESCAPE '\\')`);
  }

  params.push(limit);
  const limitParam = `$${params.length}`;

  const sessions = await query(
    `SELECT qs.id, qs.session_jti, qs.user_id, qs.device_id, qs.ip_address, qs.user_agent,
            qs.status, qs.expires_at, qs.revoked_at, qs.revoke_reason, qs.created_at,
            u.email AS user_email, u.full_name AS user_name, u.role AS user_role,
            rd.device_uid, rd.device_name
     FROM quantum_sessions qs
     JOIN users u ON u.id = qs.user_id
     LEFT JOIN registered_devices rd ON rd.id = qs.device_id
     WHERE ${whereParts.join(' AND ')}
     ORDER BY qs.id DESC
     LIMIT ${limitParam}`,
    params
  );

  res.json({ sessions });
});

router.post('/admin/quantum/sessions/:jti/revoke', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const jti = String(req.params.jti || '').trim();
  if (!jti || jti.length > 100 || !/^qtm_[a-zA-Z0-9_-]+$/.test(jti)) {
    res.status(400).json({ error: 'Valid Quantum session identifier required.' });
    return;
  }
  await revokeQuantumSessionByJti(jti, ctx.userId, 'super_admin_quantum_session_revoke');
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'revoke_quantum_session',
    'quantum_sessions',
    jti,
    { sessionJti: jti },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});
  res.json({ ok: true });
});

router.post('/admin/quantum/sessions/revoke-all', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const includeGlobal = Boolean(req.body?.includeMainSiteAndAdmin);

  const revokedQuantumCount = await revokeAllQuantumSessions(ctx.userId, 'super_admin_global_quantum_revoke');
  let bumpedEpoch: number | null = null;

  if (includeGlobal) {
    await execute(
      `UPDATE admin_sessions
       SET status = 'revoked', revoked_at = NOW(), revoked_by_admin_id = $1, revoke_reason = 'super_admin_global_reset'
       WHERE revoked_at IS NULL`,
      [ctx.userId]
    ).catch(() => {});
    bumpedEpoch = await bumpSessionRevokedBeforeEpoch('super_admin_global_session_revoke');
  }

  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    includeGlobal ? 'revoke_all_platform_sessions' : 'revoke_all_quantum_sessions',
    'quantum_sessions',
    'all',
    { revokedQuantumCount, includeGlobal, bumpedEpoch },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true, revokedQuantumCount, globalEpochBumped: Boolean(bumpedEpoch) });
});

// =========================================================================
// 3. QUANTUM PREDICTIONS FULL CRUD
// =========================================================================

router.get('/admin/quantum/predictions', requireDb, requireAdmin, requireSuperAdmin, async (req, res) => {
  const statusFilter = String(req.query.status || 'ALL').toUpperCase();
  const limit = parseBoundedInt(req.query.limit, 1, 100, 30);
  const rawSearch = String(req.query.search || '').trim();

  const whereParts: string[] = ['1=1'];
  const params: unknown[] = [];

  if (statusFilter !== 'ALL' && VALID_PREDICTION_STATUSES.has(statusFilter)) {
    params.push(statusFilter);
    whereParts.push(`qp.validity_status = $${params.length}`);
  }
  if (rawSearch) {
    params.push(`%${escapeLikePattern(rawSearch)}%`);
    const p = `$${params.length}`;
    whereParts.push(`(LOWER(qp.prediction_id) LIKE LOWER(${p}) ESCAPE '\\' OR LOWER(qp.instrument) LIKE LOWER(${p}) ESCAPE '\\' OR LOWER(qp.user_email) LIKE LOWER(${p}) ESCAPE '\\' OR LOWER(qp.contract_type) LIKE LOWER(${p}) ESCAPE '\\')`);
  }

  params.push(limit);
  const limitParam = `$${params.length}`;

  const predictions = await query(
    `SELECT qp.prediction_id, qp.user_id, qp.user_email, qp.instrument, qp.contract_type,
            qp.predicted_condition, qp.barrier, qp.predicted_digit, qp.target_digit,
            qp.duration, qp.duration_unit, qp.stake, qp.probability, qp.loss_risk_score,
            qp.spot_price, qp.validity_status, qp.executed_count, qp.rationale,
            qp.generated_at, qp.expires_at, qp.stopped_at, qp.session_id
     FROM quantum_predictions qp
     WHERE ${whereParts.join(' AND ')}
     ORDER BY qp.generated_at DESC
     LIMIT ${limitParam}`,
    params
  );

  res.json({ predictions });
});

router.post('/admin/quantum/predictions', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const {
    userId,
    instrument = '1HZ100V',
    contractType = 'DIGITMATCH',
    barrier = '0',
    duration = 1,
    durationUnit = 't',
    stake = 1,
    probability = 80,
    validitySeconds = QUANTUM_VALIDITY_SECONDS,
    rationale = 'Created by Super Admin via Quantum Monitor',
  } = req.body || {};

  const targetUserId = parsePositiveIntId(userId) ?? ctx.userId;
  const targetUser = await queryOne<{ id: number; email: string }>('SELECT id, email FROM users WHERE id = $1', [targetUserId]);
  if (!targetUser) {
    res.status(404).json({ error: 'Target user not found.' });
    return;
  }

  const cleanInstrument = String(instrument || '1HZ100V').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 24);
  const cleanContract = String(contractType || 'DIGITMATCH').trim().toUpperCase();
  if (!cleanInstrument || !VALID_CONTRACT_TYPES.has(cleanContract)) {
    res.status(400).json({ error: 'Valid instrument and supported contractType are required.' });
    return;
  }

  const cleanBarrier = String(barrier ?? '0').trim().slice(0, 16);
  const cleanDuration = parseBoundedInt(duration, 1, 1440, 1);
  const cleanUnit = ['t', 's', 'm', 'h', 'd'].includes(String(durationUnit || 't').toLowerCase())
    ? String(durationUnit).toLowerCase()
    : 't';
  const cleanStake = Number(Math.max(0.35, Math.min(5000, Number(stake || 1))).toFixed(2));
  const cleanProb = Number(Math.max(1, Math.min(99, Number(probability || 80))).toFixed(2));
  const cleanLossRisk = Number((100 - cleanProb).toFixed(2));
  const cleanWindow = parseBoundedInt(validitySeconds, 30, 3600, QUANTUM_VALIDITY_SECONDS);
  const cleanRationale = String(rationale || '').trim().slice(0, 360);

  const predictionId = `QP-${randomId(6).toUpperCase()}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + cleanWindow * 1000);
  const generatedIso = now.toISOString();
  const expiresIso = expiresAt.toISOString();

  const predictedCondition =
    cleanContract === 'DIGITMATCH'
      ? `Exit last digit MATCHES ${cleanBarrier}`
      : cleanContract === 'DIGITDIFF'
        ? `Exit last digit DIFFERS from ${cleanBarrier}`
        : cleanContract === 'DIGITOVER'
          ? `Exit last digit OVER ${cleanBarrier}`
          : cleanContract === 'DIGITUNDER'
            ? `Exit last digit UNDER ${cleanBarrier}`
            : cleanContract === 'DIGITEVEN'
              ? 'Exit last digit is EVEN'
              : cleanContract === 'DIGITODD'
                ? 'Exit last digit is ODD'
                : `${cleanContract} on ${cleanInstrument}`;

  const signatureHmac = computeQuantumHmac({
    predictionId,
    userId: targetUser.id,
    instrument: cleanInstrument,
    contractType: cleanContract,
    barrier: cleanBarrier,
    duration: cleanDuration,
    durationUnit: cleanUnit,
    stake: cleanStake,
    generatedAtIso: generatedIso,
    expiresAtIso: expiresIso,
  });

  const created = await queryOne<any>(
    `INSERT INTO quantum_predictions (
      prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
      predicted_digit, target_digit, duration, duration_unit, stake, probability, loss_risk_score,
      spot_price, source_tick_timestamp, generated_at, expires_at, validity_status, signature_hmac, rationale
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$7,$8,$9,$10,$11,$12,0,$13,$13,$14,'VALID',$15,$16)
    RETURNING prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
              duration, duration_unit, stake, probability, loss_risk_score, validity_status, generated_at, expires_at, rationale`,
    [
      predictionId,
      targetUser.id,
      targetUser.email.toLowerCase(),
      cleanInstrument,
      cleanContract,
      predictedCondition,
      cleanBarrier,
      cleanDuration,
      cleanUnit,
      cleanStake,
      cleanProb,
      cleanLossRisk,
      generatedIso,
      expiresIso,
      signatureHmac,
      cleanRationale,
    ]
  );

  clearUserPredictionCache(targetUser.id);
  invalidateQuantumAdminCache();
  await recordQuantumPredictionEvent(targetUser.id, predictionId, 'ADMIN_CREATED', {
    adminId: ctx.userId,
    instrument: cleanInstrument,
    contractType: cleanContract,
  }).catch(() => {});
  await logAdminAction(
    ctx.userId,
    'create_quantum_prediction',
    'quantum_predictions',
    predictionId,
    { userId: targetUser.id, instrument: cleanInstrument, contractType: cleanContract },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.status(201).json({ prediction: created });
});

router.patch('/admin/quantum/predictions/:predictionId', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const predictionId = String(req.params.predictionId || '').trim();
  if (!predictionId || predictionId.length > 64) {
    res.status(400).json({ error: 'Valid prediction ID required.' });
    return;
  }

  const existing = await queryOne<any>(
    `SELECT prediction_id, user_id, instrument, contract_type, barrier, duration, duration_unit,
            stake, probability, loss_risk_score, validity_status, rationale, generated_at, expires_at
     FROM quantum_predictions
     WHERE prediction_id = $1`,
    [predictionId]
  );
  if (!existing) {
    res.status(404).json({ error: 'Quantum prediction not found.' });
    return;
  }

  const { validityStatus, barrier, stake, duration, probability, rationale } = req.body || {};
  const nextStatus =
    validityStatus !== undefined ? String(validityStatus).toUpperCase() : existing.validity_status;
  if (!VALID_PREDICTION_STATUSES.has(nextStatus)) {
    res.status(400).json({ error: 'Invalid prediction validityStatus.' });
    return;
  }

  const nextBarrier = barrier !== undefined ? String(barrier).trim().slice(0, 16) : String(existing.barrier ?? '');
  const nextStake = stake !== undefined ? Number(Math.max(0.35, Math.min(5000, Number(stake))).toFixed(2)) : Number(existing.stake);
  const nextDuration = duration !== undefined ? parseBoundedInt(duration, 1, 1440, Number(existing.duration)) : Number(existing.duration);
  const nextProb = probability !== undefined ? Number(Math.max(1, Math.min(99, Number(probability))).toFixed(2)) : Number(existing.probability);
  const nextLossRisk = Number((100 - nextProb).toFixed(2));
  const nextRationale = rationale !== undefined ? String(rationale).trim().slice(0, 360) : String(existing.rationale || '');

  const generatedIso = new Date(existing.generated_at).toISOString();
  const expiresIso = new Date(existing.expires_at).toISOString();
  const nextHmac = computeQuantumHmac({
    predictionId: existing.prediction_id,
    userId: Number(existing.user_id),
    instrument: existing.instrument,
    contractType: existing.contract_type,
    barrier: nextBarrier,
    duration: nextDuration,
    durationUnit: existing.duration_unit,
    stake: nextStake,
    generatedAtIso: generatedIso,
    expiresAtIso: expiresIso,
  });

  const updated = await queryOne<any>(
    `UPDATE quantum_predictions
     SET validity_status = $1,
         barrier = $2,
         predicted_digit = $2,
         stake = $3,
         duration = $4,
         probability = $5,
         loss_risk_score = $6,
         rationale = $7,
         signature_hmac = $8,
         stopped_at = CASE WHEN $1 = 'STOPPED' THEN COALESCE(stopped_at, NOW()) ELSE stopped_at END
     WHERE prediction_id = $9
     RETURNING prediction_id, user_id, user_email, instrument, contract_type, predicted_condition,
               barrier, duration, duration_unit, stake, probability, loss_risk_score, validity_status,
               generated_at, expires_at, stopped_at, rationale`,
    [
      nextStatus,
      nextBarrier,
      nextStake,
      nextDuration,
      nextProb,
      nextLossRisk,
      nextRationale,
      nextHmac,
      predictionId,
    ]
  );

  clearUserPredictionCache(Number(existing.user_id));
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'update_quantum_prediction',
    'quantum_predictions',
    predictionId,
    { status: nextStatus, barrier: nextBarrier, stake: nextStake, probability: nextProb },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ prediction: updated });
});

router.delete('/admin/quantum/predictions/:predictionId', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const predictionId = String(req.params.predictionId || '').trim();
  if (!predictionId || predictionId.length > 64) {
    res.status(400).json({ error: 'Valid prediction ID required.' });
    return;
  }

  const deleted = await queryOne<{ user_id: number; prediction_id: string }>(
    'DELETE FROM quantum_predictions WHERE prediction_id = $1 RETURNING user_id, prediction_id',
    [predictionId]
  );
  if (!deleted) {
    res.status(404).json({ error: 'Quantum prediction not found.' });
    return;
  }

  clearUserPredictionCache(Number(deleted.user_id));
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'delete_quantum_prediction',
    'quantum_predictions',
    predictionId,
    { deletedPredictionId: predictionId },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true });
});

// =========================================================================
// 4. ANALYSIS SESSIONS CRUD
// =========================================================================

router.get('/admin/quantum/analysis-sessions', requireDb, requireAdmin, requireSuperAdmin, async (req, res) => {
  const statusFilter = String(req.query.status || 'ALL').toUpperCase();
  const limit = parseBoundedInt(req.query.limit, 1, 100, 30);

  const params: unknown[] = [];
  let whereSql = '1=1';
  if (statusFilter !== 'ALL' && VALID_SESSION_STATUSES.has(statusFilter)) {
    params.push(statusFilter);
    whereSql = `s.status = $${params.length}`;
  }
  params.push(limit);

  const sessions = await query(
    `SELECT s.id, s.user_id, s.symbol, s.contract_type, s.status, s.active_prediction_id,
            s.started_at, s.stopped_at, s.updated_at, u.email AS user_email
     FROM analysis_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE ${whereSql}
     ORDER BY s.id DESC
     LIMIT $${params.length}`,
    params
  );

  res.json({ sessions });
});

router.patch('/admin/quantum/analysis-sessions/:id', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const sessionId = parsePositiveIntId(req.params.id);
  if (!sessionId) {
    res.status(400).json({ error: 'Valid analysis session ID required.' });
    return;
  }
  const nextStatus = String(req.body?.status || '').toUpperCase();
  if (!VALID_SESSION_STATUSES.has(nextStatus)) {
    res.status(400).json({ error: 'Invalid status. Allowed: ACTIVE, STOPPED, EXPIRED, REPLACED.' });
    return;
  }

  const updated = await queryOne<any>(
    `UPDATE analysis_sessions
     SET status = $1,
         stopped_at = CASE WHEN $1 IN ('STOPPED', 'EXPIRED', 'REPLACED') THEN COALESCE(stopped_at, NOW()) ELSE NULL END,
         updated_at = NOW()
     WHERE id = $2
     RETURNING id, user_id, symbol, contract_type, status, started_at, stopped_at, updated_at`,
    [nextStatus, sessionId]
  );
  if (!updated) {
    res.status(404).json({ error: 'Analysis session not found.' });
    return;
  }

  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'update_quantum_analysis_session',
    'analysis_sessions',
    String(sessionId),
    { status: nextStatus },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ session: updated });
});

router.delete('/admin/quantum/analysis-sessions/:id', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const sessionId = parsePositiveIntId(req.params.id);
  if (!sessionId) {
    res.status(400).json({ error: 'Valid analysis session ID required.' });
    return;
  }
  const del = await queryOne<{ id: number }>('DELETE FROM analysis_sessions WHERE id = $1 RETURNING id', [sessionId]);
  if (!del) {
    res.status(404).json({ error: 'Analysis session not found.' });
    return;
  }
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'delete_quantum_analysis_session',
    'analysis_sessions',
    String(sessionId),
    {},
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});
  res.json({ ok: true });
});

// =========================================================================
// 5. QUANTUM DEVICE ENROLLMENT & OPERATOR ASSIGNMENTS
// =========================================================================

router.get('/admin/quantum/devices', requireDb, requireAdmin, requireSuperAdmin, async (_req, res) => {
  const [devices, quantumLinks, usersList] = await Promise.all([
    query(
      `SELECT id, device_uid, device_name, device_type, platform, verification_status,
              is_active, enrolled_at, last_seen_at, last_ip, revoked_at, revoked_reason, created_at
       FROM registered_devices
       WHERE device_uid LIKE 'QTM-%'
       ORDER BY id DESC
       LIMIT 100`
    ),
    query(
      `SELECT qda.device_id, qda.user_id, u.email, u.full_name, u.role, qda.assigned_at
       FROM quantum_device_assignments qda
       JOIN registered_devices rd ON rd.id = qda.device_id
       JOIN users u ON u.id = qda.user_id
       WHERE qda.is_active = TRUE AND qda.revoked_at IS NULL AND rd.device_uid LIKE 'QTM-%'`
    ),
    query(
      `SELECT id, email, full_name, role, status
       FROM users
       WHERE status = 'active'
       ORDER BY CASE WHEN role = 'owner' THEN 0 WHEN role = 'admin' THEN 1 ELSE 2 END, id ASC
       LIMIT 150`
    ),
  ]);

  const byDev = new Map<number, any[]>();
  for (const q of quantumLinks) {
    const arr = byDev.get(q.device_id) || [];
    if (!arr.some((x) => Number(x.user_id) === Number(q.user_id))) {
      arr.push({ ...q, source: 'quantum' });
      byDev.set(q.device_id, arr);
    }
  }

  res.json({
    devices: devices.map((d: any) => ({
      ...d,
      assignedOperators: byDev.get(d.id) || [],
    })),
    users: usersList,
  });
});

router.post('/admin/quantum/devices', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const { deviceName, deviceType = 'browser', platform = 'web', assignUserId } = req.body || {};
  const cleanName = String(deviceName || '').trim().slice(0, 120);
  if (!cleanName) {
    res.status(400).json({ error: 'Device name is required.' });
    return;
  }

  const targetUserId = assignUserId ? parsePositiveIntId(assignUserId) : null;
  if (targetUserId) {
    const u = await queryOne('SELECT id FROM users WHERE id = $1', [targetUserId]);
    if (!u) {
      res.status(404).json({ error: 'Target user not found.' });
      return;
    }
  }

  const deviceUid = `QTM-${randomId(2).toUpperCase()}-${randomId(3).toUpperCase()}`;
  const rawEnrollToken = `tdv_enr_${randomId(18)}`;
  const enrollHash = sha256Hex(rawEnrollToken);

  const created = await withTransaction(async (client) => {
    const devRes = await client.query<any>(
      `INSERT INTO registered_devices
        (device_uid, device_name, device_type, platform, enrollment_token_hash, enrollment_expires_at,
         verification_status, is_active, owner_admin_id, registered_by_admin_id)
       VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '48 hours', 'pending_enrollment', TRUE, $6, $7)
       RETURNING id, device_uid, device_name, device_type, platform, verification_status, is_active, created_at`,
      [
        deviceUid,
        cleanName,
        ['browser', 'desktop', 'mobile', 'terminal'].includes(String(deviceType)) ? String(deviceType) : 'browser',
        String(platform || 'web').slice(0, 40),
        enrollHash,
        targetUserId,
        ctx.userId,
      ]
    );
    const dev = devRes.rows[0];
    if (targetUserId) {
      await client.query(
        `INSERT INTO quantum_device_assignments (user_id, device_id, assigned_by_admin_id, is_active)
         VALUES ($1, $2, $3, TRUE)
         ON CONFLICT (user_id, device_id) DO UPDATE SET is_active = TRUE, revoked_at = NULL`,
        [targetUserId, dev.id, ctx.userId]
      );
    }
    await logDeviceActivity({
      deviceId: dev.id,
      adminUserId: targetUserId,
      actorAdminId: ctx.userId,
      eventType: 'quantum_device_registered',
      ipAddress: reqIp(req),
      details: { deviceUid, targetUserId },
      client,
    });
    return dev;
  });

  invalidateAllDeviceCaches();
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'register_quantum_device',
    'registered_devices',
    String(created.id),
    { deviceUid, deviceName: cleanName, targetUserId },
    { ipAddress: reqIp(req), actionResult: 'success', deviceId: created.id, actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.status(201).json({ device: created, enrollmentToken: rawEnrollToken });
});

router.post('/admin/quantum/devices/:id/enrollment-token', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const deviceId = parsePositiveIntId(req.params.id);
  if (!deviceId) {
    res.status(400).json({ error: 'Valid device ID required.' });
    return;
  }
  const existing = await queryOne<any>(
    "SELECT id, device_uid, credential_hash FROM registered_devices WHERE id = $1 AND device_uid LIKE 'QTM-%'",
    [deviceId]
  );
  if (!existing) {
    res.status(404).json({ error: 'Device not found.' });
    return;
  }

  const rawEnrollToken = `tdv_enr_${randomId(18)}`;
  const enrollHash = sha256Hex(rawEnrollToken);
  const isReplacement = Boolean(existing.credential_hash);

  await execute(
    `UPDATE registered_devices
     SET enrollment_token_hash = $1,
         enrollment_expires_at = NOW() + INTERVAL '48 hours',
         verification_status = $2,
         is_active = TRUE,
         revoked_at = NULL,
         updated_at = NOW()
     WHERE id = $3`,
    [enrollHash, isReplacement ? 're_enrollment_required' : 'pending_enrollment', deviceId]
  );

  await revokeSessionsForDevice(deviceId, ctx.userId, 'quantum_device_re_enrollment_initiated');
  invalidateQuantumAdminCache();
  await logDeviceActivity({
    deviceId,
    actorAdminId: ctx.userId,
    eventType: 'quantum_re_enrollment_token_issued',
    ipAddress: reqIp(req),
    details: { isReplacement },
  }).catch(() => {});

  res.json({ enrollmentToken: rawEnrollToken, isReplacement });
});

router.post('/admin/quantum/devices/:id/assign', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const deviceId = parsePositiveIntId(req.params.id);
  const userId = parsePositiveIntId(req.body?.userId);
  if (!deviceId || !userId) {
    res.status(400).json({ error: 'Valid device ID and userId are required.' });
    return;
  }
  const [dev, user] = await Promise.all([
    queryOne<any>("SELECT id, device_uid FROM registered_devices WHERE id = $1 AND device_uid LIKE 'QTM-%'", [deviceId]),
    queryOne<any>('SELECT id, email FROM users WHERE id = $1', [userId]),
  ]);
  if (!dev || !user) {
    res.status(404).json({ error: 'Device or user not found.' });
    return;
  }

  await execute(
    `INSERT INTO quantum_device_assignments (user_id, device_id, assigned_by_admin_id, is_active)
     VALUES ($1, $2, $3, TRUE)
     ON CONFLICT (user_id, device_id) DO UPDATE SET
       is_active = TRUE, revoked_at = NULL, assigned_by_admin_id = EXCLUDED.assigned_by_admin_id, assigned_at = NOW()`,
    [userId, deviceId, ctx.userId]
  );

  invalidateQuantumSecurityCaches({ userId });
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'assign_quantum_device',
    'quantum_device_assignments',
    `${deviceId}:${userId}`,
    { deviceUid: dev.device_uid, email: user.email },
    { ipAddress: reqIp(req), actionResult: 'success', deviceId, actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true });
});

router.delete('/admin/quantum/devices/:id/assign/:userId', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const deviceId = parsePositiveIntId(req.params.id);
  const userId = parsePositiveIntId(req.params.userId);
  if (!deviceId || !userId) {
    res.status(400).json({ error: 'Valid device ID and user ID are required.' });
    return;
  }

  const existingDev = await queryOne<{ id: number }>(
    "SELECT id FROM registered_devices WHERE id = $1 AND device_uid LIKE 'QTM-%'",
    [deviceId]
  );
  if (!existingDev) {
    res.status(404).json({ error: 'Quantum device not found.' });
    return;
  }

  await withTransaction(async (client) => {
    await client.query(
      'UPDATE quantum_device_assignments SET is_active = FALSE, revoked_at = NOW() WHERE device_id = $1 AND user_id = $2',
      [deviceId, userId]
    );
    await revokeSessionsForDevice(deviceId, ctx.userId, 'quantum_operator_unassigned', userId, client);
  });

  invalidateQuantumSecurityCaches({ userId });
  invalidateQuantumAdminCache();
  res.json({ ok: true });
});

router.post('/admin/quantum/devices/:id/revoke', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const deviceId = parsePositiveIntId(req.params.id);
  if (!deviceId) {
    res.status(400).json({ error: 'Valid device ID required.' });
    return;
  }
  const reason = String(req.body?.reason || 'revoked_by_super_admin_quantum').slice(0, 160);

  const existingDev = await queryOne<any>(
    "SELECT id, device_uid FROM registered_devices WHERE id = $1 AND device_uid LIKE 'QTM-%'",
    [deviceId]
  );
  if (!existingDev) {
    res.status(404).json({ error: 'Quantum device not found.' });
    return;
  }

  await withTransaction(async (client) => {
    await client.query(
      `UPDATE registered_devices
       SET is_active = FALSE, verification_status = 'revoked', revoked_at = NOW(), revoked_reason = $1,
           credential_hash = NULL, enrollment_token_hash = NULL, updated_at = NOW()
       WHERE id = $2 AND device_uid LIKE 'QTM-%'`,
      [reason, deviceId]
    );
    await client.query(
      'UPDATE quantum_device_assignments SET is_active = FALSE, revoked_at = NOW() WHERE device_id = $1 AND is_active = TRUE',
      [deviceId]
    );
    await revokeSessionsForDevice(deviceId, ctx.userId, reason, undefined, client);
  });

  invalidateAllDeviceCaches();
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'revoke_quantum_device',
    'registered_devices',
    String(deviceId),
    { reason },
    { ipAddress: reqIp(req), actionResult: 'success', deviceId, actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true });
});

// =========================================================================
// 6. QUANTUM LOGIN ATTEMPTS AUDIT (PHISHING / BRUTE-FORCE MONITOR)
// =========================================================================

router.get('/admin/quantum/login-attempts', requireDb, requireAdmin, requireSuperAdmin, async (req, res) => {
  const limit = parseBoundedInt(req.query.limit, 1, 100, 50);
  const attempts = await query(
    `SELECT id, email, ip_address, success, reason, created_at
     FROM quantum_login_attempts
     ORDER BY id DESC
     LIMIT $1`,
    [limit]
  );
  res.json({ attempts });
});

// =========================================================================
// 7. SEPARATE QUANTUM ANALYSER BILLING ($20 USD / MONTH)
//    Freeze scanning / suspend unpaid accounts & trigger DAN74TECH emails
// =========================================================================

router.get('/admin/quantum/billing', requireDb, requireAdmin, requireSuperAdmin, async (req, res) => {
  const filter = String(req.query.filter || 'all').toLowerCase();
  const rawSearch = String(req.query.search || '').trim();
  const limit = parseBoundedInt(req.query.limit, 1, 200, 100);

  const whereParts: string[] = ["LOWER(role) <> 'owner'"];
  const params: unknown[] = [];

  if (filter === 'unpaid') {
    whereParts.push(`COALESCE(quantum_fee_paid, 0) < ${QUANTUM_MONTHLY_FEE_USD}`);
  } else if (filter === 'paid') {
    whereParts.push(`COALESCE(quantum_fee_paid, 0) >= ${QUANTUM_MONTHLY_FEE_USD}`);
  } else if (filter === 'frozen') {
    whereParts.push(`(COALESCE(quantum_suspended, FALSE) = TRUE OR LOWER(COALESCE(quantum_status, 'active')) = 'frozen')`);
  } else if (filter === 'suspended') {
    whereParts.push(`LOWER(COALESCE(quantum_status, 'active')) = 'suspended'`);
  }

  if (rawSearch) {
    params.push(`%${escapeLikePattern(rawSearch)}%`);
    const p = `$${params.length}`;
    whereParts.push(`(LOWER(email) LIKE LOWER(${p}) ESCAPE '\\' OR LOWER(full_name) LIKE LOWER(${p}) ESCAPE '\\')`);
  }

  params.push(limit);
  const limitParam = `$${params.length}`;

  const [rows, totalsRow] = await Promise.all([
    query<any>(
      `SELECT id, email, full_name, role, status,
              COALESCE(quantum_fee_paid, 0) AS quantum_fee_paid,
              COALESCE(NULLIF(quantum_status, ''), 'active') AS quantum_status,
              COALESCE(quantum_suspended, FALSE) AS quantum_suspended,
              last_login_at, updated_at
       FROM users
       WHERE ${whereParts.join(' AND ')}
       ORDER BY
         CASE LOWER(COALESCE(quantum_status, 'active'))
           WHEN 'suspended' THEN 0
           WHEN 'frozen' THEN 1
           ELSE 2
         END,
         COALESCE(quantum_fee_paid, 0) ASC,
         id DESC
       LIMIT ${limitParam}`,
      params
    ),
    queryOne<any>(`
      SELECT
        COUNT(*) FILTER (WHERE LOWER(role) <> 'owner')::int AS total_accounts,
        COUNT(*) FILTER (WHERE LOWER(role) <> 'owner' AND COALESCE(quantum_fee_paid, 0) >= ${QUANTUM_MONTHLY_FEE_USD})::int AS paid_accounts,
        COUNT(*) FILTER (WHERE LOWER(role) <> 'owner' AND COALESCE(quantum_fee_paid, 0) < ${QUANTUM_MONTHLY_FEE_USD})::int AS unpaid_accounts,
        COUNT(*) FILTER (WHERE LOWER(role) <> 'owner' AND (COALESCE(quantum_suspended, FALSE) = TRUE OR LOWER(COALESCE(quantum_status, 'active')) = 'frozen'))::int AS frozen_accounts,
        COUNT(*) FILTER (WHERE LOWER(role) <> 'owner' AND LOWER(COALESCE(quantum_status, 'active')) = 'suspended')::int AS suspended_accounts,
        COALESCE(SUM(CASE WHEN LOWER(role) <> 'owner' THEN COALESCE(quantum_fee_paid, 0) ELSE 0 END), 0)::float8 AS total_paid_usd,
        COALESCE(SUM(CASE WHEN LOWER(role) <> 'owner' THEN GREATEST(0, ${QUANTUM_MONTHLY_FEE_USD} - COALESCE(quantum_fee_paid, 0)) ELSE 0 END), 0)::float8 AS total_due_usd
      FROM users
    `),
  ]);

  const accounts = rows.map((r: any) => {
    const b = computeQuantumSubscriptionBalances(r.quantum_fee_paid);
    const qStatus = String(r.quantum_status || 'active').toLowerCase();
    return {
      ...r,
      quantum_status: qStatus,
      quantum_fee_paid: b.paidUsd,
      monthly_fee_usd: b.monthlyUsd,
      balance_due_usd: b.balanceDueUsd,
      scanning_frozen: Boolean(r.quantum_suspended) || qStatus === 'frozen' || qStatus === 'suspended',
    };
  });

  res.json({
    monthlyFeeUsd: QUANTUM_MONTHLY_FEE_USD,
    summary: {
      totalAccounts: Number(totalsRow?.total_accounts || 0),
      paidAccounts: Number(totalsRow?.paid_accounts || 0),
      unpaidAccounts: Number(totalsRow?.unpaid_accounts || 0),
      frozenAccounts: Number(totalsRow?.frozen_accounts || 0),
      suspendedAccounts: Number(totalsRow?.suspended_accounts || 0),
      totalPaidUsd: Number(Number(totalsRow?.total_paid_usd || 0).toFixed(2)),
      totalDueUsd: Number(Number(totalsRow?.total_due_usd || 0).toFixed(2)),
    },
    accounts,
  });
});

router.patch('/admin/quantum/billing/:userId', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const userId = parsePositiveIntId(req.params.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid user ID required.' });
    return;
  }

  const existing = await queryOne<any>(
    `SELECT id, email, full_name, role,
            COALESCE(quantum_fee_paid, 0) AS quantum_fee_paid,
            COALESCE(NULLIF(quantum_status, ''), 'active') AS quantum_status,
            COALESCE(quantum_suspended, FALSE) AS quantum_suspended
     FROM users WHERE id = $1`,
    [userId]
  );
  if (!existing) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  if (String(existing.role || '').toLowerCase() === 'owner') {
    res.status(400).json({ error: 'Super Admin owner account cannot be suspended or frozen.' });
    return;
  }

  const { quantumFeePaid, quantumStatus, quantumSuspended, sendAlert } = req.body || {};

  let nextPaid = Number(existing.quantum_fee_paid || 0);
  if (quantumFeePaid !== undefined && String(quantumFeePaid).trim() !== '') {
    const parsed = Number(quantumFeePaid);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) {
      res.status(400).json({ error: 'Quantum fee paid must be a valid non-negative USD amount.' });
      return;
    }
    nextPaid = Number(parsed.toFixed(2));
  }

  let nextStatus = String(existing.quantum_status || 'active').toLowerCase();
  if (quantumStatus !== undefined) {
    const cand = String(quantumStatus).toLowerCase();
    if (!VALID_QUANTUM_BILLING_STATUSES.has(cand)) {
      res.status(400).json({ error: 'Invalid quantumStatus. Allowed: active, frozen, suspended.' });
      return;
    }
    nextStatus = cand;
  }

  const nextSuspended =
    quantumSuspended !== undefined
      ? Boolean(quantumSuspended)
      : nextStatus === 'frozen' || nextStatus === 'suspended';

  const updated = await queryOne<any>(
    `UPDATE users
     SET quantum_fee_paid = $1,
         quantum_status = $2,
         quantum_suspended = $3,
         updated_at = NOW()
     WHERE id = $4
     RETURNING id, email, full_name, role, quantum_fee_paid, quantum_status, quantum_suspended, updated_at`,
    [nextPaid, nextStatus, nextSuspended, userId]
  );

  // Immediately revoke active Quantum sessions if account is suspended
  if (nextStatus === 'suspended') {
    await revokeAllQuantumSessionsForUser(userId, ctx.userId, 'quantum_billing_suspended').catch(() => {});
  }

  let emailSent = false;
  if (sendAlert) {
    if (nextStatus === 'suspended') {
      emailSent = await sendQuantumSuspendedPaymentEmail(updated, { bypassCooldown: true }).catch(() => false);
    } else if (nextStatus === 'frozen' || nextSuspended) {
      emailSent = await sendQuantumFrozenScanReminderEmail(updated, { bypassCooldown: true }).catch(() => false);
    }
  }

  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'update_quantum_billing',
    'users',
    String(userId),
    { email: updated.email, quantumFeePaid: nextPaid, quantumStatus: nextStatus, quantumSuspended: nextSuspended, emailSent },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  const b = computeQuantumSubscriptionBalances(updated.quantum_fee_paid);
  res.json({
    ok: true,
    emailSent,
    account: {
      ...updated,
      monthly_fee_usd: b.monthlyUsd,
      balance_due_usd: b.balanceDueUsd,
      scanning_frozen: Boolean(updated.quantum_suspended) || nextStatus === 'frozen' || nextStatus === 'suspended',
    },
  });
});

router.post('/admin/quantum/billing/:userId/alert', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const userId = parsePositiveIntId(req.params.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid user ID required.' });
    return;
  }
  const account = await queryOne<any>(
    `SELECT id, email, full_name,
            COALESCE(quantum_fee_paid, 0) AS quantum_fee_paid,
            COALESCE(NULLIF(quantum_status, ''), 'active') AS quantum_status,
            COALESCE(quantum_suspended, FALSE) AS quantum_suspended
     FROM users WHERE id = $1`,
    [userId]
  );
  if (!account) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }

  const alertType = String(req.body?.type || account.quantum_status || 'frozen').toLowerCase();
  const sent =
    alertType === 'suspended'
      ? await sendQuantumSuspendedPaymentEmail(account, { bypassCooldown: true })
      : await sendQuantumFrozenScanReminderEmail(account, { bypassCooldown: true });

  await logAdminAction(
    ctx.userId,
    'send_quantum_billing_alert',
    'users',
    String(userId),
    { email: account.email, alertType, sent },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true, sent });
});

router.post('/admin/quantum/billing/bulk-update', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const userIds = parseIntIds(req.body?.userIds, 200);
  const nextStatus = String(req.body?.quantumStatus || '').toLowerCase();
  const sendAlerts = Boolean(req.body?.sendAlerts);

  if (userIds.length === 0 || !VALID_QUANTUM_BILLING_STATUSES.has(nextStatus)) {
    res.status(400).json({ error: 'Valid userIds array and quantumStatus (active/frozen/suspended) required.' });
    return;
  }
  const nextSuspended = nextStatus === 'frozen' || nextStatus === 'suspended';

  const updatedRows = await query<any>(
    `UPDATE users
     SET quantum_status = $1,
         quantum_suspended = $2,
         updated_at = NOW()
     WHERE id = ANY($3::int[]) AND LOWER(role) <> 'owner'
     RETURNING id, email, full_name, quantum_fee_paid, quantum_status, quantum_suspended`,
    [nextStatus, nextSuspended, userIds]
  );

  if (nextStatus === 'suspended') {
    for (const row of updatedRows) {
      await revokeAllQuantumSessionsForUser(Number(row.id), ctx.userId, 'quantum_billing_bulk_suspended').catch(() => {});
    }
  }

  let emailedCount = 0;
  if (sendAlerts && nextStatus !== 'active') {
    for (const row of updatedRows) {
      const ok =
        nextStatus === 'suspended'
          ? await sendQuantumSuspendedPaymentEmail(row, { bypassCooldown: true }).catch(() => false)
          : await sendQuantumFrozenScanReminderEmail(row, { bypassCooldown: true }).catch(() => false);
      if (ok) emailedCount += 1;
    }
  }

  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'bulk_update_quantum_billing',
    'users',
    String(updatedRows.length),
    { updatedCount: updatedRows.length, nextStatus, emailedCount },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true, updatedCount: updatedRows.length, emailedCount });
});

// =========================================================================
// 8. PERMANENT BULK DELETE ENDPOINTS (STORAGE CLEANUP)
// =========================================================================

router.post('/admin/quantum/predictions/bulk-delete', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const ids = parseStrIds(req.body?.ids, 500);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Provide at least one prediction ID to delete.' });
    return;
  }

  const deleted = await query<{ user_id: number; prediction_id: string }>(
    'DELETE FROM quantum_predictions WHERE prediction_id = ANY($1::text[]) RETURNING user_id, prediction_id',
    [ids]
  );
  const affectedUsers = new Set<number>();
  for (const row of deleted) affectedUsers.add(Number(row.user_id));
  for (const uid of affectedUsers) clearUserPredictionCache(uid);

  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'bulk_delete_quantum_predictions',
    'quantum_predictions',
    String(deleted.length),
    { requested: ids.length, deletedCount: deleted.length },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true, deletedCount: deleted.length });
});

router.post('/admin/quantum/analysis-sessions/bulk-delete', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const ids = parseIntIds(req.body?.ids, 500);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Provide at least one analysis session ID to delete.' });
    return;
  }

  const deleted = await query<{ id: number }>(
    'DELETE FROM analysis_sessions WHERE id = ANY($1::int[]) RETURNING id',
    [ids]
  );
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'bulk_delete_analysis_sessions',
    'analysis_sessions',
    String(deleted.length),
    { requested: ids.length, deletedCount: deleted.length },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true, deletedCount: deleted.length });
});

router.post('/admin/quantum/sessions/bulk-delete', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const jtis = parseStrIds(req.body?.ids, 500, /^qtm_[a-zA-Z0-9_-]+$/);
  if (jtis.length === 0) {
    res.status(400).json({ error: 'Provide at least one valid Quantum session ID to delete.' });
    return;
  }

  const deleted = await query<{ session_jti: string }>(
    'DELETE FROM quantum_sessions WHERE session_jti = ANY($1::text[]) RETURNING session_jti',
    [jtis]
  );
  invalidateQuantumSecurityCaches();
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'bulk_delete_quantum_sessions',
    'quantum_sessions',
    String(deleted.length),
    { requested: jtis.length, deletedCount: deleted.length },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true, deletedCount: deleted.length });
});

router.post('/admin/quantum/login-attempts/bulk-delete', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const ids = parseIntIds(req.body?.ids, 500);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Provide at least one login attempt ID to delete.' });
    return;
  }

  const deleted = await query<{ id: number }>(
    'DELETE FROM quantum_login_attempts WHERE id = ANY($1::int[]) RETURNING id',
    [ids]
  );
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'bulk_delete_quantum_login_attempts',
    'quantum_login_attempts',
    String(deleted.length),
    { requested: ids.length, deletedCount: deleted.length },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true, deletedCount: deleted.length });
});

router.post('/admin/quantum/devices/bulk-delete', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const ids = parseIntIds(req.body?.ids, 200);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Provide at least one device ID to delete.' });
    return;
  }

  const deletedCount = await withTransaction(async (client) => {
    const allowed = await client.query<{ id: number }>(
      "SELECT id FROM registered_devices WHERE id = ANY($1::int[]) AND device_uid LIKE 'QTM-%'",
      [ids]
    );
    const allowedIds = allowed.rows.map((r) => r.id);
    if (allowedIds.length === 0) return 0;
    for (const devId of allowedIds) {
      await revokeSessionsForDevice(devId, ctx.userId, 'device_bulk_deleted', undefined, client);
    }
    const delRes = await client.query<{ id: number }>(
      "DELETE FROM registered_devices WHERE id = ANY($1::int[]) AND device_uid LIKE 'QTM-%' RETURNING id",
      [allowedIds]
    );
    return delRes.rows.length;
  });

  invalidateAllDeviceCaches();
  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'bulk_delete_quantum_devices',
    'registered_devices',
    String(deletedCount),
    { requested: ids.length, deletedCount },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true, deletedCount });
});

const ALLOWED_QUANTUM_THEMES = new Set([
  'obsidian',
  'midnight-cyan',
  'emerald-desk',
  'amber-terminal',
  'slate-pro',
  'crimson-pulse',
]);
const ALLOWED_QUANTUM_ALIGNMENTS = new Set(['left', 'right', 'center', 'split', 'top-nav']);
const ALLOWED_QUANTUM_DENSITIES = new Set(['compact', 'standard', 'spacious']);
const ALLOWED_QUANTUM_PANEL_ORDERS = new Set(['scanner-first', 'chart-first', 'telemetry-first']);

// Super Admin ONLY: list per-account Quantum Analyser theme & alignment settings
router.get('/admin/quantum/appearance', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const search = String(req.query?.search || '').trim().toLowerCase();
  const params: any[] = [];
  let whereSql = '';
  if (search) {
    params.push(`%${search}%`);
    whereSql = 'WHERE LOWER(email) LIKE $1 OR LOWER(COALESCE(full_name, \'\')) LIKE $1';
  }
  const rows = await query<{
    id: number;
    email: string;
    full_name: string;
    role: string;
    status: string;
    quantum_ui_theme: string;
    quantum_ui_alignment: string;
    quantum_ui_accent: string;
    quantum_ui_density: string;
    quantum_ui_panel_order: string;
    last_login_at: string | null;
  }>(
    `SELECT id, email, COALESCE(full_name, '') AS full_name, role, status,
            COALESCE(NULLIF(quantum_ui_theme, ''), 'obsidian') AS quantum_ui_theme,
            COALESCE(NULLIF(quantum_ui_alignment, ''), 'left') AS quantum_ui_alignment,
            COALESCE(NULLIF(quantum_ui_accent, ''), '#10B981') AS quantum_ui_accent,
            COALESCE(NULLIF(quantum_ui_density, ''), 'standard') AS quantum_ui_density,
            COALESCE(NULLIF(quantum_ui_panel_order, ''), 'scanner-first') AS quantum_ui_panel_order,
            last_login_at
     FROM users
     ${whereSql}
     ORDER BY id ASC
     LIMIT 300`,
    params
  );

  res.json({
    ok: true,
    accounts: rows.map((r) => ({
      id: r.id,
      email: r.email,
      full_name: r.full_name,
      role: r.role,
      status: r.status,
      last_login_at: r.last_login_at,
      quantumUiConfig: {
        theme: ALLOWED_QUANTUM_THEMES.has(r.quantum_ui_theme) ? r.quantum_ui_theme : 'obsidian',
        alignment: ALLOWED_QUANTUM_ALIGNMENTS.has(r.quantum_ui_alignment) ? r.quantum_ui_alignment : 'left',
        accent: /^#[0-9a-fA-F]{6}$/.test(String(r.quantum_ui_accent || '').trim())
          ? String(r.quantum_ui_accent).trim().toUpperCase()
          : '#10B981',
        density: ALLOWED_QUANTUM_DENSITIES.has(r.quantum_ui_density) ? r.quantum_ui_density : 'standard',
        panelOrder: ALLOWED_QUANTUM_PANEL_ORDERS.has(r.quantum_ui_panel_order) ? r.quantum_ui_panel_order : 'scanner-first',
      },
    })),
  });
});

// Super Admin ONLY: update per-account Quantum Analyser theme & layout alignment
router.patch('/admin/quantum/appearance/:userId', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'Invalid user ID.' });
    return;
  }

  const rawTheme = req.body?.theme;
  const rawAlignment = req.body?.alignment;
  const rawAccent = req.body?.accent;
  const rawDensity = req.body?.density;
  const rawPanelOrder = req.body?.panelOrder;

  const updates: string[] = [];
  const params: any[] = [];
  const applied: Record<string, string> = {};

  if (rawTheme !== undefined) {
    const t = String(rawTheme).trim();
    if (!ALLOWED_QUANTUM_THEMES.has(t)) {
      res.status(400).json({ error: 'Invalid Quantum theme selection.' });
      return;
    }
    params.push(t);
    updates.push(`quantum_ui_theme = $${params.length}`);
    applied.theme = t;
  }

  if (rawAlignment !== undefined) {
    const a = String(rawAlignment).trim();
    if (!ALLOWED_QUANTUM_ALIGNMENTS.has(a)) {
      res.status(400).json({ error: 'Invalid Quantum alignment selection.' });
      return;
    }
    params.push(a);
    updates.push(`quantum_ui_alignment = $${params.length}`);
    applied.alignment = a;
  }

  if (rawAccent !== undefined) {
    const c = String(rawAccent).trim().toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(c)) {
      res.status(400).json({ error: 'Accent color must be a valid 6-digit hex code (e.g. #10B981).' });
      return;
    }
    params.push(c);
    updates.push(`quantum_ui_accent = $${params.length}`);
    applied.accent = c;
  }

  if (rawDensity !== undefined) {
    const d = String(rawDensity).trim();
    if (!ALLOWED_QUANTUM_DENSITIES.has(d)) {
      res.status(400).json({ error: 'Invalid Quantum density selection.' });
      return;
    }
    params.push(d);
    updates.push(`quantum_ui_density = $${params.length}`);
    applied.density = d;
  }

  if (rawPanelOrder !== undefined) {
    const p = String(rawPanelOrder).trim();
    if (!ALLOWED_QUANTUM_PANEL_ORDERS.has(p)) {
      res.status(400).json({ error: 'Invalid Quantum panel order selection.' });
      return;
    }
    params.push(p);
    updates.push(`quantum_ui_panel_order = $${params.length}`);
    applied.panelOrder = p;
  }

  if (updates.length === 0) {
    res.status(400).json({ error: 'Provide at least one appearance field to update.' });
    return;
  }

  params.push(userId);
  const updated = await queryOne<{
    id: number;
    email: string;
    quantum_ui_theme: string;
    quantum_ui_alignment: string;
    quantum_ui_accent: string;
    quantum_ui_density: string;
    quantum_ui_panel_order: string;
  }>(
    `UPDATE users
     SET ${updates.join(', ')}
     WHERE id = $${params.length}
     RETURNING id, email,
               COALESCE(NULLIF(quantum_ui_theme, ''), 'obsidian') AS quantum_ui_theme,
               COALESCE(NULLIF(quantum_ui_alignment, ''), 'left') AS quantum_ui_alignment,
               COALESCE(NULLIF(quantum_ui_accent, ''), '#10B981') AS quantum_ui_accent,
               COALESCE(NULLIF(quantum_ui_density, ''), 'standard') AS quantum_ui_density,
               COALESCE(NULLIF(quantum_ui_panel_order, ''), 'scanner-first') AS quantum_ui_panel_order`,
    params
  );

  if (!updated) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }

  invalidateQuantumAdminCache();
  await logAdminAction(
    ctx.userId,
    'update_quantum_account_appearance',
    'users',
    String(updated.id),
    { email: updated.email, ...applied },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({
    ok: true,
    userId: updated.id,
    email: updated.email,
    quantumUiConfig: {
      theme: updated.quantum_ui_theme,
      alignment: updated.quantum_ui_alignment,
      accent: updated.quantum_ui_accent,
      density: updated.quantum_ui_density,
      panelOrder: updated.quantum_ui_panel_order,
    },
  });
});

export default router;
