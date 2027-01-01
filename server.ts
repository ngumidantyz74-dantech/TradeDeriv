import './server/middleware/async-errors.ts';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import { WebSocketServer, WebSocket } from 'ws';

import {
  config,
  resolveValidatedRequestHost,
  isQuantumHost,
  isMt5Host,
  isMainSiteHost,
  isApprovedRequestHost,
  getMainSitePublicUrl,
  parseSingleHostname,
  isLoopbackOrPrivateHost,
} from './server/config.ts';
import {
  pool,
  query,
  ensureDatabaseSchema,
  checkDatabaseHealth,
  requireDb,
  getSetting,
  getCachedSetting,
  logSystemError,
  pruneStaleOperationalData,
  startLogRetentionScheduler,
  stopLogRetentionScheduler,
  closeDatabasePool,
  formatDatabaseErrorSummary,
  getDatabaseStats,
} from './server/db.ts';
import { derivWs } from './server/deriv-client.ts';
import { startMtmPositionMonitor, stopMtmPositionMonitor } from './server/trade-execution.ts';
import { startDailyPnlEmailScheduler } from './server/daily-pnl-email.ts';
import { restoreBotRunsOnStartup } from './server/bot-engine-service.ts';

import authRoutes from './server/routes/auth.ts';
import derivRoutes, { handleDerivOAuthCallback } from './server/routes/deriv.ts';
import cashierRoutes, { startPendingWithdrawalScheduler, stopPendingWithdrawalScheduler } from './server/routes/cashier.ts';
import marketRoutes from './server/routes/market.ts';
import ordersRoutes from './server/routes/orders.ts';
import adminRoutes from './server/routes/admin.ts';
import intelligenceRoutes, { evaluateSmartAlertsForTick } from './server/routes/intelligence.ts';
import quantumRoutes from './server/routes/quantum.ts';
import metat5Routes from './server/routes/metat5.ts';
import mt5TerminalRoutes from './server/routes/mt5-terminal.ts';
import terminalRoutes from './server/routes/terminal.ts';
import { derivFeed } from './server/terminal/deriv-feed.ts';
import { initTerminalEngine } from './server/terminal/engine.ts';
import { createTerminalWebSocketServer } from './server/terminal/ws-terminal.ts';
import { startScalperBotWorker, stopScalperBotWorker } from './server/terminal/scalper-bot-engine.ts';
import {
  getActiveExposureSymbols,
  getBrokerEngineStats,
  startMetaT5BrokerMonitor,
  stopMetaT5BrokerMonitor,
} from './server/metat5/broker-engine.ts';
import {
  createMetaT5BrokerWebSocketServer,
  getActiveMetaT5SubscribedSymbols,
  getMetaT5RealtimeStats,
  shutdownMetaT5BrokerWebSocketServer,
} from './server/metat5/realtime.ts';
import {
  compressionAndBandwidthMiddleware,
  bandwidthMonitor,
  computeWeakEtag,
  setPublicCacheHeaders,
  checkNotModified,
  registerWsClientCountProvider,
  registerWsStatsProvider,
} from './server/bandwidth-monitor.ts';
import {
  parseCookies,
  USER_SESSION_COOKIE,
  QUANTUM_SESSION_COOKIE,
  setStrictNoCacheHeaders,
} from './server/middleware/auth.ts';
import { getSessionRevokedBeforeEpoch, verifyActiveQuantumSession } from './server/rbac-device.ts';

async function bootstrapServer() {
  const app = express();
  app.set('trust proxy', 1);
  const server = http.createServer(app);

  const isProdMode = config.nodeEnv === 'production' && fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));

  const configuredMainOriginHosts = new Set<string>();
  for (const rawOrigin of [
    config.frontendUrl,
    config.appUrl,
    config.mainSiteDomain ? `https://${config.mainSiteDomain}` : '',
    process.env.RENDER_EXTERNAL_URL || '',
  ]) {
    if (!rawOrigin) continue;
    try {
      const parsed = new URL(rawOrigin);
      const h = parseSingleHostname(parsed.hostname);
      if (h && !isQuantumHost(h)) {
        configuredMainOriginHosts.add(parsed.host.toLowerCase());
        configuredMainOriginHosts.add(h);
      }
    } catch {
      const h = parseSingleHostname(rawOrigin);
      if (h && !isQuantumHost(h)) configuredMainOriginHosts.add(h);
    }
  }

  const explicitCorsOriginHosts = new Set<string>();
  for (const rawOrigin of config.corsAllowedOrigins) {
    if (!rawOrigin) continue;
    try {
      const parsed = new URL(rawOrigin);
      explicitCorsOriginHosts.add(parsed.host.toLowerCase());
      const h = parseSingleHostname(parsed.hostname);
      if (h) explicitCorsOriginHosts.add(h);
    } catch {
      const h = parseSingleHostname(rawOrigin);
      if (h) explicitCorsOriginHosts.add(h);
    }
  }

  function isAllowedOrigin(originHeader: string | undefined, validatedReqHost: string | null): boolean {
    if (!originHeader) return true;
    try {
      const parsed = new URL(originHeader);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      const originHostname = parseSingleHostname(parsed.hostname);
      const originHost = parsed.host.toLowerCase();
      if (!originHostname) return false;

      // Always allow strict same-host origin
      if (validatedReqHost && (originHostname === validatedReqHost || originHost === validatedReqHost)) {
        return true;
      }

      // Allow explicitly configured CORS overrides only
      if (explicitCorsOriginHosts.has(originHost) || explicitCorsOriginHosts.has(originHostname)) {
        return true;
      }

      const reqIsQuantum = isQuantumHost(validatedReqHost);
      const originIsQuantum = isQuantumHost(originHostname);

      // Isolate Quantum Analyser origin from main site endpoints and vice versa
      if (reqIsQuantum) {
        return originIsQuantum;
      }
      if (originIsQuantum) {
        return false;
      }

      if (
        isMainSiteHost(originHostname) ||
        isMt5Host(originHostname) ||
        configuredMainOriginHosts.has(originHost) ||
        configuredMainOriginHosts.has(originHostname)
      ) {
        return true;
      }

      if (isLoopbackOrPrivateHost(originHostname)) {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  function isQuantumAllowedApiPath(method: string, reqPath: string): boolean {
    const m = method.toUpperCase();
    const p = reqPath.replace(/\/+$/, '') || '/';
    if (m === 'OPTIONS') return true;
    if (p === '/api/health' && m === 'GET') return true;
    if (p === '/api/settings/public' && m === 'GET') return true;
    if (p === '/api/auth/me' && m === 'GET') return true;
    if (p.startsWith('/api/quantum/') || p === '/api/quantum') return true;
    if ((p === '/api/market/instruments' || p === '/api/market/candles' || p === '/api/market/digit-analysis') && m === 'GET') {
      return true;
    }
    if (p === '/api/intelligence/analyze' && m === 'GET') return true;
    if ((p === '/api/bots/strategies' || p === '/api/bots/status') && m === 'GET') return true;
    if (p === '/api/bots/settings' && (m === 'GET' || m === 'PUT')) return true;
    if ((p === '/api/bots/run' || p === '/api/bots/stop' || p === '/api/bots/close-all') && m === 'POST') return true;
    if ((p === '/api/orders' && (m === 'GET' || m === 'POST')) || (p === '/api/trade/execute' && m === 'POST')) {
      return true;
    }
    if (/^\/api\/orders\/\d+\/close$/.test(p) && m === 'POST') return true;
    if ((p === '/api/journal' && (m === 'GET' || m === 'POST')) || (/^\/api\/journal\/\d+$/.test(p) && m === 'DELETE')) {
      return true;
    }
    if (p === '/api/analytics/performance' && m === 'GET') return true;
    if (p === '/api/deriv/accounts' && m === 'GET') return true;
    if (p === '/api/watchlists' && m === 'GET') return true;
    if ((p === '/api/notifications' && m === 'GET') || (/^\/api\/notifications\/(?:\d+|all)\/read$/.test(p) && m === 'PATCH')) {
      return true;
    }
    if (p === '/api/workspace/preferences' && (m === 'GET' || m === 'PUT')) return true;
    return false;
  }

  function isQuantumAllowedPagePath(reqPath: string): boolean {
    const p = reqPath.replace(/\/+$/, '').toLowerCase() || '/';
    return p === '/' || p === '/quantum' || p === '/quantum-analyser';
  }

  function isQuantumAllowedAssetPath(reqPath: string, prodMode: boolean): boolean {
    if (
      reqPath === '/sitemap.xml' ||
      reqPath.startsWith('/assets/') ||
      reqPath.startsWith('/src/assets/') ||
      /^\/(?:favicon|matches|falling|even_odd|over_under|rising)\.svg$/i.test(reqPath)
    ) {
      return true;
    }
    if (!prodMode) {
      if (
        /^\/(?:src|@vite|@react-refresh|@fs|@id|node_modules)\b/.test(reqPath) ||
        /\.(?:js|mjs|ts|tsx|css|svg|png|jpg|jpeg|webp|woff2?|map|json)$/i.test(reqPath)
      ) {
        return true;
      }
    }
    return false;
  }

  function injectQuantumHtmlMeta(rawHtml: string, isQuantum: boolean): string {
    if (!isQuantum) return rawHtml;
    const quantumUrl = `https://${config.quantumDomain || 'dqianalyser.site'}/`;
    const quantumDesc =
      'Quantum Analyser real-time Deriv synthetic digit scanner, market analytics, and automated Deriv Bot execution terminal.';
    const quantumJsonLd = JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebApplication',
          name: 'Quantum Analyser',
          url: quantumUrl,
          applicationCategory: 'FinanceApplication',
          operatingSystem: 'All',
          description: quantumDesc,
          offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        },
        {
          '@type': 'FAQPage',
          mainEntity: [
            {
              '@type': 'Question',
              name: 'What does Quantum Analyser provide?',
              acceptedAnswer: {
                '@type': 'Answer',
                text: 'Quantum Analyser scans live synthetic index tick streams to generate 90-second (1m 30s) digit predictions synced directly to automated 3-trade DBOT execution.',
              },
            },
          ],
        },
      ],
    }).replace(/</g, '\\u003c');
    const bootstrapScript = `<script>window.__QUANTUM_ISOLATED__=true;</script>`;
    let out = rawHtml
      .replace(/<title>[\s\S]*?<\/title>/i, '<title>Quantum Analyser — Deriv Options &amp; Bot Analyser</title>')
      .replace(/<link\s+rel="canonical"[^>]*>/i, `<link rel="canonical" href="${quantumUrl}" />`)
      .replace(/<meta\s+name="description"[^>]*>/i, `<meta name="description" content="${quantumDesc}" />`)
      .replace(
        /<meta\s+name="keywords"[^>]*>/i,
        '<meta name="keywords" content="Quantum Analyser, dqianalyser.site, Deriv digit scanner, synthetic indices prediction, DBOT automation" />'
      )
      .replace(/<meta\s+name="author"[^>]*>/i, '<meta name="author" content="Quantum Analyser" />')
      .replace(/<meta\s+property="og:site_name"[^>]*>/i, '<meta property="og:site_name" content="Quantum Analyser" />')
      .replace(/<meta\s+property="og:url"[^>]*>/i, `<meta property="og:url" content="${quantumUrl}" />`)
      .replace(
        /<meta\s+property="og:title"[^>]*>/i,
        '<meta property="og:title" content="Quantum Analyser — Deriv Options Analyser" />'
      )
      .replace(/<meta\s+property="og:description"[^>]*>/i, `<meta property="og:description" content="${quantumDesc}" />`)
      .replace(
        /<meta\s+property="og:image"[^>]*>/i,
        `<meta property="og:image" content="${quantumUrl}favicon.svg" />`
      )
      .replace(
        /<meta\s+property="og:image:alt"[^>]*>/i,
        '<meta property="og:image:alt" content="Quantum Analyser Real-Time Digit Terminal" />'
      )
      .replace(/<meta\s+name="twitter:url"[^>]*>/i, `<meta name="twitter:url" content="${quantumUrl}" />`)
      .replace(
        /<meta\s+name="twitter:title"[^>]*>/i,
        '<meta name="twitter:title" content="Quantum Analyser — Deriv Options Analyser" />'
      )
      .replace(/<meta\s+name="twitter:description"[^>]*>/i, `<meta name="twitter:description" content="${quantumDesc}" />`)
      .replace(
        /<meta\s+name="twitter:image"[^>]*>/i,
        `<meta name="twitter:image" content="${quantumUrl}favicon.svg" />`
      )
      .replace(
        /<script\s+type="application\/ld\+json">[\s\S]*?<\/script>/i,
        `<script type="application/ld+json">${quantumJsonLd}</script>`
      );
    if (out.includes('</head>')) {
      out = out.replace('</head>', `  ${bootstrapScript}\n  </head>`);
    } else {
      out = `${bootstrapScript}${out}`;
    }
    return out;
  }

  function injectMt5HtmlMeta(rawHtml: string, isMt5Subdomain: boolean): string {
    const mt5Title = 'MT5 Web Terminal — Deriv (SVG) LLC';
    const mt5Desc = 'Real-time MetaTrader 5 web terminal connected directly to TradeDeriv with live Deriv quotes, charts, and atomic execution.';
    const bootstrap = `<script>window.__MT5_HOST__=${isMt5Subdomain ? 'true' : 'false'};</script>`;
    let out = rawHtml
      .replace(/<title>[\s\S]*?<\/title>/i, `<title>${mt5Title}</title>`)
      .replace(/<meta\s+name="description"[^>]*>/i, `<meta name="description" content="${mt5Desc}" />`)
      .replace(/<meta\s+name="theme-color"[^>]*>/i, '<meta name="theme-color" content="#0B0E11" />');
    if (out.includes('</head>')) {
      out = out.replace('</head>', `  ${bootstrap}\n  </head>`);
    } else {
      out = `${bootstrap}${out}`;
    }
    return out;
  }

  // Sliding-window rate limiter for auth & Quantum scan endpoints
  const rateBuckets = new Map<string, number[]>();
  function createSlidingRateLimiter(windowMs: number, maxRequests: number, label: string) {
    return (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
      const key = `${label}:${ip}`;
      const now = Date.now();
      const hits = (rateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
      if (hits.length >= maxRequests) {
        res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
        return;
      }
      hits.push(now);
      if (rateBuckets.size > 5000) rateBuckets.clear();
      rateBuckets.set(key, hits);
      next();
    };
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          mediaSrc: ["'self'", 'blob:'],
          connectSrc: ["'self'", 'https:', 'wss:'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'", 'https://auth.deriv.com', 'https://oauth.deriv.com'],
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
      frameguard: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    })
  );

  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    next();
  });

  // Validate request Host / X-Forwarded-Host and enforce strict host allowlist before CORS & routing
  app.use((req, res, next) => {
    const hostCheck = resolveValidatedRequestHost(req);
    if (!hostCheck.valid || !hostCheck.host) {
      res.status(400).json({ error: hostCheck.reason || 'Invalid Host header' });
      return;
    }
    if (!isApprovedRequestHost(hostCheck.host, req.path)) {
      if (req.path.startsWith('/api')) {
        res.status(421).json({ error: 'Unknown or unauthorized hostname' });
      } else {
        res
          .status(421)
          .type('text/html')
          .send(
            '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>421 Misdirected Request</title></head><body style="font-family:sans-serif;background:#0B0E14;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;"><div style="text-align:center;"><h1 style="margin:0 0 8px;font-size:22px;">421 — Domain Not Authorized</h1><p style="margin:0;color:#94A3B8;font-size:14px;">This hostname is not configured for this service.</p></div></body></html>'
          );
      }
      return;
    }
    res.locals.validatedHost = hostCheck.host;
    res.locals.isQuantumHost = isQuantumHost(hostCheck.host);
    res.locals.isMt5Host = isMt5Host(hostCheck.host);
    res.locals.isMainSiteHost = !res.locals.isQuantumHost && !res.locals.isMt5Host;
    next();
  });

  app.use((req, res, next) => {
    const validatedHost = (res.locals.validatedHost as string | null) || null;
    cors({
      origin: (origin, callback) => {
        if (isAllowedOrigin(origin, validatedHost)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
    })(req, res, next);
  });
  app.use(compressionAndBandwidthMiddleware);
  app.use(
    express.json({
      limit: '25mb',
      verify: (req, _res, buf) => {
        const url = (req as express.Request).originalUrl || '';
        if (url.startsWith('/api/integrations/metat5')) {
          (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
        }
      },
    })
  );

  // Host-aware robots.txt & sitemap.xml so search crawlers index the right host routes
  app.get('/robots.txt', (req, res) => {
    res.vary('Host');
    const host = String(res.locals.validatedHost || config.mainSiteDomain || 'app.dqianalyser.site');
    const proto = isLoopbackOrPrivateHost(host) && req.protocol === 'http' ? 'http' : 'https';
    if (res.locals.isQuantumHost) {
      res
        .type('text/plain')
        .send(`User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${proto}://${host}/sitemap.xml\n`);
      return;
    }
    res
      .type('text/plain')
      .send(
        `User-agent: *\nAllow: /\nDisallow: /api/admin/\nDisallow: /${config.adminPrivateSlug}\n\nSitemap: ${proto}://${host}/sitemap.xml\n`
      );
  });

  app.get('/sitemap.xml', (req, res) => {
    res.vary('Host');
    const host = String(res.locals.validatedHost || config.mainSiteDomain || 'app.dqianalyser.site');
    const proto = isLoopbackOrPrivateHost(host) && req.protocol === 'http' ? 'http' : 'https';
    const base = `${proto}://${host}`;
    const lastmod = new Date().toISOString().slice(0, 10);
    if (res.locals.isQuantumHost) {
      res.type('application/xml').send(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${base}/</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>1.0</priority>\n  </url>\n  <url>\n    <loc>${base}/quantum</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>\n</urlset>\n`
      );
      return;
    }
    const urls = ['/', '/#options', '/#bot_builder', '/#smart_trader', '/#deriv_trader', '/#cfds', '/#exchange', '/quantum'];
    const entries = urls
      .map(
        (u, idx) =>
          `  <url>\n    <loc>${base}${u}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${idx < 5 ? 'daily' : 'weekly'}</changefreq>\n    <priority>${idx === 0 ? '1.0' : idx < 5 ? '0.9' : '0.8'}</priority>\n  </url>`
      )
      .join('\n');
    res.type('application/xml').send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`
    );
  });

  // Server-enforced host-based isolation for dqianalyser.site
  app.use((req, res, next) => {
    if (!res.locals.isQuantumHost) {
      next();
      return;
    }

    if (req.path === '/callback' || req.path === '/callback/') {
      res.status(404).send('Not Found');
      return;
    }
    if (req.path.startsWith('/api')) {
      if (!isQuantumAllowedApiPath(req.method, req.path)) {
        res.status(404).json({ error: 'API endpoint not found' });
        return;
      }
      next();
      return;
    }
    if (isQuantumAllowedPagePath(req.path) || isQuantumAllowedAssetPath(req.path, isProdMode)) {
      next();
      return;
    }
    res.status(404).type('text/html').send(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>404 Not Found</title></head><body style="font-family:sans-serif;background:#0B0E14;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;"><div style="text-align:center;"><h1 style="margin:0 0 8px;font-size:24px;">404 — Not Found</h1><p style="margin:0;color:#94A3B8;font-size:14px;">This page is not available on Quantum Analyser.</p></div></body></html>'
    );
  });

  app.use('/api/auth/login', createSlidingRateLimiter(15 * 60 * 1000, 30, 'auth_login'));
  app.use('/api/auth/register', createSlidingRateLimiter(15 * 60 * 1000, 15, 'auth_register'));
  app.use('/api/auth/forgot-password', createSlidingRateLimiter(15 * 60 * 1000, 10, 'auth_forgot'));
  app.use('/api/auth/reset-password', createSlidingRateLimiter(15 * 60 * 1000, 15, 'auth_reset'));
  app.use('/api/auth/send-verification-code', createSlidingRateLimiter(15 * 60 * 1000, 10, 'auth_verify_send'));
  app.use('/api/auth/verify-email-code', createSlidingRateLimiter(15 * 60 * 1000, 20, 'auth_verify_check'));
  app.use('/api/admin/login', createSlidingRateLimiter(15 * 60 * 1000, 20, 'admin_login'));
  app.use('/api/admin/bootstrap', createSlidingRateLimiter(15 * 60 * 1000, 10, 'admin_bootstrap'));
  app.use('/api/admin/devices/enroll', createSlidingRateLimiter(15 * 60 * 1000, 15, 'admin_device_enroll'));
  app.use('/api/quantum/auth/login', createSlidingRateLimiter(15 * 60 * 1000, 20, 'quantum_login'));
  app.use('/api/quantum/devices/enroll', createSlidingRateLimiter(15 * 60 * 1000, 15, 'quantum_device_enroll'));
  app.use('/api/quantum/scan', createSlidingRateLimiter(60 * 1000, 120, 'quantum_scan'));
  app.use('/api/deriv/webhook', createSlidingRateLimiter(60 * 1000, 120, 'deriv_webhook'));
  app.use('/api/cashier/webhook', createSlidingRateLimiter(60 * 1000, 120, 'deriv_webhook'));
  app.use('/api/cashier/deposit', createSlidingRateLimiter(15 * 60 * 1000, 30, 'cashier_deposit'));
  app.use('/api/cashier/withdraw', createSlidingRateLimiter(15 * 60 * 1000, 30, 'cashier_withdraw'));
  app.use('/api/cashier/withdraw/request-code', createSlidingRateLimiter(15 * 60 * 1000, 12, 'cashier_withdraw_code'));
  app.use('/api/cashier/withdraw/verify-code', createSlidingRateLimiter(15 * 60 * 1000, 20, 'cashier_withdraw_verify'));
  app.use('/api/cashier/transfer', createSlidingRateLimiter(60 * 1000, 40, 'cashier_transfer'));
  app.use('/api/cashier/paymentagent/withdraw', createSlidingRateLimiter(15 * 60 * 1000, 20, 'cashier_pa_withdraw'));
  app.use('/api/exchange/order', createSlidingRateLimiter(60 * 1000, 60, 'exchange_order'));
  app.use('/api/orders', createSlidingRateLimiter(60 * 1000, 120, 'orders_api'));
  app.use('/api/trade/execute', createSlidingRateLimiter(60 * 1000, 90, 'trade_execute'));
  app.use('/api/intelligence/copilot', createSlidingRateLimiter(60 * 1000, 30, 'ai_copilot'));
  app.use('/api/support/amy', createSlidingRateLimiter(60 * 1000, 30, 'ai_amy'));
  app.use('/api/integrations/metat5/sso/tickets', createSlidingRateLimiter(60 * 1000, 20, 'metat5_sso_tickets'));
  app.use('/api/integrations/metat5/sso/redeem', createSlidingRateLimiter(60 * 1000, 60, 'metat5_sso_redeem'));
  app.use('/api/integrations/metat5/allocations', createSlidingRateLimiter(60 * 1000, 30, 'metat5_user_alloc'));
  app.use('/api/integrations/metat5/withdrawals', createSlidingRateLimiter(60 * 1000, 30, 'metat5_user_withdraw'));
  app.use(
    /^\/api\/integrations\/metat5\/accounts\/[^/]+\/(?:allocations|withdrawals)$/,
    createSlidingRateLimiter(60 * 1000, 30, 'metat5_svc_funds')
  );
  app.use('/api/integrations/metat5', createSlidingRateLimiter(60 * 1000, 120, 'metat5_general'));

  // Health & Public Settings (only wakes sleeping Neon DB when ?checkDb=1 or ?verbose=1 is requested)
  app.get('/api/health', async (req, res) => {
    const verbose = req.query.verbose === '1';
    const allowWake = verbose || req.query.checkDb === '1';
    const database = await checkDatabaseHealth(false, { allowWake });
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      status: 'ok',
      service: 'DERIV',
      database,
      deriv: derivWs.getDiagnostics(verbose),
      ...(verbose
        ? {
            resources: {
              dbStats: getDatabaseStats(),
              broker: getBrokerEngineStats(),
              realtime: getMetaT5RealtimeStats(),
            },
          }
        : {}),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/settings/public', async (req, res) => {
    const isQuantum = Boolean(res.locals.isQuantumHost);
    const mainSiteUrl = isQuantum ? getMainSitePublicUrl() : '';
    const defaultGlobal = {
      kesRate: 130.0,
      tickerText: isQuantum
        ? 'Quantum Analyser · Real-Time Synthetic & Bot Analytics'
        : 'DERIV Live Markets · Synthetics, Forex, Crypto & Metals',
      maintenanceMode: false,
      allowRegistration: !isQuantum,
      defaultVirtualBalance: 10000,
      ...(isQuantum ? { quantumIsolated: true, mainSiteUrl } : { adminPrivateSlug: config.adminPrivateSlug }),
    };
    const defaultPartner = {
      referralLink: 'https://t.deriv.link?t=FSDRTFVTSKPA',
      referralCode: 'VNMH2VHBRTFN',
      affiliateTierRate: 30.0,
    };

    const sendPublicSettings = (payload: Record<string, unknown>) => {
      const jsonStr = JSON.stringify(payload);
      const etag = computeWeakEtag(jsonStr);
      res.vary('Host');
      setPublicCacheHeaders(res, 'public, max-age=15, must-revalidate', etag);
      if (checkNotModified(req, res, etag)) return;
      res.type('application/json').send(jsonStr);
    };

    if (pool) {
      try {
        await ensureDatabaseSchema();
        const [branding, global, announcements, comm] = await Promise.all([
          getSetting('branding', { appName: isQuantum ? 'Quantum Analyser' : 'DERIV' }),
          getSetting('global', defaultGlobal),
          getSetting<{ items?: any[] }>('announcements', { items: [] }),
          getSetting<any>('commissions', {}),
        ]);
        const safeGlobal = isQuantum
          ? {
              kesRate: Number((global as any)?.kesRate ?? 130.0),
              derivAppId: (global as any)?.derivAppId,
              maintenanceMode: Boolean((global as any)?.maintenanceMode),
              quantumIsolated: true,
              mainSiteUrl,
            }
          : global;
        sendPublicSettings({
          branding: isQuantum ? { appName: 'Quantum Analyser' } : branding,
          global: safeGlobal,
          announcements: isQuantum ? [] : announcements.items || [],
          partner: isQuantum
            ? { referralLink: '', referralCode: '', affiliateTierRate: 0 }
            : {
                referralLink: comm?.affiliateLink || defaultPartner.referralLink,
                referralCode: comm?.affiliateCode || defaultPartner.referralCode,
                affiliateTierRate: Number(comm?.affiliateTierRate ?? defaultPartner.affiliateTierRate),
              },
        });
        return;
      } catch {
        // Fallback to cached/default settings if Neon is waking up
      }
    }

    const branding = getCachedSetting('branding', { appName: 'DERIV' });
    const global = getCachedSetting('global', defaultGlobal);
    const announcements = getCachedSetting<{ items?: any[] }>('announcements', { items: [] });
    const comm = getCachedSetting<any>('commissions', {});
    sendPublicSettings({
      branding: isQuantum ? { appName: 'Quantum Analyser' } : branding,
      global: isQuantum
        ? {
            kesRate: Number((global as any)?.kesRate ?? 130.0),
            derivAppId: (global as any)?.derivAppId,
            maintenanceMode: Boolean((global as any)?.maintenanceMode),
            quantumIsolated: true,
            mainSiteUrl,
          }
        : global,
      announcements: isQuantum ? [] : announcements.items || [],
      partner: isQuantum
        ? { referralLink: '', referralCode: '', affiliateTierRate: 0 }
        : {
            referralLink: comm?.affiliateLink || defaultPartner.referralLink,
            referralCode: comm?.affiliateCode || defaultPartner.referralCode,
            affiliateTierRate: Number(comm?.affiliateTierRate ?? defaultPartner.affiliateTierRate),
          },
    });
  });

  // API Routers
  app.use('/api', authRoutes);
  app.use('/api', derivRoutes);
  app.use('/api', cashierRoutes);
  app.use('/api', marketRoutes);
  app.use('/api', ordersRoutes);
  app.use('/api', adminRoutes);
  app.use('/api', intelligenceRoutes);
  app.use('/api', quantumRoutes);
  app.use('/api', metat5Routes);
  app.use('/api', mt5TerminalRoutes);
  app.use('/api', terminalRoutes);

  // Root /callback and / OAuth redirect fallback for Deriv OAuth redirect URIs (main host only)
  app.get(['/callback', '/callback/'], requireDb, handleDerivOAuthCallback);
  app.get('/', (req, res, next) => {
    if (res.locals.isQuantumHost) {
      next();
      return;
    }
    const hasPkceParams = Boolean(req.query.code && req.query.state);
    const hasLegacyParams = Boolean(req.query.acct1 && req.query.token1);
    const hasOAuthError = Boolean(req.query.error && (req.query.state || req.query.error_description));
    if (hasPkceParams || hasLegacyParams || hasOAuthError) {
      requireDb(req, res, () => {
        Promise.resolve(handleDerivOAuthCallback(req, res)).catch(next);
      });
      return;
    }
    next();
  });

  // Realtime WebSocket servers with single HTTP upgrade router (/ws for TRADE DERIV SPA, /ws/metat5 for METAT5 broker stream)
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
  });
  const metat5Wss = createMetaT5BrokerWebSocketServer();
  const terminalWss = createTerminalWebSocketServer();

  server.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    if (pathname === '/ws/terminal') {
      terminalWss.handleUpgrade(req, socket, head, (ws) => {
        terminalWss.emit('connection', ws, req);
      });
      return;
    }

    if (pathname === '/ws/metat5') {
      // Dedicated broker stream authenticated by short-lived signed stream token (JWT)
      metat5Wss.handleUpgrade(req, socket, head, (ws) => {
        metat5Wss.emit('connection', ws, req);
      });
      return;
    }

    if (pathname === '/ws') {
      const hostRes = resolveValidatedRequestHost(req);
      if (!hostRes.valid || !hostRes.host) {
        socket.write('HTTP/1.1 400 Invalid Host\r\n\r\n');
        socket.destroy();
        return;
      }
      if (!isApprovedRequestHost(hostRes.host, '/ws')) {
        socket.write('HTTP/1.1 421 Host not authorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!isAllowedOrigin(origin, hostRes.host)) {
        socket.write('HTTP/1.1 403 Origin not allowed\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
      return;
    }

    socket.destroy();
  });
  const clientSubscriptions = new Map<
    WebSocket,
    {
      userId: number | null;
      isQuantumHost: boolean;
      hidden: boolean;
      subscribedExchange: boolean;
      isAlive: boolean;
      symbols: Set<string>;
      orderSymbols: Set<string>;
      lastSentQuote: Map<string, number>;
      lastPulseSentMs: Map<string, number>;
    }
  >();

  const computeWsTopology = () => {
    const perUser = new Map<number, number>();
    let activeSubscriptions = 0;
    let maxConnectionsPerUser = 0;
    for (const st of clientSubscriptions.values()) {
      activeSubscriptions += st.symbols.size + (st.subscribedExchange ? 1 : 0);
      if (st.userId) {
        const next = (perUser.get(st.userId) || 0) + 1;
        perUser.set(st.userId, next);
        if (next > maxConnectionsPerUser) maxConnectionsPerUser = next;
      }
    }
    return {
      activeWsClients: clientSubscriptions.size,
      uniqueUsers: perUser.size,
      maxConnectionsPerUser,
      activeSubscriptions,
    };
  };

  registerWsClientCountProvider(() => clientSubscriptions.size);
  registerWsStatsProvider(computeWsTopology);

  derivWs.setActiveDemandSymbolsProvider(() => {
    const demanded = new Set<string>();
    for (const st of clientSubscriptions.values()) {
      if (st.hidden) continue;
      for (const s of st.symbols) demanded.add(s);
    }
    for (const s of getActiveMetaT5SubscribedSymbols()) demanded.add(s);
    for (const s of getActiveExposureSymbols()) demanded.add(s);
    return demanded;
  });
  derivWs.setHasExchangeListenersProvider(() => {
    for (const st of clientSubscriptions.values()) {
      if (!st.hidden && !st.isQuantumHost && st.subscribedExchange) return true;
    }
    return false;
  });

  // Liveness sweep to terminate silently dropped zombie sockets (saves Render WS egress)
  const wsHeartbeatInterval = setInterval(() => {
    for (const [sock, st] of clientSubscriptions.entries()) {
      if (!st.isAlive) {
        clientSubscriptions.delete(sock);
        try {
          sock.terminate();
        } catch {
          // ignore
        }
        continue;
      }
      st.isAlive = false;
      try {
        if (sock.readyState === WebSocket.OPEN) sock.ping();
      } catch {
        clientSubscriptions.delete(sock);
      }
    }
  }, 45000);
  server.on('close', () => clearInterval(wsHeartbeatInterval));

  const sendWsTracked = (sock: WebSocket, type: string, payloadStr: string) => {
    if (sock.readyState !== WebSocket.OPEN) return;
    if (sock.bufferedAmount > 256 * 1024) {
      bandwidthMonitor.recordWsSuppressed(1);
      return;
    }
    sock.send(payloadStr);
    bandwidthMonitor.recordWsOutbound(type, Buffer.byteLength(payloadStr));
  };

  const buildScopedTicksSnapshot = (symbols: Set<string>) => {
    const out: Record<string, any> = {};
    for (const sym of symbols) {
      const t = derivWs.getLatestTick(sym);
      if (t) out[sym] = t;
    }
    return out;
  };

  const lastExchangePairPrice = new Map<string, number>();
  const buildCompactExchangePayload = (
    pairs = derivWs.getAllExchangeTickRates(),
    deltaOnly = false
  ): string | null => {
    const out: Array<{ pair: string; price: number; change24h: number }> = [];
    for (const p of pairs) {
      const prev = lastExchangePairPrice.get(p.pair);
      if (deltaOnly && prev === p.price) continue;
      lastExchangePairPrice.set(p.pair, p.price);
      out.push({ pair: p.pair, price: p.price, change24h: p.change24h });
    }
    if (out.length === 0) return null;
    return JSON.stringify({ type: 'exchange_ticks', pairs: out });
  };

  wss.on('connection', async (socket, req) => {
    let userId: number | null = null;
    let hidden = false;
    let subscribedExchange = false;
    const hostRes = resolveValidatedRequestHost(req);
    const connIsQuantum = Boolean(hostRes.valid && hostRes.host && isQuantumHost(hostRes.host));
    try {
      const url = new URL(req.url || '/ws', 'http://localhost');
      const cookies = parseCookies(req.headers.cookie);
      const token = connIsQuantum
        ? cookies[QUANTUM_SESSION_COOKIE] || ''
        : cookies[USER_SESSION_COOKIE] || cookies[QUANTUM_SESSION_COOKIE] || url.searchParams.get('token');
      hidden = url.searchParams.get('hidden') === '1';
      subscribedExchange = !connIsQuantum && url.searchParams.get('exchange') === '1';
      if (token) {
        const decoded = jwt.verify(token, config.jwtSecret) as { id: number; jti?: string; scope?: string; iat?: number };
        const revokedBefore = await getSessionRevokedBeforeEpoch();
        if (revokedBefore > 0 && Number(decoded.iat || 0) < revokedBefore) {
          userId = null;
        } else if (decoded.scope === 'quantum' || connIsQuantum) {
          if (decoded.scope === 'quantum' && decoded.jti) {
            const qCheck = await verifyActiveQuantumSession(decoded.jti, decoded.id);
            userId = qCheck.ok ? decoded.id : null;
          } else {
            userId = null;
          }
        } else {
          userId = decoded.id;
        }
      }
    } catch {
      userId = null;
    }

    const state = {
      userId,
      isQuantumHost: connIsQuantum,
      hidden,
      subscribedExchange,
      isAlive: true,
      symbols: new Set<string>(['1HZ100V']),
      orderSymbols: new Set<string>(),
      lastSentQuote: new Map<string, number>(),
      lastPulseSentMs: new Map<string, number>(),
    };
    clientSubscriptions.set(socket, state);

    socket.on('pong', () => {
      state.isAlive = true;
    });

    // Ensure all active open positions for this user stream live ticks immediately
    if (userId && pool) {
      query<{ symbol: string }>(
        "SELECT DISTINCT symbol FROM virtual_orders WHERE user_id = $1 AND status = 'OPEN'",
        [userId]
      )
        .then((rows) => {
          const addedTicks: Record<string, any> = {};
          for (const r of rows) {
            if (r.symbol) {
              state.orderSymbols.add(r.symbol);
              if (!state.symbols.has(r.symbol)) {
                state.symbols.add(r.symbol);
                derivWs.ensureSymbolSubscribed(r.symbol).catch(() => {});
                const t = derivWs.getLatestTick(r.symbol);
                if (t) {
                  addedTicks[r.symbol] = t;
                  state.lastSentQuote.set(r.symbol, t.quote);
                }
              }
            }
          }
          if (!state.hidden && Object.keys(addedTicks).length > 0) {
            sendWsTracked(socket, 'ticks_snapshot', JSON.stringify({ type: 'ticks_snapshot', ticks: addedTicks }));
          }
        })
        .catch(() => {});
    }

    // Send scoped initial price snapshot (active symbols only instead of all 105 instruments)
    if (!state.hidden) {
      const snap = buildScopedTicksSnapshot(state.symbols);
      for (const [k, v] of Object.entries(snap)) {
        state.lastSentQuote.set(k, v.quote);
      }
      sendWsTracked(socket, 'ticks_snapshot', JSON.stringify({ type: 'ticks_snapshot', ticks: snap }));
      if (state.subscribedExchange) {
        const exPayload = buildCompactExchangePayload(undefined, false);
        if (exPayload) sendWsTracked(socket, 'exchange_ticks', exPayload);
      }
    }

    socket.on('message', (raw) => {
      state.isAlive = true;
      const rawBuf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw.toString());
      bandwidthMonitor.recordWsInbound(rawBuf.length);
      try {
        const msg = JSON.parse(rawBuf.toString());
        if (msg.type === 'ping') {
          sendWsTracked(socket, 'pong', JSON.stringify({ type: 'pong', ts: Date.now() }));
          return;
        }
        if (msg.type === 'visibility') {
          const wasHidden = state.hidden;
          state.hidden = Boolean(msg.hidden);
          if (wasHidden && !state.hidden) {
            const snap = buildScopedTicksSnapshot(state.symbols);
            for (const [k, v] of Object.entries(snap)) {
              state.lastSentQuote.set(k, v.quote);
            }
            sendWsTracked(socket, 'ticks_snapshot', JSON.stringify({ type: 'ticks_snapshot', ticks: snap }));
            if (state.subscribedExchange) {
              const exPayload = buildCompactExchangePayload(undefined, false);
              if (exPayload) sendWsTracked(socket, 'exchange_ticks', exPayload);
            }
          }
          return;
        }
        if (msg.type === 'subscribe_channel' && msg.channel === 'exchange') {
          const nextEnabled = !state.isQuantumHost && Boolean(msg.enabled);
          const turningOn = nextEnabled && !state.subscribedExchange;
          state.subscribedExchange = nextEnabled;
          if (turningOn && !state.hidden) {
            const exPayload = buildCompactExchangePayload(undefined, false);
            if (exPayload) sendWsTracked(socket, 'exchange_ticks', exPayload);
          }
          return;
        }
        if (msg.type === 'sync_symbols' && Array.isArray(msg.symbols)) {
          const nextSymbols = new Set<string>(state.orderSymbols);
          const addedTicks: Record<string, any> = {};
          for (const rawSym of msg.symbols.slice(0, 30)) {
            const sym = String(rawSym || '').trim();
            if (!sym) continue;
            nextSymbols.add(sym);
          }
          // Prune stale quote memory for unsubscribed symbols
          for (const oldSym of state.symbols) {
            if (!nextSymbols.has(oldSym)) {
              state.lastSentQuote.delete(oldSym);
              state.lastPulseSentMs.delete(oldSym);
            }
          }
          for (const sym of nextSymbols) {
            const isNew = !state.symbols.has(sym);
            if (isNew) {
              derivWs.ensureSymbolSubscribed(sym).catch(() => {});
              if (!state.hidden) {
                const latest = derivWs.getLatestTick(sym);
                if (latest) {
                  addedTicks[sym] = latest;
                  state.lastSentQuote.set(sym, latest.quote);
                }
              }
            }
          }
          state.symbols = nextSymbols;
          if (Object.keys(addedTicks).length > 0) {
            sendWsTracked(socket, 'ticks_snapshot', JSON.stringify({ type: 'ticks_snapshot', ticks: addedTicks }));
          }
          return;
        }
        if (msg.type === 'subscribe' && msg.symbol) {
          const sym = String(msg.symbol).trim();
          if (!sym) return;
          state.symbols.add(sym);
          derivWs.ensureSymbolSubscribed(sym).catch(() => {});
          const latest = derivWs.getLatestTick(sym);
          if (latest && !state.hidden) {
            state.lastSentQuote.set(sym, latest.quote);
            sendWsTracked(socket, 'tick', JSON.stringify({ type: 'tick', tick: latest }));
          }
        }
        if (msg.type === 'subscribe_many' && Array.isArray(msg.symbols)) {
          const addedTicks: Record<string, any> = {};
          for (const rawSym of msg.symbols.slice(0, 30)) {
            const sym = String(rawSym || '').trim();
            if (!sym || state.symbols.size >= 40) continue;
            const isNew = !state.symbols.has(sym);
            state.symbols.add(sym);
            derivWs.ensureSymbolSubscribed(sym).catch(() => {});
            if (isNew && !state.hidden) {
              const latest = derivWs.getLatestTick(sym);
              if (latest) {
                addedTicks[sym] = latest;
                state.lastSentQuote.set(sym, latest.quote);
              }
            }
          }
          if (Object.keys(addedTicks).length > 0) {
            sendWsTracked(socket, 'ticks_snapshot', JSON.stringify({ type: 'ticks_snapshot', ticks: addedTicks }));
          }
        }
        if (msg.type === 'unsubscribe' && msg.symbol) {
          const sym = String(msg.symbol);
          state.symbols.delete(sym);
          state.lastSentQuote.delete(sym);
          state.lastPulseSentMs.delete(sym);
        }
      } catch {
        // ignore invalid frames
      }
    });

    socket.on('close', () => {
      clientSubscriptions.delete(socket);
    });
    socket.on('error', () => {
      clientSubscriptions.delete(socket);
    });
  });

  derivWs.onTick((tick) => {
    evaluateSmartAlertsForTick(tick).catch(() => {});
    const isPulse = tick.source !== 'deriv_ws';
    const nowMs = Date.now();
    let payload: string | null = null;
    for (const [sock, state] of clientSubscriptions.entries()) {
      if (state.hidden || !state.symbols.has(tick.symbol)) continue;
      // Suppress unchanged non-Deriv pulse quotes and rate-limit fallback pulses per client
      if (isPulse) {
        if (state.lastSentQuote.get(tick.symbol) === tick.quote) {
          bandwidthMonitor.recordWsSuppressed(1);
          continue;
        }
        const lastMs = state.lastPulseSentMs.get(tick.symbol) || 0;
        if (nowMs - lastMs < 1200) {
          bandwidthMonitor.recordWsSuppressed(1);
          continue;
        }
        state.lastPulseSentMs.set(tick.symbol, nowMs);
      }
      state.lastSentQuote.set(tick.symbol, tick.quote);
      if (payload === null) {
        payload = JSON.stringify({ type: 'tick', tick });
      }
      sendWsTracked(sock, 'tick', payload);
    }
  });

  derivWs.onExchangeTick((pairs) => {
    const payload = buildCompactExchangePayload(pairs, true);
    if (!payload) return;
    for (const [sock, state] of clientSubscriptions.entries()) {
      if (!state.hidden && state.subscribedExchange && !state.isQuantumHost) {
        sendWsTracked(sock, 'exchange_ticks', payload);
      }
    }
  });

  derivWs.onUserEvent((targetUserId, event, data) => {
    const payload = JSON.stringify({ type: event, data });
    const evtData = data as Record<string, unknown> | null | undefined;
    const evtSymbol = evtData && typeof evtData.symbol === 'string' ? evtData.symbol : '';
    for (const [sock, state] of clientSubscriptions.entries()) {
      if (state.userId === targetUserId) {
        if (event === 'order_opened' && evtSymbol) {
          state.orderSymbols.add(evtSymbol);
          state.symbols.add(evtSymbol);
        } else if (event === 'order_closed' && evtSymbol) {
          state.orderSymbols.delete(evtSymbol);
        }
        sendWsTracked(sock, event, payload);
      }
    }
  });

  // Production static SPA build vs Development Vite Middleware
  const distPath = path.resolve(process.cwd(), 'dist');
  const distIndexPath = path.join(distPath, 'index.html');
  if (config.nodeEnv === 'production' && fs.existsSync(distIndexPath)) {
    const cachedDistIndexHtml = fs.readFileSync(distIndexPath, 'utf8');
    const cachedQuantumIndexHtml = injectQuantumHtmlMeta(cachedDistIndexHtml, true);
    const cachedMt5IndexHtml = injectMt5HtmlMeta(cachedDistIndexHtml, true);
    const mainHtmlEtag = computeWeakEtag(cachedDistIndexHtml);
    const quantumHtmlEtag = computeWeakEtag(cachedQuantumIndexHtml);
    const mt5HtmlEtag = computeWeakEtag(cachedMt5IndexHtml);

    app.use('/api', (_req, res) => {
      res.status(404).json({ error: 'API endpoint not found' });
    });

    app.use(
      express.static(distPath, {
        index: false,
        etag: true,
        lastModified: true,
        setHeaders: (res, filePath) => {
          const rel = path.relative(distPath, filePath).replace(/\\/g, '/');
          if (rel.startsWith('assets/') && /\.(?:js|mjs|css|webp|woff2?|png|jpg|jpeg|svg)$/i.test(rel)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (/\.(?:js|mjs|css|map|svg|png|jpg|jpeg|webp|ico|woff2?|mp3|json|xml|txt)$/i.test(req.path)) {
        res.status(404).send('Not Found');
        return;
      }
      const isQ = Boolean(res.locals.isQuantumHost);
      const isMt5 = Boolean(res.locals.isMt5Host);
      const isMt5Path = /^\/(?:mt5|terminal)(?:\/|$)/i.test(req.path);
      const isQPath = /^\/(?:quantum|quantum-analyser)(?:\/|$)/i.test(req.path);
      const html = isQ ? cachedQuantumIndexHtml : isMt5 || isMt5Path ? cachedMt5IndexHtml : cachedDistIndexHtml;
      const etag = isQ ? quantumHtmlEtag : isMt5 || isMt5Path ? mt5HtmlEtag : mainHtmlEtag;
      res.vary('Host');
      if (isMt5 || isMt5Path) {
        setStrictNoCacheHeaders(res);
        res.type('text/html').send(isMt5 ? html : injectMt5HtmlMeta(cachedDistIndexHtml, false));
        return;
      }
      if (isQ || isQPath) {
        setStrictNoCacheHeaders(res);
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self' https: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
        res.type('text/html').send(html);
        return;
      }
      setPublicCacheHeaders(res, 'no-cache, must-revalidate', etag);
      if (checkNotModified(req, res, etag)) return;
      res.type('text/html').send(html);
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(async (req, res, next) => {
      res.vary('Host');
      const isQPath = /^\/(?:quantum|quantum-analyser)(?:\/|$)/i.test(req.path);
      const isMt5Path = /^\/(?:mt5|terminal)(?:\/|$)/i.test(req.path);
      if ((res.locals.isMt5Host || isMt5Path) && req.method === 'GET' && !req.path.startsWith('/api') && !/\.(?:js|mjs|ts|tsx|css|svg|png|jpg|jpeg|webp|woff2?|map|json)$/i.test(req.path)) {
        try {
          const rawTemplate = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
          const transformed = await vite.transformIndexHtml(req.originalUrl, rawTemplate);
          setStrictNoCacheHeaders(res);
          res.status(200).type('text/html').send(injectMt5HtmlMeta(transformed, Boolean(res.locals.isMt5Host)));
          return;
        } catch (err) {
          vite.ssrFixStacktrace(err as Error);
          next(err);
          return;
        }
      }
      if ((res.locals.isQuantumHost && isQuantumAllowedPagePath(req.path)) || (req.method === 'GET' && isQPath)) {
        try {
          const rawTemplate = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
          const transformed = await vite.transformIndexHtml(req.originalUrl, rawTemplate);
          res.vary('Host');
          setStrictNoCacheHeaders(res);
          res.setHeader('X-Frame-Options', 'DENY');
          res.setHeader('Referrer-Policy', 'no-referrer');
          res
            .status(200)
            .type('text/html')
            .send(res.locals.isQuantumHost ? injectQuantumHtmlMeta(transformed, true) : transformed);
          return;
        } catch (err) {
          vite.ssrFixStacktrace(err as Error);
          next(err);
          return;
        }
      }
      next();
    });
    app.use(vite.middlewares);
  }

  // Global Express error handler so unhandled route/middleware errors never crash the process
  app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCode = Number(err?.statusCode || err?.status || 500);
    const message = statusCode < 500 && err?.message ? String(err.message) : 'Internal server error';
    console.error(`[Express Error] ${req.method} ${req.originalUrl}:`, err);
    if (pool) {
      logSystemError('express', err instanceof Error ? err.message : String(err), 'error', {
        method: req.method,
        path: req.originalUrl,
        code: err?.code,
      }).catch(() => {});
    }
    if (res.headersSent) return;
    if (req.originalUrl.startsWith('/api')) {
      res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).json({ error: message });
    } else {
      res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).send(message);
    }
  });

  let shuttingDown = false;
  const gracefulShutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Shutdown] Received ${signal}, draining connections...`);

    const forceExitTimer = setTimeout(() => {
      console.warn('[Shutdown] Timed out after 8s; forcing exit.');
      process.exit(1);
    }, 8000);
    forceExitTimer.unref?.();

    clearInterval(wsHeartbeatInterval);
    stopMetaT5BrokerMonitor();
    stopMtmPositionMonitor();
    stopPendingWithdrawalScheduler();
    stopLogRetentionScheduler();
    shutdownMetaT5BrokerWebSocketServer();
    stopScalperBotWorker();
    derivFeed.shutdown();
    derivWs.stopMarketFeed();

    for (const sock of wss.clients) {
      try {
        sock.terminate();
      } catch {
        // ignore WS terminate errors during shutdown
      }
    }
    for (const sock of metat5Wss.clients) {
      try {
        sock.terminate();
      } catch {
        // ignore WS terminate errors during shutdown
      }
    }
    for (const sock of terminalWss.clients) {
      try {
        sock.terminate();
      } catch {
        // ignore WS terminate errors during shutdown
      }
    }

    server.close(async () => {
      try {
        await closeDatabasePool();
      } catch {
        // ignore pool close error during shutdown
      }
      clearTimeout(forceExitTimer);
      console.log('[Shutdown] Clean exit complete.');
      process.exit(0);
    });
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));

  server.listen(config.port, '0.0.0.0', () => {
    console.log(`TradeDeriv server running on http://0.0.0.0:${config.port} (${config.nodeEnv})`);
    // Defer all non-critical startup work until after port bind so Render port detection is instant
    setImmediate(() => {
      if (pool) {
        ensureDatabaseSchema()
          .catch((err) => {
            console.error('[Startup] PostgreSQL schema initialization/validation error:', formatDatabaseErrorSummary(err));
          })
          .finally(() => {
            initTerminalEngine();
            derivFeed.init().catch((feedErr) => {
              console.warn('[Startup] Embedded terminal Deriv feed init deferred:', formatDatabaseErrorSummary(feedErr));
            });
            startScalperBotWorker(4000);
            if (config.enableBackgroundStrategyEngine) {
              restoreBotRunsOnStartup().catch((botErr) => {
                console.warn('[Startup] Optional bot run recovery deferred:', formatDatabaseErrorSummary(botErr));
              });
              pruneStaleOperationalData(true).catch((pruneErr) => {
                console.warn('[Startup] Optional log retention pruning deferred:', formatDatabaseErrorSummary(pruneErr));
              });
            }
          });
      } else {
        console.warn('DATABASE_URL is not configured. Database-backed routes will return 503 until set.');
      }

      derivWs.startMarketFeed();
      startMtmPositionMonitor();
      startMetaT5BrokerMonitor();
      startDailyPnlEmailScheduler();
      startPendingWithdrawalScheduler();
      startLogRetentionScheduler();
    });
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection:', reason);
  if (pool) {
    logSystemError(
      'process_unhandled_rejection',
      reason instanceof Error ? reason.message : String(reason),
      'error',
      {}
    ).catch(() => {});
  }
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
  if (pool) {
    logSystemError('process_uncaught_exception', err.message, 'error', { name: err.name }).catch(() => {});
  }
});

bootstrapServer().catch((err) => {
  console.error('Failed to start TradeDeriv server:', err);
  process.exit(1);
});
