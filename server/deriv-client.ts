import WebSocket from 'ws';
import { buildPublicDerivWsUrl, config } from './config.ts';
import { getCachedSetting, queryOne, pool } from './db.ts';
import { CURATED_DERIV_INSTRUMENTS, EXCHANGE_PAIRS_CATALOG } from './catalog.ts';
import { bandwidthMonitor } from './bandwidth-monitor.ts';

export interface TickData {
  symbol: string;
  quote: number;
  bid: number;
  ask: number;
  epoch: number;
  pipSize: number;
  source?: 'deriv_ws' | 'live_pulse' | 'cached';
}

export interface LiveExchangePair {
  pair: string;
  base: string;
  quote: string;
  price: number;
  change24h: number;
  volume24hM: number;
  color: string;
  sparkline: number[];
}

export interface CandleData {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface DetailedCandleResult {
  candles: CandleData[];
  source: 'deriv_ws' | 'unavailable';
  error?: string;
  lastUpdated: number | null;
}

type TickListener = (tick: TickData) => void;
type ExchangeTickListener = (pairs: LiveExchangePair[]) => void;
type UserEventListener = (userId: number, event: string, payload: unknown) => void;

export function getActiveDerivAppId(): string {
  const isValidAppId = (val: string) => /^[A-Za-z0-9_-]{2,64}$/.test(val);
  const globalSettings = getCachedSetting<{ derivAppId?: string }>('global', {});
  const commSettings = getCachedSetting<{ derivAppId?: string }>('commissions', {});
  const candidates = [
    String(globalSettings.derivAppId || '').trim(),
    String(commSettings.derivAppId || '').trim(),
    String(config.derivAppId || '').trim(),
  ].filter(isValidAppId);

  const nonDefault = candidates.find((c) => c !== '1089');
  if (nonDefault) return nonDefault;
  return candidates[0] || '1089';
}

export function getWsFeedAppId(): string {
  const active = getActiveDerivAppId();
  if (/^\d+$/.test(active)) return active;
  const globalSettings = getCachedSetting<{ derivWsAppId?: string }>('global', {});
  const commSettings = getCachedSetting<{ derivWsAppId?: string }>('commissions', {});
  const wsCandidate = [
    String(commSettings.derivWsAppId || '').trim(),
    String(globalSettings.derivWsAppId || '').trim(),
    String(process.env.DERIV_WS_APP_ID || '').trim(),
  ].find((id) => /^\d+$/.test(id) && id !== '1089');
  if (wsCandidate) return wsCandidate;
  const envWs = String(process.env.DERIV_WS_APP_ID || '').trim();
  if (/^\d+$/.test(envWs)) return envWs;
  return '1089';
}

export class DerivWebSocketClient {
  private ws: WebSocket | null = null;
  private reqIdCounter = 1;
  private pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private lastWorkingEndpoint: string | null = null;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private connectingPromise: Promise<WebSocket> | null = null;
  private isConnected = false;
  private lastDerivTickAt: number | null = null;
  private lastError = '';
  private reconnectAttempts = 0;
  private totalReconnects = 0;
  private consecutiveClusterFailures = 0;
  private circuitOpenUntilMs = 0;
  private readonly circuitFailureThreshold = 5;
  private readonly circuitOpenDurationMs = 3 * 60_000;
  private readonly maxBackoffMs = 5 * 60_000;
  private endpointCooldownUntil = new Map<string, number>();

  private tickListeners = new Set<TickListener>();
  private exchangeTickListeners = new Set<ExchangeTickListener>();
  private activeDemandSymbolsProvider: (() => Set<string>) | null = null;
  private hasExchangeListenersProvider: (() => boolean) | null = null;

  public setActiveDemandSymbolsProvider(fn: () => Set<string>): void {
    this.activeDemandSymbolsProvider = fn;
  }

  public setHasExchangeListenersProvider(fn: () => boolean): void {
    this.hasExchangeListenersProvider = fn;
  }

  private getDemandSymbols(): Set<string> | null {
    if (!this.activeDemandSymbolsProvider) return null;
    try {
      return this.activeDemandSymbolsProvider();
    } catch {
      return null;
    }
  }

  private hasActiveExchangeListeners(): boolean {
    if (!this.hasExchangeListenersProvider) return this.exchangeTickListeners.size > 0;
    try {
      return this.hasExchangeListenersProvider();
    } catch {
      return this.exchangeTickListeners.size > 0;
    }
  }
  private userEventListeners = new Set<UserEventListener>();
  // Demand-driven: start empty so zero idle upstream subscriptions run when nobody watches markets
  private subscribedSymbols = new Set<string>();
  private activeStreamSymbols = new Set<string>();
  private marketClosedSymbols = new Map<string, string>();
  private quoteKeepaliveTimer: NodeJS.Timeout | null = null;
  private microTickTimer: NodeJS.Timeout | null = null;
  private lastOpenOrderSyncAt = 0;
  private latestTicks = new Map<string, TickData>();
  private latestTickMs = new Map<string, number>();
  private lastExchangeBroadcastAt = 0;
  private tickHistoryBuffers = new Map<string, number[]>();
  private exchangePairsState = new Map<string, LiveExchangePair>();
  private dbCheckedSymbols = new Set<string>();
  private contractsForCache = new Map<string, { ts: number; data: any }>();
  private accountSockets = new Map<
    string,
    {
      cacheKey: string;
      authMode: 'oauth2' | 'token';
      tokenDigest: string;
      ws: WebSocket | null;
      connectingPromise: Promise<WebSocket> | null;
      authorized: boolean;
      preferUnderlying: boolean;
      reqIdCounter: number;
      pending: Map<number, { resolve: (val: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>;
      pocWatchers: Map<
        string,
        {
          contractId: string;
          latestPoc: any;
          sentSellExpired: boolean;
          onPocUpdate?: (poc: any) => void;
          resolve: (poc: any | null) => void;
          timer: NodeJS.Timeout;
        }
      >;
      keepAliveTimer: NodeJS.Timeout | null;
      idleCloseTimer: NodeJS.Timeout | null;
      lastUsedAt: number;
    }
  >();

  constructor() {
    this.seedInitialPricesFromCatalog();
  }

  private seedInitialPricesFromCatalog(): void {
    const nowEpoch = Math.floor(Date.now() / 1000);
    for (const inst of CURATED_DERIV_INSTRUMENTS) {
      const pip = inst.pip_size;
      const spread = inst.spread;
      const dec = pip < 0.0001 ? 5 : pip < 0.001 ? 4 : pip < 0.01 ? 3 : 2;
      const spark: number[] = [];
      let p = inst.base_price;
      for (let i = 0; i < 24; i++) {
        const wave = Math.sin(i * 0.65 + inst.symbol.length) * 0.0018 * inst.base_price;
        p = Number((inst.base_price + wave).toFixed(dec));
        spark.push(p);
      }
      this.tickHistoryBuffers.set(inst.symbol, spark);
      const quote = spark[spark.length - 1];
      this.latestTicks.set(inst.symbol, {
        symbol: inst.symbol,
        quote,
        bid: Number((quote - spread / 2).toFixed(dec)),
        ask: Number((quote + spread / 2).toFixed(dec)),
        epoch: nowEpoch,
        pipSize: pip,
        source: 'cached',
      });
    }

    for (let idx = 0; idx < EXCHANGE_PAIRS_CATALOG.length; idx++) {
      const p = EXCHANGE_PAIRS_CATALOG[idx];
      const dec = p.price < 0.001 ? 8 : p.price < 1 ? 5 : 2;
      const sparkline: number[] = [];
      for (let i = 0; i < 20; i++) {
        const wave = Math.sin(i * 0.6 + idx) * 0.008 + (p.change24h >= 0 ? i * 0.0006 : -i * 0.0006);
        sparkline.push(Number((p.price * (0.994 + wave)).toFixed(dec)));
      }
      this.exchangePairsState.set(p.pair, {
        ...p,
        price: sparkline[sparkline.length - 1],
        sparkline,
      });
    }
  }

  public getDiagnostics(verbose = false) {
    const circuitOpen = this.circuitOpenUntilMs > Date.now();
    return {
      connected: this.isConnected,
      endpoint: this.lastWorkingEndpoint || config.derivWsUrl,
      subscribedSymbols: this.subscribedSymbols.size,
      subscribedSymbolsCount: this.subscribedSymbols.size,
      activeStreamSymbolsCount: this.activeStreamSymbols.size,
      ...(verbose ? { subscribedSymbolList: Array.from(this.subscribedSymbols) } : {}),
      trackedPrices: this.latestTicks.size,
      marketClosedCount: this.marketClosedSymbols.size,
      lastDerivTickAt: this.lastDerivTickAt,
      reconnectAttempts: this.reconnectAttempts,
      totalReconnects: this.totalReconnects,
      circuitState: circuitOpen ? 'open' : 'closed',
      circuitRetryAt: circuitOpen ? new Date(this.circuitOpenUntilMs).toISOString() : null,
      lastError: this.lastError || null,
    };
  }

  public onTick(listener: TickListener): () => void {
    this.tickListeners.add(listener);
    return () => this.tickListeners.delete(listener);
  }

  public onExchangeTick(listener: ExchangeTickListener): () => void {
    this.exchangeTickListeners.add(listener);
    return () => this.exchangeTickListeners.delete(listener);
  }

  public onUserEvent(listener: UserEventListener): () => void {
    this.userEventListeners.add(listener);
    return () => this.userEventListeners.delete(listener);
  }

  public emitUserEvent(userId: number, event: string, payload: unknown): void {
    for (const fn of this.userEventListeners) {
      try {
        fn(userId, event, payload);
      } catch {
        // ignore listener failure
      }
    }
  }

  private broadcastTick(tick: TickData): void {
    this.latestTicks.set(tick.symbol, tick);
    this.latestTickMs.set(tick.symbol, Date.now());
    if (tick.source === 'deriv_ws') {
      this.lastDerivTickAt = Date.now();
    }
    const buf = this.tickHistoryBuffers.get(tick.symbol) || [];
    buf.push(tick.quote);
    if (buf.length > 300) buf.shift();
    this.tickHistoryBuffers.set(tick.symbol, buf);

    for (const fn of this.tickListeners) {
      try {
        fn(tick);
      } catch {
        // ignore listener failure
      }
    }
  }

  public getLatestTick(symbol: string): TickData | undefined {
    return this.latestTicks.get(symbol);
  }

  public getLiveTickFast(symbol: string, maxAgeMs = 5000): TickData | undefined {
    const existing = this.latestTicks.get(symbol);
    if (!this.activeStreamSymbols.has(symbol)) {
      this.ensureSymbolSubscribed(symbol).catch(() => {});
    }
    if (!existing) return undefined;
    if (existing.source !== 'deriv_ws' && existing.source !== 'live_pulse') return undefined;
    const recordedMs = this.latestTickMs.get(symbol) || existing.epoch * 1000;
    if (Date.now() - recordedMs <= maxAgeMs) {
      return existing;
    }
    return undefined;
  }

  public getAllLatestTicks(): Record<string, TickData> {
    const out: Record<string, TickData> = {};
    for (const [sym, data] of this.latestTicks.entries()) {
      out[sym] = data;
    }
    return out;
  }

  public getSparkline(symbol: string, count = 24): number[] {
    const buf = this.tickHistoryBuffers.get(symbol);
    if (buf && buf.length >= 2) {
      return buf.slice(-count);
    }
    const latest = this.latestTicks.get(symbol);
    return latest ? [latest.quote] : [];
  }

  public getChangePct(symbol: string): number {
    const buf = this.tickHistoryBuffers.get(symbol);
    if (!buf || buf.length < 2) return 0;
    const lookbackIdx = Math.max(0, buf.length - 24);
    const first = buf[lookbackIdx] || buf[0];
    const last = buf[buf.length - 1];
    if (!first) return 0;
    return Number((((last - first) / first) * 100).toFixed(2));
  }

  public setInstrumentSpotOverride(symbol: string, price: number): void {
    const existing = this.latestTicks.get(symbol);
    const instMeta = CURATED_DERIV_INSTRUMENTS.find((i) => i.symbol === symbol);
    const pip = instMeta?.pip_size ?? existing?.pipSize ?? 0.01;
    const spread = instMeta?.spread ?? 0.2;
    const dec = pip < 0.0001 ? 5 : pip < 0.001 ? 4 : pip < 0.01 ? 3 : 2;
    const rounded = Number(price.toFixed(dec));
    this.broadcastTick({
      symbol,
      quote: rounded,
      bid: Number((rounded - spread / 2).toFixed(dec)),
      ask: Number((rounded + spread / 2).toFixed(dec)),
      epoch: Math.floor(Date.now() / 1000),
      pipSize: pip,
      source: 'live_pulse',
    });
  }

  public getAllExchangeTickRates(): LiveExchangePair[] {
    return Array.from(this.exchangePairsState.values());
  }

  private runLiveMicroTickPulse(): void {
    const engineCfg = getCachedSetting<{ liveMicroTickEnabled?: boolean }>('trading_engine', {
      liveMicroTickEnabled: true,
    });
    if (engineCfg.liveMicroTickEnabled === false) return;

    const nowMs = Date.now();
    const nowEpoch = Math.floor(nowMs / 1000);
    const demandSymbols = this.getDemandSymbols();
    const hasExchange = this.hasActiveExchangeListeners();
    if ((!demandSymbols || demandSymbols.size === 0) && !hasExchange) return;

    // Only pulse symbols actively demanded by visible WS clients or open orders (prevents blasting 105 idle symbols at 1Hz)
    for (const inst of CURATED_DERIV_INSTRUMENTS) {
      if (demandSymbols && !demandSymbols.has(inst.symbol)) continue;
      const current = this.latestTicks.get(inst.symbol);
      if (!current) continue;
      if (current.source === 'deriv_ws' && nowMs - (this.latestTickMs.get(inst.symbol) || 0) < 2200) continue;

      const dec = inst.pip_size < 0.0001 ? 5 : inst.pip_size < 0.001 ? 4 : inst.pip_size < 0.01 ? 3 : 2;
      const volScale =
        inst.category === 'Synthetic'
          ? 0.00045
          : inst.category === 'Crypto'
            ? 0.00055
            : inst.category === 'Forex'
              ? 0.00012
              : 0.00022;
      const meanPull = ((inst.base_price - current.quote) / Math.max(1e-6, inst.base_price)) * 0.03;
      const stepPct = (Math.random() - 0.5) * 2 * volScale + meanPull;
      const nextQuote = Number(Math.max(inst.pip_size * 5, current.quote * (1 + stepPct)).toFixed(dec));
      if (nextQuote === current.quote) continue;

      this.broadcastTick({
        symbol: inst.symbol,
        quote: nextQuote,
        bid: Number((nextQuote - inst.spread / 2).toFixed(dec)),
        ask: Number((nextQuote + inst.spread / 2).toFixed(dec)),
        epoch: nowEpoch,
        pipSize: inst.pip_size,
        source: 'live_pulse',
      });
    }

    // Update Exchange pairs at 4s cadence ONLY when at least one visible client is subscribed to Exchange
    if (this.hasActiveExchangeListeners() && nowMs - this.lastExchangeBroadcastAt >= 4000) {
      this.lastExchangeBroadcastAt = nowMs;
      const updatedPairs: LiveExchangePair[] = [];
      for (const [pairKey, entry] of this.exchangePairsState.entries()) {
        const liveCrypto = entry.quote === 'USDT' ? this.latestTicks.get(`cry${entry.base}USD`) : undefined;
        const dec = entry.price < 0.001 ? 8 : entry.price < 1 ? 5 : 2;
        let nextPrice = entry.price;
        if (liveCrypto && liveCrypto.quote > 0) {
          nextPrice = Number(liveCrypto.quote.toFixed(dec));
        } else {
          const delta = (Math.random() - 0.495) * 0.0018;
          nextPrice = Number(Math.max(1e-8, entry.price * (1 + delta)).toFixed(dec));
        }
        const nextSpark = [...entry.sparkline.slice(-11), nextPrice];
        const nextChange = Number(
          (entry.change24h + ((nextPrice - entry.price) / (entry.price || 1)) * 100).toFixed(2)
        );
        const nextEntry: LiveExchangePair = {
          ...entry,
          price: nextPrice,
          change24h: nextChange,
          sparkline: nextSpark,
        };
        this.exchangePairsState.set(pairKey, nextEntry);
        updatedPairs.push(nextEntry);
      }

      if (this.exchangeTickListeners.size > 0) {
        for (const fn of this.exchangeTickListeners) {
          try {
            fn(updatedPairs);
          } catch {
            // ignore
          }
        }
      }
    }
  }

  private hasActiveDemand(): boolean {
    const demand = this.getDemandSymbols();
    if (demand !== null) {
      return demand.size > 0 || this.hasActiveExchangeListeners();
    }
    return this.subscribedSymbols.size > 0 || this.tickListeners.size > 0;
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    if (!this.hasActiveDemand()) {
      return;
    }
    const now = Date.now();
    let delayMs: number;
    if (this.circuitOpenUntilMs > now) {
      delayMs = Math.max(5000, this.circuitOpenUntilMs - now);
    } else {
      const exp = Math.min(8, this.reconnectAttempts);
      const baseDelay = Math.min(this.maxBackoffMs, 3000 * Math.pow(2, exp));
      const jitter = Math.round(Math.random() * Math.min(10_000, baseDelay * 0.25));
      delayMs = baseDelay + jitter;
    }
    bandwidthMonitor.recordWsReconnect();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.hasActiveDemand()) return;
      this.reconnectAttempts += 1;
      this.totalReconnects += 1;
      this.connectCluster().catch(() => {
        this.scheduleReconnect();
      });
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  public isMarketClosed(symbol: string): string | null {
    return this.marketClosedSymbols.get(symbol) || null;
  }

  public async syncOpenOrderSymbols(): Promise<void> {
    if (!pool) return;
    try {
      const res = await pool.query<{ symbol: string }>(
        "SELECT DISTINCT symbol FROM virtual_orders WHERE status = 'OPEN'"
      );
      for (const row of res.rows) {
        if (row.symbol) {
          await this.ensureSymbolSubscribed(row.symbol);
        }
      }
    } catch {
      // ignore if DB waking up
    }
  }

  public async getLiveQuote(symbol: string): Promise<TickData | undefined> {
    await this.ensureSymbolSubscribed(symbol);
    const existing = this.latestTicks.get(symbol);
    const nowEpoch = Math.floor(Date.now() / 1000);
    if (existing && (existing.source === 'deriv_ws' || existing.source === 'live_pulse')) {
      const ageSec = nowEpoch - existing.epoch;
      if (ageSec <= 12) {
        if (ageSec > 4 && this.isConnected) {
          // Refresh asynchronously without blocking fast virtual/bot execution
          this.request<{ history?: { prices?: Array<string | number>; times?: Array<number> } }>(
            {
              ticks_history: symbol,
              adjust_start_time: 1,
              count: 1,
              end: 'latest',
              style: 'ticks',
            },
            1500
          )
            .then((resp) => {
              const prices = resp?.history?.prices;
              const times = resp?.history?.times;
              if (prices && prices.length > 0) {
                const quote = Number(prices[prices.length - 1]);
                const epoch = Number(times?.[times.length - 1] || Math.floor(Date.now() / 1000));
                const instMeta = CURATED_DERIV_INSTRUMENTS.find((i) => i.symbol === symbol);
                const pip = instMeta?.pip_size ?? existing?.pipSize ?? 0.01;
                const spread = instMeta?.spread ?? 0.2;
                const dec = pip < 0.0001 ? 5 : pip < 0.001 ? 4 : 2;
                this.marketClosedSymbols.delete(symbol);
                this.broadcastTick({
                  symbol,
                  quote,
                  bid: Number((quote - spread / 2).toFixed(dec)),
                  ask: Number((quote + spread / 2).toFixed(dec)),
                  epoch,
                  pipSize: pip,
                  source: 'deriv_ws',
                });
              }
            })
            .catch(() => {});
        }
        return existing;
      }
    }
    try {
      const resp = await this.request<{
        history?: { prices?: Array<string | number>; times?: Array<number> };
      }>(
        {
          ticks_history: symbol,
          adjust_start_time: 1,
          count: 1,
          end: 'latest',
          style: 'ticks',
        },
        existing ? 1200 : 3000
      );
      const prices = resp?.history?.prices;
      const times = resp?.history?.times;
      if (prices && prices.length > 0) {
        const quote = Number(prices[prices.length - 1]);
        const epoch = Number(times?.[times.length - 1] || nowEpoch);
        const instMeta = CURATED_DERIV_INSTRUMENTS.find((i) => i.symbol === symbol);
        const pip = instMeta?.pip_size ?? existing?.pipSize ?? 0.01;
        const spread = instMeta?.spread ?? 0.2;
        const dec = pip < 0.0001 ? 5 : pip < 0.001 ? 4 : 2;
        const live: TickData = {
          symbol,
          quote,
          bid: Number((quote - spread / 2).toFixed(dec)),
          ask: Number((quote + spread / 2).toFixed(dec)),
          epoch,
          pipSize: pip,
          source: 'deriv_ws',
        };
        this.marketClosedSymbols.delete(symbol);
        this.broadcastTick(live);
        return live;
      }
    } catch {
      // fallback to latest known tick
    }
    return this.latestTicks.get(symbol);
  }

  public startMarketFeed(): void {
    // Demand-driven startup unless FORCE_ALWAYS_ON_MARKET_DATA=true
    if (config.forceAlwaysOnMarketData || this.hasActiveDemand()) {
      this.connectCluster()
        .then(() => {
          this.syncOpenOrderSymbols().catch(() => {});
        })
        .catch((err) => {
          this.lastError = err instanceof Error ? err.message : 'Deriv WS initial connect failed';
          this.scheduleReconnect();
        });
    }

    if (this.microTickTimer) clearInterval(this.microTickTimer);
    this.microTickTimer = setInterval(() => {
      this.runLiveMicroTickPulse();
    }, 1000);
    this.microTickTimer.unref?.();

    if (this.quoteKeepaliveTimer) clearInterval(this.quoteKeepaliveTimer);
    this.quoteKeepaliveTimer = setInterval(async () => {
      try {
        const demand = this.getDemandSymbols();
        if (!config.forceAlwaysOnMarketData && demand && demand.size === 0) return;

        // Lazily establish Deriv WS connection when demand appears
        if (!this.isConnected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
          if ((config.forceAlwaysOnMarketData || this.hasActiveDemand()) && Date.now() >= this.circuitOpenUntilMs) {
            this.connectCluster().catch(() => {
              this.scheduleReconnect();
            });
          }
          return;
        }

        const nowEpoch = Math.floor(Date.now() / 1000);
        const staleSymbols: string[] = [];
        for (const sym of this.subscribedSymbols) {
          if (demand && !demand.has(sym)) continue;
          if (this.marketClosedSymbols.has(sym)) continue;
          const t = this.latestTicks.get(sym);
          if (!t || t.source !== 'deriv_ws' || nowEpoch - t.epoch >= 15) {
            staleSymbols.push(sym);
          }
        }

        for (const sym of staleSymbols.slice(0, 2)) {
          if (!this.activeStreamSymbols.has(sym) && this.ws?.readyState === WebSocket.OPEN) {
            this.activeStreamSymbols.add(sym);
            this.ws.send(JSON.stringify({ ticks: sym, subscribe: 1 }));
          }
          await this.getLiveQuote(sym).catch(() => {});
        }
      } catch {
        // ignore keepalive failure
      }
    }, 15000);
    this.quoteKeepaliveTimer.unref?.();
  }

  public stopMarketFeed(): void {
    if (this.microTickTimer) {
      clearInterval(this.microTickTimer);
      this.microTickTimer = null;
    }
    if (this.quoteKeepaliveTimer) {
      clearInterval(this.quoteKeepaliveTimer);
      this.quoteKeepaliveTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.terminate();
      } catch {
        // ignore close error on shutdown
      }
      this.ws = null;
      this.isConnected = false;
    }
  }

  public async ensureSymbolSubscribed(symbol: string): Promise<void> {
    if (!symbol) return;
    this.subscribedSymbols.add(symbol);
    if (!this.latestTicks.has(symbol) && !this.dbCheckedSymbols.has(symbol)) {
      this.dbCheckedSymbols.add(symbol);
      let row: { pip_size: number; spread: number } | null = null;
      let cache: { price: number } | null = null;
      if (pool) {
        try {
          row = await queryOne<{ pip_size: number; spread: number }>(
            'SELECT pip_size, spread FROM market_instruments WHERE symbol = $1',
            [symbol]
          );
          cache = await queryOne<{ price: number }>(
            'SELECT price FROM market_data_cache WHERE symbol = $1',
            [symbol]
          );
        } catch {
          // ignore if DB waking up
        }
      }
      if (cache?.price) {
        const pip = row?.pip_size || 0.01;
        const spread = row?.spread || 0.2;
        this.latestTicks.set(symbol, {
          symbol,
          quote: cache.price,
          bid: cache.price - spread / 2,
          ask: cache.price + spread / 2,
          epoch: Math.floor(Date.now() / 1000),
          pipSize: pip,
          source: 'cached',
        });
      }
    }
    if (this.isConnected && this.ws && this.ws.readyState === WebSocket.OPEN && !this.activeStreamSymbols.has(symbol)) {
      this.activeStreamSymbols.add(symbol);
      this.ws.send(JSON.stringify({ ticks: symbol, subscribe: 1 }));
    }
  }

  private async connectCluster(): Promise<WebSocket> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return this.ws;
    }
    if (this.connectingPromise) {
      return this.connectingPromise;
    }
    const now = Date.now();
    if (this.circuitOpenUntilMs > now) {
      throw new Error(`Deriv WS circuit breaker open until ${new Date(this.circuitOpenUntilMs).toISOString()}`);
    }

    const appId = getWsFeedAppId();
    const candidates = Array.from(
      new Set([
        ...(this.lastWorkingEndpoint ? [this.lastWorkingEndpoint] : []),
        config.derivWsUrl,
        ...config.derivWsClusters,
      ])
    ).filter(Boolean);

    // Filter out endpoints still in cooldown; fall back to full list if all cooling down
    const eligible = candidates.filter((ep) => (this.endpointCooldownUntil.get(ep) || 0) <= now);
    const endpoints = eligible.length > 0 ? eligible : [candidates[0]];

    this.connectingPromise = (async () => {
      try {
        let winner: { ws: WebSocket; url: string } | null = null;
        let lastErr: Error | null = null;

        // Probe endpoints sequentially instead of blasting 4-5 parallel sockets
        for (const base of endpoints) {
          try {
            const ws = await new Promise<WebSocket>((resolve, reject) => {
              const url = buildPublicDerivWsUrl(base, appId);
              const socket = new WebSocket(url);
              let done = false;
              const finish = (err: Error | null, okWs?: WebSocket) => {
                if (done) return;
                done = true;
                clearTimeout(timeout);
                if (err || !okWs) {
                  try {
                    socket.terminate();
                  } catch {
                    // ignore
                  }
                  reject(err || new Error(`Failed connecting to ${base}`));
                } else {
                  resolve(okWs);
                }
              };
              const timeout = setTimeout(() => {
                finish(new Error(`Timeout connecting to ${base}`));
              }, 5000);
              socket.once('open', () => finish(null, socket));
              socket.once('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
            });
            winner = { ws, url: base };
            break;
          } catch (err) {
            lastErr = err instanceof Error ? err : new Error(`Failed connecting to ${base}`);
            this.endpointCooldownUntil.set(base, Date.now() + 2 * 60_000);
          }
        }

        if (!winner) {
          throw lastErr || new Error('Unable to reach Deriv WebSocket endpoint');
        }

        this.lastWorkingEndpoint = winner.url;
        this.ws = winner.ws;
        this.isConnected = true;
        this.reconnectAttempts = 0;
        this.consecutiveClusterFailures = 0;
        this.circuitOpenUntilMs = 0;
        this.endpointCooldownUntil.delete(winner.url);
        this.lastError = '';

        winner.ws.on('message', (raw) => {
          try {
            const data = JSON.parse(raw.toString());
            if (data.req_id && this.pending.has(data.req_id)) {
              const handler = this.pending.get(data.req_id)!;
              clearTimeout(handler.timer);
              this.pending.delete(data.req_id);
              if (data.error) {
                handler.reject(new Error(data.error.message || 'Deriv API error'));
              } else {
                handler.resolve(data);
              }
            }
            if (data.error && data.echo_req?.ticks) {
              const sym = String(data.echo_req.ticks);
              this.activeStreamSymbols.delete(sym);
              if (data.error.code === 'MarketIsClosed' || /closed/i.test(String(data.error.message || ''))) {
                this.marketClosedSymbols.set(sym, String(data.error.message || 'Market is currently closed'));
              }
            }
            if (data.msg_type === 'tick' && data.tick) {
              const t = data.tick;
              const pip = Number(t.pip_size || 0.01);
              const quote = Number(t.quote);
              const bid = t.bid ? Number(t.bid) : quote;
              const ask = t.ask ? Number(t.ask) : quote;
              this.marketClosedSymbols.delete(t.symbol);
              this.broadcastTick({
                symbol: t.symbol,
                quote,
                bid,
                ask,
                epoch: Number(t.epoch || Math.floor(Date.now() / 1000)),
                pipSize: pip,
                source: 'deriv_ws',
              });
            } else if (data.msg_type === 'ohlc' && data.ohlc) {
              const o = data.ohlc;
              const pip = Number(o.pip_size || 0.01);
              const quote = Number(o.close);
              this.marketClosedSymbols.delete(o.symbol);
              this.broadcastTick({
                symbol: o.symbol,
                quote,
                bid: quote,
                ask: quote,
                epoch: Number(o.epoch || o.open_time || Math.floor(Date.now() / 1000)),
                pipSize: pip,
                source: 'deriv_ws',
              });
            }
          } catch {
            // ignore malformed JSON
          }
        });

        winner.ws.on('close', () => {
          this.isConnected = false;
          this.ws = null;
          this.activeStreamSymbols.clear();
          if (this.keepAliveTimer) {
            clearInterval(this.keepAliveTimer);
            this.keepAliveTimer = null;
          }
          this.scheduleReconnect();
        });

        winner.ws.on('error', (err) => {
          this.isConnected = false;
          this.lastError = err instanceof Error ? err.message : 'Deriv WS error';
        });

        // Deriv closes idle WS after 2 minutes: ping every 60s ONLY while active demand exists
        if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
        this.keepAliveTimer = setInterval(() => {
          if (this.ws && this.ws.readyState === WebSocket.OPEN && this.hasActiveDemand()) {
            this.ws.send(JSON.stringify({ ping: 1 }));
          }
        }, 60_000);
        this.keepAliveTimer.unref?.();

        this.activeStreamSymbols.clear();
        this.marketClosedSymbols.clear();
        for (const sym of this.subscribedSymbols) {
          this.activeStreamSymbols.add(sym);
          winner.ws.send(JSON.stringify({ ticks: sym, subscribe: 1 }));
        }

        return winner.ws;
      } catch (err) {
        this.consecutiveClusterFailures += 1;
        if (this.consecutiveClusterFailures >= this.circuitFailureThreshold) {
          this.circuitOpenUntilMs = Date.now() + this.circuitOpenDurationMs;
        }
        this.lastError = err instanceof Error ? err.message : 'Unable to reach Deriv WebSocket cluster';
        throw err;
      } finally {
        this.connectingPromise = null;
      }
    })();

    return this.connectingPromise;
  }

  public async request<T = any>(payload: Record<string, unknown>, timeoutMs = 8000): Promise<T> {
    const ws = await this.connectCluster();
    const reqId = this.reqIdCounter++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error('Deriv request timed out'));
      }, timeoutMs);

      this.pending.set(reqId, { resolve, reject, timer });
      ws.send(JSON.stringify({ ...payload, req_id: reqId }));
    });
  }

  public async requestWithToken<T = any>(
    token: string,
    payload: Record<string, unknown>,
    timeoutMs = 10000
  ): Promise<T> {
    const appId = getWsFeedAppId();
    const base = config.derivAuthWsUrl;
    const url = `${base}?app_id=${encodeURIComponent(appId)}&l=EN&brand=deriv`;

    return new Promise<T>((resolve, reject) => {
      const socket = new WebSocket(url);
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        try {
          if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
            socket.close();
          }
        } catch {
          // ignore
        }
      };
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const succeed = (val: T) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          socket.terminate();
        } catch {
          // ignore
        }
        reject(new Error('Deriv authorized session timed out'));
      }, timeoutMs);

      let authorized = false;
      let authorizePayload: any = null;

      socket.on('open', () => {
        socket.send(JSON.stringify({ authorize: token, req_id: 1 }));
      });

      socket.on('message', (raw) => {
        try {
          const data = JSON.parse(raw.toString());
          if (!authorized && data.req_id === 1) {
            if (data.error) {
              fail(new Error(data.error.message || 'Deriv token authorization failed'));
              return;
            }
            authorized = true;
            authorizePayload = data.authorize || null;
            socket.send(JSON.stringify({ ...payload, req_id: 2 }));
            return;
          }
          if (authorized && data.req_id === 2) {
            if (data.error) {
              fail(new Error(data.error.message || 'Deriv API call rejected'));
            } else if (data && typeof data === 'object' && authorizePayload) {
              succeed({ ...data, _authorize: authorizePayload } as T);
            } else {
              succeed(data as T);
            }
          }
        } catch (err) {
          fail(err instanceof Error ? err : new Error('Failed to parse Deriv response'));
        }
      });

      socket.on('close', (code) => {
        fail(new Error(`Deriv authorized socket closed prematurely (${code})`));
      });

      socket.on('error', (err) => {
        fail(err instanceof Error ? err : new Error('Deriv socket error'));
      });
    });
  }

  public async executeProposalAndBuyWithToken(
    token: string,
    proposalPayload: Record<string, unknown>,
    stake: number,
    timeoutMs = 10000,
    options?: {
      keepAliveForSettlement?: boolean;
      settlementTimeoutMs?: number;
      onPocUpdate?: (poc: any) => void;
    }
  ): Promise<{ proposal: any; buy: any; settlementPromise?: Promise<any | null> }> {
    const appId = getWsFeedAppId();
    const base = config.derivAuthWsUrl;
    const url = `${base}?app_id=${encodeURIComponent(appId)}&l=EN&brand=deriv`;

    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      let settled = false;
      let authorized = false;
      let proposalData: any = null;
      let watchingSettlement = false;
      let latestPoc: any = null;
      let sentSellExpired = false;
      let settleTimer: ReturnType<typeof setTimeout> | null = null;
      let resolveSettlement: ((poc: any | null) => void) | null = null;

      const closeSocket = () => {
        try {
          if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
            socket.close();
          }
        } catch {
          // ignore
        }
      };

      const finishSettlement = (poc: any | null) => {
        if (!watchingSettlement) return;
        watchingSettlement = false;
        if (settleTimer) {
          clearTimeout(settleTimer);
          settleTimer = null;
        }
        closeSocket();
        if (resolveSettlement) {
          const fn = resolveSettlement;
          resolveSettlement = null;
          fn(poc);
        }
      };

      const fail = (err: Error) => {
        if (watchingSettlement) {
          finishSettlement(latestPoc);
          return;
        }
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        closeSocket();
        reject(err);
      };

      const succeed = (val: { proposal: any; buy: any; settlementPromise?: Promise<any | null> }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!watchingSettlement) {
          closeSocket();
        }
        resolve(val);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          socket.terminate();
        } catch {
          // ignore
        }
        reject(new Error('Deriv proposal/buy timed out'));
      }, timeoutMs);

      socket.on('open', () => {
        socket.send(JSON.stringify({ authorize: token, req_id: 1 }));
      });

      socket.on('message', (raw) => {
        try {
          const data = JSON.parse(raw.toString());
          if (!authorized && data.req_id === 1) {
            if (data.error) {
              fail(new Error(data.error.message || 'Deriv token authorization failed'));
              return;
            }
            authorized = true;
            socket.send(JSON.stringify({ ...proposalPayload, req_id: 2 }));
            return;
          }
          if (authorized && data.req_id === 2) {
            if (data.error) {
              fail(new Error(data.error.message || 'Deriv proposal rejected'));
              return;
            }
            const propId = data?.proposal?.id;
            if (!propId) {
              fail(new Error('Deriv did not return a valid proposal ID'));
              return;
            }
            proposalData = data.proposal;
            socket.send(JSON.stringify({ buy: propId, price: stake, req_id: 3 }));
            return;
          }
          if (authorized && data.req_id === 3) {
            if (data.error) {
              fail(new Error(data.error.message || 'Deriv contract purchase rejected'));
              return;
            }
            const contractId = data?.buy?.contract_id;
            if (options?.keepAliveForSettlement && contractId) {
              watchingSettlement = true;
              const settlementPromise = new Promise<any | null>((resSettle) => {
                resolveSettlement = resSettle;
              });
              settleTimer = setTimeout(
                () => finishSettlement(latestPoc),
                options.settlementTimeoutMs ?? 25000
              );
              socket.send(
                JSON.stringify({
                  proposal_open_contract: 1,
                  contract_id: Number(contractId),
                  subscribe: 1,
                  req_id: 4,
                })
              );
              succeed({ proposal: proposalData, buy: data.buy, settlementPromise });
            } else {
              succeed({ proposal: proposalData, buy: data.buy });
            }
            return;
          }
          if (watchingSettlement && data?.proposal_open_contract) {
            const poc = data.proposal_open_contract;
            latestPoc = poc;
            if (options?.onPocUpdate) options.onPocUpdate(poc);
            const isClosed =
              Boolean(poc.is_sold) ||
              poc.status === 'won' ||
              poc.status === 'lost' ||
              poc.status === 'sold' ||
              (Boolean(poc.is_expired) && (poc.profit !== undefined || poc.sell_price !== undefined));
            if (isClosed) {
              finishSettlement(poc);
            } else if (Boolean(poc.is_expired) && !sentSellExpired) {
              sentSellExpired = true;
              try {
                socket.send(JSON.stringify({ sell_expired: 1, req_id: 5 }));
                socket.send(
                  JSON.stringify({
                    proposal_open_contract: 1,
                    contract_id: Number(poc.contract_id),
                    req_id: 6,
                  })
                );
              } catch {
                // ignore
              }
            }
          }
        } catch (err) {
          if (watchingSettlement) {
            finishSettlement(latestPoc);
          } else {
            fail(err instanceof Error ? err : new Error('Failed to parse Deriv trade response'));
          }
        }
      });

      socket.on('close', (code) => {
        if (watchingSettlement) {
          finishSettlement(latestPoc);
        } else {
          fail(new Error(`Deriv trading socket closed (${code})`));
        }
      });

      socket.on('error', (err) => {
        if (watchingSettlement) {
          finishSettlement(latestPoc);
        } else {
          fail(err instanceof Error ? err : new Error('Deriv socket error'));
        }
      });
    });
  }

  public async fetchTickHistory(symbol: string, count = 25): Promise<number[]> {
    await this.ensureSymbolSubscribed(symbol);
    try {
      const resp = await this.request<{ history?: { prices?: Array<string | number> } }>(
        {
          ticks_history: symbol,
          adjust_start_time: 1,
          count,
          end: 'latest',
          style: 'ticks',
        },
        6000
      );
      if (resp?.history?.prices && resp.history.prices.length > 0) {
        const prices = resp.history.prices.map((p) => Number(p));
        this.tickHistoryBuffers.set(symbol, prices);
        return prices;
      }
    } catch {
      // Return genuine recorded ticks in buffer rather than fabricating random ticks
    }

    const buf = this.tickHistoryBuffers.get(symbol) || [];
    return buf.slice(-count);
  }

  public async fetchCandlesDetailed(symbol: string, granularity = 60, count = 120): Promise<DetailedCandleResult> {
    await this.ensureSymbolSubscribed(symbol);
    try {
      // Handle tick timeframe ('1t' / granularity < 60) via Deriv style:'ticks'
      if (granularity < 60) {
        const resp = await this.request<{
          history?: { prices?: Array<string | number>; times?: Array<number> };
        }>(
          {
            ticks_history: symbol,
            adjust_start_time: 1,
            count: Math.min(300, Math.max(40, count)),
            end: 'latest',
            style: 'ticks',
          },
          7000
        );
        const prices = resp?.history?.prices || [];
        const times = resp?.history?.times || [];
        if (prices.length > 0 && times.length > 0) {
          const mapByTime = new Map<number, CandleData>();
          for (let i = 0; i < Math.min(prices.length, times.length); i++) {
            const t = Number(times[i]);
            const p = Number(prices[i]);
            if (!Number.isFinite(t) || !Number.isFinite(p)) continue;
            const prev = mapByTime.get(t);
            if (!prev) {
              mapByTime.set(t, { time: t, open: p, high: p, low: p, close: p });
            } else {
              prev.high = Math.max(prev.high, p);
              prev.low = Math.min(prev.low, p);
              prev.close = p;
            }
          }
          const candles = Array.from(mapByTime.values()).sort((a, b) => a.time - b.time);
          const lastCandle = candles[candles.length - 1];
          if (lastCandle) {
            const instMeta = CURATED_DERIV_INSTRUMENTS.find((i) => i.symbol === symbol);
            const spread = instMeta?.spread ?? 0.2;
            const pip = instMeta?.pip_size ?? this.latestTicks.get(symbol)?.pipSize ?? 0.01;
            const dec = pip < 0.0001 ? 5 : pip < 0.001 ? 4 : 2;
            const existing = this.latestTicks.get(symbol);
            if (!existing || existing.epoch <= lastCandle.time) {
              this.broadcastTick({
                symbol,
                quote: lastCandle.close,
                bid: Number((lastCandle.close - spread / 2).toFixed(dec)),
                ask: Number((lastCandle.close + spread / 2).toFixed(dec)),
                epoch: lastCandle.time,
                pipSize: pip,
                source: 'deriv_ws',
              });
            }
          }
          return {
            candles,
            source: 'deriv_ws',
            lastUpdated: Date.now(),
          };
        }
      }

      const resp = await this.request<{
        candles?: Array<{ epoch: number; open: number; high: number; low: number; close: number }>;
      }>(
        {
          ticks_history: symbol,
          adjust_start_time: 1,
          count,
          end: 'latest',
          style: 'candles',
          granularity,
        },
        7000
      );
      if (resp?.candles && resp.candles.length > 0) {
        const deduped = new Map<number, CandleData>();
        for (const c of resp.candles) {
          const time = Number(c.epoch);
          if (!Number.isFinite(time)) continue;
          deduped.set(time, {
            time,
            open: Number(c.open),
            high: Number(c.high),
            low: Number(c.low),
            close: Number(c.close),
          });
        }
        const candles = Array.from(deduped.values()).sort((a, b) => a.time - b.time);
        const lastCandle = candles[candles.length - 1];
        const existingTick = this.latestTicks.get(symbol);
        if (lastCandle && (!existingTick || existingTick.source === 'cached')) {
          const instMeta = CURATED_DERIV_INSTRUMENTS.find((i) => i.symbol === symbol);
          const spread = instMeta?.spread ?? 0.2;
          const pip = instMeta?.pip_size ?? existingTick?.pipSize ?? 0.01;
          const dec = pip < 0.0001 ? 5 : pip < 0.001 ? 4 : 2;
          this.latestTicks.set(symbol, {
            symbol,
            quote: lastCandle.close,
            bid: Number((lastCandle.close - spread / 2).toFixed(dec)),
            ask: Number((lastCandle.close + spread / 2).toFixed(dec)),
            epoch: lastCandle.time,
            pipSize: pip,
            source: 'cached',
          });
        }
        return {
          candles,
          source: 'deriv_ws',
          lastUpdated: Date.now(),
        };
      }
      return {
        candles: [],
        source: 'unavailable',
        error: 'Deriv returned no candles for this symbol and timeframe.',
        lastUpdated: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Deriv historical candles API';
      if (/closed/i.test(msg)) {
        this.marketClosedSymbols.set(symbol, msg);
      }
      return {
        candles: [],
        source: 'unavailable',
        error: msg,
        lastUpdated: null,
      };
    }
  }

  public async fetchCandles(symbol: string, granularity = 60, count = 120): Promise<CandleData[]> {
    const detailed = await this.fetchCandlesDetailed(symbol, granularity, count);
    return detailed.candles;
  }

  public async getContractsFor(symbol: string, currency = 'USD'): Promise<any> {
    const cacheKey = `${symbol}:${currency}`;
    const hit = this.contractsForCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < 300_000) {
      return hit.data;
    }
    const resp = await this.request(
      {
        contracts_for: symbol,
        currency,
      },
      4500
    );
    if (resp?.contracts_for) {
      this.contractsForCache.set(cacheKey, { ts: Date.now(), data: resp });
    }
    return resp;
  }

  public async getProposal(payload: Record<string, unknown>, token?: string | null): Promise<any> {
    const req = { proposal: 1, ...payload };
    if (token && !token.startsWith('ory_at_')) {
      return this.requestWithToken(token, req, 7000);
    }
    return this.request(req, 6000);
  }

  public async getTradingTimes(dateStr = 'today'): Promise<any> {
    return this.request(
      {
        trading_times: dateStr,
      },
      7000
    );
  }

  private getOrCreateAccountEntry(
    cacheKey: string,
    authMode: 'oauth2' | 'token',
    tokenDigest: string
  ) {
    const existing = this.accountSockets.get(cacheKey);
    if (existing && (existing.authMode !== authMode || existing.tokenDigest !== tokenDigest)) {
      this.evictAccountSocket(cacheKey);
    }
    let entry = this.accountSockets.get(cacheKey);
    if (!entry) {
      entry = {
        cacheKey,
        authMode,
        tokenDigest,
        ws: null,
        connectingPromise: null,
        authorized: false,
        preferUnderlying: false,
        reqIdCounter: 1000,
        pending: new Map(),
        pocWatchers: new Map(),
        keepAliveTimer: null,
        idleCloseTimer: null,
        lastUsedAt: Date.now(),
      };
      this.accountSockets.set(cacheKey, entry);
    }
    return entry;
  }

  public evictAccountSocket(cacheKey: string): void {
    const entry = this.accountSockets.get(cacheKey);
    if (!entry) return;
    this.accountSockets.delete(cacheKey);
    if (entry.keepAliveTimer) {
      clearInterval(entry.keepAliveTimer);
      entry.keepAliveTimer = null;
    }
    if (entry.idleCloseTimer) {
      clearTimeout(entry.idleCloseTimer);
      entry.idleCloseTimer = null;
    }
    for (const [, p] of entry.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(new Error('Deriv account socket recycled'));
    }
    entry.pending.clear();
    for (const [, w] of entry.pocWatchers.entries()) {
      clearTimeout(w.timer);
      w.resolve(w.latestPoc);
    }
    entry.pocWatchers.clear();
    try {
      if (entry.ws && (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING)) {
        entry.ws.close();
      }
    } catch {
      // ignore
    }
    entry.ws = null;
    entry.authorized = false;
  }

  private scheduleAccountIdleClose(entry: NonNullable<ReturnType<DerivWebSocketClient['accountSockets']['get']>>): void {
    if (entry.idleCloseTimer) clearTimeout(entry.idleCloseTimer);
    entry.idleCloseTimer = setTimeout(() => {
      if (entry.pocWatchers.size > 0 || entry.pending.size > 0) {
        this.scheduleAccountIdleClose(entry);
        return;
      }
      if (Date.now() - entry.lastUsedAt >= 240_000) {
        this.evictAccountSocket(entry.cacheKey);
      } else {
        this.scheduleAccountIdleClose(entry);
      }
    }, 60_000);
  }

  private async ensureAccountSocket(opts: {
    cacheKey: string;
    authMode: 'oauth2' | 'token';
    token?: string;
    getOtpUrl?: () => Promise<string>;
  }) {
    const tokenDigest = opts.token ? `${opts.token.length}:${opts.token.slice(0, 8)}:${opts.token.slice(-6)}` : opts.authMode;
    const entry = this.getOrCreateAccountEntry(opts.cacheKey, opts.authMode, tokenDigest);
    entry.lastUsedAt = Date.now();

    if (entry.ws && entry.ws.readyState === WebSocket.OPEN && entry.authorized) {
      return entry;
    }
    if (entry.connectingPromise) {
      await entry.connectingPromise;
      return entry;
    }

    entry.connectingPromise = (async () => {
      let wsUrl = '';
      if (opts.authMode === 'oauth2') {
        if (!opts.getOtpUrl) throw new Error('Missing OTP URL provider for OAuth2 socket');
        wsUrl = await opts.getOtpUrl();
        entry.preferUnderlying = !wsUrl.includes('/websockets/v3');
      } else {
        const appId = getWsFeedAppId();
        const base = config.derivAuthWsUrl;
        wsUrl = `${base}?app_id=${encodeURIComponent(appId)}&l=EN&brand=deriv`;
        entry.preferUnderlying = false;
      }

      const socket = await new Promise<WebSocket>((resolve, reject) => {
        const s = new WebSocket(wsUrl);
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try {
            s.terminate();
          } catch {
            // ignore
          }
          reject(new Error('Deriv pooled socket connect timed out'));
        }, 8000);

        s.once('open', () => {
          if (opts.authMode === 'oauth2') {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            entry.authorized = true;
            resolve(s);
          } else {
            s.send(JSON.stringify({ authorize: opts.token, req_id: 1 }));
          }
        });

        s.on('message', (raw) => {
          try {
            const data = JSON.parse(raw.toString());
            if (!settled && opts.authMode === 'token' && data.req_id === 1) {
              settled = true;
              clearTimeout(timer);
              if (data.error) {
                try {
                  s.close();
                } catch {
                  // ignore
                }
                reject(new Error(data.error.message || 'Deriv token authorization failed'));
              } else {
                entry.authorized = true;
                resolve(s);
              }
              return;
            }

            if (data.req_id && entry.pending.has(data.req_id)) {
              const handler = entry.pending.get(data.req_id)!;
              clearTimeout(handler.timer);
              entry.pending.delete(data.req_id);
              if (data.error) {
                handler.reject(new Error(data.error.message || 'Deriv API call rejected'));
              } else {
                handler.resolve(data);
              }
            }

            if (data?.proposal_open_contract) {
              const poc = data.proposal_open_contract;
              const cidKey = String(poc.contract_id || '');
              const watcher = entry.pocWatchers.get(cidKey);
              if (watcher) {
                watcher.latestPoc = poc;
                if (watcher.onPocUpdate) watcher.onPocUpdate(poc);
                const isClosed =
                  Boolean(poc.is_sold) ||
                  poc.status === 'won' ||
                  poc.status === 'lost' ||
                  poc.status === 'sold' ||
                  (Boolean(poc.is_expired) && (poc.profit !== undefined || poc.sell_price !== undefined));
                if (isClosed) {
                  clearTimeout(watcher.timer);
                  entry.pocWatchers.delete(cidKey);
                  const subId = poc.subscription?.id || data.subscription?.id;
                  if (subId && s.readyState === WebSocket.OPEN) {
                    try {
                      s.send(JSON.stringify({ forget: subId }));
                    } catch {
                      // ignore
                    }
                  }
                  watcher.resolve(poc);
                } else if (Boolean(poc.is_expired) && !watcher.sentSellExpired) {
                  watcher.sentSellExpired = true;
                  try {
                    s.send(JSON.stringify({ sell_expired: 1, req_id: entry.reqIdCounter++ }));
                    s.send(
                      JSON.stringify({
                        proposal_open_contract: 1,
                        contract_id: Number(poc.contract_id),
                        req_id: entry.reqIdCounter++,
                      })
                    );
                  } catch {
                    // ignore
                  }
                }
              }
            }
          } catch {
            // ignore malformed JSON frame
          }
        });

        s.on('close', () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error('Deriv pooled socket closed during handshake'));
          }
          if (entry.ws === s) {
            entry.ws = null;
            entry.authorized = false;
            if (entry.keepAliveTimer) {
              clearInterval(entry.keepAliveTimer);
              entry.keepAliveTimer = null;
            }
            for (const [, p] of entry.pending.entries()) {
              clearTimeout(p.timer);
              p.reject(new Error('Deriv pooled socket closed'));
            }
            entry.pending.clear();
            for (const [, w] of entry.pocWatchers.entries()) {
              clearTimeout(w.timer);
              w.resolve(w.latestPoc);
            }
            entry.pocWatchers.clear();
          }
        });

        s.on('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err instanceof Error ? err : new Error('Deriv pooled socket error'));
          }
        });
      });

      entry.ws = socket;
      if (entry.keepAliveTimer) clearInterval(entry.keepAliveTimer);
      entry.keepAliveTimer = setInterval(() => {
        if (entry.ws && entry.ws.readyState === WebSocket.OPEN) {
          try {
            entry.ws.send(JSON.stringify({ ping: 1 }));
          } catch {
            // ignore
          }
        }
      }, 25_000);
      this.scheduleAccountIdleClose(entry);
      return socket;
    })();

    try {
      await entry.connectingPromise;
      return entry;
    } finally {
      entry.connectingPromise = null;
    }
  }

  private sendOnPooledSocket<T = any>(
    entry: NonNullable<ReturnType<DerivWebSocketClient['accountSockets']['get']>>,
    payload: Record<string, unknown>,
    timeoutMs = 8000
  ): Promise<T> {
    if (!entry.ws || entry.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Deriv pooled socket not open'));
    }
    entry.lastUsedAt = Date.now();
    const reqId = entry.reqIdCounter++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.pending.delete(reqId);
        reject(new Error('Deriv pooled request timed out'));
      }, timeoutMs);
      entry.pending.set(reqId, { resolve, reject, timer });
      try {
        entry.ws!.send(JSON.stringify({ ...payload, req_id: reqId }));
      } catch (err) {
        clearTimeout(timer);
        entry.pending.delete(reqId);
        reject(err instanceof Error ? err : new Error('Failed to send on Deriv pooled socket'));
      }
    });
  }

  public async pooledRequest<T = any>(opts: {
    cacheKey: string;
    authMode: 'oauth2' | 'token';
    token?: string;
    getOtpUrl?: () => Promise<string>;
    payload: Record<string, unknown>;
    timeoutMs?: number;
  }): Promise<T> {
    const timeoutMs = opts.timeoutMs ?? 8000;
    try {
      const entry = await this.ensureAccountSocket(opts);
      return await this.sendOnPooledSocket<T>(entry, opts.payload, timeoutMs);
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (msg.includes('socket') || msg.includes('timed out') || msg.includes('closed') || msg.includes('authorization')) {
        this.evictAccountSocket(opts.cacheKey);
        const freshEntry = await this.ensureAccountSocket(opts);
        return await this.sendOnPooledSocket<T>(freshEntry, opts.payload, timeoutMs);
      }
      throw err;
    }
  }

  public async pooledProposalAndBuy(opts: {
    cacheKey: string;
    authMode: 'oauth2' | 'token';
    token?: string;
    getOtpUrl?: () => Promise<string>;
    buildProposalPayload: (preferUnderlying: boolean) => Record<string, unknown>;
    stake: number;
    timeoutMs?: number;
    keepAliveForSettlement?: boolean;
    settlementTimeoutMs?: number;
    onPocUpdate?: (poc: any) => void;
  }): Promise<{ proposal: any; buy: any; settlementPromise?: Promise<any | null> }> {
    const timeoutMs = opts.timeoutMs ?? 9000;

    const executeOnSocket = async () => {
      const entry = await this.ensureAccountSocket(opts);
      let propResp: any;
      try {
        propResp = await this.sendOnPooledSocket(
          entry,
          opts.buildProposalPayload(entry.preferUnderlying),
          timeoutMs
        );
      } catch (propErr) {
        const msg = propErr instanceof Error ? propErr.message.toLowerCase() : '';
        if (msg.includes('underlying_symbol') || msg.includes('symbol')) {
          entry.preferUnderlying = !entry.preferUnderlying;
          propResp = await this.sendOnPooledSocket(
            entry,
            opts.buildProposalPayload(entry.preferUnderlying),
            timeoutMs
          );
        } else {
          throw propErr;
        }
      }

      const propId = propResp?.proposal?.id;
      if (!propId) {
        throw new Error('Deriv did not return a valid proposal ID');
      }

      const buyResp = await this.sendOnPooledSocket(
        entry,
        { buy: propId, price: opts.stake },
        timeoutMs
      );

      const contractId = buyResp?.buy?.contract_id;
      let settlementPromise: Promise<any | null> | undefined;
      if (opts.keepAliveForSettlement && contractId && entry.ws && entry.ws.readyState === WebSocket.OPEN) {
        const cidKey = String(contractId);
        settlementPromise = new Promise<any | null>((resolve) => {
          const timer = setTimeout(() => {
            const w = entry.pocWatchers.get(cidKey);
            entry.pocWatchers.delete(cidKey);
            resolve(w?.latestPoc ?? null);
          }, opts.settlementTimeoutMs ?? 25000);

          entry.pocWatchers.set(cidKey, {
            contractId: cidKey,
            latestPoc: null,
            sentSellExpired: false,
            onPocUpdate: opts.onPocUpdate,
            resolve,
            timer,
          });
        });

        try {
          entry.ws.send(
            JSON.stringify({
              proposal_open_contract: 1,
              contract_id: Number(contractId),
              subscribe: 1,
              req_id: entry.reqIdCounter++,
            })
          );
        } catch {
          // fallback monitor will recover if subscribe send fails
        }
      }

      return {
        proposal: propResp.proposal,
        buy: buyResp.buy,
        settlementPromise,
      };
    };

    try {
      return await executeOnSocket();
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (msg.includes('socket') || msg.includes('closed') || msg.includes('timed out') || msg.includes('authorization')) {
        this.evictAccountSocket(opts.cacheKey);
        return await executeOnSocket();
      }
      throw err;
    }
  }

  public async pooledWaitForContractSettlement(opts: {
    cacheKey: string;
    authMode: 'oauth2' | 'token';
    token?: string;
    getOtpUrl?: () => Promise<string>;
    contractId: string | number;
    onUpdate?: (poc: any) => void;
    maxWaitMs?: number;
  }): Promise<any | null> {
    try {
      const entry = await this.ensureAccountSocket(opts);
      const cidKey = String(opts.contractId);
      const existing = entry.pocWatchers.get(cidKey);
      if (existing) {
        return new Promise((resolve) => {
          const prevResolve = existing.resolve;
          existing.resolve = (poc) => {
            prevResolve(poc);
            resolve(poc);
          };
        });
      }
      return await new Promise<any | null>((resolve) => {
        const timer = setTimeout(() => {
          const w = entry.pocWatchers.get(cidKey);
          entry.pocWatchers.delete(cidKey);
          resolve(w?.latestPoc ?? null);
        }, opts.maxWaitMs ?? 15000);

        entry.pocWatchers.set(cidKey, {
          contractId: cidKey,
          latestPoc: null,
          sentSellExpired: false,
          onPocUpdate: opts.onUpdate,
          resolve,
          timer,
        });

        if (entry.ws && entry.ws.readyState === WebSocket.OPEN) {
          entry.ws.send(
            JSON.stringify({
              proposal_open_contract: 1,
              contract_id: Number(opts.contractId),
              subscribe: 1,
              req_id: entry.reqIdCounter++,
            })
          );
        } else {
          clearTimeout(timer);
          entry.pocWatchers.delete(cidKey);
          resolve(null);
        }
      });
    } catch {
      return null;
    }
  }
}

export class OtpDerivClient {
  public static async requestOnOtpUrl<T = any>(
    otpWsUrl: string,
    payload: Record<string, unknown>,
    timeoutMs = 10000
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const socket = new WebSocket(otpWsUrl);
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        try {
          if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
            socket.close();
          }
        } catch {
          // ignore
        }
      };
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const succeed = (val: T) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          socket.terminate();
        } catch {
          // ignore
        }
        reject(new Error('OTP WebSocket request timed out'));
      }, timeoutMs);

      socket.on('open', () => {
        socket.send(JSON.stringify({ ...payload, req_id: 101 }));
      });

      socket.on('message', (raw) => {
        try {
          const data = JSON.parse(raw.toString());
          if (data.req_id === 101) {
            if (data.error) {
              fail(new Error(data.error.message || 'Deriv OTP execution failed'));
            } else {
              succeed(data as T);
            }
          }
        } catch (err) {
          fail(err instanceof Error ? err : new Error('Invalid OTP response'));
        }
      });

      socket.on('close', (code) => {
        fail(new Error(`OTP WebSocket closed prematurely (${code})`));
      });

      socket.on('error', (err) => {
        fail(err instanceof Error ? err : new Error('OTP WebSocket error'));
      });
    });
  }

  public static async executeProposalAndBuy(
    otpWsUrl: string,
    proposalPayload: Record<string, unknown>,
    stake: number,
    timeoutMs = 10000,
    options?: {
      keepAliveForSettlement?: boolean;
      settlementTimeoutMs?: number;
      onPocUpdate?: (poc: any) => void;
    }
  ): Promise<{ proposal: any; buy: any; settlementPromise?: Promise<any | null> }> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(otpWsUrl);
      let settled = false;
      let proposalData: any = null;
      let watchingSettlement = false;
      let latestPoc: any = null;
      let sentSellExpired = false;
      let settleTimer: ReturnType<typeof setTimeout> | null = null;
      let resolveSettlement: ((poc: any | null) => void) | null = null;

      const closeSocket = () => {
        try {
          if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
            socket.close();
          }
        } catch {
          // ignore
        }
      };

      const finishSettlement = (poc: any | null) => {
        if (!watchingSettlement) return;
        watchingSettlement = false;
        if (settleTimer) {
          clearTimeout(settleTimer);
          settleTimer = null;
        }
        closeSocket();
        if (resolveSettlement) {
          const fn = resolveSettlement;
          resolveSettlement = null;
          fn(poc);
        }
      };

      const fail = (err: Error) => {
        if (watchingSettlement) {
          finishSettlement(latestPoc);
          return;
        }
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        closeSocket();
        reject(err);
      };

      const succeed = (val: { proposal: any; buy: any; settlementPromise?: Promise<any | null> }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!watchingSettlement) {
          closeSocket();
        }
        resolve(val);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          socket.terminate();
        } catch {
          // ignore
        }
        reject(new Error('OTP proposal/buy timed out'));
      }, timeoutMs);

      socket.on('open', () => {
        socket.send(JSON.stringify({ ...proposalPayload, req_id: 101 }));
      });

      socket.on('message', (raw) => {
        try {
          const data = JSON.parse(raw.toString());
          if (data.req_id === 101) {
            if (data.error) {
              fail(new Error(data.error.message || 'Deriv proposal rejected'));
              return;
            }
            const propId = data?.proposal?.id;
            if (!propId) {
              fail(new Error('Deriv did not return a valid proposal ID'));
              return;
            }
            proposalData = data.proposal;
            socket.send(JSON.stringify({ buy: propId, price: stake, req_id: 102 }));
            return;
          }
          if (data.req_id === 102) {
            if (data.error) {
              fail(new Error(data.error.message || 'Deriv contract purchase rejected'));
              return;
            }
            const contractId = data?.buy?.contract_id;
            if (options?.keepAliveForSettlement && contractId) {
              watchingSettlement = true;
              const settlementPromise = new Promise<any | null>((resSettle) => {
                resolveSettlement = resSettle;
              });
              settleTimer = setTimeout(
                () => finishSettlement(latestPoc),
                options.settlementTimeoutMs ?? 25000
              );
              socket.send(
                JSON.stringify({
                  proposal_open_contract: 1,
                  contract_id: Number(contractId),
                  subscribe: 1,
                  req_id: 103,
                })
              );
              succeed({ proposal: proposalData, buy: data.buy, settlementPromise });
            } else {
              succeed({ proposal: proposalData, buy: data.buy });
            }
            return;
          }
          if (watchingSettlement && data?.proposal_open_contract) {
            const poc = data.proposal_open_contract;
            latestPoc = poc;
            if (options?.onPocUpdate) options.onPocUpdate(poc);
            const isClosed =
              Boolean(poc.is_sold) ||
              poc.status === 'won' ||
              poc.status === 'lost' ||
              poc.status === 'sold' ||
              (Boolean(poc.is_expired) && (poc.profit !== undefined || poc.sell_price !== undefined));
            if (isClosed) {
              finishSettlement(poc);
            } else if (Boolean(poc.is_expired) && !sentSellExpired) {
              sentSellExpired = true;
              try {
                socket.send(JSON.stringify({ sell_expired: 1, req_id: 104 }));
                socket.send(
                  JSON.stringify({
                    proposal_open_contract: 1,
                    contract_id: Number(poc.contract_id),
                    req_id: 105,
                  })
                );
              } catch {
                // ignore
              }
            }
          }
        } catch (err) {
          if (watchingSettlement) {
            finishSettlement(latestPoc);
          } else {
            fail(err instanceof Error ? err : new Error('Invalid OTP trade response'));
          }
        }
      });

      socket.on('close', (code) => {
        if (watchingSettlement) {
          finishSettlement(latestPoc);
        } else {
          fail(new Error(`OTP trading socket closed (${code})`));
        }
      });

      socket.on('error', (err) => {
        if (watchingSettlement) {
          finishSettlement(latestPoc);
        } else {
          fail(err instanceof Error ? err : new Error('OTP WebSocket error'));
        }
      });
    });
  }

  public static async waitForContractSettlement(
    otpWsUrl: string,
    contractId: string | number,
    onUpdate?: (poc: any) => void,
    maxWaitMs = 20000
  ): Promise<any | null> {
    return new Promise((resolve) => {
      const socket = new WebSocket(otpWsUrl);
      let finished = false;
      let latestPoc: any = null;
      let sentSellExpired = false;

      const finish = (poc: any | null) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        try {
          if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
            socket.close();
          }
        } catch {
          // ignore
        }
        resolve(poc);
      };

      const timer = setTimeout(() => finish(latestPoc), maxWaitMs);

      socket.on('open', () => {
        socket.send(
          JSON.stringify({
            proposal_open_contract: 1,
            contract_id: Number(contractId),
            subscribe: 1,
            req_id: 103,
          })
        );
      });

      socket.on('message', (raw) => {
        try {
          const data = JSON.parse(raw.toString());
          if (data.error) {
            finish(latestPoc);
            return;
          }
          const poc = data?.proposal_open_contract;
          if (!poc) return;
          latestPoc = poc;
          if (onUpdate) onUpdate(poc);
          const settled =
            Boolean(poc.is_sold) ||
            poc.status === 'won' ||
            poc.status === 'lost' ||
            poc.status === 'sold' ||
            (Boolean(poc.is_expired) && (poc.profit !== undefined || poc.sell_price !== undefined));
          if (settled) {
            finish(poc);
          } else if (Boolean(poc.is_expired) && !sentSellExpired) {
            sentSellExpired = true;
            try {
              socket.send(JSON.stringify({ sell_expired: 1, req_id: 104 }));
              socket.send(
                JSON.stringify({
                  proposal_open_contract: 1,
                  contract_id: Number(contractId),
                  req_id: 105,
                })
              );
            } catch {
              // ignore
            }
          }
        } catch {
          // ignore malformed frame
        }
      });

      socket.on('close', () => finish(latestPoc));
      socket.on('error', () => finish(latestPoc));
    });
  }
}

export async function derivRestRequest<T = any>(
  path: string,
  token: string,
  options: { method?: string; body?: Record<string, unknown>; headers?: Record<string, string> } = {}
): Promise<T> {
  const url = `${config.derivApiBase}${path}`;
  const appId = getActiveDerivAppId();
  const resp = await fetch(url, {
    method: options.method || 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(appId ? { 'Deriv-App-ID': appId } : {}),
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(10000),
  });

  if (!resp.ok) {
    const text = await resp.text();
    let detail = text.slice(0, 240);
    try {
      const parsed = JSON.parse(text);
      detail = parsed?.errors?.[0]?.message || parsed?.error?.message || parsed?.message || detail;
    } catch {
      // keep raw snippet
    }
    throw new Error(`Deriv REST ${path} (${resp.status}): ${detail}`);
  }
  return (await resp.json()) as T;
}

export const derivWs = new DerivWebSocketClient();
