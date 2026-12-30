import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type { Request, Response, NextFunction } from 'express';

export type BandwidthSection =
  | 'static_assets'
  | 'market_exchange_api'
  | 'trading_orders_api'
  | 'cashier_mpesa_api'
  | 'auth_profile_api'
  | 'quantum_analyser_api'
  | 'admin_mis_api'
  | 'health_seo'
  | 'websocket_ticks'
  | 'websocket_exchange'
  | 'websocket_events'
  | 'metat5_broker_api'
  | 'websocket_metat5'
  | 'other';

interface SectionStats {
  requests: number;
  rawBytes: number;
  wireBytes: number;
  compressedCount: number;
  notModifiedCount: number;
}

interface EndpointStats {
  path: string;
  section: BandwidthSection;
  requests: number;
  rawBytes: number;
  wireBytes: number;
}

const MAX_TRACKED_ENDPOINTS = 120;

class BandwidthMonitor {
  private startedAt = Date.now();
  private httpRequests = 0;
  private httpRawBytes = 0;
  private httpWireBytes = 0;
  private compressedResponses = 0;
  private http304Responses = 0;
  private wsMessagesOut = 0;
  private wsBytesOut = 0;
  private wsMessagesIn = 0;
  private wsBytesIn = 0;
  private wsSuppressedTicks = 0;
  private wsReconnects = 0;
  private cacheHits = 0;
  private cacheMisses = 0;
  private sections = new Map<BandwidthSection, SectionStats>();
  private endpoints = new Map<string, EndpointStats>();

  private getOrCreateSection(section: BandwidthSection): SectionStats {
    let s = this.sections.get(section);
    if (!s) {
      s = { requests: 0, rawBytes: 0, wireBytes: 0, compressedCount: 0, notModifiedCount: 0 };
      this.sections.set(section, s);
    }
    return s;
  }

  public classifyHttpSection(rawPath: string): BandwidthSection {
    const p = rawPath.split('?')[0].toLowerCase();
    if (p === '/api/health' || p === '/robots.txt' || p === '/sitemap.xml') return 'health_seo';
    if (p.startsWith('/api/integrations/metat5') || p.startsWith('/api/metat5')) return 'metat5_broker_api';
    if (p.startsWith('/api/admin')) return 'admin_mis_api';
    if (p.startsWith('/api/quantum')) return 'quantum_analyser_api';
    if (p.startsWith('/api/cashier')) return 'cashier_mpesa_api';
    if (p.startsWith('/api/market') || p.startsWith('/api/exchange') || p.startsWith('/api/deriv/contracts-for') || p.startsWith('/api/intelligence')) {
      return 'market_exchange_api';
    }
    if (
      p.startsWith('/api/orders') ||
      p.startsWith('/api/trade') ||
      p.startsWith('/api/bots') ||
      p.startsWith('/api/strategies') ||
      p.startsWith('/api/analytics') ||
      p.startsWith('/api/journal') ||
      p.startsWith('/api/alerts') ||
      p.startsWith('/api/risk') ||
      p.startsWith('/api/watchlists') ||
      p.startsWith('/api/workspace') ||
      p.startsWith('/api/support')
    ) {
      return 'trading_orders_api';
    }
    if (
      p.startsWith('/api/auth') ||
      p.startsWith('/api/account') ||
      p.startsWith('/api/deriv') ||
      p.startsWith('/api/notifications') ||
      p.startsWith('/api/settings')
    ) {
      return 'auth_profile_api';
    }
    if (!p.startsWith('/api')) return 'static_assets';
    return 'other';
  }

  private normalizeEndpointKey(method: string, rawPath: string): string {
    const cleanPath = rawPath.split('?')[0] || '/';
    if (!cleanPath.startsWith('/api')) {
      if (cleanPath.startsWith('/assets/')) return `${method} /assets/*`;
      if (cleanPath.startsWith('/src/assets/')) return `${method} /src/assets/*`;
      return `${method} ${cleanPath}`;
    }
    const normalized = cleanPath
      .replace(/\/\d+\b/g, '/:id')
      .replace(/\/QNT-[A-Za-z0-9_-]+/g, '/:predId');
    return `${method} ${normalized}`;
  }

  public recordHttp(params: {
    method: string;
    path: string;
    statusCode: number;
    rawBytes: number;
    wireBytes: number;
    compressed: boolean;
  }): void {
    const raw = Math.max(0, Math.round(params.rawBytes));
    const wire = Math.max(0, Math.round(params.wireBytes));
    const section = this.classifyHttpSection(params.path);

    this.httpRequests += 1;
    this.httpRawBytes += raw;
    this.httpWireBytes += wire;
    if (params.compressed) this.compressedResponses += 1;
    if (params.statusCode === 304) this.http304Responses += 1;

    const sec = this.getOrCreateSection(section);
    sec.requests += 1;
    sec.rawBytes += raw;
    sec.wireBytes += wire;
    if (params.compressed) sec.compressedCount += 1;
    if (params.statusCode === 304) sec.notModifiedCount += 1;

    const key = this.normalizeEndpointKey(params.method, params.path);
    let ep = this.endpoints.get(key);
    if (!ep) {
      if (this.endpoints.size >= MAX_TRACKED_ENDPOINTS) {
        // Evict smallest traffic entry so map stays bounded in memory
        let minKey: string | null = null;
        let minBytes = Infinity;
        for (const [k, v] of this.endpoints.entries()) {
          if (v.wireBytes < minBytes) {
            minBytes = v.wireBytes;
            minKey = k;
          }
        }
        if (minKey) this.endpoints.delete(minKey);
      }
      ep = { path: key, section, requests: 0, rawBytes: 0, wireBytes: 0 };
      this.endpoints.set(key, ep);
    }
    ep.requests += 1;
    ep.rawBytes += raw;
    ep.wireBytes += wire;
  }

  public recordWsOutbound(type: string, bytes: number): void {
    const size = Math.max(0, Math.round(bytes));
    const section: BandwidthSection = type.startsWith('metat5:')
      ? 'websocket_metat5'
      : type === 'exchange_ticks'
        ? 'websocket_exchange'
        : type === 'tick' || type === 'ticks_snapshot'
          ? 'websocket_ticks'
          : 'websocket_events';

    this.wsMessagesOut += 1;
    this.wsBytesOut += size;
    const sec = this.getOrCreateSection(section);
    sec.requests += 1;
    sec.rawBytes += size;
    sec.wireBytes += size;
  }

  public recordWsInbound(bytes: number): void {
    this.wsMessagesIn += 1;
    this.wsBytesIn += Math.max(0, Math.round(bytes));
  }

  public recordWsSuppressed(count = 1): void {
    this.wsSuppressedTicks += Math.max(1, Math.round(count));
  }

  public recordWsReconnect(): void {
    this.wsReconnects += 1;
  }

  public recordCacheHit(): void {
    this.cacheHits += 1;
  }

  public recordCacheMiss(): void {
    this.cacheMisses += 1;
  }

  public getSnapshot(activeWsClients = 0, wsStats?: Partial<WsTopologyStats>) {
    const uptimeSec = Math.max(1, Math.floor((Date.now() - this.startedAt) / 1000));
    const totalWireBytes = this.httpWireBytes + this.wsBytesOut;
    const totalRawBytes = this.httpRawBytes + this.wsBytesOut;
    const bytesSavedByCompression = Math.max(0, this.httpRawBytes - this.httpWireBytes);
    const compressionRatioPct =
      this.httpRawBytes > 0 ? Number(((bytesSavedByCompression / this.httpRawBytes) * 100).toFixed(1)) : 0;

    const sectionBreakdown = Array.from(this.sections.entries())
      .map(([section, s]) => ({
        section,
        requests: s.requests,
        rawBytes: s.rawBytes,
        wireBytes: s.wireBytes,
        compressedCount: s.compressedCount,
        notModifiedCount: s.notModifiedCount,
      }))
      .sort((a, b) => b.wireBytes - a.wireBytes);

    const topEndpoints = Array.from(this.endpoints.values())
      .map((e) => ({
        ...e,
        avgWireBytes: e.requests > 0 ? Math.round(e.wireBytes / e.requests) : 0,
      }))
      .sort((a, b) => b.wireBytes - a.wireBytes)
      .slice(0, 15);

    const bytesPerSec = totalWireBytes / uptimeSec;
    const projectedDailyMb = Number(((bytesPerSec * 86400) / (1024 * 1024)).toFixed(2));
    const projectedMonthlyGb = Number(((bytesPerSec * 86400 * 30) / (1024 * 1024 * 1024)).toFixed(3));
    const rawBudget = Number(process.env.RENDER_BANDWIDTH_BUDGET_GB || 5);
    const budgetGb = Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : 5;
    const budgetUsedPct = Number(Math.min(999, (projectedMonthlyGb / budgetGb) * 100).toFixed(1));
    const budgetWarningLevel: 'ok' | '70%' | '85%' | '95%' =
      budgetUsedPct >= 95 ? '95%' : budgetUsedPct >= 85 ? '85%' : budgetUsedPct >= 70 ? '70%' : 'ok';
    const totalCacheLookups = this.cacheHits + this.cacheMisses;
    const cacheHitRatePct =
      totalCacheLookups > 0 ? Number(((this.cacheHits / totalCacheLookups) * 100).toFixed(1)) : 0;

    return {
      startedAt: new Date(this.startedAt).toISOString(),
      uptimeSec,
      activeWsClients,
      wsTopology: {
        activeWsClients,
        uniqueUsers: wsStats?.uniqueUsers ?? 0,
        maxConnectionsPerUser: wsStats?.maxConnectionsPerUser ?? 0,
        activeSubscriptions: wsStats?.activeSubscriptions ?? 0,
        wsMessagesIn: this.wsMessagesIn,
        wsBytesIn: this.wsBytesIn,
        wsSuppressedTicks: this.wsSuppressedTicks,
        wsReconnects: this.wsReconnects,
      },
      budget: {
        budgetGb,
        projectedMonthlyGb,
        budgetUsedPct,
        warningLevel: budgetWarningLevel,
        warnings:
          budgetWarningLevel === 'ok'
            ? []
            : [
                `Projected monthly egress (${projectedMonthlyGb.toFixed(3)} GB) has reached the ${budgetWarningLevel} threshold of the ${budgetGb} GB budget.`,
              ],
      },
      totals: {
        totalWireBytes,
        totalRawBytes,
        httpRequests: this.httpRequests,
        httpRawBytes: this.httpRawBytes,
        httpWireBytes: this.httpWireBytes,
        compressedResponses: this.compressedResponses,
        http304Responses: this.http304Responses,
        bytesSavedByCompression,
        compressionRatioPct,
        wsMessagesOut: this.wsMessagesOut,
        wsBytesOut: this.wsBytesOut,
        wsMessagesIn: this.wsMessagesIn,
        wsBytesIn: this.wsBytesIn,
        wsSuppressedTicks: this.wsSuppressedTicks,
        wsReconnects: this.wsReconnects,
        cacheHits: this.cacheHits,
        cacheMisses: this.cacheMisses,
        cacheHitRatePct,
        projectedDailyMb,
        projectedMonthlyGb,
      },
      sectionBreakdown,
      topEndpoints,
      telemetryNote:
        'Application-level egress measured by Express & /ws handlers (excludes TLS framing, TCP overhead, CDN cache hits, and edge-rejected traffic billed separately by Render).',
    };
  }

  public reset(): void {
    this.startedAt = Date.now();
    this.httpRequests = 0;
    this.httpRawBytes = 0;
    this.httpWireBytes = 0;
    this.compressedResponses = 0;
    this.http304Responses = 0;
    this.wsMessagesOut = 0;
    this.wsBytesOut = 0;
    this.wsMessagesIn = 0;
    this.wsBytesIn = 0;
    this.wsSuppressedTicks = 0;
    this.wsReconnects = 0;
    this.cacheHits = 0;
    this.cacheMisses = 0;
    this.sections.clear();
    this.endpoints.clear();
  }
}

export interface WsTopologyStats {
  activeWsClients: number;
  uniqueUsers: number;
  maxConnectionsPerUser: number;
  activeSubscriptions: number;
}

export const bandwidthMonitor = new BandwidthMonitor();

let wsClientCountProvider: (() => number) | null = null;
let wsStatsProvider: (() => WsTopologyStats) | null = null;
export function registerWsClientCountProvider(fn: () => number): void {
  wsClientCountProvider = fn;
}
export function registerWsStatsProvider(fn: () => WsTopologyStats): void {
  wsStatsProvider = fn;
}
export function getActiveWsClientCount(): number {
  try {
    return wsClientCountProvider ? wsClientCountProvider() : 0;
  } catch {
    return 0;
  }
}
export function getWsTopologyStats(): WsTopologyStats {
  try {
    if (wsStatsProvider) return wsStatsProvider();
  } catch {
    // ignore
  }
  return {
    activeWsClients: getActiveWsClientCount(),
    uniqueUsers: 0,
    maxConnectionsPerUser: 0,
    activeSubscriptions: 0,
  };
}

export function computeWeakEtag(payload: string | Buffer): string {
  const hash = crypto.createHash('sha1').update(payload).digest('base64url').slice(0, 16);
  return `W/"${hash}"`;
}

export function setPublicCacheHeaders(res: Response, cacheControl: string, etag?: string): void {
  res.removeHeader('Pragma');
  res.removeHeader('Expires');
  res.setHeader('Cache-Control', cacheControl);
  if (etag) {
    res.setHeader('ETag', etag);
  }
}

export function checkNotModified(req: Request, res: Response, etag: string): boolean {
  const inm = String(req.headers['if-none-match'] || '').trim();
  if (!inm) return false;
  if (inm === '*' || inm.split(',').map((s) => s.trim()).includes(etag)) {
    res.status(304).end();
    return true;
  }
  return false;
}

const COMPRESSIBLE_CONTENT_TYPE_RE =
  /^(?:text\/|application\/(?:json|javascript|x-javascript|xml|xhtml\+xml|wasm|manifest\+json)|image\/svg\+xml)/i;

const COMPRESS_THRESHOLD_BYTES = 512;

function pickAcceptedEncoding(acceptHeader: string | undefined): 'br' | 'gzip' | null {
  if (!acceptHeader) return null;
  const h = acceptHeader.toLowerCase();
  if (h.includes('br')) return 'br';
  if (h.includes('gzip')) return 'gzip';
  return null;
}

export function compressionAndBandwidthMiddleware(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  const reqPath = req.originalUrl || req.url || '/';
  const accepted = method === 'HEAD' ? null : pickAcceptedEncoding(req.headers['accept-encoding'] as string | undefined);

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  let mode: 'pending' | 'passthrough' | 'compressing' = 'pending';
  let buffered: Buffer[] = [];
  let bufferedBytes = 0;
  let rawBytes = 0;
  let wireBytes = 0;
  let zStream: zlib.BrotliCompress | zlib.Gzip | null = null;
  let recorded = false;

  const finalizeStats = (compressed: boolean) => {
    if (recorded) return;
    recorded = true;
    bandwidthMonitor.recordHttp({
      method,
      path: reqPath,
      statusCode: res.statusCode,
      rawBytes,
      wireBytes,
      compressed,
    });
  };

  const shouldCompressNow = (): boolean => {
    if (!accepted) return false;
    if (res.headersSent) return false;
    if (res.statusCode === 204 || res.statusCode === 304 || method === 'HEAD') return false;
    if (res.getHeader('Content-Encoding')) return false;
    const ct = String(res.getHeader('Content-Type') || '');
    if (!ct || !COMPRESSIBLE_CONTENT_TYPE_RE.test(ct)) return false;
    return true;
  };

  const startCompression = (endCallback?: () => void): boolean => {
    mode = 'compressing';
    res.removeHeader('Content-Length');
    res.setHeader('Content-Encoding', accepted!);
    res.vary('Accept-Encoding');

    zStream =
      accepted === 'br'
        ? zlib.createBrotliCompress({
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
            },
          })
        : zlib.createGzip({ level: 6 });

    zStream.on('data', (chunk: Buffer) => {
      wireBytes += chunk.length;
      origWrite(chunk);
    });
    zStream.on('drain', () => {
      res.emit('drain');
    });
    zStream.on('end', () => {
      finalizeStats(true);
      origEnd(endCallback);
    });
    zStream.on('error', () => {
      finalizeStats(true);
      origEnd(endCallback);
    });

    let ok = true;
    for (const part of buffered) {
      ok = zStream.write(part);
    }
    buffered = [];
    return ok;
  };

  const switchToPassthrough = () => {
    mode = 'passthrough';
    for (const part of buffered) {
      wireBytes += part.length;
      origWrite(part);
    }
    buffered = [];
  };

  const toBuf = (chunk: any, encoding?: BufferEncoding): Buffer => {
    if (Buffer.isBuffer(chunk)) return chunk;
    if (chunk instanceof Uint8Array) return Buffer.from(chunk);
    return Buffer.from(String(chunk), encoding || 'utf8');
  };

  res.write = function wrappedWrite(chunk: any, encodingOrCb?: any, cb?: any): boolean {
    const enc = typeof encodingOrCb === 'string' ? (encodingOrCb as BufferEncoding) : undefined;
    const callback = typeof encodingOrCb === 'function' ? encodingOrCb : typeof cb === 'function' ? cb : undefined;
    const buf = chunk !== undefined && chunk !== null ? toBuf(chunk, enc) : Buffer.alloc(0);
    rawBytes += buf.length;

    if (mode === 'passthrough') {
      wireBytes += buf.length;
      return origWrite(buf, callback);
    }
    if (mode === 'compressing' && zStream) {
      const ok = zStream.write(buf);
      if (callback) callback();
      return ok;
    }

    // Pending decision
    if (!shouldCompressNow()) {
      switchToPassthrough();
      wireBytes += buf.length;
      return origWrite(buf, callback);
    }

    buffered.push(buf);
    bufferedBytes += buf.length;
    let writeOk = true;
    if (bufferedBytes >= COMPRESS_THRESHOLD_BYTES) {
      writeOk = startCompression();
    }
    if (callback) callback();
    return writeOk;
  } as any;

  res.end = function wrappedEnd(chunk?: any, encodingOrCb?: any, cb?: any): Response {
    const enc = typeof encodingOrCb === 'string' ? (encodingOrCb as BufferEncoding) : undefined;
    const callback = typeof encodingOrCb === 'function' ? encodingOrCb : typeof cb === 'function' ? cb : undefined;
    const hasChunk = chunk !== undefined && chunk !== null && typeof chunk !== 'function';
    const chunkCb = typeof chunk === 'function' ? chunk : callback;
    const buf = hasChunk ? toBuf(chunk, enc) : Buffer.alloc(0);
    rawBytes += buf.length;

    if (mode === 'compressing' && zStream) {
      if (buf.length > 0) zStream.write(buf);
      zStream.end();
      if (chunkCb) {
        res.once('finish', chunkCb);
      }
      return res;
    }

    if (mode === 'passthrough') {
      wireBytes += buf.length;
      finalizeStats(false);
      return hasChunk ? origEnd(buf, chunkCb) : origEnd(chunkCb);
    }

    // Pending at end()
    if (buf.length > 0) {
      buffered.push(buf);
      bufferedBytes += buf.length;
    }

    if (bufferedBytes >= COMPRESS_THRESHOLD_BYTES && shouldCompressNow()) {
      startCompression(chunkCb);
      zStream!.end();
      return res;
    }

    mode = 'passthrough';
    if (buffered.length === 0) {
      finalizeStats(false);
      return origEnd(chunkCb);
    }
    if (buffered.length === 1) {
      const single = buffered[0];
      buffered = [];
      wireBytes += single.length;
      finalizeStats(false);
      return origEnd(single, chunkCb);
    }
    const combined = Buffer.concat(buffered);
    buffered = [];
    wireBytes += combined.length;
    finalizeStats(false);
    return origEnd(combined, chunkCb);
  } as any;

  res.on('close', () => {
    if (!recorded) {
      finalizeStats(mode === 'compressing');
    }
  });

  next();
}
