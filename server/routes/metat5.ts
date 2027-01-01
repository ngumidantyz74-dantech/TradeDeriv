import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { config } from '../config.ts';
import {
  classifyDatabaseError,
  ensureDatabaseSchema,
  formatDatabaseErrorSummary,
  getCachedDatabaseHealth,
  getDatabaseStats,
  getLastSchemaValidationReport,
  requireDb,
} from '../db.ts';
import { derivWs } from '../deriv-client.ts';
import { bandwidthMonitor, checkNotModified, computeWeakEtag, getActiveWsClientCount, getWsTopologyStats } from '../bandwidth-monitor.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { ACCOUNT_REF_RE, verifyMetaT5Signature } from '../metat5/crypto.ts';
import {
  applyDailySwapRollover,
  cancelBrokerOrder,
  closeBrokerPosition,
  evaluateBrokerRiskAndTriggers,
  getBrokerAccountSnapshot,
  getBrokerEngineStats,
  listBrokerDeals,
  listBrokerEvents,
  listBrokerOrders,
  listBrokerPositions,
  modifyBrokerOrder,
  modifyBrokerPosition,
  submitBrokerOrder,
} from '../metat5/broker-engine.ts';
import {
  getBrokerInstrument,
  getValidatedBrokerQuote,
  listBrokerInstruments,
} from '../metat5/instruments.ts';
import { getMetaT5RealtimeStats, mintBrokerStreamToken } from '../metat5/realtime.ts';
import {
  allocateFundsToMetaT5Account,
  appendMetaT5AuditLog,
  consumeRequestNonce,
  ensureDemoMetaT5Account,
  getBrokerIdentityForAccount,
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
  transferBetweenMetaT5Accounts,
  updateMetaT5AccountStatus,
  verifyMetaT5DirectLogin,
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

function parseExpectedUserId(src: Record<string, unknown> | null | undefined): number | null {
  if (!src || typeof src !== 'object') return null;
  const raw = src.tradeDerivUserId ?? src.externalUserId ?? src.userId ?? src.customerId;
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new MetaT5Error(400, 'INVALID_USER_ID', 'userId / externalUserId must be a positive integer.');
  }
  return n;
}

function parseWalletBucket(raw: unknown, fallback: MetaT5WalletBucket): MetaT5WalletBucket {
  if (raw === 'mt5_gold' || raw === 'mt5_standard' || raw === 'main_usd') {
    return raw;
  }
  return fallback;
}

function getRequestId(res: Response): string {
  const existing = res.locals?.requestId;
  if (typeof existing === 'string' && existing) return existing;
  return crypto.randomUUID();
}

function sendMetaT5Error(res: Response, err: unknown): void {
  const requestId = getRequestId(res);
  if (err instanceof MetaT5Error) {
    res.status(err.status).json({
      ok: false,
      error: err.message,
      code: err.code,
      requestId,
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }
  const dbInfo = classifyDatabaseError(err);
  const summary = formatDatabaseErrorSummary(err);
  console.error('[METAT5] Unexpected error:', {
    requestId,
    pgCode: dbInfo.pgCode || null,
    table: dbInfo.table || null,
    column: dbInfo.column || null,
    constraint: dbInfo.constraint || null,
    classified: dbInfo.errorCode,
    summary,
  });
  const status = dbInfo.httpStatus || 500;
  const code =
    dbInfo.httpStatus !== 500
      ? dbInfo.errorCode
      : dbInfo.pgCode
        ? `PG_${dbInfo.pgCode}`
        : 'INTERNAL_ERROR';
  const message =
    dbInfo.httpStatus !== 500
      ? dbInfo.publicMessage
      : 'Internal METAT5 integration error.';
  res.status(status).json({
    ok: false,
    error: message,
    code,
    requestId,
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

router.use('/integrations/metat5', (req, res, next) => {
  const rawReqId = String(req.get('x-request-id') || '')
    .replace(/[^A-Za-z0-9._:-]/g, '')
    .slice(0, 64);
  const requestId = rawReqId || crypto.randomUUID();
  res.locals.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  next();
});

function buildBrokerMetadata() {
  return {
    companyName: config.metat5.brokerCompanyName,
    brokerName: config.metat5.brokerCompanyName,
    realServer: config.metat5.realServerName,
    demoServer: config.metat5.demoServerName,
    realServerRegion: config.metat5.realServerRegion,
    demoServerRegion: config.metat5.demoServerRegion,
  };
}

function buildPublicMetaT5Status() {
  const bw = bandwidthMonitor.getSnapshot(getActiveWsClientCount(), getWsTopologyStats());
  return {
    ok: true,
    service: 'TRADE DERIV',
    contractVersion: 'v2',
    enabled: config.metat5.enabled,
    authLoginPath: '/api/integrations/metat5/auth/verify-credentials',
    ssoRedeemPath: '/api/integrations/metat5/sso/redeem',
    wsPath: '/ws/metat5',
    brokerIdentity: buildBrokerMetadata(),
    brokerRiskPolicy: {
      maxQuoteAgeMs: config.metat5.maxQuoteAgeMs,
      commissionPerLot: config.metat5.commissionPerLot,
      marginCallPct: config.metat5.marginCallPct,
      stopOutPct: config.metat5.stopOutPct,
      defaultSlippagePoints: config.metat5.defaultSlippagePoints,
      swapEnabled: config.metat5.swapEnabled,
      strictDerivQuotes: config.metat5.strictDerivQuotes,
    },
    deriv: derivWs.getDiagnostics(false),
    database: getCachedDatabaseHealth(),
    schemaValidation: getLastSchemaValidationReport(),
    dbStats: getDatabaseStats(),
    broker: getBrokerEngineStats(),
    realtime: getMetaT5RealtimeStats(),
    bandwidth: {
      httpRequests: bw.totals.httpRequests,
      httpWireBytes: bw.totals.httpWireBytes,
      wsBytesOut: bw.totals.wsBytesOut,
      wsReconnects: bw.totals.wsReconnects,
      cacheHitRatePct: bw.totals.cacheHitRatePct,
    },
    timestamp: new Date().toISOString(),
  };
}

// Public zero-DB readiness & integration contract status endpoints (no secrets, no DB queries)
router.get(['/metat5/status', '/integrations/metat5/status'], (req: Request, res: Response) => {
  const payload = buildPublicMetaT5Status();
  const { schemaValidation: _dupSchema, ...compactDbStats } = payload.dbStats as Record<string, unknown>;
  const trimmedPayload = { ...payload, dbStats: compactDbStats };
  const { timestamp: _ts, bandwidth: _bw, ...stable } = trimmedPayload;
  const etag = computeWeakEtag(JSON.stringify(stable));
  res.removeHeader('Pragma');
  res.setHeader('Cache-Control', 'private, max-age=15, must-revalidate');
  res.setHeader('ETag', etag);
  if (checkNotModified(req, res, etag)) return;
  res.json(trimmedPayload);
});

router.get(['/metat5/broker-info', '/integrations/metat5/broker-info'], (req: Request, res: Response) => {
  const payload = {
    ok: true,
    ...buildBrokerMetadata(),
    contractVersion: 'v2',
  };
  const etag = computeWeakEtag(JSON.stringify(payload));
  res.removeHeader('Pragma');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.setHeader('ETag', etag);
  if (checkNotModified(req, res, etag)) return;
  res.json(payload);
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

  const ipAddress = getClientIp(req);

  // Pure CPU header resolution & conflict detection FIRST — never wake or query Neon
  const canonicalKeyId = String(req.get('x-metat5-key-id') || '').trim();
  const serviceKeyIdAlias = String(req.get('x-metat5-service-key-id') || '').trim();
  const tdKeyIdAlias = String(req.get('x-tradederiv-key-id') || '').trim();

  const presentKeyIds = [canonicalKeyId, serviceKeyIdAlias, tdKeyIdAlias].filter(Boolean);
  if (presentKeyIds.some((val) => val !== presentKeyIds[0])) {
    console.warn(`[METAT5] Rejected service auth (HEADER_CONFLICT:keyId) ${req.method} ${req.originalUrl} from ${ipAddress}`);
    res.status(401).json({
      ok: false,
      error: 'Conflicting key ID headers provided across canonical and alias header sets.',
      code: 'HEADER_CONFLICT',
    });
    return;
  }

  const canonicalTs = String(req.get('x-metat5-timestamp') || '').trim();
  const aliasTs = String(req.get('x-tradederiv-timestamp') || '').trim();
  const canonicalNonce = String(req.get('x-metat5-nonce') || '').trim();
  const aliasNonce = String(req.get('x-tradederiv-nonce') || '').trim();
  const canonicalSig = String(req.get('x-metat5-signature') || '').trim();
  const aliasSig = String(req.get('x-tradederiv-signature') || '').trim();

  if (
    (canonicalTs && aliasTs && canonicalTs !== aliasTs) ||
    (canonicalNonce && aliasNonce && canonicalNonce !== aliasNonce) ||
    (canonicalSig && aliasSig && canonicalSig !== aliasSig)
  ) {
    console.warn(`[METAT5] Rejected service auth (HEADER_CONFLICT:values) ${req.method} ${req.originalUrl} from ${ipAddress}`);
    res.status(401).json({
      ok: false,
      error: 'Conflicting HMAC headers provided across canonical and alias header sets.',
      code: 'HEADER_CONFLICT',
    });
    return;
  }

  const onlyCanonicalCount =
    (canonicalTs && !aliasTs ? 1 : 0) +
    (canonicalNonce && !aliasNonce ? 1 : 0) +
    (canonicalSig && !aliasSig ? 1 : 0);
  const onlyAliasCount =
    (!canonicalTs && aliasTs ? 1 : 0) +
    (!canonicalNonce && aliasNonce ? 1 : 0) +
    (!canonicalSig && aliasSig ? 1 : 0);
  if (onlyCanonicalCount > 0 && onlyAliasCount > 0) {
    console.warn(`[METAT5] Rejected service auth (HEADER_CONFLICT:mixed) ${req.method} ${req.originalUrl} from ${ipAddress}`);
    res.status(401).json({
      ok: false,
      error: 'Mixed canonical X-MetaT5-* and alias X-TradeDeriv-* HMAC headers are not allowed.',
      code: 'HEADER_CONFLICT',
    });
    return;
  }

  const keyId = presentKeyIds[0] || '';
  const timestamp = canonicalTs || aliasTs;
  const nonce = canonicalNonce || aliasNonce;
  const signature = canonicalSig || aliasSig;

  // Pure CPU validation — never wake or query Neon for unauthenticated / invalid-HMAC traffic
  if (!keyId || !timingSafeStringEqual(keyId, config.metat5.serviceKeyId)) {
    console.warn(`[METAT5] Rejected service auth (INVALID_KEY_ID) ${req.method} ${req.originalUrl} from ${ipAddress}`);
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
    console.warn(`[METAT5] Rejected service auth (${verification.code}) ${req.method} ${req.originalUrl} from ${ipAddress}`);
    res.status(401).json({
      ok: false,
      error: verification.error,
      code: verification.code,
    });
    return;
  }

  // Only AFTER cryptographic signature verification succeeds do we ensure DB readiness & consume nonce
  try {
    await ensureDatabaseSchema();
  } catch (err) {
    const info = classifyDatabaseError(err);
    res.status(info.httpStatus).json({
      ok: false,
      error: info.publicMessage,
      code: info.errorCode,
      requestId: getRequestId(res),
    });
    return;
  }

  try {
    const freshNonce = await consumeRequestNonce(keyId, nonce);
    if (!freshNonce) {
      console.warn('[METAT5] Rejected service auth', {
        requestId: getRequestId(res),
        code: 'NONCE_REPLAYED',
        keyId,
        method: req.method,
        path: req.originalUrl,
        ip: ipAddress,
      });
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
        requestId: getRequestId(res),
      });
      return;
    }
  } catch (err) {
    const info = classifyDatabaseError(err);
    if (info.kind === 'connection' || info.kind === 'schema') {
      res.status(info.httpStatus).json({
        ok: false,
        error: info.publicMessage,
        code: info.errorCode,
        requestId: getRequestId(res),
      });
      return;
    }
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
    status: config.metat5.enabled ? 'available' : 'unavailable',
    terminalUrl: config.metat5.enabled ? config.metat5.baseUrl : '',
    callbackPath: config.metat5.ssoCallbackPath,
    ticketTtlSeconds: config.metat5.ssoTicketTtlSeconds,
    broker: buildBrokerMetadata(),
  });
});

router.get('/integrations/metat5/accounts', requireAuth, requireDb, async (req: AuthRequest, res: Response) => {
  try {
    const ensureDemo =
      req.query.ensureDemo === 'true' || req.query.ensureDemo === '1';
    if (ensureDemo) {
      await ensureDemoMetaT5Account(req.user!.id, { seedDefaultBalance: true });
    }
    const accounts = await listUserMetaT5Accounts(req.user!.id);
    res.json({ ok: true, broker: buildBrokerMetadata(), accounts });
  } catch (err) {
    sendMetaT5Error(res, err);
  }
});

router.post('/integrations/metat5/accounts/demo/ensure', requireAuth, requireDb, async (req: AuthRequest, res: Response) => {
  try {
    const { account, created } = await ensureDemoMetaT5Account(req.user!.id, {
      seedDefaultBalance: true,
    });
    res.status(created ? 201 : 200).json({
      ok: true,
      created,
      broker: getBrokerIdentityForAccount(true),
      account,
    });
  } catch (err) {
    sendMetaT5Error(res, err);
  }
});

router.post('/integrations/metat5/sso/tickets', requireAuth, requireDb, async (req: AuthRequest, res: Response) => {
  try {
    const ticketBody = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawAccountId = ticketBody.connectedAccountId ?? ticketBody.accountId;
    const connectedAccountId = parseOptionalPositiveInt(rawAccountId);
    const accountRef = parseOptionalAccountRef(ticketBody.accountRef);
    const expectedIsVirtual = parseOptionalEnvironment(ticketBody);
    const preferredBucketRaw = ticketBody.preferredBucket;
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
      isVirtual: expectedIsVirtual === true,
      expectedIsVirtual,
      preferredBucket,
      originIp: getClientIp(req),
      userAgent: String(req.get('user-agent') || '').slice(0, 250),
    });

    const brokerIdentity = getBrokerIdentityForAccount(result.account.isVirtual);
    res.status(201).json({
      ok: true,
      broker: brokerIdentity,
      metat5AccountRef: result.account.metat5AccountRef,
      accountMode: result.account.accountMode,
      server: brokerIdentity.server,
      region: brokerIdentity.region,
      brokerName: brokerIdentity.brokerName,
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
  requireAuth,
  requireDb,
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

type NormalizedTransferType = 'wallet_to_metat5' | 'metat5_to_wallet' | 'metat5_to_metat5';

function normalizeTransferType(raw: unknown): NormalizedTransferType | null {
  const val = String(raw || '').trim().toLowerCase().replace(/-/g, '_');
  if (val === 'wallet_to_metat5' || val === 'wallet_to_cfd' || val === 'deposit' || val === 'allocation' || val === 'allocate') {
    return 'wallet_to_metat5';
  }
  if (val === 'metat5_to_wallet' || val === 'cfd_to_wallet' || val === 'withdraw' || val === 'withdrawal') {
    return 'metat5_to_wallet';
  }
  if (val === 'metat5_to_metat5' || val === 'account_to_account' || val === 'a2a' || val === 'cfd_to_cfd' || val === 'internal') {
    return 'metat5_to_metat5';
  }
  return null;
}

function parseOptionalAccountRef(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new MetaT5Error(400, 'INVALID_ACCOUNT_REF', 'METAT5 account reference must be a string.');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return assertValidAccountRef(trimmed);
}

function parseOptionalEnvironment(body: Record<string, unknown>): boolean | undefined {
  const rawEnv = body.environment ?? body.accountMode ?? body.mode;
  let envIsVirtual: boolean | undefined;
  if (rawEnv !== undefined && rawEnv !== null && rawEnv !== '') {
    if (typeof rawEnv !== 'string') {
      throw new MetaT5Error(400, 'INVALID_ENVIRONMENT', 'environment must be "real" or "demo".');
    }
    const norm = rawEnv.trim().toLowerCase();
    if (norm === 'real' || norm === 'live') envIsVirtual = false;
    else if (norm === 'demo' || norm === 'virtual') envIsVirtual = true;
    else {
      throw new MetaT5Error(400, 'INVALID_ENVIRONMENT', 'environment must be "real" or "demo".');
    }
  }
  if (body.isVirtual !== undefined && body.isVirtual !== null) {
    if (typeof body.isVirtual !== 'boolean') {
      throw new MetaT5Error(400, 'INVALID_ENVIRONMENT', 'isVirtual must be a boolean.');
    }
    if (envIsVirtual !== undefined && envIsVirtual !== body.isVirtual) {
      throw new MetaT5Error(
        400,
        'INVALID_ENVIRONMENT',
        'Conflicting environment and isVirtual values in transfer request.'
      );
    }
    envIsVirtual = body.isVirtual;
  }
  return envIsVirtual;
}

const VALID_CURRENCY_RE = /^[A-Z]{3,6}$/;

function parseOptionalCurrency(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') {
    throw new MetaT5Error(400, 'INVALID_CURRENCY', 'currency must be a valid ISO currency code.');
  }
  const normalized = raw.trim().toUpperCase();
  if (!VALID_CURRENCY_RE.test(normalized)) {
    throw new MetaT5Error(400, 'INVALID_CURRENCY', 'currency must be a valid 3-6 letter ISO currency code.');
  }
  return normalized;
}

async function handleUnifiedTransfer(params: {
  actorType: 'user' | 'service';
  actorId: string;
  userId?: number;
  req: Request;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const body = (params.req.body && typeof params.req.body === 'object' ? params.req.body : {}) as Record<string, unknown>;
  const transferType = normalizeTransferType(body.transferType ?? body.direction ?? body.type);
  if (!transferType) {
    throw new MetaT5Error(
      400,
      'INVALID_TRANSFER_TYPE',
      'transferType must be one of: wallet_to_metat5, metat5_to_wallet, metat5_to_metat5.'
    );
  }

  const expectedIsVirtual = parseOptionalEnvironment(body);
  const idempotencyKey = getIdempotencyKey(params.req);
  const currency = parseOptionalCurrency(body.currency);
  const referenceId = typeof body.referenceId === 'string' ? body.referenceId : undefined;
  const note = typeof body.note === 'string' ? body.note.slice(0, 200) : undefined;
  const ipAddress = getClientIp(params.req);

  if (transferType === 'wallet_to_metat5') {
    const connectedAccountId = parseOptionalPositiveInt(
      body.destinationConnectedAccountId ?? body.connectedAccountId ?? body.destinationAccountId ?? body.accountId
    );
    const accountRef = parseOptionalAccountRef(body.destinationAccountRef ?? body.metat5AccountRef ?? body.accountRef);
    const sourceBucket = parseWalletBucket(body.sourceBucket ?? body.sourceAccount, 'main_usd');
    return allocateFundsToMetaT5Account({
      actorType: params.actorType,
      actorId: params.actorId,
      userId: params.userId,
      connectedAccountId,
      accountRef,
      isVirtual: expectedIsVirtual === true,
      expectedIsVirtual,
      amount: body.amount,
      currency,
      sourceBucket,
      idempotencyKey,
      referenceId,
      note,
      ipAddress,
    });
  }

  if (transferType === 'metat5_to_wallet') {
    const connectedAccountId = parseOptionalPositiveInt(
      body.sourceConnectedAccountId ?? body.connectedAccountId ?? body.sourceAccountId ?? body.accountId
    );
    const accountRef = parseOptionalAccountRef(body.sourceAccountRef ?? body.metat5AccountRef ?? body.accountRef);
    const destinationBucket = parseWalletBucket(body.destinationBucket ?? body.destinationAccount, 'main_usd');
    return withdrawFundsFromMetaT5Account({
      actorType: params.actorType,
      actorId: params.actorId,
      userId: params.userId,
      connectedAccountId,
      accountRef,
      expectedIsVirtual,
      amount: body.amount,
      currency,
      destinationBucket,
      idempotencyKey,
      referenceId,
      note,
      ipAddress,
    });
  }

  const sourceAccountRef = parseOptionalAccountRef(body.sourceAccountRef ?? body.fromAccountRef ?? body.sourceAccount);
  const destinationAccountRef = parseOptionalAccountRef(body.destinationAccountRef ?? body.toAccountRef ?? body.destinationAccount);
  const sourceConnectedAccountId = parseOptionalPositiveInt(body.sourceConnectedAccountId ?? body.sourceAccountId ?? body.fromAccountId);
  const destinationConnectedAccountId = parseOptionalPositiveInt(
    body.destinationConnectedAccountId ?? body.destinationAccountId ?? body.toAccountId
  );

  return transferBetweenMetaT5Accounts({
    actorType: params.actorType,
    actorId: params.actorId,
    userId: params.userId,
    sourceAccountRef,
    sourceConnectedAccountId,
    destinationAccountRef,
    destinationConnectedAccountId,
    amount: body.amount,
    currency,
    idempotencyKey,
    referenceId,
    note,
    ipAddress,
  });
}

router.post('/integrations/metat5/allocations', requireAuth, requireDb, async (req: AuthRequest, res: Response) => {
  try {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawAccountId = body.connectedAccountId ?? body.accountId;
    const connectedAccountId = parseOptionalPositiveInt(rawAccountId);
    const accountRef = parseOptionalAccountRef(body.accountRef);
    const expectedIsVirtual = parseOptionalEnvironment(body);
    const currency = parseOptionalCurrency(body.currency);
    const sourceBucket = parseWalletBucket(body.sourceBucket, 'main_usd');

    const result = await allocateFundsToMetaT5Account({
      actorType: 'user',
      actorId: String(req.user!.id),
      userId: req.user!.id,
      connectedAccountId,
      accountRef,
      isVirtual: expectedIsVirtual === true,
      expectedIsVirtual,
      amount: body.amount,
      currency,
      sourceBucket,
      idempotencyKey: getIdempotencyKey(req),
      referenceId: typeof body.referenceId === 'string' ? body.referenceId : undefined,
      note: typeof body.note === 'string' ? body.note.slice(0, 200) : undefined,
      ipAddress: getClientIp(req),
    });

    res.status(result.status).json(result.body);
  } catch (err) {
    sendMetaT5Error(res, err);
  }
});

router.post('/integrations/metat5/withdrawals', requireAuth, requireDb, async (req: AuthRequest, res: Response) => {
  try {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawAccountId = body.connectedAccountId ?? body.accountId;
    const connectedAccountId = parseOptionalPositiveInt(rawAccountId);
    const accountRef = parseOptionalAccountRef(body.accountRef);
    const expectedIsVirtual = parseOptionalEnvironment(body);
    const currency = parseOptionalCurrency(body.currency);
    const destinationBucket = parseWalletBucket(body.destinationBucket, 'main_usd');

    const result = await withdrawFundsFromMetaT5Account({
      actorType: 'user',
      actorId: String(req.user!.id),
      userId: req.user!.id,
      connectedAccountId,
      accountRef,
      expectedIsVirtual,
      amount: body.amount,
      currency,
      destinationBucket,
      idempotencyKey: getIdempotencyKey(req),
      referenceId: typeof body.referenceId === 'string' ? body.referenceId : undefined,
      note: typeof body.note === 'string' ? body.note.slice(0, 200) : undefined,
      ipAddress: getClientIp(req),
    });

    res.status(result.status).json(result.body);
  } catch (err) {
    sendMetaT5Error(res, err);
  }
});

router.post('/integrations/metat5/transfers', requireAuth, requireDb, async (req: AuthRequest, res: Response) => {
  try {
    const result = await handleUnifiedTransfer({
      actorType: 'user',
      actorId: String(req.user!.id),
      userId: req.user!.id,
      req,
    });
    res.status(result.status).json(result.body);
  } catch (err) {
    sendMetaT5Error(res, err);
  }
});

router.get('/integrations/metat5/ledger', requireAuth, requireDb, async (req: AuthRequest, res: Response) => {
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
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const rawTicket = typeof body.ticket === 'string' ? body.ticket : '';
      // Validate optional accountRef hint format early so malformed non-MT5A_ refs return explicit 400
      if (body.accountRef !== undefined && body.accountRef !== null && body.accountRef !== '') {
        parseOptionalAccountRef(body.accountRef);
      }
      const result = await redeemMetaT5SsoTicket({
        rawTicket,
        keyId: req.metat5KeyId!,
        ipAddress: getClientIp(req),
      });
      const stream = mintBrokerStreamToken({
        userId: result.user.userId,
        accountRef: result.account.metat5AccountRef,
        keyId: req.metat5KeyId!,
      });
      res.json({
        ok: true,
        broker: getBrokerIdentityForAccount(result.account.isVirtual),
        ...result,
        stream,
      });
    } catch (err) {
      if (err instanceof MetaT5Error && err.code === 'INVALID_ACCOUNT_REF') {
        console.warn('[METAT5] Auth/SSO rejected', {
          endpoint: 'sso/redeem',
          code: err.code,
          keyId: req.metat5KeyId ?? null,
          ip: getClientIp(req),
        });
      }
      sendMetaT5Error(res, err);
    }
  }
);

router.post(
  '/integrations/metat5/sso/revoke',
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
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const externalUserId = parseOptionalPositiveInt(req.params.externalUserId);
      if (!externalUserId) {
        throw new MetaT5Error(400, 'INVALID_USER_ID', 'externalUserId must be a positive integer.');
      }
      const expectedIsVirtual = parseOptionalEnvironment({
        environment: req.query.environment,
        accountMode: req.query.accountMode,
        mode: req.query.mode,
      });
      const allAccounts = await listUserMetaT5Accounts(externalUserId);
      const accounts =
        expectedIsVirtual === undefined
          ? allAccounts
          : allAccounts.filter((a) => a.isVirtual === expectedIsVirtual);
      res.json({ ok: true, externalUserId, broker: buildBrokerMetadata(), accounts });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.get(
  '/integrations/metat5/accounts/:accountRef',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.query as Record<string, unknown>);
      const expectedIsVirtual = parseOptionalEnvironment({
        environment: req.query.environment,
        accountMode: req.query.accountMode,
        mode: req.query.mode,
      });
      const data = await getMetaT5AccountByRef(accountRef);
      if (expectedUserId !== null && data.owner.userId !== expectedUserId) {
        console.warn('[METAT5] Ownership rejected', {
          endpoint: 'accounts/:accountRef',
          code: 'ACCOUNT_OWNERSHIP_MISMATCH',
          accountRef,
          expectedUserId,
          ip: getClientIp(req),
        });
        throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to specified user.');
      }
      if (expectedIsVirtual !== undefined && data.account.isVirtual !== expectedIsVirtual) {
        throw new MetaT5Error(
          400,
          'ENVIRONMENT_MISMATCH',
          `Requested environment (${expectedIsVirtual ? 'demo' : 'real'}) does not match account ${accountRef} (${data.account.environment}).`
        );
      }
      res.json({
        ok: true,
        broker: getBrokerIdentityForAccount(data.account.isVirtual),
        ...data,
      });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.post(
  '/integrations/metat5/accounts/:accountRef/allocations',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseOptionalPositiveInt(body.externalUserId ?? body.userId);
      const expectedIsVirtual = parseOptionalEnvironment(body);
      const currency = parseOptionalCurrency(body.currency);
      const sourceBucket = parseWalletBucket(body.sourceBucket, 'main_usd');

      const result = await allocateFundsToMetaT5Account({
        actorType: 'service',
        actorId: req.metat5KeyId!,
        userId: expectedUserId ?? undefined,
        accountRef,
        expectedIsVirtual,
        amount: body.amount,
        currency,
        sourceBucket,
        idempotencyKey: getIdempotencyKey(req),
        referenceId: typeof body.referenceId === 'string' ? body.referenceId : undefined,
        note: typeof body.note === 'string' ? body.note.slice(0, 200) : undefined,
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
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseOptionalPositiveInt(body.externalUserId ?? body.userId);
      const expectedIsVirtual = parseOptionalEnvironment(body);
      const currency = parseOptionalCurrency(body.currency);
      const destinationBucket = parseWalletBucket(body.destinationBucket, 'main_usd');

      const result = await withdrawFundsFromMetaT5Account({
        actorType: 'service',
        actorId: req.metat5KeyId!,
        userId: expectedUserId ?? undefined,
        accountRef,
        expectedIsVirtual,
        amount: body.amount,
        currency,
        destinationBucket,
        idempotencyKey: getIdempotencyKey(req),
        referenceId: typeof body.referenceId === 'string' ? body.referenceId : undefined,
        note: typeof body.note === 'string' ? body.note.slice(0, 200) : undefined,
        ipAddress: getClientIp(req),
      });

      res.status(result.status).json(result.body);
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.post(
  '/integrations/metat5/s2s/transfers',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const expectedUserId = parseOptionalPositiveInt(req.body?.externalUserId ?? req.body?.userId ?? req.body?.customerId);
      const result = await handleUnifiedTransfer({
        actorType: 'service',
        actorId: req.metat5KeyId!,
        userId: expectedUserId ?? undefined,
        req,
      });
      res.status(result.status).json(result.body);
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.post(
  '/integrations/metat5/accounts/:accountRef/margin-sync',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.body as Record<string, unknown>);
      if (expectedUserId !== null) {
        const acctInfo = await getMetaT5AccountByRef(accountRef);
        if (acctInfo.owner.userId !== expectedUserId) {
          throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to specified user.');
        }
      }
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
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.body as Record<string, unknown>);
      if (expectedUserId !== null) {
        const acctInfo = await getMetaT5AccountByRef(accountRef);
        if (acctInfo.owner.userId !== expectedUserId) {
          throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to specified user.');
        }
      }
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
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.body as Record<string, unknown>);
      if (expectedUserId !== null) {
        const acctInfo = await getMetaT5AccountByRef(accountRef);
        if (acctInfo.owner.userId !== expectedUserId) {
          throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to specified user.');
        }
      }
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
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseOptionalPositiveInt(req.query.externalUserId ?? req.query.userId ?? req.query.customerId);
      const acctInfo = await getMetaT5AccountByRef(accountRef);
      if (expectedUserId !== null && acctInfo.owner.userId !== expectedUserId) {
        throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to specified user.');
      }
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
  '/integrations/metat5/accounts/:accountRef/transfers',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseOptionalPositiveInt(req.query.externalUserId ?? req.query.userId ?? req.query.customerId);
      const acctInfo = await getMetaT5AccountByRef(accountRef);
      if (expectedUserId !== null && acctInfo.owner.userId !== expectedUserId) {
        throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to specified user.');
      }
      const transfers = await listLedgerEntries({
        accountRef,
        entryTypes: ['allocation', 'withdrawal', 'transfer_in', 'transfer_out'],
        limit: Number(req.query.limit || 50),
        offset: Number(req.query.offset || 0),
      });
      res.json({
        ok: true,
        accountRef,
        broker: getBrokerIdentityForAccount(acctInfo.account.isVirtual),
        transfers,
      });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.get(
  '/integrations/metat5/reconciliation/reports',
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

// =====================================================================
// V2 AUTHORITATIVE CFD BROKERAGE ENGINE ENDPOINTS
// =====================================================================

// Lightweight in-memory sliding-window rate limiter for high-sensitivity broker endpoints
function createSlidingRateLimiter(maxRequests: number, windowMs: number, keyFn: (req: Request) => string) {
  const buckets = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = keyFn(req);
    const now = Date.now();
    const cutoff = now - windowMs;
    const arr = (buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (arr.length >= maxRequests) {
      res.status(429).json({
        ok: false,
        error: 'Too many requests. Please slow down and retry.',
        code: 'RATE_LIMITED',
      });
      return;
    }
    arr.push(now);
    buckets.set(key, arr);
    if (buckets.size > 5000) {
      for (const [k, v] of buckets.entries()) {
        const alive = v.filter((ts) => ts > cutoff);
        if (alive.length === 0) buckets.delete(k);
        else buckets.set(k, alive);
      }
    }
    next();
  };
}

const directLoginRateLimiter = createSlidingRateLimiter(
  20,
  15 * 60_000,
  (req) => `${getClientIp(req)}:${String(req.body?.email || '').trim().toLowerCase().slice(0, 120)}`
);

const orderSubmitRateLimiter = createSlidingRateLimiter(
  120,
  60_000,
  (req) => `${getClientIp(req)}:${String(req.params.accountRef || '')}`
);

// 1. Server-to-server direct login credential verification (Argon2id/bcrypt on TRADE DERIV only)
router.post(
  '/integrations/metat5/auth/verify-credentials',
  requireMetaT5ServiceAuth,
  directLoginRateLimiter,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const loginBody = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const email = String(loginBody.email || '').trim();
      const password = String(loginBody.password || '');
      const accountRef = parseOptionalAccountRef(loginBody.accountRef);
      const isVirtual = parseOptionalEnvironment(loginBody);

      const result = await verifyMetaT5DirectLogin({
        email,
        password,
        accountRef,
        isVirtual,
        keyId: req.metat5KeyId!,
        ipAddress: getClientIp(req),
      });

      const stream = mintBrokerStreamToken({
        userId: result.user.userId,
        accountRef: result.primaryAccount.metat5AccountRef,
        keyId: req.metat5KeyId!,
      });

      res.json({
        ok: true,
        broker: getBrokerIdentityForAccount(result.primaryAccount.isVirtual),
        metat5AccountRef: result.metat5AccountRef,
        user: result.user,
        accounts: result.accounts,
        primaryAccount: result.primaryAccount,
        selectedAccount: result.selectedAccount,
        stream,
      });
    } catch (err) {
      if (err instanceof MetaT5Error && (err.code === 'INVALID_ACCOUNT_REF' || err.code === 'INVALID_ENVIRONMENT')) {
        console.warn('[METAT5] Auth/SSO rejected', {
          endpoint: 'auth/verify-credentials',
          code: err.code,
          keyId: req.metat5KeyId ?? null,
          ip: getClientIp(req),
        });
      }
      sendMetaT5Error(res, err);
    }
  }
);

// 2. Mint short-lived /ws/metat5 stream token (service-to-service)
router.post(
  '/integrations/metat5/stream/token',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const accountRef = assertValidAccountRef(String(body.accountRef || ''));
      const expectedUserId = parseExpectedUserId(body);
      const expectedIsVirtual = parseOptionalEnvironment(body);
      const { account, owner } = await getMetaT5AccountByRef(accountRef);
      if (expectedUserId !== null && owner.userId !== expectedUserId) {
        console.warn('[METAT5] Ownership rejected', {
          endpoint: 'stream/token',
          code: 'ACCOUNT_OWNERSHIP_MISMATCH',
          accountRef,
          expectedUserId,
          ip: getClientIp(req),
        });
        throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to specified user.');
      }
      if (expectedIsVirtual !== undefined && account.isVirtual !== expectedIsVirtual) {
        throw new MetaT5Error(
          400,
          'ENVIRONMENT_MISMATCH',
          `Requested environment (${expectedIsVirtual ? 'demo' : 'real'}) does not match account ${accountRef} (${account.environment}).`
        );
      }
      const stream = mintBrokerStreamToken({
        userId: owner.userId,
        accountRef: account.metat5AccountRef,
        keyId: req.metat5KeyId!,
        ttlSeconds: Number(body.ttlSeconds || 300),
      });
      res.json({
        ok: true,
        accountRef: account.metat5AccountRef,
        metat5AccountRef: account.metat5AccountRef,
        cfdAccountId: account.metat5AccountRef,
        tradeDerivUserId: owner.userId,
        broker: getBrokerIdentityForAccount(account.isVirtual),
        brokerName: account.brokerName,
        server: account.server,
        region: account.region,
        environment: account.environment,
        accountMode: account.accountMode,
        leverage: account.leverage,
        marginMode: account.marginMode,
        ...stream,
      });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 3. Mint short-lived /ws/metat5 stream token for authenticated TRADE DERIV user
router.post(
  '/integrations/metat5/accounts/:accountRef/stream-token',
  requireAuth,
  requireDb,
  async (req: AuthRequest, res: Response) => {
    try {
      const userId = req.user!.id;
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const { account, owner } = await getMetaT5AccountByRef(accountRef);
      if (owner.userId !== userId) {
        console.warn('[METAT5] Ownership rejected', {
          endpoint: 'accounts/:accountRef/stream-token',
          code: 'ACCOUNT_OWNERSHIP_MISMATCH',
          accountRef,
          expectedUserId: userId,
          ip: getClientIp(req),
        });
        throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to the authenticated user.');
      }
      const stream = mintBrokerStreamToken({ userId, accountRef: account.metat5AccountRef });
      res.json({ ok: true, accountRef: account.metat5AccountRef, ...stream });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 4. Authoritative instrument specifications (ETag + 60s private cache to minimize bandwidth & DB load)
router.get(
  '/integrations/metat5/instruments',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const category = typeof req.query.category === 'string' ? req.query.category.trim() : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;
      const tradableOnly = req.query.includeDisabled === 'true' ? false : true;
      const instruments = await listBrokerInstruments({ category, search, tradableOnly });
      const bodyStr = JSON.stringify({ ok: true, count: instruments.length, instruments });
      const etag = computeWeakEtag(bodyStr);
      res.removeHeader('Pragma');
      res.setHeader('Cache-Control', 'private, max-age=60');
      res.setHeader('ETag', etag);
      if (checkNotModified(req, res, etag)) return;
      res.type('application/json').send(bodyStr);
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

router.get(
  '/integrations/metat5/instruments/:symbol',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const instrument = await getBrokerInstrument(req.params.symbol);
      const bodyStr = JSON.stringify({ ok: true, instrument });
      const etag = computeWeakEtag(bodyStr);
      res.removeHeader('Pragma');
      res.setHeader('Cache-Control', 'private, max-age=60');
      res.setHeader('ETag', etag);
      if (checkNotModified(req, res, etag)) return;
      res.type('application/json').send(bodyStr);
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 5. Validated live broker quotes (Official Deriv public market-data feed)
router.get(
  '/integrations/metat5/quotes',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const rawSymbols = typeof req.query.symbols === 'string' ? req.query.symbols : '';
      const symbols = rawSymbols
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 50);
      if (symbols.length === 0) {
        throw new MetaT5Error(400, 'SYMBOLS_REQUIRED', 'Query parameter ?symbols=SYM1,SYM2 is required.');
      }
      const quotes: Record<string, unknown> = {};
      const errors: Record<string, { code: string; error: string }> = {};
      await Promise.all(
        symbols.map(async (sym) => {
          try {
            const spec = await getBrokerInstrument(sym);
            derivWs.ensureSymbolSubscribed(spec.symbol).catch(() => {});
            quotes[spec.symbol] = await getValidatedBrokerQuote(spec, { fetchIfMissing: true });
          } catch (err) {
            if (err instanceof MetaT5Error) {
              errors[sym] = { code: err.code, error: err.message };
            } else {
              errors[sym] = { code: 'QUOTE_ERROR', error: 'Quote lookup failed.' };
            }
          }
        })
      );
      res.json({
        ok: true,
        quotes,
        errors,
        derivFeedConnected: derivWs.getDiagnostics(false).connected,
        strictDerivQuotes: config.metat5.strictDerivQuotes,
        serverTime: Date.now(),
      });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 6. Historical candles synced from Official Deriv public market data
router.get(
  '/integrations/metat5/candles',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const symbol = String(req.query.symbol || '').trim();
      if (!symbol) {
        throw new MetaT5Error(400, 'SYMBOL_REQUIRED', 'Query parameter ?symbol= is required.');
      }
      const spec = await getBrokerInstrument(symbol);
      const granularity = Math.max(60, Math.min(86400, Math.trunc(Number(req.query.granularity || 60)) || 60));
      const count = Math.max(10, Math.min(500, Math.trunc(Number(req.query.count || 120)) || 120));
      const result = await derivWs.fetchCandlesDetailed(spec.symbol, granularity, count);
      res.json({
        ok: result.candles.length > 0,
        symbol: spec.symbol,
        granularity,
        source: result.source,
        lastUpdated: result.lastUpdated,
        candles: result.candles,
        ...(result.error ? { error: result.error } : {}),
      });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 7. Authoritative broker account snapshot (balance, equity, margin, open positions, pending orders, recent deals, seq)
router.get(
  '/integrations/metat5/accounts/:accountRef/snapshot',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.query as Record<string, unknown>);
      const expectedIsVirtual = parseOptionalEnvironment({
        environment: req.query.environment,
        accountMode: req.query.accountMode,
        mode: req.query.mode,
      });
      const snapshot = await getBrokerAccountSnapshot(accountRef, {
        userId: expectedUserId ?? undefined,
      });
      if (expectedIsVirtual !== undefined && snapshot.account.isVirtual !== expectedIsVirtual) {
        throw new MetaT5Error(
          400,
          'ENVIRONMENT_MISMATCH',
          `Requested environment (${expectedIsVirtual ? 'demo' : 'real'}) does not match account ${accountRef} (${snapshot.account.environment}).`
        );
      }
      res.json({ ok: true, ...snapshot });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 8. List open / closed / all positions
router.get(
  '/integrations/metat5/accounts/:accountRef/positions',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.query as Record<string, unknown>);
      const rawStatus = String(req.query.status || 'open').toLowerCase();
      const status = rawStatus === 'closed' || rawStatus === 'all' ? rawStatus : 'open';
      const positions = await listBrokerPositions({
        accountRef,
        userId: expectedUserId ?? undefined,
        status,
        limit: Number(req.query.limit || 100),
      });
      res.json({ ok: true, accountRef, positions });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 9. List pending / historical orders
router.get(
  '/integrations/metat5/accounts/:accountRef/orders',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.query as Record<string, unknown>);
      const rawStatus = String(req.query.status || 'pending').toLowerCase();
      const validStatuses = new Set(['pending', 'filled', 'cancelled', 'rejected', 'all']);
      const status = (validStatuses.has(rawStatus) ? rawStatus : 'pending') as
        | 'pending'
        | 'filled'
        | 'cancelled'
        | 'rejected'
        | 'all';
      const orders = await listBrokerOrders({
        accountRef,
        userId: expectedUserId ?? undefined,
        status,
        limit: Number(req.query.limit || 100),
      });
      res.json({ ok: true, accountRef, orders });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 10. Submit MARKET or pending order (BUY_LIMIT, SELL_LIMIT, BUY_STOP, SELL_STOP)
router.post(
  '/integrations/metat5/accounts/:accountRef/orders',
  requireMetaT5ServiceAuth,
  orderSubmitRateLimiter,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.body as Record<string, unknown>);
      const result = await submitBrokerOrder({
        accountRef,
        userId: expectedUserId ?? undefined,
        symbol: String(req.body?.symbol || ''),
        orderType: req.body?.orderType ?? req.body?.type ?? 'MARKET',
        side: req.body?.side,
        volume: req.body?.volume ?? req.body?.lots,
        triggerPrice: req.body?.triggerPrice ?? req.body?.price,
        requestedPrice: req.body?.requestedPrice,
        slippageMaxPoints: req.body?.slippageMaxPoints ?? req.body?.slippage,
        sl: req.body?.sl ?? req.body?.stopLoss,
        tp: req.body?.tp ?? req.body?.takeProfit,
        comment: req.body?.comment,
        idempotencyKey: getIdempotencyKey(req),
        actorType: 'service',
        actorId: req.metat5KeyId!,
        ipAddress: getClientIp(req),
      });
      res.status(result.status).json(result.body);
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 11. Modify pending order trigger/SL/TP
router.patch(
  '/integrations/metat5/accounts/:accountRef/orders/:orderId',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.body as Record<string, unknown>);
      const result = await modifyBrokerOrder({
        accountRef,
        orderUid: String(req.params.orderId || '').trim(),
        userId: expectedUserId ?? undefined,
        triggerPrice: req.body?.triggerPrice ?? req.body?.price,
        sl: req.body?.sl !== undefined ? req.body.sl : req.body?.stopLoss,
        tp: req.body?.tp !== undefined ? req.body.tp : req.body?.takeProfit,
        actorType: 'service',
        actorId: req.metat5KeyId!,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 12. Cancel pending order
router.post(
  '/integrations/metat5/accounts/:accountRef/orders/:orderId/cancel',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.body as Record<string, unknown>);
      const result = await cancelBrokerOrder({
        accountRef,
        orderUid: String(req.params.orderId || '').trim(),
        userId: expectedUserId ?? undefined,
        actorType: 'service',
        actorId: req.metat5KeyId!,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 13. Modify open position SL/TP
router.patch(
  '/integrations/metat5/accounts/:accountRef/positions/:positionId',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.body as Record<string, unknown>);
      const result = await modifyBrokerPosition({
        accountRef,
        positionUid: String(req.params.positionId || '').trim(),
        userId: expectedUserId ?? undefined,
        sl: req.body?.sl !== undefined ? req.body.sl : req.body?.stopLoss,
        tp: req.body?.tp !== undefined ? req.body.tp : req.body?.takeProfit,
        actorType: 'service',
        actorId: req.metat5KeyId!,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 14. Partial or full close position
router.post(
  '/integrations/metat5/accounts/:accountRef/positions/:positionId/close',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.body as Record<string, unknown>);
      const result = await closeBrokerPosition({
        accountRef,
        positionUid: String(req.params.positionId || '').trim(),
        userId: expectedUserId ?? undefined,
        volume: req.body?.volume ?? req.body?.lots,
        idempotencyKey: getIdempotencyKey(req) || undefined,
        actorType: 'service',
        actorId: req.metat5KeyId!,
        ipAddress: getClientIp(req),
      });
      res.status(result.status).json(result.body);
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 15. Immutable execution / deal history
router.get(
  '/integrations/metat5/accounts/:accountRef/deals',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.query as Record<string, unknown>);
      const deals = await listBrokerDeals({
        accountRef,
        userId: expectedUserId ?? undefined,
        limit: Number(req.query.limit || 50),
        offset: Number(req.query.offset || 0),
      });
      res.json({ ok: true, accountRef, deals });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 16. Persisted broker events catch-up (?sinceSeq=...)
router.get(
  '/integrations/metat5/accounts/:accountRef/events',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.query as Record<string, unknown>);
      const sinceSeq = Math.max(0, Math.trunc(Number(req.query.sinceSeq || 0)) || 0);
      const acctInfo = await getMetaT5AccountByRef(accountRef);
      if (expectedUserId !== null && acctInfo.owner.userId !== expectedUserId) {
        console.warn('[METAT5] Ownership rejected', {
          endpoint: 'accounts/:accountRef/events',
          code: 'ACCOUNT_OWNERSHIP_MISMATCH',
          accountRef,
          expectedUserId,
          ip: getClientIp(req),
        });
        throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to specified user.');
      }
      const events = await listBrokerEvents({
        accountRef,
        userId: expectedUserId ?? undefined,
        sinceSeq,
        limit: Number(req.query.limit || 100),
      });
      res.json({
        ok: true,
        accountRef,
        metat5AccountRef: acctInfo.account.metat5AccountRef,
        cfdAccountId: acctInfo.account.metat5AccountRef,
        tradeDerivUserId: acctInfo.owner.userId,
        broker: getBrokerIdentityForAccount(acctInfo.account.isVirtual),
        sinceSeq,
        events,
      });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 17. Controlled risk/SL/TP/pending-order sweep
router.post(
  '/integrations/metat5/accounts/:accountRef/risk-check',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const accountRef = assertValidAccountRef(req.params.accountRef);
      const expectedUserId = parseExpectedUserId(req.body as Record<string, unknown>);
      const acctInfo = await getMetaT5AccountByRef(accountRef);
      if (expectedUserId !== null && acctInfo.owner.userId !== expectedUserId) {
        throw new MetaT5Error(403, 'ACCOUNT_OWNERSHIP_MISMATCH', 'Account does not belong to specified user.');
      }
      const summary = await evaluateBrokerRiskAndTriggers(accountRef);
      res.json({ ok: true, accountRef, ...summary });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

// 18. Idempotent daily swap rollover trigger
router.post(
  '/integrations/metat5/rollover/swap',
  requireMetaT5ServiceAuth,
  async (req: MetaT5ServiceRequest, res: Response) => {
    try {
      const rolloverDate =
        typeof req.body?.rolloverDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.rolloverDate)
          ? req.body.rolloverDate
          : undefined;
      const accountRef =
        typeof req.body?.accountRef === 'string' && req.body.accountRef.trim()
          ? assertValidAccountRef(req.body.accountRef)
          : undefined;
      const summary = await applyDailySwapRollover({ rolloverDate, accountRef });
      res.json({ ok: true, ...summary });
    } catch (err) {
      sendMetaT5Error(res, err);
    }
  }
);

export default router;
