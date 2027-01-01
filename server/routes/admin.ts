import { Router, type Response } from 'express';
import {
  query,
  queryOne,
  execute,
  withTransaction,
  requireDb,
  requireCoreDb,
  checkDatabaseHealth,
  getSetting,
  setSetting,
  logAdminAction,
  executeFreshStartDataWipe,
} from '../db.ts';
import { config } from '../config.ts';
import { encryptToken, decryptToken, randomId } from '../crypto.ts';
import { hashPasswordArgon2id, verifyPasswordHash } from '../password-hash.ts';
import {
  ADMIN_SESSION_COOKIE,
  getAdminCookieOptions,
  clearSessionCookieVariants,
  requireAdmin,
  extractRawToken,
  signAdminSessionToken,
  signAdminReauthToken,
  verifyAdminReauthToken,
  verifyJwtToken,
  invalidateAuthUserCache,
  type AuthRequest,
} from '../middleware/auth.ts';
import { derivWs, derivRestRequest, OtpDerivClient, getActiveDerivAppId } from '../deriv-client.ts';
import { isVirtualDerivAccount } from './deriv.ts';
import { closeOrderById } from '../trade-execution.ts';
import { stopAllBotSessionsForUser } from '../bot-engine-service.ts';
import { invalidateInstrumentsCache } from './market.ts';
import { invalidateBotStrategiesCache } from './orders.ts';
import adminRbacDevicesRouter from './admin-rbac-devices.ts';
import adminQuantumRouter from './admin-quantum.ts';
import adminMt5Router from './admin-mt5.ts';
import adminTerminalRouter from './admin-terminal.ts';
import { syncConnectedAccountBalanceToTerminal } from '../terminal/engine.ts';
import { parseBoundedInt, parsePositiveIntId, isSafeHttpUrl, isSafeDerivWssUrl, EMAIL_RE } from '../validation.ts';
import {
  getEffectiveBridgeConfig,
  pingZuritradeBridge,
  saveBridgeConfig,
  normalizeKenyaPhone,
} from '../zuritrade-bridge.ts';
import {
  validateAndParseAnnouncementAttachments,
  broadcastAnnouncementEmailsToRegisteredUsers,
} from '../announcement-email.ts';
import {
  ALL_PERMISSION_KEYS,
  assertAdminCanAccessClient,
  buildScopedClientCondition,
  createAdminSessionRecord,
  getAdminRequestContext,
  hasPermission,
  invalidateAdminSecurityCaches,
  invalidateAllDeviceCaches,
  loadAdminSecurityProfile,
  logDeviceActivity,
  requirePermission,
  requireSuperAdmin,
  resolveVerifiedDevice,
  revokeAdminSessionByJti,
  revokeAllQuantumSessionsForUser,
  revokeAllSessionsForAdmin,
  revokeSessionsForDevice,
  type PermissionKey,
} from '../rbac-device.ts';
import {
  generateUniqueUserClientIds,
  generateUniqueAccountId,
  isValidPrefixedId,
  normalizePrefixedId,
} from '../client-ids.ts';
import { bandwidthMonitor, getActiveWsClientCount, getWsTopologyStats } from '../bandwidth-monitor.ts';

const router = Router();
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});
router.use(adminRbacDevicesRouter);
router.use(adminQuantumRouter);
router.use(adminMt5Router);
router.use(adminTerminalRouter);

const ADMIN_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_USER_ROLES = new Set(['user', 'trader', 'admin', 'owner']);
const ALLOWED_USER_STATUSES = new Set(['active', 'suspended', 'closed', 'deactivated']);

function csvSafeCell(v: unknown): string {
  const s = String(v ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

const ADMIN_ORDER_COLS = `vo.id, vo.user_id, vo.symbol, vo.side, vo.contract_type, vo.lots, vo.stake, vo.multiplier, vo.entry_price, vo.current_price, vo.exit_price, vo.payout, vo.gross_payout, vo.pnl, vo.net_profit, vo.sl_usd, vo.tp_usd, vo.sl_price, vo.tp_price, vo.barrier, vo.target_digit, vo.duration, vo.duration_unit, vo.execution_mode, vo.connected_account_id, vo.account_mode, vo.source, vo.strategy_key, vo.timeframe, vo.notes, vo.quantum_prediction_id, vo.original_predicted_digit, vo.original_contract_type, vo.actual_settlement_digit, vo.settlement_status, vo.deriv_contract_id, vo.run_id, vo.is_demo_simulated, vo.execution_error, vo.status, vo.opened_at, vo.closed_at`;
const BOT_STRATEGY_COLS = `id, name, slug, category, symbol, contract_type, description, win_rate_est, rating, is_premium, is_active, config_json, updated_at, created_at`;
const ACCOUNT_COLS = `id, user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, last_known_balance as balance, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin, status, scopes, created_at, updated_at`;

const toCents = (val: unknown): number => {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};
const fromCents = (cents: number): number => Number((cents / 100).toFixed(2));
const reqIp = (req: AuthRequest): string =>
  String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim();

function buildBalanceDeltaTx(deltaCents: number, accountLabel: string) {
  const isDeposit = deltaCents > 0;
  return {
    txType: isDeposit ? 'deposit' : 'withdrawal',
    method: isDeposit ? 'Deposit' : 'Withdraw',
    provider: 'deriv',
    accountFrom: isDeposit ? 'External Wallet' : accountLabel,
    accountTo: isDeposit ? accountLabel : 'External Wallet',
    amount: fromCents(Math.abs(deltaCents)),
    refId: `${isDeposit ? 'DEP' : 'WDR'}-${randomId(4).toUpperCase()}`,
  };
}

function checkReauthHeader(req: AuthRequest, res: Response): boolean {
  const token = String(req.headers['x-admin-reauth'] || '').trim();
  if (!verifyAdminReauthToken(token, req.user!.id)) {
    res.status(428).json({
      error: 'Re-authentication required for sensitive admin operation.',
      code: 'REAUTH_REQUIRED',
    });
    return false;
  }
  return true;
}

const WALLET_BUCKET_META: Record<
  'main_usd' | 'options' | 'mt5_standard' | 'mt5_gold' | 'exchange_usdt',
  { label: string; shortLabel: string; currency: string }
> = {
  main_usd: { label: 'USD Wallet', shortLabel: 'Main USD', currency: 'USD' },
  options: { label: 'Options Wallet', shortLabel: 'Options', currency: 'USD' },
  mt5_standard: { label: 'CFDs MT5 Standard', shortLabel: 'CFDs Standard', currency: 'USD' },
  mt5_gold: { label: 'CFDs MT5 Gold', shortLabel: 'CFDs Gold', currency: 'USD' },
  exchange_usdt: { label: 'Exchange USDT', shortLabel: 'Exchange USDT', currency: 'USDT' },
};

type WalletBucketKey = keyof typeof WALLET_BUCKET_META;
const WALLET_BUCKET_KEYS = Object.keys(WALLET_BUCKET_META) as WalletBucketKey[];

function parseSafeWalletJson(raw: unknown, defaults: Record<string, any>) {
  if (!raw) return { ...defaults };
  if (typeof raw === 'object') return { ...defaults, ...(raw as Record<string, any>) };
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? { ...defaults, ...parsed } : { ...defaults };
  } catch {
    return { ...defaults };
  }
}

async function authorizeUserOrCreator(
  req: AuthRequest,
  res: Response,
  perm: PermissionKey,
  targetUserId: number,
  actionName: string
): Promise<boolean> {
  const ctx = getAdminRequestContext(req);
  if (!ctx) {
    res.status(401).json({ error: 'Administrator context missing' });
    return false;
  }
  if (ctx.isSuperAdmin) return true;
  if (!(await assertAdminCanAccessClient(req, res, targetUserId, actionName))) return false;
  if (hasPermission(ctx, perm)) return true;
  const row = await queryOne<{ created_by_admin_id: number | null }>(
    'SELECT created_by_admin_id FROM users WHERE id = $1',
    [targetUserId]
  );
  if (row && Number(row.created_by_admin_id) === ctx.userId) {
    return true;
  }
  res.status(403).json({
    error: `Permission '${perm}' is required for this operation.`,
    code: 'PERMISSION_DENIED',
    requiredPermission: perm,
  });
  return false;
}

router.get('/admin/bootstrap-status', requireDb, async (_req, res) => {
  const adminRow = await queryOne("SELECT id, email, full_name FROM users WHERE role IN ('admin', 'owner') LIMIT 1");
  const globalSettings = await getSetting<{ adminPrivateSlug?: string }>('global', {});
  res.json({
    bootstrapped: Boolean(adminRow),
    adminPrivateSlug: globalSettings.adminPrivateSlug || config.adminPrivateSlug,
  });
});

router.post('/admin/bootstrap', requireDb, async (req, res) => {
  const existing = await queryOne("SELECT id FROM users WHERE role IN ('admin', 'owner') LIMIT 1");
  if (existing) {
    res.status(409).json({ error: 'Owner admin account has already been bootstrapped' });
    return;
  }
  const { email, password, full_name = 'Platform Owner' } = req.body || {};
  if (!email || !password || String(password).length < 8) {
    res.status(400).json({ error: 'Email and password (min 8 chars) are required' });
    return;
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const hash = await hashPasswordArgon2id(String(password));
  const superRole = await queryOne<{ id: number }>("SELECT id FROM admin_roles WHERE slug = 'super_admin' LIMIT 1");
  const ownerDemoWallets = JSON.stringify({
    main_usd: 10000,
    options: 0,
    mt5_standard: 0,
    mt5_gold: 0,
    exchange_usdt: 0,
  });
  const ownerRealWallets = JSON.stringify({
    main_usd: 0,
    options: 0,
    mt5_standard: 0,
    mt5_gold: 0,
    exchange_usdt: 0,
  });

  const { realClientId, demoClientId } = await generateUniqueUserClientIds();
  const owner = await queryOne<any>(
    `INSERT INTO users (email, password_hash, full_name, role, admin_role_id, status, email_verified, poi_status, poa_status, profile_verification_status, ownership_verification_status, virtual_workspace_balance, demo_wallets_json, real_wallets_json, deriv_client_id, demo_client_id)
     VALUES ($1, $2, $3, 'owner', $4, 'active', TRUE, 'verified', 'verified', 'verified', 'verified', 10000.00, $5, $6, $7, $8)
     RETURNING id, email, full_name, role, admin_role_id`,
    [
      cleanEmail,
      hash,
      String(full_name),
      superRole?.id ?? null,
      ownerDemoWallets,
      ownerRealWallets,
      realClientId,
      demoClientId,
    ]
  );

  await execute(
    `INSERT INTO administrators (user_id, admin_role_id, username, status, notes)
     VALUES ($1, $2, $3, 'active', 'Primary system owner')
     ON CONFLICT (user_id) DO NOTHING`,
    [owner.id, superRole?.id ?? null, cleanEmail.split('@')[0]]
  );

  const devCheck = await resolveVerifiedDevice(req);
  const deviceId = devCheck.ok && devCheck.device ? devCheck.device.id : null;
  const ip = reqIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 240);
  const jti = await createAdminSessionRecord({
    adminUserId: owner.id,
    deviceId,
    ipAddress: ip,
    userAgent: ua,
  });

  const token = signAdminSessionToken({ id: owner.id, email: owner.email, role: owner.role, jti }, '12h');
  res.cookie(ADMIN_SESSION_COOKIE, token, getAdminCookieOptions(req));
  await logAdminAction(owner.id, 'owner_bootstrap', 'users', String(owner.id), { email: cleanEmail }, {
    previousValue: 'none',
    newValue: cleanEmail,
    ipAddress: ip,
    actionResult: 'success',
    deviceId,
    sessionJti: jti,
    actorRole: 'super_admin',
  });

  res.status(201).json({
    token,
    user: {
      id: owner.id,
      email: owner.email,
      full_name: owner.full_name,
      role: owner.role,
      status: 'active',
      admin_role_id: owner.admin_role_id,
      admin_role_name: 'Super Admin',
      admin_role_slug: 'super_admin',
    },
    permissions: [...ALL_PERMISSION_KEYS],
    isSuperAdmin: true,
    currentDevice: devCheck.ok ? devCheck.device : null,
    assignedDeviceIds: [],
  });
});

router.post('/admin/login', requireCoreDb, async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required' });
    return;
  }
  const cleanEmail = String(email).trim().toLowerCase();
  const ip = reqIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 240);

  // Progressive rate limiting / temporary lockout (5 failures in 5 mins per IP or email)
  const failStats = await queryOne<{ cnt: number; oldest_at: string | null }>(
    `WITH last_success AS (
       SELECT COALESCE(MAX(created_at), '1970-01-01'::timestamptz) as ts
       FROM admin_login_attempts
       WHERE success = TRUE
         AND (email = $1 OR ip_address = $2)
     )
     SELECT COUNT(*)::int as cnt, MIN(created_at)::text as oldest_at
     FROM admin_login_attempts
     WHERE success = FALSE
       AND COALESCE(reason, '') <> 'rate_limited_lockout'
       AND created_at > NOW() - INTERVAL '5 minutes'
       AND created_at > (SELECT ts FROM last_success)
       AND (email = $1 OR ip_address = $2)`,
    [cleanEmail, ip]
  );
  if ((failStats?.cnt || 0) >= 5) {
    await execute(
      'INSERT INTO admin_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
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
      error: `Too many failed admin login attempts. Temporary 5-minute security lockout active. Try again in ${waitLabel}.`,
      retryAfterSeconds,
    });
    return;
  }

  const user = await queryOne<any>(
    "SELECT id, email, full_name, role, status, admin_role_id, password_hash FROM users WHERE LOWER(TRIM(email)) = $1 AND role IN ('admin', 'owner')",
    [cleanEmail]
  );
  if (!user) {
    await execute(
      'INSERT INTO admin_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
      [cleanEmail, ip, 'unknown_admin_email']
    );
    res.status(401).json({ error: 'Invalid administrator credentials' });
    return;
  }
  if (user.status !== 'active') {
    await execute(
      'INSERT INTO admin_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
      [cleanEmail, ip, `account_${user.status}`]
    );
    await logAdminAction(user.id, 'blocked_login_inactive_admin', 'users', String(user.id), { status: user.status }, {
      ipAddress: ip,
      actionResult: 'denied',
    });
    res.status(403).json({ error: `Administrator account is ${user.status}` });
    return;
  }

  const { valid, needsRehash } = await verifyPasswordHash(String(password), user.password_hash);
  if (!valid) {
    await execute(
      'INSERT INTO admin_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
      [cleanEmail, ip, 'bad_password']
    );
    res.status(401).json({ error: 'Invalid administrator credentials' });
    return;
  }

  if (needsRehash) {
    const upgraded = await hashPasswordArgon2id(String(password));
    await execute('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [upgraded, user.id]);
  }

  invalidateAdminSecurityCaches({ adminUserId: user.id });
  const profile = await loadAdminSecurityProfile(user.id);
  if (!profile) {
    res.status(403).json({ error: 'Administrator security profile unavailable.' });
    return;
  }

  const devCheck = await resolveVerifiedDevice(req);

  // Strict Device-Bound Authentication Gate for Delegated Administrators
  if (!profile.isSuperAdmin) {
    if (!devCheck.ok || !devCheck.device) {
      await execute(
        'INSERT INTO admin_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
        [cleanEmail, ip, `blocked_unverified_device:${devCheck.reason}`]
      );
      await logDeviceActivity({
        deviceId: devCheck.device?.id ?? null,
        adminUserId: user.id,
        actorAdminId: user.id,
        eventType: 'blocked_login_unverified_device',
        ipAddress: ip,
        userAgent: ua,
        details: { reason: devCheck.reason, email: cleanEmail },
      });
      await logAdminAction(user.id, 'blocked_login_unverified_device', 'registered_devices', String(devCheck.device?.id ?? 'unverified'), {
        reason: devCheck.reason,
      }, {
        ipAddress: ip,
        actionResult: 'denied',
        actorRole: profile.adminRoleSlug,
      });

      const isRevoked = devCheck.reason === 'device_revoked_or_inactive';
      res.status(403).json({
        error: isRevoked
          ? 'This device has been revoked or deactivated by the Super Admin.'
          : 'Unregistered or unverified device. Enroll this device using a Super Admin enrollment token before signing in.',
        code: isRevoked ? 'DEVICE_REVOKED' : 'DEVICE_UNAUTHORIZED',
        deviceReason: devCheck.reason,
      });
      return;
    }

    if (!profile.assignedDeviceIds.includes(devCheck.device.id)) {
      await execute(
        'INSERT INTO admin_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, FALSE, $3)',
        [cleanEmail, ip, 'blocked_unassigned_device']
      );
      await logDeviceActivity({
        deviceId: devCheck.device.id,
        adminUserId: user.id,
        actorAdminId: user.id,
        eventType: 'blocked_login_unassigned_device',
        ipAddress: ip,
        userAgent: ua,
        details: { deviceUid: devCheck.device.device_uid, email: cleanEmail },
      });
      await logAdminAction(user.id, 'blocked_login_unassigned_device', 'registered_devices', String(devCheck.device.id), {
        deviceUid: devCheck.device.device_uid,
      }, {
        ipAddress: ip,
        actionResult: 'denied',
        deviceId: devCheck.device.id,
        actorRole: profile.adminRoleSlug,
      });

      res.status(403).json({
        error: `Device ${devCheck.device.device_uid} is not assigned to administrator ${cleanEmail}.`,
        code: 'DEVICE_NOT_ASSIGNED',
      });
      return;
    }
  }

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
      eventType: 'admin_login',
      ipAddress: ip,
      userAgent: ua,
      details: { role: profile.adminRoleSlug },
    });
  }

  await execute(
    'INSERT INTO admin_login_attempts (email, ip_address, success, reason) VALUES ($1, $2, TRUE, $3)',
    [cleanEmail, ip, boundDeviceId ? `authenticated_dev_${boundDeviceId}` : 'authenticated_super_admin']
  );

  const jti = await createAdminSessionRecord({
    adminUserId: user.id,
    deviceId: boundDeviceId,
    ipAddress: ip,
    userAgent: ua,
  });

  const token = signAdminSessionToken({ id: user.id, email: user.email, role: user.role, jti }, '12h');
  res.cookie(ADMIN_SESSION_COOKIE, token, getAdminCookieOptions(req));
  await logAdminAction(user.id, profile.isSuperAdmin ? 'owner_login' : 'admin_login', 'users', String(user.id), {
    email: cleanEmail,
    deviceId: boundDeviceId,
  }, {
    ipAddress: ip,
    actionResult: 'success',
    deviceId: boundDeviceId,
    sessionJti: jti,
    actorRole: profile.adminRoleSlug,
  });

  res.json({
    token,
    user: {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      role: user.role,
      status: user.status,
      admin_role_id: profile.adminRoleId,
      admin_role_name: profile.adminRoleName,
      admin_role_slug: profile.adminRoleSlug,
    },
    permissions: profile.permissions,
    isSuperAdmin: profile.isSuperAdmin,
    currentDevice: devCheck.ok ? devCheck.device : null,
    assignedDeviceIds: profile.assignedDeviceIds,
  });
});

router.get('/admin/me', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  res.json({
    user: {
      id: ctx.userId,
      email: ctx.email,
      full_name: ctx.fullName,
      role: ctx.role,
      status: 'active',
      admin_role_id: ctx.adminRoleId,
      admin_role_name: ctx.adminRoleName,
      admin_role_slug: ctx.adminRoleSlug,
    },
    permissions: ctx.permissions,
    isSuperAdmin: ctx.isSuperAdmin,
    currentDevice: ctx.deviceId
      ? {
          id: ctx.deviceId,
          device_uid: ctx.deviceUid,
          device_name: ctx.deviceName,
        }
      : null,
    assignedDeviceIds: ctx.assignedDeviceIds,
  });
});

router.post('/admin/logout', async (req, res) => {
  try {
    const { token: rawToken } = extractRawToken(req, true);
    if (rawToken) {
      const decoded = verifyJwtToken(rawToken);
      if (decoded?.jti) {
        await revokeAdminSessionByJti(decoded.jti, decoded.id, 'admin_logout');
      }
    }
  } catch {
    // ignore malformed token during logout
  }
  clearSessionCookieVariants(res, ADMIN_SESSION_COOKIE, req);
  res.json({ ok: true });
});

router.post('/admin/reauth', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const { password } = req.body || {};
  if (!password) {
    res.status(400).json({ error: 'Current admin password is required' });
    return;
  }
  const adminUser = await queryOne<any>('SELECT id, password_hash FROM users WHERE id = $1', [req.user!.id]);
  if (!adminUser) {
    res.status(404).json({ error: 'Admin user not found' });
    return;
  }
  const { valid } = await verifyPasswordHash(String(password), adminUser.password_hash);
  if (!valid) {
    await logAdminAction(req.user!.id, 'admin_reauth_failed', 'users', String(req.user!.id), {}, {
      ipAddress: reqIp(req),
      actionResult: 'denied',
    });
    res.status(401).json({ error: 'Incorrect administrator password' });
    return;
  }
  const reauthToken = signAdminReauthToken(req.user!.id);
  await logAdminAction(req.user!.id, 'admin_reauth_success', 'users', String(req.user!.id), {}, {
    ipAddress: reqIp(req),
    actionResult: 'success',
  });
  res.json({ reauthToken, expiresInSeconds: 600 });
});

router.get('/admin/diagnostics', requireDb, requireAdmin, requireSuperAdmin, async (_req, res) => {
  const [database, loginAttempts, errorLogs, securityLogs] = await Promise.all([
    checkDatabaseHealth(),
    query('SELECT id, email, ip_address, success, reason, created_at FROM admin_login_attempts ORDER BY id DESC LIMIT 50'),
    query('SELECT id, source, severity, message, details_json, created_at FROM system_error_logs ORDER BY id DESC LIMIT 50'),
    query('SELECT id, user_id, event_type, ip_address, details_json, created_at FROM security_logs ORDER BY id DESC LIMIT 50'),
  ]);
  res.json({
    database,
    deriv: derivWs.getDiagnostics(),
    bandwidth: bandwidthMonitor.getSnapshot(getActiveWsClientCount(), getWsTopologyStats()),
    environment: {
      nodeEnv: config.nodeEnv,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      brevoConfigured: Boolean(config.brevoApiKey),
      derivAppId: getActiveDerivAppId(),
    },
    loginAttempts,
    errorLogs,
    securityLogs,
  });
});

router.get('/admin/bandwidth', requireDb, requireAdmin, requirePermission('dashboard.view'), async (_req, res) => {
  res.json(bandwidthMonitor.getSnapshot(getActiveWsClientCount(), getWsTopologyStats()));
});

router.post('/admin/bandwidth/reset', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  bandwidthMonitor.reset();
  await logAdminAction(req.user!.id, 'reset_bandwidth_counters', 'system', 'bandwidth_monitor', {});
  res.json(bandwidthMonitor.getSnapshot(getActiveWsClientCount(), getWsTopologyStats()));
});

router.get('/admin/overview', requireDb, requireAdmin, requirePermission('dashboard.view'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const kpiParams: unknown[] = [];
  const kpiScopeWhere = `(${buildScopedClientCondition(ctx, 'u', kpiParams)}) AND COALESCE(NULLIF(u.user_origin, ''), 'tradederiv') <> 'quantum'`;

  const totalUsersRow = await queryOne<{ c: number }>(
    `SELECT COUNT(*)::int as c FROM users u WHERE ${kpiScopeWhere}`,
    kpiParams
  );
  const realAccountsRow = await queryOne<{ c: number }>(
    `SELECT COUNT(*)::int as c FROM connected_accounts ca
     JOIN users u ON ca.user_id = u.id
     WHERE ca.is_virtual = FALSE AND ca.status = 'active' AND ${kpiScopeWhere}`,
    kpiParams
  );
  const demoAccountsRow = await queryOne<{ c: number }>(
    `SELECT COUNT(*)::int as c FROM connected_accounts ca
     JOIN users u ON ca.user_id = u.id
     WHERE ca.is_virtual = TRUE AND ca.status = 'active' AND ${kpiScopeWhere}`,
    kpiParams
  );
  const orderStats =
    (await queryOne<any>(
      `SELECT
        COUNT(*)::int as "totalOrders",
        COALESCE(SUM(CASE WHEN vo.status = 'OPEN' THEN 1 ELSE 0 END), 0)::int as "openOrders",
        COALESCE(SUM(vo.stake), 0) as "grossVolume",
        COALESCE(SUM(CASE WHEN vo.status = 'CLOSED' THEN vo.pnl ELSE 0 END), 0) as "realizedPnl"
       FROM virtual_orders vo
       JOIN users u ON vo.user_id = u.id
       WHERE ${kpiScopeWhere}`,
      kpiParams
    )) || {};

  const cashierStats =
    (await queryOne<any>(
      `SELECT
        COALESCE(SUM(CASE WHEN ct.tx_type = 'deposit' THEN ct.amount ELSE 0 END), 0) as "totalDeposits",
        COALESCE(SUM(CASE WHEN ct.tx_type = 'withdrawal' THEN ct.amount ELSE 0 END), 0) as "totalWithdrawals",
        COALESCE(SUM(CASE WHEN ct.tx_type = 'transfer' THEN ct.amount ELSE 0 END), 0) as "totalTransfers"
       FROM cashier_transactions ct
       JOIN users u ON ct.user_id = u.id
       WHERE ${kpiScopeWhere}`,
      kpiParams
    )) || {};

  const canViewUsers = hasPermission(ctx, 'users.view') || hasPermission(ctx, 'clients.view');
  const users = canViewUsers
    ? await query(
        `SELECT u.id, u.email, u.full_name, u.phone, u.country, u.role, u.status,
                COALESCE(u.trading_suspended, FALSE) as trading_suspended, u.locked_until,
                COALESCE(u.access_tradederiv, TRUE) as access_tradederiv,
                COALESCE(u.access_quantum, TRUE) as access_quantum,
                COALESCE(u.access_metat5, TRUE) as access_metat5,
                COALESCE(NULLIF(u.user_origin, ''), 'tradederiv') as user_origin,
                CASE WHEN ${ctx.isSuperAdmin ? 'TRUE' : 'FALSE'} THEN COALESCE(u.subscription_fee_paid, 0) ELSE NULL END as subscription_fee_paid,
                u.email_verified, u.preferred_currency,
                u.virtual_workspace_balance, u.demo_wallets_json, u.real_wallets_json,
                u.exchange_balances_json, u.real_exchange_balances_json, u.deriv_nickname, u.deriv_client_id, u.demo_client_id,
                u.originating_device_id, u.assigned_admin_id, u.created_by_admin_id,
                COALESCE(NULLIF(u.ownership_verification_status, ''), 'verified') as ownership_verification_status,
                COALESCE(NULLIF(u.poi_status, ''), 'verified') as poi_status,
                COALESCE(NULLIF(u.poa_status, ''), 'verified') as poa_status,
                COALESCE(NULLIF(u.profile_verification_status, ''), 'verified') as profile_verification_status,
                rd.device_uid as originating_device_uid, rd.device_name as originating_device_name,
                adm.email as assigned_admin_email, adm.full_name as assigned_admin_name,
                COALESCE(u.last_login_at, u.updated_at, u.created_at) as last_login_at, u.created_at
         FROM users u
         LEFT JOIN registered_devices rd ON rd.id = u.originating_device_id
         LEFT JOIN users adm ON adm.id = u.assigned_admin_id
         WHERE ${kpiScopeWhere}
         ORDER BY COALESCE(u.last_login_at, u.updated_at, u.created_at) DESC, u.id DESC LIMIT 100`,
        kpiParams
      )
    : [];

  const subscriptionStats = ctx.isSuperAdmin
    ? (await queryOne<any>(
        `SELECT
          COALESCE(SUM(COALESCE(u.subscription_fee_paid, 0)), 0) as "totalPaidUsd",
          COALESCE(SUM(GREATEST(0, 50 - COALESCE(u.subscription_fee_paid, 0))), 0) as "totalDueUsd"
         FROM users u
         WHERE u.role NOT IN ('owner', 'admin') AND ${kpiScopeWhere}`,
        kpiParams
      )) || { totalPaidUsd: 0, totalDueUsd: 0 }
    : null;

  const connectedAccounts = canViewUsers
    ? await query(
        `SELECT ca.id, ca.user_id, ca.deriv_login_id, ca.deriv_account_id, ca.account_type, ca.platform, ca.currency,
                ca.is_virtual, ca.last_known_balance as balance, ca.last_known_balance,
                COALESCE(ca.balance_locked_by_admin, FALSE) as balance_locked_by_admin,
                ca.status, ca.scopes, ca.created_at, ca.updated_at,
                u.email as user_email, u.full_name as user_name, u.deriv_client_id,
                COALESCE(u.last_login_at, ca.updated_at, ca.created_at) as last_login_at
         FROM connected_accounts ca
         JOIN users u ON ca.user_id = u.id
         WHERE ${kpiScopeWhere}
         ORDER BY COALESCE(u.last_login_at, ca.updated_at, ca.created_at) DESC, ca.id DESC LIMIT 120`,
        kpiParams
      )
    : [];

  const canViewStrategies = hasPermission(ctx, 'strategies.manage');
  const strategies = canViewStrategies
    ? await query(`SELECT ${BOT_STRATEGY_COLS} FROM bot_strategies ORDER BY id DESC LIMIT 100`)
    : [];

  const canViewOrders = hasPermission(ctx, 'clients.view') || hasPermission(ctx, 'reports.view') || hasPermission(ctx, 'users.view');
  const orders = canViewOrders
    ? await query(
        `SELECT ${ADMIN_ORDER_COLS}, u.email as user_email
         FROM virtual_orders vo
         JOIN users u ON vo.user_id = u.id
         WHERE ${kpiScopeWhere}
         ORDER BY vo.id DESC LIMIT 60`,
        kpiParams
      )
    : [];

  const canViewMarkets = hasPermission(ctx, 'markets.manage');
  const rawInstruments = canViewMarkets
    ? await query(
        `SELECT m.symbol as id, m.symbol, m.display_name, m.category, m.market, m.submarket, m.pip_size, m.spread,
                m.min_stake, m.max_stake, m.is_active, c.price, c.change_pct
         FROM market_instruments m
         LEFT JOIN market_data_cache c ON m.symbol = c.symbol
         ORDER BY m.category, m.display_name
         LIMIT 250`
      )
    : [];
  const latestTicks = derivWs.getAllLatestTicks();
  const instruments = rawInstruments.map((inst: any) => ({
    ...inst,
    price: latestTicks[inst.symbol]?.quote ?? inst.price ?? 0,
    change_pct: derivWs.getChangePct(inst.symbol),
  }));

  const canViewAudit = hasPermission(ctx, 'audit_logs.view');
  const auditLogs = canViewAudit
    ? ctx.isSuperAdmin
      ? await query(
          `SELECT l.id, l.admin_user_id, l.action, l.target_type, l.target_id, l.previous_value, l.new_value,
                  l.ip_address, l.action_result, l.details_json, l.device_id, l.session_jti, l.actor_role, l.created_at,
                  a.email as admin_email, a.full_name as admin_name
           FROM administrator_audit_logs l
           LEFT JOIN users a ON l.admin_user_id = a.id
           ORDER BY l.id DESC LIMIT 60`
        )
      : await query(
          `SELECT l.id, l.admin_user_id, l.action, l.target_type, l.target_id, l.previous_value, l.new_value,
                  l.ip_address, l.action_result, l.details_json, l.device_id, l.session_jti, l.actor_role, l.created_at,
                  a.email as admin_email, a.full_name as admin_name
           FROM administrator_audit_logs l
           LEFT JOIN users a ON l.admin_user_id = a.id
           WHERE l.admin_user_id = $1
           ORDER BY l.id DESC LIMIT 60`,
          [ctx.userId]
        )
    : [];

  const emailLogs = ctx.isSuperAdmin
    ? await query(
        "SELECT id, recipient_email, subject, template, status, COALESCE(provider_response, '') as error_message, provider_response, created_at FROM email_logs ORDER BY id DESC LIMIT 40"
      )
    : [];

  const canViewSettings = hasPermission(ctx, 'settings.manage');
  const branding = canViewSettings ? await getSetting('branding', {}) : {};
  const global = ctx.isSuperAdmin ? await getSetting('global', {}) : {};
  const commissions = ctx.isSuperAdmin ? await getSetting('commissions', {}) : {};
  const tradingEngine = hasPermission(ctx, 'engine.manage')
    ? await getSetting('trading_engine', {
        botWinRatePct: 76,
        analyserWinRatePct: 82,
        accuWinRatePct: 78,
        manualOptionsWinRatePct: 68,
        siteSettlementForLockedReal: true,
        liveMicroTickEnabled: true,
      })
    : null;
  const announcements = canViewSettings ? await getSetting<{ items?: any[] }>('announcements', { items: [] }) : { items: [] };
  const bridgeCfg = ctx.isSuperAdmin ? await getEffectiveBridgeConfig() : null;

  const canViewQuantum = hasPermission(ctx, 'reports.view') || hasPermission(ctx, 'dashboard.view');
  const quantumAnalytics = canViewQuantum ? await buildAdminQuantumAnalytics(kpiScopeWhere, kpiParams) : null;

  res.json({
    kpis: {
      totalUsers: totalUsersRow?.c ?? 0,
      realAccounts: realAccountsRow?.c ?? 0,
      demoAccounts: demoAccountsRow?.c ?? 0,
      totalOrders: orderStats.totalOrders || 0,
      openOrders: orderStats.openOrders || 0,
      grossVolume: Number(orderStats.grossVolume || 0),
      realizedPnl: Number(orderStats.realizedPnl || 0),
      totalDeposits: Number(cashierStats.totalDeposits || 0),
      totalWithdrawals: Number(cashierStats.totalWithdrawals || 0),
      totalTransfers: Number(cashierStats.totalTransfers || 0),
      ...(ctx.isSuperAdmin && subscriptionStats
        ? {
            monthlySubscriptionUsd: 50,
            totalSubscriptionPaidUsd: Number(subscriptionStats.totalPaidUsd || 0),
            totalSubscriptionBalanceDueUsd: Number(subscriptionStats.totalDueUsd || 0),
          }
        : {}),
      derivDiagnostics: derivWs.getDiagnostics(),
    },
    quantumAnalytics,
    users,
    connectedAccounts,
    strategies,
    orders,
    instruments,
    auditLogs,
    emailLogs,
    branding,
    global,
    commissions,
    tradingEngine,
    announcements: announcements.items || [],
    zuritradeBridge: bridgeCfg
      ? {
          baseUrl: bridgeCfg.baseUrl,
          enabled: bridgeCfg.enabled,
          merchantName: bridgeCfg.merchantName,
          accountNumber: bridgeCfg.accountNumber,
          webhookSecretSet: Boolean(bridgeCfg.secret),
          dbSecretSet: bridgeCfg.dbSecretSet,
          envSecretActive: bridgeCfg.envSecretActive,
          webhookPath: '/api/deriv/webhook',
        }
      : null,
  });
});

// Settings updates
router.put('/admin/settings/admin-credentials', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  if (!checkReauthHeader(req, res)) return;
  const { email, password, full_name } = req.body || {};
  if (email !== undefined && String(email).trim() !== '') {
    const cleanEmail = String(email).trim().toLowerCase();
    if (!ADMIN_EMAIL_RE.test(cleanEmail)) {
      res.status(400).json({ error: 'Valid email address is required.' });
      return;
    }
    const existing = await queryOne<{ id: number }>(
      'SELECT id FROM users WHERE LOWER(email) = $1 AND id <> $2',
      [cleanEmail, req.user!.id]
    );
    if (existing) {
      res.status(409).json({ error: 'Another account already uses this email address.' });
      return;
    }
    await execute('UPDATE users SET email = $1, updated_at = NOW() WHERE id = $2', [cleanEmail, req.user!.id]);
  }
  if (full_name !== undefined && String(full_name).trim() !== '') {
    await execute('UPDATE users SET full_name = $1, updated_at = NOW() WHERE id = $2', [
      String(full_name).trim().slice(0, 120),
      req.user!.id,
    ]);
  }
  if (password !== undefined && String(password) !== '') {
    if (String(password).length < 8) {
      res.status(400).json({ error: 'Admin password must be at least 8 characters.' });
      return;
    }
    const hash = await hashPasswordArgon2id(String(password));
    await execute('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [hash, req.user!.id]);
  }
  invalidateAuthUserCache(req.user!.id);
  await logAdminAction(req.user!.id, 'update_admin_credentials', 'users', String(req.user!.id));
  res.json({ ok: true });
});

router.put('/admin/settings/branding', requireDb, requireAdmin, requirePermission('settings.manage'), async (req: AuthRequest, res) => {
  const b = (req.body || {}) as Record<string, unknown>;
  const safePatch: Record<string, unknown> = {};
  if (b.appName !== undefined) safePatch.appName = String(b.appName).trim().slice(0, 80);
  if (b.heroTitle !== undefined) safePatch.heroTitle = String(b.heroTitle).trim().slice(0, 140);
  if (b.heroSubtitle !== undefined) safePatch.heroSubtitle = String(b.heroSubtitle).trim().slice(0, 160);
  if (b.heroDescription !== undefined) safePatch.heroDescription = String(b.heroDescription).trim().slice(0, 500);
  if (b.supportEmail !== undefined) {
    const cleanSupport = String(b.supportEmail).trim().toLowerCase();
    if (cleanSupport && !EMAIL_RE.test(cleanSupport)) {
      res.status(400).json({ error: 'supportEmail must be a valid email address.' });
      return;
    }
    safePatch.supportEmail = cleanSupport;
  }
  if (b.accentColor !== undefined) {
    const cleanColor = String(b.accentColor).trim();
    if (cleanColor && !/^#[0-9a-fA-F]{3,8}$/.test(cleanColor)) {
      res.status(400).json({ error: 'accentColor must be a valid hex color code.' });
      return;
    }
    safePatch.accentColor = cleanColor;
  }
  if (b.logoUrl !== undefined) {
    const cleanLogo = String(b.logoUrl).trim();
    if (cleanLogo && !isSafeHttpUrl(cleanLogo, true)) {
      res.status(400).json({ error: 'logoUrl must be a valid HTTP(S) URL or asset path.' });
      return;
    }
    safePatch.logoUrl = cleanLogo;
  }
  const current = await getSetting<Record<string, unknown>>('branding', {});
  const updated = { ...current, ...safePatch };
  await setSetting('branding', updated);
  await logAdminAction(req.user!.id, 'update_branding', 'application_settings', 'branding', updated);
  res.json({ branding: updated });
});

router.put('/admin/settings/global', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const b = (req.body || {}) as Record<string, unknown>;
  const safePatch: Record<string, unknown> = {};
  if (b.derivAppId !== undefined) {
    const cleanId = String(b.derivAppId).trim();
    if (!/^[A-Za-z0-9_-]{2,64}$/.test(cleanId)) {
      res.status(400).json({ error: 'Deriv App ID must be 2-64 alphanumeric characters (e.g. 34ZNHHLmmHMEpuNcPbnzg or numeric ID).' });
      return;
    }
    safePatch.derivAppId = cleanId;
  }
  if (b.kesRate !== undefined) {
    const n = Number(b.kesRate);
    if (!Number.isFinite(n) || n < 10 || n > 1000) {
      res.status(400).json({ error: 'kesRate must be between 10 and 1000.' });
      return;
    }
    safePatch.kesRate = Number(n.toFixed(4));
  }
  if (b.tickerText !== undefined) safePatch.tickerText = String(b.tickerText).trim().slice(0, 300);
  if (b.maintenanceMode !== undefined) safePatch.maintenanceMode = Boolean(b.maintenanceMode);
  if (b.allowRegistration !== undefined) safePatch.allowRegistration = Boolean(b.allowRegistration);
  if (b.defaultVirtualBalance !== undefined) {
    const v = Number(b.defaultVirtualBalance);
    if (!Number.isFinite(v) || v < 0 || v > 1000000) {
      res.status(400).json({ error: 'defaultVirtualBalance must be between 0 and 1,000,000.' });
      return;
    }
    safePatch.defaultVirtualBalance = Number(v.toFixed(2));
  }
  if (b.quantumIsolated !== undefined) safePatch.quantumIsolated = Boolean(b.quantumIsolated);
  if (b.adminPrivateSlug !== undefined) {
    const slug = String(b.adminPrivateSlug).trim().replace(/^\/+/, '');
    if (!/^[a-z0-9-]{4,64}$/i.test(slug)) {
      res.status(400).json({ error: 'adminPrivateSlug must be 4-64 alphanumeric/hyphen characters.' });
      return;
    }
    safePatch.adminPrivateSlug = slug;
  }
  const current = await getSetting<Record<string, unknown>>('global', {});
  const updated = { ...current, ...safePatch };
  await setSetting('global', updated);
  await logAdminAction(req.user!.id, 'update_global_settings', 'application_settings', 'global', updated);
  res.json({ global: updated });
});

router.put('/admin/settings/zuritrade-bridge', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const { baseUrl, webhookSecret, clearDbSecret, enabled, merchantName, accountNumber } = req.body || {};
  try {
    const saved = await saveBridgeConfig({
      baseUrl: baseUrl !== undefined ? String(baseUrl) : undefined,
      webhookSecret: webhookSecret !== undefined ? String(webhookSecret) : undefined,
      clearDbSecret: Boolean(clearDbSecret),
      enabled: enabled !== undefined ? Boolean(enabled) : undefined,
      merchantName: merchantName !== undefined ? String(merchantName) : undefined,
      accountNumber: accountNumber !== undefined ? String(accountNumber) : undefined,
    });
    await logAdminAction(req.user!.id, 'update_zuritrade_bridge', 'application_settings', 'zuritrade_bridge', {
      baseUrl: saved.baseUrl,
      enabled: saved.enabled,
      merchantName: saved.merchantName,
      accountNumber: saved.accountNumber,
      webhookSecretUpdated: Boolean(webhookSecret && String(webhookSecret).trim()),
      clearDbSecret: Boolean(clearDbSecret),
    });
    res.json({
      zuritradeBridge: {
        baseUrl: saved.baseUrl,
        enabled: saved.enabled,
        merchantName: saved.merchantName,
        accountNumber: saved.accountNumber,
        webhookSecretSet: Boolean(saved.secret),
        dbSecretSet: saved.dbSecretSet,
        envSecretActive: saved.envSecretActive,
        webhookPath: '/api/deriv/webhook',
      },
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save ZuriTrade bridge config' });
  }
});

router.post('/admin/settings/zuritrade-bridge/test', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ping = await pingZuritradeBridge();
  await logAdminAction(req.user!.id, 'test_zuritrade_bridge', 'application_settings', 'zuritrade_bridge', {
    url: ping.url,
    ok: ping.ok,
    status: ping.status,
  });
  if (!ping.ok) {
    res.status(502).json({ error: ping.error || 'Unable to reach ZuriTrade Connect', ...ping });
    return;
  }
  res.json(ping);
});

router.get('/admin/settings/trading-engine', requireDb, requireAdmin, requirePermission('engine.manage'), async (_req, res) => {
  const tradingEngine = await getSetting('trading_engine', {
    botWinRatePct: 76,
    analyserWinRatePct: 82,
    accuWinRatePct: 78,
    manualOptionsWinRatePct: 68,
    siteSettlementForLockedReal: true,
    liveMicroTickEnabled: true,
  });
  res.json({ tradingEngine });
});

router.put('/admin/settings/trading-engine', requireDb, requireAdmin, requirePermission('engine.manage'), async (req: AuthRequest, res) => {
  const b = req.body || {};
  const current = await getSetting<any>('trading_engine', {});
  const clamp = (v: unknown, def: number) => Math.max(5, Math.min(96, Number(v ?? def)));
  const updated = {
    botWinRatePct: clamp(b.botWinRatePct, current.botWinRatePct ?? 76),
    analyserWinRatePct: clamp(b.analyserWinRatePct, current.analyserWinRatePct ?? 82),
    accuWinRatePct: clamp(b.accuWinRatePct, current.accuWinRatePct ?? 78),
    manualOptionsWinRatePct: clamp(b.manualOptionsWinRatePct, current.manualOptionsWinRatePct ?? 68),
    siteSettlementForLockedReal:
      b.siteSettlementForLockedReal !== undefined
        ? Boolean(b.siteSettlementForLockedReal)
        : current.siteSettlementForLockedReal ?? true,
    liveMicroTickEnabled:
      b.liveMicroTickEnabled !== undefined ? Boolean(b.liveMicroTickEnabled) : current.liveMicroTickEnabled ?? true,
  };
  await setSetting('trading_engine', updated);
  await logAdminAction(req.user!.id, 'update_trading_engine', 'application_settings', 'trading_engine', updated);
  res.json({ tradingEngine: updated });
});

// Deriv Commissions & App Markup — powered by real Deriv Partners REST GET /applications/v1/markup-statistics
router.get('/admin/commissions', requireDb, requireAdmin, requireSuperAdmin, async (req, res) => {
  const dateFrom = String(req.query.date_from || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
  const dateTo = String(req.query.date_to || new Date().toISOString().slice(0, 10));
  const commConfig = await getSetting<any>('commissions', {});
  const activeAppIdStr = /^[A-Za-z0-9_-]{2,64}$/.test(String(commConfig.derivAppId || '').trim())
    ? String(commConfig.derivAppId).trim()
    : getActiveDerivAppId();

  const ownerAuth = await queryOne<any>(
    "SELECT encrypted_token, token_iv, token_auth_tag FROM account_authorizations WHERE auth_type = 'owner_markup' AND revoked_at IS NULL ORDER BY id DESC LIMIT 1"
  );

  let markupStatistics: any = null;
  let markupDetails: any[] = [];
  let appList: any[] = [];
  let liveError = '';
  let restVerified = false;
  let restAppMeta: any = null;

  if (ownerAuth) {
    try {
      const ownerToken = decryptToken(ownerAuth.encrypted_token, ownerAuth.token_iv, ownerAuth.token_auth_tag);
      const restResp = await derivRestRequest<{ data?: any }>(
        `/applications/v1/markup-statistics?date_from=${encodeURIComponent(dateFrom)}&date_to=${encodeURIComponent(dateTo)}`,
        ownerToken,
        {
          method: 'GET',
          headers: {
            'Deriv-App-ID': activeAppIdStr,
          },
        }
      );

      const data = restResp?.data || restResp || {};
      restVerified = true;
      markupStatistics = {
        total_app_markup_usd: Number(data.total_app_markup_usd ?? data.total_markup_usd ?? data.app_markup_usd ?? 0),
        total_volume_usd: Number(data.total_volume_usd ?? data.volume_usd ?? 0),
        total_payout_usd: Number(data.total_payout_usd ?? 0),
        total_transactions_count: Number(
          data.total_contract_count ?? data.total_transactions_count ?? data.total_trades ?? 0
        ),
        total_client_count: Number(data.total_client_count ?? data.active_clients ?? 0),
        breakdown: Array.isArray(data.breakdown)
          ? data.breakdown
          : Array.isArray(data.applications)
            ? data.applications
            : [],
      };

      if (Array.isArray(data.applications)) {
        appList = data.applications;
        restAppMeta =
          data.applications.find((a: any) => String(a.app_id || a.id || '') === activeAppIdStr) ||
          data.applications[0] ||
          null;
      }

      if (Array.isArray(data.transactions)) {
        markupDetails = data.transactions;
      }
    } catch (restErr) {
      const restMsg = restErr instanceof Error ? restErr.message : 'Unable to fetch Deriv Partners REST markup statistics';
      // Optional legacy WS fallback only when app_id is purely numeric
      if (/^\d+$/.test(activeAppIdStr)) {
        try {
          const ownerToken = decryptToken(ownerAuth.encrypted_token, ownerAuth.token_iv, ownerAuth.token_auth_tag);
          const [statsResp, detailsResp, appsResp] = await Promise.all([
            derivWs.requestWithToken(ownerToken, { app_markup_statistics: 1, date_from: dateFrom, date_to: dateTo }, 6000),
            derivWs.requestWithToken(ownerToken, { app_markup_details: 1, date_from: dateFrom, date_to: dateTo, limit: 50, sort: 'DESC' }, 6000),
            derivWs.requestWithToken(ownerToken, { app_list: 1 }, 6000),
          ]);
          markupStatistics = statsResp?.app_markup_statistics || null;
          markupDetails = detailsResp?.app_markup_details?.transactions || [];
          appList = appsResp?.app_list || [];
          restVerified = Boolean(markupStatistics);
        } catch (wsErr) {
          liveError = `${restMsg} | Legacy WS: ${wsErr instanceof Error ? wsErr.message : 'failed'}`;
        }
      } else {
        liveError = restMsg;
      }
    }
  } else {
    liveError = 'Owner Personal Access Token / OAuth token with application_read scope is not saved yet.';
  }

  const activeAppInfo =
    restAppMeta ||
    appList.find((a: any) => String(a.app_id || a.id || '') === activeAppIdStr) ||
    null;

  const localVol =
    (await queryOne<{ vol: number; cnt: number }>(
      "SELECT COALESCE(SUM(stake), 0) as vol, COUNT(*)::int as cnt FROM virtual_orders WHERE COALESCE(execution_mode, 'virtual') = 'deriv'"
    )) || { vol: 0, cnt: 0 };

  res.json({
    config: {
      derivAppId: activeAppIdStr,
      markupPercentage: Number(commConfig.markupPercentage ?? 3.0),
      affiliateLink:
        commConfig.affiliateLink && commConfig.affiliateLink !== 'https://track.deriv.com/_tradederiv_ib/'
          ? commConfig.affiliateLink
          : 'https://t.deriv.link?t=FSDRTFVTSKPA',
      affiliateCode: commConfig.affiliateCode || 'VNMH2VHBRTFN',
      affiliateToken: commConfig.affiliateToken || 'FSDRTFVTSKPA',
      affiliateTierRate: Number(commConfig.affiliateTierRate ?? 30.0),
      hasOwnerToken: Boolean(ownerAuth),
    },
    diagnostics: {
      ownerTokenConfigured: Boolean(ownerAuth),
      restVerified,
      domainVerified: Boolean(restVerified || activeAppInfo?.redirect_uri),
      markupConfigured: activeAppInfo
        ? Number(activeAppInfo.app_markup_percentage ?? activeAppInfo.markup_percentage ?? 0) > 0
        : Number(commConfig.markupPercentage || 0) > 0,
      appMarkupPctOnDeriv: activeAppInfo
        ? Number(activeAppInfo.app_markup_percentage ?? activeAppInfo.markup_percentage ?? 0)
        : null,
      liveError,
    },
    markupStatistics: markupStatistics || {
      total_app_markup_usd: 0,
      total_volume_usd: 0,
      total_transactions_count: 0,
      total_client_count: 0,
      breakdown: [],
    },
    markupDetails,
    appList,
    localDerivVolumeUsd: Number(localVol.vol || 0),
    localDerivTradeCount: Number(localVol.cnt || 0),
    dateFrom,
    dateTo,
  });
});

router.put('/admin/commissions/config', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const { derivAppId, markupPercentage, affiliateLink, affiliateCode, affiliateToken, affiliateTierRate, ownerAdminToken } =
    req.body || {};
  if (derivAppId !== undefined && String(derivAppId).trim() !== '') {
    if (!/^[A-Za-z0-9_-]{2,64}$/.test(String(derivAppId).trim())) {
      res.status(400).json({
        error: 'Deriv App ID must be 2-64 alphanumeric characters (e.g. 34ZNHHLmmHMEpuNcPbnzg or numeric ID), never a token with spaces.',
      });
      return;
    }
  }
  if (affiliateLink !== undefined && String(affiliateLink).trim() !== '' && !isSafeHttpUrl(affiliateLink)) {
    res.status(400).json({ error: 'Affiliate link must be a valid http(s) URL.' });
    return;
  }
  if (markupPercentage !== undefined) {
    const mp = Number(markupPercentage);
    if (!Number.isFinite(mp) || mp < 0 || mp > 50) {
      res.status(400).json({ error: 'Markup percentage must be between 0 and 50.' });
      return;
    }
  }
  if (affiliateTierRate !== undefined) {
    const atr = Number(affiliateTierRate);
    if (!Number.isFinite(atr) || atr < 0 || atr > 100) {
      res.status(400).json({ error: 'Affiliate tier rate must be between 0 and 100.' });
      return;
    }
  }
  const current = await getSetting<any>('commissions', {});
  const updated = {
    ...current,
    ...(derivAppId ? { derivAppId: String(derivAppId).trim() } : {}),
    ...(markupPercentage !== undefined ? { markupPercentage: Number(markupPercentage) } : {}),
    ...(affiliateLink !== undefined ? { affiliateLink: String(affiliateLink).trim() } : {}),
    ...(affiliateCode !== undefined ? { affiliateCode: String(affiliateCode).trim() } : {}),
    ...(affiliateToken !== undefined ? { affiliateToken: String(affiliateToken).trim() } : {}),
    ...(affiliateTierRate !== undefined ? { affiliateTierRate: Number(affiliateTierRate) } : {}),
    hasOwnerToken: Boolean((ownerAdminToken && String(ownerAdminToken).trim().length > 5) || current.hasOwnerToken),
  };
  await setSetting('commissions', updated);

  if (derivAppId) {
    const g = await getSetting<any>('global', {});
    await setSetting('global', { ...g, derivAppId: String(derivAppId).trim() });
  }

  if (ownerAdminToken && String(ownerAdminToken).trim().length > 5) {
    const enc = encryptToken(String(ownerAdminToken).trim());
    await execute("UPDATE account_authorizations SET revoked_at = NOW() WHERE auth_type = 'owner_markup'");
    await execute(
      `INSERT INTO account_authorizations (user_id, auth_type, encrypted_token, token_iv, token_auth_tag, scopes)
       VALUES ($1, 'owner_markup', $2, $3, $4, 'application_read read admin')`,
      [req.user!.id, enc.encryptedToken, enc.iv, enc.authTag]
    );
  }

  await logAdminAction(req.user!.id, 'update_commission_config', 'application_settings', 'commissions');
  res.json({ config: updated });
});

// Scoped Users Search, Export & CRUD
router.get('/admin/users', requireDb, requireAdmin, requirePermission('users.view'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
  const toolFilter = typeof req.query.tool === 'string' ? req.query.tool.trim().toLowerCase() : '';
  const originFilter = typeof req.query.origin === 'string' ? req.query.origin.trim().toLowerCase() : '';
  const limit = parseBoundedInt(req.query.limit, 80, 1, 200);
  const offset = parseBoundedInt(req.query.offset, 0, 0, 100000);

  if (q && !hasPermission(ctx, 'users.search')) {
    res.status(403).json({ error: "Permission 'users.search' is required to search user records.", code: 'PERMISSION_DENIED' });
    return;
  }

  const params: unknown[] = [];
  const where: string[] = [buildScopedClientCondition(ctx, 'u', params)];

  // Keep Quantum-only users separated from main TradeDeriv list unless explicitly requested
  if (originFilter === 'quantum') {
    where.push(`COALESCE(NULLIF(u.user_origin, ''), 'tradederiv') = 'quantum'`);
  } else if (originFilter === 'tradederiv') {
    where.push(`COALESCE(NULLIF(u.user_origin, ''), 'tradederiv') <> 'quantum'`);
  } else if (originFilter !== 'all' && toolFilter !== 'quantum') {
    where.push(`COALESCE(NULLIF(u.user_origin, ''), 'tradederiv') <> 'quantum'`);
  }

  if (toolFilter === 'tradederiv') {
    where.push(`(LOWER(u.role) = 'owner' OR COALESCE(u.access_tradederiv, TRUE) = TRUE)`);
  } else if (toolFilter === 'quantum') {
    where.push(`(LOWER(u.role) = 'owner' OR COALESCE(u.access_quantum, TRUE) = TRUE)`);
  } else if (toolFilter === 'metat5') {
    where.push(`(LOWER(u.role) = 'owner' OR COALESCE(u.access_metat5, TRUE) = TRUE)`);
  }

  if (q) {
    params.push(`%${q}%`);
    where.push(`(LOWER(u.email) LIKE $${params.length} OR LOWER(u.full_name) LIKE $${params.length} OR LOWER(COALESCE(u.deriv_client_id, '')) LIKE $${params.length} OR LOWER(COALESCE(u.demo_client_id, '')) LIKE $${params.length} OR LOWER(COALESCE(u.phone, '')) LIKE $${params.length})`);
  }
  if (statusFilter === 'active' || statusFilter === 'suspended') {
    params.push(statusFilter);
    where.push(`u.status = $${params.length}`);
  } else if (statusFilter === 'trading_frozen') {
    where.push('COALESCE(u.trading_suspended, FALSE) = TRUE');
  }

  params.push(limit, offset);
  const users = await query(
    `SELECT u.id, u.email, u.full_name, u.phone, u.country, u.role, u.status,
            COALESCE(u.trading_suspended, FALSE) as trading_suspended, u.locked_until,
            COALESCE(u.access_tradederiv, TRUE) as access_tradederiv,
            COALESCE(u.access_quantum, TRUE) as access_quantum,
            COALESCE(u.access_metat5, TRUE) as access_metat5,
            COALESCE(NULLIF(u.user_origin, ''), 'tradederiv') as user_origin,
            CASE WHEN ${ctx.isSuperAdmin ? 'TRUE' : 'FALSE'} THEN COALESCE(u.subscription_fee_paid, 0) ELSE NULL END as subscription_fee_paid,
            u.email_verified, u.preferred_currency,
            u.virtual_workspace_balance, u.demo_wallets_json, u.real_wallets_json,
            u.exchange_balances_json, u.real_exchange_balances_json, u.deriv_nickname, u.deriv_client_id, u.demo_client_id,
            u.originating_device_id, u.assigned_admin_id, u.created_by_admin_id,
            COALESCE(NULLIF(u.ownership_verification_status, ''), 'verified') as ownership_verification_status,
            COALESCE(NULLIF(u.poi_status, ''), 'verified') as poi_status,
            COALESCE(NULLIF(u.poa_status, ''), 'verified') as poa_status,
            COALESCE(NULLIF(u.profile_verification_status, ''), 'verified') as profile_verification_status,
            rd.device_uid as originating_device_uid, adm.email as assigned_admin_email,
            COALESCE(u.last_login_at, u.updated_at, u.created_at) as last_login_at, u.created_at
     FROM users u
     LEFT JOIN registered_devices rd ON rd.id = u.originating_device_id
     LEFT JOIN users adm ON adm.id = u.assigned_admin_id
     WHERE ${where.join(' AND ')}
     ORDER BY COALESCE(u.last_login_at, u.updated_at, u.created_at) DESC, u.id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  res.json({ users });
});

router.get('/admin/users/export', requireDb, requireAdmin, requirePermission('users.export'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const format = String(req.query.format || 'csv').toLowerCase() === 'json' ? 'json' : 'csv';
  const params: unknown[] = [];
  const scopeWhere = buildScopedClientCondition(ctx, 'u', params);

  const rows = await query<any>(
    `SELECT u.id, u.email, u.full_name, u.deriv_client_id, u.demo_client_id, u.status, u.preferred_currency,
            u.virtual_workspace_balance, u.real_wallets_json, u.originating_device_id, u.assigned_admin_id,
            COALESCE(NULLIF(u.ownership_verification_status, ''), 'verified') as ownership_verification_status,
            u.last_login_at, u.created_at
     FROM users u
     WHERE ${scopeWhere}
     ORDER BY u.id DESC LIMIT 500`,
    params
  );

  await logAdminAction(ctx.userId, 'export_scoped_users', 'users', String(rows.length), { format, count: rows.length }, {
    ipAddress: reqIp(req),
    actionResult: 'success',
    deviceId: ctx.deviceId,
    actorRole: ctx.adminRoleSlug,
  });

  if (format === 'json') {
    res.json({ users: rows });
    return;
  }

  const esc = csvSafeCell;
  const lines = [
    ['ID', 'Email', 'Full Name', 'Client ID', 'Status', 'Currency', 'Demo Main USD', 'Real Main USD', 'Ownership Status', 'Originating Device ID', 'Last Login'].join(','),
    ...rows.map((r: any) => {
      let realMain = 0;
      try {
        realMain = Number(JSON.parse(r.real_wallets_json || '{}').main_usd ?? 0);
      } catch {
        realMain = 0;
      }
      return [
        r.id,
        esc(r.email),
        esc(r.full_name),
        esc(r.deriv_client_id),
        esc(r.status),
        esc(r.preferred_currency || 'USD'),
        Number(r.virtual_workspace_balance ?? 0).toFixed(2),
        realMain.toFixed(2),
        esc(r.ownership_verification_status),
        r.originating_device_id ?? '',
        esc(r.last_login_at || r.created_at),
      ].join(',');
    }),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="scoped-traders-export.csv"');
  res.send(lines.join('\n'));
});

router.post('/admin/users', requireDb, requireAdmin, requirePermission('users.create'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const {
    email,
    password = 'ChangeMe123!',
    full_name = 'New Trader',
    phone = '',
    country = '',
    role = 'user',
    virtual_workspace_balance = 10000,
    assignedAdminId,
    originatingDeviceId,
    subscription_fee_paid,
    access_tradederiv = true,
    access_quantum = true,
    access_metat5 = true,
  } = req.body || {};
  if (!ctx.isSuperAdmin && subscription_fee_paid !== undefined && String(subscription_fee_paid).trim() !== '' && Number(subscription_fee_paid) !== 0) {
    await logAdminAction(ctx.userId, 'blocked_subscription_fee_create', 'users', String(email || ''), { subscription_fee_paid }, {
      ipAddress: reqIp(req),
      actionResult: 'denied',
      actorRole: ctx.adminRoleSlug,
    });
    res.status(403).json({ error: 'Super Admin authorization is required to set paid subscription fees.' });
    return;
  }
  const initialSubPaid = ctx.isSuperAdmin && subscription_fee_paid !== undefined && String(subscription_fee_paid).trim() !== ''
    ? Number(subscription_fee_paid)
    : 0;
  if (!Number.isFinite(initialSubPaid) || initialSubPaid < 0 || initialSubPaid > 100_000) {
    res.status(400).json({ error: 'Subscription fee paid must be a valid non-negative USD amount.' });
    return;
  }
  if (!email) {
    res.status(400).json({ error: 'Email is required' });
    return;
  }
  const cleanRole = String(role || 'user').trim().toLowerCase();
  if (!['user', 'trader'].includes(cleanRole)) {
    await logAdminAction(ctx.userId, 'blocked_admin_escalation_create_user', 'users', String(email), { attemptedRole: cleanRole }, {
      ipAddress: reqIp(req),
      actionResult: 'denied',
      actorRole: ctx.adminRoleSlug,
    });
    res.status(403).json({ error: 'Only trader accounts can be created here. Only the Owner can add an existing email as Admin.' });
    return;
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const cleanPassword = String(password || '').trim();
  if (cleanPassword.length < 6) {
    res.status(400).json({ error: 'Password must be at least 6 characters' });
    return;
  }
  const rawPhone = String(phone || '').trim();
  const cleanPhone = rawPhone ? normalizeKenyaPhone(rawPhone) : '';
  if (rawPhone && !cleanPhone) {
    res.status(400).json({ error: 'Enter a valid phone number (e.g. 07XXXXXXXX or +2547XXXXXXXX).' });
    return;
  }
  const cleanCountry = String(country || '').trim().slice(0, 64);
  const hash = await hashPasswordArgon2id(cleanPassword);

  const targetAdminId = ctx.isSuperAdmin
    ? assignedAdminId !== undefined
      ? assignedAdminId
        ? Number(assignedAdminId)
        : null
      : null
    : ctx.userId;

  const targetDeviceId = ctx.isSuperAdmin
    ? originatingDeviceId !== undefined
      ? originatingDeviceId
        ? Number(originatingDeviceId)
        : null
      : ctx.deviceId
    : ctx.deviceId;

  const verificationStatus = 'verified';

  try {
    const initialDemoMain = Number(virtual_workspace_balance);
    const initialDemoWallets = JSON.stringify({
      main_usd: initialDemoMain,
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    });
    const initialRealWallets = JSON.stringify({
      main_usd: 0,
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
    });
    const user = await withTransaction(async (client) => {
      const { realClientId, demoClientId } = await generateUniqueUserClientIds(client);
      const uRes = await client.query<any>(
        `INSERT INTO users
          (email, password_hash, full_name, phone, country, role, status, email_verified, poi_status, poa_status, profile_verification_status, virtual_workspace_balance, real_wallets_json, demo_wallets_json, deriv_client_id, demo_client_id,
           originating_device_id, assigned_admin_id, created_by_admin_id, ownership_verification_status, subscription_fee_paid,
           access_tradederiv, access_quantum, access_metat5, user_origin)
         VALUES ($1, $2, $3, $4, $5, $6, 'active', TRUE, 'verified', 'verified', 'verified', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, 'tradederiv')
         RETURNING id, email, full_name, phone, country, role, status, email_verified,
                   access_tradederiv, access_quantum, access_metat5, user_origin,
                   poi_status, poa_status, profile_verification_status, preferred_currency,
                   virtual_workspace_balance, deriv_client_id, demo_client_id, originating_device_id, assigned_admin_id, created_by_admin_id,
                   ownership_verification_status,
                   CASE WHEN ${ctx.isSuperAdmin ? 'TRUE' : 'FALSE'} THEN COALESCE(subscription_fee_paid, 0) ELSE NULL END as subscription_fee_paid,
                   created_at`,
        [
          cleanEmail,
          hash,
          full_name,
          cleanPhone,
          cleanCountry,
          ctx.isSuperAdmin ? cleanRole : 'user',
          initialDemoMain,
          initialRealWallets,
          initialDemoWallets,
          realClientId,
          demoClientId,
          targetDeviceId,
          targetAdminId,
          ctx.userId,
          verificationStatus,
          Number(initialSubPaid.toFixed(2)),
          Boolean(access_tradederiv),
          Boolean(access_quantum),
          Boolean(access_metat5),
        ]
      );
      const created = uRes.rows[0];

      if (targetDeviceId) {
        await client.query(
          `INSERT INTO client_device_assignments (user_id, device_id, assigned_by_admin_id, assignment_source, verification_status, is_active)
           VALUES ($1, $2, $3, 'admin_created_user', 'verified', TRUE)
           ON CONFLICT (user_id, device_id) DO NOTHING`,
          [created.id, targetDeviceId, ctx.userId]
        );
      }
      if (targetAdminId) {
        await client.query(
          `INSERT INTO client_admin_assignments (user_id, admin_user_id, device_id, assigned_by_admin_id, verification_status, is_active)
           VALUES ($1, $2, $3, $4, 'verified', TRUE)
           ON CONFLICT (user_id, admin_user_id) DO NOTHING`,
          [created.id, targetAdminId, targetDeviceId, ctx.userId]
        );
      }
      return created;
    });

    await logAdminAction(ctx.userId, 'create_user', 'users', String(user.id), {
      email: cleanEmail,
      assignedAdminId: targetAdminId,
      originatingDeviceId: targetDeviceId,
    }, {
      ipAddress: reqIp(req),
      actionResult: 'success',
      deviceId: targetDeviceId,
      actorRole: ctx.adminRoleSlug,
    });
    res.status(201).json({ user });
  } catch (err) {
    if ((err as any)?.code === '23505') {
      res.status(400).json({ error: 'An account with this email already exists.' });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create user' });
  }
});

router.get('/admin/users/:id/activity', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid user ID required' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'users.view', id, 'view_user_activity'))) return;
  const activityCtx = getAdminRequestContext(req);
  const [user, accounts, orders, transactions] = await Promise.all([
    queryOne(
      `SELECT u.id, u.email, u.full_name, u.phone, u.country, u.role, u.status, COALESCE(u.trading_suspended, FALSE) as trading_suspended,
              CASE WHEN ${activityCtx?.isSuperAdmin ? 'TRUE' : 'FALSE'} THEN COALESCE(u.subscription_fee_paid, 0) ELSE NULL END as subscription_fee_paid,
              u.locked_until, u.virtual_workspace_balance, u.demo_wallets_json, u.real_wallets_json, u.exchange_balances_json, u.real_exchange_balances_json, u.deriv_client_id, u.demo_client_id,
              u.originating_device_id, u.assigned_admin_id, u.created_by_admin_id,
              COALESCE(NULLIF(u.ownership_verification_status, ''), 'verified') as ownership_verification_status,
              COALESCE(NULLIF(u.poi_status, ''), 'verified') as poi_status,
              COALESCE(NULLIF(u.poa_status, ''), 'verified') as poa_status,
              COALESCE(NULLIF(u.profile_verification_status, ''), 'verified') as profile_verification_status,
              u.created_at,
              rd.device_uid as originating_device_uid, adm.email as assigned_admin_email
       FROM users u
       LEFT JOIN registered_devices rd ON rd.id = u.originating_device_id
       LEFT JOIN users adm ON adm.id = u.assigned_admin_id
       WHERE u.id = $1`,
      [id]
    ),
    query(`SELECT ${ACCOUNT_COLS} FROM connected_accounts WHERE user_id = $1 ORDER BY id DESC LIMIT 30`, [id]),
    query(
      `SELECT ${ADMIN_ORDER_COLS} FROM virtual_orders vo WHERE vo.user_id = $1 ORDER BY vo.id DESC LIMIT 40`,
      [id]
    ),
    query(
      `SELECT id, user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, created_at
       FROM cashier_transactions WHERE user_id = $1 ORDER BY id DESC LIMIT 40`,
      [id]
    ),
  ]);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  res.json({ user, accounts, orders, transactions });
});

router.post('/admin/balances/adjust', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const {
    userId,
    accountMode = 'demo',
    walletBucket = 'main_usd',
    operation = 'credit',
    amount,
    reason = 'Administrative balance adjustment',
  } = req.body || {};

  const targetUserId = Number(userId);
  if (!targetUserId) {
    res.status(400).json({ error: 'Valid userId is required' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'users.edit', targetUserId, 'adjust_balance'))) return;
  if (!checkReauthHeader(req, res)) return;

  const rawAmt = Number(amount);
  const amountCents = toCents(amount);
  if (!Number.isFinite(rawAmt) || amountCents < 0 || rawAmt > 100_000_000 || (operation !== 'set' && amountCents <= 0)) {
    res.status(400).json({ error: 'Valid userId and positive finite adjustment amount are required' });
    return;
  }

  const mode = accountMode === 'real' ? 'real' : 'demo';
  const requestedBucket = String(walletBucket || 'main_usd') as WalletBucketKey;
  if (!WALLET_BUCKET_KEYS.includes(requestedBucket)) {
    res.status(400).json({ error: 'Invalid walletBucket specified' });
    return;
  }
  const bucket: WalletBucketKey = requestedBucket;
  const bucketMeta = WALLET_BUCKET_META[bucket];
  const op = ['credit', 'debit', 'set'].includes(String(operation)) ? String(operation) : 'credit';

  try {
    const result = await withTransaction(async (client) => {
      const userRes = await client.query<any>(
        `SELECT id, email, virtual_workspace_balance, demo_wallets_json, real_wallets_json,
                exchange_balances_json, real_exchange_balances_json
         FROM users WHERE id = $1 FOR UPDATE`,
        [targetUserId]
      );
      const u = userRes.rows[0];
      if (!u) throw new Error('Trader account not found');

      const dw = parseSafeWalletJson(u.demo_wallets_json, {
        main_usd: Number(u.virtual_workspace_balance ?? 0),
        options: 0,
        mt5_standard: 0,
        mt5_gold: 0,
        exchange_usdt: 0,
      });
      const rw = parseSafeWalletJson(u.real_wallets_json, {
        main_usd: 0,
        options: 0,
        mt5_standard: 0,
        mt5_gold: 0,
        exchange_usdt: 0,
      });
      const demoExch = parseSafeWalletJson(u.exchange_balances_json, { USDT: 0, USDC: 0, BTC: 0, ETH: 0 });
      const realExch = parseSafeWalletJson(u.real_exchange_balances_json, { USDT: 0, USDC: 0, BTC: 0, ETH: 0 });

      const currentVal =
        mode === 'demo'
          ? bucket === 'main_usd'
            ? u.virtual_workspace_balance ?? dw.main_usd ?? 0
            : bucket === 'exchange_usdt'
              ? demoExch.USDT ?? dw.exchange_usdt ?? 0
              : dw[bucket] ?? 0
          : bucket === 'exchange_usdt'
            ? realExch.USDT ?? rw.exchange_usdt ?? 0
            : rw[bucket] ?? 0;

      const currentCents = toCents(currentVal);

      let nextCents = currentCents;
      if (op === 'credit') {
        nextCents = currentCents + amountCents;
      } else if (op === 'debit') {
        if (currentCents < amountCents) {
          throw new Error(`Insufficient ${bucketMeta.label} balance ($${fromCents(currentCents).toFixed(2)}) for debit of $${fromCents(amountCents).toFixed(2)}`);
        }
        nextCents = currentCents - amountCents;
      } else {
        nextCents = amountCents;
      }

      const deltaCents = nextCents - currentCents;
      const prevBal = fromCents(currentCents);
      const nextBal = fromCents(nextCents);

      if (mode === 'demo') {
        dw[bucket] = nextBal;
        dw.db_locked = true;
        if (bucket === 'exchange_usdt') {
          demoExch.USDT = nextBal;
        }
        const nextMain = bucket === 'main_usd' ? nextBal : fromCents(toCents(dw.main_usd ?? u.virtual_workspace_balance ?? 0));
        await client.query(
          `UPDATE users
           SET virtual_workspace_balance = $1,
               demo_wallets_json = $2,
               exchange_balances_json = $3,
               updated_at = NOW()
           WHERE id = $4`,
          [nextMain, JSON.stringify(dw), JSON.stringify(demoExch), targetUserId]
        );
        await client.query(
          'UPDATE connected_accounts SET balance_locked_by_admin = TRUE, updated_at = NOW() WHERE user_id = $1 AND is_virtual = TRUE',
          [targetUserId]
        );
      } else {
        rw[bucket] = nextBal;
        rw.db_locked = true;
        if (bucket === 'exchange_usdt') {
          realExch.USDT = nextBal;
        }
        await client.query(
          `UPDATE users
           SET real_wallets_json = $1,
               real_exchange_balances_json = $2,
               updated_at = NOW()
           WHERE id = $3`,
          [JSON.stringify(rw), JSON.stringify(realExch), targetUserId]
        );
        await client.query(
          'UPDATE connected_accounts SET balance_locked_by_admin = TRUE, updated_at = NOW() WHERE user_id = $1 AND is_virtual = FALSE',
          [targetUserId]
        );
      }

      const refId = `${deltaCents >= 0 ? 'DEP' : 'WDR'}-${randomId(4).toUpperCase()}`;
      const bucketLabel = `${mode.toUpperCase()} ${bucketMeta.label}`;

      if (deltaCents !== 0) {
        const txSpec = buildBalanceDeltaTx(deltaCents, bucketMeta.label);
        await client.query(
          `INSERT INTO cashier_transactions
            (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'completed', $10, $11)`,
          [
            targetUserId,
            txSpec.txType,
            txSpec.method,
            txSpec.provider,
            txSpec.accountFrom,
            txSpec.accountTo,
            txSpec.amount,
            bucketMeta.currency,
            txSpec.refId,
            mode,
            JSON.stringify({
              adminUserId: req.user!.id,
              operation: op,
              walletBucket: bucket,
              previousBalance: prevBal,
              newBalance: nextBal,
              reason: String(reason || '').slice(0, 240),
            }),
          ]
        );
      }

      await client.query(
        `INSERT INTO administrator_audit_logs
          (admin_user_id, action, target_type, target_id, previous_value, new_value, ip_address, action_result, details_json)
         VALUES ($1, $2, 'users', $3, $4, $5, $6, 'success', $7)`,
        [
          req.user!.id,
          `balance_${op}`,
          String(targetUserId),
          `${bucketLabel}: $${prevBal.toFixed(2)}`,
          `${bucketLabel}: $${nextBal.toFixed(2)}`,
          reqIp(req),
          JSON.stringify({ operation: op, mode, bucket, prevBal, nextBal, referenceId: refId, reason }),
        ]
      );

      return { targetUserId, mode, bucket, prevBal, nextBal, referenceId: refId, dw, rw, demoExch, realExch };
    });

    if (result.mode === 'demo') {
      derivWs.emitUserEvent(targetUserId, 'balance_updated', {
        virtual_workspace_balance: result.dw.main_usd,
        demo_wallets: result.dw,
        demoWallets: result.dw,
        exchange_balances: result.demoExch,
        exchangeBalances: result.demoExch,
      });
    } else {
      derivWs.emitUserEvent(targetUserId, 'balance_updated', {
        real_wallets: result.rw,
        realWallets: result.rw,
        real_exchange_balances: result.realExch,
        realExchangeBalances: result.realExch,
      });
    }
    derivWs.emitUserEvent(targetUserId, 'account_updated', { userId: targetUserId });
    invalidateAuthUserCache(targetUserId);

    res.json({ ok: true, adjustment: result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Balance adjustment failed' });
  }
});

router.patch('/admin/users/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid user ID required' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'users.edit', id, 'edit_user'))) return;

  const {
    email,
    full_name,
    deriv_nickname,
    deriv_client_id,
    demo_client_id,
    preferred_currency,
    phone,
    country,
    role,
    status,
    trading_suspended,
    password,
    virtual_workspace_balance,
    demo_wallets,
    real_wallets,
    exchange_balances,
    real_exchange_balances,
    assigned_admin_id,
    originating_device_id,
    admin_role_id,
    ownership_verification_status,
    poi_status,
    poa_status,
    profile_verification_status,
    subscription_fee_paid,
  } = req.body || {};

  if (!ctx.isSuperAdmin) {
    if (
      assigned_admin_id !== undefined ||
      originating_device_id !== undefined ||
      admin_role_id !== undefined ||
      subscription_fee_paid !== undefined
    ) {
      await logAdminAction(ctx.userId, 'blocked_ownership_or_role_mutation', 'users', String(id), req.body || {}, {
        ipAddress: reqIp(req),
        actionResult: 'denied',
        actorRole: ctx.adminRoleSlug,
      });
      res.status(403).json({ error: 'Super Admin authorization is required to modify client ownership, admin role, or subscription fee attributes.' });
      return;
    }
    if (role !== undefined && !['user', 'trader'].includes(String(role).toLowerCase())) {
      await logAdminAction(ctx.userId, 'blocked_privilege_escalation', 'users', String(id), { attemptedRole: role }, {
        ipAddress: reqIp(req),
        actionResult: 'denied',
        actorRole: ctx.adminRoleSlug,
      });
      res.status(403).json({ error: 'Delegated administrators cannot elevate a user role.' });
      return;
    }
  }

  const ALLOWED_KYC_STATUSES = new Set(['verified', 'pending', 'unverified', 'rejected', 'pending_verification']);
  const normalizeKycVal = (raw: unknown): string | null => {
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const clean = String(raw).trim().toLowerCase();
    return ALLOWED_KYC_STATUSES.has(clean) ? clean : null;
  };
  const nextPoiStatus = normalizeKycVal(poi_status);
  const nextPoaStatus = normalizeKycVal(poa_status);
  const nextProfileVerificationStatus = normalizeKycVal(profile_verification_status);
  const nextOwnershipVerificationStatus = normalizeKycVal(ownership_verification_status);
  if (
    (poi_status !== undefined && !nextPoiStatus) ||
    (poa_status !== undefined && !nextPoaStatus) ||
    (profile_verification_status !== undefined && !nextProfileVerificationStatus) ||
    (ownership_verification_status !== undefined && !nextOwnershipVerificationStatus)
  ) {
    res.status(400).json({ error: 'Invalid verification status value.' });
    return;
  }

  const touchesSensitive =
    password !== undefined ||
    virtual_workspace_balance !== undefined ||
    demo_wallets !== undefined ||
    real_wallets !== undefined ||
    exchange_balances !== undefined ||
    real_exchange_balances !== undefined ||
    status === 'suspended' ||
    status === 'closed' ||
    trading_suspended !== undefined;

  if (touchesSensitive && !checkReauthHeader(req, res)) return;

  const parseWalletPayload = (raw: unknown): Record<string, any> | null => {
    if (raw === undefined || raw === null) return null;
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    }
    return typeof raw === 'object' ? (raw as Record<string, any>) : null;
  };

  const parsedDemoWallets = parseWalletPayload(demo_wallets);
  const parsedRealWallets = parseWalletPayload(real_wallets);
  const parsedDemoExchange = parseWalletPayload(exchange_balances);
  const parsedRealExchange = parseWalletPayload(real_exchange_balances);

  let passwordHash: string | null = null;
  if (password && String(password).trim().length >= 6) {
    passwordHash = await hashPasswordArgon2id(String(password).trim());
  }

  const nextEmail = email ? String(email).trim().toLowerCase() : null;
  let nextPhone: string | null = null;
  if (phone !== undefined) {
    const rawPhone = String(phone ?? '').trim();
    if (!rawPhone) {
      nextPhone = '';
    } else {
      const normalized = normalizeKenyaPhone(rawPhone);
      if (!normalized) {
        res.status(400).json({ error: 'Enter a valid phone number (e.g. 07XXXXXXXX or +2547XXXXXXXX).' });
        return;
      }
      nextPhone = normalized;
    }
  }
  const nextCountry = country !== undefined ? String(country ?? '').trim().slice(0, 64) : null;
  const nextCurrency = preferred_currency
    ? String(preferred_currency).trim().toUpperCase().slice(0, 8)
    : null;

  let nextRealClientId: string | null = null;
  if (deriv_client_id !== undefined && String(deriv_client_id).trim() !== '') {
    const cleanReal = normalizePrefixedId(deriv_client_id).slice(0, 40);
    if (!isValidPrefixedId(cleanReal, 'ROT')) {
      res.status(400).json({ error: 'Real Client ID must start with ROT (e.g. ROT1234567).' });
      return;
    }
    nextRealClientId = cleanReal;
  }

  let nextDemoClientId: string | null = null;
  if (demo_client_id !== undefined && String(demo_client_id).trim() !== '') {
    const cleanDemo = normalizePrefixedId(demo_client_id).slice(0, 40);
    if (!isValidPrefixedId(cleanDemo, 'DOT')) {
      res.status(400).json({ error: 'Demo Client ID must start with DOT (e.g. DOT1234567).' });
      return;
    }
    nextDemoClientId = cleanDemo;
  }

  const sanitizeWalletBucketVal = (val: unknown): number | null => {
    if (val === undefined || val === null || String(val).trim() === '') return null;
    const raw = Number(val);
    const cents = toCents(raw);
    if (!Number.isFinite(raw) || cents < 0 || raw > 100_000_000) {
      throw new Error('All wallet balances must be non-negative finite numbers');
    }
    return fromCents(cents);
  };

  let nextSubscriptionFeePaid: number | null = null;
  if (ctx.isSuperAdmin && subscription_fee_paid !== undefined && String(subscription_fee_paid).trim() !== '') {
    const rawSub = Number(subscription_fee_paid);
    if (!Number.isFinite(rawSub) || rawSub < 0 || rawSub > 100_000) {
      res.status(400).json({ error: 'Paid subscription fee must be a non-negative finite USD amount.' });
      return;
    }
    nextSubscriptionFeePaid = Number(rawSub.toFixed(2));
  }

  try {
    const out = await withTransaction(async (client) => {
      const existingRes = await client.query<any>(
        `SELECT id, role, status, virtual_workspace_balance, demo_wallets_json, real_wallets_json,
                exchange_balances_json, real_exchange_balances_json, COALESCE(subscription_fee_paid, 0) as subscription_fee_paid
         FROM users WHERE id = $1 FOR UPDATE`,
        [id]
      );
      const existing = existingRes.rows[0];
      if (!existing) throw new Error('User not found');

      if (nextRealClientId && nextDemoClientId && nextRealClientId === nextDemoClientId) {
        throw new Error('Real Client ID and Demo Client ID must be unique.');
      }
      for (const candidateId of [nextRealClientId, nextDemoClientId]) {
        if (!candidateId) continue;
        const dupUser = await client.query<{ id: number }>(
          'SELECT id FROM users WHERE (deriv_client_id = $1 OR demo_client_id = $1) AND id <> $2 LIMIT 1',
          [candidateId, id]
        );
        if (dupUser.rows.length > 0) {
          throw new Error(`Client ID ${candidateId} is already assigned to another account.`);
        }
        const dupAcc = await client.query<{ id: number }>(
          'SELECT id FROM connected_accounts WHERE deriv_login_id = $1 AND user_id <> $2 LIMIT 1',
          [candidateId, id]
        );
        if (dupAcc.rows.length > 0) {
          throw new Error(`Client ID ${candidateId} is already assigned to another account.`);
        }
      }

      if (role !== undefined && String(role).toLowerCase() !== String(existing.role || '').toLowerCase()) {
        if (!['user', 'trader'].includes(String(role).toLowerCase())) {
          throw new Error('Administrator promotion and removal must be performed by the Owner in Console Team / Admins & RBAC.');
        }
      }

      const prevDw = parseSafeWalletJson(existing.demo_wallets_json, {
        main_usd: Number(existing.virtual_workspace_balance ?? 0),
        options: 0,
        mt5_standard: 0,
        mt5_gold: 0,
        exchange_usdt: 0,
      });
      const prevRw = parseSafeWalletJson(existing.real_wallets_json, {
        main_usd: 0,
        options: 0,
        mt5_standard: 0,
        mt5_gold: 0,
        exchange_usdt: 0,
      });
      const prevDemoExch = parseSafeWalletJson(existing.exchange_balances_json, { USDT: 0, USDC: 0, BTC: 0, ETH: 0 });
      const prevRealExch = parseSafeWalletJson(existing.real_exchange_balances_json, { USDT: 0, USDC: 0, BTC: 0, ETH: 0 });

      let demoEdited = false;
      const nextDw: Record<string, any> = { ...prevDw };
      if (virtual_workspace_balance !== undefined) {
        const clean = sanitizeWalletBucketVal(virtual_workspace_balance);
        if (clean !== null) {
          if (toCents(clean) !== toCents(prevDw.main_usd ?? existing.virtual_workspace_balance ?? 0)) demoEdited = true;
          nextDw.main_usd = clean;
        }
      }
      if (parsedDemoWallets) {
        for (const k of WALLET_BUCKET_KEYS) {
          const clean = sanitizeWalletBucketVal(parsedDemoWallets[k]);
          if (clean !== null) {
            if (toCents(clean) !== toCents(prevDw[k] ?? 0)) demoEdited = true;
            nextDw[k] = clean;
          }
        }
      }

      let realEdited = false;
      const nextRw: Record<string, any> = { ...prevRw };
      if (parsedRealWallets) {
        for (const k of WALLET_BUCKET_KEYS) {
          const clean = sanitizeWalletBucketVal(parsedRealWallets[k]);
          if (clean !== null) {
            if (toCents(clean) !== toCents(prevRw[k] ?? 0)) realEdited = true;
            nextRw[k] = clean;
          }
        }
      }

      const nextDemoExch: Record<string, any> = { ...prevDemoExch };
      if (parsedDemoExchange) {
        for (const sym of Object.keys(parsedDemoExchange)) {
          const clean = sanitizeWalletBucketVal(parsedDemoExchange[sym]);
          if (clean !== null) nextDemoExch[sym] = clean;
        }
      }
      if (demoEdited || toCents(nextDw.exchange_usdt ?? 0) !== toCents(prevDw.exchange_usdt ?? 0)) {
        nextDemoExch.USDT = Number(nextDw.exchange_usdt ?? 0);
      }

      const nextRealExch: Record<string, any> = { ...prevRealExch };
      if (parsedRealExchange) {
        for (const sym of Object.keys(parsedRealExchange)) {
          const clean = sanitizeWalletBucketVal(parsedRealExchange[sym]);
          if (clean !== null) nextRealExch[sym] = clean;
        }
      }
      if (realEdited || toCents(nextRw.exchange_usdt ?? 0) !== toCents(prevRw.exchange_usdt ?? 0)) {
        nextRealExch.USDT = Number(nextRw.exchange_usdt ?? 0);
      }

      if (demoEdited) nextDw.db_locked = true;
      if (realEdited) nextRw.db_locked = true;

      const nextDemoMainForCol =
        demoEdited || virtual_workspace_balance !== undefined || parsedDemoWallets?.main_usd !== undefined
          ? Number(nextDw.main_usd ?? 0)
          : null;
      const mergedDemoWallets = demoEdited ? nextDw : null;
      const mergedRealWallets = realEdited ? nextRw : null;
      const mergedDemoExch = demoEdited || parsedDemoExchange ? nextDemoExch : null;
      const mergedRealExch = realEdited || parsedRealExchange ? nextRealExch : null;

      const safeNextRole =
        role !== undefined && ['user', 'trader'].includes(String(role).toLowerCase()) ? 'user' : null;

      const updatedRes = await client.query<any>(
        `UPDATE users SET
          email = COALESCE($1, email),
          full_name = COALESCE($2, full_name),
          deriv_nickname = COALESCE($3, deriv_nickname),
          deriv_client_id = COALESCE($4, deriv_client_id),
          demo_client_id = COALESCE($5, demo_client_id),
          preferred_currency = COALESCE($6, preferred_currency),
          phone = COALESCE($7, phone),
          country = COALESCE($8, country),
          role = COALESCE($9, role),
          status = COALESCE($10, status),
          trading_suspended = COALESCE($11, trading_suspended),
          password_hash = COALESCE($12, password_hash),
          virtual_workspace_balance = COALESCE($13, virtual_workspace_balance),
          demo_wallets_json = COALESCE($14, demo_wallets_json),
          real_wallets_json = COALESCE($15, real_wallets_json),
          exchange_balances_json = COALESCE($16, exchange_balances_json),
          real_exchange_balances_json = COALESCE($17, real_exchange_balances_json),
          poi_status = COALESCE($18, poi_status),
          poa_status = COALESCE($19, poa_status),
          profile_verification_status = COALESCE($20, profile_verification_status),
          ownership_verification_status = COALESCE($21, ownership_verification_status),
          subscription_fee_paid = COALESCE($22, subscription_fee_paid),
          updated_at = NOW()
         WHERE id = $23
         RETURNING id, email, full_name, deriv_nickname, phone, country, role, status, COALESCE(trading_suspended, FALSE) as trading_suspended,
                   CASE WHEN ${ctx.isSuperAdmin ? 'TRUE' : 'FALSE'} THEN COALESCE(subscription_fee_paid, 0) ELSE NULL END as subscription_fee_paid,
                   locked_until, email_verified,
                   COALESCE(NULLIF(poi_status, ''), 'verified') as poi_status,
                   COALESCE(NULLIF(poa_status, ''), 'verified') as poa_status,
                   COALESCE(NULLIF(profile_verification_status, ''), 'verified') as profile_verification_status,
                   COALESCE(NULLIF(ownership_verification_status, ''), 'verified') as ownership_verification_status,
                   preferred_currency, virtual_workspace_balance, demo_wallets_json,
                   real_wallets_json, exchange_balances_json, real_exchange_balances_json, deriv_client_id, demo_client_id,
                   originating_device_id, assigned_admin_id, created_by_admin_id,
                   COALESCE(last_login_at, updated_at, created_at) as last_login_at, created_at`,
        [
          nextEmail,
          full_name !== undefined ? String(full_name).trim().slice(0, 120) : null,
          deriv_nickname !== undefined ? String(deriv_nickname).trim().slice(0, 80) : null,
          nextRealClientId,
          nextDemoClientId,
          nextCurrency,
          nextPhone,
          nextCountry,
          safeNextRole,
          status ?? null,
          trading_suspended !== undefined ? Boolean(trading_suspended) : null,
          passwordHash,
          nextDemoMainForCol,
          mergedDemoWallets ? JSON.stringify(mergedDemoWallets) : null,
          mergedRealWallets ? JSON.stringify(mergedRealWallets) : null,
          mergedDemoExch ? JSON.stringify(mergedDemoExch) : null,
          mergedRealExch ? JSON.stringify(mergedRealExch) : null,
          nextPoiStatus,
          nextPoaStatus,
          nextProfileVerificationStatus,
          nextOwnershipVerificationStatus,
          nextSubscriptionFeePaid,
          id,
        ]
      );
      const updated = updatedRes.rows[0];

      if (demoEdited) {
        await client.query(
          'UPDATE connected_accounts SET balance_locked_by_admin = TRUE, updated_at = NOW() WHERE user_id = $1 AND is_virtual = TRUE',
          [id]
        );
        for (const k of WALLET_BUCKET_KEYS) {
          const prevVal = fromCents(toCents(prevDw[k] ?? 0));
          const nextVal = fromCents(toCents(nextDw[k] ?? 0));
          const deltaCents = toCents(nextVal) - toCents(prevVal);
          if (deltaCents !== 0) {
            const meta = WALLET_BUCKET_META[k];
            const txSpec = buildBalanceDeltaTx(deltaCents, meta.label);
            await client.query(
              `INSERT INTO cashier_transactions
                (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'completed', 'demo', $10)`,
              [
                id,
                txSpec.txType,
                txSpec.method,
                txSpec.provider,
                txSpec.accountFrom,
                txSpec.accountTo,
                txSpec.amount,
                meta.currency,
                txSpec.refId,
                JSON.stringify({ adminUserId: req.user!.id, walletBucket: k, previousBalance: prevVal, newBalance: nextVal }),
              ]
            );
          }
        }
      }

      if (realEdited) {
        await client.query(
          'UPDATE connected_accounts SET balance_locked_by_admin = TRUE, updated_at = NOW() WHERE user_id = $1 AND is_virtual = FALSE',
          [id]
        );
        for (const k of WALLET_BUCKET_KEYS) {
          const prevVal = fromCents(toCents(prevRw[k] ?? 0));
          const nextVal = fromCents(toCents(nextRw[k] ?? 0));
          const deltaCents = toCents(nextVal) - toCents(prevVal);
          if (deltaCents !== 0) {
            const meta = WALLET_BUCKET_META[k];
            const txSpec = buildBalanceDeltaTx(deltaCents, meta.label);
            await client.query(
              `INSERT INTO cashier_transactions
                (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'completed', 'real', $10)`,
              [
                id,
                txSpec.txType,
                txSpec.method,
                txSpec.provider,
                txSpec.accountFrom,
                txSpec.accountTo,
                txSpec.amount,
                meta.currency,
                txSpec.refId,
                JSON.stringify({ adminUserId: req.user!.id, walletBucket: k, previousBalance: prevVal, newBalance: nextVal }),
              ]
            );
          }
        }
      }

      await client.query(
        `INSERT INTO administrator_audit_logs
          (admin_user_id, action, target_type, target_id, previous_value, new_value, ip_address, action_result, details_json, device_id, session_jti, actor_role)
         VALUES ($1, 'update_user', 'users', $2, $3, $4, $5, 'success', $6, $7, $8, $9)`,
        [
          req.user!.id,
          String(id),
          `status:${existing.status}, demo_main:$${Number(prevDw.main_usd || 0).toFixed(2)}, real_main:$${Number(prevRw.main_usd || 0).toFixed(2)}`,
          `status:${updated.status}, demo_main:$${Number(nextDw.main_usd || 0).toFixed(2)}, real_main:$${Number(nextRw.main_usd || 0).toFixed(2)}`,
          reqIp(req),
          JSON.stringify({ email: updated.email, demoEdited, realEdited }),
          ctx.deviceId,
          ctx.sessionJti,
          ctx.adminRoleSlug,
        ]
      );

      return { updated, mergedDemoWallets, mergedRealWallets, mergedDemoExch, mergedRealExch };
    });

    if (out.mergedDemoWallets) {
      derivWs.emitUserEvent(id, 'balance_updated', {
        virtual_workspace_balance: Number(out.mergedDemoWallets.main_usd ?? out.updated.virtual_workspace_balance ?? 0),
        demo_wallets: out.mergedDemoWallets,
        demoWallets: out.mergedDemoWallets,
        ...(out.mergedDemoExch ? { exchange_balances: out.mergedDemoExch, exchangeBalances: out.mergedDemoExch } : {}),
      });
    }
    if (out.mergedRealWallets) {
      derivWs.emitUserEvent(id, 'balance_updated', {
        real_wallets: out.mergedRealWallets,
        realWallets: out.mergedRealWallets,
        ...(out.mergedRealExch ? { real_exchange_balances: out.mergedRealExch, realExchangeBalances: out.mergedRealExch } : {}),
      });
    }
    derivWs.emitUserEvent(id, 'account_updated', { userId: id });
    invalidateAuthUserCache(id);

    res.json({ user: out.updated });
  } catch (err) {
    if ((err as any)?.code === '23505') {
      res.status(409).json({ error: 'Email address or Client ID is already in use by another account.' });
      return;
    }
    res.status(err instanceof Error && err.message === 'User not found' ? 404 : 400).json({
      error: err instanceof Error ? err.message : 'Failed to update user',
    });
  }
});

router.patch('/admin/users/:id/role', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid user ID required' });
    return;
  }
  if (id === req.user!.id) {
    res.status(400).json({ error: 'Cannot change your own administrator role.' });
    return;
  }
  if (!checkReauthHeader(req, res)) return;
  const role = String(req.body?.role || 'user').trim().toLowerCase();
  if (!ALLOWED_USER_ROLES.has(role)) {
    res.status(400).json({ error: 'Invalid user role specified.' });
    return;
  }
  const prev = await queryOne<{ role: string }>('SELECT role FROM users WHERE id = $1', [id]);
  if (!prev) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  await execute('UPDATE users SET role = $1, updated_at = NOW() WHERE id = $2', [role, id]);
  invalidateAuthUserCache(id);
  invalidateAdminSecurityCaches({ adminUserId: id });
  await logAdminAction(req.user!.id, 'update_user_role', 'users', String(id), { role }, {
    previousValue: prev.role,
    newValue: role,
    ipAddress: reqIp(req),
    actionResult: 'success',
  });
  res.json({ ok: true });
});

router.patch('/admin/users/:id/status', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid user ID required' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'users.edit', id, 'update_user_status'))) return;
  const status = String(req.body?.status || 'active').trim().toLowerCase();
  if (!ALLOWED_USER_STATUSES.has(status)) {
    res.status(400).json({ error: 'Invalid user status specified.' });
    return;
  }
  if (status === 'suspended' || status === 'closed') {
    if (!checkReauthHeader(req, res)) return;
  }
  const prev = await queryOne<{ status: string }>('SELECT status FROM users WHERE id = $1', [id]);
  if (!prev) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  await execute('UPDATE users SET status = $1, updated_at = NOW() WHERE id = $2', [status, id]);
  invalidateAuthUserCache(id);
  await logAdminAction(req.user!.id, 'update_user_status', 'users', String(id), { status }, {
    previousValue: prev.status,
    newValue: status,
    ipAddress: reqIp(req),
    actionResult: 'success',
  });
  res.json({ ok: true });
});

router.patch('/admin/users/:id/trading-access', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid user ID required' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'users.edit', id, 'freeze_user_trading'))) return;
  if (!checkReauthHeader(req, res)) return;
  const { trading_suspended, locked_until } = req.body || {};
  const prev = await queryOne<{ trading_suspended: boolean; locked_until: string | null }>(
    'SELECT COALESCE(trading_suspended, FALSE) as trading_suspended, locked_until FROM users WHERE id = $1',
    [id]
  );
  if (!prev) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  const nextSuspended = trading_suspended !== undefined ? Boolean(trading_suspended) : prev.trading_suspended;
  const nextLocked = locked_until !== undefined ? locked_until : prev.locked_until;
  await execute(
    'UPDATE users SET trading_suspended = $1, locked_until = $2, updated_at = NOW() WHERE id = $3',
    [nextSuspended, nextLocked, id]
  );
  invalidateAuthUserCache(id);
  await logAdminAction(
    req.user!.id,
    nextSuspended ? 'freeze_user_trading' : 'unfreeze_user_trading',
    'users',
    String(id),
    { trading_suspended: nextSuspended, locked_until: nextLocked },
    {
      previousValue: `trading_suspended=${prev.trading_suspended}`,
      newValue: `trading_suspended=${nextSuspended}`,
      ipAddress: reqIp(req),
      actionResult: 'success',
    }
  );
  res.json({ ok: true, trading_suspended: nextSuspended, locked_until: nextLocked });
});

// Super Admin ONLY: Manage per-tool access flags across Main TradeDeriv, Quantum Analyser, and METAT5
router.patch('/admin/users/:id/tool-access', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid user ID required' });
    return;
  }

  const prev = await queryOne<{
    id: number;
    email: string;
    role: string;
    access_tradederiv: boolean;
    access_quantum: boolean;
    access_metat5: boolean;
    user_origin: string;
  }>(
    `SELECT id, email, role,
            COALESCE(access_tradederiv, TRUE) AS access_tradederiv,
            COALESCE(access_quantum, TRUE) AS access_quantum,
            COALESCE(access_metat5, TRUE) AS access_metat5,
            COALESCE(NULLIF(user_origin, ''), 'tradederiv') AS user_origin
     FROM users WHERE id = $1`,
    [id]
  );
  if (!prev) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  if (String(prev.role || '').toLowerCase() === 'owner') {
    res.status(400).json({ error: 'Owner account must retain access to all three tools.' });
    return;
  }

  const body = req.body || {};
  const nextTradeDeriv = body.access_tradederiv !== undefined ? Boolean(body.access_tradederiv) : prev.access_tradederiv;
  const nextQuantum = body.access_quantum !== undefined ? Boolean(body.access_quantum) : prev.access_quantum;
  const nextMetat5 = body.access_metat5 !== undefined ? Boolean(body.access_metat5) : prev.access_metat5;
  const rawOrigin = body.user_origin !== undefined ? String(body.user_origin).trim().toLowerCase() : prev.user_origin;
  const nextOrigin = ['tradederiv', 'quantum', 'metat5'].includes(rawOrigin) ? rawOrigin : prev.user_origin;

  await execute(
    `UPDATE users
     SET access_tradederiv = $1,
         access_quantum = $2,
         access_metat5 = $3,
         user_origin = $4,
         updated_at = NOW()
     WHERE id = $5`,
    [nextTradeDeriv, nextQuantum, nextMetat5, nextOrigin, id]
  );

  invalidateAuthUserCache(id);
  if (prev.access_quantum && !nextQuantum) {
    await revokeAllQuantumSessionsForUser(id, ctx.userId, 'quantum_tool_access_revoked').catch(() => {});
  }

  await logAdminAction(
    ctx.userId,
    'update_user_tool_access',
    'users',
    String(id),
    {
      email: prev.email,
      access_tradederiv: nextTradeDeriv,
      access_quantum: nextQuantum,
      access_metat5: nextMetat5,
      user_origin: nextOrigin,
    },
    {
      previousValue: `td=${prev.access_tradederiv},qa=${prev.access_quantum},mt5=${prev.access_metat5},origin=${prev.user_origin}`,
      newValue: `td=${nextTradeDeriv},qa=${nextQuantum},mt5=${nextMetat5},origin=${nextOrigin}`,
      ipAddress: reqIp(req),
      actionResult: 'success',
      actorRole: ctx.adminRoleSlug,
    }
  ).catch(() => {});

  res.json({
    ok: true,
    userId: id,
    access_tradederiv: nextTradeDeriv,
    access_quantum: nextQuantum,
    access_metat5: nextMetat5,
    user_origin: nextOrigin,
  });
});

router.patch('/admin/users/:id/virtual-balance', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid user ID required' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'users.edit', id, 'update_virtual_balance'))) return;
  if (!checkReauthHeader(req, res)) return;
  const rawBal = Number(req.body?.balance);
  const nextCents = toCents(req.body?.balance);
  if (!Number.isFinite(rawBal) || nextCents < 0 || rawBal > 100_000_000) {
    res.status(400).json({ error: 'Valid non-negative finite balance is required' });
    return;
  }
  const balance = fromCents(nextCents);

  try {
    const out = await withTransaction(async (client) => {
      const prevRes = await client.query<{ virtual_workspace_balance: number; demo_wallets_json: string }>(
        'SELECT virtual_workspace_balance, demo_wallets_json FROM users WHERE id = $1 FOR UPDATE',
        [id]
      );
      if (!prevRes.rows[0]) throw new Error('User not found');
      const prevBal = fromCents(toCents(prevRes.rows[0].virtual_workspace_balance));
      const deltaCents = nextCents - toCents(prevBal);

      const parsedDw = (() => {
        try {
          return { main_usd: prevBal, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(prevRes.rows[0].demo_wallets_json || '{}') };
        } catch {
          return { main_usd: prevBal, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
        }
      })();
      parsedDw.main_usd = balance;
      parsedDw.db_locked = true;

      const userRes = await client.query<any>(
        `UPDATE users
         SET virtual_workspace_balance = $1, demo_wallets_json = $2, updated_at = NOW()
         WHERE id = $3
         RETURNING id, email, full_name, role, status, virtual_workspace_balance, demo_wallets_json`,
        [balance, JSON.stringify(parsedDw), id]
      );

      await client.query(
        'UPDATE connected_accounts SET balance_locked_by_admin = TRUE, updated_at = NOW() WHERE user_id = $1 AND is_virtual = TRUE',
        [id]
      );

      if (deltaCents !== 0) {
        const txSpec = buildBalanceDeltaTx(deltaCents, 'USD Wallet');
        await client.query(
          `INSERT INTO cashier_transactions
            (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'USD', $8, 'completed', 'demo', $9)`,
          [
            id,
            txSpec.txType,
            txSpec.method,
            txSpec.provider,
            txSpec.accountFrom,
            txSpec.accountTo,
            txSpec.amount,
            txSpec.refId,
            JSON.stringify({ adminUserId: req.user!.id, walletBucket: 'main_usd', previousBalance: prevBal, newBalance: balance, dbLocked: true }),
          ]
        );
      }

      await client.query(
        `INSERT INTO administrator_audit_logs
          (admin_user_id, action, target_type, target_id, previous_value, new_value, ip_address, action_result, details_json)
         VALUES ($1, 'update_virtual_balance', 'users', $2, $3, $4, $5, 'success', $6)`,
        [req.user!.id, String(id), `$${prevBal.toFixed(2)}`, `$${balance.toFixed(2)}`, reqIp(req), JSON.stringify({ walletBucket: 'main_usd', prevBal, balance, dbLocked: true })]
      );

      return { user: userRes.rows[0], demoWallets: parsedDw };
    });

    derivWs.emitUserEvent(id, 'balance_updated', {
      virtual_workspace_balance: balance,
      demo_wallets: out.demoWallets,
      demoWallets: out.demoWallets,
    });
    derivWs.emitUserEvent(id, 'account_updated', { userId: id });
    invalidateAuthUserCache(id);
    res.json({ ok: true, user: out.user });
  } catch (err) {
    res.status(err instanceof Error && err.message === 'User not found' ? 404 : 400).json({
      error: err instanceof Error ? err.message : 'Failed to update demo balance',
    });
  }
});

router.patch('/admin/users/:id/real-balance', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid user ID required' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'users.edit', id, 'update_real_balance'))) return;
  if (!checkReauthHeader(req, res)) return;
  const rawBal = Number(req.body?.balance);
  const nextCents = toCents(req.body?.balance);
  if (!Number.isFinite(rawBal) || nextCents < 0 || rawBal > 100_000_000) {
    res.status(400).json({ error: 'Valid non-negative finite Real balance is required' });
    return;
  }
  const balance = fromCents(nextCents);

  try {
    const rw = await withTransaction(async (client) => {
      const prevRes = await client.query<any>('SELECT id, real_wallets_json FROM users WHERE id = $1 FOR UPDATE', [id]);
      const existing = prevRes.rows[0];
      if (!existing) throw new Error('User not found');

      const parsed = (() => {
        try {
          return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(existing.real_wallets_json || '{}') };
        } catch {
          return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
        }
      })();
      const prevCents = toCents(parsed.main_usd ?? 0);
      const prevBal = fromCents(prevCents);
      const deltaCents = nextCents - prevCents;
      parsed.main_usd = balance;
      parsed.db_locked = true;

      await client.query('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
        JSON.stringify(parsed),
        id,
      ]);

      await client.query(
        'UPDATE connected_accounts SET balance_locked_by_admin = TRUE, updated_at = NOW() WHERE user_id = $1 AND is_virtual = FALSE',
        [id]
      );

      if (deltaCents !== 0) {
        const txSpec = buildBalanceDeltaTx(deltaCents, 'USD Wallet');
        await client.query(
          `INSERT INTO cashier_transactions
            (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'USD', $8, 'completed', 'real', $9)`,
          [
            id,
            txSpec.txType,
            txSpec.method,
            txSpec.provider,
            txSpec.accountFrom,
            txSpec.accountTo,
            txSpec.amount,
            txSpec.refId,
            JSON.stringify({ adminUserId: req.user!.id, walletBucket: 'main_usd', previousBalance: prevBal, newBalance: balance, dbLocked: true }),
          ]
        );
      }

      await client.query(
        `INSERT INTO administrator_audit_logs
          (admin_user_id, action, target_type, target_id, previous_value, new_value, ip_address, action_result, details_json)
         VALUES ($1, 'update_real_balance', 'users', $2, $3, $4, $5, 'success', $6)`,
        [req.user!.id, String(id), `$${prevBal.toFixed(2)}`, `$${balance.toFixed(2)}`, reqIp(req), JSON.stringify({ walletBucket: 'main_usd', prevBal, balance, dbLocked: true })]
      );

      return parsed;
    });

    derivWs.emitUserEvent(id, 'balance_updated', { real_wallets: rw, realWallets: rw });
    derivWs.emitUserEvent(id, 'account_updated', { userId: id });
    invalidateAuthUserCache(id);
    res.json({ ok: true, real_wallets: rw });
  } catch (err) {
    res.status(err instanceof Error && err.message === 'User not found' ? 404 : 400).json({
      error: err instanceof Error ? err.message : 'Failed to update Real balance',
    });
  }
});

function classifyAdminAccBucket(accountType?: string | null, platform?: string | null): 'options' | 'mt5_standard' | 'mt5_gold' {
  const s = `${accountType || ''} ${platform || ''}`.toLowerCase();
  if (s.includes('gold') || s.includes('swap') || s.includes('ctrader')) return 'mt5_gold';
  if (s.includes('mt5') || s.includes('cfd') || s.includes('standard') || s.includes('zero') || s.includes('fin')) {
    return 'mt5_standard';
  }
  return 'options';
}

async function syncUserAccountsFromActualDeriv(
  userId: number,
  modeFilter: 'all' | 'real' | 'demo' = 'all'
): Promise<{
  userId: number;
  accountsProcessed: number;
  liveSynced: number;
  unlockedCount: number;
  realOptionsBalance: number | null;
  demoOptionsBalance: number | null;
}> {
  const accounts = await query<any>(
    `SELECT id, user_id, deriv_login_id, deriv_account_id, external_deriv_login_id, account_type, platform, currency, is_virtual,
            last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin, status
     FROM connected_accounts
     WHERE user_id = $1 AND status IN ('active', 'frozen')
     ORDER BY id ASC`,
    [userId]
  );

  const scopedAccounts = accounts.filter((acc) => {
    if (modeFilter === 'real') return !acc.is_virtual;
    if (modeFilter === 'demo') return Boolean(acc.is_virtual);
    return true;
  });

  const authRows = await query<{
    connected_account_id: number;
    encrypted_token: string;
    token_iv: string;
    token_auth_tag: string;
  }>(
    `SELECT connected_account_id, encrypted_token, token_iv, token_auth_tag
     FROM account_authorizations
     WHERE user_id = $1 AND revoked_at IS NULL
     ORDER BY id DESC`,
    [userId]
  );

  const tokenByAccId = new Map<number, string>();
  let fallbackOAuthToken: string | null = null;
  for (const row of authRows) {
    try {
      const raw = decryptToken(row.encrypted_token, row.token_iv, row.token_auth_tag);
      if (raw && !tokenByAccId.has(Number(row.connected_account_id))) {
        tokenByAccId.set(Number(row.connected_account_id), raw);
      }
      if (raw && raw.startsWith('ory_at_') && !fallbackOAuthToken) {
        fallbackOAuthToken = raw;
      }
    } catch {
      // ignore corrupted token
    }
  }

  const oauthOptionsCache = new Map<string, any[]>();
  const oauthMt5Cache = new Map<string, any[]>();
  const legacyMt5Cache = new Map<string, any[]>();

  let liveSynced = 0;
  let unlockedCount = 0;

  for (const acc of scopedAccounts) {
    // Always clear DB lock override when admin triggers Reset / Sync from actual Deriv
    await execute('UPDATE connected_accounts SET balance_locked_by_admin = FALSE, updated_at = NOW() WHERE id = $1', [
      acc.id,
    ]);
    acc.balance_locked_by_admin = false;
    unlockedCount += 1;

    const rawToken = tokenByAccId.get(Number(acc.id)) || fallbackOAuthToken;
    if (!rawToken) continue;

    const bucket = classifyAdminAccBucket(acc.account_type, acc.platform);
    let syncedBalance: number | null = null;
    const lookupLogin = String(acc.external_deriv_login_id || acc.deriv_login_id || '');
    const lookupAccount = String(acc.external_deriv_login_id || acc.deriv_account_id || '');

    try {
      if (rawToken.startsWith('ory_at_')) {
        if (!oauthOptionsCache.has(rawToken)) {
          try {
            const listResp = await derivRestRequest<any>('/trading/v1/options/accounts', rawToken);
            const list = listResp?.data || listResp?.accounts || (Array.isArray(listResp) ? listResp : []);
            oauthOptionsCache.set(rawToken, Array.isArray(list) ? list : []);
          } catch {
            oauthOptionsCache.set(rawToken, []);
          }
        }
        const optList = oauthOptionsCache.get(rawToken) || [];
        const matchedOpt = optList.find(
          (item: any) =>
            String(item.account_id || item.loginid || '') === lookupLogin ||
            String(item.account_id || item.loginid || '') === lookupAccount
        );
        if (matchedOpt && matchedOpt.balance !== undefined) {
          syncedBalance = Number(matchedOpt.balance);
        } else if (bucket !== 'options' && optList.length > 0) {
          if (!oauthMt5Cache.has(rawToken)) {
            let mt5List: any[] = [];
            try {
              const seedId = String(optList[0].account_id || optList[0].loginid || '');
              if (seedId) {
                const otpResp = await derivRestRequest<any>(
                  `/trading/v1/options/accounts/${encodeURIComponent(seedId)}/otp`,
                  rawToken,
                  { method: 'POST' }
                );
                const rawOtp = String(
                  otpResp?.url ||
                    otpResp?.ws_url ||
                    otpResp?.data?.url ||
                    otpResp?.data?.ws_url ||
                    otpResp?.otp ||
                    otpResp?.data?.otp ||
                    ''
                ).trim();
                const candidateOtpUrl = rawOtp
                  ? rawOtp.startsWith('ws://') || rawOtp.startsWith('wss://')
                    ? rawOtp
                    : `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(getActiveDerivAppId())}&otp=${encodeURIComponent(rawOtp)}`
                  : '';
                const otpUrl = isSafeDerivWssUrl(candidateOtpUrl) ? candidateOtpUrl : '';
                if (otpUrl) {
                  const mt5Resp = await OtpDerivClient.requestOnOtpUrl<any>(otpUrl, { mt5_login_list: 1 }, 4500);
                  if (Array.isArray(mt5Resp?.mt5_login_list)) {
                    mt5List = mt5Resp.mt5_login_list;
                  }
                }
              }
            } catch {
              // keep empty
            }
            oauthMt5Cache.set(rawToken, mt5List);
          }
          const mt5List = oauthMt5Cache.get(rawToken) || [];
          const matchedMt5 = mt5List.find(
            (m: any) =>
              String(m.login || m.display_login || '') === lookupLogin ||
              String(m.login || m.display_login || '') === lookupAccount
          );
          if (matchedMt5 && matchedMt5.balance !== undefined) {
            syncedBalance = Number(matchedMt5.balance);
          }
        }
      } else {
        if (bucket === 'options') {
          const resp = await derivWs.requestWithToken(rawToken, { balance: 1 }, 4500);
          if (
            resp?.balance?.balance !== undefined &&
            (!resp.balance.loginid || String(resp.balance.loginid) === lookupLogin)
          ) {
            syncedBalance = Number(resp.balance.balance);
          }
        } else {
          if (!legacyMt5Cache.has(rawToken)) {
            let mt5List: any[] = [];
            try {
              const mt5Resp = await derivWs.requestWithToken(rawToken, { mt5_login_list: 1 }, 4500);
              if (Array.isArray(mt5Resp?.mt5_login_list)) {
                mt5List = mt5Resp.mt5_login_list;
              }
            } catch {
              // ignore
            }
            legacyMt5Cache.set(rawToken, mt5List);
          }
          const matchedMt5 = (legacyMt5Cache.get(rawToken) || []).find(
            (m: any) =>
              String(m.login || m.display_login || '') === lookupLogin ||
              String(m.login || m.display_login || '') === lookupAccount
          );
          if (matchedMt5 && matchedMt5.balance !== undefined) {
            syncedBalance = Number(matchedMt5.balance);
          }
        }
      }

      if (syncedBalance !== null && Number.isFinite(syncedBalance) && syncedBalance >= 0) {
        const cleanBal = Number(syncedBalance.toFixed(2));
        await execute(
          'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, balance_locked_by_admin = FALSE, updated_at = NOW() WHERE id = $2',
          [cleanBal, acc.id]
        );
        acc.last_known_balance = cleanBal;
        acc.balance = cleanBal;
        liveSynced += 1;
      }
    } catch {
      // keep existing unlocked balance if Deriv API temporarily unreachable for this account
    }

    derivWs.emitUserEvent(userId, 'account_updated', {
      accountId: acc.id,
      balance: Number(acc.last_known_balance ?? 0),
    });
  }

  const userRow = await queryOne<{
    virtual_workspace_balance: number;
    real_wallets_json: string;
    demo_wallets_json: string;
  }>('SELECT virtual_workspace_balance, real_wallets_json, demo_wallets_json FROM users WHERE id = $1', [userId]);

  const dw: Record<string, any> = (() => {
    try {
      return {
        main_usd: Number(userRow?.virtual_workspace_balance ?? 10000),
        options: 0,
        mt5_standard: 0,
        mt5_gold: 0,
        exchange_usdt: 0,
        db_locked: false,
        ...JSON.parse(userRow?.demo_wallets_json || '{}'),
      };
    } catch {
      return {
        main_usd: Number(userRow?.virtual_workspace_balance ?? 10000),
        options: 0,
        mt5_standard: 0,
        mt5_gold: 0,
        exchange_usdt: 0,
        db_locked: false,
      };
    }
  })();
  let finalDemoOptions = Number(dw.options ?? 0);
  let nextVirtualWorkspaceBal = Number(userRow?.virtual_workspace_balance ?? dw.main_usd ?? 10000);
  const rw: Record<string, any> = (() => {
    try {
      return {
        main_usd: 0,
        options: 0,
        mt5_standard: 0,
        mt5_gold: 0,
        exchange_usdt: 0,
        db_locked: false,
        ...JSON.parse(userRow?.real_wallets_json || '{}'),
      };
    } catch {
      return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, db_locked: false };
    }
  })();

  if (modeFilter === 'all' || modeFilter === 'real') {
    const realOpts = accounts.filter((a) => !a.is_virtual && classifyAdminAccBucket(a.account_type, a.platform) === 'options');
    const realStd = accounts.filter((a) => !a.is_virtual && classifyAdminAccBucket(a.account_type, a.platform) === 'mt5_standard');
    const realGold = accounts.filter((a) => !a.is_virtual && classifyAdminAccBucket(a.account_type, a.platform) === 'mt5_gold');

    // Override any stale cached balances on all Real wallets related to this account
    rw.db_locked = false;
    rw.main_usd = 0;
    rw.options = Number(realOpts.reduce((s, a) => s + Number(a.last_known_balance ?? 0), 0).toFixed(2));
    rw.mt5_standard = Number(realStd.reduce((s, a) => s + Number(a.last_known_balance ?? 0), 0).toFixed(2));
    rw.mt5_gold = Number(realGold.reduce((s, a) => s + Number(a.last_known_balance ?? 0), 0).toFixed(2));

    await execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
      JSON.stringify(rw),
      userId,
    ]);
  }

  if (modeFilter === 'all' || modeFilter === 'demo') {
    const demoOpts = accounts.filter((a) => Boolean(a.is_virtual) && classifyAdminAccBucket(a.account_type, a.platform) === 'options');
    const demoStd = accounts.filter((a) => Boolean(a.is_virtual) && classifyAdminAccBucket(a.account_type, a.platform) === 'mt5_standard');
    const demoGold = accounts.filter((a) => Boolean(a.is_virtual) && classifyAdminAccBucket(a.account_type, a.platform) === 'mt5_gold');
    const hasConnectedDemo = demoOpts.length > 0 || demoStd.length > 0 || demoGold.length > 0;

    dw.db_locked = false;
    if (hasConnectedDemo) {
      // Override any stale cached balances on Demo wallets related to synced Deriv accounts
      finalDemoOptions = Number(demoOpts.reduce((s, a) => s + Number(a.last_known_balance ?? 0), 0).toFixed(2));
      dw.options = finalDemoOptions;
      dw.mt5_standard = Number(demoStd.reduce((s, a) => s + Number(a.last_known_balance ?? 0), 0).toFixed(2));
      dw.mt5_gold = Number(demoGold.reduce((s, a) => s + Number(a.last_known_balance ?? 0), 0).toFixed(2));
      dw.main_usd = 0;
      nextVirtualWorkspaceBal = 0;
      await execute(
        'UPDATE users SET virtual_workspace_balance = 0, demo_wallets_json = $1, updated_at = NOW() WHERE id = $2',
        [JSON.stringify(dw), userId]
      );
    } else {
      await execute('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
        JSON.stringify(dw),
        userId,
      ]);
    }
  }

  invalidateAuthUserCache(userId);
  derivWs.emitUserEvent(userId, 'balance_updated', {
    virtual_workspace_balance: nextVirtualWorkspaceBal,
    real_wallets: rw,
    realWallets: rw,
    demo_wallets: dw,
    demoWallets: dw,
  });
  derivWs.emitUserEvent(userId, 'account_updated', { userId });

  return {
    userId,
    accountsProcessed: scopedAccounts.length,
    liveSynced,
    unlockedCount,
    realOptionsBalance: modeFilter === 'demo' ? null : Number(rw.options ?? 0),
    demoOptionsBalance: modeFilter === 'real' ? null : finalDemoOptions,
  };
}

router.post('/admin/users/bulk-sync-deriv', requireDb, requireAdmin, requirePermission('users.edit'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const rawMode = String(req.body?.mode || 'all').toLowerCase();
  const modeFilter: 'all' | 'real' | 'demo' =
    rawMode === 'real' || rawMode === 'demo' ? rawMode : 'all';
  const requestedIds: number[] = Array.isArray(req.body?.userIds)
    ? req.body.userIds.map((v: unknown) => Number(v)).filter((n: number) => Number.isFinite(n) && n > 0)
    : [];

  const params: unknown[] = [];
  const where: string[] = [buildScopedClientCondition(ctx, 'u', params)];
  if (requestedIds.length > 0) {
    params.push(requestedIds);
    where.push(`u.id = ANY($${params.length}::int[])`);
  }

  const users = await query<{ id: number; email: string }>(
    `SELECT u.id, u.email FROM users u WHERE ${where.join(' AND ')} ORDER BY u.id DESC LIMIT 200`,
    params
  );

  const results: Array<Awaited<ReturnType<typeof syncUserAccountsFromActualDeriv>>> = [];
  const concurrency = 4;
  for (let i = 0; i < users.length; i += concurrency) {
    const batch = users.slice(i, i + concurrency);
    const settled = await Promise.all(
      batch.map((u) => syncUserAccountsFromActualDeriv(u.id, modeFilter))
    );
    results.push(...settled);
  }

  const totalAccounts = results.reduce((s, r) => s + r.accountsProcessed, 0);
  const totalLive = results.reduce((s, r) => s + r.liveSynced, 0);
  const totalUnlocked = results.reduce((s, r) => s + r.unlockedCount, 0);

  await logAdminAction(req.user!.id, 'bulk_sync_deriv_accounts', 'users', String(results.length), {
    modeFilter,
    usersSynced: results.length,
    totalAccounts,
    totalLive,
    totalUnlocked,
  });

  res.json({
    ok: true,
    usersSynced: results.length,
    totalAccounts,
    totalLive,
    totalUnlocked,
    results,
  });
});

router.post('/admin/users/:id/sync-deriv', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid user ID required' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'users.edit', id, 'sync_user_deriv_accounts'))) return;
  const rawMode = String(req.body?.mode || 'all').toLowerCase();
  const modeFilter: 'all' | 'real' | 'demo' =
    rawMode === 'real' || rawMode === 'demo' ? rawMode : 'all';

  const user = await queryOne<{ id: number; email: string }>('SELECT id, email FROM users WHERE id = $1', [id]);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const summary = await syncUserAccountsFromActualDeriv(id, modeFilter);
  await logAdminAction(req.user!.id, 'sync_user_deriv_accounts', 'users', String(id), {
    email: user.email,
    modeFilter,
    ...summary,
  });
  res.json({ ok: true, ...summary });
});

router.patch('/admin/users/:id/trading-mode-lock', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid user ID required' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'users.edit', id, 'toggle_trading_mode_lock'))) return;
  const mode: 'real' | 'demo' = req.body?.mode === 'real' ? 'real' : 'demo';
  const locked = Boolean(req.body?.locked);

  const user = await queryOne<{
    id: number;
    email: string;
    virtual_workspace_balance: number;
    real_wallets_json: string | null;
    demo_wallets_json: string | null;
  }>('SELECT id, email, virtual_workspace_balance, real_wallets_json, demo_wallets_json FROM users WHERE id = $1', [id]);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  if (!locked) {
    const summary = await syncUserAccountsFromActualDeriv(id, mode);
    await logAdminAction(req.user!.id, 'unlock_mode_live_deriv', 'users', String(id), {
      email: user.email,
      mode,
      ...summary,
    });
    res.json({ ok: true, mode, locked: false, summary });
    return;
  }

  if (mode === 'real') {
    const rw = (() => {
      try {
        return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(user.real_wallets_json || '{}') };
      } catch {
        return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
      }
    })();
    rw.db_locked = true;
    await execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(rw), id]);
    await execute('UPDATE connected_accounts SET balance_locked_by_admin = TRUE, updated_at = NOW() WHERE user_id = $1 AND is_virtual = FALSE', [id]);
    derivWs.emitUserEvent(id, 'balance_updated', { real_wallets: rw, realWallets: rw });
  } else {
    const dw = (() => {
      try {
        return { main_usd: Number(user.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(user.demo_wallets_json || '{}') };
      } catch {
        return { main_usd: Number(user.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
      }
    })();
    dw.db_locked = true;
    await execute('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(dw), id]);
    await execute('UPDATE connected_accounts SET balance_locked_by_admin = TRUE, updated_at = NOW() WHERE user_id = $1 AND is_virtual = TRUE', [id]);
    derivWs.emitUserEvent(id, 'balance_updated', { demo_wallets: dw, demoWallets: dw });
  }

  derivWs.emitUserEvent(id, 'account_updated', { userId: id });
  invalidateAuthUserCache(id);
  await logAdminAction(req.user!.id, 'lock_mode_mock_trades', 'users', String(id), { email: user.email, mode, locked: true });
  res.json({ ok: true, mode, locked: true });
});

router.delete('/admin/users/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid user ID required' });
    return;
  }
  if (id === req.user!.id) {
    res.status(400).json({ error: 'Cannot delete currently signed-in owner account' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'users.delete', id, 'delete_user'))) return;
  if (!checkReauthHeader(req, res)) return;
  const prev = await queryOne<{ email: string; role: string }>('SELECT email, role FROM users WHERE id = $1', [id]);
  if (!prev) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  if (!ctx.isSuperAdmin && ['owner', 'admin'].includes(String(prev.role || '').toLowerCase())) {
    res.status(403).json({ error: 'Only the Owner (Super Admin) can delete administrator accounts.' });
    return;
  }

  await stopAllBotSessionsForUser(id);

  await withTransaction(async (client) => {
    await revokeAllSessionsForAdmin(id, req.user!.id, 'account_deleted', client);
    await client.query(
      'UPDATE admin_devices SET is_active = FALSE, revoked_at = NOW() WHERE admin_user_id = $1 AND is_active = TRUE',
      [id]
    );
    await client.query(
      'UPDATE client_admin_assignments SET is_active = FALSE, revoked_at = NOW() WHERE admin_user_id = $1 AND is_active = TRUE',
      [id]
    );
    await client.query('UPDATE users SET assigned_admin_id = NULL WHERE assigned_admin_id = $1', [id]);
    await client.query('UPDATE users SET created_by_admin_id = NULL WHERE created_by_admin_id = $1', [id]);
    await client.query('UPDATE registered_devices SET owner_admin_id = NULL WHERE owner_admin_id = $1', [id]);
    await client.query('UPDATE registered_devices SET registered_by_admin_id = NULL WHERE registered_by_admin_id = $1', [id]);
    await client.query('DELETE FROM users WHERE id = $1', [id]);
  });

  invalidateAuthUserCache(id);
  invalidateAdminSecurityCaches();
  await logAdminAction(req.user!.id, 'delete_user', 'users', String(id), { email: prev.email, role: prev.role }, {
    previousValue: prev.email,
    newValue: 'deleted',
    ipAddress: reqIp(req),
    actionResult: 'success',
  });
  res.json({ ok: true });
});

router.post('/admin/system/fresh-wipe', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  if (!checkReauthHeader(req, res)) return;
  const ctx = getAdminRequestContext(req)!;
  if (String(req.body?.confirm || '').trim() !== 'WIPE ALL DATA') {
    res.status(400).json({ error: 'Confirmation phrase "WIPE ALL DATA" is required.' });
    return;
  }

  // Stop all active in-memory bot sessions for existing users before clearing DB
  const userIds = await query<{ id: number }>('SELECT id FROM users');
  for (const row of userIds) {
    await stopAllBotSessionsForUser(Number(row.id));
  }

  await withTransaction(async (client) => {
    await executeFreshStartDataWipe(client, { preserveOwnerId: ctx.userId });
    await client.query(
      `INSERT INTO application_settings (key, value_json, updated_at)
       VALUES ('fresh_start_wipe_2026_12_02_v1', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
      [JSON.stringify({ completedAt: new Date().toISOString(), version: 1, mode: 'manual_owner_wipe', actorId: ctx.userId })]
    );
  });

  invalidateAuthUserCache();
  invalidateAdminSecurityCaches();
  invalidateAllDeviceCaches();

  await logAdminAction(ctx.userId, 'manual_fresh_start_wipe', 'database', 'all', { preserveOwnerId: ctx.userId }, {
    ipAddress: reqIp(req),
    actionResult: 'success',
    actorRole: ctx.adminRoleSlug,
  });

  res.json({ ok: true, preservedOwnerId: ctx.userId });
});

// Connected Deriv Accounts CRUD
router.post('/admin/connected-accounts/connect', requireDb, requireAdmin, requirePermission('clients.manage'), async (req: AuthRequest, res) => {
  const { userId, token, accountType = 'Deriv Account' } = req.body || {};
  if (!userId || !token) {
    res.status(400).json({ error: 'userId and Deriv token are required' });
    return;
  }
  if (!(await assertAdminCanAccessClient(req, res, Number(userId), 'connect_deriv_account'))) return;
  try {
    const targetUserId = Number(userId);
    const resp = await derivWs.requestWithToken(String(token), { balance: 1 }, 5500);
    const upstreamLoginId = resp?.balance?.loginid ? String(resp.balance.loginid).trim() : '';
    const currency = String(resp?.balance?.currency || 'USD');
    const balance = Number(resp?.balance?.balance || 0);
    const isVirtual = isVirtualDerivAccount(upstreamLoginId, accountType, Boolean(resp?.balance?.is_virtual));

    const existing = upstreamLoginId
      ? await queryOne<{
          id: number;
          deriv_login_id: string;
          external_deriv_login_id: string | null;
          last_known_balance: number;
          balance_locked_by_admin: boolean;
        }>(
          `SELECT id, deriv_login_id, external_deriv_login_id, last_known_balance,
                  COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin
           FROM connected_accounts
           WHERE user_id = $1 AND (external_deriv_login_id = $2 OR deriv_login_id = $2)
           ORDER BY id ASC LIMIT 1`,
          [targetUserId, upstreamLoginId]
        )
      : null;

    let account: any;
    if (existing) {
      const keepValidLocalId = isValidPrefixedId(existing.deriv_login_id, isVirtual ? 'DOT' : 'ROT')
        ? String(existing.deriv_login_id).trim().toUpperCase()
        : await generateUniqueAccountId(isVirtual);
      const nextExternal =
        String(existing.external_deriv_login_id || '').trim() ||
        (/^(ROT|DOT)/i.test(upstreamLoginId) ? '' : upstreamLoginId);
      const nextBal = Boolean(existing.balance_locked_by_admin) ? Number(existing.last_known_balance ?? 0) : balance;
      account = await queryOne<any>(
        `UPDATE connected_accounts
         SET deriv_login_id = $1,
             deriv_account_id = $1,
             external_deriv_login_id = $2,
             account_type = $3,
             currency = $4,
             is_virtual = $5,
             balance = $6,
             last_known_balance = $6,
             status = 'active',
             updated_at = NOW()
         WHERE id = $7
         RETURNING ${ACCOUNT_COLS}`,
        [keepValidLocalId, nextExternal, accountType, currency, isVirtual, nextBal, existing.id]
      );
    } else {
      const assignedLoginId = await generateUniqueAccountId(isVirtual);
      const externalLoginId = /^(ROT|DOT)/i.test(upstreamLoginId) ? '' : upstreamLoginId;
      account = await queryOne<any>(
        `INSERT INTO connected_accounts (
          user_id, deriv_login_id, deriv_account_id, external_deriv_login_id, account_type, platform, currency, is_virtual,
          balance, last_known_balance, balance_locked_by_admin, status, updated_at
        ) VALUES ($1, $2, $2, $3, $4, 'deriv', $5, $6, $7, $7, FALSE, 'active', NOW())
        RETURNING ${ACCOUNT_COLS}`,
        [targetUserId, assignedLoginId, externalLoginId, accountType, currency, isVirtual, balance]
      );
    }

    const enc = encryptToken(String(token));
    await execute('UPDATE account_authorizations SET revoked_at = NOW() WHERE connected_account_id = $1 AND revoked_at IS NULL', [
      account.id,
    ]);
    await execute(
      `INSERT INTO account_authorizations (connected_account_id, user_id, auth_type, encrypted_token, token_iv, token_auth_tag, scopes)
       VALUES ($1, $2, 'pat', $3, $4, $5, 'read trade')`,
      [account.id, Number(userId), enc.encryptedToken, enc.iv, enc.authTag]
    );

    invalidateAuthUserCache(Number(userId));
    await logAdminAction(req.user!.id, 'admin_connect_deriv', 'connected_accounts', String(account.id));
    res.status(201).json({ account });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Deriv token verification failed' });
  }
});

router.patch('/admin/connected-accounts/:id/balance', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }
  const accOwner = await queryOne<{ user_id: number }>('SELECT user_id FROM connected_accounts WHERE id = $1', [id]);
  if (!accOwner) {
    res.status(404).json({ error: 'Connected account not found' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'clients.manage', accOwner.user_id, 'adjust_account_balance'))) return;
  if (!checkReauthHeader(req, res)) return;
  const rawBal = Number(req.body?.balance);
  const nextCents = toCents(req.body?.balance);
  const currency = req.body?.currency ? String(req.body.currency).trim().toUpperCase() : null;

  if (!Number.isFinite(rawBal) || nextCents < 0 || rawBal > 100_000_000) {
    res.status(400).json({ error: 'Valid non-negative finite balance is required' });
    return;
  }
  const balance = fromCents(nextCents);

  try {
    const account = await withTransaction(async (client) => {
      const prevRes = await client.query<any>(
        'SELECT id, balance, last_known_balance FROM connected_accounts WHERE id = $1 FOR UPDATE',
        [id]
      );
      const prevAcc = prevRes.rows[0];
      if (!prevAcc) throw new Error('Connected account not found');
      const prevBal = fromCents(toCents(prevAcc.last_known_balance ?? prevAcc.balance));
      const deltaCents = nextCents - toCents(prevBal);

      const accRes = await client.query<any>(
        `UPDATE connected_accounts
         SET balance = $1,
             last_known_balance = $1,
             currency = COALESCE($2, currency),
             balance_locked_by_admin = TRUE,
             updated_at = NOW()
         WHERE id = $3
         RETURNING id, user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual,
                   last_known_balance as balance, last_known_balance, balance_locked_by_admin, status, scopes, updated_at`,
        [balance, currency, id]
      );
      const updated = accRes.rows[0];

      const accTypeLow = `${updated.account_type || ''} ${updated.platform || ''}`.toLowerCase();
      const accBucket: 'options' | 'mt5_standard' | 'mt5_gold' =
        accTypeLow.includes('gold') || accTypeLow.includes('swap') || accTypeLow.includes('ctrader')
          ? 'mt5_gold'
          : accTypeLow.includes('mt5') || accTypeLow.includes('cfd') || accTypeLow.includes('standard') || accTypeLow.includes('zero') || accTypeLow.includes('fin')
            ? 'mt5_standard'
            : 'options';

      if (updated.is_virtual) {
        if (accBucket === 'options') {
          const uRes = await client.query<{ demo_wallets_json: string; virtual_workspace_balance: number }>(
            'SELECT demo_wallets_json, virtual_workspace_balance FROM users WHERE id = $1 FOR UPDATE',
            [updated.user_id]
          );
          const dw: Record<string, any> = (() => {
            try {
              return { main_usd: Number(uRes.rows[0]?.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(uRes.rows[0]?.demo_wallets_json || '{}') };
            } catch {
              return { main_usd: Number(uRes.rows[0]?.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
            }
          })();
          dw.options = balance;
          dw.db_locked = true;
          await client.query('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
            JSON.stringify(dw),
            updated.user_id,
          ]);
        } else {
          const allModeAccs = await client.query<{ account_type: string; platform: string; last_known_balance: number }>(
            `SELECT account_type, platform, last_known_balance FROM connected_accounts WHERE user_id = $1 AND is_virtual = TRUE AND status = 'active'`,
            [updated.user_id]
          );
          const bucketSum = Number(
            allModeAccs.rows
              .filter((a) => {
                const s = `${a.account_type || ''} ${a.platform || ''}`.toLowerCase();
                const b =
                  s.includes('gold') || s.includes('swap') || s.includes('ctrader')
                    ? 'mt5_gold'
                    : s.includes('mt5') || s.includes('cfd') || s.includes('standard') || s.includes('zero') || s.includes('fin')
                      ? 'mt5_standard'
                      : 'options';
                return b === accBucket;
              })
              .reduce((s, a) => s + Number(a.last_known_balance || 0), 0)
              .toFixed(2)
          );
          const uRes = await client.query<{ demo_wallets_json: string; virtual_workspace_balance: number }>(
            'SELECT demo_wallets_json, virtual_workspace_balance FROM users WHERE id = $1 FOR UPDATE',
            [updated.user_id]
          );
          const dw: Record<string, any> = (() => {
            try {
              return { main_usd: Number(uRes.rows[0]?.virtual_workspace_balance ?? 0), mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(uRes.rows[0]?.demo_wallets_json || '{}') };
            } catch {
              return { main_usd: Number(uRes.rows[0]?.virtual_workspace_balance ?? 0), mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
            }
          })();
          dw[accBucket] = bucketSum;
          dw.db_locked = true;
          await client.query('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
            JSON.stringify(dw),
            updated.user_id,
          ]);
        }
      } else {
        const uRes = await client.query<{ real_wallets_json: string }>(
          'SELECT real_wallets_json FROM users WHERE id = $1 FOR UPDATE',
          [updated.user_id]
        );
        const rw: Record<string, any> = (() => {
          try {
            return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(uRes.rows[0]?.real_wallets_json || '{}') };
          } catch {
            return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
          }
        })();
        rw.db_locked = true;
        if (accBucket === 'options') {
          rw.options = balance;
        } else {
          const allModeAccs = await client.query<{ account_type: string; platform: string; last_known_balance: number }>(
            `SELECT account_type, platform, last_known_balance FROM connected_accounts WHERE user_id = $1 AND is_virtual = FALSE AND status = 'active'`,
            [updated.user_id]
          );
          rw[accBucket] = Number(
            allModeAccs.rows
              .filter((a) => {
                const s = `${a.account_type || ''} ${a.platform || ''}`.toLowerCase();
                const b =
                  s.includes('gold') || s.includes('swap') || s.includes('ctrader')
                    ? 'mt5_gold'
                    : s.includes('mt5') || s.includes('cfd') || s.includes('standard') || s.includes('zero') || s.includes('fin')
                      ? 'mt5_standard'
                      : 'options';
                return b === accBucket;
              })
              .reduce((s, a) => s + Number(a.last_known_balance || 0), 0)
              .toFixed(2)
          );
        }

        await client.query('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
          JSON.stringify(rw),
          updated.user_id,
        ]);
      }

      if (deltaCents !== 0) {
        const txSpec = buildBalanceDeltaTx(deltaCents, updated.deriv_login_id || 'Trading Account');
        await client.query(
          `INSERT INTO cashier_transactions
            (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'completed', $10, $11)`,
          [
            updated.user_id,
            txSpec.txType,
            txSpec.method,
            txSpec.provider,
            txSpec.accountFrom,
            txSpec.accountTo,
            txSpec.amount,
            updated.currency || 'USD',
            txSpec.refId,
            updated.is_virtual ? 'demo' : 'real',
            JSON.stringify({ adminUserId: req.user!.id, accountId: id, previousBalance: prevBal, newBalance: balance }),
          ]
        );
      }

      await client.query(
        `INSERT INTO administrator_audit_logs
          (admin_user_id, action, target_type, target_id, previous_value, new_value, ip_address, action_result, details_json)
         VALUES ($1, 'adjust_account_balance', 'connected_accounts', $2, $3, $4, $5, 'success', $6)`,
        [
          req.user!.id,
          String(id),
          `$${prevBal.toFixed(2)} ${updated.currency}`,
          `$${balance.toFixed(2)} ${updated.currency}`,
          reqIp(req),
          JSON.stringify({ balance, currency: updated.currency, lockedByAdmin: true }),
        ]
      );

      return updated;
    });

    if (account.is_virtual) {
      const uRow = await queryOne<{ virtual_workspace_balance: number; demo_wallets_json: string }>(
        'SELECT virtual_workspace_balance, demo_wallets_json FROM users WHERE id = $1',
        [account.user_id]
      );
      if (uRow) {
        try {
          const dw = JSON.parse(uRow.demo_wallets_json || '{}');
          derivWs.emitUserEvent(account.user_id, 'balance_updated', {
            virtual_workspace_balance: uRow.virtual_workspace_balance,
            demo_wallets: dw,
            demoWallets: dw,
          });
        } catch {
          derivWs.emitUserEvent(account.user_id, 'balance_updated', {
            virtual_workspace_balance: uRow.virtual_workspace_balance,
          });
        }
      }
    } else {
      const uRow = await queryOne<{ real_wallets_json: string }>('SELECT real_wallets_json FROM users WHERE id = $1', [
        account.user_id,
      ]);
      if (uRow) {
        try {
          const rw = JSON.parse(uRow.real_wallets_json || '{}');
          derivWs.emitUserEvent(account.user_id, 'balance_updated', { real_wallets: rw, realWallets: rw });
        } catch {
          // ignore
        }
      }
    }
    await syncConnectedAccountBalanceToTerminal({
      userId: Number(account.user_id),
      connectedAccountId: Number(account.id),
      newBalance: balance,
      comment: 'Admin balance adjustment',
    });
    derivWs.emitUserEvent(account.user_id, 'account_updated', { accountId: account.id, balance });
    invalidateAuthUserCache(account.user_id);
    res.json({ ok: true, account });
  } catch (err) {
    res.status(err instanceof Error && err.message === 'Connected account not found' ? 404 : 400).json({
      error: err instanceof Error ? err.message : 'Failed to adjust account balance',
    });
  }
});

router.patch('/admin/connected-accounts/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }
  const { account_type, currency, balance } = req.body || {};

  const existing = await queryOne<any>(
    'SELECT id, user_id, deriv_login_id, account_type, currency, is_virtual, balance, last_known_balance FROM connected_accounts WHERE id = $1',
    [id]
  );
  if (!existing) {
    res.status(404).json({ error: 'Connected account not found' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'clients.manage', existing.user_id, 'update_connected_account'))) return;
  if (balance !== undefined && !checkReauthHeader(req, res)) return;

  const cleanType =
    account_type !== undefined && String(account_type).trim()
      ? String(account_type).trim().slice(0, 80)
      : existing.account_type;
  const cleanCurrency =
    currency !== undefined && String(currency).trim()
      ? String(currency).trim().toUpperCase().slice(0, 8)
      : existing.currency;
  const nextBal =
    balance !== undefined && Number.isFinite(Number(balance)) && toCents(balance) >= 0 && Number(balance) <= 100_000_000
      ? fromCents(toCents(balance))
      : null;

  const updated = await withTransaction(async (client) => {
    const prevBal = fromCents(toCents(existing.last_known_balance ?? existing.balance));
    const accRes = await client.query<any>(
      `UPDATE connected_accounts
       SET account_type = $1,
           currency = $2,
           balance = COALESCE($3, balance),
           last_known_balance = COALESCE($3, last_known_balance),
           balance_locked_by_admin = CASE WHEN $3 IS NOT NULL THEN TRUE ELSE balance_locked_by_admin END,
           updated_at = NOW()
       WHERE id = $4
       RETURNING id, user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual,
                 last_known_balance as balance, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin,
                 status, scopes, updated_at`,
      [cleanType, cleanCurrency, nextBal, id]
    );
    const acc = accRes.rows[0];

    if (nextBal !== null) {
      const deltaCents = toCents(nextBal) - toCents(prevBal);
      const accTypeLow = `${acc.account_type || ''} ${acc.platform || ''}`.toLowerCase();
      const accBucket: 'options' | 'mt5_standard' | 'mt5_gold' =
        accTypeLow.includes('gold') || accTypeLow.includes('swap') || accTypeLow.includes('ctrader')
          ? 'mt5_gold'
          : accTypeLow.includes('mt5') || accTypeLow.includes('cfd') || accTypeLow.includes('standard') || accTypeLow.includes('zero') || accTypeLow.includes('fin')
            ? 'mt5_standard'
            : 'options';

      if (acc.is_virtual) {
        const uRes = await client.query<{ demo_wallets_json: string; virtual_workspace_balance: number }>(
          'SELECT demo_wallets_json, virtual_workspace_balance FROM users WHERE id = $1 FOR UPDATE',
          [acc.user_id]
        );
        const dw: Record<string, any> = (() => {
          try {
            return { main_usd: Number(uRes.rows[0]?.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(uRes.rows[0]?.demo_wallets_json || '{}') };
          } catch {
            return { main_usd: Number(uRes.rows[0]?.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
          }
        })();
        dw.db_locked = true;
        if (accBucket === 'options') {
          dw.options = nextBal;
        } else {
          const allModeAccs = await client.query<{ account_type: string; platform: string; last_known_balance: number }>(
            `SELECT account_type, platform, last_known_balance FROM connected_accounts WHERE user_id = $1 AND is_virtual = TRUE AND status = 'active'`,
            [acc.user_id]
          );
          const bucketSum = Number(
            allModeAccs.rows
              .filter((a) => {
                const s = `${a.account_type || ''} ${a.platform || ''}`.toLowerCase();
                const b =
                  s.includes('gold') || s.includes('swap') || s.includes('ctrader')
                    ? 'mt5_gold'
                    : s.includes('mt5') || s.includes('cfd') || s.includes('standard') || s.includes('zero') || s.includes('fin')
                      ? 'mt5_standard'
                      : 'options';
                return b === accBucket;
              })
              .reduce((s, a) => s + Number(a.last_known_balance || 0), 0)
              .toFixed(2)
          );
          dw[accBucket] = bucketSum;
        }
        await client.query('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
          JSON.stringify(dw),
          acc.user_id,
        ]);
      } else {
        const uRes = await client.query<{ real_wallets_json: string }>(
          'SELECT real_wallets_json FROM users WHERE id = $1 FOR UPDATE',
          [acc.user_id]
        );
        const rw: Record<string, any> = (() => {
          try {
            return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(uRes.rows[0]?.real_wallets_json || '{}') };
          } catch {
            return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
          }
        })();
        rw.db_locked = true;
        if (accBucket === 'options') {
          rw.options = nextBal;
        } else {
          const allModeAccs = await client.query<{ account_type: string; platform: string; last_known_balance: number }>(
            `SELECT account_type, platform, last_known_balance FROM connected_accounts WHERE user_id = $1 AND is_virtual = FALSE AND status = 'active'`,
            [acc.user_id]
          );
          rw[accBucket] = Number(
            allModeAccs.rows
              .filter((a) => {
                const s = `${a.account_type || ''} ${a.platform || ''}`.toLowerCase();
                const b =
                  s.includes('gold') || s.includes('swap') || s.includes('ctrader')
                    ? 'mt5_gold'
                    : s.includes('mt5') || s.includes('cfd') || s.includes('standard') || s.includes('zero') || s.includes('fin')
                      ? 'mt5_standard'
                      : 'options';
                return b === accBucket;
              })
              .reduce((s, a) => s + Number(a.last_known_balance || 0), 0)
              .toFixed(2)
          );
        }

        await client.query('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
          JSON.stringify(rw),
          acc.user_id,
        ]);
      }

      if (deltaCents !== 0) {
        const txSpec = buildBalanceDeltaTx(deltaCents, acc.deriv_login_id || 'Trading Account');
        await client.query(
          `INSERT INTO cashier_transactions
            (user_id, tx_type, method, provider, account_from, account_to, amount, currency, reference_id, status, account_mode, metadata_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'completed', $10, $11)`,
          [
            acc.user_id,
            txSpec.txType,
            txSpec.method,
            txSpec.provider,
            txSpec.accountFrom,
            txSpec.accountTo,
            txSpec.amount,
            acc.currency || 'USD',
            txSpec.refId,
            acc.is_virtual ? 'demo' : 'real',
            JSON.stringify({ adminUserId: req.user!.id, accountId: id, previousBalance: prevBal, newBalance: nextBal }),
          ]
        );
      }
    }

    await client.query(
      `INSERT INTO administrator_audit_logs
        (admin_user_id, action, target_type, target_id, previous_value, new_value, ip_address, action_result, details_json, device_id, session_jti, actor_role)
       VALUES ($1, 'update_connected_account', 'connected_accounts', $2, $3, $4, $5, 'success', $6, $7, $8, $9)`,
      [
        req.user!.id,
        String(id),
        `${existing.account_type} (${existing.currency}) $${prevBal.toFixed(2)}`,
        `${cleanType} (${cleanCurrency}) $${Number(acc?.balance ?? prevBal).toFixed(2)}`,
        reqIp(req),
        JSON.stringify({ account_type: cleanType, currency: cleanCurrency, balance: nextBal }),
        ctx.deviceId,
        ctx.sessionJti,
        ctx.adminRoleSlug,
      ]
    );

    return acc;
  });

  if (nextBal !== null && updated) {
    if (updated.is_virtual) {
      const uRow = await queryOne<{ virtual_workspace_balance: number; demo_wallets_json: string }>(
        'SELECT virtual_workspace_balance, demo_wallets_json FROM users WHERE id = $1',
        [updated.user_id]
      );
      if (uRow) {
        try {
          const dw = JSON.parse(uRow.demo_wallets_json || '{}');
          derivWs.emitUserEvent(updated.user_id, 'balance_updated', {
            virtual_workspace_balance: uRow.virtual_workspace_balance,
            demo_wallets: dw,
            demoWallets: dw,
          });
        } catch {
          derivWs.emitUserEvent(updated.user_id, 'balance_updated', {
            virtual_workspace_balance: uRow.virtual_workspace_balance,
          });
        }
      }
    } else {
      const uRow = await queryOne<{ real_wallets_json: string }>('SELECT real_wallets_json FROM users WHERE id = $1', [
        updated.user_id,
      ]);
      if (uRow) {
        try {
          const rw = JSON.parse(uRow.real_wallets_json || '{}');
          derivWs.emitUserEvent(updated.user_id, 'balance_updated', { real_wallets: rw, realWallets: rw });
        } catch {
          // ignore
        }
      }
    }
    await syncConnectedAccountBalanceToTerminal({
      userId: Number(updated.user_id),
      connectedAccountId: Number(updated.id),
      newBalance: nextBal,
      comment: 'Admin account balance update',
    });
  }

  derivWs.emitUserEvent(existing.user_id, 'account_updated', {
    accountId: id,
    account_type: cleanType,
    balance: updated?.balance,
  });
  invalidateAuthUserCache(existing.user_id);

  res.json({ ok: true, account: updated });
});

router.patch('/admin/connected-accounts/:id/status', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }
  const nextStatus = String(req.body?.status || '').toLowerCase();
  if (!['active', 'frozen', 'disconnected', 'revoked'].includes(nextStatus)) {
    res.status(400).json({ error: 'Invalid account status' });
    return;
  }
  const prev = await queryOne<{ user_id: number; status: string; deriv_login_id: string }>(
    'SELECT user_id, status, deriv_login_id FROM connected_accounts WHERE id = $1',
    [id]
  );
  if (!prev) {
    res.status(404).json({ error: 'Connected account not found' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'clients.manage', prev.user_id, 'update_connected_account_status'))) return;

  await execute('UPDATE connected_accounts SET status = $1, updated_at = NOW() WHERE id = $2', [nextStatus, id]);
  await logAdminAction(
    req.user!.id,
    nextStatus === 'frozen' ? 'freeze_connected_account' : 'update_connected_account_status',
    'connected_accounts',
    String(id),
    { status: nextStatus },
    {
      previousValue: prev.status,
      newValue: nextStatus,
      ipAddress: reqIp(req),
      actionResult: 'success',
    }
  );
  res.json({ ok: true, status: nextStatus });
});

router.post('/admin/connected-accounts/:id/sync', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }

  const currentAcc = await queryOne<any>(
    'SELECT id, user_id, deriv_login_id, deriv_account_id, external_deriv_login_id, is_virtual, account_type, platform FROM connected_accounts WHERE id = $1',
    [id]
  );
  if (!currentAcc) {
    res.status(404).json({ error: 'Connected account not found' });
    return;
  }
  if (!(await authorizeUserOrCreator(req, res, 'clients.manage', currentAcc.user_id, 'sync_connected_account'))) return;

  // Explicit Admin "Sync Live" unlocks the DB balance override and fetches fresh live balance from Deriv
  await execute('UPDATE connected_accounts SET balance_locked_by_admin = FALSE, updated_at = NOW() WHERE id = $1', [id]);

  const authRows = await query<any>(
    'SELECT connected_account_id, encrypted_token, token_iv, token_auth_tag FROM account_authorizations WHERE user_id = $1 AND revoked_at IS NULL ORDER BY id DESC',
    [currentAcc.user_id]
  );
  const directAuth = authRows.find((r) => Number(r.connected_account_id) === id);
  const fallbackOAuth = authRows.find((r) => {
    try {
      return decryptToken(r.encrypted_token, r.token_iv, r.token_auth_tag).startsWith('ory_at_');
    } catch {
      return false;
    }
  });
  const chosenAuth = directAuth || fallbackOAuth;

  const targetBucket = classifyAdminAccBucket(currentAcc.account_type, currentAcc.platform);
  const lookupLogin = String(currentAcc.external_deriv_login_id || currentAcc.deriv_login_id || '');
  const lookupAccount = String(currentAcc.external_deriv_login_id || currentAcc.deriv_account_id || '');
  let syncedBalance: number | null = null;
  if (chosenAuth) {
    try {
      const raw = decryptToken(chosenAuth.encrypted_token, chosenAuth.token_iv, chosenAuth.token_auth_tag);
      if (raw.startsWith('ory_at_')) {
        const listResp = await derivRestRequest<any>('/trading/v1/options/accounts', raw);
        const list = listResp.data || listResp.accounts || [];
        const found = list.find(
          (item: any) =>
            String(item.account_id || item.loginid || '') === lookupLogin ||
            String(item.account_id || item.loginid || '') === lookupAccount
        );
        if (found && found.balance !== undefined) {
          syncedBalance = Number(found.balance);
        } else if (targetBucket !== 'options' && list.length > 0) {
          const seedId = String(list[0].account_id || list[0].loginid || '');
          if (seedId) {
            const otpResp = await derivRestRequest<any>(`/trading/v1/options/accounts/${encodeURIComponent(seedId)}/otp`, raw, { method: 'POST' });
            const rawOtp = String(otpResp?.url || otpResp?.ws_url || otpResp?.data?.url || otpResp?.data?.ws_url || otpResp?.otp || otpResp?.data?.otp || '').trim();
            const candidateOtpUrl = rawOtp
              ? rawOtp.startsWith('ws://') || rawOtp.startsWith('wss://')
                ? rawOtp
                : `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(getActiveDerivAppId())}&otp=${encodeURIComponent(rawOtp)}`
              : '';
            const otpUrl = isSafeDerivWssUrl(candidateOtpUrl) ? candidateOtpUrl : '';
            if (otpUrl) {
              const mt5Resp = await OtpDerivClient.requestOnOtpUrl<any>(otpUrl, { mt5_login_list: 1 }, 4500);
              const mt5List = Array.isArray(mt5Resp?.mt5_login_list) ? mt5Resp.mt5_login_list : [];
              const matchedMt5 = mt5List.find(
                (m: any) =>
                  String(m.login || m.display_login || '') === lookupLogin ||
                  String(m.login || m.display_login || '') === lookupAccount
              );
              if (matchedMt5 && matchedMt5.balance !== undefined) {
                syncedBalance = Number(matchedMt5.balance);
              }
            }
          }
        }
      } else if (targetBucket === 'options') {
        const resp = await derivWs.requestWithToken(raw, { balance: 1 }, 4500);
        if (resp?.balance?.balance !== undefined) {
          syncedBalance = Number(resp.balance.balance);
        }
      } else {
        const mt5Resp = await derivWs.requestWithToken(raw, { mt5_login_list: 1 }, 4500);
        const mt5List = Array.isArray(mt5Resp?.mt5_login_list) ? mt5Resp.mt5_login_list : [];
        const matchedMt5 = mt5List.find(
          (m: any) =>
            String(m.login || m.display_login || '') === lookupLogin ||
            String(m.login || m.display_login || '') === lookupAccount
        );
        if (matchedMt5 && matchedMt5.balance !== undefined) {
          syncedBalance = Number(matchedMt5.balance);
        }
      }
      if (syncedBalance !== null && Number.isFinite(syncedBalance)) {
        const cleanBal = Number(syncedBalance.toFixed(2));
        await execute(
          'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, balance_locked_by_admin = FALSE, updated_at = NOW() WHERE id = $2',
          [cleanBal, id]
        );
      }
    } catch {
      // keep existing if live Deriv fetch fails
    }
  }

  const account = await queryOne<any>(
    `SELECT id, user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual,
            last_known_balance as balance, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin,
            status, scopes, updated_at
     FROM connected_accounts WHERE id = $1`,
    [id]
  );

  if (account) {
    const finalBal = Number(account.last_known_balance ?? account.balance ?? 0);
    const bucket = classifyAdminAccBucket(account.account_type, account.platform);

    const sameModeAccs = await query<{ account_type: string; platform: string; last_known_balance: number }>(
      `SELECT account_type, platform, last_known_balance FROM connected_accounts WHERE user_id = $1 AND is_virtual = $2 AND status IN ('active', 'frozen')`,
      [currentAcc.user_id, Boolean(account.is_virtual)]
    );
    const bucketSum = Number(
      sameModeAccs
        .filter((a) => classifyAdminAccBucket(a.account_type, a.platform) === bucket)
        .reduce((s, a) => s + Number(a.last_known_balance ?? 0), 0)
        .toFixed(2)
    );

    derivWs.emitUserEvent(currentAcc.user_id, 'account_updated', {
      accountId: account.id,
      balance: finalBal,
    });

    const userRow = await queryOne<{ real_wallets_json: string; demo_wallets_json: string }>(
      'SELECT real_wallets_json, demo_wallets_json FROM users WHERE id = $1',
      [currentAcc.user_id]
    );
    if (!account.is_virtual && userRow) {
      const rw: Record<string, any> = (() => {
        try {
          return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(userRow.real_wallets_json || '{}') };
        } catch {
          return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
        }
      })();
      rw.db_locked = false;
      rw.main_usd = 0;
      rw[bucket] = bucketSum;
      await execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
        JSON.stringify(rw),
        currentAcc.user_id,
      ]);
      derivWs.emitUserEvent(currentAcc.user_id, 'balance_updated', { real_wallets: rw, realWallets: rw });
    } else if (account.is_virtual && userRow) {
      const dw: Record<string, any> = (() => {
        try {
          return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(userRow.demo_wallets_json || '{}') };
        } catch {
          return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
        }
      })();
      dw.db_locked = false;
      dw.main_usd = 0;
      dw[bucket] = bucketSum;
      await execute(
        'UPDATE users SET virtual_workspace_balance = 0, demo_wallets_json = $1, updated_at = NOW() WHERE id = $2',
        [JSON.stringify(dw), currentAcc.user_id]
      );
      derivWs.emitUserEvent(currentAcc.user_id, 'balance_updated', {
        virtual_workspace_balance: 0,
        demo_wallets: dw,
        demoWallets: dw,
      });
    }
    await syncConnectedAccountBalanceToTerminal({
      userId: Number(currentAcc.user_id),
      connectedAccountId: Number(account.id),
      newBalance: finalBal,
      comment: 'Live Deriv account sync',
    });
    invalidateAuthUserCache(currentAcc.user_id);
  }

  await logAdminAction(req.user!.id, 'sync_connected_account', 'connected_accounts', String(id), {
    liveBalance: account?.last_known_balance,
  });
  res.json({ ok: true, account });
});

router.patch('/admin/connected-accounts/:id/real-trading', requireDb, requireAdmin, requirePermission('clients.manage'), async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }
  const currentAcc = await queryOne<any>(
    'SELECT id, user_id, deriv_login_id, is_virtual, balance_locked_by_admin FROM connected_accounts WHERE id = $1',
    [id]
  );
  if (!currentAcc) {
    res.status(404).json({ error: 'Connected account not found' });
    return;
  }
  if (!(await assertAdminCanAccessClient(req, res, currentAcc.user_id, 'toggle_real_trading'))) return;
  const enableLiveReal = req.body?.enabled !== undefined ? Boolean(req.body.enabled) : Boolean(currentAcc.balance_locked_by_admin);
  const nextLocked = !enableLiveReal;
  await execute('UPDATE connected_accounts SET balance_locked_by_admin = $1, updated_at = NOW() WHERE id = $2', [
    nextLocked,
    id,
  ]);
  const userRow = await queryOne<{ real_wallets_json: string; demo_wallets_json: string; virtual_workspace_balance: number }>(
    'SELECT real_wallets_json, demo_wallets_json, virtual_workspace_balance FROM users WHERE id = $1',
    [currentAcc.user_id]
  );
  if (userRow) {
    if (currentAcc.is_virtual) {
      const dw = (() => {
        try {
          return { main_usd: Number(userRow.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(userRow.demo_wallets_json || '{}') };
        } catch {
          return { main_usd: Number(userRow.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
        }
      })();
      dw.db_locked = nextLocked;
      await execute('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(dw), currentAcc.user_id]);
      derivWs.emitUserEvent(currentAcc.user_id, 'balance_updated', { demo_wallets: dw, demoWallets: dw });
    } else {
      const rw = (() => {
        try {
          return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, ...JSON.parse(userRow.real_wallets_json || '{}') };
        } catch {
          return { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 };
        }
      })();
      rw.db_locked = nextLocked;
      await execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(rw), currentAcc.user_id]);
      derivWs.emitUserEvent(currentAcc.user_id, 'balance_updated', { real_wallets: rw, realWallets: rw });
    }
  }
  invalidateAuthUserCache(currentAcc.user_id);
  derivWs.emitUserEvent(currentAcc.user_id, 'account_updated', { accountId: id });
  await logAdminAction(
    req.user!.id,
    enableLiveReal ? 'enable_live_real_trading' : 'lock_db_balance',
    'connected_accounts',
    String(id),
    { balance_locked_by_admin: nextLocked }
  );
  res.json({ ok: true, balance_locked_by_admin: nextLocked });
});

router.post('/admin/connected-accounts/:id/disconnect', requireDb, requireAdmin, requirePermission('clients.manage'), async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }
  const acc = await queryOne<{ user_id: number }>('SELECT user_id FROM connected_accounts WHERE id = $1', [id]);
  if (!acc) {
    res.status(404).json({ error: 'Connected account not found' });
    return;
  }
  if (!(await assertAdminCanAccessClient(req, res, acc.user_id, 'disconnect_account'))) return;
  await execute("UPDATE connected_accounts SET status = 'disconnected', updated_at = NOW() WHERE id = $1", [id]);
  await logAdminAction(req.user!.id, 'disconnect_account', 'connected_accounts', String(id));
  res.json({ ok: true });
});

router.post('/admin/connected-accounts/:id/revoke', requireDb, requireAdmin, requirePermission('clients.manage'), async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }
  const acc = await queryOne<{ user_id: number }>('SELECT user_id FROM connected_accounts WHERE id = $1', [id]);
  if (!acc) {
    res.status(404).json({ error: 'Connected account not found' });
    return;
  }
  if (!(await assertAdminCanAccessClient(req, res, acc.user_id, 'revoke_account'))) return;
  await execute("UPDATE connected_accounts SET status = 'revoked', updated_at = NOW() WHERE id = $1", [id]);
  await execute('UPDATE account_authorizations SET revoked_at = NOW() WHERE connected_account_id = $1', [id]);
  await logAdminAction(req.user!.id, 'revoke_account', 'connected_accounts', String(id));
  res.json({ ok: true });
});

router.delete('/admin/connected-accounts/:id', requireDb, requireAdmin, requirePermission('clients.manage'), async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }
  const acc = await queryOne<{ user_id: number }>('SELECT user_id FROM connected_accounts WHERE id = $1', [id]);
  if (!acc) {
    res.status(404).json({ error: 'Connected account not found' });
    return;
  }
  if (!(await assertAdminCanAccessClient(req, res, acc.user_id, 'delete_connected_account'))) return;
  await execute('DELETE FROM connected_accounts WHERE id = $1', [id]);
  await logAdminAction(req.user!.id, 'delete_connected_account', 'connected_accounts', String(id));
  res.json({ ok: true });
});

// Bot Strategies CRUD
router.post('/admin/strategies', requireDb, requireAdmin, requirePermission('strategies.manage'), async (req: AuthRequest, res) => {
  const b = req.body || {};
  if (!b.name) {
    res.status(400).json({ error: 'Strategy name required' });
    return;
  }
  const slug = String(b.slug || b.name).toLowerCase().replace(/[^a-z0-9_]+/g, '_');
  const strategy = await queryOne<any>(
    `INSERT INTO bot_strategies (name, slug, category, symbol, contract_type, description, win_rate_est, rating, is_premium, is_active, config_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10)
     RETURNING ${BOT_STRATEGY_COLS}`,
    [
      b.name,
      slug,
      b.category || 'Free Bots',
      b.symbol || '1HZ100V',
      b.contract_type || 'DIGITOVER',
      b.description || 'Custom admin strategy',
      Number(b.win_rate_est || 75),
      Number(b.rating || 4.8),
      Boolean(b.is_premium),
      typeof b.config === 'string'
        ? b.config
        : JSON.stringify(b.config || { stake: 1, barrier: '2', duration: 1, martingale: 2 }),
    ]
  );
  invalidateBotStrategiesCache();
  await logAdminAction(req.user!.id, 'create_strategy', 'bot_strategies', String(strategy.id));
  res.status(201).json({ strategy });
});

router.patch('/admin/strategies/:id', requireDb, requireAdmin, requirePermission('strategies.manage'), async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid strategy ID required' });
    return;
  }
  const b = req.body || {};
  const strategy = await queryOne<any>(
    `UPDATE bot_strategies SET
      name = COALESCE($1, name),
      category = COALESCE($2, category),
      symbol = COALESCE($3, symbol),
      contract_type = COALESCE($4, contract_type),
      description = COALESCE($5, description),
      win_rate_est = COALESCE($6, win_rate_est),
      rating = COALESCE($7, rating),
      is_premium = COALESCE($8, is_premium),
      is_active = COALESCE($9, is_active),
      config_json = COALESCE($10, config_json),
      updated_at = NOW()
     WHERE id = $11
     RETURNING ${BOT_STRATEGY_COLS}`,
    [
      b.name ?? null,
      b.category ?? null,
      b.symbol ?? null,
      b.contract_type ?? null,
      b.description ?? null,
      b.win_rate_est ?? null,
      b.rating ?? null,
      b.is_premium !== undefined ? Boolean(b.is_premium) : null,
      b.is_active !== undefined ? Boolean(b.is_active) : null,
      b.config ? (typeof b.config === 'string' ? b.config : JSON.stringify(b.config)) : null,
      id,
    ]
  );
  if (!strategy) {
    res.status(404).json({ error: 'Strategy not found' });
    return;
  }
  invalidateBotStrategiesCache();
  await logAdminAction(req.user!.id, 'update_strategy', 'bot_strategies', String(id));
  res.json({ strategy });
});

router.delete('/admin/strategies/:id', requireDb, requireAdmin, requirePermission('strategies.manage'), async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid strategy ID required' });
    return;
  }
  await execute('DELETE FROM bot_strategies WHERE id = $1', [id]);
  invalidateBotStrategiesCache();
  await logAdminAction(req.user!.id, 'delete_strategy', 'bot_strategies', String(id));
  res.json({ ok: true });
});

// Instruments Management
router.get('/admin/instruments', requireDb, requireAdmin, requirePermission('markets.manage'), async (_req, res) => {
  const rows = await query(
    `SELECT m.symbol as id, m.symbol, m.display_name, m.category, m.market, m.submarket, m.pip_size, m.spread,
            m.min_stake, m.max_stake, m.is_active, c.price, c.change_pct
     FROM market_instruments m
     LEFT JOIN market_data_cache c ON m.symbol = c.symbol
     ORDER BY m.category, m.display_name
     LIMIT 250`
  );
  const ticks = derivWs.getAllLatestTicks();
  res.json({
    instruments: rows.map((r: any) => ({
      ...r,
      price: ticks[r.symbol]?.quote ?? r.price ?? 0,
      change_pct: derivWs.getChangePct(r.symbol),
    })),
  });
});

router.patch('/admin/instruments/:symbol', requireDb, requireAdmin, requirePermission('markets.manage'), async (req: AuthRequest, res) => {
  const symbol = String(req.params.symbol || '').trim();
  const { display_name, price, spread, min_stake, max_stake, is_active } = req.body || {};
  const inst = await queryOne<any>(
    `UPDATE market_instruments SET
      display_name = COALESCE($1, display_name),
      spread = COALESCE($2, spread),
      min_stake = COALESCE($3, min_stake),
      max_stake = COALESCE($4, max_stake),
      is_active = COALESCE($5, is_active),
      updated_at = NOW()
     WHERE symbol = $6
     RETURNING symbol as id, symbol, display_name, category, market, submarket, pip_size, spread, min_stake, max_stake, is_active`,
    [
      display_name ?? null,
      spread !== undefined ? Number(spread) : null,
      min_stake !== undefined ? Number(min_stake) : null,
      max_stake !== undefined ? Number(max_stake) : null,
      is_active !== undefined ? Boolean(is_active) : null,
      symbol,
    ]
  );
  if (!inst) {
    res.status(404).json({ error: 'Instrument not found' });
    return;
  }
  if (price !== undefined && Number.isFinite(Number(price)) && Number(price) > 0) {
    const p = Number(price);
    await execute(
      'UPDATE market_data_cache SET price = $1, updated_at = NOW() WHERE symbol = $2',
      [p, symbol]
    );
    derivWs.setInstrumentSpotOverride(symbol, p);
  }
  invalidateInstrumentsCache();
  await logAdminAction(req.user!.id, 'update_instrument', 'market_instruments', symbol, req.body || {});
  res.json({ instrument: { ...inst, price: derivWs.getLatestTick(symbol)?.quote ?? Number(price || 0) } });
});

// Orders Oversight & Immutable Trade History (Scoped by device & client ownership)
router.get('/admin/trades', requireDb, requireAdmin, requirePermission('reports.view'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const userId = parsePositiveIntId(req.query.userId);
  if (req.query.userId !== undefined && req.query.userId !== '' && !userId) {
    res.status(400).json({ error: 'Valid userId required' });
    return;
  }
  if (userId) {
    if (!(await assertAdminCanAccessClient(req, res, userId, 'query_trades'))) return;
  }

  const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : '';
  const status = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
  const accountMode = typeof req.query.accountMode === 'string' ? req.query.accountMode.trim().toLowerCase() : '';
  const limit = parseBoundedInt(req.query.limit, 80, 1, 250);
  const offset = parseBoundedInt(req.query.offset, 0, 0, 100000);

  const params: unknown[] = [];
  const where: string[] = [buildScopedClientCondition(ctx, 'u', params)];

  if (userId) {
    params.push(userId);
    where.push(`vo.user_id = $${params.length}`);
  }
  if (symbol) {
    params.push(`%${symbol.toUpperCase()}%`);
    where.push(`UPPER(vo.symbol) LIKE $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`vo.status = $${params.length}`);
  }
  if (accountMode === 'real' || accountMode === 'demo') {
    params.push(accountMode);
    where.push(`COALESCE(vo.account_mode, 'demo') = $${params.length}`);
  }

  params.push(limit, offset);
  const orders = await query(
    `SELECT ${ADMIN_ORDER_COLS}, u.email as user_email, u.full_name as user_name
     FROM virtual_orders vo
     JOIN users u ON vo.user_id = u.id
     WHERE ${where.join(' AND ')}
     ORDER BY vo.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  res.json({ orders });
});

router.get('/admin/trades/export', requireDb, requireAdmin, requirePermission('reports.export'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const params: unknown[] = [];
  const scopeWhere = buildScopedClientCondition(ctx, 'u', params);
  const orders = await query<any>(
    `SELECT vo.id, vo.user_id, u.email as user_email, vo.symbol, vo.side, vo.account_mode,
            vo.stake, vo.entry_price, vo.exit_price, vo.pnl, vo.status, vo.opened_at, vo.closed_at
     FROM virtual_orders vo
     JOIN users u ON vo.user_id = u.id
     WHERE ${scopeWhere}
     ORDER BY vo.id DESC LIMIT 500`,
    params
  );

  await logAdminAction(ctx.userId, 'export_scoped_trades', 'virtual_orders', String(orders.length), { count: orders.length }, {
    ipAddress: reqIp(req),
    actionResult: 'success',
    deviceId: ctx.deviceId,
    actorRole: ctx.adminRoleSlug,
  });

  const esc = csvSafeCell;
  const lines = [
    ['Order ID', 'Trader Email', 'Symbol', 'Side', 'Mode', 'Stake', 'Entry Price', 'Exit Price', 'P/L', 'Status', 'Opened At'].join(','),
    ...orders.map((o: any) =>
      [
        o.id,
        esc(o.user_email),
        esc(o.symbol),
        esc(o.side),
        esc(o.account_mode || 'demo'),
        Number(o.stake || 0).toFixed(2),
        Number(o.entry_price || 0).toFixed(4),
        o.exit_price ?? '',
        Number(o.pnl || 0).toFixed(2),
        esc(o.status),
        esc(o.opened_at),
      ].join(',')
    ),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="scoped-trades-export.csv"');
  res.send(lines.join('\n'));
});

router.patch('/admin/orders/:id', requireDb, requireAdmin, requirePermission('clients.manage'), async (req: AuthRequest, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Valid order ID required' });
    return;
  }
  const { notes, status, exit_price, pnl, stake } = req.body || {};
  const existing = await queryOne<any>('SELECT id, user_id, status, notes FROM virtual_orders WHERE id = $1', [id]);
  if (!existing) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }
  if (!(await assertAdminCanAccessClient(req, res, existing.user_id, 'update_order'))) return;

  const attemptsOutcomeMutation =
    pnl !== undefined ||
    stake !== undefined ||
    exit_price !== undefined ||
    (status !== undefined && String(status).toUpperCase() !== existing.status);

  if (attemptsOutcomeMutation) {
    await logAdminAction(
      req.user!.id,
      'blocked_trade_outcome_edit',
      'virtual_orders',
      String(id),
      { attemptedStatus: status, attemptedPnl: pnl },
      { ipAddress: reqIp(req), actionResult: 'denied' }
    );
    res.status(403).json({
      error: 'Trade outcomes and closed P/L are immutable audit records. Use Force Close for OPEN positions, or update admin notes only.',
    });
    return;
  }

  const cleanNotes = notes !== undefined ? String(notes).slice(0, 500) : existing.notes || '';
  const updated = await queryOne<any>(
    `UPDATE virtual_orders SET notes = $1 WHERE id = $2
     RETURNING id, user_id, symbol, side, contract_type, stake, pnl, status, notes, opened_at, closed_at`,
    [cleanNotes, id]
  );

  await logAdminAction(
    req.user!.id,
    'update_order_notes',
    'virtual_orders',
    String(id),
    { notes: cleanNotes },
    {
      previousValue: String(existing.notes || ''),
      newValue: cleanNotes,
      ipAddress: reqIp(req),
      actionResult: 'success',
    }
  );
  res.json({ order: updated });
});

router.post('/admin/orders/:id/close', requireDb, requireAdmin, requirePermission('clients.manage'), async (req: AuthRequest, res) => {
  const orderId = parsePositiveIntId(req.params.id);
  if (!orderId) {
    res.status(400).json({ error: 'Valid order ID required' });
    return;
  }
  const existing = await queryOne<{ id: number; user_id: number }>('SELECT id, user_id FROM virtual_orders WHERE id = $1', [orderId]);
  if (!existing) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }
  if (!(await assertAdminCanAccessClient(req, res, existing.user_id, 'force_close_order'))) return;

  try {
    const order = await closeOrderById(orderId, undefined, true);
    await logAdminAction(req.user!.id, 'force_close_order', 'virtual_orders', String(orderId), {
      pnl: order?.pnl,
      exitPrice: order?.exit_price,
    }, {
      previousValue: 'OPEN',
      newValue: `CLOSED (P/L $${Number(order?.pnl || 0).toFixed(2)})`,
      ipAddress: reqIp(req),
      actionResult: 'success',
    });
    res.json({ order });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to close order' });
  }
});

router.get('/admin/audit-logs', requireDb, requireAdmin, requirePermission('audit_logs.view'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const limit = parseBoundedInt(req.query.limit, 60, 1, 200);
  const offset = parseBoundedInt(req.query.offset, 0, 0, 100000);
  const logs = ctx.isSuperAdmin
    ? await query(
        `SELECT l.id, l.admin_user_id, l.action, l.target_type, l.target_id, l.previous_value, l.new_value,
                l.ip_address, l.action_result, l.details_json, l.device_id, l.session_jti, l.actor_role, l.created_at,
                a.email as admin_email, a.full_name as admin_name
         FROM administrator_audit_logs l
         LEFT JOIN users a ON l.admin_user_id = a.id
         ORDER BY l.id DESC LIMIT $1 OFFSET $2`,
        [limit, offset]
      )
    : await query(
        `SELECT l.id, l.admin_user_id, l.action, l.target_type, l.target_id, l.previous_value, l.new_value,
                l.ip_address, l.action_result, l.details_json, l.device_id, l.session_jti, l.actor_role, l.created_at,
                a.email as admin_email, a.full_name as admin_name
         FROM administrator_audit_logs l
         LEFT JOIN users a ON l.admin_user_id = a.id
         WHERE l.admin_user_id = $1
         ORDER BY l.id DESC LIMIT $2 OFFSET $3`,
        [ctx.userId, limit, offset]
      );
  res.json({ auditLogs: logs });
});

// Cashier & Balance Adjustment Logs (Scoped by device & client ownership)
router.get('/admin/cashier-logs', requireDb, requireAdmin, requirePermission('transactions.view'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const txType = typeof req.query.tx_type === 'string' ? req.query.tx_type : '';
  const limit = parseBoundedInt(req.query.limit, 60, 1, 200);
  const offset = parseBoundedInt(req.query.offset, 0, 0, 100000);
  const cols =
    'ct.id, ct.user_id, ct.tx_type, ct.method, ct.provider, ct.account_from, ct.account_to, ct.amount, ct.currency, ct.reference_id, ct.status, ct.account_mode, ct.created_at, u.email as user_email';

  const params: unknown[] = [];
  const where: string[] = [buildScopedClientCondition(ctx, 'u', params)];
  if (txType) {
    params.push(txType);
    where.push(`ct.tx_type = $${params.length}`);
  }
  params.push(limit, offset);

  const rows = await query(
    `SELECT ${cols} FROM cashier_transactions ct
     JOIN users u ON ct.user_id = u.id
     WHERE ${where.join(' AND ')}
     ORDER BY ct.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  res.json({ transactions: rows });
});

// Announcements CRUD + Selective / Bulk Email Broadcast (<= 10 MB attachments, all formats, realistic Deriv email view)
router.get('/admin/announcements/recipients', requireDb, requireAdmin, requirePermission('settings.manage'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const params: unknown[] = [];
  const scopeWhere = buildScopedClientCondition(ctx, 'u', params);
  const rows = await query(
    `SELECT u.id, LOWER(TRIM(u.email)) AS email, u.full_name, COALESCE(u.status, 'active') AS status,
            u.role, u.deriv_client_id, COALESCE(u.email_verified, FALSE) AS email_verified,
            COALESCE(u.last_login_at, u.updated_at, u.created_at) AS last_login_at
     FROM users u
     WHERE (${scopeWhere})
       AND u.email LIKE '%@%'
       AND u.email NOT LIKE '%.local'
     ORDER BY COALESCE(u.last_login_at, u.updated_at, u.created_at) DESC, u.id DESC
     LIMIT 1000`,
    params
  );
  res.json({ recipients: rows });
});

router.post('/admin/announcements', requireDb, requireAdmin, requirePermission('settings.manage'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const {
    title,
    message,
    severity = 'info',
    sendEmail = true,
    attachments = [],
    recipientMode = 'all',
    recipientUserIds = [],
  } = req.body || {};
  const cleanTitle = String(title || '').trim();
  const cleanMessage = String(message || '').trim();
  if (!cleanTitle || !cleanMessage) {
    res.status(400).json({ error: 'Title and message are required' });
    return;
  }

  const normalizedRecipientMode: 'all' | 'selected' =
    recipientMode === 'selected' ? 'selected' : 'all';
  const cleanRecipientIds = Array.from(
    new Set(
      (Array.isArray(recipientUserIds) ? recipientUserIds : [])
        .map((val: unknown) => Number(val))
        .filter((val: number) => Number.isInteger(val) && val > 0)
    )
  ).slice(0, 5000);

  if (sendEmail !== false && normalizedRecipientMode === 'selected' && cleanRecipientIds.length === 0) {
    res.status(400).json({ error: 'Select at least one recipient email or switch to All Registered Users.' });
    return;
  }

  let parsedAttachments;
  try {
    parsedAttachments = validateAndParseAnnouncementAttachments(attachments);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid attachment payload' });
    return;
  }

  const allowedSeverities = new Set(['info', 'important', 'warning']);
  const cleanSeverity = allowedSeverities.has(String(severity).toLowerCase())
    ? String(severity).toLowerCase()
    : 'info';

  const id = `ann-${randomId(4)}`;
  const createdAt = new Date().toISOString();

  let emailDispatch: {
    enabled: boolean;
    recipientMode: 'all' | 'selected';
    totalRecipients: number;
    sentCount: number;
    queuedCount: number;
    failedCount: number;
    dispatchedAt: string | null;
  } = {
    enabled: Boolean(sendEmail),
    recipientMode: normalizedRecipientMode,
    totalRecipients: 0,
    sentCount: 0,
    queuedCount: 0,
    failedCount: 0,
    dispatchedAt: null,
  };

  if (sendEmail !== false) {
    const scopeParams: unknown[] = [];
    const scopeWhere = buildScopedClientCondition(ctx, 'u', scopeParams);
    const stats = await broadcastAnnouncementEmailsToRegisteredUsers({
      req,
      announcementId: id,
      title: cleanTitle,
      message: cleanMessage,
      severity: cleanSeverity,
      issuedAtIso: createdAt,
      attachments: parsedAttachments.attachments,
      recipientMode: normalizedRecipientMode,
      recipientUserIds: cleanRecipientIds,
      scopeWhere,
      scopeParams,
    });
    emailDispatch = {
      enabled: true,
      recipientMode: normalizedRecipientMode,
      ...stats,
      dispatchedAt: new Date().toISOString(),
    };
  }

  const current = await getSetting<{ items: any[] }>('announcements', { items: [] });
  const item = {
    id,
    title: cleanTitle,
    message: cleanMessage,
    severity: cleanSeverity,
    createdAt,
    attachments: parsedAttachments.meta,
    totalAttachmentBytes: parsedAttachments.totalBytes,
    emailDispatch,
  };
  const updated = { items: [item, ...(current.items || [])].slice(0, 20) };
  await setSetting('announcements', updated);
  await logAdminAction(req.user!.id, 'create_announcement', 'application_settings', item.id, {
    emailDispatch,
    recipientMode: normalizedRecipientMode,
    selectedRecipientCount: cleanRecipientIds.length,
    attachmentCount: parsedAttachments.meta.length,
    totalAttachmentBytes: parsedAttachments.totalBytes,
  });
  res.status(201).json({ announcement: item, announcements: updated.items, emailDispatch });
});

router.delete('/admin/announcements/:id', requireDb, requireAdmin, requirePermission('settings.manage'), async (req: AuthRequest, res) => {
  const current = await getSetting<{ items: any[] }>('announcements', { items: [] });
  const updated = { items: (current.items || []).filter((a) => a.id !== req.params.id) };
  await setSetting('announcements', updated);
  await logAdminAction(req.user!.id, 'delete_announcement', 'application_settings', String(req.params.id));
  res.json({ announcements: updated.items });
});

function summarizeTradeBucket(orders: any[], extraFailedCount = 0) {
  let settledTrades = 0;
  let pendingTrades = 0;
  let failedAttempts = extraFailedCount;
  let wins = 0;
  let losses = 0;
  let totalStake = 0;
  let grossPayout = 0;
  let netProfit = 0;

  const settledList: any[] = [];
  for (const o of orders) {
    const st = String(o.status || '').toUpperCase();
    const ss = String(o.settlement_status || '').toUpperCase();
    const hasExecErr = Boolean(String(o.execution_error || '').trim());
    if (hasExecErr || ss === 'FAILED' || ss === 'REJECTED' || st === 'FAILED' || st === 'REJECTED') {
      failedAttempts += 1;
      continue;
    }
    if (st === 'OPEN' || st === 'PENDING') {
      pendingTrades += 1;
      continue;
    }
    if (st !== 'CLOSED' || !o.closed_at) {
      continue;
    }
    if (ss === 'EXPIRED') {
      continue;
    }

    settledTrades += 1;
    settledList.push(o);
    const stakeVal = Number(o.stake || 0);
    const netVal = Number(o.net_profit ?? o.pnl ?? 0);
    const won = ss === 'WON' || (ss !== 'LOST' && netVal > 0);
    if (won) wins += 1;
    else losses += 1;

    const grossVal =
      o.gross_payout !== null && o.gross_payout !== undefined
        ? Number(o.gross_payout)
        : o.payout !== null && o.payout !== undefined
          ? Number(o.payout)
          : won
            ? Number((stakeVal + netVal).toFixed(2))
            : 0;

    totalStake += stakeVal;
    grossPayout += grossVal;
    netProfit += netVal;
  }

  const winRate = settledTrades > 0 ? Number(((wins / settledTrades) * 100).toFixed(2)) : 0;
  const roiPct = totalStake > 0 ? Number(((netProfit / totalStake) * 100).toFixed(2)) : 0;

  return {
    totalTrades: settledTrades + pendingTrades,
    settledTrades,
    pendingTrades,
    failedAttempts,
    wins,
    losses,
    winRate,
    totalStake: Number(totalStake.toFixed(2)),
    grossPayout: Number(grossPayout.toFixed(2)),
    netProfit: Number(netProfit.toFixed(2)),
    roiPct,
    settledList,
  };
}

function computeReportingCycles(settledOrders: any[]) {
  const buildSlices = (size: number, targetWins: number) => {
    const completeCycles: Array<{
      cycleIndex: number;
      tradesCount: number;
      wins: number;
      losses: number;
      winRatePct: number;
      metTarget: boolean;
      runIds: string[];
      orderIds: number[];
      netProfit: number;
    }> = [];
    for (let i = 0; i + size <= settledOrders.length; i += size) {
      const slice = settledOrders.slice(i, i + size);
      let w = 0;
      let l = 0;
      let np = 0;
      const runIds = new Set<string>();
      const orderIds: number[] = [];
      for (const o of slice) {
        const ss = String(o.settlement_status || '').toUpperCase();
        const netVal = Number(o.net_profit ?? o.pnl ?? 0);
        const won = ss === 'WON' || (ss !== 'LOST' && netVal > 0);
        if (won) w += 1;
        else l += 1;
        np += netVal;
        if (o.run_id) runIds.add(String(o.run_id));
        orderIds.push(Number(o.id));
      }
      completeCycles.push({
        cycleIndex: completeCycles.length + 1,
        tradesCount: size,
        wins: w,
        losses: l,
        winRatePct: Number(((w / size) * 100).toFixed(2)),
        metTarget: w >= targetWins,
        runIds: Array.from(runIds),
        orderIds,
        netProfit: Number(np.toFixed(2)),
      });
    }
    const targetHitCount = completeCycles.filter((c) => c.metTarget).length;
    const avgCycleWinRatePct =
      completeCycles.length > 0
        ? Number((completeCycles.reduce((s, c) => s + c.winRatePct, 0) / completeCycles.length).toFixed(2))
        : 0;
    const remainderTrades = settledOrders.length % size;
    return {
      cycleSize: size,
      targetWins,
      completeCyclesCount: completeCycles.length,
      targetHitCount,
      avgCycleWinRatePct,
      remainderTrades,
      cycles: completeCycles.slice(-12),
    };
  };

  return {
    threeTrade: buildSlices(3, 2),
    fourTrade: buildSlices(4, 3),
  };
}

function summarizeModeAnalytics(orders: any[], extraFailedCount = 0) {
  const base = summarizeTradeBucket(orders, extraFailedCount);
  const matches = summarizeTradeBucket(
    orders.filter((o) => String(o.contract_type || '').toUpperCase() === 'DIGITMATCH')
  );
  const differs = summarizeTradeBucket(
    orders.filter((o) => String(o.contract_type || '').toUpperCase() === 'DIGITDIFF')
  );
  const reportingCycles = computeReportingCycles(base.settledList);
  const { settledList: _s1, ...baseClean } = base;
  const { settledList: _s2, ...matchesClean } = matches;
  const { settledList: _s3, ...differsClean } = differs;
  return {
    ...baseClean,
    matches: matchesClean,
    differs: differsClean,
    reportingCycles,
  };
}

export async function buildAdminQuantumAnalytics(scopeWhere = '1=1', scopeParams: unknown[] = []) {
  const [userCountRow, rawOrders, rawPredictions, rawSessions, rawRuns, rawPredEvents, rawProgressions] =
    await Promise.all([
      queryOne<{ c: number }>(`SELECT COUNT(*)::int as c FROM users u WHERE ${scopeWhere}`, scopeParams),
      query<any>(
        `SELECT vo.id, vo.user_id, vo.symbol, vo.contract_type, vo.stake, vo.payout, vo.gross_payout, vo.pnl, vo.net_profit,
                vo.account_mode, vo.source, vo.status, vo.settlement_status, vo.run_id, vo.idempotency_key,
                vo.quantum_prediction_id, vo.original_predicted_digit, vo.target_digit, vo.actual_settlement_digit,
                vo.execution_error, vo.is_demo_simulated, vo.opened_at, vo.closed_at,
                u.email as user_email, u.full_name as user_name
         FROM virtual_orders vo
         JOIN users u ON vo.user_id = u.id
         WHERE ${scopeWhere}
         ORDER BY COALESCE(vo.closed_at, vo.opened_at) ASC, vo.id ASC`,
        scopeParams
      ),
      query<any>(
        `SELECT qp.prediction_id, qp.user_id, qp.instrument, qp.contract_type, qp.predicted_digit,
                qp.validity_status as status, qp.source_tick_timestamp, qp.expires_at, qp.generated_at as created_at,
                u.email as user_email
         FROM quantum_predictions qp
         JOIN users u ON qp.user_id = u.id
         WHERE ${scopeWhere}
         ORDER BY qp.generated_at DESC`,
        scopeParams
      ).catch(() => []),
      query<any>(
        `SELECT s.id as session_id, s.user_id, s.symbol, s.status, s.started_at, s.stopped_at
         FROM analysis_sessions s
         JOIN users u ON s.user_id = u.id
         WHERE ${scopeWhere}`,
        scopeParams
      ).catch(() => []),
      query<any>(
        `SELECT r.run_id, r.user_id, r.account_mode, r.symbol, r.contract_type, r.status,
                r.completed_trade_count, r.failed_trade_count, r.max_trades, r.initial_stake, r.current_stake,
                r.progression_active, r.progression_trades_remaining, r.started_at, r.completed_at
         FROM bot_execution_runs r
         JOIN users u ON r.user_id = u.id
         WHERE ${scopeWhere}
         ORDER BY r.started_at DESC`,
        scopeParams
      ).catch(() => []),
      query<any>(
        `SELECT e.id, e.prediction_id, e.user_id, e.event_type, e.details_json, e.created_at,
                u.email as user_email
         FROM quantum_prediction_events e
         JOIN users u ON e.user_id = u.id
         WHERE ${scopeWhere}
         ORDER BY e.id DESC
         LIMIT 40`,
        scopeParams
      ).catch(() => []),
      query<any>(
        `SELECT p.id, p.run_id, p.user_id, p.order_id, p.previous_stake, p.next_stake as new_stake, p.next_stake, p.delta,
                p.reason, p.trades_remaining, p.created_at, u.email as user_email
         FROM stake_progression_logs p
         JOIN users u ON p.user_id = u.id
         WHERE ${scopeWhere}
         ORDER BY p.id DESC
         LIMIT 40`,
        scopeParams
      ).catch(() => []),
    ]);

  // Deduplicate orders strictly by id and non-empty idempotency_key
  const seenOrderIds = new Set<number>();
  const seenIdempKeys = new Set<string>();
  const dedupedOrders: any[] = [];
  for (const o of rawOrders) {
    const oid = Number(o.id);
    if (seenOrderIds.has(oid)) continue;
    const ik = String(o.idempotency_key || '').trim();
    if (ik) {
      const scopedIk = `${o.user_id}:${ik}`;
      if (seenIdempKeys.has(scopedIk)) continue;
      seenIdempKeys.add(scopedIk);
    }
    seenOrderIds.add(oid);
    dedupedOrders.push(o);
  }

  const demoFailedRuns = rawRuns
    .filter((r) => String(r.account_mode || 'demo').toLowerCase() !== 'real')
    .reduce((s, r) => s + Number(r.failed_trade_count || 0), 0);
  const realFailedRuns = rawRuns
    .filter((r) => String(r.account_mode || 'demo').toLowerCase() === 'real')
    .reduce((s, r) => s + Number(r.failed_trade_count || 0), 0);

  const demoOrders = dedupedOrders.filter((o) => String(o.account_mode || 'demo').toLowerCase() !== 'real');
  const realOrders = dedupedOrders.filter((o) => String(o.account_mode || 'demo').toLowerCase() === 'real');

  const demoSummary = summarizeModeAnalytics(demoOrders, demoFailedRuns);
  const realSummary = summarizeModeAnalytics(realOrders, realFailedRuns);

  // Per-user breakdown
  const userMap = new Map<number, { userId: number; email: string; fullName: string; orders: any[] }>();
  for (const o of dedupedOrders) {
    const uid = Number(o.user_id);
    if (!userMap.has(uid)) {
      userMap.set(uid, {
        userId: uid,
        email: String(o.user_email || ''),
        fullName: String(o.user_name || o.user_email || `User #${uid}`),
        orders: [],
      });
    }
    userMap.get(uid)!.orders.push(o);
  }
  for (const p of rawPredictions) {
    const uid = Number(p.user_id);
    if (!userMap.has(uid)) {
      userMap.set(uid, {
        userId: uid,
        email: String(p.user_email || ''),
        fullName: String(p.user_email || `User #${uid}`),
        orders: [],
      });
    }
  }
  for (const s of rawSessions) {
    const uid = Number(s.user_id);
    if (!userMap.has(uid)) {
      userMap.set(uid, {
        userId: uid,
        email: '',
        fullName: `User #${uid}`,
        orders: [],
      });
    }
  }

  const perUserBreakdown = Array.from(userMap.values()).map((u) => {
    const uDemoOrders = u.orders.filter((o) => String(o.account_mode || 'demo').toLowerCase() !== 'real');
    const uRealOrders = u.orders.filter((o) => String(o.account_mode || 'demo').toLowerCase() === 'real');
    const uDemoFailed = rawRuns
      .filter((r) => Number(r.user_id) === u.userId && String(r.account_mode || 'demo').toLowerCase() !== 'real')
      .reduce((s, r) => s + Number(r.failed_trade_count || 0), 0);
    const uRealFailed = rawRuns
      .filter((r) => Number(r.user_id) === u.userId && String(r.account_mode || 'demo').toLowerCase() === 'real')
      .reduce((s, r) => s + Number(r.failed_trade_count || 0), 0);
    const uPreds = rawPredictions.filter((p) => Number(p.user_id) === u.userId);
    const uRuns = rawRuns.filter((r) => Number(r.user_id) === u.userId);
    const uSessions = rawSessions.filter((s) => Number(s.user_id) === u.userId);
    const nowMs = Date.now();
    const expiredPreds = uPreds.filter((p) => {
      const st = String(p.status).toUpperCase();
      return st === 'EXPIRED' || ((st === 'VALID' || st === 'ACTIVE') && new Date(p.expires_at).getTime() <= nowMs);
    }).length;

    return {
      userId: u.userId,
      email: u.email,
      fullName: u.fullName,
      demo: summarizeModeAnalytics(uDemoOrders, uDemoFailed),
      real: summarizeModeAnalytics(uRealOrders, uRealFailed),
      predictionsCount: uPreds.length,
      expiredPredictionsCount: expiredPreds,
      analysisSessionsCount: uSessions.length,
      runsCount: uRuns.length,
      activeRunsCount: uRuns.filter((r) => String(r.status).toUpperCase() === 'RUNNING').length,
      stoppedRunsCount: uRuns.filter((r) => String(r.status).toUpperCase() === 'STOPPED').length,
      completedRunsCount: uRuns.filter((r) => String(r.status).toUpperCase() === 'COMPLETED').length,
    };
  });

  // Per-instrument breakdown
  const symMap = new Map<string, any[]>();
  for (const o of dedupedOrders) {
    const sym = String(o.symbol || 'UNKNOWN').toUpperCase();
    if (!symMap.has(sym)) symMap.set(sym, []);
    symMap.get(sym)!.push(o);
  }
  const perInstrumentBreakdown = Array.from(symMap.entries()).map(([symbol, list]) => ({
    symbol,
    demo: summarizeModeAnalytics(list.filter((o) => String(o.account_mode || 'demo').toLowerCase() !== 'real')),
    real: summarizeModeAnalytics(list.filter((o) => String(o.account_mode || 'demo').toLowerCase() === 'real')),
  }));

  const nowMs = Date.now();
  const expiredPredictionsCount = rawPredictions.filter((p) => {
    const st = String(p.status).toUpperCase();
    return st === 'EXPIRED' || ((st === 'VALID' || st === 'ACTIVE') && new Date(p.expires_at).getTime() <= nowMs);
  }).length;
  const stoppedPredictionsCount = rawPredictions.filter((p) => String(p.status).toUpperCase() === 'STOPPED').length;
  const activePredictionsCount = rawPredictions.filter((p) => {
    const st = String(p.status).toUpperCase();
    return (st === 'VALID' || st === 'ACTIVE') && new Date(p.expires_at).getTime() > nowMs;
  }).length;
  const blockedExpiredAttemptsCount = rawPredEvents.filter(
    (e) => String(e.event_type).toUpperCase() === 'EXPIRED_BLOCKED'
  ).length;

  return {
    generatedAt: new Date().toISOString(),
    totalUsers: Number(userCountRow?.c ?? 0),
    activeUsers: userMap.size,
    analysisSessionsCount: rawSessions.length,
    predictionsCount: rawPredictions.length,
    activePredictionsCount,
    expiredPredictionsCount,
    stoppedPredictionsCount,
    blockedExpiredAttemptsCount,
    activeRunsCount: rawRuns.filter((r) => String(r.status).toUpperCase() === 'RUNNING').length,
    stoppedRunsCount: rawRuns.filter((r) => String(r.status).toUpperCase() === 'STOPPED').length,
    completedRunsCount: rawRuns.filter((r) => String(r.status).toUpperCase() === 'COMPLETED').length,
    demo: demoSummary,
    real: realSummary,
    perUserBreakdown,
    perInstrumentBreakdown,
    recentPredictionEvents: rawPredEvents.slice(0, 25),
    recentStakeProgressions: rawProgressions.slice(0, 25),
  };
}

router.get('/admin/analytics/quantum', requireDb, requireAdmin, requirePermission('reports.view'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const params: unknown[] = [];
  const scopeWhere = buildScopedClientCondition(ctx, 'u', params);
  const analytics = await buildAdminQuantumAnalytics(scopeWhere, params);
  res.json(analytics);
});

// =========================================================================
// PERMANENT BULK DELETE ENDPOINTS ACROSS ALL ADMIN CRUD TABLES
// Frees database storage immediately with strict RBAC & parameterized SQL
// =========================================================================

function parseBulkIntIds(raw: unknown, max = 500): number[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<number>();
  for (const item of raw) {
    const n = parsePositiveIntId(item);
    if (n) out.add(n);
    if (out.size >= max) break;
  }
  return Array.from(out);
}

router.post('/admin/users/bulk-delete', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  if (!checkReauthHeader(req, res)) return;
  const rawIds = parseBulkIntIds(req.body?.ids, 200).filter((id) => id !== req.user!.id);
  if (rawIds.length === 0) {
    res.status(400).json({ error: 'Select at least one valid user account (cannot delete your own signed-in account).' });
    return;
  }

  const allowedIds: number[] = [];
  for (const id of rawIds) {
    const prev = await queryOne<{ role: string }>('SELECT role FROM users WHERE id = $1', [id]);
    if (!prev) continue;
    const role = String(prev.role || '').toLowerCase();
    if (role === 'owner') continue;
    if (!ctx.isSuperAdmin && role === 'admin') continue;
    if (!(await authorizeUserOrCreator(req, res, 'users.delete', id, 'bulk_delete_user'))) return;
    allowedIds.push(id);
  }

  if (allowedIds.length === 0) {
    res.status(400).json({ error: 'No eligible user accounts available to delete.' });
    return;
  }

  for (const id of allowedIds) {
    await stopAllBotSessionsForUser(id).catch(() => {});
  }

  const deletedCount = await withTransaction(async (client) => {
    for (const id of allowedIds) {
      await revokeAllSessionsForAdmin(id, req.user!.id, 'account_bulk_deleted', client);
    }
    await client.query(
      'UPDATE admin_devices SET is_active = FALSE, revoked_at = NOW() WHERE admin_user_id = ANY($1::int[]) AND is_active = TRUE',
      [allowedIds]
    );
    await client.query(
      'UPDATE client_admin_assignments SET is_active = FALSE, revoked_at = NOW() WHERE admin_user_id = ANY($1::int[]) AND is_active = TRUE',
      [allowedIds]
    );
    await client.query('UPDATE users SET assigned_admin_id = NULL WHERE assigned_admin_id = ANY($1::int[])', [allowedIds]);
    await client.query('UPDATE users SET created_by_admin_id = NULL WHERE created_by_admin_id = ANY($1::int[])', [allowedIds]);
    await client.query('UPDATE registered_devices SET owner_admin_id = NULL WHERE owner_admin_id = ANY($1::int[])', [allowedIds]);
    await client.query('UPDATE registered_devices SET registered_by_admin_id = NULL WHERE registered_by_admin_id = ANY($1::int[])', [allowedIds]);
    const del = await client.query<{ id: number }>(
      'DELETE FROM users WHERE id = ANY($1::int[]) RETURNING id',
      [allowedIds]
    );
    return del.rows.length;
  });

  for (const id of allowedIds) invalidateAuthUserCache(id);
  invalidateAdminSecurityCaches();
  await logAdminAction(
    req.user!.id,
    'bulk_delete_users',
    'users',
    String(deletedCount),
    { requested: rawIds.length, deletedCount },
    { ipAddress: reqIp(req), actionResult: 'success', actorRole: ctx.adminRoleSlug }
  ).catch(() => {});

  res.json({ ok: true, deletedCount });
});

router.post('/admin/connected-accounts/bulk-delete', requireDb, requireAdmin, requirePermission('clients.manage'), async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const ids = parseBulkIntIds(req.body?.ids, 300);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Select at least one connected account to delete.' });
    return;
  }

  const rows = await query<{ id: number; user_id: number }>(
    'SELECT id, user_id FROM connected_accounts WHERE id = ANY($1::int[])',
    [ids]
  );
  const allowedIds: number[] = [];
  for (const r of rows) {
    if (ctx.isSuperAdmin || (await assertAdminCanAccessClient(req, res, r.user_id, 'bulk_delete_connected_account'))) {
      allowedIds.push(r.id);
    } else {
      return;
    }
  }
  if (allowedIds.length === 0) {
    res.json({ ok: true, deletedCount: 0 });
    return;
  }
  const deleted = await query<{ id: number }>(
    'DELETE FROM connected_accounts WHERE id = ANY($1::int[]) RETURNING id',
    [allowedIds]
  );
  await logAdminAction(req.user!.id, 'bulk_delete_connected_accounts', 'connected_accounts', String(deleted.length), {
    deletedCount: deleted.length,
  }).catch(() => {});
  res.json({ ok: true, deletedCount: deleted.length });
});

router.post('/admin/strategies/bulk-delete', requireDb, requireAdmin, requirePermission('strategies.manage'), async (req: AuthRequest, res) => {
  const ids = parseBulkIntIds(req.body?.ids, 300);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Select at least one strategy to delete.' });
    return;
  }
  const deleted = await query<{ id: number }>(
    'DELETE FROM bot_strategies WHERE id = ANY($1::int[]) RETURNING id',
    [ids]
  );
  invalidateBotStrategiesCache();
  await logAdminAction(req.user!.id, 'bulk_delete_strategies', 'bot_strategies', String(deleted.length), {
    deletedCount: deleted.length,
  }).catch(() => {});
  res.json({ ok: true, deletedCount: deleted.length });
});

router.post('/admin/orders/bulk-delete', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ids = parseBulkIntIds(req.body?.ids, 500);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Select at least one order to delete.' });
    return;
  }
  const deleted = await query<{ id: number }>(
    'DELETE FROM virtual_orders WHERE id = ANY($1::int[]) RETURNING id',
    [ids]
  );
  await logAdminAction(req.user!.id, 'bulk_delete_orders', 'virtual_orders', String(deleted.length), {
    deletedCount: deleted.length,
  }).catch(() => {});
  res.json({ ok: true, deletedCount: deleted.length });
});

router.post('/admin/cashier/bulk-delete', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ids = parseBulkIntIds(req.body?.ids, 500);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Select at least one cashier record to delete.' });
    return;
  }
  const deleted = await query<{ id: number }>(
    'DELETE FROM cashier_transactions WHERE id = ANY($1::int[]) RETURNING id',
    [ids]
  );
  await logAdminAction(req.user!.id, 'bulk_delete_cashier_transactions', 'cashier_transactions', String(deleted.length), {
    deletedCount: deleted.length,
  }).catch(() => {});
  res.json({ ok: true, deletedCount: deleted.length });
});

router.post('/admin/announcements/bulk-delete', requireDb, requireAdmin, requirePermission('settings.manage'), async (req: AuthRequest, res) => {
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const idSet = new Set<string>(
    rawIds
      .map((x: unknown) => String(x || '').trim())
      .filter((s: string) => s.length > 0 && s.length <= 120)
      .slice(0, 200)
  );
  if (idSet.size === 0) {
    res.status(400).json({ error: 'Select at least one announcement to delete.' });
    return;
  }
  const current = await getSetting<{ items: any[] }>('announcements', { items: [] });
  const before = (current.items || []).length;
  const remaining = (current.items || []).filter((a) => !idSet.has(String(a?.id || '')));
  await setSetting('announcements', { items: remaining });
  const deletedCount = before - remaining.length;
  await logAdminAction(req.user!.id, 'bulk_delete_announcements', 'application_settings', String(deletedCount), {
    deletedCount,
  }).catch(() => {});
  res.json({ ok: true, deletedCount, announcements: remaining });
});

router.post('/admin/logs/bulk-delete', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const logType = String(req.body?.type || '').toLowerCase();
  const ids = parseBulkIntIds(req.body?.ids, 500);
  if (ids.length === 0 || (logType !== 'audit' && logType !== 'email')) {
    res.status(400).json({ error: 'Provide type ("audit" or "email") and at least one log ID.' });
    return;
  }
  const deleted =
    logType === 'email'
      ? await query<{ id: number }>('DELETE FROM email_logs WHERE id = ANY($1::int[]) RETURNING id', [ids])
      : await query<{ id: number }>('DELETE FROM administrator_audit_logs WHERE id = ANY($1::int[]) RETURNING id', [ids]);
  res.json({ ok: true, deletedCount: deleted.length });
});

router.post('/admin/devices/bulk-delete', requireDb, requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const ctx = getAdminRequestContext(req)!;
  const ids = parseBulkIntIds(req.body?.ids, 200);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Select at least one device to delete.' });
    return;
  }
  const deletedCount = await withTransaction(async (client) => {
    const allowed = await client.query<{ id: number }>(
      "SELECT id FROM registered_devices WHERE id = ANY($1::int[]) AND device_uid NOT LIKE 'QTM-%'",
      [ids]
    );
    const allowedIds = allowed.rows.map((r) => r.id);
    if (allowedIds.length === 0) return 0;
    for (const devId of allowedIds) {
      await revokeSessionsForDevice(devId, ctx.userId, 'device_bulk_deleted', undefined, client);
    }
    const del = await client.query<{ id: number }>(
      "DELETE FROM registered_devices WHERE id = ANY($1::int[]) AND device_uid NOT LIKE 'QTM-%' RETURNING id",
      [allowedIds]
    );
    return del.rows.length;
  });
  invalidateAllDeviceCaches();
  await logAdminAction(ctx.userId, 'bulk_delete_devices', 'registered_devices', String(deletedCount), {
    deletedCount,
  }).catch(() => {});
  res.json({ ok: true, deletedCount });
});

export default router;
