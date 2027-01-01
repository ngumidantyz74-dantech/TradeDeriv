import { Router, type Request } from 'express';
import jwt from 'jsonwebtoken';
import { config, getDerivRedirectUri } from '../config.ts';
import {
  pool,
  ensureDatabaseSchema,
  query,
  queryOne,
  execute,
  requireDb,
  addNotification,
  logSecurityEvent,
  getSetting,
} from '../db.ts';
import { encryptToken, decryptToken, generateCodeVerifier, sha256Base64Url, randomId } from '../crypto.ts';
import { hashPasswordArgon2id } from '../password-hash.ts';
import {
  requireAuth,
  signUserToken,
  invalidateAuthUserCache,
  USER_SESSION_COOKIE,
  getUserCookieOptions,
  type AuthRequest,
} from '../middleware/auth.ts';
import { derivWs, derivRestRequest, getActiveDerivAppId, OtpDerivClient } from '../deriv-client.ts';
import { getDecryptedAccountToken } from '../trade-execution.ts';
import { sendTransactionalEmail } from '../email-service.ts';
import { buildDerivDarkEmailHtml } from '../deriv-email-template.ts';
import { sendSuspendedPaymentDemandEmail } from '../billing-email.ts';
import { bindClientToVerifiedRequestDevice } from '../rbac-device.ts';
import { generateUniqueUserClientIds, generateUniqueAccountId, isValidPrefixedId } from '../client-ids.ts';
import { computeWeakEtag, setPublicCacheHeaders, checkNotModified } from '../bandwidth-monitor.ts';
import { isSafeHttpUrl, isSafeDerivWssUrl } from '../validation.ts';
import { listConnectedAccountsWithMetaT5 } from '../metat5/service.ts';
import { syncConnectedAccountBalanceToTerminal, emitMainSiteBalanceSync } from '../terminal/engine.ts';

const router = Router();
const usedStateJtis = new Map<string, number>();

router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

const USER_PROFILE_COLS =
  "id, email, full_name, phone, country, role, status, COALESCE(subscription_fee_paid, 0) as subscription_fee_paid, email_verified, COALESCE(NULLIF(poi_status, ''), 'verified') as poi_status, COALESCE(NULLIF(poa_status, ''), 'verified') as poa_status, COALESCE(NULLIF(profile_verification_status, ''), 'verified') as profile_verification_status, COALESCE(NULLIF(ownership_verification_status, ''), 'verified') as ownership_verification_status, virtual_workspace_balance, deriv_nickname, deriv_client_id, demo_client_id, last_login_at, updated_at, created_at";

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeInlineJson(val: unknown): string {
  return JSON.stringify(val)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function parsePositiveIntId(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function isVirtualDerivAccount(
  loginId: string,
  accountType = '',
  explicitVirtual?: boolean
): boolean {
  if (explicitVirtual === true) return true;
  const cleanId = String(loginId || '').trim().toUpperCase();
  if (/^(VR|VRT|VRW|DOT)/.test(cleanId)) return true;
  if (/(demo|virtual)/i.test(String(accountType || ''))) return true;
  return false;
}

function cleanupReplayGuard(): void {
  const now = Date.now();
  for (const [jti, expiresAt] of usedStateJtis.entries()) {
    if (expiresAt < now) usedStateJtis.delete(jti);
  }
}

function buildOAuth2PkceUrls(options: {
  req?: Request;
  userId?: number | null;
  prompt?: 'login' | 'registration';
  origin?: string;
}) {
  cleanupReplayGuard();
  const appId = getActiveDerivAppId();
  const redirectUri = getDerivRedirectUri(options.req, options.origin).replace(/\/+$/, '');
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = sha256Base64Url(codeVerifier);
  const jti = randomId(16);

  const encVerifier = encryptToken(
    JSON.stringify({ codeVerifier, redirectUri, userId: options.userId || null, appId })
  );
  const state = jwt.sign({ jti, payload: encVerifier }, config.jwtSecret, { expiresIn: '20m' });

  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: config.derivOAuthScopes,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  });
  if (options.prompt === 'registration') {
    params.set('prompt', 'registration');
  }

  const pkceUrl = `${config.derivOAuthUrl}?${params.toString()}`;
  const legacyUrl = `${config.derivLegacyOAuthUrl}?app_id=${encodeURIComponent(appId)}&l=EN&brand=deriv`;
  // Numeric-only Deriv IDs (e.g. 1089) are WebSocket legacy App IDs and do not exist as Ory OAuth2 PKCE clients
  const isLegacyNumericAppId = /^\d+$/.test(appId);

  return {
    url: isLegacyNumericAppId ? legacyUrl : pkceUrl,
    pkceUrl,
    legacyUrl,
    redirectUri,
    appId,
    flow: isLegacyNumericAppId ? 'legacy_oauth' : 'oauth2_pkce',
  };
}

/**
 * Upserts a connected Deriv account for a user while:
 * 1) Always refreshing the encrypted OAuth/API token in account_authorizations
 * 2) Preserving DB last_known_balance & balance if balance_locked_by_admin = TRUE
 *    OR preserveExistingBalances = TRUE (repeat login where user already exists in DB).
 */
async function upsertDerivAccountForUser(params: {
  userId: number;
  derivLoginId: string;
  accountType: string;
  platform: string;
  currency: string;
  isVirtual: boolean;
  balance: number;
  token: string;
  authType: 'oauth2' | 'legacy_oauth' | 'pat';
  scopes: string;
  preserveExistingBalances: boolean;
}): Promise<number> {
  const incomingRaw = String(params.derivLoginId || '').trim();
  const expectedPrefix = params.isVirtual ? 'DOT' : 'ROT';
  const existing = incomingRaw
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
        [params.userId, incomingRaw]
      )
    : null;

  let accountId: number;
  if (existing) {
    const keepValidLocalId = isValidPrefixedId(existing.deriv_login_id, expectedPrefix)
      ? String(existing.deriv_login_id).trim().toUpperCase()
      : await generateUniqueAccountId(params.isVirtual);
    const nextExternal =
      String(existing.external_deriv_login_id || '').trim() ||
      (/^(ROT|DOT)/i.test(incomingRaw) ? '' : incomingRaw);
    const keepBal = Boolean(existing.balance_locked_by_admin) || params.preserveExistingBalances;
    const nextBal = keepBal ? Number(existing.last_known_balance ?? 0) : params.balance;

    await execute(
      `UPDATE connected_accounts
       SET deriv_login_id = $1,
           deriv_account_id = $1,
           external_deriv_login_id = $2,
           account_type = $3,
           platform = $4,
           currency = $5,
           is_virtual = $6,
           balance = $7,
           last_known_balance = $7,
           status = 'active',
           scopes = $8,
           updated_at = NOW()
       WHERE id = $9`,
      [
        keepValidLocalId,
        nextExternal,
        params.accountType,
        params.platform,
        params.currency,
        params.isVirtual,
        nextBal,
        params.scopes,
        existing.id,
      ]
    );
    accountId = Number(existing.id);
  } else {
    const nextLocalId = isValidPrefixedId(incomingRaw, expectedPrefix)
      ? incomingRaw.toUpperCase()
      : await generateUniqueAccountId(params.isVirtual);
    const nextExternal = /^(ROT|DOT)/i.test(incomingRaw) ? '' : incomingRaw;
    const row = await queryOne<{ id: number }>(
      `INSERT INTO connected_accounts (
        user_id, deriv_login_id, deriv_account_id, external_deriv_login_id, account_type, platform, currency, is_virtual,
        balance, last_known_balance, balance_locked_by_admin, status, scopes, updated_at
      ) VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $8, FALSE, 'active', $9, NOW())
      RETURNING id`,
      [
        params.userId,
        nextLocalId,
        nextExternal,
        params.accountType,
        params.platform,
        params.currency,
        params.isVirtual,
        params.balance,
        params.scopes,
      ]
    );
    accountId = Number(row!.id);
  }

  const enc = encryptToken(params.token);

  await execute(
    'UPDATE account_authorizations SET revoked_at = NOW() WHERE connected_account_id = $1 AND revoked_at IS NULL',
    [accountId]
  );
  await execute(
    `INSERT INTO account_authorizations (connected_account_id, user_id, auth_type, encrypted_token, token_iv, token_auth_tag, scopes)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [accountId, params.userId, params.authType, enc.encryptedToken, enc.iv, enc.authTag, params.scopes]
  );

  return accountId;
}

function classifyDerivWalletBucket(accountType?: string | null, platform?: string | null): 'options' | 'mt5_standard' | 'mt5_gold' {
  const s = `${accountType || ''} ${platform || ''}`.toLowerCase();
  if (s.includes('gold') || s.includes('swap') || s.includes('ctrader')) return 'mt5_gold';
  if (s.includes('mt5') || s.includes('cfd') || s.includes('standard') || s.includes('zero') || s.includes('fin')) {
    return 'mt5_standard';
  }
  return 'options';
}

async function getUserModeDbLocks(userId: number): Promise<{ realDbLocked: boolean; demoDbLocked: boolean }> {
  const u = await queryOne<{ real_wallets_json: string | null; demo_wallets_json: string | null }>(
    'SELECT real_wallets_json, demo_wallets_json FROM users WHERE id = $1',
    [userId]
  );
  let realDbLocked = false;
  let demoDbLocked = false;
  try {
    realDbLocked = Boolean(JSON.parse(u?.real_wallets_json || '{}')?.db_locked);
  } catch {
    realDbLocked = false;
  }
  try {
    demoDbLocked = Boolean(JSON.parse(u?.demo_wallets_json || '{}')?.db_locked);
  } catch {
    demoDbLocked = false;
  }
  return { realDbLocked, demoDbLocked };
}

async function syncRealDerivWalletForUser(userId: number): Promise<void> {
  const realRows = await query<{
    id: number;
    account_type: string;
    platform: string;
    last_known_balance: number;
    balance_locked_by_admin: boolean;
  }>(
    `SELECT id, account_type, platform, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin
     FROM connected_accounts
     WHERE user_id = $1
       AND is_virtual = FALSE
       AND status = 'active'
     ORDER BY id ASC`,
    [userId]
  );
  if (realRows.length === 0 || realRows.some((r) => Boolean(r.balance_locked_by_admin))) {
    return;
  }

  const userRow = await queryOne<{ real_wallets_json: string | null }>(
    'SELECT real_wallets_json FROM users WHERE id = $1',
    [userId]
  );
  if (!userRow) return;

  let currentRw: Record<string, any> = {
    main_usd: 0,
    options: 0,
    mt5_standard: 0,
    mt5_gold: 0,
    exchange_usdt: 0,
    db_locked: false,
  };
  try {
    currentRw = { ...currentRw, ...(JSON.parse(userRow.real_wallets_json || '{}') || {}) };
  } catch {
    // keep default shape
  }
  if (currentRw.db_locked === true) return;

  const realOpts = realRows.filter((r) => classifyDerivWalletBucket(r.account_type, r.platform) === 'options');
  const realStd = realRows.filter((r) => classifyDerivWalletBucket(r.account_type, r.platform) === 'mt5_standard');
  const realGold = realRows.filter((r) => classifyDerivWalletBucket(r.account_type, r.platform) === 'mt5_gold');

  const nextOpts = realOpts.length > 0 ? Number(realOpts.reduce((s, r) => s + Number(r.last_known_balance || 0), 0).toFixed(2)) : Number(currentRw.options ?? 0);
  const nextStd = realStd.length > 0 ? Number(realStd.reduce((s, r) => s + Number(r.last_known_balance || 0), 0).toFixed(2)) : Number(currentRw.mt5_standard ?? 0);
  const nextGold = realGold.length > 0 ? Number(realGold.reduce((s, r) => s + Number(r.last_known_balance || 0), 0).toFixed(2)) : Number(currentRw.mt5_gold ?? 0);

  if (
    Number(currentRw.options ?? 0) === nextOpts &&
    Number(currentRw.mt5_standard ?? 0) === nextStd &&
    Number(currentRw.mt5_gold ?? 0) === nextGold
  ) {
    return;
  }
  currentRw.options = nextOpts;
  currentRw.mt5_standard = nextStd;
  currentRw.mt5_gold = nextGold;
  await execute('UPDATE users SET real_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
    JSON.stringify(currentRw),
    userId,
  ]);
}

async function syncDemoDerivWalletForUser(userId: number): Promise<void> {
  const demoRows = await query<{
    id: number;
    account_type: string;
    platform: string;
    last_known_balance: number;
    balance_locked_by_admin: boolean;
  }>(
    `SELECT id, account_type, platform, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin
     FROM connected_accounts
     WHERE user_id = $1
       AND is_virtual = TRUE
       AND status = 'active'
     ORDER BY id ASC`,
    [userId]
  );
  if (demoRows.length === 0 || demoRows.some((r) => Boolean(r.balance_locked_by_admin))) {
    return;
  }

  const userRow = await queryOne<{ demo_wallets_json: string | null; virtual_workspace_balance: number }>(
    'SELECT demo_wallets_json, virtual_workspace_balance FROM users WHERE id = $1',
    [userId]
  );
  if (!userRow) return;

  let currentDw: Record<string, any> = {
    main_usd: Number(userRow.virtual_workspace_balance ?? 10000),
    options: 0,
    mt5_standard: 0,
    mt5_gold: 0,
    exchange_usdt: 0,
    db_locked: false,
  };
  try {
    currentDw = { ...currentDw, ...(JSON.parse(userRow.demo_wallets_json || '{}') || {}) };
  } catch {
    // keep default shape
  }
  if (currentDw.db_locked === true) return;

  const demoOpts = demoRows.filter((r) => classifyDerivWalletBucket(r.account_type, r.platform) === 'options');
  const demoStd = demoRows.filter((r) => classifyDerivWalletBucket(r.account_type, r.platform) === 'mt5_standard');
  const demoGold = demoRows.filter((r) => classifyDerivWalletBucket(r.account_type, r.platform) === 'mt5_gold');

  const nextOpts = demoOpts.length > 0 ? Number(demoOpts.reduce((s, r) => s + Number(r.last_known_balance || 0), 0).toFixed(2)) : Number(currentDw.options ?? 0);
  const nextStd = demoStd.length > 0 ? Number(demoStd.reduce((s, r) => s + Number(r.last_known_balance || 0), 0).toFixed(2)) : Number(currentDw.mt5_standard ?? 0);
  const nextGold = demoGold.length > 0 ? Number(demoGold.reduce((s, r) => s + Number(r.last_known_balance || 0), 0).toFixed(2)) : Number(currentDw.mt5_gold ?? 0);

  if (
    Number(currentDw.options ?? 0) === nextOpts &&
    Number(currentDw.mt5_standard ?? 0) === nextStd &&
    Number(currentDw.mt5_gold ?? 0) === nextGold
  ) {
    return;
  }
  currentDw.options = nextOpts;
  currentDw.mt5_standard = nextStd;
  currentDw.mt5_gold = nextGold;
  await execute('UPDATE users SET demo_wallets_json = $1, updated_at = NOW() WHERE id = $2', [
    JSON.stringify(currentDw),
    userId,
  ]);
}

function cleanDerivFullName(raw?: string): string {
  const s = String(raw || '').trim();
  if (!s || s === 'Deriv Trader' || s === 'New Trader') return '';
  return s;
}

function normalizeDerivCountry(raw?: string, existing?: string): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.length <= 2) {
    const map: Record<string, string> = {
      KE: 'Kenya',
      UG: 'Uganda',
      TZ: 'Tanzania',
      NG: 'Nigeria',
      ZA: 'South Africa',
      GH: 'Ghana',
      RW: 'Rwanda',
      GB: 'United Kingdom',
      US: 'United States',
    };
    const mapped = map[s.toUpperCase()];
    if (mapped) return mapped;
    return existing?.trim() ? null : s.toUpperCase();
  }
  return s;
}

async function syncDerivProfileOnExistingUser(
  userRow: any,
  profile: {
    email?: string;
    fullName?: string;
    phone?: string;
    country?: string;
    nickname?: string;
    clientId?: string;
  }
): Promise<any> {
  if (!userRow) return userRow;
  const incomingName = cleanDerivFullName(profile.fullName) || cleanDerivFullName(profile.nickname);
  const currentName = String(userRow.full_name || '').trim();
  const shouldUpdateName = Boolean(
    incomingName && (!currentName || currentName === 'Deriv Trader' || currentName === 'New Trader')
  );

  const incomingPhone = String(profile.phone || '').trim();
  const currentPhone = String(userRow.phone || '').trim();
  const shouldUpdatePhone = Boolean(incomingPhone && !currentPhone);

  const normalizedCountry = normalizeDerivCountry(profile.country, userRow.country);
  const currentCountry = String(userRow.country || '').trim();
  const shouldUpdateCountry = Boolean(normalizedCountry && !currentCountry);

  const incomingNick = String(profile.nickname || '').trim();
  const hasValidRealId = isValidPrefixedId(userRow.deriv_client_id, 'ROT');
  const hasValidDemoId = isValidPrefixedId(userRow.demo_client_id, 'DOT');
  let nextRealClientId = '';
  let nextDemoClientId = '';
  if (!hasValidRealId || !hasValidDemoId) {
    const generated = await generateUniqueUserClientIds();
    if (!hasValidRealId) nextRealClientId = generated.realClientId;
    if (!hasValidDemoId) nextDemoClientId = generated.demoClientId;
  }

  const fresh = await queryOne<any>(
    `UPDATE users SET
      full_name = CASE WHEN $1 <> '' THEN $1 ELSE full_name END,
      phone = CASE WHEN $2 <> '' THEN $2 ELSE phone END,
      country = CASE WHEN $3 <> '' THEN $3 ELSE country END,
      deriv_nickname = COALESCE(NULLIF($4, ''), deriv_nickname),
      deriv_client_id = COALESCE(NULLIF($5, ''), deriv_client_id),
      demo_client_id = COALESCE(NULLIF($6, ''), demo_client_id),
      last_login_at = NOW(),
      updated_at = NOW()
     WHERE id = $7
     RETURNING ${USER_PROFILE_COLS}`,
    [
      shouldUpdateName ? incomingName : '',
      shouldUpdatePhone ? incomingPhone : '',
      shouldUpdateCountry ? normalizedCountry! : '',
      incomingNick,
      nextRealClientId,
      nextDemoClientId,
      userRow.id,
    ]
  );
  return fresh || userRow;
}

/**
 * Resolves whether this Deriv login belongs to an existing database user (repeat login)
 * or is a brand-new user (first login).
 * Repeat login checks BOTH `users.email` AND `connected_accounts.deriv_login_id`.
 */
async function ensureUserFromDerivProfile(profile: {
  email?: string;
  fullName?: string;
  phone?: string;
  country?: string;
  nickname?: string;
  clientId?: string;
  loginIds?: string[];
  preferredUserId?: number | null;
}): Promise<{ user: any; isNew: boolean; preserveExistingBalances: boolean }> {
  if (profile.preferredUserId) {
    const existingById = await queryOne<any>(
      `SELECT ${USER_PROFILE_COLS} FROM users WHERE id = $1`,
      [profile.preferredUserId]
    );
    if (existingById) {
      const synced = await syncDerivProfileOnExistingUser(existingById, profile);
      return { user: synced, isNew: false, preserveExistingBalances: false };
    }
  }

  // 1) Check if trader email exists in users (never log into owner/admin rows as trader)
  const candidateEmail = profile.email ? profile.email.trim().toLowerCase() : '';
  if (candidateEmail) {
    const existingByEmail = await queryOne<any>(
      `SELECT ${USER_PROFILE_COLS} FROM users WHERE LOWER(email) = $1 AND role NOT IN ('owner', 'admin')`,
      [candidateEmail]
    );
    if (existingByEmail) {
      const synced = await syncDerivProfileOnExistingUser(existingByEmail, profile);
      return { user: synced, isNew: false, preserveExistingBalances: false };
    }
  }

  // 2) Check if any deriv_login_id or external_deriv_login_id already exists in connected_accounts for a non-admin trader
  const loginIds = (profile.loginIds || []).filter(Boolean);
  if (loginIds.length > 0) {
    const existingConn = await queryOne<{ user_id: number }>(
      `SELECT ca.user_id FROM connected_accounts ca
       JOIN users u ON ca.user_id = u.id
       WHERE (ca.external_deriv_login_id = ANY($1::text[]) OR ca.deriv_login_id = ANY($1::text[]))
         AND u.role NOT IN ('owner', 'admin')
       LIMIT 1`,
      [loginIds]
    );
    if (existingConn) {
      const existingUser = await queryOne<any>(`SELECT ${USER_PROFILE_COLS} FROM users WHERE id = $1`, [
        existingConn.user_id,
      ]);
      if (existingUser) {
        const synced = await syncDerivProfileOnExistingUser(existingUser, profile);
        return { user: synced, isNew: false, preserveExistingBalances: false };
      }
    }
  }

  // 3) Check fallback synthetic email — if candidateEmail belongs to owner/admin, assign unique trader alias
  const ownerConflict = candidateEmail
    ? await queryOne<{ id: number }>("SELECT id FROM users WHERE LOWER(email) = $1 AND role IN ('owner', 'admin')", [
        candidateEmail,
      ])
    : null;
  const fallbackLogin = profile.clientId || loginIds[0] || randomId(5);
  const cleanEmail = (
    ownerConflict
      ? `${fallbackLogin.toLowerCase()}@deriv-trader.local`
      : candidateEmail || `${fallbackLogin}@deriv-oauth.local`
  ).toLowerCase();

  const existingFallback = await queryOne<any>(
    `SELECT ${USER_PROFILE_COLS} FROM users WHERE LOWER(email) = $1 AND role NOT IN ('owner', 'admin')`,
    [cleanEmail]
  );
  if (existingFallback) {
    const synced = await syncDerivProfileOnExistingUser(existingFallback, profile);
    return { user: synced, isNew: false, preserveExistingBalances: false };
  }

  // First Login: create new user with exact last_login_at
  const globalSettings = await getSetting<{ defaultVirtualBalance?: number }>('global', {});
  const hash = await hashPasswordArgon2id(randomId(24));
  const resolvedName =
    cleanDerivFullName(profile.fullName) ||
    cleanDerivFullName(profile.nickname) ||
    'Deriv Trader';
  const resolvedPhone = String(profile.phone || '').trim();
  const resolvedCountry = normalizeDerivCountry(profile.country) || 'Kenya';
  const defaultDemoMain = Number(globalSettings.defaultVirtualBalance ?? 10000);
  const initialDemoWallets = JSON.stringify({
    main_usd: defaultDemoMain,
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
  const { realClientId, demoClientId } = await generateUniqueUserClientIds();
  const created = await queryOne<any>(
    `INSERT INTO users (email, password_hash, full_name, phone, country, role, status, email_verified, virtual_workspace_balance, real_wallets_json, demo_wallets_json, deriv_nickname, deriv_client_id, demo_client_id, last_login_at)
     VALUES ($1, $2, $3, $4, $5, 'user', 'active', TRUE, $6, $7, $8, $9, $10, $11, NOW())
     RETURNING ${USER_PROFILE_COLS}`,
    [
      cleanEmail,
      hash,
      resolvedName,
      resolvedPhone,
      resolvedCountry,
      defaultDemoMain,
      initialRealWallets,
      initialDemoWallets,
      profile.nickname || '',
      realClientId,
      demoClientId,
    ]
  );

  await addNotification(
    created.id,
    'Deriv Account Synced',
    'Your Deriv trading accounts have been linked automatically.',
    'account'
  );
  return { user: created, isNew: true, preserveExistingBalances: false };
}

router.get('/deriv/oauth-url/public', async (req, res) => {
  if (pool) {
    try {
      await ensureDatabaseSchema();
    } catch {
      // fallback to env config if DB temporarily unavailable
    }
  }
  const prompt = req.query.prompt === 'registration' ? 'registration' : 'login';
  const rawOrigin = typeof req.query.origin === 'string' && isSafeHttpUrl(req.query.origin) ? req.query.origin : undefined;
  const result = buildOAuth2PkceUrls({ req, prompt, origin: rawOrigin });
  res.json(result);
});

router.get('/deriv/oauth-url', requireDb, requireAuth, (req: AuthRequest, res) => {
  const rawOrigin = typeof req.query.origin === 'string' && isSafeHttpUrl(req.query.origin) ? req.query.origin : undefined;
  const result = buildOAuth2PkceUrls({ req, userId: req.user!.id, origin: rawOrigin });
  res.json(result);
});

export async function handleDerivOAuthCallback(req: any, res: any): Promise<void> {
  try {
    const { code, state, error, error_description } = req.query;

    if (error) {
      const safeErr = escapeHtml(error_description || error);
      res.status(400).send(
        `<html><body style="font-family:sans-serif;padding:24px;"><h3>Deriv Authorization Cancelled</h3><p>${safeErr}</p><script>if(window.opener){try{window.opener.postMessage({type:'DERIV_OAUTH_ERROR',error:${safeInlineJson(
          String(error_description || error)
        )}},window.location.origin);}catch(e){}setTimeout(()=>window.close(),1200);}</script></body></html>`
      );
      return;
    }

    // Legacy multi-account callback: ?acct1=CR123&token1=a1-xxx&cur1=USD&acct2=VRTC123&token2=a1-yyy&cur2=USD
    if (req.query.token1 && req.query.acct1) {
      const entries: Array<{ acct: string; token: string; cur: string }> = [];
      let idx = 1;
      while (req.query[`acct${idx}`] && req.query[`token${idx}`]) {
        entries.push({
          acct: String(req.query[`acct${idx}`]),
          token: String(req.query[`token${idx}`]),
          cur: String(req.query[`cur${idx}`] || 'USD'),
        });
        idx++;
      }

      let email = '';
      let fullName = '';
      let phone = '';
      let country = '';
      let verifiedEntry = false;
      const authorizedLoginIds = new Set<string>();
      for (const entry of entries.slice(0, 4)) {
        try {
          const settingsResp = await derivWs.requestWithToken(entry.token, { get_settings: 1 }, 4500);
          const gs = settingsResp?.get_settings || {};
          const authMeta = settingsResp?._authorize || {};
          if (!settingsResp?.get_settings && !authMeta.loginid) continue;
          verifiedEntry = true;
          if (authMeta.loginid) authorizedLoginIds.add(String(authMeta.loginid));
          if (Array.isArray(authMeta.account_list)) {
            for (const acc of authMeta.account_list) {
              if (acc?.loginid) authorizedLoginIds.add(String(acc.loginid));
            }
          }
          email = email || gs.email || authMeta.email || '';
          const gsName = `${gs.first_name || ''} ${gs.last_name || ''}`.trim();
          fullName = fullName || gsName || cleanDerivFullName(authMeta.fullname) || '';
          phone = phone || String(gs.phone || '').trim();
          country = country || String(gs.country || authMeta.country || '').trim();
        } catch {
          // invalid or expired token entry
        }
      }

      if (!verifiedEntry) {
        const errMsg = 'Invalid or expired Deriv authorization token';
        res.status(401).send(
          `<html><body style="font-family:sans-serif;padding:24px;background:#151820;color:#fff;"><h3>Deriv Authorization Failed</h3><p>${escapeHtml(
            errMsg
          )}</p><script>if(window.opener){try{window.opener.postMessage({type:'DERIV_OAUTH_ERROR',error:${safeInlineJson(
            errMsg
          )}},window.location.origin);}catch(e){}}</script></body></html>`
        );
        return;
      }

      const verifiedEntries =
        authorizedLoginIds.size > 0
          ? entries.filter((e) => authorizedLoginIds.has(e.acct))
          : entries;
      if (verifiedEntries.length === 0) {
        const errMsg = 'Deriv account identifier mismatch in callback';
        res.status(401).send(
          `<html><body style="font-family:sans-serif;padding:24px;background:#151820;color:#fff;"><h3>Deriv Authorization Failed</h3><p>${escapeHtml(
            errMsg
          )}</p><script>if(window.opener){try{window.opener.postMessage({type:'DERIV_OAUTH_ERROR',error:${safeInlineJson(
            errMsg
          )}},window.location.origin);}catch(e){}}</script></body></html>`
        );
        return;
      }

      const session = await ensureUserFromDerivProfile({
        email,
        fullName,
        phone,
        country,
        clientId: verifiedEntries[0].acct,
        loginIds: verifiedEntries.map((e) => e.acct),
      });

      const existingAccRows = await query<{
        deriv_login_id: string;
        external_deriv_login_id: string | null;
        balance_locked_by_admin: boolean;
      }>(
        'SELECT deriv_login_id, external_deriv_login_id, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin FROM connected_accounts WHERE user_id = $1',
        [session.user.id]
      );
      const lockedLoginIds = new Set<string>();
      for (const r of existingAccRows) {
        if (Boolean(r.balance_locked_by_admin)) {
          if (r.deriv_login_id) lockedLoginIds.add(String(r.deriv_login_id));
          if (r.external_deriv_login_id) lockedLoginIds.add(String(r.external_deriv_login_id));
        }
      }
      const { realDbLocked, demoDbLocked } = await getUserModeDbLocks(session.user.id);

      const syncedAccountsLog: Array<{ loginId: string; isVirtual: boolean; balance: number; locked: boolean }> = [];
      for (const e of verifiedEntries) {
        const isVirtual = isVirtualDerivAccount(e.acct);
        const isAdminLocked = lockedLoginIds.has(e.acct) || (isVirtual ? demoDbLocked : realDbLocked);
        let bal = isVirtual ? 10000 : 0;
        if (!isAdminLocked) {
          try {
            const balResp = await derivWs.requestWithToken(e.token, { balance: 1 }, 4500);
            if (balResp?.balance?.balance !== undefined) bal = Number(balResp.balance.balance);
          } catch {
            // keep fallback only if live balance fetch unavailable
          }
        }
        await upsertDerivAccountForUser({
          userId: session.user.id,
          derivLoginId: e.acct,
          accountType: isVirtual ? 'Demo Options' : 'Real Options',
          platform: 'deriv',
          currency: e.cur,
          isVirtual,
          balance: bal,
          token: e.token,
          authType: 'legacy_oauth',
          scopes: config.derivOAuthScopes,
          preserveExistingBalances: isAdminLocked,
        });
        syncedAccountsLog.push({ loginId: e.acct, isVirtual, balance: bal, locked: isAdminLocked });
      }

      await syncRealDerivWalletForUser(session.user.id);
      await syncDemoDerivWalletForUser(session.user.id);
      invalidateAuthUserCache(session.user.id);
      const jwtToken = signUserToken({ id: session.user.id, email: session.user.email, role: session.user.role });
      await bindClientToVerifiedRequestDevice(req, session.user.id, 'deriv_oauth_legacy').catch(() => {});
      await logSecurityEvent(session.user.id, 'deriv_oauth_legacy_login', req.ip, {
        accounts: syncedAccountsLog,
        isNew: session.isNew,
        loggedInAt: new Date().toISOString(),
        appId: getActiveDerivAppId(),
      });

      res.cookie(USER_SESSION_COOKIE, jwtToken, getUserCookieOptions(req));
      const nextUrl = `/#tab=home`;
      res.send(`
        <html><body style="font-family:sans-serif;padding:24px;background:#151820;color:#fff;">
          <p>Connected ${verifiedEntries.length} Deriv account(s). Redirecting back to trading workspace...</p>
          <script>
            var nextUrl = ${safeInlineJson(nextUrl)};
            if (window.opener) {
              try { window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS' }, window.location.origin); } catch (e) {}
              try { window.close(); } catch (e) {}
              setTimeout(function () { window.location.replace(nextUrl); }, 350);
            } else {
              window.location.replace(nextUrl);
            }
          </script>
        </body></html>
      `);
      return;
    }

    // Modern OAuth2 PKCE callback: ?code=...&state=...
    if (!code || !state) {
      res.status(400).json({ error: 'Missing OAuth authorization code or state' });
      return;
    }

    const decodedState = jwt.verify(String(state), config.jwtSecret) as {
      jti: string;
      payload: { encryptedToken: string; iv: string; authTag: string };
    };

    cleanupReplayGuard();
    if (usedStateJtis.has(decodedState.jti)) {
      res.status(409).json({ error: 'OAuth state replay detected' });
      return;
    }
    usedStateJtis.set(decodedState.jti, Date.now() + 20 * 60 * 1000);

    const verifierJson = JSON.parse(
      decryptToken(decodedState.payload.encryptedToken, decodedState.payload.iv, decodedState.payload.authTag)
    ) as { codeVerifier: string; redirectUri: string; userId: number | null; appId?: string };

    const appId = verifierJson.appId || getActiveDerivAppId();
    const baseTokenParams = {
      grant_type: 'authorization_code',
      client_id: appId,
      code: String(code),
      redirect_uri: verifierJson.redirectUri,
      code_verifier: verifierJson.codeVerifier,
    };

    const postTokenExchange = async (
      paramsObj: Record<string, string>,
      extraHeaders: Record<string, string> = {}
    ) => {
      const resp = await fetch(config.derivTokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          ...extraHeaders,
        },
        body: new URLSearchParams(paramsObj).toString(),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        access_token?: string;
        id_token?: string;
        scope?: string;
        error?: string;
        error_description?: string;
      };
      return { resp, json };
    };

    // 1. Try configured client_secret_post if a secret is provided; otherwise pure PKCE ('none')
    let attempt = config.derivClientSecret
      ? await postTokenExchange({ ...baseTokenParams, client_secret: config.derivClientSecret })
      : await postTokenExchange(baseTokenParams);

    const errText = `${attempt.json.error || ''} ${attempt.json.error_description || ''}`.toLowerCase();

    // 2. If Deriv Ory client is configured for 'none' (public PKCE), retry without client_secret
    if (
      (!attempt.resp.ok || !attempt.json.access_token) &&
      config.derivClientSecret &&
      (errText.includes("'none'") || errText.includes('client_secret_post') || errText.includes('client authentication'))
    ) {
      attempt = await postTokenExchange(baseTokenParams);
    }

    // 3. If Deriv Ory client requires 'client_secret_basic', retry with HTTP Basic Auth header
    const errText2 = `${attempt.json.error || ''} ${attempt.json.error_description || ''}`.toLowerCase();
    if (
      (!attempt.resp.ok || !attempt.json.access_token) &&
      config.derivClientSecret &&
      errText2.includes('client_secret_basic')
    ) {
      const basic = Buffer.from(`${appId}:${config.derivClientSecret}`).toString('base64');
      attempt = await postTokenExchange(baseTokenParams, { Authorization: `Basic ${basic}` });
    }

    if (!attempt.resp.ok || !attempt.json.access_token) {
      throw new Error(attempt.json.error_description || attempt.json.error || 'Deriv OAuth2 token exchange failed');
    }

    const tokenData = attempt.json;
    const accessToken = tokenData.access_token!;
    const scopes = tokenData.scope || config.derivOAuthScopes;

    let nickname = '';
    let fullName = '';
    let phone = '';
    let country = '';
    let externalId = '';
    let email = '';
    if (tokenData.id_token) {
      try {
        const claimsPart = tokenData.id_token.split('.')[1];
        if (claimsPart) {
          const claims = JSON.parse(Buffer.from(claimsPart, 'base64url').toString('utf8')) as {
            email?: string;
            sub?: string;
            name?: string;
            given_name?: string;
            family_name?: string;
            preferred_username?: string;
            phone_number?: string;
            country?: string;
            address?: { country?: string };
          };
          if (claims.email) email = claims.email;
          if (claims.sub) externalId = claims.sub;
          const claimCombined = `${claims.given_name || ''} ${claims.family_name || ''}`.trim();
          fullName = cleanDerivFullName(claims.name) || cleanDerivFullName(claimCombined) || fullName;
          nickname = claims.preferred_username || claims.name || nickname;
          if (claims.phone_number) phone = String(claims.phone_number).trim();
          if (claims.country || claims.address?.country) {
            country = String(claims.country || claims.address?.country || '').trim();
          }
        }
      } catch {
        // ignore malformed id_token
      }
    }
    try {
      const nickData = await derivRestRequest<{
        nickname?: string;
        external_id?: string;
        email?: string;
        first_name?: string;
        last_name?: string;
        full_name?: string;
        phone?: string;
        country?: string;
      }>('/account/v1/nickname', accessToken);
      nickname = nickData.nickname || nickname;
      externalId = nickData.external_id || externalId;
      email = nickData.email || email;
      const nickCombined = `${nickData.first_name || ''} ${nickData.last_name || ''}`.trim();
      fullName = fullName || cleanDerivFullName(nickData.full_name) || cleanDerivFullName(nickCombined) || '';
      phone = phone || String(nickData.phone || '').trim();
      country = country || String(nickData.country || '').trim();
    } catch {
      // ignore if endpoint unavailable
    }

    let derivAccounts: Array<{
      account_id: string;
      balance: number;
      currency: string;
      account_type?: string;
      is_virtual?: boolean;
    }> = [];
    try {
      const accResp = await derivRestRequest<{ data?: any[]; accounts?: any[] }>(
        '/trading/v1/options/accounts',
        accessToken
      );
      const list = accResp.data || accResp.accounts || (Array.isArray(accResp) ? accResp : []);
      derivAccounts = list.map((a: any) => {
        const accountId = String(a.account_id || a.loginid || a.id);
        const accType = String(a.account_type || (a.is_virtual ? 'Demo' : 'Real'));
        const isVirt = isVirtualDerivAccount(accountId, accType, a.is_virtual);
        return {
          account_id: accountId,
          balance: Number(a.balance ?? 0),
          currency: String(a.currency || 'USD'),
          account_type: accType,
          is_virtual: isVirt,
        };
      });
    } catch {
      // ignore empty list
    }

    // Best-effort profile/get_settings hydration when name or phone is still missing on OAuth2 PKCE
    if ((!fullName || !phone) && derivAccounts.length > 0) {
      try {
        const otpResp = await derivRestRequest<any>(
          `/trading/v1/options/accounts/${encodeURIComponent(derivAccounts[0].account_id)}/otp`,
          accessToken,
          { method: 'POST' }
        );
        const rawOtp = String(
          otpResp?.url || otpResp?.ws_url || otpResp?.data?.url || otpResp?.data?.ws_url || otpResp?.otp || otpResp?.data?.otp || ''
        ).trim();
        const candidateOtpUrl = rawOtp
          ? rawOtp.startsWith('ws://') || rawOtp.startsWith('wss://')
            ? rawOtp
            : `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(appId)}&otp=${encodeURIComponent(rawOtp)}`
          : '';
        const otpUrl = isSafeDerivWssUrl(candidateOtpUrl) ? candidateOtpUrl : '';
        if (otpUrl) {
          const settingsResp = await OtpDerivClient.requestOnOtpUrl<any>(otpUrl, { get_settings: 1 }, 3500);
          const gs = settingsResp?.get_settings || {};
          const gsName = `${gs.first_name || ''} ${gs.last_name || ''}`.trim();
          fullName = fullName || cleanDerivFullName(gsName);
          phone = phone || String(gs.phone || '').trim();
          country = country || String(gs.country || '').trim();
          email = email || String(gs.email || '').trim();
        }
      } catch {
        // non-blocking best-effort hydration
      }
    }

    const session = await ensureUserFromDerivProfile({
      email,
      fullName,
      phone,
      country,
      nickname,
      clientId: externalId || derivAccounts[0]?.account_id,
      loginIds: derivAccounts.map((a) => a.account_id),
      preferredUserId: verifierJson.userId,
    });

    if (session.user.status === 'suspended' || session.user.status === 'closed') {
      if (session.user.status === 'suspended') {
        await sendSuspendedPaymentDemandEmail(session.user);
        await logSecurityEvent(session.user.id, 'suspended_oauth_login_blocked', req.ip);
      }
      const blockedMsg =
        session.user.status === 'suspended'
          ? 'Account is suspended. A payment demand for 50 USD Monthly (or KSH equivalent) to DAN74TECH has been sent to your email.'
          : 'Account is closed.';
      res.status(403).send(
        `<html><body style="font-family:sans-serif;padding:24px;background:#151820;color:#fff;"><h3>Account Access Blocked</h3><p>${escapeHtml(
          blockedMsg
        )}</p><script>if(window.opener){try{window.opener.postMessage({type:'DERIV_OAUTH_ERROR',error:${safeInlineJson(
          blockedMsg
        )}},window.location.origin);}catch(e){}}</script></body></html>`
      );
      return;
    }

    const lockedRows = await query<{
      deriv_login_id: string;
      external_deriv_login_id: string | null;
      balance_locked_by_admin: boolean;
    }>(
      'SELECT deriv_login_id, external_deriv_login_id, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin FROM connected_accounts WHERE user_id = $1',
      [session.user.id]
    );
    const lockedLoginIds = new Set<string>();
    for (const r of lockedRows) {
      if (Boolean(r.balance_locked_by_admin)) {
        if (r.deriv_login_id) lockedLoginIds.add(String(r.deriv_login_id));
        if (r.external_deriv_login_id) lockedLoginIds.add(String(r.external_deriv_login_id));
      }
    }
    const { realDbLocked, demoDbLocked } = await getUserModeDbLocks(session.user.id);

    const syncedAccountsLog: Array<{ loginId: string; isVirtual: boolean; balance: number; locked: boolean }> = [];
    for (const acc of derivAccounts) {
      const isAdminLocked = lockedLoginIds.has(acc.account_id) || (Boolean(acc.is_virtual) ? demoDbLocked : realDbLocked);
      await upsertDerivAccountForUser({
        userId: session.user.id,
        derivLoginId: acc.account_id,
        accountType: acc.is_virtual ? 'Demo Options' : 'Real Options',
        platform: 'deriv',
        currency: acc.currency,
        isVirtual: Boolean(acc.is_virtual),
        balance: acc.balance,
        token: accessToken,
        authType: 'oauth2',
        scopes,
        preserveExistingBalances: isAdminLocked,
      });
      syncedAccountsLog.push({
        loginId: acc.account_id,
        isVirtual: Boolean(acc.is_virtual),
        balance: acc.balance,
        locked: isAdminLocked,
      });
    }

    await syncRealDerivWalletForUser(session.user.id);
    await syncDemoDerivWalletForUser(session.user.id);
    invalidateAuthUserCache(session.user.id);
    const jwtToken = signUserToken({ id: session.user.id, email: session.user.email, role: session.user.role });
    await bindClientToVerifiedRequestDevice(req, session.user.id, 'deriv_oauth2_pkce').catch(() => {});
    await logSecurityEvent(session.user.id, 'deriv_oauth2_pkce_login', req.ip, {
      accounts: syncedAccountsLog,
      isNew: session.isNew,
      loggedInAt: new Date().toISOString(),
      appId,
    });

    res.cookie(USER_SESSION_COOKIE, jwtToken, getUserCookieOptions(req));
    const nextUrl = `/#tab=home`;
    res.send(`
      <html><body style="font-family:sans-serif;padding:24px;background:#151820;color:#fff;">
        <p>Deriv connected! Redirecting back to trading workspace...</p>
        <script>
          var nextUrl = ${safeInlineJson(nextUrl)};
          if (window.opener) {
            try { window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS' }, window.location.origin); } catch (e) {}
            try { window.close(); } catch (e) {}
            setTimeout(function () { window.location.replace(nextUrl); }, 350);
          } else {
            window.location.replace(nextUrl);
          }
        </script>
      </body></html>
    `);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Deriv OAuth callback error';
    res.status(500).send(
      `<html><body style="font-family:sans-serif;padding:24px;"><h3>Connection Error</h3><p>${escapeHtml(
        msg
      )}</p><script>if(window.opener){try{window.opener.postMessage({type:'DERIV_OAUTH_ERROR',error:${safeInlineJson(
        msg
      )}},window.location.origin);}catch(e){}}</script></body></html>`
    );
  }
}

router.get(['/deriv/oauth/callback', '/deriv/oauth/callback/'], requireDb, handleDerivOAuthCallback);

router.post('/deriv/oauth/exchange', requireDb, requireAuth, async (req: AuthRequest, res) => {
  try {
    const { accounts } = req.body || {};
    if (!Array.isArray(accounts) || accounts.length === 0) {
      res.status(400).json({ error: 'No accounts payload supplied' });
      return;
    }

    const existingAccRows = await query<{
      deriv_login_id: string;
      external_deriv_login_id: string | null;
      balance_locked_by_admin: boolean;
    }>(
      'SELECT deriv_login_id, external_deriv_login_id, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin FROM connected_accounts WHERE user_id = $1',
      [req.user!.id]
    );
    const lockedLoginIds = new Set<string>();
    for (const r of existingAccRows) {
      if (Boolean(r.balance_locked_by_admin)) {
        if (r.deriv_login_id) lockedLoginIds.add(String(r.deriv_login_id));
        if (r.external_deriv_login_id) lockedLoginIds.add(String(r.external_deriv_login_id));
      }
    }
    const { realDbLocked, demoDbLocked } = await getUserModeDbLocks(req.user!.id);

    for (const a of accounts) {
      if (!a.acct || !a.token) continue;
      const loginId = String(a.acct);
      const isVirtual = isVirtualDerivAccount(loginId);
      const isAdminLocked = lockedLoginIds.has(loginId) || (isVirtual ? demoDbLocked : realDbLocked);
      let bal = isVirtual ? 10000 : 0;
      if (!isAdminLocked) {
        try {
          const resp = await derivWs.requestWithToken(String(a.token), { balance: 1 }, 4500);
          if (resp?.balance?.balance !== undefined) bal = Number(resp.balance.balance);
        } catch {
          // ignore
        }
      }
      await upsertDerivAccountForUser({
        userId: req.user!.id,
        derivLoginId: loginId,
        accountType: isVirtual ? 'Demo Options' : 'Real Options',
        platform: 'deriv',
        currency: String(a.cur || 'USD'),
        isVirtual,
        balance: bal,
        token: String(a.token),
        authType: 'legacy_oauth',
        scopes: config.derivOAuthScopes,
        preserveExistingBalances: isAdminLocked,
      });
    }

    await syncRealDerivWalletForUser(req.user!.id);
    await syncDemoDerivWalletForUser(req.user!.id);

    // Best-effort profile hydration from first valid token
    if (accounts[0]?.token) {
      try {
        const settingsResp = await derivWs.requestWithToken(String(accounts[0].token), { get_settings: 1 }, 3500);
        const gs = settingsResp?.get_settings || {};
        const authMeta = settingsResp?._authorize || {};
        const gsName = `${gs.first_name || ''} ${gs.last_name || ''}`.trim() || cleanDerivFullName(authMeta.fullname);
        const existingUser = await queryOne<any>(`SELECT ${USER_PROFILE_COLS} FROM users WHERE id = $1`, [req.user!.id]);
        await syncDerivProfileOnExistingUser(existingUser, {
          fullName: gsName,
          phone: gs.phone || '',
          country: gs.country || authMeta.country || '',
          clientId: String(accounts[0].acct || ''),
        });
      } catch {
        await execute('UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [req.user!.id]);
      }
    } else {
      await execute('UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [req.user!.id]);
    }
    await bindClientToVerifiedRequestDevice(req, req.user!.id, 'deriv_oauth_exchange').catch(() => {});
    invalidateAuthUserCache(req.user!.id);

    const updated = await query(
      `SELECT id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual,
              last_known_balance as balance, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin,
              status, scopes, updated_at
       FROM connected_accounts WHERE user_id = $1 ORDER BY id ASC`,
      [req.user!.id]
    );
    res.json({ accounts: updated });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Exchange failed' });
  }
});

router.post('/deriv/connect', requireDb, requireAuth, async (req: AuthRequest, res) => {
  try {
    const { token, label } = req.body || {};
    if (!token) {
      res.status(400).json({ error: 'Token is required' });
      return;
    }

    let derivLoginId = '';
    let currency = 'USD';
    let balance = 0;
    let isVirtual = isVirtualDerivAccount('', label || '', false);

    const authResp = await derivWs.requestWithToken(String(token), { balance: 1 }, 6000);
    if (authResp?.balance) {
      derivLoginId = String(authResp.balance.loginid || '');
      currency = String(authResp.balance.currency || 'USD');
      balance = Number(authResp.balance.balance || 0);
      isVirtual = isVirtualDerivAccount(derivLoginId, label || '', Boolean(authResp.balance.is_virtual));
    }
    if (!derivLoginId) {
      derivLoginId = await generateUniqueAccountId(isVirtual);
    }

    const alreadyExists = await queryOne<{ id: number }>(
      'SELECT id FROM connected_accounts WHERE user_id = $1 AND (external_deriv_login_id = $2 OR deriv_login_id = $2)',
      [req.user!.id, derivLoginId]
    );

    const id = await upsertDerivAccountForUser({
      userId: req.user!.id,
      derivLoginId,
      accountType: label || (isVirtual ? 'Demo Options' : 'Real Options'),
      platform: 'deriv',
      currency,
      isVirtual,
      balance,
      token: String(token),
      authType: 'pat',
      scopes: 'read trade',
      preserveExistingBalances: Boolean(alreadyExists),
    });

    // Hydrate user full_name, phone & country from Deriv settings if still placeholder/blank
    try {
      const settingsResp = await derivWs.requestWithToken(String(token), { get_settings: 1 }, 3500);
      const gs = settingsResp?.get_settings || {};
      const authMeta = settingsResp?._authorize || authResp?._authorize || {};
      const gsName = `${gs.first_name || ''} ${gs.last_name || ''}`.trim() || cleanDerivFullName(authMeta.fullname);
      const existingUser = await queryOne<any>(`SELECT ${USER_PROFILE_COLS} FROM users WHERE id = $1`, [req.user!.id]);
      await syncDerivProfileOnExistingUser(existingUser, {
        fullName: gsName,
        phone: gs.phone || '',
        country: gs.country || authMeta.country || '',
        clientId: derivLoginId,
      });
    } catch {
      // ignore if token lacks read scope or timed out
    }
    await syncRealDerivWalletForUser(req.user!.id);
    await bindClientToVerifiedRequestDevice(req, req.user!.id, 'deriv_pat_connect').catch(() => {});
    invalidateAuthUserCache(req.user!.id);

    const account = await queryOne<any>(
      `SELECT id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual,
              last_known_balance as balance, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin,
              status, scopes, updated_at
       FROM connected_accounts WHERE id = $1`,
      [id]
    );

    const user = await queryOne<{ email: string; full_name: string }>('SELECT email, full_name FROM users WHERE id = $1', [
      req.user!.id,
    ]);
    const displayAccountId = String(account?.deriv_login_id || derivLoginId);
    if (user) {
      await sendTransactionalEmail({
        to: user.email,
        toName: user.full_name,
        template: 'connection_status',
        subject: `Deriv Account ${displayAccountId} Connected`,
        htmlContent: buildDerivDarkEmailHtml({
          title: `Deriv Account ${displayAccountId} Connected`,
          bodyHtml: `
            <h1 style="margin:6px 0 18px;font-size:21px;font-weight:700;text-align:center;color:#FFFFFF;">Account connected</h1>
            <p style="margin:0 0 12px;font-size:14px;color:#E5E7EB;">Hi ${escapeHtml(user.full_name || 'Trader')},</p>
            <p style="margin:0 0 16px;font-size:14px;color:#D1D5DB;line-height:1.55;">
              Your Deriv account <strong style="color:#FFFFFF;">${escapeHtml(displayAccountId)}</strong> (${escapeHtml(currency)}) has been linked to your workspace.
            </p>
          `,
        }),
      });
    }

    res.json({ account });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to connect Deriv token' });
  }
});

router.get('/deriv/accounts', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const sync = req.query.sync === '1';
  const rows = await listConnectedAccountsWithMetaT5(req.user!.id, {
    includeExternalLoginId: true,
  });

  if (sync) {
    const { realDbLocked, demoDbLocked } = await getUserModeDbLocks(req.user!.id);
    const updatedAccounts: Array<{ id: number; balance: number }> = [];
    for (const acc of rows) {
      const modeLocked = acc.is_virtual ? demoDbLocked : realDbLocked;
      // Never overwrite admin-locked balances during user-triggered ?sync=1
      if (acc.status !== 'active' || acc.balance_locked_by_admin || modeLocked) continue;

      // Never overwrite balances for accounts managed by the embedded terminal once local trades have executed
      if (acc.metat5_account_ref) {
        const hasLocalTerminalTrades = await queryOne<{ exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1
             FROM terminal_accounts t
             INNER JOIN terminal_history_deals d ON d.account_id = t.id
             WHERE t.user_id = $1
               AND t.linked_metat5_ref = $2
               AND d.entry_type = 'out'
           ) AS exists`,
          [req.user!.id, String(acc.metat5_account_ref)]
        ).catch(() => null);
        if (hasLocalTerminalTrades?.exists) continue;
      }

      const auth = await queryOne<{ encrypted_token: string; token_iv: string; token_auth_tag: string }>(
        'SELECT encrypted_token, token_iv, token_auth_tag FROM account_authorizations WHERE connected_account_id = $1 AND revoked_at IS NULL ORDER BY id DESC LIMIT 1',
        [acc.id]
      );
      if (!auth) continue;
      try {
        const rawTok = decryptToken(auth.encrypted_token, auth.token_iv, auth.token_auth_tag);
        if (rawTok.startsWith('ory_at_')) {
          const listResp = await derivRestRequest<any>('/trading/v1/options/accounts', rawTok);
          const list = listResp.data || listResp.accounts || [];
          const lookupLogin = String(acc.external_deriv_login_id || acc.deriv_login_id || '');
          const found = list.find((item: any) => String(item.account_id || item.loginid || '') === lookupLogin);
          if (found) {
            const liveBal = Number(found.balance);
            acc.balance = liveBal;
            acc.last_known_balance = liveBal;
            updatedAccounts.push({ id: Number(acc.id), balance: liveBal });
            await execute(
              'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2 AND COALESCE(balance_locked_by_admin, FALSE) = FALSE',
              [liveBal, acc.id]
            );
          }
        } else {
          const balResp = await derivWs.requestWithToken(rawTok, { balance: 1 }, 4000);
          if (balResp?.balance?.balance !== undefined) {
            const liveBal = Number(balResp.balance.balance);
            acc.balance = liveBal;
            acc.last_known_balance = liveBal;
            updatedAccounts.push({ id: Number(acc.id), balance: liveBal });
            await execute(
              'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2 AND COALESCE(balance_locked_by_admin, FALSE) = FALSE',
              [liveBal, acc.id]
            );
          }
        }
      } catch {
        // keep cached balance
      }
    }
    if (updatedAccounts.length > 0) {
      for (const ua of updatedAccounts) {
        await syncConnectedAccountBalanceToTerminal({
          userId: req.user!.id,
          connectedAccountId: ua.id,
          newBalance: ua.balance,
          comment: 'Live Deriv balance sync',
        });
      }
      await syncRealDerivWalletForUser(req.user!.id);
      await syncDemoDerivWalletForUser(req.user!.id);
      await emitMainSiteBalanceSync(req.user!.id);
    }
  }

  res.json({ accounts: rows });
});

router.post('/deriv/accounts/:id/sync', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const accId = parsePositiveIntId(req.params.id);
  if (!accId) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }
  const acc = await queryOne<{ id: number; is_virtual: boolean; balance_locked_by_admin: boolean }>(
    'SELECT id, is_virtual, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin FROM connected_accounts WHERE id = $1 AND user_id = $2',
    [accId, req.user!.id]
  );
  if (!acc) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }

  const { realDbLocked, demoDbLocked } = await getUserModeDbLocks(req.user!.id);
  const modeLocked = acc.is_virtual ? demoDbLocked : realDbLocked;

  // Preserve DB balance when locked by Admin
  if (!acc.balance_locked_by_admin && !modeLocked) {
    const auth = await queryOne<{ encrypted_token: string; token_iv: string; token_auth_tag: string }>(
      'SELECT encrypted_token, token_iv, token_auth_tag FROM account_authorizations WHERE connected_account_id = $1 AND revoked_at IS NULL ORDER BY id DESC LIMIT 1',
      [acc.id]
    );
    if (auth) {
      try {
        const rawTok = decryptToken(auth.encrypted_token, auth.token_iv, auth.token_auth_tag);
        const balResp = await derivWs.requestWithToken(rawTok, { balance: 1 }, 4500);
        if (balResp?.balance?.balance !== undefined) {
          const b = Number(balResp.balance.balance);
          await execute(
            'UPDATE connected_accounts SET balance = $1, last_known_balance = $1, updated_at = NOW() WHERE id = $2 AND COALESCE(balance_locked_by_admin, FALSE) = FALSE',
            [b, acc.id]
          );
          await syncConnectedAccountBalanceToTerminal({
            userId: req.user!.id,
            connectedAccountId: Number(acc.id),
            newBalance: b,
            comment: 'Live Deriv balance sync',
          });
          await syncRealDerivWalletForUser(req.user!.id);
          await syncDemoDerivWalletForUser(req.user!.id);
          await emitMainSiteBalanceSync(req.user!.id, Number(acc.id));
        }
      } catch {
        // keep existing
      }
    }
  }

  const updated = await queryOne(
    `SELECT id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual,
            last_known_balance as balance, last_known_balance, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin,
            status, scopes, updated_at
     FROM connected_accounts WHERE id = $1`,
    [acc.id]
  );
  res.json({ account: updated });
});

router.post('/deriv/accounts/:id/disconnect', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const accId = parsePositiveIntId(req.params.id);
  if (!accId) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }
  await execute("UPDATE connected_accounts SET status = 'disconnected', updated_at = NOW() WHERE id = $1 AND user_id = $2", [
    accId,
    req.user!.id,
  ]);
  await logSecurityEvent(req.user!.id, 'deriv_account_disconnected', req.ip, { accountId: accId });
  res.json({ ok: true });
});

router.post('/deriv/accounts/:id/revoke', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const accId = parsePositiveIntId(req.params.id);
  if (!accId) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }
  await execute("UPDATE connected_accounts SET status = 'revoked', updated_at = NOW() WHERE id = $1 AND user_id = $2", [
    accId,
    req.user!.id,
  ]);
  await execute('UPDATE account_authorizations SET revoked_at = NOW() WHERE connected_account_id = $1 AND user_id = $2', [
    accId,
    req.user!.id,
  ]);
  await logSecurityEvent(req.user!.id, 'deriv_token_revoked', req.ip, { accountId: accId });
  res.json({ ok: true });
});

router.get('/deriv/statement/:accountId', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const accId = parsePositiveIntId(req.params.accountId);
  if (!accId) {
    res.status(400).json({ error: 'Valid account ID required' });
    return;
  }
  const acc = await queryOne<{ id: number }>(
    'SELECT id FROM connected_accounts WHERE id = $1 AND user_id = $2',
    [accId, req.user!.id]
  );
  if (!acc) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }

  const auth = await queryOne<{ encrypted_token: string; token_iv: string; token_auth_tag: string }>(
    'SELECT encrypted_token, token_iv, token_auth_tag FROM account_authorizations WHERE connected_account_id = $1 AND revoked_at IS NULL ORDER BY id DESC LIMIT 1',
    [acc.id]
  );

  if (auth) {
    try {
      const rawTok = decryptToken(auth.encrypted_token, auth.token_iv, auth.token_auth_tag);
      if (!rawTok.startsWith('ory_at_')) {
        const stmt = await derivWs.requestWithToken(rawTok, { statement: 1, description: 1, limit: 50 }, 5000);
        if (stmt?.statement?.transactions) {
          res.json({ transactions: stmt.statement.transactions });
          return;
        }
      }
    } catch {
      // fallback to local ledger
    }
  }

  const localOrders = await query(
    'SELECT id as transaction_id, symbol, side, stake as amount, pnl, status, opened_at as transaction_time FROM virtual_orders WHERE user_id = $1 ORDER BY id DESC LIMIT 50',
    [req.user!.id]
  );
  res.json({ transactions: localOrders });
});

router.get('/deriv/contracts-for', async (req, res) => {
  const symbol = String(req.query.symbol || '1HZ100V');
  const currency = String(req.query.currency || 'USD');
  try {
    const resp = await derivWs.getContractsFor(symbol, currency);
    const available = resp?.contracts_for?.available || [];
    const bodyStr = JSON.stringify({
      symbol,
      currency,
      source: 'deriv_ws',
      available,
    });
    const etag = computeWeakEtag(bodyStr);
    setPublicCacheHeaders(res, 'public, max-age=300, stale-while-revalidate=600', etag);
    if (checkNotModified(req, res, etag)) return;
    res.type('application/json').send(bodyStr);
  } catch (err) {
    res.status(503).json({
      symbol,
      currency,
      source: 'unavailable',
      available: [],
      error: err instanceof Error ? err.message : 'Unable to fetch contracts_for from Deriv',
    });
  }
});

router.post('/deriv/proposal', requireDb, requireAuth, async (req: AuthRequest, res) => {
  try {
    const b = req.body || {};
    const symbol = String(b.symbol || '1HZ100V');
    const contractType = String(b.contractType || 'MULTUP').toUpperCase();
    const amount = Number(b.amount || b.stake || 10);
    const currency = String(b.currency || 'USD');
    const connectedAccountId = b.connectedAccountId ? Number(b.connectedAccountId) : null;

    let token: string | null = null;
    if (connectedAccountId) {
      const creds = await getDecryptedAccountToken(connectedAccountId, req.user!.id);
      if (creds) token = creds.token;
    }

    const payload: Record<string, unknown> = {
      amount,
      basis: 'stake',
      contract_type: contractType,
      currency,
      symbol,
    };

    if (contractType === 'MULTUP' || contractType === 'MULTDOWN') {
      payload.multiplier = Number(b.multiplier || 100);
      const limitOrder: Record<string, number> = {};
      if (b.tpUsd && Number(b.tpUsd) >= 0.5) limitOrder.take_profit = Number(Number(b.tpUsd).toFixed(2));
      if (b.slUsd && Number(b.slUsd) >= 0.5 && Number(b.slUsd) < amount) {
        limitOrder.stop_loss = Number(Number(b.slUsd).toFixed(2));
      }
      if (Object.keys(limitOrder).length > 0) payload.limit_order = limitOrder;
    } else {
      payload.duration = Number(b.duration || 5);
      payload.duration_unit = String(b.durationUnit || 't');
      if (b.barrier !== undefined && b.barrier !== null && b.barrier !== '') {
        payload.barrier = String(b.barrier);
      }
    }

    const resp = await derivWs.getProposal(payload, token);
    res.json({
      source: 'deriv_ws',
      proposal: resp?.proposal || null,
    });
  } catch (err) {
    res.status(400).json({
      source: 'unavailable',
      proposal: null,
      error: err instanceof Error ? err.message : 'Unable to fetch live Deriv proposal',
    });
  }
});

export default router;
