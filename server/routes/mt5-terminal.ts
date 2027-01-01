import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config.ts';
import {
  classifyDatabaseError,
  ensureDatabaseSchema,
  execute,
  query,
  queryOne,
  withTransaction,
} from '../db.ts';
import { derivWs } from '../deriv-client.ts';
import {
  MT5_SESSION_COOKIE,
  USER_SESSION_COOKIE,
  clearSessionCookieVariants,
  getMt5CookieOptions,
  parseCookies,
  passesCsrfOriginCheck,
  requireAuth,
  signMt5SessionToken,
  type AuthRequest,
} from '../middleware/auth.ts';
import { ACCOUNT_REF_RE, generateUid, hashSsoTicket, sha256Hex } from '../metat5/crypto.ts';
import {
  brokerEventEmitter,
  cancelBrokerOrder,
  closeBrokerPosition,
  getBrokerAccountSnapshot,
  listBrokerDeals,
  listBrokerOrders,
  listBrokerPositions,
  markBrokerExposureActive,
  modifyBrokerOrder,
  modifyBrokerPosition,
  submitBrokerOrder,
} from '../metat5/broker-engine.ts';
import {
  calculateUnrealizedPnl,
  getBrokerInstrument,
  getValidatedBrokerQuote,
  listBrokerInstruments,
  roundPrice,
  validateVolume,
} from '../metat5/instruments.ts';
import { mintBrokerStreamToken } from '../metat5/realtime.ts';
import {
  MetaT5Error,
  appendMetaT5AuditLog,
  ensureDemoMetaT5Account,
  getMetaT5AccountByRef,
  listUserMetaT5Accounts,
  serializeMetaT5Account,
} from '../metat5/service.ts';
import { verifyPasswordHash } from '../password-hash.ts';

const router = Router();

interface Mt5SessionContext {
  userId: number;
  email: string;
  fullName: string;
  role: string;
  accountRef: string;
  sessionJti: string;
  authMethod: 'mt5_direct' | 'sso_handoff';
}

interface Mt5AuthRequest extends Request {
  mt5?: Mt5SessionContext;
}

const DEFAULT_WATCHLIST_SYMBOLS = [
  'stpRNG',
  'BOOM1000',
  'BOOM500',
  'CRASH1000',
  'CRASH500',
  'R_10',
  'R_25',
  'R_50',
  'R_75',
  'R_100',
  '1HZ10V',
  '1HZ25V',
  '1HZ50V',
  '1HZ75V',
  '1HZ100V',
  'frxEURUSD',
  'frxGBPUSD',
  'frxUSDJPY',
  'frxXAUUSD',
];

const TF_GRANULARITY_MAP: Record<string, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H4: 14400,
  D1: 86400,
  W1: 604800,
  MN: 2592000,
};

function getClientIp(req: Request): string {
  return String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '')
    .split(',')[0]
    .trim()
    .slice(0, 80);
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof MetaT5Error) {
    res.status(err.status).json({
      ok: false,
      error: err.message,
      code: err.code,
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }
  const dbInfo = classifyDatabaseError(err);
  if (dbInfo.httpStatus && dbInfo.httpStatus !== 500) {
    res.status(dbInfo.httpStatus).json({ ok: false, error: dbInfo.publicMessage, code: dbInfo.errorCode });
    return;
  }
  console.error('[MT5 Terminal API] Unexpected error:', err instanceof Error ? err.message : err);
  res.status(500).json({ ok: false, error: 'Internal MT5 terminal error.', code: 'INTERNAL_ERROR' });
}

async function appendJournal(params: {
  userId?: number | null;
  accountRef?: string | null;
  level?: 'info' | 'warn' | 'error';
  source?: string;
  message: string;
}): Promise<void> {
  try {
    await execute(
      `INSERT INTO mt5_journal_logs (user_id, metat5_account_ref, level, source, message)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        params.userId ?? null,
        params.accountRef ?? null,
        params.level ?? 'info',
        String(params.source || 'Terminal').slice(0, 48),
        String(params.message || '').slice(0, 400),
      ]
    );
  } catch {
    // Journal logging must never break primary auth/order flow
  }
}

async function revokeExistingMt5CookieSession(req: Request): Promise<void> {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[MT5_SESSION_COOKIE];
    if (!rawToken) return;
    const tokenHash = sha256Hex(rawToken);
    await execute(
      `UPDATE mt5_terminal_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash]
    );
  } catch {
    // best-effort cleanup
  }
}

async function createMt5Session(params: {
  req: Request;
  res: Response;
  userId: number;
  email: string;
  role: string;
  accountRef: string;
  authMethod: 'mt5_direct' | 'sso_handoff';
}): Promise<{ token: string; sessionJti: string; expiresAt: string }> {
  await revokeExistingMt5CookieSession(params.req);
  clearSessionCookieVariants(params.res, MT5_SESSION_COOKIE, params.req);

  const sessionJti = `mt5s_${crypto.randomBytes(16).toString('hex')}`;
  const token = signMt5SessionToken({
    id: params.userId,
    email: params.email,
    role: params.role,
    jti: sessionJti,
    accountRef: params.accountRef,
  });
  const tokenHash = sha256Hex(token);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  await execute(
    `INSERT INTO mt5_terminal_sessions
       (session_jti, token_hash, user_id, metat5_account_ref, auth_method, ip_address, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      sessionJti,
      tokenHash,
      params.userId,
      params.accountRef,
      params.authMethod,
      getClientIp(params.req),
      String(params.req.get('user-agent') || '').slice(0, 240),
      expiresAt,
    ]
  );

  params.res.cookie(MT5_SESSION_COOKIE, token, getMt5CookieOptions(params.req));
  return { token, sessionJti, expiresAt };
}

function enrichAccountRow(row: any) {
  const base = serializeMetaT5Account(row);
  return {
    ...base,
    userId: Number(row.user_id),
    balance: Number(base.allocatedBalance ?? row.allocated_balance ?? 0),
    floatingPnl: Number((base as any).unrealizedPnl ?? row.unrealized_pnl ?? 0),
    mt5Login: String(row.mt5_login || row.external_login_id || ''),
    mt5Server: String(row.mt5_server || (row.is_virtual ? 'Deriv-Demo' : 'Deriv-Server-02')),
    mt5BrokerName: String(row.mt5_broker_name || 'Deriv (SVG) LLC'),
    mt5Group: String(row.mt5_group || (row.is_virtual ? 'demo\\SVG-Demo' : 'real\\SVG-Standard')),
    mt5AccessServer: String(row.mt5_access_server || 'Access Server'),
  };
}

async function listEnrichedUserAccounts(userId: number) {
  const rows = await query<any>(
    `SELECT * FROM metat5_accounts
     WHERE user_id = $1 AND status <> 'closed'
     ORDER BY is_virtual ASC, id ASC`,
    [userId]
  );
  return rows.map(enrichAccountRow);
}

async function requireMt5Auth(req: Mt5AuthRequest, res: Response, next: NextFunction): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');

  let rawToken = '';
  let viaCookie = false;
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    rawToken = authHeader.slice(7).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[MT5_SESSION_COOKIE]) {
      rawToken = cookies[MT5_SESSION_COOKIE];
      viaCookie = true;
    }
  }

  if (!rawToken) {
    res.status(401).json({ ok: false, error: 'MT5 authentication required.', code: 'MT5_AUTH_REQUIRED' });
    return;
  }

  if (viaCookie && !passesCsrfOriginCheck(req)) {
    res.status(403).json({ ok: false, error: 'Cross-site request validation failed.', code: 'CSRF_ORIGIN_MISMATCH' });
    return;
  }

  try {
    await ensureDatabaseSchema();
    const decoded = jwt.verify(rawToken, config.jwtSecret, { clockTolerance: 30 }) as {
      id: number;
      email: string;
      role: string;
      jti?: string;
      scope?: string;
      accountRef?: string;
    };
    if (decoded.scope !== 'mt5_terminal' || !decoded.jti || !decoded.accountRef) {
      res.status(401).json({ ok: false, error: 'Invalid MT5 session token.', code: 'INVALID_MT5_SESSION' });
      return;
    }

    const tokenHash = sha256Hex(rawToken);
    const sessionRow = await queryOne<{
      user_id: number;
      metat5_account_ref: string;
      auth_method: 'mt5_direct' | 'sso_handoff';
      expires_at: string;
      revoked_at: string | null;
    }>(
      `SELECT user_id, metat5_account_ref, auth_method, expires_at, revoked_at
       FROM mt5_terminal_sessions
       WHERE session_jti = $1 AND token_hash = $2`,
      [decoded.jti, tokenHash]
    );

    if (!sessionRow || sessionRow.revoked_at || new Date(sessionRow.expires_at).getTime() <= Date.now()) {
      res.status(401).json({ ok: false, error: 'MT5 session expired or revoked.', code: 'SESSION_REVOKED' });
      return;
    }
    if (Number(sessionRow.user_id) !== Number(decoded.id)) {
      res.status(403).json({ ok: false, error: 'Account ownership mismatch.', code: 'ACCOUNT_OWNERSHIP_MISMATCH' });
      return;
    }

    const userRow = await queryOne<{
      id: number;
      email: string;
      full_name: string;
      role: string;
      status: string;
    }>('SELECT id, email, full_name, role, status FROM users WHERE id = $1', [sessionRow.user_id]);
    if (!userRow || String(userRow.status || '').toLowerCase() !== 'active') {
      res.status(403).json({ ok: false, error: 'User account is inactive.', code: 'USER_ACCOUNT_INACTIVE' });
      return;
    }

    // Check explicit accountRef in query/body/params to reject cross-user attempts with 403
    const explicitRef = String(
      (req.params as any)?.accountRef ||
        req.query?.accountRef ||
        (req.body && typeof req.body === 'object' ? (req.body as any).accountRef : '') ||
        ''
    )
      .trim()
      .toUpperCase();

    let activeRef = sessionRow.metat5_account_ref;
    if (explicitRef && ACCOUNT_REF_RE.test(explicitRef) && explicitRef !== activeRef) {
      const targetAcct = await queryOne<{ user_id: number }>(
        'SELECT user_id FROM metat5_accounts WHERE metat5_account_ref = $1',
        [explicitRef]
      );
      if (targetAcct && Number(targetAcct.user_id) !== userRow.id) {
        await appendMetaT5AuditLog(null, {
          eventType: 'mt5.ownership.rejected',
          actorType: 'user',
          actorId: String(userRow.id),
          userId: userRow.id,
          accountRef: explicitRef,
          ipAddress: getClientIp(req),
          outcome: 'rejected',
          reason: 'ACCOUNT_OWNERSHIP_MISMATCH',
        });
        res.status(403).json({
          ok: false,
          error: 'Account does not belong to the authenticated user.',
          code: 'ACCOUNT_OWNERSHIP_MISMATCH',
        });
        return;
      }
      if (!targetAcct) {
        res.status(404).json({ ok: false, error: 'MT5 account not found.', code: 'ACCOUNT_NOT_FOUND' });
        return;
      }
      activeRef = explicitRef;
    }

    // Confirm active account still belongs to this user
    const bound = await queryOne<{ user_id: number; status: string }>(
      'SELECT user_id, status FROM metat5_accounts WHERE metat5_account_ref = $1',
      [activeRef]
    );
    if (!bound || Number(bound.user_id) !== userRow.id) {
      res.status(403).json({
        ok: false,
        error: 'Account does not belong to the authenticated user.',
        code: 'ACCOUNT_OWNERSHIP_MISMATCH',
      });
      return;
    }

    req.mt5 = {
      userId: userRow.id,
      email: userRow.email,
      fullName: userRow.full_name || userRow.email,
      role: userRow.role,
      accountRef: activeRef,
      sessionJti: decoded.jti,
      authMethod: sessionRow.auth_method,
    };

    execute('UPDATE mt5_terminal_sessions SET last_seen_at = NOW() WHERE session_jti = $1', [decoded.jti]).catch(
      () => {}
    );
    next();
  } catch {
    res.status(401).json({ ok: false, error: 'Invalid or expired MT5 session.', code: 'INVALID_MT5_SESSION' });
  }
}

router.use('/mt5', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  next();
});

// ---------------------------------------------------------------------------
// 1. Public Discovery: Brokers, Servers, Instruments, Live Candles
// ---------------------------------------------------------------------------

router.get('/mt5/brokers', async (req, res) => {
  try {
    await ensureDatabaseSchema();
    const search = String(req.query.q || '').trim().toLowerCase();
    const brokers = await query<any>(
      `SELECT id, code, name, legal_entity, region, website, support_email, is_active, sort_order
       FROM mt5_brokers
       WHERE is_active = TRUE
       ORDER BY sort_order ASC, name ASC`
    );
    const servers = await query<any>(
      `SELECT s.id, s.broker_id, s.server_name, s.display_name, s.environment, s.region,
              s.access_server, s.default_group, s.maintenance_mode, s.is_active, s.sort_order,
              b.name AS broker_name, b.code AS broker_code
       FROM mt5_servers s
       LEFT JOIN mt5_brokers b ON b.id = s.broker_id
       WHERE s.is_active = TRUE
       ORDER BY s.sort_order ASC, s.server_name ASC`
    );
    const filteredBrokers = search
      ? brokers.filter(
          (b) =>
            String(b.name).toLowerCase().includes(search) ||
            String(b.legal_entity).toLowerCase().includes(search) ||
            servers.some(
              (s) => s.broker_id === b.id && String(s.server_name).toLowerCase().includes(search)
            )
        )
      : brokers;
    const filteredServers = search
      ? servers.filter(
          (s) =>
            String(s.server_name).toLowerCase().includes(search) ||
            String(s.broker_name || '').toLowerCase().includes(search) ||
            String(s.display_name || '').toLowerCase().includes(search)
        )
      : servers;

    res.json({ ok: true, brokers: filteredBrokers, servers: filteredServers });
  } catch (err) {
    sendError(res, err);
  }
});

router.get('/mt5/instruments', async (req, res) => {
  try {
    await ensureDatabaseSchema();
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const search = typeof req.query.q === 'string' ? req.query.q : undefined;
    const specs = await listBrokerInstruments({ category, search, tradableOnly: true });
    const ticks = derivWs.getAllLatestTicks();
    const enriched = specs.map((spec) => {
      const t = ticks[spec.symbol];
      const basePrice = t?.quote ?? (spec.category === 'Forex' ? 1.085 : 1000);
      const halfSpread = spec.defaultSpread / 2;
      const bid = roundPrice(t?.bid && t.bid > 0 ? t.bid : basePrice - halfSpread, spec.digits);
      const ask = roundPrice(t?.ask && t.ask > 0 ? t.ask : basePrice + halfSpread, spec.digits);
      const spread = roundPrice(Math.max(0, ask - bid), spec.digits);
      const spreadPoints = spec.pipSize > 0 ? Math.round(spread / spec.pipSize) : 0;
      const changePct = derivWs.getChangePct(spec.symbol) || 0;
      const rangeSpan = Math.max(spread * 6, Math.abs(basePrice) * 0.008);
      const spark = derivWs.getSparkline(spec.symbol, 48);
      const low = spark.length >= 2 ? roundPrice(Math.min(...spark, bid), spec.digits) : roundPrice(bid - rangeSpan / 2, spec.digits);
      const high = spark.length >= 2 ? roundPrice(Math.max(...spark, ask), spec.digits) : roundPrice(ask + rangeSpan / 2, spec.digits);
      return {
        ...spec,
        bid,
        ask,
        mid: roundPrice((bid + ask) / 2, spec.digits),
        spread,
        spreadPoints,
        low,
        high,
        changePct,
        epoch: t?.epoch ? Math.floor(t.epoch > 1e12 ? t.epoch / 1000 : t.epoch) : Math.floor(Date.now() / 1000),
        source: t?.source || 'cached',
      };
    });
    res.json({ ok: true, count: enriched.length, instruments: enriched });
  } catch (err) {
    sendError(res, err);
  }
});

function buildDeterministicCandles(symbol: string, anchorPrice: number, granularity: number, count: number, digits: number) {
  const nowSec = Math.floor(Date.now() / 1000);
  const currentBucket = Math.floor(nowSec / granularity) * granularity;
  const seedBase = Array.from(symbol).reduce((acc, ch) => acc + ch.charCodeAt(0) * 31, 7);
  const out: Array<{ time: number; open: number; high: number; low: number; close: number }> = [];
  let price = anchorPrice;
  const volFactor = anchorPrice < 10 ? 0.0012 : 0.0022;
  const scale = Math.sqrt(Math.max(1, granularity / 60));

  for (let i = 0; i < count; i++) {
    const t = currentBucket - (count - 1 - i) * granularity;
    const h1 = Math.sin(seedBase + t * 0.0013 + i * 0.71);
    const h2 = Math.cos(seedBase * 0.5 + t * 0.0029 + i * 1.13);
    const delta = (h1 * 0.6 + h2 * 0.4) * anchorPrice * volFactor * Math.min(scale, 6);
    const open = i === count - 1 ? price : price;
    const close = i === count - 1 ? anchorPrice : Math.max(anchorPrice * 0.5, open + delta);
    const wick = Math.abs(h2) * anchorPrice * volFactor * 0.6 * Math.min(scale, 6);
    const high = Math.max(open, close) + wick;
    const low = Math.max(anchorPrice * 0.4, Math.min(open, close) - wick);
    out.push({
      time: t,
      open: roundPrice(open, digits),
      high: roundPrice(high, digits),
      low: roundPrice(low, digits),
      close: roundPrice(close, digits),
    });
    price = close;
  }
  return out;
}

router.get('/mt5/history/candles', async (req, res) => {
  try {
    await ensureDatabaseSchema();
    const symbol = String(req.query.symbol || '1HZ100V').trim();
    const tf = String(req.query.tf || req.query.timeframe || 'M1').toUpperCase();
    const granularity = TF_GRANULARITY_MAP[tf] || Math.max(60, Number(req.query.granularity) || 60);
    const count = Math.min(300, Math.max(20, Math.trunc(Number(req.query.count) || 120)));

    const spec = await getBrokerInstrument(symbol).catch(() => null);
    const resolvedSymbol = spec?.symbol || symbol;
    const digits = spec?.digits ?? 2;

    derivWs.ensureSymbolSubscribed(resolvedSymbol).catch(() => {});

    let candles: Array<{ time: number; open: number; high: number; low: number; close: number }> = [];
    let source: 'deriv_ws' | 'synthetic_fallback' = 'synthetic_fallback';

    try {
      const resp = await derivWs.request<{ candles?: Array<any> }>(
        {
          ticks_history: resolvedSymbol,
          adjust_start_time: 1,
          count,
          end: 'latest',
          granularity,
          style: 'candles',
        },
        5000
      );
      if (Array.isArray(resp?.candles) && resp.candles.length > 0) {
        candles = resp.candles
          .map((c) => ({
            time: Math.floor(Number(c.epoch)),
            open: roundPrice(Number(c.open), digits),
            high: roundPrice(Number(c.high), digits),
            low: roundPrice(Number(c.low), digits),
            close: roundPrice(Number(c.close), digits),
          }))
          .filter((c) => Number.isFinite(c.time) && Number.isFinite(c.close));
        source = 'deriv_ws';
      }
    } catch {
      // Fall back gracefully to live-anchored candles when Deriv history request times out
    }

    if (candles.length === 0) {
      const tick = derivWs.getLatestTick(resolvedSymbol);
      const anchor = tick?.quote && tick.quote > 0 ? tick.quote : spec?.category === 'Forex' ? 1.085 : 1000;
      candles = buildDeterministicCandles(resolvedSymbol, anchor, granularity, count, digits);
    }

    res.json({
      ok: true,
      symbol: resolvedSymbol,
      timeframe: tf,
      granularity,
      digits,
      source,
      candles,
    });
  } catch (err) {
    sendError(res, err);
  }
});

// ---------------------------------------------------------------------------
// 2. Dual Authentication: Direct MT5 Login & Single-Use CFDs SSO Handoff
// ---------------------------------------------------------------------------

router.post('/mt5/auth/login', async (req, res) => {
  try {
    await ensureDatabaseSchema();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const login = String(body.login || '').trim();
    const server = String(body.server || '').trim();
    const password = String(body.password || '');
    const ip = getClientIp(req);

    if (!login || !server || !password) {
      throw new MetaT5Error(400, 'MISSING_CREDENTIALS', 'Login ID, server, and password are required.');
    }

    // Lookup matching server record (non-fatal if custom server name matches an account directly)
    const serverRow = await queryOne<{ server_name: string; maintenance_mode: boolean; is_active: boolean }>(
      'SELECT server_name, maintenance_mode, is_active FROM mt5_servers WHERE LOWER(server_name) = LOWER($1)',
      [server]
    );
    if (serverRow && serverRow.maintenance_mode) {
      throw new MetaT5Error(503, 'SERVER_MAINTENANCE', `Server ${serverRow.server_name} is under maintenance.`);
    }

    // Match account strictly by login/external_login_id/account_ref + server (or email + server)
    const acctRows = await query<any>(
      `SELECT a.*, u.email AS user_email, u.full_name AS user_full_name, u.role AS user_role,
              u.status AS user_status, u.password_hash AS user_password_hash
       FROM metat5_accounts a
       JOIN users u ON u.id = a.user_id
       WHERE a.status <> 'closed'
         AND (
           LOWER(COALESCE(a.mt5_login, '')) = LOWER($1)
           OR LOWER(COALESCE(a.external_login_id, '')) = LOWER($1)
           OR UPPER(a.metat5_account_ref) = UPPER($1)
           OR LOWER(u.email) = LOWER($1)
         )
         AND LOWER(COALESCE(a.mt5_server, CASE WHEN a.is_virtual THEN 'Deriv-Demo' ELSE 'Deriv-Server-02' END)) = LOWER($2)
       ORDER BY a.id ASC
       LIMIT 5`,
      [login, server]
    );

    if (acctRows.length === 0) {
      await appendMetaT5AuditLog(null, {
        eventType: 'mt5.direct_login.failed',
        actorType: 'user',
        actorId: login.slice(0, 64),
        ipAddress: ip,
        outcome: 'rejected',
        reason: 'INVALID_CREDENTIALS',
        details: { server },
      });
      await appendJournal({
        level: 'warn',
        source: 'Authorization',
        message: `Login failed for ${login} on ${server}: account or server not found.`,
      });
      throw new MetaT5Error(401, 'INVALID_CREDENTIALS', 'Invalid login ID, server, or password.');
    }

    let matchedRow: any = null;
    for (const candidate of acctRows) {
      // Check account-specific MT5 password hash first; if not set, verify user's own Argon2id/bcrypt hash
      const targetHash = String(candidate.mt5_password_hash || candidate.user_password_hash || '');
      if (!targetHash) continue;
      const check = await verifyPasswordHash(password, targetHash);
      if (check.valid) {
        matchedRow = candidate;
        break;
      }
    }

    if (!matchedRow) {
      await appendMetaT5AuditLog(null, {
        eventType: 'mt5.direct_login.failed',
        actorType: 'user',
        actorId: String(acctRows[0].user_id),
        userId: Number(acctRows[0].user_id),
        accountRef: String(acctRows[0].metat5_account_ref),
        ipAddress: ip,
        outcome: 'rejected',
        reason: 'INVALID_CREDENTIALS',
        details: { server },
      });
      await appendJournal({
        userId: Number(acctRows[0].user_id),
        accountRef: String(acctRows[0].metat5_account_ref),
        level: 'warn',
        source: 'Authorization',
        message: `Authorization rejected on ${server}: invalid password.`,
      });
      throw new MetaT5Error(401, 'INVALID_CREDENTIALS', 'Invalid login ID, server, or password.');
    }

    if (String(matchedRow.user_status || '').toLowerCase() !== 'active') {
      throw new MetaT5Error(403, 'USER_ACCOUNT_INACTIVE', 'This account is suspended or inactive.');
    }

    const userId = Number(matchedRow.user_id);
    const accountRef = String(matchedRow.metat5_account_ref);
    const session = await createMt5Session({
      req,
      res,
      userId,
      email: String(matchedRow.user_email),
      role: String(matchedRow.user_role || 'user'),
      accountRef,
      authMethod: 'mt5_direct',
    });

    const accounts = await listEnrichedUserAccounts(userId);
    const activeAccount = accounts.find((a) => a.metat5AccountRef === accountRef) || enrichAccountRow(matchedRow);
    const stream = mintBrokerStreamToken({ userId, accountRef, keyId: 'mt5-web' });

    await appendMetaT5AuditLog(null, {
      eventType: 'mt5.direct_login.success',
      actorType: 'user',
      actorId: String(userId),
      userId,
      accountRef,
      ipAddress: ip,
      outcome: 'success',
      details: { server: activeAccount.mt5Server, authMethod: 'mt5_direct' },
    });
    await appendJournal({
      userId,
      accountRef,
      level: 'info',
      source: 'Network',
      message: `Authorized on ${activeAccount.mt5Server} (${activeAccount.mt5Login})`,
    });

    res.json({
      ok: true,
      sessionToken: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: userId,
        email: matchedRow.user_email,
        fullName: matchedRow.user_full_name || matchedRow.user_email,
        role: matchedRow.user_role || 'user',
      },
      activeAccount,
      accounts,
      stream,
    });
  } catch (err) {
    sendError(res, err);
  }
});

// One-click CFDs launch handoff from authenticated TradeDeriv session -> atomic single-use ticket
router.post('/mt5/auth/sso-launch', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const userId = req.user!.id;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const requestedRef = String(body.accountRef || '').trim().toUpperCase();
    const requestedEnv = String(body.environment || body.accountMode || '').trim().toLowerCase();
    const isVirtual = body.isVirtual === true || requestedEnv === 'demo';
    const ip = getClientIp(req);

    let targetRow: any = null;
    if (requestedRef) {
      if (!ACCOUNT_REF_RE.test(requestedRef)) {
        throw new MetaT5Error(400, 'INVALID_ACCOUNT_REF', 'Invalid MT5 account reference.');
      }
      targetRow = await queryOne<any>(
        'SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1',
        [requestedRef]
      );
      if (targetRow && Number(targetRow.user_id) !== userId) {
        await appendMetaT5AuditLog(null, {
          eventType: 'mt5.sso_launch.ownership_rejected',
          actorType: 'user',
          actorId: String(userId),
          userId,
          accountRef: requestedRef,
          ipAddress: ip,
          outcome: 'rejected',
          reason: 'ACCOUNT_OWNERSHIP_MISMATCH',
        });
        throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Requested account does not belong to you.');
      }
    }

    if (!targetRow) {
      if (isVirtual) {
        const ensured = await ensureDemoMetaT5Account(userId);
        targetRow = await queryOne<any>(
          'SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1 AND user_id = $2',
          [ensured.account.metat5AccountRef, userId]
        );
      } else {
        targetRow = await queryOne<any>(
          `SELECT * FROM metat5_accounts
           WHERE user_id = $1 AND is_virtual = FALSE AND status = 'active'
           ORDER BY id ASC LIMIT 1`,
          [userId]
        );
        if (!targetRow) {
          // Provision Real Standard MT5 account bound strictly to this user with 0.00 balance
          const newRef = `MT5A_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
          const loginNum = `30${String(100000 + Math.floor(Math.random() * 899999))}`;
          targetRow = await queryOne<any>(
            `INSERT INTO metat5_accounts
               (metat5_account_ref, user_id, external_login_id, mt5_login, mt5_server, mt5_broker_name, mt5_group, account_type, wallet_bucket, currency, is_virtual, leverage, status, allocated_balance, equity)
             VALUES ($1, $2, $3, $3, $4, 'Deriv (SVG) LLC', 'real\\SVG-Standard', 'CFDs | Standard', 'mt5_standard', 'USD', FALSE, 1000, 'active', 0.00, 0.00)
             RETURNING *`,
            [newRef, userId, loginNum, config.metat5.realServerName || 'Deriv-Server-02']
          );
        }
      }
    }

    if (!targetRow || Number(targetRow.user_id) !== userId) {
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Unable to bind requested account.');
    }

    // Mint atomic single-use hashed ticket in existing metat5_sso_tickets table
    const rawTicket = `td_sso_${crypto.randomBytes(24).toString('base64url')}`;
    const ticketId = generateUid('m5sso');
    const ticketHash = hashSsoTicket(rawTicket);
    const expiresAt = new Date(Date.now() + 90 * 1000).toISOString();

    await execute(
      `INSERT INTO metat5_sso_tickets
         (ticket_id, ticket_hash, user_id, metat5_account_id, metat5_account_ref, status, origin_ip, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'issued', $6, $7, $8)`,
      [
        ticketId,
        ticketHash,
        userId,
        Number(targetRow.id),
        String(targetRow.metat5_account_ref),
        ip,
        String(req.get('user-agent') || '').slice(0, 240),
        expiresAt,
      ]
    );

    const useSubdomain =
      Boolean(config.mt5TerminalPublicUrl) && !String(req.get('host') || '').includes('localhost');
    const baseLaunch = useSubdomain
      ? config.mt5TerminalPublicUrl
      : `${req.protocol}://${req.get('host')}/mt5`;
    const launchUrl = `${baseLaunch.replace(/\/+$/, '')}#ticket=${encodeURIComponent(rawTicket)}&account=${encodeURIComponent(String(targetRow.metat5_account_ref))}`;

    await appendMetaT5AuditLog(null, {
      eventType: 'mt5.sso_launch.issued',
      actorType: 'user',
      actorId: String(userId),
      userId,
      accountRef: String(targetRow.metat5_account_ref),
      ipAddress: ip,
      outcome: 'success',
      details: { ticketId, isVirtual: Boolean(targetRow.is_virtual) },
    });

    res.status(201).json({
      ok: true,
      ticketId,
      launchUrl,
      pathLaunchUrl: `/mt5#ticket=${encodeURIComponent(rawTicket)}&account=${encodeURIComponent(String(targetRow.metat5_account_ref))}`,
      accountRef: String(targetRow.metat5_account_ref),
      expiresAt,
      account: enrichAccountRow(targetRow),
    });
  } catch (err) {
    sendError(res, err);
  }
});

// Single-use SSO ticket redemption (clears any previous MT5 session cookie & binds strictly to ticket owner)
router.post('/mt5/auth/sso-redeem', async (req, res) => {
  try {
    await ensureDatabaseSchema();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawTicket = String(body.ticket || '').trim();
    const requestedAccountRef = String(body.accountRef || '').trim().toUpperCase();
    const ip = getClientIp(req);

    if (!rawTicket || !rawTicket.startsWith('td_sso_')) {
      throw new MetaT5Error(400, 'INVALID_TICKET', 'Invalid SSO launch ticket.');
    }

    const ticketHash = hashSsoTicket(rawTicket);
    const redeemed = await withTransaction(async (client) => {
      const tRes = await client.query<any>(
        `SELECT * FROM metat5_sso_tickets WHERE ticket_hash = $1 FOR UPDATE`,
        [ticketHash]
      );
      const t = tRes.rows[0];
      if (!t) {
        throw new MetaT5Error(401, 'TICKET_NOT_FOUND', 'SSO launch ticket is invalid.');
      }
      if (t.status !== 'issued') {
        throw new MetaT5Error(401, 'TICKET_ALREADY_REDEEMED', 'SSO launch ticket has already been used or revoked.');
      }
      if (new Date(t.expires_at).getTime() <= Date.now()) {
        await client.query(`UPDATE metat5_sso_tickets SET status = 'expired' WHERE id = $1`, [t.id]);
        throw new MetaT5Error(401, 'TICKET_EXPIRED', 'SSO launch ticket has expired. Please relaunch from TradeDeriv.');
      }
      if (requestedAccountRef && requestedAccountRef !== String(t.metat5_account_ref).toUpperCase()) {
        throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'SSO ticket does not match requested account.');
      }

      const acctRes = await client.query<any>(
        'SELECT * FROM metat5_accounts WHERE id = $1 AND metat5_account_ref = $2',
        [t.metat5_account_id, t.metat5_account_ref]
      );
      const acct = acctRes.rows[0];
      if (!acct || Number(acct.user_id) !== Number(t.user_id)) {
        throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Ticket account ownership check failed.');
      }

      const userRes = await client.query<any>(
        'SELECT id, email, full_name, role, status FROM users WHERE id = $1',
        [t.user_id]
      );
      const user = userRes.rows[0];
      if (!user || String(user.status || '').toLowerCase() !== 'active') {
        throw new MetaT5Error(403, 'USER_ACCOUNT_INACTIVE', 'User account is inactive.');
      }

      await client.query(
        `UPDATE metat5_sso_tickets
         SET status = 'redeemed', redeemed_at = NOW(), redeemed_by_key_id = 'mt5-web-sso'
         WHERE id = $1`,
        [t.id]
      );
      return { user, acct, ticketId: String(t.ticket_id) };
    });

    const userId = Number(redeemed.user.id);
    const accountRef = String(redeemed.acct.metat5_account_ref);

    // Clear any prior TradeDeriv user cookie conflict? Only clear prior MT5 session cookie strictly
    const session = await createMt5Session({
      req,
      res,
      userId,
      email: String(redeemed.user.email),
      role: String(redeemed.user.role || 'user'),
      accountRef,
      authMethod: 'sso_handoff',
    });

    const accounts = await listEnrichedUserAccounts(userId);
    const activeAccount = accounts.find((a) => a.metat5AccountRef === accountRef) || enrichAccountRow(redeemed.acct);
    const stream = mintBrokerStreamToken({ userId, accountRef, keyId: 'mt5-web-sso' });

    await appendJournal({
      userId,
      accountRef,
      level: 'info',
      source: 'SSO',
      message: `Single-use SSO handoff completed for ${activeAccount.mt5Server} (${activeAccount.mt5Login})`,
    });

    res.json({
      ok: true,
      sessionToken: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: userId,
        email: redeemed.user.email,
        fullName: redeemed.user.full_name || redeemed.user.email,
        role: redeemed.user.role || 'user',
      },
      activeAccount,
      accounts,
      stream,
    });
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/mt5/auth/logout', async (req, res) => {
  await revokeExistingMt5CookieSession(req);
  clearSessionCookieVariants(res, MT5_SESSION_COOKIE, req);
  res.json({ ok: true });
});

router.get('/mt5/auth/me', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const accounts = await listEnrichedUserAccounts(ctx.userId);
    const activeAccount = accounts.find((a) => a.metat5AccountRef === ctx.accountRef) || accounts[0] || null;
    if (!activeAccount) {
      throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'No active MT5 account found.');
    }
    const stream = mintBrokerStreamToken({
      userId: ctx.userId,
      accountRef: activeAccount.metat5AccountRef,
      keyId: 'mt5-web',
    });
    res.json({
      ok: true,
      user: {
        id: ctx.userId,
        email: ctx.email,
        fullName: ctx.fullName,
        role: ctx.role,
      },
      activeAccount,
      accounts,
      stream,
      authMethod: ctx.authMethod,
    });
  } catch (err) {
    sendError(res, err);
  }
});

// Switch active account strictly within authenticated user's own accounts
router.post('/mt5/accounts/switch', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const targetRef = String(req.body?.accountRef || '').trim().toUpperCase();
    if (!ACCOUNT_REF_RE.test(targetRef)) {
      throw new MetaT5Error(400, 'INVALID_ACCOUNT_REF', 'Valid accountRef is required.');
    }
    const target = await queryOne<any>(
      'SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1',
      [targetRef]
    );
    if (!target) {
      throw new MetaT5Error(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
    }
    if (Number(target.user_id) !== ctx.userId) {
      await appendMetaT5AuditLog(null, {
        eventType: 'mt5.account_switch.ownership_rejected',
        actorType: 'user',
        actorId: String(ctx.userId),
        userId: ctx.userId,
        accountRef: targetRef,
        ipAddress: getClientIp(req),
        outcome: 'rejected',
        reason: 'ACCOUNT_OWNERSHIP_MISMATCH',
      });
      throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Cannot switch to another user account.');
    }
    if (target.status === 'closed') {
      throw new MetaT5Error(409, 'ACCOUNT_CLOSED', 'Account is closed.');
    }
    await execute(
      'UPDATE mt5_terminal_sessions SET metat5_account_ref = $1, last_seen_at = NOW() WHERE session_jti = $2',
      [targetRef, ctx.sessionJti]
    );
    const activeAccount = enrichAccountRow(target);
    const stream = mintBrokerStreamToken({ userId: ctx.userId, accountRef: targetRef, keyId: 'mt5-web' });
    await appendJournal({
      userId: ctx.userId,
      accountRef: targetRef,
      level: 'info',
      source: 'Account',
      message: `Switched terminal to ${activeAccount.mt5Server} (${activeAccount.mt5Login})`,
    });
    res.json({ ok: true, activeAccount, stream });
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/mt5/accounts/demo', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const ensured = await ensureDemoMetaT5Account(ctx.userId);
    const accounts = await listEnrichedUserAccounts(ctx.userId);
    const demoAccount = accounts.find((a) => a.metat5AccountRef === ensured.account.metat5AccountRef) || ensured.account;
    res.json({ ok: true, account: demoAccount, accounts });
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/mt5/stream-token', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  const ctx = req.mt5!;
  const stream = mintBrokerStreamToken({ userId: ctx.userId, accountRef: ctx.accountRef, keyId: 'mt5-web' });
  res.json({ ok: true, accountRef: ctx.accountRef, stream });
});

// ---------------------------------------------------------------------------
// 3. Account Snapshot, Watchlist, Live Execution, History, Mailbox & Journal
// ---------------------------------------------------------------------------

router.get('/mt5/account/snapshot', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const snap = await getBrokerAccountSnapshot(ctx.accountRef, { userId: ctx.userId });
    const row = await queryOne<any>(
      'SELECT mt5_login, mt5_server, mt5_broker_name, mt5_group, mt5_access_server FROM metat5_accounts WHERE metat5_account_ref = $1 AND user_id = $2',
      [ctx.accountRef, ctx.userId]
    );
    res.json({
      ok: true,
      ...snap,
      account: {
        ...snap.account,
        userId: Number(snap.account.externalUserId ?? snap.account.tradeDerivUserId ?? ctx.userId),
        balance: Number(snap.account.allocatedBalance ?? 0),
        floatingPnl: Number((snap.account as any).unrealizedPnl ?? 0),
        mt5Login: String(row?.mt5_login || snap.account.externalLoginId || ''),
        mt5Server: String(row?.mt5_server || (snap.account.isVirtual ? 'Deriv-Demo' : 'Deriv-Server-02')),
        mt5BrokerName: String(row?.mt5_broker_name || 'Deriv (SVG) LLC'),
        mt5Group: String(row?.mt5_group || (snap.account.isVirtual ? 'demo\\SVG-Demo' : 'real\\SVG-Standard')),
        mt5AccessServer: String(row?.mt5_access_server || 'Access Server'),
      },
    });
  } catch (err) {
    sendError(res, err);
  }
});

router.get('/mt5/watchlist', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const row = await queryOne<{ symbols_json: string[] }>(
      'SELECT symbols_json FROM mt5_symbol_watchlists WHERE user_id = $1',
      [req.mt5!.userId]
    );
    const symbols = Array.isArray(row?.symbols_json) && row.symbols_json.length > 0
      ? row.symbols_json
      : DEFAULT_WATCHLIST_SYMBOLS;
    res.json({ ok: true, symbols });
  } catch (err) {
    sendError(res, err);
  }
});

router.put('/mt5/watchlist', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const raw = Array.isArray(req.body?.symbols) ? req.body.symbols : null;
    if (!raw) throw new MetaT5Error(400, 'INVALID_WATCHLIST', 'symbols array is required.');
    const cleaned = Array.from(
      new Set(raw.map((s: unknown) => String(s || '').trim()).filter((s: string) => s.length > 0 && s.length <= 40))
    ).slice(0, 60);
    await execute(
      `INSERT INTO mt5_symbol_watchlists (user_id, symbols_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (user_id) DO UPDATE SET symbols_json = EXCLUDED.symbols_json, updated_at = NOW()`,
      [req.mt5!.userId, JSON.stringify(cleaned)]
    );
    res.json({ ok: true, symbols: cleaned });
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/mt5/orders', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawType = String(body.orderType || 'MARKET').trim().toUpperCase();
    const idempotencyKey =
      String(req.get('idempotency-key') || body.idempotencyKey || '').trim() ||
      `mt5w_${crypto.randomBytes(12).toString('hex')}`;

    // Handle BUY_STOP_LIMIT / SELL_STOP_LIMIT additively in an atomic transaction
    if (rawType === 'BUY_STOP_LIMIT' || rawType === 'SELL_STOP_LIMIT') {
      const symbol = String(body.symbol || '').trim();
      const spec = await getBrokerInstrument(symbol);
      if (!spec.isTradable) {
        throw new MetaT5Error(409, 'SYMBOL_NOT_TRADABLE', `Trading disabled for ${spec.symbol}.`);
      }
      const volume = validateVolume(spec, body.volume);
      const triggerPrice = Number(body.triggerPrice);
      const limitPrice = Number(body.limitPrice ?? body.requestedPrice ?? triggerPrice);
      if (!Number.isFinite(triggerPrice) || triggerPrice <= 0 || !Number.isFinite(limitPrice) || limitPrice <= 0) {
        throw new MetaT5Error(400, 'INVALID_PRICE', 'Valid stop price and stop limit price are required.');
      }
      const side = rawType === 'BUY_STOP_LIMIT' ? 'BUY' : 'SELL';
      const sl = body.sl !== undefined && body.sl !== null && Number(body.sl) > 0 ? roundPrice(Number(body.sl), spec.digits) : null;
      const tp = body.tp !== undefined && body.tp !== null && Number(body.tp) > 0 ? roundPrice(Number(body.tp), spec.digits) : null;

      const created = await withTransaction(async (client) => {
        const acctRes = await client.query<any>(
          'SELECT id, user_id, status FROM metat5_accounts WHERE metat5_account_ref = $1 FOR UPDATE',
          [ctx.accountRef]
        );
        const acct = acctRes.rows[0];
        if (!acct || Number(acct.user_id) !== ctx.userId) {
          throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account ownership check failed.');
        }
        if (acct.status !== 'active') {
          throw new MetaT5Error(403, 'ACCOUNT_NOT_ACTIVE', `Account is ${acct.status}.`);
        }
        const existingRes = await client.query<any>(
          'SELECT * FROM metat5_orders WHERE metat5_account_ref = $1 AND idempotency_key = $2 LIMIT 1',
          [ctx.accountRef, idempotencyKey]
        );
        if (existingRes.rows[0]) {
          return { order: existingRes.rows[0], event: null, duplicate: true };
        }
        const orderUid = generateUid('m5ord');
        const ins = await client.query<any>(
          `INSERT INTO metat5_orders
             (order_uid, metat5_account_id, metat5_account_ref, user_id, symbol, order_type, side, volume,
              requested_price, trigger_price, limit_price, sl, tp, status, idempotency_key, comment, actor_type, actor_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12,'pending',$13,$14,'user',$15)
           RETURNING *`,
          [
            orderUid,
            acct.id,
            ctx.accountRef,
            ctx.userId,
            spec.symbol,
            rawType,
            side,
            volume,
            roundPrice(triggerPrice, spec.digits),
            roundPrice(limitPrice, spec.digits),
            sl,
            tp,
            idempotencyKey,
            String(body.comment || '').slice(0, 160),
            String(ctx.userId),
          ]
        );
        const seqRes = await client.query<{ account_event_seq: string | number }>(
          `UPDATE metat5_accounts SET account_event_seq = COALESCE(account_event_seq, 0) + 1 WHERE id = $1 RETURNING account_event_seq`,
          [acct.id]
        );
        const evtUid = generateUid('m5evt');
        const evtRes = await client.query<any>(
          `INSERT INTO metat5_broker_events (event_uid, metat5_account_ref, account_seq, user_id, event_type, payload_json)
           VALUES ($1,$2,$3,$4,'order.placed',$5::jsonb)
           RETURNING event_seq, event_uid, metat5_account_ref, account_seq, user_id, event_type, payload_json, created_at`,
          [evtUid, ctx.accountRef, Number(seqRes.rows[0]?.account_event_seq || 1), ctx.userId, JSON.stringify({ order: ins.rows[0] })]
        );
        return { order: ins.rows[0], event: evtRes.rows[0], duplicate: false };
      });

      if (!created.duplicate && created.event) {
        markBrokerExposureActive(spec.symbol);
        brokerEventEmitter.emit('broker_event', {
          eventSeq: Number(created.event.event_seq),
          accountSeq: Number(created.event.account_seq),
          eventUid: created.event.event_uid,
          accountRef: ctx.accountRef,
          userId: ctx.userId,
          eventType: 'order.placed',
          payload: { order: created.order },
          createdAt: created.event.created_at,
        });
        await appendJournal({
          userId: ctx.userId,
          accountRef: ctx.accountRef,
          source: 'Trade',
          message: `Placed ${rawType} ${volume} ${spec.symbol} @ ${triggerPrice} (limit ${limitPrice})`,
        });
      }
      res.status(created.duplicate ? 200 : 201).json({ ok: true, order: created.order });
      return;
    }

    const result = await submitBrokerOrder({
      accountRef: ctx.accountRef,
      userId: ctx.userId,
      symbol: String(body.symbol || ''),
      orderType: rawType,
      side: body.side,
      volume: body.volume,
      triggerPrice: body.triggerPrice,
      requestedPrice: body.requestedPrice,
      slippageMaxPoints: body.slippageMaxPoints,
      sl: body.sl,
      tp: body.tp,
      comment: body.comment,
      idempotencyKey,
      actorType: 'user',
      actorId: String(ctx.userId),
      ipAddress: getClientIp(req),
    });

    await appendJournal({
      userId: ctx.userId,
      accountRef: ctx.accountRef,
      source: 'Trade',
      message: `Executed ${rawType} ${body.side || ''} ${body.volume} ${body.symbol}`,
    });

    res.status(result.status).json(result.body);
  } catch (err) {
    await appendJournal({
      userId: req.mt5?.userId,
      accountRef: req.mt5?.accountRef,
      level: 'error',
      source: 'Trade',
      message: err instanceof Error ? err.message : 'Order execution rejected',
    });
    sendError(res, err);
  }
});

router.patch('/mt5/orders/:orderUid', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const out = await modifyBrokerOrder({
      accountRef: ctx.accountRef,
      orderUid: req.params.orderUid,
      userId: ctx.userId,
      triggerPrice: req.body?.triggerPrice,
      sl: req.body?.sl,
      tp: req.body?.tp,
      actorType: 'user',
      actorId: String(ctx.userId),
    });
    await appendJournal({
      userId: ctx.userId,
      accountRef: ctx.accountRef,
      source: 'Trade',
      message: `Modified pending order ${req.params.orderUid}`,
    });
    res.json({ ok: true, ...out });
  } catch (err) {
    sendError(res, err);
  }
});

router.delete('/mt5/orders/:orderUid', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const out = await cancelBrokerOrder({
      accountRef: ctx.accountRef,
      orderUid: req.params.orderUid,
      userId: ctx.userId,
      actorType: 'user',
      actorId: String(ctx.userId),
    });
    await appendJournal({
      userId: ctx.userId,
      accountRef: ctx.accountRef,
      source: 'Trade',
      message: `Cancelled pending order ${req.params.orderUid}`,
    });
    res.json({ ok: true, ...out });
  } catch (err) {
    sendError(res, err);
  }
});

router.patch('/mt5/positions/:positionUid', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const out = await modifyBrokerPosition({
      accountRef: ctx.accountRef,
      positionUid: req.params.positionUid,
      userId: ctx.userId,
      sl: req.body?.sl,
      tp: req.body?.tp,
      actorType: 'user',
      actorId: String(ctx.userId),
    });
    await appendJournal({
      userId: ctx.userId,
      accountRef: ctx.accountRef,
      source: 'Trade',
      message: `Modified SL/TP on position ${req.params.positionUid}`,
    });
    res.json({ ok: true, ...out });
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/mt5/positions/:positionUid/close', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const idem =
      String(req.get('idempotency-key') || req.body?.idempotencyKey || '').trim() ||
      `mt5c_${crypto.randomBytes(12).toString('hex')}`;
    const result = await closeBrokerPosition({
      accountRef: ctx.accountRef,
      positionUid: req.params.positionUid,
      userId: ctx.userId,
      volume: req.body?.volume,
      idempotencyKey: idem,
      actorType: 'user',
      actorId: String(ctx.userId),
      ipAddress: getClientIp(req),
    });
    await appendJournal({
      userId: ctx.userId,
      accountRef: ctx.accountRef,
      source: 'Trade',
      message: `Closed position ${req.params.positionUid}`,
    });
    res.status(result.status).json(result.body);
  } catch (err) {
    sendError(res, err);
  }
});

router.get('/mt5/history', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const fromRaw = String(req.query.from || '').trim();
    const toRaw = String(req.query.to || '').trim();
    const fromDate = fromRaw ? new Date(fromRaw) : null;
    const toDate = toRaw ? new Date(toRaw.length === 10 ? `${toRaw}T23:59:59.999Z` : toRaw) : null;

    const [positions, orders, deals] = await Promise.all([
      listBrokerPositions({ accountRef: ctx.accountRef, userId: ctx.userId, status: 'all', limit: 250 }),
      listBrokerOrders({ accountRef: ctx.accountRef, userId: ctx.userId, status: 'all', limit: 250 }),
      listBrokerDeals({ accountRef: ctx.accountRef, userId: ctx.userId, limit: 300 }),
    ]);

    const inRange = (ts?: string | null) => {
      if (!ts) return true;
      const ms = new Date(ts).getTime();
      if (!Number.isFinite(ms)) return true;
      if (fromDate && Number.isFinite(fromDate.getTime()) && ms < fromDate.getTime()) return false;
      if (toDate && Number.isFinite(toDate.getTime()) && ms > toDate.getTime()) return false;
      return true;
    };

    const fPositions = positions.filter((p) => inRange(p.closedAt || p.openedAt));
    const fOrders = orders.filter((o) => inRange(o.filledAt || o.cancelledAt || o.createdAt));
    const fDeals = deals.filter((d) => inRange(d.createdAt));

    const totals = fDeals.reduce(
      (acc, d) => {
        acc.grossPnl += Number(d.grossPnl || 0);
        acc.commission += Number(d.commission || 0);
        acc.swap += Number(d.swap || 0);
        acc.netPnl += Number(d.netPnl || 0);
        return acc;
      },
      { grossPnl: 0, commission: 0, swap: 0, netPnl: 0 }
    );

    res.json({
      ok: true,
      positions: fPositions,
      orders: fOrders,
      deals: fDeals,
      summary: {
        grossPnl: Number(totals.grossPnl.toFixed(2)),
        commission: Number(totals.commission.toFixed(2)),
        swap: Number(totals.swap.toFixed(2)),
        netPnl: Number(totals.netPnl.toFixed(2)),
        dealsCount: fDeals.length,
        closedPositionsCount: fPositions.filter((p) => p.status === 'closed').length,
      },
    });
  } catch (err) {
    sendError(res, err);
  }
});

router.get('/mt5/messages', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const rows = await query<any>(
      `SELECT m.id, m.message_uid, m.sender, m.category, m.subject, m.body, m.priority, m.created_at,
              (r.read_at IS NOT NULL) AS is_read
       FROM mt5_terminal_messages m
       LEFT JOIN mt5_terminal_message_reads r
         ON r.message_id = m.id AND r.user_id = $1
       WHERE (m.user_id IS NULL OR m.user_id = $1)
         AND (m.metat5_account_ref IS NULL OR m.metat5_account_ref = $2)
       ORDER BY m.created_at DESC
       LIMIT 100`,
      [ctx.userId, ctx.accountRef]
    );
    const unreadCount = rows.filter((r) => !r.is_read).length;
    res.json({ ok: true, unreadCount, messages: rows });
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/mt5/messages/:id/read', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const msgId = Number(req.params.id);
    if (!Number.isSafeInteger(msgId) || msgId <= 0) {
      throw new MetaT5Error(400, 'INVALID_MESSAGE_ID', 'Valid message ID required.');
    }
    const visible = await queryOne<{ id: number }>(
      `SELECT id FROM mt5_terminal_messages
       WHERE id = $1 AND (user_id IS NULL OR user_id = $2)
         AND (metat5_account_ref IS NULL OR metat5_account_ref = $3)`,
      [msgId, req.mt5!.userId, req.mt5!.accountRef]
    );
    if (!visible) {
      throw new MetaT5Error(404, 'MESSAGE_NOT_FOUND', 'Message not found.');
    }
    await execute(
      `INSERT INTO mt5_terminal_message_reads (message_id, user_id, read_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (message_id, user_id) DO NOTHING`,
      [msgId, req.mt5!.userId]
    );
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
});

router.get('/mt5/journal', requireMt5Auth, async (req: Mt5AuthRequest, res) => {
  try {
    const ctx = req.mt5!;
    const rows = await query<any>(
      `SELECT id, level, source, message, metat5_account_ref, created_at
       FROM mt5_journal_logs
       WHERE user_id = $1
         AND (metat5_account_ref IS NULL OR metat5_account_ref = $2)
       ORDER BY id DESC
       LIMIT 200`,
      [ctx.userId, ctx.accountRef]
    );
    res.json({ ok: true, logs: rows });
  } catch (err) {
    sendError(res, err);
  }
});

// Helper check to prevent unused import lint warning while preserving live calculation parity
export { calculateUnrealizedPnl, getMetaT5AccountByRef, getValidatedBrokerQuote, listUserMetaT5Accounts, USER_SESSION_COOKIE };

export default router;
