import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { queryOne, requireDb, withTransaction } from '../db.ts';
import {
  requireAuth,
  setStrictNoCacheHeaders,
  type AuthRequest,
} from '../middleware/auth.ts';
import { sha256Hex } from '../validation.ts';
import {
  getMetat5BindCookieOptions,
  getMetat5Config,
  isValidMetat5TargetUrl,
  METAT5_BIND_COOKIE,
  readOrCreateBindNonce,
  recordMetat5Audit,
  requireMetat5ServiceAuth,
  safeEqualStrings,
  signMetat5SsoAssertion,
} from '../metat5-security.ts';
import {
  buildAccountSummaryInTx,
  cancelPendingMetat5Order,
  closeMetat5Position,
  createPendingMetat5Order,
  getMetat5AccountSummary,
  getOrEnsureMetat5AccountInTx,
  listMetat5Ledger,
  listMetat5Orders,
  listMetat5Positions,
  modifyMetat5Position,
  modifyPendingMetat5Order,
  normalizeAccountMode,
  normalizeBucket,
  openMetat5Position,
  reconcileMetat5Account,
  syncAllocationInTx,
  verifyAndDebitAllocationInTx,
  type AccountMode,
  type CfdBucket,
  type OrderSide,
  type PendingOrderType,
} from '../metat5-service.ts';

const router = Router();

function parsePositiveInt(raw: unknown): number | null {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

function clientIp(req: Request): string {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (xf || req.ip || req.socket?.remoteAddress || '').slice(0, 120);
}

function clientUa(req: Request): string {
  return String(req.headers['user-agent'] || '').slice(0, 240);
}

function isServiceErrorForbidden(msg: string): boolean {
  return /^forbidden\b/i.test(msg);
}

function isServiceErrorNotFound(msg: string): boolean {
  return /not found/i.test(msg);
}

function sendServiceError(res: Response, err: unknown, fallback = 'Request failed') {
  const msg = err instanceof Error ? err.message : fallback;
  const status = isServiceErrorForbidden(msg)
    ? 403
    : isServiceErrorNotFound(msg)
      ? 404
      : /already closed|already cancelled|already filled|conflict/i.test(msg)
        ? 409
        : 400;
  res.status(status).json({ error: msg });
}

function verifySameOriginBrowserRequest(req: Request): boolean {
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return true; // non-CORS same-origin or server probe; session cookie still required
  try {
    const o = new URL(origin);
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    return Boolean(reqHost) && o.host.toLowerCase() === reqHost;
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* Browser-Facing Endpoints (Authenticated TRADE DERIV user session)          */
/* -------------------------------------------------------------------------- */

router.post('/metat5/sso/launch', requireAuth, requireDb, async (req: AuthRequest, res) => {
  setStrictNoCacheHeaders(res);

  if (!verifySameOriginBrowserRequest(req)) {
    await recordMetat5Audit({
      userId: req.user?.id ?? null,
      eventType: 'sso_launch',
      outcome: 'denied',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      details: { reason: 'origin_mismatch' },
    });
    res.status(403).json({ error: 'Cross-origin SSO launch request rejected.' });
    return;
  }

  const cfg = getMetat5Config();
  if (!cfg.configured) {
    res.status(503).json({
      error: 'METAT5 SSO is not configured yet. Set METAT5_SSO_SHARED_SECRET (24+ chars) on both services.',
      code: 'METAT5_SSO_NOT_CONFIGURED',
    });
    return;
  }

  const userId = req.user!.id;
  const userRow = await queryOne<{
    id: number;
    email: string;
    full_name: string | null;
    status: string | null;
  }>('SELECT id, email, full_name, status FROM users WHERE id = $1', [userId]);

  if (!userRow || (userRow.status && ['suspended', 'banned', 'closed'].includes(userRow.status.toLowerCase()))) {
    await recordMetat5Audit({
      userId,
      eventType: 'sso_launch',
      outcome: 'denied',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      details: { reason: 'account_inactive', status: userRow?.status || 'missing' },
    });
    res.status(403).json({ error: 'Account is not eligible to launch the CFDs terminal.' });
    return;
  }

  const accountMode: AccountMode = normalizeAccountMode(req.body?.accountMode);
  const bucket: CfdBucket = normalizeBucket(req.body?.bucket);

  const code = crypto.randomBytes(32).toString('base64url');
  const state = crypto.randomBytes(24).toString('base64url');
  const jti = crypto.randomUUID();
  const bindNonce = readOrCreateBindNonce(req, res);

  const codeHash = sha256Hex(code);
  const stateHash = sha256Hex(state);
  const bindHash = sha256Hex(bindNonce);

  const launchUrlObj = new URL(cfg.baseUrl + '/');
  launchUrlObj.searchParams.set('sso_code', code);
  launchUrlObj.searchParams.set('state', state);
  launchUrlObj.searchParams.set('mode', accountMode);
  launchUrlObj.searchParams.set('bucket', bucket);
  const launchUrl = launchUrlObj.toString();

  if (!isValidMetat5TargetUrl(launchUrl)) {
    res.status(500).json({ error: 'Configured METAT5 target URL failed origin safety validation.' });
    return;
  }

  const expiresAt = new Date(Date.now() + cfg.ttlSec * 1000);

  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO metat5_sso_tickets (
        jti, user_id, code_hash, state_hash, browser_bind_hash,
        account_mode, bucket, issuer, audience, target_url, expires_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        jti,
        userId,
        codeHash,
        stateHash,
        bindHash,
        accountMode,
        bucket,
        cfg.issuer,
        cfg.audience,
        cfg.baseUrl,
        expiresAt.toISOString(),
      ]
    );
    await getOrEnsureMetat5AccountInTx(client, userId, accountMode, bucket);
  });

  await recordMetat5Audit({
    userId,
    eventType: 'sso_launch',
    outcome: 'success',
    ipAddress: clientIp(req),
    userAgent: clientUa(req),
    referenceId: jti,
    details: { accountMode, bucket, expiresAt: expiresAt.toISOString() },
  });

  // Never include JWT, email, secrets, or session tokens in the redirect URL or response body.
  res.json({
    launchUrl,
    expiresAt: expiresAt.toISOString(),
    state,
    accountMode,
    bucket,
    issuer: cfg.issuer,
    audience: cfg.audience,
  });
});

router.post('/metat5/sso/logout', requireAuth, requireDb, async (req: AuthRequest, res) => {
  setStrictNoCacheHeaders(res);
  const userId = req.user!.id;
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE metat5_sso_tickets
       SET revoked_at = NOW()
       WHERE user_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL`,
      [userId]
    );
  });

  const cookieOpts = getMetat5BindCookieOptions(req);
  res.clearCookie(METAT5_BIND_COOKIE, {
    httpOnly: cookieOpts.httpOnly,
    sameSite: cookieOpts.sameSite,
    secure: cookieOpts.secure,
    path: cookieOpts.path,
  });

  await recordMetat5Audit({
    userId,
    eventType: 'sso_logout',
    outcome: 'success',
    ipAddress: clientIp(req),
    userAgent: clientUa(req),
  });

  res.json({ ok: true });
});

router.get('/metat5/account/summary', requireAuth, requireDb, async (req: AuthRequest, res) => {
  setStrictNoCacheHeaders(res);
  try {
    const mode = normalizeAccountMode(req.query.mode);
    const bucket = normalizeBucket(req.query.bucket);
    const cfg = getMetat5Config();
    const summary = await getMetat5AccountSummary(req.user!.id, mode, bucket);
    res.json({
      account: summary,
      metat5Url: cfg.baseUrl,
      ssoConfigured: cfg.configured,
    });
  } catch (err) {
    sendServiceError(res, err, 'Failed to load CFD account summary.');
  }
});

router.get('/metat5/account/ledger', requireAuth, requireDb, async (req: AuthRequest, res) => {
  setStrictNoCacheHeaders(res);
  try {
    const limit = Number(req.query.limit || 50);
    const offset = Number(req.query.offset || 0);
    const result = await listMetat5Ledger(req.user!.id, limit, offset);
    res.json(result);
  } catch (err) {
    sendServiceError(res, err, 'Failed to load CFD ledger.');
  }
});

/* -------------------------------------------------------------------------- */
/* Server-to-Server Endpoints (HMAC-SHA256 authenticated METAT5 backend)      */
/* -------------------------------------------------------------------------- */

router.post('/metat5/sso/redeem', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const cfg = getMetat5Config();
  const code = String(req.body?.code || '').trim();
  const state = String(req.body?.state || '').trim();
  const bindNonce = req.body?.bindNonce !== undefined ? String(req.body.bindNonce || '').trim() : '';

  if (!code || !state || code.length > 256 || state.length > 256) {
    res.status(400).json({ error: 'Valid code and state are required.' });
    return;
  }

  const codeHash = sha256Hex(code);
  const stateHash = sha256Hex(state);

  const redeemed = await withTransaction(async (client) => {
    const consumeRes = await client.query<any>(
      `UPDATE metat5_sso_tickets
       SET consumed_at = NOW(), consumed_ip = $2, consumed_user_agent = $3
       WHERE code_hash = $1 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()
       RETURNING *`,
      [codeHash, clientIp(req), clientUa(req)]
    );
    const ticket = consumeRes.rows[0];
    if (!ticket) {
      const existing = await client.query<any>(
        'SELECT jti, user_id, consumed_at, revoked_at, expires_at FROM metat5_sso_tickets WHERE code_hash = $1',
        [codeHash]
      );
      const row = existing.rows[0];
      if (!row) return { ok: false as const, status: 401, code: 'TICKET_INVALID', error: 'Invalid SSO ticket.', userId: null };
      if (row.revoked_at) return { ok: false as const, status: 409, code: 'TICKET_REVOKED', error: 'SSO ticket has been revoked.', userId: Number(row.user_id) };
      if (row.consumed_at) return { ok: false as const, status: 409, code: 'TICKET_REPLAYED', error: 'SSO ticket has already been redeemed.', userId: Number(row.user_id) };
      return { ok: false as const, status: 401, code: 'TICKET_EXPIRED', error: 'SSO ticket has expired.', userId: Number(row.user_id) };
    }

    if (!safeEqualStrings(ticket.state_hash, stateHash)) {
      return {
        ok: false as const,
        status: 401,
        code: 'STATE_MISMATCH',
        error: 'SSO state validation failed.',
        userId: Number(ticket.user_id),
        jti: String(ticket.jti),
      };
    }

    if (bindNonce && !safeEqualStrings(ticket.browser_bind_hash, sha256Hex(bindNonce))) {
      return {
        ok: false as const,
        status: 401,
        code: 'BIND_MISMATCH',
        error: 'Browser binding check failed.',
        userId: Number(ticket.user_id),
        jti: String(ticket.jti),
      };
    }

    const userRes = await client.query<{
      id: number;
      email: string;
      full_name: string | null;
      deriv_client_id: string | null;
      demo_client_id: string | null;
      status: string | null;
    }>('SELECT id, email, full_name, deriv_client_id, demo_client_id, status FROM users WHERE id = $1', [
      ticket.user_id,
    ]);
    const user = userRes.rows[0];
    if (!user || (user.status && ['suspended', 'banned', 'closed'].includes(user.status.toLowerCase()))) {
      return {
        ok: false as const,
        status: 403,
        code: 'USER_INACTIVE',
        error: 'User account is suspended or closed.',
        userId: Number(ticket.user_id),
        jti: String(ticket.jti),
      };
    }

    const mode = normalizeAccountMode(ticket.account_mode);
    const bucket = normalizeBucket(ticket.bucket);
    const acc = await getOrEnsureMetat5AccountInTx(client, user.id, mode, bucket);
    const { token: signedAssertion, expiresAt } = signMetat5SsoAssertion({
      secret: cfg.secret,
      issuer: cfg.issuer,
      audience: cfg.audience,
      ttlSec: cfg.ttlSec,
      jti: String(ticket.jti),
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name || user.email,
        clientId: mode === 'demo' ? user.demo_client_id || `DOT${user.id}` : user.deriv_client_id || `ROT${user.id}`,
      },
      accountMode: mode,
      bucket,
      currency: acc.currency || 'USD',
      stateHash: String(ticket.state_hash),
      bindHash: String(ticket.browser_bind_hash),
    });

    const accountSummary = await buildAccountSummaryInTx(client, acc);

    return {
      ok: true as const,
      signedAssertion,
      expiresAt: expiresAt.toISOString(),
      issuer: cfg.issuer,
      audience: cfg.audience,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name || user.email,
        clientId: mode === 'demo' ? user.demo_client_id || `DOT${user.id}` : user.deriv_client_id || `ROT${user.id}`,
        accountMode: mode,
        bucket,
      },
      account: accountSummary,
      jti: String(ticket.jti),
    };
  });

  if (!redeemed.ok) {
    await recordMetat5Audit({
      userId: redeemed.userId,
      eventType: 'sso_redeem',
      outcome: 'denied',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      referenceId: 'jti' in redeemed ? redeemed.jti : undefined,
      details: { code: redeemed.code },
    });
    res.status(redeemed.status).json({ error: redeemed.error, code: redeemed.code });
    return;
  }

  await recordMetat5Audit({
    userId: redeemed.user.id,
    eventType: 'sso_redeem',
    outcome: 'success',
    ipAddress: clientIp(req),
    userAgent: clientUa(req),
    referenceId: redeemed.jti,
    details: { accountMode: redeemed.user.accountMode, bucket: redeemed.user.bucket },
  });

  res.json({
    ok: true,
    signedAssertion: redeemed.signedAssertion,
    issuer: redeemed.issuer,
    audience: redeemed.audience,
    expiresAt: redeemed.expiresAt,
    user: redeemed.user,
    account: redeemed.account,
  });
});

router.get('/metat5/internal/account', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.query.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  try {
    const mode = normalizeAccountMode(req.query.mode);
    const bucket = normalizeBucket(req.query.bucket);
    const account = await getMetat5AccountSummary(userId, mode, bucket);
    res.json({ account });
  } catch (err) {
    sendServiceError(res, err, 'Failed to fetch account.');
  }
});

router.get('/metat5/internal/positions', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.query.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  try {
    const mode = req.query.mode ? normalizeAccountMode(req.query.mode) : undefined;
    const rawStatus = String(req.query.status || '').toUpperCase();
    const status = rawStatus === 'OPEN' || rawStatus === 'CLOSED' ? rawStatus : undefined;
    const positions = await listMetat5Positions(userId, mode, status);
    res.json({ positions });
  } catch (err) {
    sendServiceError(res, err, 'Failed to list positions.');
  }
});

router.get('/metat5/internal/orders', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.query.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  try {
    const mode = req.query.mode ? normalizeAccountMode(req.query.mode) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;
    const orders = await listMetat5Orders(userId, mode, status);
    res.json({ orders });
  } catch (err) {
    sendServiceError(res, err, 'Failed to list orders.');
  }
});

router.get('/metat5/internal/ledger', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.query.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  try {
    const limit = Number(req.query.limit || 100);
    const offset = Number(req.query.offset || 0);
    const result = await listMetat5Ledger(userId, limit, offset);
    res.json(result);
  } catch (err) {
    sendServiceError(res, err, 'Failed to list ledger.');
  }
});

router.post('/metat5/internal/positions/open', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.body?.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  try {
    const result = await openMetat5Position({
      userId,
      accountMode: normalizeAccountMode(req.body?.accountMode),
      bucket: normalizeBucket(req.body?.bucket),
      symbol: String(req.body?.symbol || ''),
      side: (String(req.body?.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY') as OrderSide,
      volume: Number(req.body?.volume),
      entryPrice: req.body?.entryPrice !== undefined ? Number(req.body.entryPrice) : undefined,
      slPrice: req.body?.slPrice !== undefined ? req.body.slPrice : undefined,
      tpPrice: req.body?.tpPrice !== undefined ? req.body.tpPrice : undefined,
      externalRef: req.body?.externalRef ? String(req.body.externalRef) : undefined,
    });
    await recordMetat5Audit({
      userId,
      eventType: 'position_open',
      outcome: 'success',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      referenceId: result.position?.position_uid,
      details: { symbol: result.position?.symbol, side: result.position?.side, volume: result.position?.volume_initial, duplicate: result.duplicate },
    });
    res.status(result.duplicate ? 200 : 201).json(result);
  } catch (err) {
    await recordMetat5Audit({
      userId,
      eventType: 'position_open',
      outcome: 'error',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      details: { error: err instanceof Error ? err.message : 'failed' },
    });
    sendServiceError(res, err, 'Failed to open position.');
  }
});

router.post('/metat5/internal/positions/:positionUid/modify', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.body?.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  try {
    const result = await modifyMetat5Position({
      userId,
      positionUid: String(req.params.positionUid || '').trim(),
      slPrice: req.body?.slPrice,
      tpPrice: req.body?.tpPrice,
    });
    await recordMetat5Audit({
      userId,
      eventType: 'position_modify',
      outcome: 'success',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      referenceId: String(req.params.positionUid || ''),
    });
    res.json(result);
  } catch (err) {
    sendServiceError(res, err, 'Failed to modify position.');
  }
});

router.post('/metat5/internal/positions/:positionUid/close', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.body?.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  try {
    const result = await closeMetat5Position({
      userId,
      positionUid: String(req.params.positionUid || '').trim(),
      closeVolume: req.body?.closeVolume !== undefined ? Number(req.body.closeVolume) : undefined,
      exitPrice: req.body?.exitPrice !== undefined ? Number(req.body.exitPrice) : undefined,
      externalRef: req.body?.externalRef ? String(req.body.externalRef) : undefined,
    });
    await recordMetat5Audit({
      userId,
      eventType: 'position_close',
      outcome: 'success',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      referenceId: String(req.params.positionUid || ''),
      details: { closedVolume: result.closedVolume, realizedPnl: result.realizedPnl, duplicate: result.duplicate },
    });
    res.json(result);
  } catch (err) {
    sendServiceError(res, err, 'Failed to close position.');
  }
});

router.post('/metat5/internal/orders', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.body?.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  try {
    const result = await createPendingMetat5Order({
      userId,
      accountMode: normalizeAccountMode(req.body?.accountMode),
      bucket: normalizeBucket(req.body?.bucket),
      symbol: String(req.body?.symbol || ''),
      orderType: String(req.body?.orderType || '').toUpperCase() as PendingOrderType,
      volume: Number(req.body?.volume),
      triggerPrice: Number(req.body?.triggerPrice),
      slPrice: req.body?.slPrice !== undefined ? req.body.slPrice : undefined,
      tpPrice: req.body?.tpPrice !== undefined ? req.body.tpPrice : undefined,
      externalRef: req.body?.externalRef ? String(req.body.externalRef) : undefined,
    });
    await recordMetat5Audit({
      userId,
      eventType: 'order_create',
      outcome: 'success',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      referenceId: result.order?.order_uid,
      details: { orderType: result.order?.order_type, symbol: result.order?.symbol, duplicate: result.duplicate },
    });
    res.status(result.duplicate ? 200 : 201).json(result);
  } catch (err) {
    sendServiceError(res, err, 'Failed to create pending order.');
  }
});

router.patch('/metat5/internal/orders/:orderUid', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.body?.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  try {
    const result = await modifyPendingMetat5Order({
      userId,
      orderUid: String(req.params.orderUid || '').trim(),
      triggerPrice: req.body?.triggerPrice !== undefined ? Number(req.body.triggerPrice) : undefined,
      slPrice: req.body?.slPrice,
      tpPrice: req.body?.tpPrice,
    });
    await recordMetat5Audit({
      userId,
      eventType: 'order_modify',
      outcome: 'success',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      referenceId: String(req.params.orderUid || ''),
    });
    res.json(result);
  } catch (err) {
    sendServiceError(res, err, 'Failed to modify order.');
  }
});

router.post('/metat5/internal/orders/:orderUid/cancel', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.body?.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  try {
    const result = await cancelPendingMetat5Order({
      userId,
      orderUid: String(req.params.orderUid || '').trim(),
      externalRef: req.body?.externalRef ? String(req.body.externalRef) : undefined,
    });
    await recordMetat5Audit({
      userId,
      eventType: 'order_cancel',
      outcome: 'success',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      referenceId: String(req.params.orderUid || ''),
    });
    res.json(result);
  } catch (err) {
    sendServiceError(res, err, 'Failed to cancel order.');
  }
});

router.post('/metat5/internal/reconcile', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.body?.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  try {
    const mode = normalizeAccountMode(req.body?.accountMode);
    const bucket = normalizeBucket(req.body?.bucket);
    const result = await reconcileMetat5Account(userId, mode, bucket);
    await recordMetat5Audit({
      userId,
      eventType: 'reconcile',
      outcome: 'success',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      details: { mode, bucket, drift: result.drift, balanced: result.balanced },
    });
    res.json(result);
  } catch (err) {
    sendServiceError(res, err, 'Reconciliation failed.');
  }
});

router.post('/metat5/internal/funds/transfer', requireMetat5ServiceAuth, requireDb, async (req, res) => {
  setStrictNoCacheHeaders(res);
  const userId = parsePositiveInt(req.body?.userId);
  if (!userId) {
    res.status(400).json({ error: 'Valid positive integer userId is required.' });
    return;
  }
  const direction = String(req.body?.direction || '').toLowerCase();
  if (direction !== 'in' && direction !== 'out') {
    res.status(400).json({ error: 'direction must be "in" or "out".' });
    return;
  }
  const mode = normalizeAccountMode(req.body?.accountMode);
  const bucket = normalizeBucket(req.body?.bucket);
  const amount = Number(req.body?.amount);
  const referenceId = String(req.body?.referenceId || '').trim().slice(0, 120);
  if (!Number.isFinite(amount) || amount <= 0 || !referenceId) {
    res.status(400).json({ error: 'Positive amount and unique referenceId are required.' });
    return;
  }

  try {
    const result = await withTransaction(async (client) => {
      if (direction === 'in') {
        const resIn = await syncAllocationInTx(client, {
          userId,
          mode,
          bucket,
          amount,
          currency: String(req.body?.currency || 'USD').toUpperCase().slice(0, 8),
          referenceId,
          idempotencyKey: `metat5-in:${referenceId}`,
          actor: 'metat5_service',
        });
        return { ok: true as const, duplicate: resIn.duplicate, account: resIn.account };
      }
      const resOut = await verifyAndDebitAllocationInTx(client, {
        userId,
        mode,
        bucket,
        amount,
        currency: String(req.body?.currency || 'USD').toUpperCase().slice(0, 8),
        referenceId,
        idempotencyKey: `metat5-out:${referenceId}`,
        actor: 'metat5_service',
      });
      if (!resOut.ok) {
        return { ok: false as const, error: resOut.error || 'Margin check failed.', account: resOut.account };
      }
      return { ok: true as const, duplicate: Boolean(resOut.duplicate), account: resOut.account };
    });

    if (!result.ok) {
      await recordMetat5Audit({
        userId,
        eventType: 'funds_transfer',
        outcome: 'denied',
        ipAddress: clientIp(req),
        userAgent: clientUa(req),
        referenceId,
        details: { direction, mode, bucket, amount, reason: result.error },
      });
      res.status(409).json({ error: result.error, code: 'MARGIN_LOCKED', account: result.account });
      return;
    }

    await recordMetat5Audit({
      userId,
      eventType: 'funds_transfer',
      outcome: 'success',
      ipAddress: clientIp(req),
      userAgent: clientUa(req),
      referenceId,
      details: { direction, mode, bucket, amount, duplicate: result.duplicate },
    });
    res.json(result);
  } catch (err) {
    sendServiceError(res, err, 'Funds transfer failed.');
  }
});

export default router;
