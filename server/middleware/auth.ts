import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config, isAiStudioPreviewHost, parseSingleHostname, resolveValidatedRequestHost } from '../config.ts';
import { queryOne, logAdminAction } from '../db.ts';
import {
  type AdminContext,
  type VerifiedDeviceRecord,
  loadAdminSecurityProfile,
  loadQuantumSecurityProfile,
  resolveVerifiedDevice,
  verifyActiveAdminSession,
  verifyActiveQuantumSession,
  getSessionRevokedBeforeEpoch,
  invalidateAdminSecurityCaches,
  invalidateQuantumSecurityCaches,
  logDeviceActivity,
} from '../rbac-device.ts';

export interface AuthUserPayload {
  id: number;
  email: string;
  role: string;
  jti?: string;
  scope?: string;
  iat?: number;
  exp?: number;
}

export interface QuantumSessionContext {
  userId: number;
  email: string;
  fullName: string;
  role: string;
  isSuperAdmin: boolean;
  device: VerifiedDeviceRecord | null;
  sessionJti: string;
  expiresAt: string | null;
}

export interface AuthRequest extends Request {
  user?: AuthUserPayload;
  authViaUserCookie?: boolean;
  adminCtx?: AdminContext;
  quantumCtx?: QuantumSessionContext;
}

export const ADMIN_SESSION_COOKIE = 'td_admin_session';
export const USER_SESSION_COOKIE = 'td_user_session';
export const QUANTUM_SESSION_COOKIE = 'td_quantum_session';
export const MT5_SESSION_COOKIE = 'td_mt5_session';
export const TERMINAL_SESSION_COOKIE = 'td_terminal_session';

export function resolveSharedCookieDomain(req?: Request): string | undefined {
  if (!req || !isSecureTransport(req)) return undefined;
  const validated = resolveValidatedRequestHost(req);
  if (!validated.valid || !validated.host) return undefined;
  const h = validated.host.toLowerCase();
  if (h === 'dqianalyser.site' || h.endsWith('.dqianalyser.site')) {
    return '.dqianalyser.site';
  }
  return undefined;
}

export function parseCookies(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export const JWT_CLOCK_TOLERANCE_SECONDS = 30;
export const USER_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const USER_SESSION_RENEW_THRESHOLD_SECONDS = 3.5 * 24 * 60 * 60;

export function isSecureTransport(req?: Request): boolean {
  if (config.nodeEnv === 'production') return true;
  if (!req) return false;
  if (req.secure) return true;
  const xfProto = String(req.get('x-forwarded-proto') || '').toLowerCase();
  return xfProto.includes('https');
}

export function usesPartitionedCrossSiteCookie(req?: Request): boolean {
  if (!req || !isSecureTransport(req)) return false;
  const validated = resolveValidatedRequestHost(req);
  return Boolean(validated.valid && validated.host && isAiStudioPreviewHost(validated.host));
}

function buildSessionCookieOptions(req: Request | undefined, maxAge: number, shareSubdomains = false) {
  const secure = isSecureTransport(req);
  const partitionedCrossSite = secure && usesPartitionedCrossSiteCookie(req);
  const domain = shareSubdomains && !partitionedCrossSite ? resolveSharedCookieDomain(req) : undefined;
  return {
    httpOnly: true,
    sameSite: partitionedCrossSite ? ('none' as const) : ('lax' as const),
    secure,
    ...(partitionedCrossSite ? { partitioned: true } : {}),
    ...(domain ? { domain } : {}),
    path: '/',
    maxAge,
  };
}

export function getAdminCookieOptions(req?: Request) {
  return buildSessionCookieOptions(req, 12 * 60 * 60 * 1000); // 12 hours
}

export function getUserCookieOptions(req?: Request) {
  return buildSessionCookieOptions(req, USER_SESSION_MAX_AGE_MS, true); // 7 days (shared on *.dqianalyser.site)
}

export function getQuantumCookieOptions(req?: Request) {
  return buildSessionCookieOptions(req, 12 * 60 * 60 * 1000); // 12 hours (matches admin session lifetime)
}

export function getMt5CookieOptions(req?: Request) {
  return buildSessionCookieOptions(req, 24 * 60 * 60 * 1000, true); // 24 hours
}

export function getTerminalCookieOptions(req?: Request) {
  return buildSessionCookieOptions(req, USER_SESSION_MAX_AGE_MS, true); // 7 days (shared on *.dqianalyser.site)
}

export function clearSessionCookieVariants(res: Response, cookieName: string, req?: Request): void {
  const secure = isSecureTransport(req);
  res.clearCookie(cookieName, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
  });
  const domain = resolveSharedCookieDomain(req);
  if (domain) {
    res.clearCookie(cookieName, {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      domain,
      path: '/',
    });
  }
  if (secure) {
    // Also clear any legacy SameSite=None; Partitioned cookie emitted prior to first-party cookie fix
    res.clearCookie(cookieName, {
      httpOnly: true,
      sameSite: 'none',
      secure: true,
      partitioned: true,
      path: '/',
    });
  }
}

export function shouldRenewSessionToken(
  decoded?: AuthUserPayload | null,
  renewThresholdSeconds = USER_SESSION_RENEW_THRESHOLD_SECONDS
): boolean {
  if (!decoded || typeof decoded.exp !== 'number' || !Number.isFinite(decoded.exp)) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  const remainingSec = decoded.exp - nowSec;
  return remainingSec > -JWT_CLOCK_TOLERANCE_SECONDS && remainingSec < renewThresholdSeconds;
}

export function signUserToken(user: { id: number; email: string; role: string }, expiresIn: '7d' | '12h' = '7d'): string {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role },
    config.jwtSecret,
    { expiresIn }
  );
}

export function signAdminSessionToken(
  user: { id: number; email: string; role: string; jti: string },
  expiresIn: '12h' = '12h'
): string {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, jti: user.jti },
    config.jwtSecret,
    { expiresIn }
  );
}

export function signQuantumSessionToken(
  user: { id: number; email: string; role: string; jti: string; deviceId: number | null },
  expiresIn: '12h' = '12h'
): string {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, jti: user.jti, scope: 'quantum', deviceId: user.deviceId },
    config.jwtSecret,
    { expiresIn }
  );
}

export function signMt5SessionToken(
  params: { id: number; email: string; role: string; jti: string; accountRef: string },
  expiresIn: '24h' = '24h'
): string {
  return jwt.sign(
    { id: params.id, email: params.email, role: params.role, jti: params.jti, scope: 'mt5_terminal', accountRef: params.accountRef },
    config.jwtSecret,
    { expiresIn }
  );
}

export function verifyJwtToken(token: string): AuthUserPayload | null {
  try {
    return jwt.verify(token, config.jwtSecret, { clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS }) as AuthUserPayload;
  } catch {
    return null;
  }
}

export function signAdminReauthToken(adminId: number): string {
  return jwt.sign(
    { id: adminId, scope: 'admin_reauth' },
    config.jwtSecret,
    { expiresIn: '10m' }
  );
}

export function verifyAdminReauthToken(token: string | undefined, expectedAdminId: number): boolean {
  if (!token) return false;
  try {
    const decoded = jwt.verify(token, config.jwtSecret) as { id: number; scope?: string };
    return decoded.scope === 'admin_reauth' && decoded.id === expectedAdminId;
  } catch {
    return false;
  }
}

export function extractRawToken(
  req: Request,
  allowAdminCookie = false,
  allowUserCookie = true
): { token: string; viaCookie: boolean } {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    const t = header.slice(7).trim();
    if (t) return { token: t, viaCookie: false };
  }
  const cookies = parseCookies(req.headers.cookie);
  if (allowAdminCookie && cookies[ADMIN_SESSION_COOKIE]) {
    return { token: cookies[ADMIN_SESSION_COOKIE], viaCookie: true };
  }
  if (allowUserCookie && cookies[USER_SESSION_COOKIE]) {
    return { token: cookies[USER_SESSION_COOKIE], viaCookie: true };
  }
  return { token: '', viaCookie: false };
}

export function passesCsrfOriginCheck(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return true;

  const validated = resolveValidatedRequestHost(req);
  const expectedHostname = validated.valid && validated.host ? parseSingleHostname(validated.host) : null;
  if (!expectedHostname) return false;

  const origin = String(req.get('origin') || '').trim();
  if (origin) {
    try {
      const originHostname = parseSingleHostname(new URL(origin).hostname);
      return Boolean(originHostname && originHostname === expectedHostname);
    } catch {
      return false;
    }
  }

  const referer = String(req.get('referer') || '').trim();
  if (referer) {
    try {
      const refererHostname = parseSingleHostname(new URL(referer).hostname);
      return Boolean(refererHostname && refererHostname === expectedHostname);
    } catch {
      return false;
    }
  }

  const secFetchSite = String(req.get('sec-fetch-site') || '').trim().toLowerCase();
  if (secFetchSite === 'same-origin') {
    return true;
  }

  return false;
}

interface CachedAuthUser {
  id: number;
  email: string;
  role: string;
  status: string;
  locked_until: string | null;
  access_tradederiv: boolean;
  access_quantum: boolean;
  access_metat5: boolean;
  user_origin: string;
  cachedAt: number;
}

const AUTH_CACHE_TTL_MS = 30_000;
const authUserCache = new Map<number, CachedAuthUser>();

export function invalidateAuthUserCache(userId?: number): void {
  if (userId !== undefined) {
    authUserCache.delete(userId);
    invalidateAdminSecurityCaches({ adminUserId: userId });
    invalidateQuantumSecurityCaches({ userId });
  } else {
    authUserCache.clear();
    invalidateAdminSecurityCaches();
    invalidateQuantumSecurityCaches();
  }
}

async function getAuthUserRecord(userId: number): Promise<CachedAuthUser | null> {
  const cached = authUserCache.get(userId);
  if (cached && Date.now() - cached.cachedAt < AUTH_CACHE_TTL_MS) {
    return cached;
  }
  const dbUser = await queryOne<{
    id: number;
    email: string;
    role: string;
    status: string;
    locked_until: string | null;
    access_tradederiv: boolean;
    access_quantum: boolean;
    access_metat5: boolean;
    user_origin: string;
  }>(
    `SELECT id, email, role, status, locked_until,
            COALESCE(access_tradederiv, TRUE) AS access_tradederiv,
            COALESCE(access_quantum, TRUE) AS access_quantum,
            COALESCE(access_metat5, TRUE) AS access_metat5,
            COALESCE(NULLIF(user_origin, ''), 'tradederiv') AS user_origin
     FROM users WHERE id = $1`,
    [userId]
  );
  if (!dbUser) {
    authUserCache.delete(userId);
    return null;
  }
  const entry: CachedAuthUser = { ...dbUser, cachedAt: Date.now() };
  if (authUserCache.size > 1000) {
    authUserCache.clear();
  }
  authUserCache.set(userId, entry);
  return entry;
}

export function setStrictNoCacheHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');
}

export async function validateQuantumSessionForRequest(req: Request): Promise<{
  ok: boolean;
  status: number;
  code: string;
  error: string;
  ctx?: QuantumSessionContext;
}> {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[QUANTUM_SESSION_COOKIE] || '';
  if (!rawToken) {
    return { ok: false, status: 401, code: 'QUANTUM_AUTH_REQUIRED', error: 'Quantum Analyser authentication required' };
  }

  if (!passesCsrfOriginCheck(req)) {
    return {
      ok: false,
      status: 403,
      code: 'CSRF_ORIGIN_MISMATCH',
      error: 'Cross-site request validation failed for Quantum session',
    };
  }

  let decoded: AuthUserPayload;
  try {
    decoded = jwt.verify(rawToken, config.jwtSecret, { clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS }) as AuthUserPayload;
  } catch {
    return { ok: false, status: 401, code: 'SESSION_INVALID', error: 'Invalid or expired Quantum session token' };
  }

  if (decoded.scope !== 'quantum' || !decoded.jti) {
    return { ok: false, status: 401, code: 'SESSION_INVALID', error: 'Invalid Quantum session scope' };
  }

  const revokedBefore = await getSessionRevokedBeforeEpoch();
  if (revokedBefore > 0 && Number(decoded.iat || 0) < revokedBefore) {
    return {
      ok: false,
      status: 401,
      code: 'SESSION_REVOKED',
      error: 'Your session has been revoked for security. Please sign in again.',
    };
  }

  const profile = await loadQuantumSecurityProfile(decoded.id);
  if (!profile) {
    return { ok: false, status: 401, code: 'ACCOUNT_NOT_FOUND', error: 'Account unavailable' };
  }
  if (profile.status !== 'active') {
    return { ok: false, status: 403, code: 'ACCOUNT_INACTIVE', error: `Account is ${profile.status}` };
  }
  if (profile.lockedUntil && new Date(profile.lockedUntil).getTime() > Date.now()) {
    return { ok: false, status: 403, code: 'ACCOUNT_LOCKED', error: 'Account is temporarily locked by security controls' };
  }
  if (!profile.isSuperAdmin && profile.accessQuantum === false) {
    return {
      ok: false,
      status: 403,
      code: 'QUANTUM_ACCESS_DISABLED',
      error: 'Quantum Analyser access has been disabled for this account.',
    };
  }

  const sessionCheck = await verifyActiveQuantumSession(decoded.jti, profile.userId);
  if (!sessionCheck.ok) {
    return {
      ok: false,
      status: 401,
      code: 'SESSION_REVOKED',
      error: 'Quantum session revoked or expired. Please sign in again.',
    };
  }

  const devCheck = await resolveVerifiedDevice(req);

  if (
    !profile.isSuperAdmin &&
    sessionCheck.deviceId !== null &&
    devCheck.ok &&
    devCheck.device &&
    sessionCheck.deviceId !== devCheck.device.id
  ) {
    return {
      ok: false,
      status: 403,
      code: 'DEVICE_SESSION_MISMATCH',
      error: 'Quantum session does not match the verified device credential.',
    };
  }

  return {
    ok: true,
    status: 200,
    code: 'OK',
    error: '',
    ctx: {
      userId: profile.userId,
      email: profile.email,
      fullName: profile.fullName,
      role: profile.role,
      isSuperAdmin: profile.isSuperAdmin,
      device: devCheck.ok && devCheck.device ? devCheck.device : null,
      sessionJti: decoded.jti,
      expiresAt: sessionCheck.expiresAt,
    },
  };
}

export async function requireQuantumAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  setStrictNoCacheHeaders(res);
  const check = await validateQuantumSessionForRequest(req);
  if (!check.ok || !check.ctx) {
    res.status(check.status).json({ error: check.error, code: check.code });
    return;
  }
  req.user = {
    id: check.ctx.userId,
    email: check.ctx.email,
    role: check.ctx.role,
    jti: check.ctx.sessionJti,
    scope: 'quantum',
  };
  req.quantumCtx = check.ctx;
  next();
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  // On isolated Quantum host (dqianalyser.site), strictly require device-bound Quantum session cookie
  if (Boolean(res.locals?.isQuantumHost)) {
    await requireQuantumAuth(req, res, next);
    return;
  }

  const { token: rawToken, viaCookie } = extractRawToken(req, false, true);

  if (!rawToken) {
    // Allow main-site routes (e.g. /quantum standalone) authenticated with a valid Quantum session
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[QUANTUM_SESSION_COOKIE]) {
      await requireQuantumAuth(req, res, next);
      return;
    }
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  if (viaCookie && !passesCsrfOriginCheck(req)) {
    res.status(403).json({ error: 'Cross-site request validation failed for session' });
    return;
  }

  try {
    const decoded = jwt.verify(rawToken, config.jwtSecret, {
      clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS,
    }) as AuthUserPayload;
    const revokedBefore = await getSessionRevokedBeforeEpoch();
    if (revokedBefore > 0 && Number(decoded.iat || 0) < revokedBefore) {
      res.status(401).json({
        error: 'Session revoked for security upgrade. Please sign in again.',
        code: 'SESSION_REVOKED',
      });
      return;
    }

    const dbUser = await getAuthUserRecord(decoded.id);

    if (!dbUser) {
      res.status(401).json({ error: 'User account not found' });
      return;
    }
    if (dbUser.status === 'suspended' || dbUser.status === 'closed' || dbUser.status === 'deactivated') {
      res.status(403).json({ error: `Account is ${dbUser.status}` });
      return;
    }
    if (dbUser.locked_until && new Date(dbUser.locked_until).getTime() > Date.now()) {
      res.status(403).json({ error: 'Account is temporarily locked by security controls' });
      return;
    }

    if (String(dbUser.role || '').toLowerCase() !== 'owner') {
      const reqPath = `${req.baseUrl || ''}${req.path || ''}`.toLowerCase();
      if (reqPath.startsWith('/api/quantum/') || reqPath.startsWith('/quantum/')) {
        if (dbUser.access_quantum === false) {
          res.status(403).json({
            error: 'Quantum Analyser access has been disabled for this account.',
            code: 'QUANTUM_ACCESS_DISABLED',
          });
          return;
        }
      } else if (
        reqPath.startsWith('/api/terminal/') ||
        reqPath.startsWith('/terminal/') ||
        reqPath.startsWith('/api/integrations/metat5/sso/') ||
        reqPath.startsWith('/integrations/metat5/sso/')
      ) {
        if (dbUser.access_metat5 === false) {
          res.status(403).json({
            error: 'METAT5 terminal access has been disabled for this account.',
            code: 'METAT5_ACCESS_DISABLED',
          });
          return;
        }
      } else if (reqPath !== '/api/auth/logout' && reqPath !== '/auth/logout') {
        if (dbUser.access_tradederiv === false) {
          res.status(403).json({
            error: 'Main TradeDeriv access has been disabled for this account.',
            code: 'TRADEDERIV_ACCESS_DISABLED',
          });
          return;
        }
      }
    }

    req.user = {
      id: dbUser.id,
      email: dbUser.email,
      role: dbUser.role,
      iat: decoded.iat,
      exp: decoded.exp,
    };
    req.authViaUserCookie = viaCookie;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired session token' });
  }
}

export async function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const { token: rawToken, viaCookie } = extractRawToken(req, true);

  if (!rawToken) {
    res.status(401).json({ error: 'Admin authentication required' });
    return;
  }

  if (viaCookie && !passesCsrfOriginCheck(req)) {
    res.status(403).json({ error: 'Cross-site request validation failed for admin session' });
    return;
  }

  try {
    const decoded = jwt.verify(rawToken, config.jwtSecret, {
      clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS,
    }) as AuthUserPayload;
    const revokedBefore = await getSessionRevokedBeforeEpoch();
    if (revokedBefore > 0 && Number(decoded.iat || 0) < revokedBefore) {
      res.status(401).json({
        error: 'Administrator session revoked for security upgrade. Please sign in again.',
        code: 'SESSION_REVOKED',
      });
      return;
    }
    const profile = await loadAdminSecurityProfile(decoded.id);

    if (!profile) {
      res.status(401).json({ error: 'Admin account unavailable' });
      return;
    }
    if (profile.status !== 'active') {
      res.status(403).json({
        error: `Administrator account is ${profile.status}`,
        code: 'ADMIN_INACTIVE',
      });
      return;
    }
    if (profile.lockedUntil && new Date(profile.lockedUntil).getTime() > Date.now()) {
      res.status(403).json({ error: 'Admin account is temporarily locked' });
      return;
    }
    if (!['admin', 'owner'].includes(profile.role)) {
      res.status(403).json({ error: 'Owner or administrator privileges required' });
      return;
    }

    // Verify trackable session JTI (supports immediate session revocation)
    const sessionCheck = await verifyActiveAdminSession(decoded.jti, profile.userId);
    if (!sessionCheck.ok) {
      res.status(401).json({
        error: 'Administrator session revoked or expired. Please sign in again.',
        code: 'SESSION_REVOKED',
      });
      return;
    }

    const devCheck = await resolveVerifiedDevice(req);
    const reqIp = String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim();

    if (!profile.isSuperAdmin) {
      // Delegated administrators MUST present a valid, verified, active assigned device credential
      if (!devCheck.ok || !devCheck.device) {
        logDeviceActivity({
          deviceId: devCheck.device?.id ?? null,
          adminUserId: profile.userId,
          eventType: 'blocked_unverified_device_request',
          ipAddress: reqIp,
          userAgent: String(req.headers['user-agent'] || ''),
          details: { reason: devCheck.reason, path: req.originalUrl },
        }).catch(() => {});
        logAdminAction(
          profile.userId,
          'blocked_unverified_device_request',
          'registered_devices',
          devCheck.device ? String(devCheck.device.id) : 'none',
          { reason: devCheck.reason, path: req.originalUrl },
          { ipAddress: reqIp, actionResult: 'denied', sessionJti: decoded.jti || '', actorRole: profile.adminRoleSlug }
        ).catch(() => {});
        res.status(403).json({
          error: 'Unauthorized or revoked device. Delegated administrators must access from a verified assigned device.',
          code: 'DEVICE_UNAUTHORIZED',
          reason: devCheck.reason,
        });
        return;
      }

      if (!profile.assignedDeviceIds.includes(devCheck.device.id)) {
        logDeviceActivity({
          deviceId: devCheck.device.id,
          adminUserId: profile.userId,
          eventType: 'blocked_unassigned_device_request',
          ipAddress: reqIp,
          userAgent: String(req.headers['user-agent'] || ''),
          details: { path: req.originalUrl },
        }).catch(() => {});
        logAdminAction(
          profile.userId,
          'blocked_unassigned_device_request',
          'registered_devices',
          String(devCheck.device.id),
          { deviceUid: devCheck.device.device_uid, path: req.originalUrl },
          { ipAddress: reqIp, actionResult: 'denied', deviceId: devCheck.device.id, sessionJti: decoded.jti || '', actorRole: profile.adminRoleSlug }
        ).catch(() => {});
        res.status(403).json({
          error: 'This device is not assigned to your administrator account.',
          code: 'DEVICE_NOT_ASSIGNED',
        });
        return;
      }

      if (sessionCheck.deviceId !== null && sessionCheck.deviceId !== devCheck.device.id) {
        res.status(403).json({
          error: 'Session token does not match the verified device credential.',
          code: 'DEVICE_SESSION_MISMATCH',
        });
        return;
      }
    }

    req.user = {
      id: profile.userId,
      email: profile.email,
      role: profile.role,
      jti: decoded.jti,
    };
    req.adminCtx = {
      userId: profile.userId,
      email: profile.email,
      fullName: profile.fullName,
      role: profile.role,
      isSuperAdmin: profile.isSuperAdmin,
      adminRoleId: profile.adminRoleId,
      adminRoleName: profile.adminRoleName,
      adminRoleSlug: profile.adminRoleSlug,
      permissions: profile.permissions,
      deviceId: devCheck.ok && devCheck.device ? devCheck.device.id : null,
      deviceUid: devCheck.ok && devCheck.device ? devCheck.device.device_uid : null,
      deviceName: devCheck.ok && devCheck.device ? devCheck.device.device_name : null,
      assignedDeviceIds: profile.assignedDeviceIds,
      sessionJti: decoded.jti || '',
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired admin session' });
  }
}
