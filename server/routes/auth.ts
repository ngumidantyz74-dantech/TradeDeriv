import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Router } from 'express';
import { query, queryOne, execute, requireDb, requireCoreDb, addNotification, logSecurityEvent, getSetting, classifyDatabaseError, formatDatabaseErrorSummary } from '../db.ts';
import { config } from '../config.ts';
import { randomId, decryptToken } from '../crypto.ts';
import { hashPasswordArgon2id, verifyPasswordHash } from '../password-hash.ts';
import {
  requireAuth,
  signUserToken,
  invalidateAuthUserCache,
  USER_SESSION_COOKIE,
  USER_SESSION_MAX_AGE_MS,
  getUserCookieOptions,
  clearSessionCookieVariants,
  shouldRenewSessionToken,
  type AuthRequest,
} from '../middleware/auth.ts';
import { sendTransactionalEmail } from '../email-service.ts';
import { buildDerivDarkEmailHtml } from '../deriv-email-template.ts';
import { sendSuspendedPaymentDemandEmail, sendUnregisteredJoinEmail } from '../billing-email.ts';
import { derivWs } from '../deriv-client.ts';
import { bindClientToVerifiedRequestDevice } from '../rbac-device.ts';
import { generateUniqueUserClientIds, generateUniqueAccountId } from '../client-ids.ts';
import { EMAIL_RE, parsePositiveIntId, sha256Hex } from '../validation.ts';
import { listConnectedAccountsWithMetaT5 } from '../metat5/service.ts';

const router = Router();

function hashEmailOtp(email: string, code: string, purpose: string): string {
  return crypto
    .createHmac('sha256', config.jwtSecret)
    .update(`${email.trim().toLowerCase()}:${purpose}:${code.trim()}`)
    .digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeEmailHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

const USER_PUBLIC_COLS = `id, email, full_name, phone, country, role, status, COALESCE(trading_suspended, FALSE) as trading_suspended, COALESCE(access_tradederiv, TRUE) as access_tradederiv, COALESCE(access_quantum, TRUE) as access_quantum, COALESCE(access_metat5, TRUE) as access_metat5, COALESCE(NULLIF(user_origin, ''), 'tradederiv') as user_origin, COALESCE(subscription_fee_paid, 0) as subscription_fee_paid, locked_until, email_verified, COALESCE(NULLIF(poi_status, ''), 'verified') as poi_status, COALESCE(NULLIF(poa_status, ''), 'verified') as poa_status, COALESCE(NULLIF(profile_verification_status, ''), 'verified') as profile_verification_status, COALESCE(NULLIF(ownership_verification_status, ''), 'verified') as ownership_verification_status, preferred_currency, preferred_language, display_theme, virtual_workspace_balance, real_wallets_json, demo_wallets_json, exchange_balances_json, real_exchange_balances_json, deriv_nickname, deriv_client_id, demo_client_id, last_login_at, updated_at, created_at`;
const USER_AUTH_COLS = `${USER_PUBLIC_COLS}, password_hash`;

function parseWalletJson<T>(raw: string | null | undefined, fallback: T): T {
  try {
    return { ...fallback, ...(JSON.parse(raw || '{}') || {}) };
  } catch {
    return { ...fallback };
  }
}

export function formatPublicUser(u: any) {
  return {
    id: u.id,
    email: u.email,
    full_name: u.full_name,
    phone: u.phone || '',
    country: u.country || 'Kenya',
    role: u.role,
    status: u.status,
    trading_suspended: Boolean(u.trading_suspended),
    access_tradederiv: u.role === 'owner' ? true : u.access_tradederiv !== false,
    access_quantum: u.role === 'owner' ? true : u.access_quantum !== false,
    access_metat5: u.role === 'owner' ? true : u.access_metat5 !== false,
    user_origin: String(u.user_origin || 'tradederiv'),
    email_verified: Boolean(u.email_verified),
    poi_status: String(u.poi_status || 'verified').toLowerCase(),
    poa_status: String(u.poa_status || 'verified').toLowerCase(),
    profile_verification_status: String(u.profile_verification_status || 'verified').toLowerCase(),
    ownership_verification_status: String(u.ownership_verification_status || 'verified').toLowerCase(),
    preferred_currency: u.preferred_currency || 'USD',
    preferred_language: u.preferred_language || 'EN',
    display_theme: u.display_theme || 'light',
    virtual_workspace_balance: Number(u.virtual_workspace_balance ?? 10000),
    real_wallets: parseWalletJson(u.real_wallets_json, {
      main_usd: 0,
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
      db_locked: false,
    }),
    demo_wallets: parseWalletJson(u.demo_wallets_json, {
      main_usd: Number(u.virtual_workspace_balance ?? 10000),
      options: 0,
      mt5_standard: 0,
      mt5_gold: 0,
      exchange_usdt: 0,
      db_locked: false,
    }),
    exchange_balances: parseWalletJson(u.exchange_balances_json, {
      USDT: 0,
      USDC: 0,
      BTC: 0,
      ETH: 0,
    }),
    real_exchange_balances: parseWalletJson(u.real_exchange_balances_json, {
      USDT: 0,
      USDC: 0,
      BTC: 0,
      ETH: 0,
    }),
    deriv_nickname: u.deriv_nickname || '',
    deriv_client_id: u.deriv_client_id || '',
    demo_client_id: u.demo_client_id || '',
    last_login_at: u.last_login_at || u.updated_at || u.created_at,
    created_at: u.created_at,
  };
}

async function getPrimaryTokenForUser(userId: number): Promise<string | null> {
  const row = await queryOne<{ encrypted_token: string; token_iv: string; token_auth_tag: string }>(
    'SELECT encrypted_token, token_iv, token_auth_tag FROM account_authorizations WHERE user_id = $1 AND revoked_at IS NULL ORDER BY id DESC LIMIT 1',
    [userId]
  );
  if (!row) return null;
  try {
    return decryptToken(row.encrypted_token, row.token_iv, row.token_auth_tag);
  } catch {
    return null;
  }
}

router.post('/auth/send-verification-code', requireCoreDb, async (req, res) => {
  try {
    const rawEmail = String(req.body?.email || '').trim().toLowerCase();
    const purpose = req.body?.purpose === 'password_reset' ? 'password_reset' : 'signup';

    if (!EMAIL_RE.test(rawEmail)) {
      res.status(400).json({ error: 'Enter a valid email address' });
      return;
    }

    if (purpose === 'signup') {
      const globalSettings = await getSetting<{ allowRegistration?: boolean }>('global', {});
      if (globalSettings.allowRegistration === false) {
        res.status(403).json({ error: 'New registrations are currently paused' });
        return;
      }
      const existing = await queryOne<{ id: number }>('SELECT id FROM users WHERE LOWER(TRIM(email)) = $1', [rawEmail]);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists. Please log in.' });
        return;
      }
    } else {
      const existing = await queryOne<{ id: number }>('SELECT id FROM users WHERE LOWER(TRIM(email)) = $1', [rawEmail]);
      if (!existing) {
        res.json({
          ok: true,
          message: 'If an account matches this email, a 6-digit verification code has been sent',
          expiresInSeconds: 600,
          cooldownSeconds: 60,
        });
        return;
      }
    }

    const recent = await queryOne<{ id: number; created_at: string }>(
      `SELECT id, created_at FROM email_verification_codes
       WHERE email = $1 AND purpose = $2
       ORDER BY created_at DESC LIMIT 1`,
      [rawEmail, purpose]
    );
    if (recent) {
      const elapsedSec = Math.floor((Date.now() - new Date(recent.created_at).getTime()) / 1000);
      if (elapsedSec < 45) {
        const waitSec = Math.max(1, 45 - elapsedSec);
        res.status(429).json({
          error: `Please wait ${waitSec}s before requesting a new code.`,
          retryAfterSeconds: waitSec,
        });
        return;
      }
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = hashEmailOtp(rawEmail, code, purpose);

    const inserted = await queryOne<{ id: number }>(
      `INSERT INTO email_verification_codes (email, code_hash, purpose, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '10 minutes')
       RETURNING id`,
      [rawEmail, codeHash, purpose]
    );

    const subject =
      purpose === 'password_reset'
        ? 'Your Deriv password reset verification code'
        : 'Verify your Deriv email address';
    const htmlContent = buildDerivDarkEmailHtml({
      title: subject,
      bodyHtml: `
        <h1 style="margin:6px 0 20px;font-size:22px;font-weight:700;text-align:center;color:#FFFFFF;">Your verification code is here</h1>
        <p style="margin:0 0 18px;font-size:14px;color:#D1D5DB;line-height:1.5;">
          Use this code to verify your identity to continue ${purpose === 'password_reset' ? 'resetting your password' : 'creating your account'} for <strong style="color:#FFFFFF;">${escapeEmailHtml(rawEmail)}</strong>:
        </p>
        <div style="background:#20232C;border-radius:10px;padding:18px;text-align:center;font-size:28px;font-weight:800;letter-spacing:6px;color:#FFFFFF;margin-bottom:20px;">
          ${code}
        </div>
        <p style="margin:0 0 6px;font-size:13px;color:#9CA3AF;">This code is valid for 10 minutes.</p>
        <p style="margin:0;font-size:13px;color:#9CA3AF;">For security purposes, never share it with anyone.</p>
      `,
    });

    const mailRes = await sendTransactionalEmail({
      to: rawEmail,
      toName: rawEmail.split('@')[0],
      template: purpose === 'password_reset' ? 'password_reset' : 'welcome_verification',
      subject,
      htmlContent,
    });

    if (!mailRes.delivered) {
      if (inserted?.id) {
        await execute('DELETE FROM email_verification_codes WHERE id = $1', [inserted.id]).catch(() => {});
      }
      if (mailRes.status === 'queued_local') {
        res.status(503).json({
          error: 'Email verification via Brevo is not configured on the server yet (BREVO_API_KEY required).',
          code: 'BREVO_NOT_CONFIGURED',
        });
        return;
      }
      res.status(502).json({
        error: 'Unable to send verification code via Brevo right now. Please check your email and try again.',
      });
      return;
    }

    res.json({
      ok: true,
      message: '6-digit verification code sent',
      expiresInSeconds: 600,
      cooldownSeconds: 60,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to send verification code' });
  }
});

router.post('/auth/verify-email-code', requireCoreDb, async (req, res) => {
  try {
    const rawEmail = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').replace(/\s+/g, '');
    const purpose = req.body?.purpose === 'password_reset' ? 'password_reset' : 'signup';

    if (!EMAIL_RE.test(rawEmail) || !/^\d{6}$/.test(code)) {
      res.status(400).json({ error: 'Enter a valid email address and 6-digit code' });
      return;
    }

    const row = await queryOne<{
      id: number;
      code_hash: string;
      attempts: number;
      expires_at: string;
      verified_at: string | null;
    }>(
      `SELECT id, code_hash, attempts, expires_at, verified_at
       FROM email_verification_codes
       WHERE email = $1 AND purpose = $2 AND verified_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
      [rawEmail, purpose]
    );

    if (!row || new Date(row.expires_at).getTime() <= Date.now()) {
      res.status(400).json({ error: 'Verification code has expired. Please request a new code.' });
      return;
    }

    if (row.attempts >= 5) {
      res.status(429).json({ error: 'Too many invalid attempts. Please request a new verification code.' });
      return;
    }

    const expectedHash = hashEmailOtp(rawEmail, code, purpose);
    if (!safeEqualHex(expectedHash, row.code_hash)) {
      await execute('UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = $1', [row.id]);
      res.status(400).json({ error: 'Invalid verification code. Please check your inbox and try again.' });
      return;
    }

    await execute('UPDATE email_verification_codes SET verified_at = NOW() WHERE id = $1', [row.id]);

    const verificationToken = jwt.sign(
      { type: 'email_otp_verified', email: rawEmail, purpose, codeId: row.id },
      config.jwtSecret,
      { expiresIn: '20m' }
    );

    res.json({ ok: true, verificationToken });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Code verification failed' });
  }
});

router.post('/auth/register', requireCoreDb, async (req, res) => {
  try {
    const globalSettings = await getSetting<{ allowRegistration?: boolean; defaultVirtualBalance?: number }>('global', {});
    if (globalSettings.allowRegistration === false) {
      res.status(403).json({ error: 'New registrations are currently paused' });
      return;
    }

    const { email, password, full_name, phone, country, referral_code, verificationToken } = req.body || {};
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }
    const cleanEmail = String(email).trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) {
      res.status(400).json({ error: 'Enter a valid email address' });
      return;
    }
    if (String(password).length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters' });
      return;
    }

    const existing = await queryOne('SELECT id FROM users WHERE LOWER(TRIM(email)) = $1', [cleanEmail]);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }

    let emailVerified = false;
    if (verificationToken) {
      try {
        const decoded = jwt.verify(String(verificationToken), config.jwtSecret) as {
          type?: string;
          email?: string;
          purpose?: string;
          codeId?: number;
        };
        if (decoded?.type !== 'email_otp_verified' || decoded?.email !== cleanEmail || decoded?.purpose !== 'signup') {
          res.status(400).json({ error: 'Invalid or mismatched email verification proof' });
          return;
        }
        const verifiedCode = await queryOne<{ id: number; verified_at: string | null }>(
          'SELECT id, verified_at FROM email_verification_codes WHERE id = $1 AND email = $2 AND verified_at IS NOT NULL',
          [Number(decoded.codeId || 0), cleanEmail]
        );
        if (!verifiedCode) {
          res.status(400).json({ error: 'Email verification code must be confirmed before creating an account' });
          return;
        }
        emailVerified = true;
      } catch {
        res.status(400).json({ error: 'Email verification session expired. Please verify your email again.' });
        return;
      }
    } else if (config.brevoApiKey) {
      res.status(400).json({ error: 'Please verify your email with the 6-digit code sent via Brevo first.' });
      return;
    }

    const passwordHash = await hashPasswordArgon2id(String(password));
    const verifyToken = emailVerified ? null : randomId(20);
    const verifyTokenHash = verifyToken ? sha256Hex(verifyToken) : null;
    const defaultBalance = Number(globalSettings.defaultVirtualBalance ?? 10000);
    const { realClientId, demoClientId } = await generateUniqueUserClientIds();
    const ownReferralCode = `DV${randomId(4).toUpperCase()}`;
    const cleanReferredBy = String(referral_code || '').trim().slice(0, 64);

    const initialDemoWallets = JSON.stringify({
      main_usd: defaultBalance,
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

    const newUser = await queryOne<any>(
      `INSERT INTO users (email, password_hash, full_name, phone, country, role, status, email_verified, email_verification_token, virtual_workspace_balance, real_wallets_json, demo_wallets_json, deriv_client_id, demo_client_id, referral_code, referred_by_code)
       VALUES ($1, $2, $3, $4, $5, 'user', 'active', $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING ${USER_PUBLIC_COLS}`,
      [
        cleanEmail,
        passwordHash,
        String(full_name || cleanEmail.split('@')[0]).trim().slice(0, 120),
        String(phone || '').trim().slice(0, 40),
        String(country || 'Kenya').trim().slice(0, 80),
        emailVerified,
        verifyTokenHash,
        defaultBalance,
        initialRealWallets,
        initialDemoWallets,
        realClientId,
        demoClientId,
        ownReferralCode,
        cleanReferredBy,
      ]
    );

    const token = signUserToken({ id: newUser.id, email: newUser.email, role: newUser.role });

    await addNotification(
      newUser.id,
      'Welcome to Deriv',
      'Your trading workspace is active with $10,000.00 virtual funds.',
      'system'
    );
    await logSecurityEvent(newUser.id, 'register', req.ip, { email: cleanEmail, country: newUser.country, emailVerified });
    await bindClientToVerifiedRequestDevice(req, newUser.id, 'email_register').catch(() => {});

    if (!emailVerified) {
      await sendTransactionalEmail({
        to: cleanEmail,
        toName: newUser.full_name,
        template: 'welcome_verification',
        subject: 'Verify your Deriv account',
        htmlContent: buildDerivDarkEmailHtml({
          title: 'Verify your Deriv account',
          bodyHtml: `
            <h1 style="margin:6px 0 18px;font-size:21px;font-weight:700;text-align:center;color:#FFFFFF;">Verify your email</h1>
            <p style="margin:0 0 14px;font-size:14px;color:#E5E7EB;">Hi ${escapeEmailHtml(newUser.full_name)},</p>
            <p style="margin:0 0 20px;font-size:14px;color:#D1D5DB;line-height:1.55;">Welcome to Deriv. Click below to confirm your email address and activate your workspace:</p>
            <div style="text-align:center;margin:20px 0;">
              <a href="${escapeEmailHtml(config.appUrl)}/api/auth/verify-email?token=${encodeURIComponent(verifyToken || '')}" style="display:inline-block;padding:12px 26px;border-radius:999px;background-color:#FF444F;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Verify Email</a>
            </div>
          `,
        }),
      });
    } else {
      await sendTransactionalEmail({
        to: cleanEmail,
        toName: newUser.full_name,
        template: 'welcome_verification',
        subject: 'Welcome to Deriv',
        htmlContent: buildDerivDarkEmailHtml({
          title: 'Welcome to Deriv',
          bodyHtml: `
            <h1 style="margin:6px 0 18px;font-size:22px;font-weight:700;text-align:center;color:#FFFFFF;">Welcome to Deriv</h1>
            <p style="margin:0 0 12px;font-size:14px;color:#E5E7EB;">Hi ${escapeEmailHtml(newUser.full_name)},</p>
            <p style="margin:0 0 16px;font-size:14px;color:#D1D5DB;line-height:1.6;">Your account is now verified and active with a $10,000.00 Demo wallet and Real wallet ready in USD.</p>
          `,
        }),
      }).catch(() => {});
    }

    res.cookie(USER_SESSION_COOKIE, token, getUserCookieOptions(req));
    res.status(201).json({ ok: true, user: formatPublicUser(newUser) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Registration failed' });
  }
});

router.post('/auth/login', requireCoreDb, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const user = await queryOne<any>(`SELECT ${USER_AUTH_COLS} FROM users WHERE LOWER(TRIM(email)) = $1`, [cleanEmail]);
    if (!user) {
      const loginIp = String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim();
      const dispatchResult = await sendUnregisteredJoinEmail({
        email: cleanEmail,
        attemptedSurface: 'TradeDeriv',
        ipAddress: loginIp,
      }).catch(() => ({ attempted: true, dispatched: false, status: 'error' as const }));
      res.status(401).json({
        error: 'Email not verified. Please check your inbox for instructions.',
        code: 'EMAIL_NOT_VERIFIED',
        email: cleanEmail,
        emailDispatch: {
          sent: dispatchResult.dispatched,
          status: dispatchResult.status,
        },
      });
      return;
    }
    const { valid, needsRehash } = await verifyPasswordHash(String(password), user.password_hash);
    if (!valid) {
      await logSecurityEvent(user.id, 'login_failed', req.ip).catch(() => {});
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }
    if (needsRehash) {
      const upgraded = await hashPasswordArgon2id(String(password));
      await execute('UPDATE users SET password_hash = $1 WHERE id = $2', [upgraded, user.id]).catch(() => {});
    }
    const accountStatus = String(user.status || 'active').trim().toLowerCase();
    if (accountStatus === 'suspended') {
      await sendSuspendedPaymentDemandEmail(user).catch(() => {});
      await logSecurityEvent(user.id, 'suspended_login_blocked', req.ip).catch(() => {});
      res.status(403).json({
        error:
          'Account is suspended. A payment demand for 50 USD Monthly (or KSH equivalent) to DAN74TECH has been sent to your email.',
      });
      return;
    }
    if (accountStatus === 'closed') {
      res.status(403).json({ error: 'Account is closed' });
      return;
    }
    if (accountStatus === 'deactivated') {
      res.status(403).json({ error: 'Account is deactivated' });
      return;
    }
    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      res.status(403).json({ error: 'Account is temporarily locked. Please try again later.' });
      return;
    }
    if (String(user.role || '').toLowerCase() !== 'owner' && user.access_tradederiv === false) {
      await logSecurityEvent(user.id, 'tradederiv_access_denied', req.ip).catch(() => {});
      res.status(403).json({
        error: 'Main TradeDeriv access is disabled for this account. Contact the administrator.',
        code: 'TRADEDERIV_ACCESS_DISABLED',
      });
      return;
    }

    const loggedUser =
      (await queryOne<any>(
        `UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING ${USER_PUBLIC_COLS}`,
        [user.id]
      )) || user;
    const token = signUserToken({ id: loggedUser.id, email: loggedUser.email, role: loggedUser.role });
    await logSecurityEvent(loggedUser.id, 'login_success', req.ip).catch(() => {});
    await bindClientToVerifiedRequestDevice(req, loggedUser.id, 'email_login').catch(() => {});
    res.cookie(USER_SESSION_COOKIE, token, getUserCookieOptions(req));
    res.json({ ok: true, user: formatPublicUser(loggedUser) });
  } catch (err) {
    const info = classifyDatabaseError(err);
    if (info.kind === 'connection' || info.kind === 'schema') {
      console.error(`Login database error: ${formatDatabaseErrorSummary(err)}`);
      res.status(info.httpStatus).json({ error: info.publicMessage, code: info.errorCode });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'Login failed' });
  }
});

router.post('/auth/logout', (req, res) => {
  clearSessionCookieVariants(res, USER_SESSION_COOKIE, req);
  res.json({ ok: true });
});

router.post('/auth/refresh', requireCoreDb, requireAuth, async (req: AuthRequest, res) => {
  if (!req.user || req.quantumCtx) {
    res.status(400).json({ error: 'Standard user session required to refresh' });
    return;
  }
  const refreshedToken = signUserToken(
    { id: req.user.id, email: req.user.email, role: req.user.role },
    '7d'
  );
  res.cookie(USER_SESSION_COOKIE, refreshedToken, getUserCookieOptions(req));
  res.json({
    ok: true,
    refreshed: true,
    expiresInSeconds: Math.floor(USER_SESSION_MAX_AGE_MS / 1000),
  });
});

router.get('/auth/me', requireCoreDb, requireAuth, async (req: AuthRequest, res) => {
  const user = await queryOne<any>(`SELECT ${USER_PUBLIC_COLS} FROM users WHERE id = $1`, [req.user!.id]);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  if (req.authViaUserCookie && !req.quantumCtx && shouldRenewSessionToken(req.user)) {
    const refreshedToken = signUserToken(
      { id: req.user!.id, email: user.email || req.user!.email, role: user.role || req.user!.role },
      '7d'
    );
    res.cookie(USER_SESSION_COOKIE, refreshedToken, getUserCookieOptions(req));
  }
  const accounts = await listConnectedAccountsWithMetaT5(user.id);
  res.json({ user: formatPublicUser(user), accounts });
});

router.get('/auth/verify-email', requireCoreDb, async (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  if (!token) {
    res.status(400).json({ error: 'Verification token is required' });
    return;
  }
  const hashed = sha256Hex(token);
  const user = await queryOne<{ id: number }>(
    'SELECT id FROM users WHERE email_verification_token = $1 OR email_verification_token = $2',
    [hashed, token]
  );
  if (!user) {
    res.status(404).json({ error: 'Invalid or expired verification token' });
    return;
  }
  await execute(
    'UPDATE users SET email_verified = TRUE, email_verification_token = NULL, updated_at = NOW() WHERE id = $1',
    [user.id]
  );
  res.json({ ok: true, message: 'Email verified successfully' });
});

router.post('/auth/forgot-password', requireCoreDb, async (req, res) => {
  const { email } = req.body || {};
  if (!email) {
    res.status(400).json({ error: 'Email is required' });
    return;
  }
  const cleanEmail = String(email).trim().toLowerCase();
  const user = await queryOne<{ id: number; full_name: string }>('SELECT id, full_name FROM users WHERE LOWER(TRIM(email)) = $1', [
    cleanEmail,
  ]);
  if (user) {
    const resetToken = randomId(16);
    await execute('UPDATE users SET reset_token = $1 WHERE id = $2', [sha256Hex(resetToken), user.id]);
    await sendTransactionalEmail({
      to: cleanEmail,
      toName: user.full_name,
      template: 'password_reset',
      subject: 'Deriv Password Reset',
      htmlContent: buildDerivDarkEmailHtml({
        title: 'Deriv Password Reset',
        bodyHtml: `
          <h1 style="margin:6px 0 18px;font-size:21px;font-weight:700;text-align:center;color:#FFFFFF;">Password reset code</h1>
          <p style="margin:0 0 14px;font-size:14px;color:#E5E7EB;">Hi ${escapeEmailHtml(user.full_name || 'Trader')},</p>
          <p style="margin:0 0 16px;font-size:14px;color:#D1D5DB;">Use the reset code below to update your password:</p>
          <div style="background:#20232C;border-radius:10px;padding:16px;text-align:center;font-size:22px;font-weight:800;letter-spacing:3px;color:#FFFFFF;margin-bottom:16px;">${escapeEmailHtml(resetToken)}</div>
        `,
      }),
    });
  }
  res.json({ ok: true, message: 'If an account matches that email, a reset link has been sent.' });
});

router.post('/auth/reset-password', requireCoreDb, async (req, res) => {
  const { token, verificationToken, password } = req.body || {};
  if ((!token && !verificationToken) || !password) {
    res.status(400).json({ error: 'Verification and new password are required' });
    return;
  }
  if (String(password).length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters' });
    return;
  }

  let user: { id: number } | null = null;
  if (verificationToken) {
    try {
      const decoded = jwt.verify(String(verificationToken), config.jwtSecret) as {
        type?: string;
        email?: string;
        purpose?: string;
        codeId?: number;
      };
      if (decoded?.type !== 'email_otp_verified' || decoded?.purpose !== 'password_reset' || !decoded.email) {
        res.status(400).json({ error: 'Invalid or expired reset verification proof' });
        return;
      }
      const verifiedCode = await queryOne<{ id: number }>(
        'SELECT id FROM email_verification_codes WHERE id = $1 AND LOWER(TRIM(email)) = $2 AND verified_at IS NOT NULL',
        [Number(decoded.codeId || 0), String(decoded.email).trim().toLowerCase()]
      );
      if (!verifiedCode) {
        res.status(400).json({ error: 'Reset code must be verified first' });
        return;
      }
      user = await queryOne<{ id: number }>('SELECT id FROM users WHERE LOWER(TRIM(email)) = $1', [
        String(decoded.email).trim().toLowerCase(),
      ]);
    } catch {
      res.status(400).json({ error: 'Reset session expired. Please request a new code.' });
      return;
    }
  } else {
    const rawReset = String(token).trim();
    user = await queryOne<{ id: number }>(
      'SELECT id FROM users WHERE reset_token = $1 OR reset_token = $2',
      [sha256Hex(rawReset), rawReset]
    );
  }

  if (!user) {
    res.status(400).json({ error: 'Invalid or expired reset verification' });
    return;
  }
  const hash = await hashPasswordArgon2id(String(password));
  await execute('UPDATE users SET password_hash = $1, reset_token = NULL, updated_at = NOW() WHERE id = $2', [
    hash,
    user.id,
  ]);
  invalidateAuthUserCache(user.id);
  await logSecurityEvent(user.id, 'password_reset', req.ip).catch(() => {});
  res.json({ ok: true });
});

router.get('/account/profile-details', requireCoreDb, requireAuth, async (req: AuthRequest, res) => {
  const user = await queryOne<any>(`SELECT ${USER_PUBLIC_COLS} FROM users WHERE id = $1`, [req.user!.id]);
  const derivToken = await getPrimaryTokenForUser(req.user!.id);

  let derivSettings: Record<string, unknown> | null = null;
  let accountStatus: Record<string, unknown> | null = null;

  if (derivToken && !derivToken.startsWith('ory_at_')) {
    try {
      const sResp = await derivWs.requestWithToken(derivToken, { get_settings: 1 }, 4500);
      derivSettings = sResp?.get_settings || null;
      const stResp = await derivWs.requestWithToken(derivToken, { get_account_status: 1 }, 4500);
      accountStatus = stResp?.get_account_status || null;
    } catch {
      // fallback to local profile
    }
  }

  const mergedSettings = {
    ...(derivSettings || {}),
    email: user.email,
    first_name: user.full_name.split(' ')[0] || (derivSettings as any)?.first_name || '',
    last_name: user.full_name.split(' ').slice(1).join(' ') || (derivSettings as any)?.last_name || '',
    phone: user.phone || (derivSettings as any)?.phone || '',
    country: user.country || (derivSettings as any)?.country || 'Kenya',
    address_line_1: (derivSettings as any)?.address_line_1 || '',
    address_city: (derivSettings as any)?.address_city || 'Nairobi',
    tax_identification_number: (derivSettings as any)?.tax_identification_number || '',
    preferred_language: user.preferred_language || (derivSettings as any)?.preferred_language || 'EN',
  };

  const resolvedPoi = String(user.poi_status || 'verified').toLowerCase();
  const resolvedPoa = String(user.poa_status || 'verified').toLowerCase();
  const resolvedProfileVer = String(user.profile_verification_status || 'verified').toLowerCase();

  res.json({
    profile: formatPublicUser(user),
    derivSettings: mergedSettings,
    verification: {
      ...(accountStatus || {}),
      poi_status: resolvedPoi,
      poa_status: resolvedPoa,
      profile_verification_status: resolvedProfileVer,
      financial_assessment_status: String((accountStatus as any)?.financial_assessment_status || 'completed'),
      status: Array.isArray((accountStatus as any)?.status) ? (accountStatus as any).status : [],
    },
  });
});

router.put('/account/profile-details', requireCoreDb, requireAuth, async (req: AuthRequest, res) => {
  try {
    const {
      full_name,
      email,
      phone,
      country,
      preferred_currency,
      preferred_language,
      display_theme,
      address_line_1,
      address_city,
      tax_identification_number,
    } = req.body || {};

    let cleanEmail: string | null = null;
    if (email !== undefined && String(email).trim() !== '') {
      cleanEmail = String(email).trim().toLowerCase();
      if (!EMAIL_RE.test(cleanEmail)) {
        res.status(400).json({ error: 'Enter a valid email address' });
        return;
      }
      const existing = await queryOne<{ id: number }>(
        'SELECT id FROM users WHERE LOWER(TRIM(email)) = $1 AND id <> $2',
        [cleanEmail, req.user!.id]
      );
      if (existing) {
        res.status(409).json({ error: 'Another account already uses this email address' });
        return;
      }
    }

    const cleanName =
      full_name !== undefined ? String(full_name).trim().slice(0, 120) : null;
    if (full_name !== undefined && !cleanName) {
      res.status(400).json({ error: 'Full name cannot be empty' });
      return;
    }

    const cleanPhone =
      phone !== undefined ? String(phone).trim().slice(0, 40) : null;
    const cleanCountry =
      country !== undefined ? String(country).trim().slice(0, 80) : null;

    const updated = await queryOne<any>(
      `UPDATE users SET
        full_name = COALESCE($1, full_name),
        email = COALESCE($2, email),
        phone = COALESCE($3, phone),
        country = COALESCE($4, country),
        preferred_currency = COALESCE($5, preferred_currency),
        preferred_language = COALESCE($6, preferred_language),
        display_theme = COALESCE($7, display_theme),
        updated_at = NOW()
       WHERE id = $8
       RETURNING ${USER_PUBLIC_COLS}`,
      [
        cleanName,
        cleanEmail,
        cleanPhone,
        cleanCountry,
        preferred_currency ?? null,
        preferred_language ?? null,
        display_theme ?? null,
        req.user!.id,
      ]
    );

    if (!updated) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    invalidateAuthUserCache(req.user!.id);

    const derivToken = await getPrimaryTokenForUser(req.user!.id);
    if (
      derivToken &&
      !derivToken.startsWith('ory_at_') &&
      (address_line_1 || address_city || tax_identification_number || cleanPhone)
    ) {
      try {
        await derivWs.requestWithToken(
          derivToken,
          {
            set_settings: 1,
            ...(cleanPhone ? { phone: cleanPhone } : {}),
            ...(address_line_1 ? { address_line_1 } : {}),
            ...(address_city ? { address_city } : {}),
            ...(tax_identification_number ? { tax_identification_number } : {}),
          },
          4500
        );
      } catch {
        // ignore if demo or restricted scope
      }
    }

    derivWs.emitUserEvent(req.user!.id, 'account_updated', { userId: req.user!.id });
    res.json({ user: formatPublicUser(updated) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update profile' });
  }
});

router.post('/account/change-password', requireCoreDb, requireAuth, async (req: AuthRequest, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      res.status(400).json({ error: 'Current password and new password are required' });
      return;
    }
    const cleanNew = String(newPassword);
    if (cleanNew.length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters' });
      return;
    }
    const userRow = await queryOne<{ id: number; password_hash: string }>(
      'SELECT id, password_hash FROM users WHERE id = $1',
      [req.user!.id]
    );
    if (!userRow) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }
    const { valid } = await verifyPasswordHash(String(currentPassword), userRow.password_hash);
    if (!valid) {
      res.status(401).json({ error: 'Current password is incorrect' });
      return;
    }
    const nextHash = await hashPasswordArgon2id(cleanNew);
    await execute('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [
      nextHash,
      req.user!.id,
    ]);
    invalidateAuthUserCache(req.user!.id);
    await logSecurityEvent(req.user!.id, 'password_changed', req.ip);
    res.json({ ok: true, message: 'Password updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to change password' });
  }
});

router.post('/account/create-trading-account', requireDb, requireAuth, async (req: AuthRequest, res) => {
  try {
    const { account_type = 'Standard', platform = 'mt5', is_virtual = true, currency = 'USD' } = req.body || {};
    const derivToken = await getPrimaryTokenForUser(req.user!.id);
    const labelMap: Record<string, string> = {
      Standard: 'mt5',
      Gold: 'mt5_gold',
      'Zero Spread': 'mt5_zero_spread',
      'Swap-Free': 'mt5_swap_free',
      Financial: 'mt5_financial',
      cTrader: 'ctrader',
    };
    const resolvedPlatform = labelMap[account_type] || platform;
    const isVirt = Boolean(is_virtual);

    const existing = await queryOne<any>(
      `SELECT id, user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual,
              last_known_balance as balance, last_known_balance, balance_locked_by_admin, status, scopes, updated_at
       FROM connected_accounts
       WHERE user_id = $1 AND is_virtual = $2 AND status = 'active'
         AND (LOWER(account_type) = LOWER($3) OR (platform = $4 AND LOWER(account_type) LIKE '%' || LOWER($3) || '%'))
       ORDER BY id DESC LIMIT 1`,
      [req.user!.id, isVirt, account_type, resolvedPlatform]
    );
    if (existing) {
      res.status(200).json({ account: existing, existing: true });
      return;
    }

    const createdLoginId = await generateUniqueAccountId(isVirt);
    let externalLoginId = '';
    let balance = 0;

    if (derivToken && !derivToken.startsWith('ory_at_') && platform === 'mt5') {
      try {
        const resp = await derivWs.requestWithToken(
          derivToken,
          {
            mt5_new_account: 1,
            account_type: isVirt ? 'demo' : 'real',
            mt5_account_type: account_type.toLowerCase().includes('financial') ? 'financial' : 'synthetic',
            currency,
          },
          5000
        );
        if (resp?.mt5_new_account?.login) {
          externalLoginId = String(resp.mt5_new_account.login);
          balance = Number(resp.mt5_new_account.balance ?? balance);
        }
      } catch {
        // Fallback to local tracked MT5/CFD sub-account
      }
    }

    if (balance === 0) {
      const low = `${account_type} ${resolvedPlatform}`.toLowerCase();
      const bucket =
        low.includes('gold') || low.includes('swap') || low.includes('ctrader') ? 'mt5_gold' : 'mt5_standard';
      const u = await queryOne<{ real_wallets_json: string; demo_wallets_json: string }>(
        'SELECT real_wallets_json, demo_wallets_json FROM users WHERE id = $1',
        [req.user!.id]
      );
      const otherInBucket = await query<{ account_type: string; platform: string }>(
        `SELECT account_type, platform FROM connected_accounts WHERE user_id = $1 AND is_virtual = $2 AND status = 'active'`,
        [req.user!.id, isVirt]
      );
      const hasSameBucket = otherInBucket.some((a) => {
        const s = `${a.account_type || ''} ${a.platform || ''}`.toLowerCase();
        const b = s.includes('gold') || s.includes('swap') || s.includes('ctrader') ? 'mt5_gold' : 'mt5_standard';
        return (s.includes('mt5') || s.includes('cfd') || s.includes('ctrader') || s.includes('standard') || s.includes('swap') || s.includes('zero') || s.includes('fin')) && b === bucket;
      });
      if (!hasSameBucket && u) {
        try {
          const w = JSON.parse((isVirt ? u.demo_wallets_json : u.real_wallets_json) || '{}');
          if (Number(w?.[bucket] || 0) > 0) {
            balance = Number(w[bucket]);
          }
        } catch {
          // ignore
        }
      }
    }

    const created = await queryOne<any>(
      `INSERT INTO connected_accounts (
        user_id, deriv_login_id, deriv_account_id, external_deriv_login_id, account_type, platform, currency, is_virtual,
        balance, last_known_balance, balance_locked_by_admin, status, scopes
      ) VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $8, FALSE, 'active', 'trade account_manage')
      RETURNING id, user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual,
                last_known_balance as balance, last_known_balance, balance_locked_by_admin, status, scopes, updated_at`,
      [req.user!.id, createdLoginId, externalLoginId, account_type, resolvedPlatform, currency, isVirt, balance]
    );

    await addNotification(
      req.user!.id,
      'Trading Account Activated',
      `${account_type} (${createdLoginId}) is now ready.`,
      'account'
    );
    res.status(201).json({ account: created });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create trading account' });
  }
});

router.get('/account/api-tokens', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const derivToken = await getPrimaryTokenForUser(req.user!.id);
  if (derivToken && !derivToken.startsWith('ory_at_')) {
    try {
      const resp = await derivWs.requestWithToken(derivToken, { api_token: 1 }, 4500);
      res.json({ tokens: resp?.api_token?.tokens || [] });
      return;
    } catch {
      // fallback
    }
  }
  const auths = await query(
    'SELECT id, auth_type, scopes, created_at, revoked_at FROM account_authorizations WHERE user_id = $1 ORDER BY id DESC',
    [req.user!.id]
  );
  res.json({ tokens: auths });
});

router.post('/account/api-tokens', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const { token_name, scopes = ['read', 'trade'] } = req.body || {};
  if (!token_name) {
    res.status(400).json({ error: 'Token name is required' });
    return;
  }
  const derivToken = await getPrimaryTokenForUser(req.user!.id);
  if (derivToken && !derivToken.startsWith('ory_at_')) {
    try {
      const resp = await derivWs.requestWithToken(
        derivToken,
        { api_token: 1, new_token: token_name, new_token_scopes: scopes },
        5000
      );
      res.json({ tokens: resp?.api_token?.tokens || [] });
      return;
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Deriv rejected token creation' });
      return;
    }
  }
  res.status(400).json({ error: 'Connect a Deriv account with admin scope to mint Deriv API tokens' });
});

router.delete('/account/api-tokens/:token', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const target = String(req.params.token);
  const derivToken = await getPrimaryTokenForUser(req.user!.id);
  if (derivToken && !derivToken.startsWith('ory_at_')) {
    try {
      const resp = await derivWs.requestWithToken(derivToken, { api_token: 1, delete_token: target }, 5000);
      res.json({ tokens: resp?.api_token?.tokens || [] });
      return;
    } catch {
      // fallthrough
    }
  }
  const targetId = parsePositiveIntId(target);
  if (targetId) {
    await execute('UPDATE account_authorizations SET revoked_at = NOW() WHERE id = $1 AND user_id = $2', [
      targetId,
      req.user!.id,
    ]);
  }
  res.json({ ok: true });
});

router.post('/account/close', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const { reason = 'User requested closure' } = req.body || {};
  const derivToken = await getPrimaryTokenForUser(req.user!.id);
  if (derivToken && !derivToken.startsWith('ory_at_')) {
    try {
      await derivWs.requestWithToken(derivToken, { account_closure: 1, reason }, 5000);
    } catch {
      // ignore upstream error on demo
    }
  }
  await execute("UPDATE users SET status = 'closed', updated_at = NOW() WHERE id = $1", [req.user!.id]);
  invalidateAuthUserCache(req.user!.id);
  await execute('UPDATE account_authorizations SET revoked_at = NOW() WHERE user_id = $1', [req.user!.id]);
  await logSecurityEvent(req.user!.id, 'account_closed', req.ip, { reason });
  res.json({ ok: true, message: 'Account closed and authorizations revoked' });
});

export default router;
