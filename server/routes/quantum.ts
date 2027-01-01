import crypto from 'node:crypto';
import { Router } from 'express';
import { query, queryOne, execute, requireDb, requireCoreDb, logAdminAction } from '../db.ts';
import { config, resolveValidatedRequestHost } from '../config.ts';
import { randomId } from '../crypto.ts';
import { hashPasswordArgon2id, verifyPasswordHash } from '../password-hash.ts';
import { derivWs } from '../deriv-client.ts';
import { CURATED_DERIV_INSTRUMENTS } from '../catalog.ts';
import {
  QUANTUM_SESSION_COOKIE,
  getQuantumCookieOptions,
  clearSessionCookieVariants,
  parseCookies,
  passesCsrfOriginCheck,
  requireAuth,
  requireQuantumAuth,
  setStrictNoCacheHeaders,
  signQuantumSessionToken,
  verifyJwtToken,
  type AuthRequest,
} from '../middleware/auth.ts';
import {
  DEVICE_COOKIE_NAME,
  createQuantumSessionRecord,
  getDeviceCookieOptions,
  invalidateAdminSecurityCaches,
  invalidateQuantumSecurityCaches,
  loadQuantumSecurityProfile,
  logDeviceActivity,
  resolveVerifiedDevice,
  revokeQuantumSessionByJti,
  sha256Hex,
  signDeviceCredentialToken,
} from '../rbac-device.ts';
import {
  computeQuantumSubscriptionBalances,
  sendQuantumFrozenScanReminderEmail,
  sendQuantumSuspendedPaymentEmail,
  sendUnregisteredJoinEmail,
} from '../billing-email.ts';

const router = Router();
const QUANTUM_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const getReqIp = (req: AuthRequest): string =>
  String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim();

router.use((_req, res, next) => {
  setStrictNoCacheHeaders(res);
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Host, Origin, Cookie');
  next();
});

// =========================================================================
// 0. QUANTUM ANALYSER DEVICE ENROLLMENT & DEVICE-BOUND AUTHENTICATION
//    (Mirrors exact Admin Console cryptographic device enrollment & login)
// =========================================================================

router.get('/quantum/devices/status', requireDb, async (req, res) => {
  const hostCheck = resolveValidatedRequestHost(req);
  const check = await resolveVerifiedDevice(req);
  if (!check.ok || !check.device) {
    res.json({
      verified: false,
      device: null,
      reason: check.reason,
      authorizedOrigin: hostCheck.valid ? hostCheck.host : null,
    });
    return;
  }
  res.json({
    verified: true,
    device: {
      verification_status: 'verified',
    },
    reason: 'verified',
    authorizedOrigin: hostCheck.valid ? hostCheck.host : null,
  });
});

router.post('/quantum/devices/enroll', requireDb, async (req: AuthRequest, res) => {
  if (!passesCsrfOriginCheck(req)) {
    res.status(403).json({ error: 'Cross-site request validation failed.', code: 'CSRF_ORIGIN_MISMATCH' });
    return;
  }
  const { enrollmentToken, email, password, deviceLabel, platform } = req.body || {};
  const cleanToken = String(enrollmentToken || '').trim();
  if (!cleanToken) {
    res.status(400).json({ error: 'One-time device enrollment token is required.' });
    return;
  }

  const tokenHash = sha256Hex(cleanToken);
  const ip = getReqIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 240);

  const dev = await queryOne<any>(
    `SELECT id, device_uid, device_name, device_type, platform, credential_hash,
            enrollment_expires_at, verification_status, is_active, revoked_at, owner_admin_id
     FROM registered_devices
     WHERE enrollment_token_hash = $1`,
    [tokenHash]
  );

  if (!dev) {
    res.status(401).json({ error: 'Invalid or already used device enrollment token.' });
    return;
  }
  if (!dev.is_active || dev.revoked_at || dev.verification_status === 'revoked') {
    res.status(403).json({ error: 'This device is no longer authorized.' });
    return;
  }
  if (dev.enrollment_expires_at && new Date(dev.enrollment_expires_at).getTime() < Date.now()) {
    res.status(401).json({ error: 'Device enrollment token has expired. Request a new token.' });
    return;
  }

  const isReplacement = Boolean(dev.credential_hash) || dev.verification_status === 're_enrollment_required';
  let verifiedActorId: number | null = null;

  if (isReplacement) {
    if (!email || !password) {
      res.status(403).json({
        error: 'Device replacement requires account email and password verification alongside the re-enrollment token.',
        code: 'REENROLL_CREDENTIALS_REQUIRED',
      });
      return;
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const acct = await queryOne<{ id: number; role: string; status: string; password_hash: string }>(
      'SELECT id, role, status, password_hash FROM users WHERE LOWER(TRIM(email)) = $1',
      [cleanEmail]
    );
    if (!acct || acct.status !== 'active') {
      res.status(403).json({ error: 'Valid active account credentials required for device replacement.' });
      return;
    }
    const pwRes = await verifyPasswordHash(String(password), acct.password_hash);
    if (!pwRes.valid) {
      res.status(401).json({ error: 'Password verification failed during device replacement.' });
      return;
    }
    if (acct.role !== 'owner') {
      const assigned = await queryOne<{ id: number }>(
        `SELECT id FROM quantum_device_assignments WHERE user_id = $1 AND device_id = $2 AND is_active = TRUE AND revoked_at IS NULL
         UNION
         SELECT id FROM admin_devices WHERE admin_user_id = $1 AND device_id = $2 AND is_active = TRUE AND revoked_at IS NULL
         LIMIT 1`,
        [acct.id, dev.id]
      );
      if (!assigned) {
        res.status(403).json({ error: 'This account is not assigned to the device being replaced.' });
        return;
      }
    }
    verifiedActorId = acct.id;
  }

  const rawSecret = randomId(32);
  const credentialHash = sha256Hex(rawSecret);

  const updated = await queryOne<any>(
    `UPDATE registered_devices
     SET credential_hash = $1,
         enrollment_token_hash = NULL,
         enrollment_expires_at = NULL,
         verification_status = 'verified',
         is_active = TRUE,
         enrolled_at = NOW(),
         last_seen_at = NOW(),
         last_ip = $2,
         user_agent_hint = $3,
         device_name = COALESCE(NULLIF($4, ''), device_name),
         platform = COALESCE(NULLIF($5, ''), platform),
         updated_at = NOW()
     WHERE id = $6
     RETURNING id, device_uid, device_name, device_type, platform, verification_status, is_active, enrolled_at`,
    [
      credentialHash,
      ip,
      ua,
      deviceLabel ? String(deviceLabel).trim().slice(0, 120) : '',
      platform ? String(platform).trim().slice(0, 40) : '',
      dev.id,
    ]
  );

  const signedCred = signDeviceCredentialToken(dev.device_uid, rawSecret);
  res.cookie(DEVICE_COOKIE_NAME, signedCred, getDeviceCookieOptions(req));
  invalidateAdminSecurityCaches({ deviceUid: dev.device_uid });

  await logDeviceActivity({
    deviceId: dev.id,
    adminUserId: verifiedActorId || dev.owner_admin_id,
    actorAdminId: verifiedActorId,
    eventType: isReplacement ? 'quantum_device_re_enrolled' : 'quantum_device_enrolled',
    ipAddress: ip,
    userAgent: ua,
    details: { deviceUid: dev.device_uid, isReplacement, source: 'quantum_analyser' },
  }).catch(() => {});

  await logAdminAction(
    verifiedActorId || dev.owner_admin_id || null,
    isReplacement ? 'quantum_device_re_enrolled' : 'quantum_device_enrolled',
    'registered_devices',
    String(dev.id),
    { deviceUid: dev.device_uid, isReplacement },
    { ipAddress: ip, actionResult: 'success', deviceId: dev.id }
  ).catch(() => {});

  res.json({ ok: true, device: updated });
});

router.post('/quantum/auth/login', requireCoreDb, async (req: AuthRequest, res) => {
  if (!passesCsrfOriginCheck(req)) {
    res.status(403).json({ error: 'Cross-site request validation failed.', code: 'CSRF_ORIGIN_MISMATCH' });
    return;
  }
  const { email, password } = req.body || {};
  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required' });
    return;
  }
  const cleanEmail = String(email).trim().toLowerCase();
  if (!QUANTUM_EMAIL_RE.test(cleanEmail)) {
    res.status(400).json({ error: 'Enter a valid email address' });
    return;
  }
  const ip = getReqIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 240);

  // Progressive rate limiting / temporary lockout (5 failures in 5 mins per IP or email)
  const failStats = await queryOne<{ cnt: number; oldest_at: string | null }>(
    `WITH last_success AS (
       SELECT COALESCE(MAX(created_at), '1970-01-01'::timestamptz) as ts
       FROM quantum_login_attempts
       WHERE success = TRUE
         AND (email = $1 OR ip_address = $2)
     )
     SELECT COUNT(*)::int as cnt, MIN(created_at)::text as oldest_at
     FROM quantum_login_attempts
     WHERE success = FALSE
       AND COALESCE(reason, '') <> 'rate_limited_lockout'
       AND created_at > NOW() - INTERVAL '5 minutes'
       AND created_at > (SELECT ts FROM last_success)
       AND (email = $1 OR ip_address = $2)`,
    [cleanEmail, ip]
  );

  if ((failStats?.cnt || 0) >= 5) {
    await execute(
      'INSERT INTO quantum_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
      [cleanEmail, ip, 'rate_limited_lockout']
    );
    const oldestMs = failStats?.oldest_at ? new Date(failStats.oldest_at).getTime() : NaN;
    const retryAfterSeconds = Number.isFinite(oldestMs)
      ? Math.max(1, Math.min(300, Math.ceil((oldestMs + 5 * 60 * 1000 - Date.now()) / 1000)))
      : 300;
    const waitMins = Math.floor(retryAfterSeconds / 60);
    const waitSecs = retryAfterSeconds % 60;
    const waitLabel = waitMins > 0 ? `${waitMins}m ${waitSecs}s` : `${waitSecs}s`;
    res.setHeader('Retry-After', String(retryAfterSeconds));
    res.status(429).json({
      error: `Too many failed login attempts. Temporary 5-minute security lockout active. Try again in ${waitLabel}.`,
      retryAfterSeconds,
    });
    return;
  }

  const user = await queryOne<any>(
    `SELECT id, email, full_name, role, status, locked_until, password_hash,
            COALESCE(email_verified, FALSE) AS email_verified,
            COALESCE(quantum_fee_paid, 0) AS quantum_fee_paid,
            COALESCE(NULLIF(quantum_status, ''), 'active') AS quantum_status,
            COALESCE(quantum_suspended, FALSE) AS quantum_suspended,
            COALESCE(access_quantum, TRUE) AS access_quantum,
            COALESCE(NULLIF(quantum_ui_theme, ''), 'obsidian') AS quantum_ui_theme,
            COALESCE(NULLIF(quantum_ui_alignment, ''), 'left') AS quantum_ui_alignment,
            COALESCE(NULLIF(quantum_ui_accent, ''), '#10B981') AS quantum_ui_accent,
            COALESCE(NULLIF(quantum_ui_density, ''), 'standard') AS quantum_ui_density,
            COALESCE(NULLIF(quantum_ui_panel_order, ''), 'scanner-first') AS quantum_ui_panel_order
     FROM users WHERE LOWER(TRIM(email)) = $1`,
    [cleanEmail]
  );
  if (!user) {
    await execute(
      'INSERT INTO quantum_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
      [cleanEmail, ip, 'unknown_email']
    );
    const dispatchResult = await sendUnregisteredJoinEmail({
      email: cleanEmail,
      attemptedSurface: 'Quantum Analyser',
      ipAddress: ip,
    }).catch(() => ({ attempted: true, dispatched: false, status: 'error' as const }));
    res.status(401).json({
      error: 'Email not verified. Please check your inbox for details from Quantum Analyser.',
      code: 'EMAIL_NOT_VERIFIED',
      email: cleanEmail,
      emailDispatch: {
        sent: dispatchResult.dispatched,
        status: dispatchResult.status,
      },
    });
    return;
  }
  if (user.status !== 'active') {
    await execute(
      'INSERT INTO quantum_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
      [cleanEmail, ip, `account_${user.status}`]
    );
    res.status(403).json({ error: `Account is ${user.status}` });
    return;
  }
  if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    await execute(
      'INSERT INTO quantum_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
      [cleanEmail, ip, 'account_locked']
    );
    res.status(403).json({ error: 'Account is temporarily locked by security controls.' });
    return;
  }
  if (String(user.role || '').toLowerCase() !== 'owner' && user.access_quantum === false) {
    await execute(
      'INSERT INTO quantum_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
      [cleanEmail, ip, 'quantum_access_disabled']
    );
    res.status(403).json({
      error: 'Quantum Analyser access is disabled for this account. Contact the administrator.',
      code: 'QUANTUM_ACCESS_DISABLED',
    });
    return;
  }
  if (String(user.role || '').toLowerCase() !== 'owner' && String(user.quantum_status || 'active').toLowerCase() === 'suspended') {
    const qBilling = computeQuantumSubscriptionBalances(user.quantum_fee_paid);
    await execute(
      'INSERT INTO quantum_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
      [cleanEmail, ip, 'quantum_billing_suspended']
    );
    void sendQuantumSuspendedPaymentEmail(user).catch(() => {});
    res.status(403).json({
      error: `Quantum Analyser access is suspended due to an unpaid $20 USD monthly fee ($${qBilling.effectiveDueUsd.toFixed(2)} USD due). A payment reminder has been sent to your email.`,
      code: 'QUANTUM_SUSPENDED',
      quantumBilling: {
        monthlyUsd: qBilling.monthlyUsd,
        paidUsd: qBilling.paidUsd,
        balanceDueUsd: qBilling.balanceDueUsd,
        status: 'suspended',
        scanningFrozen: true,
        suspended: true,
      },
    });
    return;
  }

  const { valid, needsRehash } = await verifyPasswordHash(String(password), user.password_hash);
  if (!valid) {
    await execute(
      'INSERT INTO quantum_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
      [cleanEmail, ip, 'bad_password']
    );
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }

  if (needsRehash) {
    const upgraded = await hashPasswordArgon2id(String(password));
    await execute('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [upgraded, user.id]);
  }

  if (String(user.role || '').toLowerCase() !== 'owner' && !user.email_verified) {
    await execute(
      'INSERT INTO quantum_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
      [cleanEmail, ip, 'unverified_email']
    );
    const dispatchResult = await sendUnregisteredJoinEmail({
      email: cleanEmail,
      attemptedSurface: 'Quantum Analyser',
      ipAddress: ip,
    }).catch(() => ({ attempted: true, dispatched: false, status: 'error' as const }));
    res.status(403).json({
      error: 'Email not verified. Please check your inbox for details from Quantum Analyser.',
      code: 'EMAIL_NOT_VERIFIED',
      email: cleanEmail,
      emailDispatch: {
        sent: dispatchResult.dispatched,
        status: dispatchResult.status,
      },
    });
    return;
  }

  invalidateQuantumSecurityCaches({ userId: user.id });
  const profile = await loadQuantumSecurityProfile(user.id);
  if (!profile) {
    res.status(403).json({ error: 'Quantum security profile unavailable.' });
    return;
  }

  const devCheck = await resolveVerifiedDevice(req);
  const boundDeviceId = devCheck.ok && devCheck.device ? devCheck.device.id : null;

  await execute('UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [user.id]);
  if (boundDeviceId) {
    await execute(
      'UPDATE registered_devices SET last_seen_at = NOW(), last_ip = $1, updated_at = NOW() WHERE id = $2',
      [ip, boundDeviceId]
    );
    await logDeviceActivity({
      deviceId: boundDeviceId,
      adminUserId: user.id,
      actorAdminId: user.id,
      eventType: 'quantum_login',
      ipAddress: ip,
      userAgent: ua,
      details: { role: profile.role },
    }).catch(() => {});
  }

  await execute(
    'INSERT INTO quantum_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, TRUE, $3)',
    [cleanEmail, ip, boundDeviceId ? `authenticated_dev_${boundDeviceId}` : 'authenticated']
  );

  const jti = await createQuantumSessionRecord({
    userId: user.id,
    deviceId: boundDeviceId,
    ipAddress: ip,
    userAgent: ua,
  });

  const token = signQuantumSessionToken(
    { id: user.id, email: user.email, role: user.role, jti, deviceId: boundDeviceId },
    '12h'
  );
  res.cookie(QUANTUM_SESSION_COOKIE, token, getQuantumCookieOptions(req));

  await logAdminAction(
    user.id,
    profile.isSuperAdmin ? 'quantum_owner_login' : 'quantum_operator_login',
    'quantum_sessions',
    jti,
    { email: cleanEmail, deviceId: boundDeviceId },
    { ipAddress: ip, actionResult: 'success', deviceId: boundDeviceId, sessionJti: jti }
  ).catch(() => {});

  const loginBilling = computeQuantumSubscriptionBalances(user.quantum_fee_paid);
  const loginQStatus = String(user.quantum_status || 'active').toLowerCase();
  res.json({
    ok: true,
    user: {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      role: user.role,
      status: user.status,
    },
    isSuperAdmin: profile.isSuperAdmin,
    quantumBilling: {
      monthlyUsd: loginBilling.monthlyUsd,
      paidUsd: loginBilling.paidUsd,
      balanceDueUsd: loginBilling.balanceDueUsd,
      status: loginQStatus,
      scanningFrozen: Boolean(user.quantum_suspended) || loginQStatus === 'frozen' || loginQStatus === 'suspended',
      suspended: loginQStatus === 'suspended',
    },
    quantumUiConfig: {
      theme: String(user.quantum_ui_theme || 'obsidian'),
      alignment: String(user.quantum_ui_alignment || 'left'),
      accent: /^#[0-9a-fA-F]{6}$/.test(String(user.quantum_ui_accent || '').trim())
        ? String(user.quantum_ui_accent).trim().toUpperCase()
        : '#10B981',
      density: String(user.quantum_ui_density || 'standard'),
      panelOrder: String(user.quantum_ui_panel_order || 'scanner-first'),
    },
    currentDevice: devCheck.ok && devCheck.device
      ? {
          id: devCheck.device.id,
          device_uid: devCheck.device.device_uid,
          device_name: devCheck.device.device_name,
          platform: devCheck.device.platform,
        }
      : null,
  });
});

router.get('/quantum/auth/me', requireDb, requireQuantumAuth, async (req: AuthRequest, res) => {
  const qCtx = req.quantumCtx!;
  const hostCheck = resolveValidatedRequestHost(req);
  const billRow = await queryOne<{
    quantum_fee_paid: number;
    quantum_status: string;
    quantum_suspended: boolean;
    quantum_ui_theme: string;
    quantum_ui_alignment: string;
    quantum_ui_accent: string;
    quantum_ui_density: string;
    quantum_ui_panel_order: string;
  }>(
    `SELECT COALESCE(quantum_fee_paid, 0) AS quantum_fee_paid,
            COALESCE(NULLIF(quantum_status, ''), 'active') AS quantum_status,
            COALESCE(quantum_suspended, FALSE) AS quantum_suspended,
            COALESCE(NULLIF(quantum_ui_theme, ''), 'obsidian') AS quantum_ui_theme,
            COALESCE(NULLIF(quantum_ui_alignment, ''), 'left') AS quantum_ui_alignment,
            COALESCE(NULLIF(quantum_ui_accent, ''), '#10B981') AS quantum_ui_accent,
            COALESCE(NULLIF(quantum_ui_density, ''), 'standard') AS quantum_ui_density,
            COALESCE(NULLIF(quantum_ui_panel_order, ''), 'scanner-first') AS quantum_ui_panel_order
     FROM users WHERE id = $1`,
    [qCtx.userId]
  );
  const qBilling = computeQuantumSubscriptionBalances(billRow?.quantum_fee_paid ?? 0);
  const qStatus = String(billRow?.quantum_status || 'active').toLowerCase();
  res.json({
    ok: true,
    user: {
      id: qCtx.userId,
      email: qCtx.email,
      full_name: qCtx.fullName,
      role: qCtx.role,
      status: 'active',
    },
    isSuperAdmin: qCtx.isSuperAdmin,
    quantumBilling: {
      monthlyUsd: qBilling.monthlyUsd,
      paidUsd: qBilling.paidUsd,
      balanceDueUsd: qBilling.balanceDueUsd,
      status: qStatus,
      scanningFrozen: Boolean(billRow?.quantum_suspended) || qStatus === 'frozen' || qStatus === 'suspended',
      suspended: qStatus === 'suspended',
    },
    quantumUiConfig: {
      theme: String(billRow?.quantum_ui_theme || 'obsidian'),
      alignment: String(billRow?.quantum_ui_alignment || 'left'),
      accent: /^#[0-9a-fA-F]{6}$/.test(String(billRow?.quantum_ui_accent || '').trim())
        ? String(billRow?.quantum_ui_accent).trim().toUpperCase()
        : '#10B981',
      density: String(billRow?.quantum_ui_density || 'standard'),
      panelOrder: String(billRow?.quantum_ui_panel_order || 'scanner-first'),
    },
    currentDevice: qCtx.device
      ? {
          id: qCtx.device.id,
          device_uid: qCtx.device.device_uid,
          device_name: qCtx.device.device_name,
          platform: qCtx.device.platform,
        }
      : null,
    sessionExpiresAt: qCtx.expiresAt,
    authorizedOrigin: hostCheck.valid ? hostCheck.host : null,
  });
});

router.post('/quantum/auth/logout', async (req, res) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[QUANTUM_SESSION_COOKIE];
    if (rawToken) {
      const decoded = verifyJwtToken(rawToken);
      if (decoded?.jti) {
        await revokeQuantumSessionByJti(decoded.jti, decoded.id, 'quantum_logout');
      }
    }
  } catch {
    // ignore malformed token during logout
  }
  clearSessionCookieVariants(res, QUANTUM_SESSION_COOKIE, req);
  res.json({ ok: true });
});

export const QUANTUM_VALIDITY_SECONDS = 90;

const ALLOWED_DIGITAL_OR_BOT_CONTRACTS = new Set([
  'DIGITOVER',
  'DIGITUNDER',
  'DIGITEVEN',
  'DIGITODD',
  'DIGITMATCH',
  'DIGITDIFF',
  'CALL',
  'PUT',
  'CALLE',
  'PUTE',
  'HIGHER',
  'LOWER',
  'ONETOUCH',
  'NOTOUCH',
  'EXPIRYRANGE',
  'EXPIRYMISS',
  'ENDSIN',
  'ENDSOUT',
  'ASIANU',
  'ASIAND',
  'RESETCALL',
  'RESETPUT',
  'TICKHIGH',
  'TICKLOW',
  'RUNHIGH',
  'RUNLOW',
  'ACCU',
  'MULTUP',
  'MULTDOWN',
]);

function getQuantumHmacSecret(): string {
  return `${config.jwtSecret}:quantum-analyser-v1`;
}

export function computeQuantumHmac(params: {
  predictionId: string;
  userId: number;
  instrument: string;
  contractType: string;
  barrier: string;
  duration: number;
  durationUnit: string;
  stake: number;
  generatedAtIso: string;
  expiresAtIso: string;
}): string {
  const payload = [
    params.predictionId,
    String(params.userId),
    params.instrument.trim(),
    params.contractType.trim().toUpperCase(),
    String(params.barrier ?? '').trim(),
    String(params.duration),
    params.durationUnit.trim().toLowerCase(),
    Number(params.stake).toFixed(2),
    params.generatedAtIso,
    params.expiresAtIso,
  ].join('|');
  return crypto.createHmac('sha256', getQuantumHmacSecret()).update(payload).digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const cleanA = String(a || '').trim().toLowerCase();
  const cleanB = String(b || '').trim().toLowerCase();
  if (!cleanA || cleanA.length !== cleanB.length || !/^[0-9a-f]+$/.test(cleanA)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(cleanA, 'hex'), Buffer.from(cleanB, 'hex'));
}

function inferDerivMarketMeta(symbol: string): {
  marketList: string;
  submarketList: string;
  tradeTypeCat: string;
  tradeTypeList: string;
} {
  const s = symbol.toUpperCase();
  let marketList = 'Derived';
  let submarketList = 'Continuous Indices';
  if (s.startsWith('FRX')) {
    if (s.includes('XAU') || s.includes('XAG')) {
      marketList = 'Commodities';
      submarketList = 'Metals';
    } else {
      marketList = 'Forex';
      submarketList = 'Major Pairs';
    }
  } else if (s.startsWith('CRY')) {
    marketList = 'Cryptocurrencies';
    submarketList = 'Cryptocurrencies';
  } else if (s.startsWith('OTC_')) {
    marketList = 'Stock Indices';
    submarketList = 'American Indices';
  } else if (s.startsWith('BOOM') || s.startsWith('CRASH')) {
    submarketList = 'Crash/Boom Indices';
  } else if (s.startsWith('JD')) {
    submarketList = 'Jump Indices';
  }
  return {
    marketList,
    submarketList,
    tradeTypeCat: 'Digits',
    tradeTypeList: 'Matches/Differs',
  };
}

function inferCategoryMeta(contractType: string): { category: string; subtype: string } {
  const ct = contractType.toUpperCase();
  if (ct === 'DIGITMATCH' || ct === 'DIGITDIFF') return { category: 'Digits', subtype: 'Matches/Differs' };
  if (ct === 'DIGITOVER' || ct === 'DIGITUNDER') return { category: 'Digits', subtype: 'Over/Under' };
  if (ct === 'DIGITEVEN' || ct === 'DIGITODD') return { category: 'Digits', subtype: 'Even/Odd' };
  if (ct === 'ACCU') return { category: 'Options', subtype: 'Accumulators' };
  if (ct === 'MULTUP' || ct === 'MULTDOWN') return { category: 'Multipliers', subtype: 'Up/Down' };
  if (ct === 'HIGHER' || ct === 'LOWER') return { category: 'Up/Down', subtype: 'Higher/Lower' };
  return { category: 'Up/Down', subtype: 'Rise/Fall' };
}

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getOppositeLeg(contractType: string): string {
  const ct = contractType.toUpperCase();
  const map: Record<string, string> = {
    DIGITDIFF: 'DIGITMATCH',
    DIGITMATCH: 'DIGITDIFF',
    DIGITOVER: 'DIGITUNDER',
    DIGITUNDER: 'DIGITOVER',
    DIGITEVEN: 'DIGITODD',
    DIGITODD: 'DIGITEVEN',
    CALL: 'PUT',
    PUT: 'CALL',
    HIGHER: 'LOWER',
    LOWER: 'HIGHER',
    MULTUP: 'MULTDOWN',
    MULTDOWN: 'MULTUP',
    ACCU: 'ACCU',
  };
  return map[ct] || ct;
}

export function buildSignedQuantumBotXml(pred: {
  prediction_id: string;
  instrument: string;
  contract_type: string;
  predicted_condition: string;
  barrier: string;
  duration: number;
  duration_unit: string;
  stake: number;
  probability: number;
  loss_risk_score: number;
  generated_at: string | Date;
  expires_at: string | Date;
  signature_hmac: string;
}): string {
  const symMeta = inferDerivMarketMeta(pred.instrument);
  const catMeta = inferCategoryMeta(pred.contract_type);
  const generatedIso = new Date(pred.generated_at).toISOString();
  const expiresIso = new Date(pred.expires_at).toISOString();
  const stakeStr = Number(pred.stake).toFixed(2);
  const takeProfitStr = Number(Math.max(1.5, pred.stake * 3.5)).toFixed(2);
  const stopLossStr = Number(Math.max(2.0, pred.stake * 2.5)).toFixed(2);
  const oppLeg = getOppositeLeg(pred.contract_type);

  return `<xml xmlns="https://developers.google.com/blockly/xml" is_dbot="true">
  <quantum_meta>
    <prediction_id>${escapeXml(pred.prediction_id)}</prediction_id>
    <instrument>${escapeXml(pred.instrument)}</instrument>
    <contract_type>${escapeXml(pred.contract_type)}</contract_type>
    <predicted_condition>${escapeXml(pred.predicted_condition)}</predicted_condition>
    <barrier>${escapeXml(pred.barrier)}</barrier>
    <duration>${escapeXml(String(pred.duration))}</duration>
    <duration_unit>${escapeXml(pred.duration_unit)}</duration_unit>
    <stake>${escapeXml(stakeStr)}</stake>
    <probability>${escapeXml(String(pred.probability))}</probability>
    <loss_risk_score>${escapeXml(String(pred.loss_risk_score))}</loss_risk_score>
    <generated_at>${escapeXml(generatedIso)}</generated_at>
    <expires_at>${escapeXml(expiresIso)}</expires_at>
    <signature_hmac>${escapeXml(pred.signature_hmac)}</signature_hmac>
  </quantum_meta>
  <variables>
    <variable>msgInfo</variable>
  </variables>
  <block type="trade_definition" id="trade_def_quantum" x="40" y="20">
    <field name="MARKET_LIST">${escapeXml(symMeta.marketList)}</field>
    <field name="SUBMARKET_LIST">${escapeXml(symMeta.submarketList)}</field>
    <field name="SYMBOL_LIST">${escapeXml(pred.instrument)}</field>
    <field name="TRADETYPECAT_LIST">${escapeXml(catMeta.category)}</field>
    <field name="TRADETYPE_LIST">${escapeXml(catMeta.subtype)}</field>
    <field name="TYPE_LIST">${escapeXml(pred.contract_type)}</field>
    <field name="CANDLEINTERVAL_LIST">1m</field>
    <field name="TIME_MACHINE_ENABLED">FALSE</field>
    <field name="RESTARTONERROR">TRUE</field>
    <field name="MARTINGALE">1.25</field>
    <field name="MAX_TRADES">3</field>
    <statement name="INITIALIZATION"></statement>
    <statement name="SUBMARKET">
      <block type="trade_definition_tradeoptions">
        <field name="DURATIONTYPE_LIST">${escapeXml(pred.duration_unit)}</field>
        <field name="DURATION">${escapeXml(String(pred.duration))}</field>
        <field name="PREDICTION">${escapeXml(pred.barrier || '0')}</field>
        <field name="AMOUNT">${escapeXml(stakeStr)}</field>
        <field name="GROWTHRATE">0.02</field>
      </block>
    </statement>
  </block>
  <block type="before_purchase" id="before_purchase_quantum" x="40" y="420">
    <statement name="BEFOREPURCHASE_STACK">
      <block type="notify">
        <field name="NOTIFICATION_TYPE">green</field>
        <field name="NOTIFICATION_SOUND">Silent</field>
        <field name="MSG_VAR">msgInfo</field>
      </block>
      <block type="controls_if">
        <field name="LEFT_VAR">tradeSide</field>
        <field name="OP">EQ</field>
        <field name="RIGHT_VAL">${escapeXml(pred.contract_type)}</field>
        <field name="THEN_PURCHASE">${escapeXml(pred.contract_type)}</field>
        <field name="ELSE_ENABLED">FALSE</field>
        <field name="ELSE_PURCHASE">${escapeXml(oppLeg)}</field>
        <statement name="DO0">
          <block type="purchase">
            <field name="PURCHASE_LIST">${escapeXml(pred.contract_type)}</field>
          </block>
        </statement>
      </block>
    </statement>
  </block>
  <block type="after_purchase" id="after_purchase_quantum" x="520" y="20">
    <statement name="AFTERPURCHASE_STACK">
      <block type="update_stake_and_side">
        <field name="CHECK_RESULT">win</field>
      </block>
      <block type="controls_if">
        <field name="CONTRACT_DETAIL">profit</field>
        <field name="ELSE_ENABLED">FALSE</field>
        <statement name="DO0">
          <block type="trade_again" />
        </statement>
      </block>
    </statement>
  </block>
</xml>`;
}

/**
 * Validates that raw XML text is well-formed (strict opening/closing tag stack,
 * rejects <!DOCTYPE / <!ENTITY XXE, and checks required Deriv Blockly tags).
 */
function parseAndValidateXmlStructure(rawXml: string): {
  ok: boolean;
  error?: string;
  blockTypes: Set<string>;
  fields: Map<string, string>;
  quantumMeta: Record<string, string> | null;
} {
  const xml = String(rawXml || '').trim();
  const emptyResult = (error: string) => ({
    ok: false,
    error,
    blockTypes: new Set<string>(),
    fields: new Map<string, string>(),
    quantumMeta: null,
  });

  if (!xml || xml.length > 250_000) {
    return emptyResult('XML file is empty or exceeds the 250KB upload limit.');
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    return emptyResult('XML external entity declarations (DOCTYPE / ENTITY) are blocked for security.');
  }
  if (/<script\b/i.test(xml)) {
    return emptyResult('Unsupported <script> elements detected inside XML.');
  }

  // Strip XML declaration and comments before structural tag stack verification
  let cleaned = xml
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  // Normalize <workspace>...</workspace> wrapper to <xml>...</xml>
  if (/^<workspace\b/i.test(cleaned) && /<\/workspace>\s*$/i.test(cleaned)) {
    cleaned = cleaned.replace(/^<workspace\b([^>]*)>/i, '<xml$1>').replace(/<\/workspace>\s*$/i, '</xml>');
  }

  // Support valid partial Deriv DBot workspace snippets (e.g. Digitiff.xml starting at <statement name="TRADE_OPTIONS">)
  if (!/^<xml\b/i.test(cleaned) && /^<(?:statement|block|variables)\b/i.test(cleaned)) {
    cleaned = `<xml xmlns="https://developers.google.com/blockly/xml" is_dbot="true">${cleaned}</xml>`;
  }

  if (!/^<xml\b/i.test(cleaned) || !/<\/xml>\s*$/i.test(cleaned)) {
    return emptyResult('Malformed Deriv Bot XML: root <xml>...</xml> element is missing.');
  }

  // Verify well-formed tag nesting via stack
  const tagRe = /<\/?([A-Za-z_][\w:.-]*)([^>]*)>/g;
  const stack: string[] = [];
  let match: RegExpExecArray | null;
  let tagCount = 0;

  while ((match = tagRe.exec(cleaned)) !== null) {
    tagCount++;
    const fullTag = match[0];
    const tagName = match[1].toLowerCase();
    const isClosing = fullTag.startsWith('</');
    const isSelfClosing = fullTag.endsWith('/>');

    if (isClosing) {
      const top = stack.pop();
      if (top !== tagName) {
        return emptyResult(`Malformed XML structure: unexpected closing tag </${tagName}>.`);
      }
    } else if (!isSelfClosing) {
      stack.push(tagName);
    }
  }

  if (tagCount < 3 || stack.length !== 0) {
    return emptyResult(`Malformed XML structure: unclosed tag <${stack[stack.length - 1] || 'unknown'}>.`);
  }

  // Extract block types
  const blockTypes = new Set<string>();
  const blockTypeRe = /<(?:block|shadow)\b[^>]*\btype=["']([^"']+)["']/gi;
  while ((match = blockTypeRe.exec(cleaned)) !== null) {
    blockTypes.add(match[1].trim().toLowerCase());
  }

  // Extract direct field values
  const fields = new Map<string, string>();
  const fieldRe = /<field\b[^>]*\bname=["']([^"']+)["'][^>]*>([^<]*)<\/field>/gi;
  while ((match = fieldRe.exec(cleaned)) !== null) {
    const k = match[1].trim().toUpperCase();
    const v = match[2].trim();
    if (k && v !== '' && !fields.has(k)) {
      fields.set(k, v);
    }
  }

  // Extract <value name="DURATION|AMOUNT|PREDICTION|TAKE_PROFIT|STOP_LOSS"><shadow|block><field name="NUM|TEXT">
  const valueShadowRe =
    /<value\b[^>]*\bname=["']([^"']+)["'][^>]*>\s*<(?:shadow|block)\b[^>]*>\s*<field\b[^>]*\bname=["'](?:NUM|TEXT)["'][^>]*>([^<]+)<\/field>/gi;
  while ((match = valueShadowRe.exec(cleaned)) !== null) {
    const k = match[1].trim().toUpperCase();
    const v = match[2].trim();
    if (k && v !== '' && !fields.has(k)) {
      fields.set(k, v);
    }
  }

  // Extract variables_set initialStake / martingale:initialStake / profitThreshold / lossThreshold / tradeSide / maxStake / Tick Count
  const varSetRe =
    /<block\b[^>]*type=["']variables_set["'][^>]*>\s*<field\b[^>]*name=["']VAR["'][^>]*>([^<]+)<\/field>[\s\S]*?<field\b[^>]*name=["'](?:NUM|TEXT|BOOL)["'][^>]*>([^<]+)<\/field>/gi;
  while ((match = varSetRe.exec(cleaned)) !== null) {
    const varName = match[1].trim().toLowerCase();
    const varVal = match[2].trim();
    if (varName && varVal !== '') {
      fields.set(`VAR:${varName}`, varVal);
    }
  }

  // Extract optional <quantum_meta>...</quantum_meta>
  let quantumMeta: Record<string, string> | null = null;
  const qmMatch = cleaned.match(/<quantum_meta>([\s\S]*?)<\/quantum_meta>/i);
  if (qmMatch) {
    quantumMeta = {};
    const inner = qmMatch[1];
    const childRe = /<([a-z_]+)>([^<]*)<\/\1>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = childRe.exec(inner)) !== null) {
      quantumMeta[cm[1].toLowerCase()] = cm[2].trim();
    }
  }

  const hasAnyBotBlock =
    blockTypes.has('trade_definition') ||
    blockTypes.has('trade') ||
    blockTypes.has('trade_definition_market') ||
    blockTypes.has('trade_definition_tradetype') ||
    blockTypes.has('trade_definition_contracttype') ||
    blockTypes.has('trade_definition_tradeoptions') ||
    blockTypes.has('trade_definition_accumulator') ||
    blockTypes.has('tradeoptions') ||
    blockTypes.has('before_purchase') ||
    blockTypes.has('after_purchase') ||
    blockTypes.has('purchase') ||
    blockTypes.size > 0;

  if (!hasAnyBotBlock) {
    return {
      ok: false,
      error: 'Unsupported or incomplete Deriv Bot XML: no Blockly <block> definitions found.',
      blockTypes,
      fields,
      quantumMeta,
    };
  }

  return { ok: true, blockTypes, fields, quantumMeta };
}

export interface CachedQuantumPrediction {
  prediction_id: string;
  user_id: number;
  user_email: string;
  instrument: string;
  contract_type: string;
  predicted_condition: string;
  barrier: string;
  predicted_digit: string;
  target_digit: string;
  duration: number;
  duration_unit: string;
  stake: number;
  probability: number;
  loss_risk_score: number;
  spot_price: number;
  source_tick_timestamp: string;
  generated_at: string;
  expires_at: string;
  stopped_at?: string | null;
  validity_status: string;
  signature_hmac: string;
  rationale: string;
  session_id?: number | null;
}

const predictionCacheByUserId = new Map<number, CachedQuantumPrediction[]>();

function normalizeEmail(email?: string | null): string {
  return String(email || '').trim().toLowerCase();
}

export async function recordQuantumPredictionEvent(
  userId: number,
  predictionId: string,
  eventType: string,
  details: Record<string, unknown> = {}
): Promise<void> {
  if (!userId) return;
  try {
    await execute(
      `INSERT INTO quantum_prediction_events (user_id, prediction_id, event_type, details_json)
       VALUES ($1, $2, $3, $4)`,
      [userId, String(predictionId || ''), eventType, JSON.stringify(details)]
    );
  } catch {
    // non-fatal audit logging
  }
}

export function clearUserPredictionCache(userId: number): void {
  if (userId > 0) {
    predictionCacheByUserId.delete(userId);
  }
}

export function cacheUserPrediction(pred: CachedQuantumPrediction): void {
  if (!pred.user_id || pred.user_id <= 0) return;
  const cleanEmail = normalizeEmail(pred.user_email);
  const now = Date.now();
  const entry: CachedQuantumPrediction = {
    ...pred,
    user_email: cleanEmail,
    predicted_digit: String(pred.predicted_digit ?? pred.barrier ?? ''),
    target_digit: String(pred.target_digit ?? ''),
    source_tick_timestamp: new Date(pred.source_tick_timestamp || pred.generated_at).toISOString(),
    generated_at: new Date(pred.generated_at).toISOString(),
    expires_at: new Date(pred.expires_at).toISOString(),
  };

  const prev = predictionCacheByUserId.get(entry.user_id) || [];
  const active = prev.filter(
    (p) =>
      p.prediction_id !== entry.prediction_id &&
      p.validity_status === 'VALID' &&
      !p.stopped_at &&
      new Date(p.expires_at).getTime() > now
  );
  predictionCacheByUserId.set(entry.user_id, [entry, ...active].slice(0, 12));
}

export function isPredictionFresh(pred: {
  source_tick_timestamp?: string | Date | null;
  generated_at: string | Date;
  expires_at: string | Date;
  stopped_at?: string | Date | null;
  validity_status?: string | null;
}): { valid: boolean; remainingSeconds: number; eligibility: 'VALID' | 'EXPIRED' } {
  const status = String(pred.validity_status || 'VALID').toUpperCase();
  if (status !== 'VALID' || pred.stopped_at) {
    return { valid: false, remainingSeconds: 0, eligibility: 'EXPIRED' };
  }
  const nowMs = Date.now();
  const genMs = new Date(pred.generated_at).getTime();
  const srcMs = pred.source_tick_timestamp ? new Date(pred.source_tick_timestamp).getTime() : genMs;
  const anchorMs = Number.isFinite(srcMs) && srcMs > 0 ? Math.min(srcMs, Number.isFinite(genMs) ? genMs : srcMs) : genMs;
  const expMs = new Date(pred.expires_at).getTime();
  const windowEndMs = Math.min(
    Number.isFinite(expMs) ? expMs : anchorMs + QUANTUM_VALIDITY_SECONDS * 1000,
    anchorMs + QUANTUM_VALIDITY_SECONDS * 1000
  );
  const remainingSeconds = Math.max(0, Math.floor((windowEndMs - nowMs) / 1000));
  const valid = remainingSeconds > 0;
  return {
    valid,
    remainingSeconds: valid ? remainingSeconds : 0,
    eligibility: valid ? 'VALID' : 'EXPIRED',
  };
}

export async function getPredictionByIdForUser(params: {
  userId: number;
  userEmail?: string | null;
  predictionId: string;
}): Promise<
  | (CachedQuantumPrediction & {
      execution_eligibility: 'VALID' | 'EXPIRED';
      remainingSeconds: number;
    })
  | null
> {
  const cleanId = String(params.predictionId || '').trim();
  const cleanEmail = normalizeEmail(params.userEmail);
  if (!cleanId || !params.userId) return null;

  const memMatch = (predictionCacheByUserId.get(params.userId) || []).find(
    (p) => p.prediction_id === cleanId && p.user_id === params.userId
  );

  const dbRow = await queryOne<any>(
    `SELECT prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
            COALESCE(NULLIF(predicted_digit, ''), barrier) as predicted_digit,
            COALESCE(target_digit, '') as target_digit,
            duration, duration_unit, stake, probability, loss_risk_score, spot_price,
            COALESCE(source_tick_timestamp, generated_at) as source_tick_timestamp,
            generated_at, expires_at, stopped_at, validity_status, signature_hmac, rationale, session_id
     FROM quantum_predictions
     WHERE prediction_id = $1 AND user_id = $2
     LIMIT 1`,
    [cleanId, params.userId]
  ).catch(() => null);

  const raw = dbRow || memMatch;
  if (!raw || Number(raw.user_id) !== Number(params.userId)) return null;

  const freshness = isPredictionFresh(raw);
  const normalized: CachedQuantumPrediction & {
    execution_eligibility: 'VALID' | 'EXPIRED';
    remainingSeconds: number;
  } = {
    ...raw,
    user_email: normalizeEmail(raw.user_email || cleanEmail),
    barrier: String(raw.barrier ?? ''),
    predicted_digit: String(raw.predicted_digit ?? raw.barrier ?? ''),
    target_digit: String(raw.target_digit ?? ''),
    source_tick_timestamp: new Date(raw.source_tick_timestamp || raw.generated_at).toISOString(),
    generated_at: new Date(raw.generated_at).toISOString(),
    expires_at: new Date(raw.expires_at).toISOString(),
    stopped_at: raw.stopped_at ? new Date(raw.stopped_at).toISOString() : null,
    validity_status: freshness.valid ? 'VALID' : raw.validity_status === 'STOPPED' ? 'STOPPED' : 'EXPIRED',
    execution_eligibility: freshness.eligibility,
    remainingSeconds: freshness.remainingSeconds,
  };
  if (freshness.valid) {
    cacheUserPrediction(normalized);
  }
  return normalized;
}

export async function getActivePredictionForUserEmail(params: {
  userId: number;
  userEmail?: string | null;
  symbol?: string;
  predictionId?: string | null;
}): Promise<CachedQuantumPrediction | null> {
  if (!params.userId) return null;
  const cleanEmail = normalizeEmail(params.userEmail);
  const targetSymbol = String(params.symbol || '').trim();
  const targetId = String(params.predictionId || '').trim();

  // Strict lock: when a specific predictionId is requested, NEVER substitute another prediction
  if (targetId) {
    const exact = await getPredictionByIdForUser({
      userId: params.userId,
      userEmail: cleanEmail,
      predictionId: targetId,
    });
    if (!exact || exact.execution_eligibility !== 'VALID') {
      return null;
    }
    return exact;
  }

  const pickBest = (list: CachedQuantumPrediction[]): CachedQuantumPrediction | null => {
    const valid = list.filter(
      (p) => p.user_id === params.userId && isPredictionFresh(p).valid
    );
    if (valid.length === 0) return null;
    if (targetSymbol) {
      const exactSym = valid.find((p) => p.instrument === targetSymbol);
      if (exactSym) return exactSym;
    }
    return valid[0] || null;
  };

  const memCandidates: CachedQuantumPrediction[] = predictionCacheByUserId.get(params.userId) || [];
  const memHit = pickBest(memCandidates);
  if (memHit) return memHit;

  const row = await queryOne<any>(
    `SELECT prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
            COALESCE(NULLIF(predicted_digit, ''), barrier) as predicted_digit,
            COALESCE(target_digit, '') as target_digit,
            duration, duration_unit, stake, probability, loss_risk_score, spot_price,
            COALESCE(source_tick_timestamp, generated_at) as source_tick_timestamp,
            generated_at, expires_at, stopped_at, validity_status, signature_hmac, rationale, session_id
     FROM quantum_predictions
     WHERE (user_id = $1 OR ($3 <> '' AND LOWER(user_email) = $3))
       AND validity_status = 'VALID'
       AND stopped_at IS NULL
       AND expires_at > NOW()
       AND COALESCE(source_tick_timestamp, generated_at) >= NOW() - INTERVAL '90 seconds'
     ORDER BY
       CASE WHEN $2 <> '' AND instrument = $2 THEN 0 ELSE 1 END,
       generated_at DESC
     LIMIT 1`,
    [params.userId, targetSymbol, cleanEmail]
  ).catch(() => null);

  if (!row) return null;
  const normalized: CachedQuantumPrediction = {
    ...row,
    user_email: normalizeEmail(row.user_email || cleanEmail),
    barrier: String(row.barrier ?? ''),
    predicted_digit: String(row.predicted_digit ?? row.barrier ?? ''),
    target_digit: String(row.target_digit ?? ''),
    source_tick_timestamp: new Date(row.source_tick_timestamp || row.generated_at).toISOString(),
    generated_at: new Date(row.generated_at).toISOString(),
    expires_at: new Date(row.expires_at).toISOString(),
    stopped_at: row.stopped_at ? new Date(row.stopped_at).toISOString() : null,
  };
  cacheUserPrediction(normalized);
  return normalized;
}

const lastExpireCheckByUser = new Map<number, number>();
let lastGlobalExpireCheckAt = 0;

export async function expireStaleQuantumPredictions(userId?: number, force = false): Promise<void> {
  const now = Date.now();
  if (userId) {
    if (!force && now - (lastExpireCheckByUser.get(userId) || 0) < 10_000) {
      return;
    }
    if (lastExpireCheckByUser.size > 1000) lastExpireCheckByUser.clear();
    lastExpireCheckByUser.set(userId, now);
    const expiredRows = await query<{ prediction_id: string }>(
      `UPDATE quantum_predictions
       SET validity_status = 'EXPIRED'
       WHERE user_id = $1
         AND validity_status = 'VALID'
         AND (
           expires_at <= NOW()
           OR COALESCE(source_tick_timestamp, generated_at) < NOW() - INTERVAL '90 seconds'
         )
       RETURNING prediction_id`,
      [userId]
    ).catch(() => []);
    for (const r of expiredRows) {
      await execute(
        `UPDATE analysis_sessions SET status = 'EXPIRED', updated_at = NOW()
         WHERE user_id = $1 AND active_prediction_id = $2 AND status = 'ACTIVE'`,
        [userId, r.prediction_id]
      ).catch(() => {});
      await recordQuantumPredictionEvent(userId, r.prediction_id, 'EXPIRED', { reason: '90_second_window_elapsed' });
    }
    const cached = predictionCacheByUserId.get(userId);
    if (cached && expiredRows.length > 0) {
      const expiredSet = new Set(expiredRows.map((e) => e.prediction_id));
      predictionCacheByUserId.set(
        userId,
        cached.filter((p) => !expiredSet.has(p.prediction_id))
      );
    }
  } else {
    if (!force && now - lastGlobalExpireCheckAt < 10_000) {
      return;
    }
    lastGlobalExpireCheckAt = now;
    await execute(
      `UPDATE quantum_predictions
       SET validity_status = 'EXPIRED'
       WHERE validity_status = 'VALID'
         AND (
           expires_at <= NOW()
           OR COALESCE(source_tick_timestamp, generated_at) < NOW() - INTERVAL '90 seconds'
         )`
    ).catch(() => {});
  }
}

export async function verifyAndConsumeQuantumPrediction(
  userId: number,
  predictionId: string,
  incrementExecution = false,
  userEmail?: string | null
): Promise<{
  valid: boolean;
  reason?: string;
  prediction?: any;
  remainingSeconds: number;
  execution_eligibility?: 'VALID' | 'EXPIRED';
}> {
  const cleanId = String(predictionId || '').trim();
  const cleanEmail = normalizeEmail(userEmail);
  if (!cleanId || !userId) {
    return { valid: false, reason: 'Quantum prediction ID is required.', remainingSeconds: 0, execution_eligibility: 'EXPIRED' };
  }

  await expireStaleQuantumPredictions(userId);

  const row = await queryOne<any>(
    `SELECT prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
            COALESCE(NULLIF(predicted_digit, ''), barrier) as predicted_digit,
            COALESCE(target_digit, '') as target_digit,
            duration, duration_unit, stake, probability, loss_risk_score, spot_price,
            COALESCE(source_tick_timestamp, generated_at) as source_tick_timestamp,
            generated_at, expires_at, stopped_at, validity_status, executed_count, signature_hmac, rationale, session_id
     FROM quantum_predictions
     WHERE prediction_id = $1 AND user_id = $2`,
    [cleanId, userId]
  );

  if (!row) {
    return {
      valid: false,
      reason: 'Quantum prediction record not found for your account.',
      remainingSeconds: 0,
      execution_eligibility: 'EXPIRED',
    };
  }

  const freshness = isPredictionFresh(row);

  if (!freshness.valid) {
    const newStatus = row.stopped_at || row.validity_status === 'STOPPED' ? 'STOPPED' : 'EXPIRED';
    if (row.validity_status === 'VALID') {
      await execute(
        `UPDATE quantum_predictions SET validity_status = $1 WHERE prediction_id = $2 AND user_id = $3`,
        [newStatus, cleanId, userId]
      );
      await recordQuantumPredictionEvent(userId, cleanId, newStatus, { reason: 'detected_expired_during_check' });
    }
    if (incrementExecution) {
      await recordQuantumPredictionEvent(userId, cleanId, 'BLOCKED_EXPIRED_TRADE', {
        validity_status: newStatus,
      });
    }
    return {
      valid: false,
      reason:
        newStatus === 'STOPPED'
          ? 'Quantum analysis session was stopped. Run a new Quantum scan before executing.'
          : 'Quantum prediction has expired after its 1m 30s (90s) validity window and is now EXPIRED. Starting instant gamble or run a new Quantum scan.',
      prediction: { ...row, validity_status: newStatus, execution_eligibility: 'EXPIRED' },
      remainingSeconds: 0,
      execution_eligibility: 'EXPIRED',
    };
  }

  const expectedHmac = computeQuantumHmac({
    predictionId: row.prediction_id,
    userId: row.user_id,
    instrument: row.instrument,
    contractType: row.contract_type,
    barrier: String(row.barrier ?? ''),
    duration: Number(row.duration),
    durationUnit: row.duration_unit,
    stake: Number(row.stake),
    generatedAtIso: new Date(row.generated_at).toISOString(),
    expiresAtIso: new Date(row.expires_at).toISOString(),
  });

  if (!timingSafeHexEqual(row.signature_hmac, expectedHmac)) {
    return {
      valid: false,
      reason: 'Quantum prediction signature mismatch.',
      remainingSeconds: 0,
      execution_eligibility: 'EXPIRED',
    };
  }

  if (incrementExecution) {
    await execute(
      `UPDATE quantum_predictions
       SET executed_count = executed_count + 1
       WHERE prediction_id = $1 AND user_id = $2`,
      [cleanId, userId]
    );
    await recordQuantumPredictionEvent(userId, cleanId, 'CONSUMED_BY_DBOT', {
      user_email: cleanEmail,
    });
  }

  return {
    valid: true,
    prediction: { ...row, execution_eligibility: 'VALID' },
    remainingSeconds: freshness.remainingSeconds,
    execution_eligibility: 'VALID',
  };
}

function selectMinimalLossSetup(
  symbol: string,
  prices: number[],
  pipSize: number,
  stake: number,
  previousDigit?: number | null,
  analysisMode: 'auto' | 'digit' | 'directional' = 'auto',
  requestedContractType = 'DIGITMATCH',
  requestedDuration = 1,
  requestedDurationUnit = 't'
): {
  contractType: string;
  predictedCondition: string;
  barrier: string;
  duration: number;
  durationUnit: string;
  probability: number;
  lossRiskScore: number;
  rationale: string;
  telemetry: {
    dataPoints: number;
    targetDigit: number;
    targetDigitPct: number;
    digitDistribution: Array<{ digit: number; count: number; pct: number }>;
    trend: string;
    momentum: string;
    volatility: string;
    pattern: string;
  };
} {
  const decimals = pipSize < 0.0001 ? 5 : pipSize < 0.001 ? 4 : pipSize < 0.01 ? 3 : 2;
  // Deterministic moving-window analysis over actual incoming market ticks (no random replacement)
  const recent = prices.slice(-Math.min(100, prices.length));
  const digits = recent.map((p) => {
    const s = p.toFixed(decimals);
    return Number(s[s.length - 1] || 0);
  });

  const counts = Array(10).fill(0);
  const recent20 = digits.slice(-20);
  const recent10 = digits.slice(-10);
  const recentCounts = Array(10).fill(0);
  const last10Counts = Array(10).fill(0);
  digits.forEach((d) => {
    counts[d] = (counts[d] || 0) + 1;
  });
  recent20.forEach((d) => {
    recentCounts[d] = (recentCounts[d] || 0) + 1;
  });
  recent10.forEach((d) => {
    last10Counts[d] = (last10Counts[d] || 0) + 1;
  });

  const n = Math.max(1, digits.length);
  const r20Len = Math.max(1, recent20.length);
  const r10Len = Math.max(1, recent10.length);

  // Score every digit 0-9 deterministically by multi-horizon frequency & short-term velocity
  const digitScores = Array.from({ length: 10 }, (_, d) => {
    const overallPct = (counts[d] / n) * 100;
    const shortPct = (recentCounts[d] / r20Len) * 100;
    const ultraShortPct = (last10Counts[d] / r10Len) * 100;
    const momentumBoost = shortPct * 0.45 + overallPct * 0.30 + ultraShortPct * 0.25;
    return { digit: d, overallPct, shortPct, momentumBoost };
  });

  const hotRanked = [...digitScores].sort(
    (a, b) => b.momentumBoost - a.momentumBoost || b.shortPct - a.shortPct || a.digit - b.digit
  );
  const coldRanked = [...digitScores].sort(
    (a, b) => a.momentumBoost - b.momentumBoost || a.shortPct - b.shortPct || a.digit - b.digit
  );

  const matchDigit =
    hotRanked.find((x) => previousDigit === null || previousDigit === undefined || x.digit !== previousDigit)?.digit ??
    hotRanked[0]?.digit ??
    0;
  const diffDigit =
    coldRanked.find((x) => previousDigit === null || previousDigit === undefined || x.digit !== previousDigit)?.digit ??
    coldRanked[0]?.digit ??
    0;

  // Pick optimal Over/Under barriers deterministically based on observed edge over fair probability
  const overCandidates = [0, 1, 2, 3, 4].map((b) => {
    const obsPct = (digits.filter((d) => d > b).length / n) * 100;
    const fairPct = (9 - b) * 10;
    return { barrier: b, obsPct, fairPct, edge: obsPct - fairPct };
  });
  overCandidates.sort((a, b) => b.edge - a.edge || a.barrier - b.barrier);
  const overBarrier = overCandidates[0].barrier;
  const overPct = overCandidates[0].obsPct;

  const underCandidates = [5, 6, 7, 8, 9].map((b) => {
    const obsPct = (digits.filter((d) => d < b).length / n) * 100;
    const fairPct = b * 10;
    return { barrier: b, obsPct, fairPct, edge: obsPct - fairPct };
  });
  underCandidates.sort((a, b) => b.edge - a.edge || b.barrier - a.barrier);
  const underBarrier = underCandidates[0].barrier;
  const underPct = underCandidates[0].obsPct;

  const evenCount = digits.filter((d) => d % 2 === 0).length;
  const evenPct = (evenCount / n) * 100;
  const oddPct = 100 - evenPct;

  // Market regime stats & directional EMA/RSI from live tick prices
  const last10 = recent.slice(-10);
  const prev10 = recent.slice(-20, -10);
  const avg10 = last10.reduce((a, b) => a + b, 0) / Math.max(1, last10.length);
  const avgPrev10 = prev10.length
    ? prev10.reduce((a, b) => a + b, 0) / prev10.length
    : avg10;
  const ema5Slice = recent.slice(-5);
  const ema15Slice = recent.slice(-15);
  const ema5 = ema5Slice.reduce((a, b) => a + b, 0) / Math.max(1, ema5Slice.length);
  const ema15 = ema15Slice.reduce((a, b) => a + b, 0) / Math.max(1, ema15Slice.length);
  const lastSpot = recent[recent.length - 1] || avg10;
  const firstSpot = recent[0] || lastSpot;
  const priceDiffs = recent.slice(1).map((v, i) => Math.abs(v - recent[i]));
  const avgStep = priceDiffs.reduce((a, b) => a + b, 0) / Math.max(1, priceDiffs.length);
  const volRatio = lastSpot > 0 ? (avgStep / lastSpot) * 10000 : 0;

  let rises = 0;
  let falls = 0;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i < recent.length; i++) {
    const diff = recent[i] - recent[i - 1];
    if (diff >= 0) rises++;
    else falls++;
    if (i >= recent.length - 14) {
      if (diff > 0) gains += diff;
      else losses += Math.abs(diff);
    }
  }
  const risePct = (rises / Math.max(1, rises + falls)) * 100;
  const fallPct = 100 - risePct;
  const rs = losses === 0 ? 75 : gains / losses;
  const rsi14 = 100 - 100 / (1 + rs);

  const trend =
    ema5 > ema15 * 1.00005 || avg10 > avgPrev10 * 1.0001
      ? 'Uptrend'
      : ema5 < ema15 * 0.99995 || avg10 < avgPrev10 * 0.9999
        ? 'Downtrend'
        : 'Sideways';
  const momentumDiff = Math.abs(lastSpot - avg10);
  const momentum =
    momentumDiff > avgStep * 1.6 ? 'Strong' : momentumDiff > avgStep * 0.7 ? 'Moderate' : 'Steady';
  const volatility = volRatio > 8 ? 'High' : volRatio > 2.5 ? 'Moderate' : 'Low';
  const pattern =
    lastSpot >= firstSpot && (risePct >= 52 || evenPct >= 50)
      ? 'Bullish'
      : lastSpot < firstSpot && (fallPct >= 52 || oddPct > 50)
        ? 'Bearish'
        : avg10 >= avgPrev10
          ? 'Accumulation'
          : 'Distribution';

  const digitDistribution = counts.map((c, d) => ({
    digit: d,
    count: c,
    pct: Number(((c / n) * 100).toFixed(1)),
  }));

  const cleanUnit = ['t', 's', 'm'].includes(String(requestedDurationUnit || '').toLowerCase())
    ? String(requestedDurationUnit).toLowerCase()
    : 't';
  const cleanDuration =
    cleanUnit === 't'
      ? Math.max(1, Math.min(10, Math.floor(Number(requestedDuration) || 1)))
      : Math.max(1, Math.min(60, Math.floor(Number(requestedDuration) || 1)));

  const diffFreq = counts[diffDigit] || 0;
  const diffPct = ((n - diffFreq) / n) * 100;
  const diffScore = Number(Math.min(95.4, Math.max(76.0, diffPct * 0.96)).toFixed(2));

  const matchFreq = counts[matchDigit] || 0;
  const matchPct = (matchFreq / n) * 100;
  const matchScore = Number(
    Math.min(93.8, Math.max(68.0, 66 + matchPct * 1.45)).toFixed(2)
  );

  const overFair = Math.max(10, (9 - overBarrier) * 10);
  const overEdge = overPct - overFair;
  const overScore = Number(Math.min(93.8, Math.max(58.0, overPct + Math.max(-4, overEdge * 0.85))).toFixed(2));

  const underFair = Math.max(10, underBarrier * 10);
  const underEdge = underPct - underFair;
  const underScore = Number(Math.min(93.8, Math.max(58.0, underPct + Math.max(-4, underEdge * 0.85))).toFixed(2));

  const evenScore = Number(
    Math.min(91.4, Math.max(52.0, evenPct >= 52 ? 60 + (evenPct - 50) * 1.4 : evenPct)).toFixed(2)
  );
  const oddScore = Number(
    Math.min(91.4, Math.max(52.0, oddPct >= 52 ? 60 + (oddPct - 50) * 1.4 : oddPct)).toFixed(2)
  );

  const isBull = ema5 > ema15 || (ema5 === ema15 && risePct >= fallPct);
  const dirDominance = Math.max(risePct, fallPct);
  const dirProb = Number(
    Math.min(
      93.4,
      Math.max(
        59.0,
        dirDominance + (momentum === 'Strong' ? 12 : momentum === 'Moderate' ? 7 : 3) + (isBull ? rsi14 - 50 : 50 - rsi14) * 0.25
      )
    ).toFixed(2)
  );
  const riseScore = Number(
    Math.min(93.4, Math.max(52.0, risePct + (momentum === 'Strong' ? 8 : 4) + (rsi14 - 50) * 0.25)).toFixed(2)
  );
  const fallScore = Number(
    Math.min(93.4, Math.max(52.0, fallPct + (momentum === 'Strong' ? 8 : 4) + (50 - rsi14) * 0.25)).toFixed(2)
  );

  const exactReq = String(requestedContractType || 'DIGITMATCH').toUpperCase().trim();
  const discoveredDigit =
    exactReq === 'DIGITDIFF'
      ? diffDigit
      : exactReq === 'DIGITOVER'
        ? overBarrier
        : exactReq === 'DIGITUNDER'
          ? underBarrier
          : matchDigit;

  const telemetry = {
    dataPoints: n,
    targetDigit: discoveredDigit,
    targetDigitPct: Number((((counts[discoveredDigit] || 0) / n) * 100).toFixed(1)),
    digitDistribution,
    trend,
    momentum,
    volatility,
    pattern,
  };

  // When an explicit contract is requested, evaluate & return that EXACT contract type (never flip Even<->Odd or Matches<->Differs)
  if (exactReq !== 'AUTO' && ALLOWED_DIGITAL_OR_BOT_CONTRACTS.has(exactReq)) {
    if (exactReq === 'DIGITMATCH') {
      return {
        contractType: 'DIGITMATCH',
        predictedCondition: `Exit last digit MATCHES ${matchDigit}`,
        barrier: String(matchDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: matchScore,
        lossRiskScore: Number((100 - matchScore).toFixed(2)),
        rationale: `Simulated moving-market sweep across ${n} ${symbol} ticks selected digit ${matchDigit} (${matchFreq}/${n} hits, ${matchPct.toFixed(1)}% cluster density).`,
        telemetry,
      };
    }
    if (exactReq === 'DIGITDIFF') {
      return {
        contractType: 'DIGITDIFF',
        predictedCondition: `Exit last digit DIFFERS from ${diffDigit}`,
        barrier: String(diffDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: diffScore,
        lossRiskScore: Number((100 - diffScore).toFixed(2)),
        rationale: `Moving-market dispersion scan on ${symbol} selected digit ${diffDigit} (${diffFreq}/${n} hits, ${diffPct.toFixed(1)}% non-match window).`,
        telemetry,
      };
    }
    if (exactReq === 'DIGITEVEN') {
      return {
        contractType: 'DIGITEVEN',
        predictedCondition: 'Exit last digit is EVEN',
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: evenScore,
        lossRiskScore: Number((100 - evenScore).toFixed(2)),
        rationale: `Moving-market Even parity scan on ${symbol}: ${evenCount}/${n} ticks closed even (${evenPct.toFixed(1)}%). Predicted digit: ${discoveredDigit}.`,
        telemetry,
      };
    }
    if (exactReq === 'DIGITODD') {
      return {
        contractType: 'DIGITODD',
        predictedCondition: 'Exit last digit is ODD',
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: oddScore,
        lossRiskScore: Number((100 - oddScore).toFixed(2)),
        rationale: `Moving-market Odd parity scan on ${symbol}: ${n - evenCount}/${n} ticks closed odd (${oddPct.toFixed(1)}%). Predicted digit: ${discoveredDigit}.`,
        telemetry,
      };
    }
    if (exactReq === 'DIGITOVER') {
      return {
        contractType: 'DIGITOVER',
        predictedCondition: `Exit last digit OVER ${overBarrier}`,
        barrier: String(overBarrier),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: overScore,
        lossRiskScore: Number((100 - overScore).toFixed(2)),
        rationale: `Moving-market Over ${overBarrier} scan on ${symbol}: ${overPct.toFixed(1)}% observed vs ${overFair.toFixed(0)}% baseline across ${n} ticks.`,
        telemetry,
      };
    }
    if (exactReq === 'DIGITUNDER') {
      return {
        contractType: 'DIGITUNDER',
        predictedCondition: `Exit last digit UNDER ${underBarrier}`,
        barrier: String(underBarrier),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: underScore,
        lossRiskScore: Number((100 - underScore).toFixed(2)),
        rationale: `Moving-market Under ${underBarrier} scan on ${symbol}: ${underPct.toFixed(1)}% observed vs ${underFair.toFixed(0)}% baseline across ${n} ticks.`,
        telemetry,
      };
    }
    if (exactReq === 'CALL') {
      return {
        contractType: 'CALL',
        predictedCondition: 'Spot closes HIGHER than entry (Rise)',
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: riseScore,
        lossRiskScore: Number((100 - riseScore).toFixed(2)),
        rationale: `Moving-market Rise scan on ${symbol}: spot ${lastSpot.toFixed(decimals)} vs EMA5 ${ema5.toFixed(decimals)} / EMA15 ${ema15.toFixed(decimals)} (${risePct.toFixed(1)}% up ticks · RSI ${rsi14.toFixed(1)} · Digit ${discoveredDigit}).`,
        telemetry,
      };
    }
    if (exactReq === 'PUT') {
      return {
        contractType: 'PUT',
        predictedCondition: 'Spot closes LOWER than entry (Fall)',
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: fallScore,
        lossRiskScore: Number((100 - fallScore).toFixed(2)),
        rationale: `Moving-market Fall scan on ${symbol}: spot ${lastSpot.toFixed(decimals)} vs EMA5 ${ema5.toFixed(decimals)} / EMA15 ${ema15.toFixed(decimals)} (${fallPct.toFixed(1)}% down ticks · RSI ${rsi14.toFixed(1)} · Digit ${discoveredDigit}).`,
        telemetry,
      };
    }
    if (exactReq === 'TICKHIGH') {
      return {
        contractType: 'TICKHIGH',
        predictedCondition: 'Selected tick reaches HIGHEST of 5 ticks',
        barrier: String(discoveredDigit),
        duration: 5,
        durationUnit: 't',
        probability: riseScore,
        lossRiskScore: Number((100 - riseScore).toFixed(2)),
        rationale: `Moving-market High Tick scan on ${symbol}: bullish impulse (${risePct.toFixed(1)}% up ticks · ${momentum} momentum · RSI ${rsi14.toFixed(1)} · Digit ${discoveredDigit}).`,
        telemetry,
      };
    }
    if (exactReq === 'TICKLOW') {
      return {
        contractType: 'TICKLOW',
        predictedCondition: 'Selected tick reaches LOWEST of 5 ticks',
        barrier: String(discoveredDigit),
        duration: 5,
        durationUnit: 't',
        probability: fallScore,
        lossRiskScore: Number((100 - fallScore).toFixed(2)),
        rationale: `Moving-market Low Tick scan on ${symbol}: bearish pullback (${fallPct.toFixed(1)}% down ticks · ${momentum} momentum · RSI ${rsi14.toFixed(1)} · Digit ${discoveredDigit}).`,
        telemetry,
      };
    }
    return {
      contractType: exactReq,
      predictedCondition: `${exactReq} scan on ${symbol}`,
      barrier: String(matchDigit),
      duration: cleanDuration,
      durationUnit: cleanUnit,
      probability: dirProb,
      lossRiskScore: Number((100 - dirProb).toFixed(2)),
      rationale: `Moving-market ${exactReq} scan on ${symbol}: spot ${lastSpot.toFixed(decimals)} (${trend}, ${volatility} volatility).`,
      telemetry,
    };
  }

  // AUTO mode fallback — Continuous Volatility / Jump / Daily Reset indices support Deriv digit contracts
  const supportsDigitContracts = /^(1HZ|R_|JD|RDBULL|RDBEAR)/i.test(symbol);
  if (supportsDigitContracts && analysisMode !== 'directional') {
    const pickEven = evenPct >= oddPct;
    const parityDominance = Math.max(evenPct, oddPct);
    const parityScore = Number(
      Math.min(90.8, Math.max(52.0, parityDominance >= 54 ? 62 + (parityDominance - 50) * 1.4 : parityDominance)).toFixed(2)
    );

    const candidates: Array<{
      contractType: string;
      predictedCondition: string;
      barrier: string;
      duration: number;
      durationUnit: string;
      probability: number;
      lossRiskScore: number;
      rationale: string;
    }> = [
      {
        contractType: 'DIGITMATCH',
        predictedCondition: `Exit last digit MATCHES ${matchDigit}`,
        barrier: String(matchDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: matchScore,
        lossRiskScore: Number((100 - matchScore).toFixed(2)),
        rationale: `Moving-market digit ${matchDigit} cluster ${matchPct.toFixed(1)}% across ${n} ticks on ${symbol}.`,
      },
      {
        contractType: 'DIGITDIFF',
        predictedCondition: `Exit last digit DIFFERS from ${diffDigit}`,
        barrier: String(diffDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: diffScore,
        lossRiskScore: Number((100 - diffScore).toFixed(2)),
        rationale: `Digit ${diffDigit} appeared ${counts[diffDigit] || 0}/${n} recent ticks on ${symbol}. Observed non-match rate ${diffPct.toFixed(1)}%.`,
      },
      {
        contractType: 'DIGITOVER',
        predictedCondition: `Exit last digit OVER ${overBarrier}`,
        barrier: String(overBarrier),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: overScore,
        lossRiskScore: Number((100 - overScore).toFixed(2)),
        rationale: `Digits OVER ${overBarrier} hit ${overPct.toFixed(1)}% vs ${overFair.toFixed(0)}% baseline over ${n} ticks on ${symbol}.`,
      },
      {
        contractType: 'DIGITUNDER',
        predictedCondition: `Exit last digit UNDER ${underBarrier}`,
        barrier: String(underBarrier),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: underScore,
        lossRiskScore: Number((100 - underScore).toFixed(2)),
        rationale: `Digits UNDER ${underBarrier} hit ${underPct.toFixed(1)}% vs ${underFair.toFixed(0)}% baseline over ${n} ticks on ${symbol}.`,
      },
      {
        contractType: pickEven ? 'DIGITEVEN' : 'DIGITODD',
        predictedCondition: `Exit last digit is ${pickEven ? 'EVEN' : 'ODD'}`,
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: parityScore,
        lossRiskScore: Number((100 - parityScore).toFixed(2)),
        rationale: `${pickEven ? 'Even' : 'Odd'} parity skew at ${parityDominance.toFixed(1)}% over ${n} ticks on ${symbol}. Predicted digit: ${discoveredDigit}.`,
      },
    ];

    if (analysisMode === 'auto' && dirDominance >= 58) {
      candidates.push({
        contractType: isBull ? 'CALL' : 'PUT',
        predictedCondition: isBull ? 'Spot closes HIGHER than entry (Rise)' : 'Spot closes LOWER than entry (Fall)',
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: dirProb,
        lossRiskScore: Number((100 - dirProb).toFixed(2)),
        rationale: `${isBull ? 'Bullish' : 'Bearish'} EMA5/EMA15 + RSI(${rsi14.toFixed(0)}) confluence on ${symbol} (${dirDominance.toFixed(1)}% directional ticks · Digit ${discoveredDigit}).`,
      });
    }

    candidates.sort((a, b) => b.probability - a.probability);
    const best = candidates[0];
    return {
      ...best,
      telemetry,
    };
  }

  // Forex / Commodities / Crypto / Boom & Crash / Step / Directional mode -> Rise/Fall prediction
  const isSynthetic = /^(1HZ|R_|JD|BOOM|CRASH|STPIDX|RDBULL|RDBEAR)/i.test(symbol);
  return {
    contractType: isBull ? 'CALL' : 'PUT',
    predictedCondition: isBull ? 'Spot closes HIGHER than entry (Rise)' : 'Spot closes LOWER than entry (Fall)',
    barrier: String(discoveredDigit),
    duration: isSynthetic ? 5 : 15,
    durationUnit: isSynthetic ? 't' : 'm',
    probability: dirProb,
    lossRiskScore: Number((100 - dirProb).toFixed(2)),
    rationale: `Directional momentum scan on ${symbol}: spot ${lastSpot.toFixed(decimals)} vs EMA5 ${ema5.toFixed(decimals)} / EMA15 ${ema15.toFixed(decimals)} (${isBull ? 'Rise' : 'Fall'} · RSI ${rsi14.toFixed(1)} · Digit ${discoveredDigit}). Stake $${stake.toFixed(2)}.`,
    telemetry,
  };
}

// 1. Run Quantum Analyser statistical scan & persist 90s (1m 30s) HMAC-signed prediction per user
router.post('/quantum/scan', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const userEmail = normalizeEmail(req.user!.email);
  const requestedSymbol = String(req.body?.symbol || '1HZ100V').trim();

  // Separate $20 USD Quantum Analyser billing enforcement: freeze/suspend scanning for unpaid accounts
  const qAccount = await queryOne<{
    id: number;
    email: string;
    full_name: string;
    role: string;
    quantum_fee_paid: number;
    quantum_status: string;
    quantum_suspended: boolean;
  }>(
    `SELECT id, email, full_name, role,
            COALESCE(quantum_fee_paid, 0) AS quantum_fee_paid,
            COALESCE(NULLIF(quantum_status, ''), 'active') AS quantum_status,
            COALESCE(quantum_suspended, FALSE) AS quantum_suspended
     FROM users WHERE id = $1`,
    [userId]
  );
  if (qAccount && String(qAccount.role || '').toLowerCase() !== 'owner') {
    const qStatus = String(qAccount.quantum_status || 'active').toLowerCase();
    const isFrozen = Boolean(qAccount.quantum_suspended) || qStatus === 'frozen' || qStatus === 'suspended';
    if (isFrozen) {
      const qBilling = computeQuantumSubscriptionBalances(qAccount.quantum_fee_paid);
      if (qStatus === 'suspended') {
        void sendQuantumSuspendedPaymentEmail(qAccount).catch(() => {});
      } else {
        void sendQuantumFrozenScanReminderEmail(qAccount, { symbol: requestedSymbol }).catch(() => {});
      }
      res.status(403).json({
        error:
          qStatus === 'suspended'
            ? `Quantum Analyser access is suspended due to an unpaid $20 USD monthly fee ($${qBilling.effectiveDueUsd.toFixed(2)} USD due). Payment instructions have been emailed.`
            : `Quantum scanning is frozen due to an unpaid $20 USD monthly fee ($${qBilling.effectiveDueUsd.toFixed(2)} USD due). A payment reminder has been emailed.`,
        code: qStatus === 'suspended' ? 'QUANTUM_SUSPENDED' : 'QUANTUM_SCAN_FROZEN',
        quantumBilling: {
          monthlyUsd: qBilling.monthlyUsd,
          paidUsd: qBilling.paidUsd,
          balanceDueUsd: qBilling.balanceDueUsd,
          status: qStatus,
          scanningFrozen: true,
          suspended: qStatus === 'suspended',
        },
      });
      return;
    }
  }

  const stake = Number(Math.max(0.5, Math.min(5000, Number(req.body?.stake || 1))).toFixed(2));
  const rawPrevDigit = req.body?.previousDigit;
  const previousDigit =
    rawPrevDigit !== undefined && rawPrevDigit !== null && rawPrevDigit !== '' && Number.isInteger(Number(rawPrevDigit))
      ? Math.max(0, Math.min(9, Number(rawPrevDigit)))
      : null;
  const rawTargetDigit = req.body?.targetDigit;
  const targetDigit =
    rawTargetDigit !== undefined && rawTargetDigit !== null && rawTargetDigit !== '' && /^\d$/.test(String(rawTargetDigit).trim())
      ? String(rawTargetDigit).trim()
      : '';
  const analysisMode =
    req.body?.analysisMode === 'directional' || req.body?.analysisMode === 'digit'
      ? req.body.analysisMode
      : 'auto';
  const requestedContractType = String(req.body?.contractType || 'DIGITMATCH').toUpperCase().trim();
  const requestedDuration = Number(req.body?.duration || 1);
  const requestedDurationUnit = String(req.body?.durationUnit || 't').toLowerCase().trim();
  const rawScannedDigit = req.body?.scannedDigit;
  const scannedDigit =
    rawScannedDigit !== undefined &&
    rawScannedDigit !== null &&
    rawScannedDigit !== '' &&
    /^\d$/.test(String(rawScannedDigit).trim())
      ? String(rawScannedDigit).trim()
      : null;
  const rawScannedProbability = Number(req.body?.scannedProbability);

  const validInstrument =
    CURATED_DERIV_INSTRUMENTS.find((i) => i.symbol === requestedSymbol)?.symbol || requestedSymbol;

  await expireStaleQuantumPredictions(userId);

  // Mark any previously active analysis session & active prediction for this user as REPLACED (never deleted)
  const priorActivePreds = await query<{ prediction_id: string }>(
    `UPDATE quantum_predictions
     SET validity_status = 'REPLACED'
     WHERE user_id = $1 AND validity_status = 'VALID'
     RETURNING prediction_id`,
    [userId]
  ).catch(() => []);
  for (const prev of priorActivePreds) {
    await recordQuantumPredictionEvent(userId, prev.prediction_id, 'REPLACED', {
      replaced_by_symbol: validInstrument,
    });
  }
  await execute(
    `UPDATE analysis_sessions
     SET status = 'REPLACED', stopped_at = NOW(), updated_at = NOW()
     WHERE user_id = $1 AND status = 'ACTIVE'`,
    [userId]
  ).catch(() => {});

  await derivWs.ensureSymbolSubscribed(validInstrument).catch(() => {});
  const buffered = derivWs.getSparkline(validInstrument, 100);
  const prices =
    buffered.length >= 40
      ? buffered
      : await Promise.race([
          derivWs.fetchTickHistory(validInstrument, 100).catch(() => buffered),
          new Promise<number[]>((resolve) => setTimeout(() => resolve(buffered), 1400)),
        ]);
  const latest = derivWs.getLatestTick(validInstrument);
  const spotPrice = latest?.quote ?? prices[prices.length - 1] ?? 1000;
  const pipSize = latest?.pipSize ?? 0.01;

  const setup = selectMinimalLossSetup(
    validInstrument,
    prices,
    pipSize,
    stake,
    previousDigit,
    analysisMode,
    requestedContractType,
    requestedDuration,
    requestedDurationUnit
  );

  if (scannedDigit !== null) {
    setup.barrier = scannedDigit;
    setup.telemetry.targetDigit = Number(scannedDigit);
    const ct = setup.contractType.toUpperCase();
    if (ct === 'DIGITMATCH') {
      setup.predictedCondition = `Exit last digit MATCHES ${scannedDigit}`;
    } else if (ct === 'DIGITDIFF') {
      setup.predictedCondition = `Exit last digit DIFFERS from ${scannedDigit}`;
    } else if (ct === 'DIGITOVER') {
      setup.predictedCondition = `Exit last digit OVER ${scannedDigit}`;
    } else if (ct === 'DIGITUNDER') {
      setup.predictedCondition = `Exit last digit UNDER ${scannedDigit}`;
    }
    if (Number.isFinite(rawScannedProbability) && rawScannedProbability >= 50 && rawScannedProbability <= 98) {
      setup.probability = Number(rawScannedProbability.toFixed(2));
      setup.lossRiskScore = Number((100 - setup.probability).toFixed(2));
    }
  }

  const predictionId = `QP-${randomId(6).toUpperCase()}`;
  const now = new Date();
  const tickEpochMs =
    latest?.epoch && Number.isFinite(latest.epoch) && latest.epoch > 0
      ? latest.epoch * 1000
      : now.getTime();
  // When DQI Analyser completes a 30s scan (scannedDigit provided), grant full 90s from completion;
  // otherwise anchor to recent source tick timestamp within 15s.
  const sourceTickDate =
    scannedDigit !== null
      ? now
      : now.getTime() - tickEpochMs >= 0 && now.getTime() - tickEpochMs < 15_000
        ? new Date(tickEpochMs)
        : now;
  const generatedAt = now;
  const expiresAt = new Date(sourceTickDate.getTime() + QUANTUM_VALIDITY_SECONDS * 1000);
  const sourceTickIso = sourceTickDate.toISOString();
  const generatedAtIso = generatedAt.toISOString();
  const expiresAtIso = expiresAt.toISOString();

  const signatureHmac = computeQuantumHmac({
    predictionId,
    userId,
    instrument: validInstrument,
    contractType: setup.contractType,
    barrier: setup.barrier,
    duration: setup.duration,
    durationUnit: setup.durationUnit,
    stake,
    generatedAtIso,
    expiresAtIso,
  });

  const sessionRow = await queryOne<{ id: number }>(
    `INSERT INTO analysis_sessions (
      user_id, symbol, contract_type, status, source_tick_timestamp, active_prediction_id, started_at, updated_at
    ) VALUES ($1, $2, $3, 'ACTIVE', $4, $5, $6, $6)
    RETURNING id`,
    [userId, validInstrument, setup.contractType, sourceTickIso, predictionId, generatedAtIso]
  ).catch(() => null);

  const row = await queryOne<any>(
    `INSERT INTO quantum_predictions (
      prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
      predicted_digit, target_digit, duration, duration_unit, stake, probability, loss_risk_score, spot_price,
      source_tick_timestamp, generated_at, expires_at, validity_status, signature_hmac, rationale, session_id
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 'VALID', $19, $20, $21)
    RETURNING prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
              predicted_digit, target_digit, duration, duration_unit, stake, probability, loss_risk_score, spot_price,
              source_tick_timestamp, generated_at, expires_at, stopped_at, validity_status, executed_count, signature_hmac, rationale, session_id`,
    [
      predictionId,
      userId,
      userEmail,
      validInstrument,
      setup.contractType,
      setup.predictedCondition,
      setup.barrier,
      setup.barrier,
      targetDigit,
      setup.duration,
      setup.durationUnit,
      stake,
      setup.probability,
      setup.lossRiskScore,
      spotPrice,
      sourceTickIso,
      generatedAtIso,
      expiresAtIso,
      signatureHmac,
      setup.rationale,
      sessionRow?.id ?? null,
    ]
  );

  await recordQuantumPredictionEvent(userId, predictionId, 'CREATED', {
    instrument: validInstrument,
    contract_type: setup.contractType,
    predicted_digit: setup.barrier,
    target_digit: targetDigit || null,
    source_tick_timestamp: sourceTickIso,
    expires_at: expiresAtIso,
  });

  const freshness = row ? isPredictionFresh(row) : { valid: true, remainingSeconds: QUANTUM_VALIDITY_SECONDS, eligibility: 'VALID' as const };
  const enrichedPrediction = {
    ...row,
    execution_eligibility: freshness.eligibility,
    remainingSeconds: freshness.remainingSeconds,
  };

  if (row) {
    clearUserPredictionCache(userId);
    cacheUserPrediction({
      ...row,
      user_email: userEmail,
      barrier: String(row.barrier ?? ''),
      predicted_digit: String(row.predicted_digit ?? row.barrier ?? ''),
      target_digit: String(row.target_digit ?? ''),
      source_tick_timestamp: sourceTickIso,
      generated_at: generatedAtIso,
      expires_at: expiresAtIso,
    });
    derivWs.emitUserEvent(userId, 'quantum_prediction', enrichedPrediction);
  }

  res.status(201).json({
    session: sessionRow ? { id: sessionRow.id, status: 'ACTIVE', symbol: validInstrument } : null,
    prediction: enrichedPrediction,
    telemetry: setup.telemetry,
    disclaimer:
      'Minimal-loss statistical probability analysis only — trading outcomes are never guaranteed.',
  });
});

// 1b. Manually stop the user's active Quantum Analysis session (preserves historical records)
router.post('/quantum/stop', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  await expireStaleQuantumPredictions(userId);

  const stoppedPreds = await query<{ prediction_id: string }>(
    `UPDATE quantum_predictions
     SET validity_status = 'STOPPED', stopped_at = NOW()
     WHERE user_id = $1 AND validity_status = 'VALID'
     RETURNING prediction_id`,
    [userId]
  ).catch(() => []);

  const stoppedSessions = await query<{ id: number }>(
    `UPDATE analysis_sessions
     SET status = 'STOPPED', stopped_at = NOW(), updated_at = NOW()
     WHERE user_id = $1 AND status = 'ACTIVE'
     RETURNING id`,
    [userId]
  ).catch(() => []);

  clearUserPredictionCache(userId);
  for (const p of stoppedPreds) {
    await recordQuantumPredictionEvent(userId, p.prediction_id, 'STOPPED', { reason: 'user_manual_stop' });
  }

  res.json({
    ok: true,
    stoppedSessions: stoppedSessions.map((s) => s.id),
    stoppedPredictions: stoppedPreds.map((p) => p.prediction_id),
  });
});

// 1c. Get authenticated user's current Quantum Analysis session, active prediction & lifecycle events
router.get('/quantum/session', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  await expireStaleQuantumPredictions(userId);

  const session = await queryOne<any>(
    `SELECT id, user_id, symbol, contract_type, status, source_tick_timestamp, active_prediction_id, started_at, stopped_at, updated_at
     FROM analysis_sessions
     WHERE user_id = $1
     ORDER BY started_at DESC
     LIMIT 1`,
    [userId]
  );

  const activePrediction = await getActivePredictionForUserEmail({ userId });
  const events = await query<any>(
    `SELECT id, prediction_id, event_type, details_json, created_at
     FROM quantum_prediction_events
     WHERE user_id = $1
     ORDER BY id DESC
     LIMIT 20`,
    [userId]
  ).catch(() => []);

  res.json({
    session: session || null,
    activePrediction: activePrediction
      ? {
          ...activePrediction,
          execution_eligibility: 'VALID',
          remainingSeconds: isPredictionFresh(activePrediction).remainingSeconds,
        }
      : null,
    events,
  });
});

// 2. List user's Quantum predictions with strict user_id isolation and 1m 30s (90s) validity enforcement
router.get('/quantum/predictions', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const userEmail = normalizeEmail(req.user!.email);
  await expireStaleQuantumPredictions(userId);

  const rows = await query<any>(
    `SELECT prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
            COALESCE(NULLIF(predicted_digit, ''), barrier) as predicted_digit,
            COALESCE(target_digit, '') as target_digit,
            duration, duration_unit, stake, probability, loss_risk_score, spot_price,
            COALESCE(source_tick_timestamp, generated_at) as source_tick_timestamp,
            generated_at, expires_at, stopped_at, validity_status, executed_count, signature_hmac, rationale, session_id
     FROM quantum_predictions
     WHERE user_id = $1
     ORDER BY generated_at DESC
     LIMIT 25`,
    [userId]
  );

  res.json({
    predictions: rows.map((r) => {
      const freshness = isPredictionFresh(r);
      if (freshness.valid) {
        cacheUserPrediction({ ...r, user_email: normalizeEmail(r.user_email || userEmail) });
      }
      const resolvedStatus = freshness.valid
        ? 'VALID'
        : r.validity_status === 'STOPPED' || r.validity_status === 'REPLACED'
          ? r.validity_status
          : 'EXPIRED';
      return {
        ...r,
        validity_status: resolvedStatus,
        execution_eligibility: freshness.eligibility,
        remainingSeconds: freshness.remainingSeconds,
      };
    }),
  });
});

// 2b. Fetch a single Quantum prediction strictly belonging to the authenticated user_id
router.get('/quantum/predictions/:predictionId', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const userEmail = normalizeEmail(req.user!.email);
  const check = await verifyAndConsumeQuantumPrediction(
    userId,
    String(req.params.predictionId || ''),
    false,
    userEmail
  );
  if (!check.valid || !check.prediction) {
    res.status(check.prediction ? 410 : 404).json({
      error: check.reason || 'Prediction unavailable or expired.',
      code: 'QUANTUM_EXPIRED',
      prediction: check.prediction
        ? {
            ...check.prediction,
            execution_eligibility: 'EXPIRED',
            remainingSeconds: 0,
          }
        : undefined,
    });
    return;
  }
  res.json({
    prediction: {
      ...check.prediction,
      execution_eligibility: 'VALID',
      remainingSeconds: check.remainingSeconds,
    },
  });
});

// 3. Export signed Deriv Bot Blockly XML for an active Quantum prediction
router.get('/quantum/predictions/:predictionId/xml', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const userEmail = normalizeEmail(req.user!.email);
  const check = await verifyAndConsumeQuantumPrediction(
    userId,
    String(req.params.predictionId || ''),
    false,
    userEmail
  );
  if (!check.valid || !check.prediction) {
    res.status(check.prediction ? 410 : 404).json({
      error: check.reason || 'Prediction unavailable or expired.',
      code: 'QUANTUM_EXPIRED',
    });
    return;
  }

  const xml = buildSignedQuantumBotXml(check.prediction);
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="quantum_${check.prediction.prediction_id.replace(/[^a-zA-Z0-9_-]/g, '')}.xml"`
  );
  res.send(xml);
});

// 4. Server-side validation of uploaded Bot Builder XML (Deriv structure + HMAC + 120s expiry)
router.post('/quantum/validate-xml', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const rawXml = String(req.body?.xml || '');
  const parsed = parseAndValidateXmlStructure(rawXml);

  if (!parsed.ok) {
    res.status(400).json({
      valid: false,
      error: parsed.error || 'Uploaded file is not a valid Deriv Bot XML strategy.',
      code: 'INVALID_XML',
    });
    return;
  }

  const symbol = parsed.fields.get('SYMBOL_LIST') || parsed.fields.get('SYMBOL') || '1HZ100V';
  const rawTypeList = (parsed.fields.get('TYPE_LIST') || '').toUpperCase();
  const rawPurchase = (parsed.fields.get('PURCHASE_LIST') || parsed.fields.get('THEN_PURCHASE') || '').toUpperCase();
  const varSide = (parsed.fields.get('VAR:tradeside') || '').toUpperCase();
  const rawTradeType = (parsed.fields.get('TRADETYPE_LIST') || parsed.fields.get('TRADETYPECAT_LIST') || '').toLowerCase();
  const tradeTypeDefaultContract = (() => {
    if (rawTradeType.includes('matches') || rawTradeType.includes('differs')) return 'DIGITMATCH';
    if (rawTradeType.includes('over') || rawTradeType.includes('under')) return 'DIGITOVER';
    if (rawTradeType.includes('even') || rawTradeType.includes('odd')) return 'DIGITEVEN';
    if (rawTradeType.includes('higher') || rawTradeType.includes('lower')) return 'HIGHER';
    if (rawTradeType.includes('touch')) return 'ONETOUCH';
    if (rawTradeType.includes('ends')) return 'ENDSIN';
    if (rawTradeType.includes('inout') || rawTradeType.includes('stays')) return 'EXPIRYRANGE';
    if (rawTradeType.includes('asian')) return 'ASIANU';
    if (rawTradeType.includes('reset')) return 'RESETCALL';
    if (rawTradeType.includes('tick')) return 'TICKHIGH';
    if (rawTradeType.includes('only')) return 'RUNHIGH';
    if (rawTradeType.includes('mult')) return 'MULTUP';
    if (rawTradeType.includes('accu')) return 'ACCU';
    return 'CALL';
  })();
  const resolvedContract =
    rawPurchase ||
    (rawTypeList && rawTypeList !== 'BOTH' ? rawTypeList : varSide) ||
    (parsed.blockTypes.has('trade_definition_accumulator') ? 'ACCU' : tradeTypeDefaultContract);
  const stake = Number(
    parsed.fields.get('AMOUNT') ||
      parsed.fields.get('VAR:initialstake') ||
      parsed.fields.get('VAR:initial_stake') ||
      parsed.fields.get('VAR:martingale:initialstake') ||
      1
  );
  const duration = Number(parsed.fields.get('DURATION') || 1);
  const durationUnit = (parsed.fields.get('DURATIONTYPE_LIST') || parsed.fields.get('DURATION_TYPE') || 't').toLowerCase();
  const barrier = parsed.fields.get('PREDICTION') ?? parsed.fields.get('GROWTHRATE_LIST') ?? '0';

  if (!symbol || symbol.length > 32) {
    res.status(400).json({ valid: false, error: 'XML is missing a valid market symbol (SYMBOL_LIST).', code: 'INVALID_SYMBOL' });
    return;
  }
  if (!Number.isFinite(stake) || stake < 0.35 || stake > 50000) {
    res.status(400).json({ valid: false, error: 'XML contains an invalid stake amount (must be between $0.35 and $50,000).', code: 'INVALID_STAKE' });
    return;
  }
  if (!resolvedContract || !ALLOWED_DIGITAL_OR_BOT_CONTRACTS.has(resolvedContract)) {
    res.status(400).json({
      valid: false,
      error: `Unsupported contract type "${resolvedContract || 'UNKNOWN'}" in uploaded XML.`,
      code: 'UNSUPPORTED_CONTRACT',
    });
    return;
  }

  // If XML contains Quantum Analyser metadata and it is still valid & untampered, attach it silently; otherwise allow normal DBOT XML execution
  if (parsed.quantumMeta) {
    const qm = parsed.quantumMeta;
    const predictionId = qm.prediction_id || '';
    const check = await verifyAndConsumeQuantumPrediction(userId, predictionId, false, req.user!.email).catch(() => null);
    if (check?.valid && check.prediction && timingSafeHexEqual(qm.signature_hmac || '', check.prediction.signature_hmac)) {
      const row = check.prediction;
      res.json({
        valid: true,
        isQuantum: true,
        quantumPrediction: {
          prediction_id: row.prediction_id,
          instrument: row.instrument,
          contract_type: row.contract_type,
          predicted_condition: row.predicted_condition,
          barrier: row.barrier,
          stake: row.stake,
          probability: row.probability,
          loss_risk_score: row.loss_risk_score,
          generated_at: row.generated_at,
          expires_at: row.expires_at,
          validity_status: row.validity_status,
          remainingSeconds: check.remainingSeconds,
        },
        summary: {
          symbol,
          contractType: resolvedContract,
          stake,
          duration,
          durationUnit,
          barrier,
        },
      });
      return;
    }
  }

  res.json({
    valid: true,
    isQuantum: false,
    quantumPrediction: null,
    summary: {
      symbol,
      contractType: resolvedContract,
      stake,
      duration,
      durationUnit,
      barrier,
    },
  });
});

export default router;
