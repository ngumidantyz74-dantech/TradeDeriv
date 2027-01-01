import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import dotenv from 'dotenv';

dotenv.config();

interface RuntimeSecrets {
  jwtSecret: string;
  botGateJwtSecret: string;
  tokenEncryptionKey: string;
}

function loadOrCreateRuntimeSecrets(): RuntimeSecrets {
  const needsJwt = !process.env.JWT_SECRET;
  const needsBot = !process.env.BOT_GATE_JWT_SECRET;
  const needsEnc = !process.env.TOKEN_ENCRYPTION_KEY;
  if (!needsJwt && !needsBot && !needsEnc) {
    return {
      jwtSecret: process.env.JWT_SECRET!,
      botGateJwtSecret: process.env.BOT_GATE_JWT_SECRET!,
      tokenEncryptionKey: process.env.TOKEN_ENCRYPTION_KEY!,
    };
  }

  const baseDir = process.env.PGLITE_DATA_DIR
    ? path.resolve(process.env.PGLITE_DATA_DIR)
    : path.resolve(process.cwd(), 'data');
  const secretsFile = path.join(baseDir, '.runtime-secrets.json');

  let stored: Partial<RuntimeSecrets> = {};
  try {
    if (fs.existsSync(secretsFile)) {
      const parsed = JSON.parse(fs.readFileSync(secretsFile, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        stored = parsed;
      }
    }
  } catch {
    stored = {};
  }

  let updated = false;
  const validHex = (v: unknown) => typeof v === 'string' && v.length >= 48;

  if (!validHex(stored.jwtSecret)) {
    stored.jwtSecret = `td_jwt_${crypto.randomBytes(32).toString('hex')}`;
    updated = true;
  }
  if (!validHex(stored.botGateJwtSecret)) {
    stored.botGateJwtSecret = `td_bot_${crypto.randomBytes(32).toString('hex')}`;
    updated = true;
  }
  if (!validHex(stored.tokenEncryptionKey)) {
    stored.tokenEncryptionKey = crypto.randomBytes(32).toString('hex');
    updated = true;
  }

  if (updated) {
    try {
      fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(secretsFile, JSON.stringify(stored, null, 2), { mode: 0o600 });
    } catch {
      // Ephemeral memory fallback if filesystem is read-only
    }
  }

  return {
    jwtSecret: process.env.JWT_SECRET || stored.jwtSecret!,
    botGateJwtSecret: process.env.BOT_GATE_JWT_SECRET || stored.botGateJwtSecret!,
    tokenEncryptionKey: process.env.TOKEN_ENCRYPTION_KEY || stored.tokenEncryptionKey!,
  };
}

const runtimeSecrets = loadOrCreateRuntimeSecrets();

const rawQuantumDomain = (process.env.QUANTUM_DOMAIN || 'dqianalyser.site')
  .trim()
  .toLowerCase()
  .replace(/^https?:\/\//, '')
  .replace(/\/.*$/, '')
  .replace(/:\d+$/, '');

const rawMainSiteDomain = (process.env.MAIN_SITE_DOMAIN || `app.${rawQuantumDomain}`)
  .trim()
  .toLowerCase()
  .replace(/^https?:\/\//, '')
  .replace(/\/.*$/, '')
  .replace(/:\d+$/, '');

const rawMt5Domain = (process.env.MT5_DOMAIN || `mt5.${rawQuantumDomain}`)
  .trim()
  .toLowerCase()
  .replace(/^https?:\/\//, '')
  .replace(/\/.*$/, '')
  .replace(/:\d+$/, '');

const resolvedIsProduction =
  process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';

export const OFFICIAL_DERIV_PUBLIC_WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';
export const LEGACY_DERIV_AUTH_WS_URL = 'wss://ws.derivws.com/websockets/v3';

export function isDeprecatedDerivWsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    return parsed.hostname.toLowerCase() === 'red.derivws.com';
  } catch {
    return /red\.derivws\.com/i.test(String(rawUrl || ''));
  }
}

export function buildPublicDerivWsUrl(baseUrl: string, appId?: string): string {
  const clean = String(baseUrl || '').trim() || OFFICIAL_DERIV_PUBLIC_WS_URL;
  const safeBase = isDeprecatedDerivWsUrl(clean) ? OFFICIAL_DERIV_PUBLIC_WS_URL : clean;
  if (/\/trading\/v1\/options\/ws\/public\/?(?:\?|$)/i.test(safeBase)) {
    return safeBase.split('?')[0].replace(/\/+$/, '');
  }
  const resolvedAppId = String(appId || '1089').trim() || '1089';
  return `${safeBase.split('?')[0]}?app_id=${encodeURIComponent(resolvedAppId)}&l=EN&brand=deriv`;
}

const rawDerivWsUrl = (process.env.DERIV_WS_URL || '').trim();
if (rawDerivWsUrl && isDeprecatedDerivWsUrl(rawDerivWsUrl)) {
  console.warn(
    `[DERIV WS] Ignoring deprecated endpoint in DERIV_WS_URL (red.derivws.com); using ${OFFICIAL_DERIV_PUBLIC_WS_URL}.`
  );
}
const resolvedDerivWsUrl =
  rawDerivWsUrl && !isDeprecatedDerivWsUrl(rawDerivWsUrl)
    ? rawDerivWsUrl
    : OFFICIAL_DERIV_PUBLIC_WS_URL;

if (resolvedIsProduction) {
  const missingSecretEnvVars = (
    [
      ['JWT_SECRET', process.env.JWT_SECRET],
      ['BOT_GATE_JWT_SECRET', process.env.BOT_GATE_JWT_SECRET],
      ['TOKEN_ENCRYPTION_KEY', process.env.TOKEN_ENCRYPTION_KEY],
    ] as const
  )
    .filter(([, val]) => !String(val || '').trim())
    .map(([name]) => name);

  if (missingSecretEnvVars.length > 0) {
    console.warn(
      `[SECURITY CONFIG] Missing persistent environment variable(s) in production: ${missingSecretEnvVars.join(', ')}. ` +
        'Set them explicitly in your host environment so sessions and encrypted tokens survive restarts/deploys.'
    );
  }

  const rawMt5Base = (process.env.METAT5_BASE_URL || '').trim();
  const rawMt5Hmac = (process.env.METAT5_HMAC_SECRET || '').trim();
  const rawMt5LegacyUrl = (process.env.METAT5_URL || '').trim();
  const rawMt5LegacyTtl = (process.env.METAT5_SSO_TICKET_TTL_SEC || '').trim();
  const rawMt5CanonicalTtl = (process.env.METAT5_SSO_TICKET_TTL_SECONDS || '').trim();
  const rawMt5SsoSecret = (process.env.METAT5_SSO_SHARED_SECRET || '').trim();
  const rawTradeDerivS2sSecret = (process.env.TRADE_DERIV_S2S_SECRET || '').trim();

  if (rawMt5LegacyUrl && !rawMt5Base) {
    console.warn(
      '[METAT5 CONFIG] Legacy METAT5_URL is set without METAT5_BASE_URL. TradeDeriv reads METAT5_BASE_URL; METAT5 integration remains disabled until METAT5_BASE_URL is configured.'
    );
  }
  if (rawMt5LegacyTtl && !rawMt5CanonicalTtl) {
    console.warn(
      '[METAT5 CONFIG] Legacy METAT5_SSO_TICKET_TTL_SEC is set without METAT5_SSO_TICKET_TTL_SECONDS. TradeDeriv reads METAT5_SSO_TICKET_TTL_SECONDS.'
    );
  }
  if (!rawMt5Base || rawMt5Hmac.length < 32) {
    console.warn(
      '[METAT5 CONFIG] METAT5_BASE_URL and/or METAT5_HMAC_SECRET (>= 32 chars) missing or too short in production. METAT5 endpoints fail closed with 503 METAT5_NOT_CONFIGURED.'
    );
  }
  if (rawMt5Hmac && rawMt5SsoSecret && rawMt5Hmac === rawMt5SsoSecret) {
    console.warn(
      '[METAT5 CONFIG] METAT5_HMAC_SECRET and legacy METAT5_SSO_SHARED_SECRET share the same value. Keep distinct secrets separated.'
    );
  }
  if (rawMt5Hmac && rawTradeDerivS2sSecret && rawMt5Hmac === rawTradeDerivS2sSecret) {
    console.warn(
      '[METAT5 CONFIG] METAT5_HMAC_SECRET and TRADE_DERIV_S2S_SECRET must have distinct values. Rotate one secret in Render environment settings.'
    );
  }
  if ((process.env.TRADE_EVENTS_PATH || '').trim()) {
    console.warn(
      '[METAT5 CONFIG] TRADE_EVENTS_PATH is not supported by TradeDeriv. Broker events are served at GET /api/integrations/metat5/accounts/:accountRef/events.'
    );
  }
  if ((process.env.METAT5_SSO_ISSUER || '').trim() || (process.env.METAT5_SSO_AUDIENCE || '').trim()) {
    console.warn(
      '[METAT5 CONFIG] METAT5_SSO_ISSUER and METAT5_SSO_AUDIENCE are not read by runtime SSO or stream-token verifiers. Stream JWT issuer/audience are fixed ("trade-deriv-broker" / "metat5-stream").'
    );
  }
}

const defaultProdMainUrl = rawMainSiteDomain ? `https://${rawMainSiteDomain}` : '';

export const config = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: resolvedIsProduction ? 'production' : process.env.NODE_ENV || 'development',
  databaseUrl: (process.env.DATABASE_URL || '').trim(),
  appUrl: (
    process.env.APP_URL ||
    process.env.FRONTEND_URL ||
    (resolvedIsProduction ? defaultProdMainUrl : '') ||
    process.env.RENDER_EXTERNAL_URL ||
    'http://localhost:3000'
  ).replace(/\/+$/, ''),
  frontendUrl: (
    process.env.FRONTEND_URL ||
    process.env.APP_URL ||
    (resolvedIsProduction ? defaultProdMainUrl : '') ||
    process.env.RENDER_EXTERNAL_URL ||
    'http://localhost:3000'
  ).replace(/\/+$/, ''),
  jwtSecret: runtimeSecrets.jwtSecret,
  botGateJwtSecret: runtimeSecrets.botGateJwtSecret,
  tokenEncryptionKey: runtimeSecrets.tokenEncryptionKey,
  adminPrivateSlug: (process.env.ADMIN_PRIVATE_SLUG || 'pf-ops-9482').replace(/^\/+/, ''),
  adminBootstrapEmail: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
  adminBootstrapPassword: (process.env.ADMIN_PASSWORD || '').trim(),
  adminBootstrapFullName: (process.env.ADMIN_FULL_NAME || 'Platform Owner').trim(),

  derivAppId: (process.env.DERIV_APP_ID || process.env.VITE_DERIV_APP_ID || '1089').trim(),
  derivClientSecret: (process.env.DERIV_CLIENT_SECRET || '').trim(),
  derivOAuthUrl: (process.env.DERIV_OAUTH_URL || 'https://auth.deriv.com/oauth2/auth').trim(),
  derivLegacyOAuthUrl: 'https://oauth.deriv.com/oauth2/authorize',
  derivTokenUrl: 'https://auth.deriv.com/oauth2/token',
  derivApiBase: 'https://api.derivws.com',
  derivOAuthRedirectUri: (process.env.DERIV_OAUTH_REDIRECT_URI || '').trim().replace(/\/+$/, ''),
  derivOAuthScopes: (process.env.DERIV_OAUTH_SCOPES || 'trade account_manage').trim(),
  derivWsUrl: resolvedDerivWsUrl,
  derivAuthWsUrl: LEGACY_DERIV_AUTH_WS_URL,
  derivWsClusters: [
    OFFICIAL_DERIV_PUBLIC_WS_URL,
    LEGACY_DERIV_AUTH_WS_URL,
  ],

  brevoApiKey: process.env.BREVO_API_KEY || '',
  brevoSenderEmail: process.env.BREVO_SENDER_EMAIL || 'noreply@deriv.app',
  brevoSenderName: process.env.BREVO_SENDER_NAME || 'DERIV',

  quantumDomain: rawQuantumDomain,
  mainSiteDomain: rawMainSiteDomain,
  mt5Domain: rawMt5Domain,
  mt5TerminalPublicUrl: (process.env.MT5_TERMINAL_PUBLIC_URL || '').trim().replace(/\/+$/, ''),
  derivWebhookSecret: (process.env.DERIV_WEBHOOK_SECRET || '').trim(),
  zuritradeWebhookUrl: (process.env.ZURITRADE_WEBHOOK_URL || 'https://zuri.dqianalyser.site').trim().replace(/\/+$/, ''),
  metat5Url: (process.env.METAT5_URL || 'https://metat5.onrender.com').trim().replace(/\/+$/, ''),
  metat5Origin: (() => {
    const raw = (process.env.METAT5_URL || 'https://metat5.onrender.com').trim();
    try {
      const u = new URL(raw);
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : 'https://metat5.onrender.com';
    } catch {
      return 'https://metat5.onrender.com';
    }
  })(),
  metat5SsoIssuer: (
    process.env.METAT5_SSO_ISSUER ||
    process.env.FRONTEND_URL ||
    process.env.APP_URL ||
    (rawMainSiteDomain ? `https://${rawMainSiteDomain}` : 'https://app.dqianalyser.site')
  )
    .trim()
    .replace(/\/+$/, ''),
  metat5SsoAudience: (
    process.env.METAT5_SSO_AUDIENCE ||
    process.env.METAT5_URL ||
    'https://metat5.onrender.com'
  )
    .trim()
    .replace(/\/+$/, ''),
  metat5SsoSecret: (process.env.METAT5_SSO_SHARED_SECRET || '').trim(),
  metat5SsoTicketTtlSec: Math.min(180, Math.max(15, Math.trunc(Number(process.env.METAT5_SSO_TICKET_TTL_SEC || 60)) || 60)),
  metat5FeeBps: Math.min(50, Math.max(0, Number(process.env.METAT5_FEE_BPS ?? 1) || 0)),
  enableBackgroundStrategyEngine:
    String(process.env.ENABLE_BACKGROUND_STRATEGY_ENGINE || 'false').trim().toLowerCase() === 'true',
  forceAlwaysOnMarketData:
    String(process.env.FORCE_ALWAYS_ON_MARKET_DATA || 'false').trim().toLowerCase() === 'true',

  allowedHosts: (process.env.ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  corsAllowedOrigins: (process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  metat5: {
    baseUrl: (process.env.METAT5_BASE_URL || '').trim().replace(/\/+$/, ''),
    hmacSecret: (process.env.METAT5_HMAC_SECRET || '').trim(),
    serviceKeyId: (process.env.METAT5_SERVICE_KEY_ID || 'metat5-primary').trim(),
    ssoCallbackPath: (() => {
      const raw = (process.env.METAT5_SSO_CALLBACK_PATH || '/sso/callback').trim();
      if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('..')) {
        return '/sso/callback';
      }
      return raw;
    })(),
    ssoTicketTtlSeconds: (() => {
      const parsed = Number(process.env.METAT5_SSO_TICKET_TTL_SECONDS || 90);
      if (!Number.isFinite(parsed)) return 90;
      return Math.min(300, Math.max(30, Math.trunc(parsed)));
    })(),
    allowedOrigins: (process.env.METAT5_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    maxQuoteAgeMs: (() => {
      const parsed = Number(process.env.METAT5_MAX_QUOTE_AGE_MS || 15_000);
      return Number.isFinite(parsed) && parsed >= 1000 ? Math.min(120_000, Math.trunc(parsed)) : 15_000;
    })(),
    commissionPerLot: (() => {
      const parsed = Number(process.env.METAT5_COMMISSION_PER_LOT ?? 3.5);
      return Number.isFinite(parsed) && parsed >= 0 ? Math.min(500, parsed) : 3.5;
    })(),
    marginCallPct: (() => {
      const parsed = Number(process.env.METAT5_MARGIN_CALL_PCT ?? 100);
      return Number.isFinite(parsed) && parsed > 0 ? Math.min(500, parsed) : 100;
    })(),
    stopOutPct: (() => {
      const parsed = Number(process.env.METAT5_STOP_OUT_PCT ?? 50);
      return Number.isFinite(parsed) && parsed >= 0 ? Math.min(200, parsed) : 50;
    })(),
    defaultSlippagePoints: (() => {
      const parsed = Number(process.env.METAT5_SLIPPAGE_DEFAULT_PIPS ?? 20);
      return Number.isFinite(parsed) && parsed >= 0 ? Math.min(5000, parsed) : 20;
    })(),
    swapEnabled: String(process.env.METAT5_SWAP_ENABLED ?? 'true').toLowerCase() !== 'false',
    strictDerivQuotes: String(process.env.METAT5_STRICT_DERIV_QUOTES ?? 'false').toLowerCase() === 'true',
    brokerCompanyName: (process.env.BROKER_COMPANY_NAME || 'DERIV SVG LLC').trim() || 'DERIV SVG LLC',
    realServerName: (process.env.BROKER_REAL_SERVER || 'Deriv-Server-02').trim() || 'Deriv-Server-02',
    demoServerName: (process.env.BROKER_DEMO_SERVER || 'Deriv-Demo').trim() || 'Deriv-Demo',
    realServerRegion: (process.env.BROKER_REAL_SERVER_REGION || process.env.BROKER_SERVER_REGION || 'SVG').trim() || 'SVG',
    demoServerRegion: (process.env.BROKER_DEMO_SERVER_REGION || process.env.BROKER_SERVER_REGION || 'SVG').trim() || 'SVG',
    get enabled(): boolean {
      return Boolean(
        (process.env.METAT5_BASE_URL || '').trim() &&
          (process.env.METAT5_HMAC_SECRET || '').trim().length >= 32
      );
    },
  },
};

const VALID_HOSTNAME_RE =
  /^(?:\[[0-9a-f:]+\]|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)$/i;

export function parseSingleHostname(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes(',') || /\s/.test(trimmed)) return null;
  const withoutPort = trimmed.startsWith('[')
    ? trimmed.replace(/\]:\d+$/, ']').toLowerCase()
    : trimmed.replace(/:\d+$/, '').replace(/\.+$/, '').toLowerCase();
  if (!withoutPort || withoutPort.length > 253 || !VALID_HOSTNAME_RE.test(withoutPort)) {
    return null;
  }
  return withoutPort;
}

export function extractHostnameFromUrlOrHost(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parseSingleHostname(parsed.hostname);
  } catch {
    return parseSingleHostname(trimmed.replace(/^https?:\/\//i, '').replace(/\/.*$/, ''));
  }
}

export function isLoopbackOrPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '0.0.0.0' ||
    h === '[::1]' ||
    /^10\.\d+\.\d+\.\d+$/.test(h) ||
    /^192\.168\.\d+\.\d+$/.test(h) ||
    /^172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h)
  );
}

export function isQuantumHost(hostname?: string | null): boolean {
  const h = parseSingleHostname(hostname);
  if (!h || !config.quantumDomain) return false;
  return h === config.quantumDomain || h === `www.${config.quantumDomain}`;
}

function getApprovedMainSiteHostSet(): Set<string> {
  const set = new Set<string>();
  if (config.mainSiteDomain) {
    set.add(config.mainSiteDomain);
  }
  for (const raw of [
    process.env.FRONTEND_URL,
    process.env.APP_URL,
    process.env.RENDER_EXTERNAL_URL,
    ...config.allowedHosts,
    ...config.corsAllowedOrigins,
  ]) {
    const h = extractHostnameFromUrlOrHost(raw);
    if (h && !isQuantumHost(h)) {
      set.add(h);
    }
  }
  return set;
}

export function isAiStudioPreviewHost(hostname?: string | null): boolean {
  const h = parseSingleHostname(hostname);
  if (!h) return false;
  return /^ais-(?:dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i.test(h);
}

export function isMt5Host(hostname?: string | null): boolean {
  const h = parseSingleHostname(hostname);
  if (!h) return false;
  if (config.mt5Domain && (h === config.mt5Domain || h === `www.${config.mt5Domain}`)) {
    return true;
  }
  return /^mt5\./i.test(h) && Boolean(config.quantumDomain && h.endsWith(`.${config.quantumDomain}`));
}

export function isMainSiteHost(hostname?: string | null): boolean {
  const h = parseSingleHostname(hostname);
  if (!h || isQuantumHost(h) || isMt5Host(h)) return false;
  return getApprovedMainSiteHostSet().has(h) || isAiStudioPreviewHost(h);
}

export function isApprovedRequestHost(hostname?: string | null, reqPath = '/'): boolean {
  const h = parseSingleHostname(hostname);
  if (!h) return false;
  if (isQuantumHost(h) || isMt5Host(h) || isMainSiteHost(h)) {
    return true;
  }
  // Allow internal Render / container health probes on /api/health
  if (reqPath === '/api/health' && isLoopbackOrPrivateHost(h)) {
    return true;
  }
  // Allow loopback/private hosts
  if (isLoopbackOrPrivateHost(h)) {
    return true;
  }
  return false;
}

export type HeaderReadableRequest =
  | Request
  | {
      headers?: Record<string, string | string[] | undefined>;
      get?: (name: string) => string | undefined;
    };

function readRequestHeader(req: HeaderReadableRequest, name: string): string | undefined {
  if (typeof req.get === 'function') {
    return req.get(name);
  }
  const val = req.headers?.[name.toLowerCase()];
  return Array.isArray(val) ? val.join(',') : val;
}

export function resolveValidatedRequestHost(req: HeaderReadableRequest): {
  valid: boolean;
  host: string | null;
  reason?: string;
} {
  const rawHost = readRequestHeader(req, 'host');
  const rawXfh = readRequestHeader(req, 'x-forwarded-host');

  if (rawXfh && rawXfh.includes(',')) {
    return { valid: false, host: null, reason: 'Multiple X-Forwarded-Host headers are not allowed' };
  }

  const parsedHost = rawHost ? parseSingleHostname(rawHost) : null;
  const parsedXfh = rawXfh ? parseSingleHostname(rawXfh) : null;

  if (rawHost && !parsedHost) {
    return { valid: false, host: null, reason: 'Malformed Host header' };
  }
  if (rawXfh && !parsedXfh) {
    return { valid: false, host: null, reason: 'Malformed X-Forwarded-Host header' };
  }

  // When Host is already a public domain (e.g. Render edge -> app), reject mismatching X-Forwarded-Host spoofing
  if (parsedHost && !isLoopbackOrPrivateHost(parsedHost)) {
    if (parsedXfh && parsedXfh !== parsedHost) {
      return { valid: false, host: null, reason: 'Mismatched X-Forwarded-Host header rejected' };
    }
    return { valid: true, host: parsedHost };
  }

  // Only allow X-Forwarded-Host when Host is loopback/internal proxy
  const resolved = parsedXfh || parsedHost;
  return { valid: Boolean(resolved), host: resolved };
}

function isLocalOrPlaceholderUrl(url: string): boolean {
  const lower = String(url || '').trim().toLowerCase();
  return (
    !lower ||
    lower.includes('localhost') ||
    lower.includes('127.0.0.1') ||
    lower.includes('my_app_url') ||
    lower.includes('your-service') ||
    lower.includes('example.com')
  );
}

export function getMainSitePublicUrl(): string {
  const candidates = [
    process.env.FRONTEND_URL,
    process.env.APP_URL,
    config.mainSiteDomain ? `https://${config.mainSiteDomain}` : '',
    process.env.RENDER_EXTERNAL_URL,
  ];
  for (const c of candidates) {
    if (c && !isLocalOrPlaceholderUrl(c)) {
      try {
        const u = new URL(c);
        if (!isQuantumHost(u.hostname)) {
          return c.replace(/\/+$/, '');
        }
      } catch {
        // ignore invalid url
      }
    }
  }
  return '';
}

export function resolvePublicOrigin(req?: Request): string {
  if (req) {
    const validated = resolveValidatedRequestHost(req);
    if (validated.valid && validated.host && isApprovedRequestHost(validated.host, req.path)) {
      const protoHeader = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
      const safeProto = protoHeader === 'http' && isLoopbackOrPrivateHost(validated.host) ? 'http' : 'https';
      if (!isLoopbackOrPrivateHost(validated.host)) {
        return `${safeProto}://${validated.host}`.replace(/\/+$/, '');
      }
    }
  }
  const envOrigin =
    process.env.FRONTEND_URL ||
    process.env.APP_URL ||
    (config.nodeEnv === 'production' && config.mainSiteDomain ? `https://${config.mainSiteDomain}` : '') ||
    process.env.RENDER_EXTERNAL_URL ||
    '';
  if (envOrigin && !isLocalOrPlaceholderUrl(envOrigin)) {
    return envOrigin.replace(/\/+$/, '');
  }
  if (req) {
    const protoHeader = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
    const validated = resolveValidatedRequestHost(req);
    const hostHeader = validated.valid && validated.host ? validated.host : '';
    if (hostHeader) {
      return `${protoHeader === 'http' ? 'http' : 'https'}://${hostHeader}`.replace(/\/+$/, '');
    }
  }
  return config.frontendUrl;
}

export function getDerivRedirectUri(req?: Request, explicitOrigin?: string): string {
  if (config.derivOAuthRedirectUri && !isLocalOrPlaceholderUrl(config.derivOAuthRedirectUri)) {
    return config.derivOAuthRedirectUri.replace(/\/+$/, '');
  }
  if (explicitOrigin && !isLocalOrPlaceholderUrl(explicitOrigin)) {
    try {
      const u = new URL(explicitOrigin);
      if (isMainSiteHost(u.hostname)) {
        return `${u.origin.replace(/\/+$/, '')}/api/deriv/oauth/callback`;
      }
    } catch {
      // ignore invalid explicit origin
    }
  }
  return `${resolvePublicOrigin(req).replace(/\/+$/, '')}/api/deriv/oauth/callback`;
}
