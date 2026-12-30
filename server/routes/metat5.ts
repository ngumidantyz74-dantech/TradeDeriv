import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { config } from '../config.ts';
import { requireDb } from '../db.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { ACCOUNT_REF_RE, verifyMetaT5Signature } from '../metat5/crypto.ts';
import {
  allocateFundsToMetaT5Account,
  appendMetaT5AuditLog,
  consumeRequestNonce,
  getMetaT5AccountByRef,
  issueMetaT5SsoTicket,
  listLedgerEntries,
  listReconciliationReports,
  listUserMetaT5Accounts,
  MetaT5Error,
  reconcileMetaT5Account,
  redeemMetaT5SsoTicket,
  revokeMetaT5SsoTicket,
  syncMetaT5MarginAndEquity,
  updateMetaT5AccountStatus,
  withdrawFundsFromMetaT5Account,
  type MetaT5AccountStatus,
  type MetaT5WalletBucket,
} from '../metat5/service.ts';

const router = Router();

interface MetaT5ServiceRequest extends Request {
  rawBody?: string;
  metat5KeyId?: string;
}

function getClientIp(req: Request): string {
  return String(req.ip || req.socket.remoteAddress || '').slice(0, 80);
}

function getIdempotencyKey(req: Request): string {
  const headerVal = req.get('idempotency-key');
  if (headerVal && headerVal.trim()) return headerVal.trim();
  if (req.body && typeof req.body.idempotencyKey === 'string') {
    return req.body.idempotencyKey.trim();
  }
  return '';
}

function parseOptionalPositiveInt(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}

function parseWalletBucket(raw: unknown, fallback: MetaT5WalletBucket): MetaT5WalletBucket {
  if (raw === 'mt5_gold' || raw === 'mt5_standard' || raw === 'main_usd') {
    return raw;
  }
  return fallback;
}

function sendMetaT5Error(res: Response, err: unknown): void {
  if (err instanceof MetaT5Error) {
    res.status(err.status).json({
      ok: false,
      error: err.message,
      code: err.code,
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }
  console.error('[METAT5] Unexpected error:', err instanceof Error ? err.message : err);
  res.status(500).json({
    ok: false,
    error: 'Internal METAT5 integration error.',
    code: 'INTERNAL_ERROR',
  });
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function assertValidAccountRef(raw: string): string {
  const ref = String(raw || '').trim().toUpperCase();
  if (!ACCOUNT_REF_RE.test(ref)) {
    throw new MetaT5Error(400, 'INVALID_ACCOUNT_REF', 'Invalid METAT5 account reference format.');
  }
  return ref;
}

router.use('/integrations/metat5', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  next();
});

async function requireMetaT5ServiceAuth(
  req: MetaT5ServiceRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!config.metat5.hmacSecret || config.metat5.hmacSecret.length < 32) {
    res.status(503).json({
      ok: false,
      error: 'METAT5 integration is not configured on the server.',
      code: 'METAT5_NOT_CONFIGURED',
    });
    return;
  }

  const keyId = String(req.get('x-metat5-key-id') || '').trim();
  const timestamp = String(req.get('x-metat5-timestamp') || '').trim();
  const nonce = String(req.get('x-metat5-nonce') || '').trim();
  const signature = String(req.get('x-metat5-signature') || '').trim();
  const ipAddress = getClientIp(req);

  if (!keyId || !timingSafeStringEqual(keyId, config.metat5.serviceKeyId)) {
    await appendMetaT5AuditLog(null, {
      eventType: 'service_auth',
      actorType: 'service',
      actorId: keyId || 'missing',
      ipAddress,
      outcome: 'rejected',
      reason: 'INVALID_KEY_ID',
      details: { path: req.originalUrl, method: req.method },
    });
    res.status(401).json({
      ok: false,
      error: 'Invalid or missing X-MetaT5-Key-Id header.',
      code: 'INVALID_KEY_ID',
    });
    return;
  }

  const rawBody = req.rawBody ?? '';
  const verification = verifyMetaT5Signature({
    secret: config.metat5.hmacSecret,
    signatureHeader: signature,
    method: req.method,
    pathWithQuery: req.originalUrl,
    timestampHeader: timestamp,
    nonceHeader: nonce,
    rawBody,
  });

  if (!verification.ok) {
    await appendMetaT5AuditLog(null, {
      eventType: 'service_auth',
      actorType: 'service',
      actorId: keyId,
      ipAddress,
      outcome: 'rejected',
      reason: verification.code,
      details: { path: req.originalUrl, method: req.method },
    });
    res.status(401).json({
      ok: false,
      error: verification.error,
      code: verification.code,
    });
    return;
  }

  try {
    const freshNonce = await consumeRequestNonce(keyId, nonce);
    if (!freshNonce) {
      await appendMetaT5AuditLog(null, {
        eventType: 'service_auth',
        actorType: 'service',
        actorId: keyId,
        ipAddress,
        outcome: 'rejected',
        reason: 'NONCE_REPLAYED',
        details: { path: req.originalUrl, method: req.method },
      });
      res.status(401).json({
        ok: false,
        error: 'Request nonce has already been used.',
        code: 'NONCE_REPLAYED',
      });
      return;
    }
  } catch (err) {
    sendMetaT5Error(res, err);
    return;
  }

  req.metat5KeyId = keyId;
  next();
}

/* ============================================================================
 * A. User-Authenticated Endpoints (TRADE DERIV Session)
 * ============================================================================ */

router.get('/integrations/metat5/config', requireAuth, (_req: AuthRequest, res: Response) => {
  res.json({
    ok: true,
    enabled: config.metat5.enabled,
    terminalUrl: config.metat5.enabled ? config.metat5.baseUrl : '',
    callbackPath: config.metat5.ssoCallbackPath,
    ticketTtlSeconds: config.metat5.ssoTicketTtlSeconds,
  });
});

router.get('/integrations/metat5/accounts', requireDb, requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const accounts = await listUserMetaT5Accounts(req.user!.id);
    res.json({ ok: true, accounts });
  } catch (err) {
    sendMetaT5Error(res, err);
  }
});

router.post('/integrations/metat5/sso/tickets', requireDb, requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const rawAccountId = req.body?.connectedAccountId ?? req.body?.accountId;
    const connectedAccountId = parseOptionalPositiveInt(rawAccountId);
    const accountRefRaw = typeof req.body?.accountRef === 'string' ? req.body.accountRef.trim() : '';
    const accountRef = accountRefRaw ? assertValidAccountRef(accountRefRaw) : null;
    const preferredBucketRaw = req.body?.preferredBucket;
    const preferredBucket: 'mt5_standard' | 'mt5_gold' | undefined =
      preferredBucketRaw === 'mt5_gold'
        ? 'mt5_gold'
        : preferredBucketRaw === 'mt5_standard'
          ? 'mt5_standard'
          : undefined;

    const result = await issueMetaT5SsoTicket({
      userId: req.user!.id,
      connectedAccountId,
      accountRef,
      isVirtual: req.body?.isVirtual === true,
      preferredBucket,
      originIp: getClientIp(req),
      userAgent: String(req.get('user-agent') || ''),
    });

    res.status(201).json({
      ok: true,
      ticketId: result.ticketId,
      launchUrl: result.launchUrl,
      expiresAt: result.expiresAt,
      expiresInSeconds: result.expiresInSeconds,
      account: result.account,
    });
  } catch (err) {
    sendMetaT5Error(res, err);
  }
});

router.post(
  '/integrations/metat5/sso/tickets/:ticketId/revoke',
  requireDb,
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    try {
      const ticketId = String(req.params.ticketId || '').trim();
      const result = await revokeMetaT5SsoTicket({
        ticketId,
        ownerUserId: req.user!.id,
        actorType: 'user',
        actorId: String(req.user!.id),
        reason: typeof req.body?.reason === 'string' ? req.body.reason : 'user_revoked',
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.post('/integrations/metat5/allocations', requireDb, requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const rawAccountId = req.body?.connectedAccountId ?? req.body?.accountId;
    const connectedAccountId = parseOptionalPositiveInt(rawAccountId);
    const accountRefRaw = typeof req.body?.accountRef === 'string' ? req.body.accountRef.trim() : '';
    const accountRef = accountRefRaw ? assertValidAccountRef(accountRefRaw) : null;
    const sourceBucket = parseWalletBucket(req.body?.sourceBucket, 'main_usd');

    const result = await allocateFundsToMetaT5Account({
      actorType: 'user',
      actorId: String(req.user!.id),
      userId: req.user!.id,
      connectedAccountId,
      accountRef,
      isVirtual: req.body?.isVirtual === true,
      amount: req.body?.amount,
      sourceBucket,
      idempotencyKey: getIdempotencyKey(req),
      referenceId: typeof req.body?.referenceId === 'string' ? req.body.referenceId : undefined,
      note: typeof req.body?.note === 'string' ? req.body.note.slice(0, 200) : undefined,
      ipAddress: getClientIp(req),
    });

    res.status(result.status).json(result.body);
  } catch (err) {
    sendMetaT5Error(res, err);
  }
});

router.post('/integrations/metat5/withdrawals', requireDb, requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const rawAccountId = req.body?.connectedAccountId ?? req.body?.accountId;
    const connectedAccountId = parseOptionalPositiveInt(rawAccountId);
    const accountRefRaw = typeof req.body?.accountRef === 'string' ? req.body.accountRef.trim() : '';
    const accountRef = accountRefRaw ? assertValidAccountRef(accountRefRaw) : null;
    const destinationBucket = parseWalletBucket(req.body?.destinationBucket, 'main_usd');

    const result = await withdrawFundsFromMetaT5Account({
      actorType: 'user',
      actorId: String(req.user!.id),
      userId: req.user!.id,
      connectedAccountId,
      accountRef,
      amount: req.body?.amount,
      destinationBucket,
      idempotencyKey: getIdempotencyKey(req),
      referenceId: typeof req.body?.referenceId === 'string' ? req.body.referenceId : undefined,
      note: typeof req.body?.note === 'string' ? req.body.note.slice(0, 200) : undefined,
      ipAddress: getClientIp(req),
    });

    res.status(result.status).json(result.body);
  } catch (err) {
    sendMetaT5Error(res, err);
  }
});

router.get('/integrations/metat5/ledger', requireDb, requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const accountRefRaw = typeof req.query.accountRef === 'string' ? req.query.accountRef.trim() : '';
    let accountRef: string | undefined;
    if (accountRefRaw) {
      accountRef = assertValidAccountRef(accountRefRaw);
      const acctInfo = await getMetaT5AccountByRef(accountRef);
      if (acctInfo.owner.userId !== req.user!.id) {
        throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Cannot view ledger entries for another user.');
      }
    }
    const entries = await listLedgerEntries({
      userId: req.user!.id,
      accountRef,
      limit: Number(req.query.limit || 50),
      offset: Number(req.query.offset || 0),
    });
    res.json({ ok: true, entries });
  } catch (err) {
    sendMetaT5Error(res, err);
  }
});

/* ============================================================================
 * B. Service-to-Service Endpoints (HMAC-SHA256 + Persisted Nonce Required)
 * ============================================================================ */

router.post(
  '/integrations/metat5/sso/redeem',
  requireDb,
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const rawTicket = typeof req.body?.ticket === 'string' ? req.body.ticket : '';
      const result = await redeemMetaT5SsoTicket({
        rawTicket,
        keyId: req.metat5KeyId!,
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.post(
  '/integrations/metat5/sso/revoke',
  requireDb,
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const result = await revokeMetaT5SsoTicket({
        ticketId: typeof req.body?.ticketId === 'string' ? req.body.ticketId : undefined,
        rawTicket: typeof req.body?.ticket === 'string' ? req.body.ticket : undefined,
        actorType: 'service',
        actorId: req.metat5KeyId!,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : 'service_revoked',
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// NOTE: Must be registered before /integrations/metat5/accounts/:accountRef
router.get(
  '/integrations/metat5/accounts/by-user/:externalUserId',
  requireDb,
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const externalUserId = parseOptionalPositiveInt(req.params.externalUserId);
      if (!externalUserId) {
        throw new MetaT5Error(400, 'INVALID_USER_ID', 'externalUserId must be a positive integer.');
      }
      const accounts = await listUserMetaT5Accounts(externalUserId);
      res.json({ ok: true, externalUserId, accounts });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.get(
  '/integrations/metat5/accounts/:accountRef',
  requireDb,
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const data = await getMetaT5AccountByRef(accountRef);
      res.json({ ok: true, ...data });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.post(
  '/integrations/metat5/accounts/:accountRef/allocations',
  requireDb,
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseOptionalPositiveInt(req.body?.externalUserId ?? req.body?.userId);
      const sourceBucket = parseWalletBucket(req.body?.sourceBucket, 'main_usd');

      const result = await allocateFundsToMetaT5Account({
        actorType: 'service',
        actorId: req.metat5KeyId!,
        userId: expectedUserId ?? undefined,
        accountRef,
        amount: req.body?.amount,
        sourceBucket,
        idempotencyKey: getIdempotencyKey(req),
        referenceId: typeof req.body?.referenceId === 'string' ? req.body.referenceId : undefined,
        note: typeof req.body?.note === 'string' ? req.body.note.slice(0, 200) : undefined,
        ipAddress: getClientIp(req),
      });

      res.status(result.status).json(result.body);
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.post(
  '/integrations/metat5/accounts/:accountRef/withdrawals',
  requireDb,
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseOptionalPositiveInt(req.body?.externalUserId ?? req.body?.userId);
      const destinationBucket = parseWalletBucket(req.body?.destinationBucket, 'main_usd');

      const result = await withdrawFundsFromMetaT5Account({
        actorType: 'service',
        actorId: req.metat5KeyId!,
        userId: expectedUserId ?? undefined,
        accountRef,
        amount: req.body?.amount,
        destinationBucket,
        idempotencyKey: getIdempotencyKey(req),
        referenceId: typeof req.body?.referenceId === 'string' ? req.body.referenceId : undefined,
        note: typeof req.body?.note === 'string' ? req.body.note.slice(0, 200) : undefined,
        ipAddress: getClientIp(req),
      });

      res.status(result.status).json(result.body);
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.post(
  '/integrations/metat5/accounts/:accountRef/margin-sync',
  requireDb,
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const result = await syncMetaT5MarginAndEquity({
        accountRef,
        reservedMargin: req.body?.reservedMargin,
        unrealizedPnl: req.body?.unrealizedPnl,
        equity: req.body?.equity,
        syncSequence: req.body?.syncSequence,
        idempotencyKey: getIdempotencyKey(req) || undefined,
        keyId: req.metat5KeyId!,
        ipAddress: getClientIp(req),
      });
      res.status(result.status).json(result.body);
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.post(
  '/integrations/metat5/accounts/:accountRef/reconcile',
  requireDb,
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const result = await reconcileMetaT5Account({
        accountRef,
        reportedBalance: req.body?.reportedBalance,
        reportedReservedMargin: req.body?.reportedReservedMargin,
        reportedEquity: req.body?.reportedEquity,
        reportedOpenPositionsCount: req.body?.reportedOpenPositionsCount,
        referenceId: typeof req.body?.referenceId === 'string' ? req.body.referenceId : undefined,
        keyId: req.metat5KeyId!,
        ipAddress: getClientIp(req),
      });
      res.json(result);
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.post(
  '/integrations/metat5/accounts/:accountRef/status',
  requireDb,
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const status = String(req.body?.status || '').trim().toLowerCase() as MetaT5AccountStatus;
      const account = await updateMetaT5AccountStatus({
        accountRef,
        status,
        reason: typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 160) : undefined,
        keyId: req.metat5KeyId!,
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true, account });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.get(
  '/integrations/metat5/accounts/:accountRef/ledger',
  requireDb,
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      await getMetaT5AccountByRef(accountRef);
      const entries = await listLedgerEntries({
        accountRef,
        limit: Number(req.query.limit || 50),
        offset: Number(req.query.offset || 0),
      });
      res.json({ ok: true, accountRef, entries });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.get(
  '/integrations/metat5/reconciliation/reports',
  requireDb,
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRefRaw = typeof req.query.accountRef === 'string' ? req.query.accountRef.trim() : '';
      const accountRef = accountRefRaw ? assertValidAccountRef(accountRefRaw) : undefined;
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : undefined;
      const reports = await listReconciliationReports({
        accountRef,
        status,
        limit: Number(req.query.limit || 50),
      });
      res.json({ ok: true, reports });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

export default router;
