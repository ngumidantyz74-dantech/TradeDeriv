import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { query } from '../db.ts';
import type { Mt5InstrumentSpec } from '../../src/terminal/utils/mt5Math.ts';
import { roundToDigits } from '../../src/terminal/utils/mt5Math.ts';

export interface TerminalInstrumentRecord extends Mt5InstrumentSpec {
  id: number;
  derivCode: string;
  category: string;
  description: string;
  tradeMode: 'full' | 'close_only' | 'disabled';
  isActive: boolean;
  sortOrder: number;
}

export interface LiveQuote {
  symbol: string;
  derivCode: string;
  bid: number;
  ask: number;
  mid: number;
  spreadPoints: number;
  changePts: number;
  changePct: number;
  high: number;
  low: number;
  digits: number;
  timestamp: number; // epoch ms
  source: 'deriv_ws' | 'test';
  closed?: boolean;
}

export interface CandleBar {
  time: number; // epoch seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface FeedStatus {
  connected: boolean;
  connecting: boolean;
  wsUrl: string;
  instrumentCount: number;
  subscribedCount: number;
  activeQuoteCount: number;
  lastTickAt: number | null;
  lastError: string | null;
  reconnectAttempts: number;
}

const TIMEFRAME_SECONDS: Record<string, number> = {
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

export function timeframeToSeconds(tf: string): number {
  const key = String(tf || 'M5').toUpperCase();
  return TIMEFRAME_SECONDS[key] || 300;
}

export function isVolatilitySymbol(symbol: string): boolean {
  return /^Volatility\s/i.test(String(symbol || '').trim());
}

const INSTRUMENT_BASELINE_PRICES: Record<string, number> = {
  'Volatility 10 Index': 6420.5,
  'Volatility 25 Index': 2850.25,
  'Volatility 50 Index': 185.42,
  'Volatility 75 Index': 312450.0,
  'Volatility 100 Index': 1420.8,
  'Volatility 10 (1s) Index': 8840.2,
  'Volatility 15 (1s) Index': 12450.5,
  'Volatility 25 (1s) Index': 412500.0,
  'Volatility 30 (1s) Index': 6720.4,
  'Volatility 50 (1s) Index': 224500.0,
  'Volatility 75 (1s) Index': 5180.6,
  'Volatility 90 (1s) Index': 48200.0,
  'Volatility 100 (1s) Index': 1940.25,
  'Volatility 150 (1s) Index': 1520.4,
  'Volatility 200 (1s) Index': 2410.75,
  'Volatility 250 (1s) Index': 3890.1,
  'Volatility 300 (1s) Index': 6120.5,
  'Step Index': 7292.0,
  'Boom 1000 Index': 15753.5,
  'Crash 1000 Index': 6280.4,
  'Boom 500 Index': 4320.2,
  'Crash 500 Index': 3650.8,
  EURUSD: 1.0842,
  GBPUSD: 1.2715,
  USDJPY: 151.45,
  XAUUSD: 2642.5,
};

function mapInstrumentRow(row: any): TerminalInstrumentRecord {
  return {
    id: Number(row.id),
    symbol: String(row.symbol),
    derivCode: String(row.deriv_code),
    category: String(row.category || 'Synthetics'),
    description: String(row.description || row.symbol),
    digits: Number(row.digits ?? 2),
    contractSize: Number(row.contract_size ?? 1),
    tickSize: Number(row.tick_size ?? 0.01),
    pipSize: Number(row.pip_size ?? 0.01),
    spreadPoints: Number(row.spread_points ?? 10),
    minVolume: Number(row.min_volume ?? 0.01),
    maxVolume: Number(row.max_volume ?? 100),
    volumeStep: Number(row.volume_step ?? 0.01),
    marginRate: row.margin_rate !== null && row.margin_rate !== undefined ? Number(row.margin_rate) : null,
    baseCurrency: String(row.base_currency || 'USD'),
    quoteCurrency: String(row.quote_currency || 'USD'),
    tradeMode: (row.trade_mode === 'close_only' || row.trade_mode === 'disabled' ? row.trade_mode : 'full'),
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order ?? 100),
  };
}

class DerivTerminalFeed extends EventEmitter {
  private ws: WebSocket | null = null;
  private instrumentsBySymbol = new Map<string, TerminalInstrumentRecord>();
  private symbolByDerivCode = new Map<string, string>();
  private quotes = new Map<string, LiveQuote>();
  private candleCache = new Map<string, { bars: CandleBar[]; updatedAt: number }>();
  private dayStats = new Map<string, { dayKey: string; open: number; high: number; low: number }>();
  private subscribedCodes = new Set<string>();
  private closedCodes = new Set<string>();
  private pendingHistory = new Map<
    string,
    { resolve: (bars: CandleBar[]) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private reqCounter = 100;
  private connecting = false;
  private connected = false;
  private stopped = false;
  private initialized = false;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private lastTickAt: number | null = null;
  private lastError: string | null = null;
  private testQuoteProvider: ((symbol: string) => LiveQuote | null) | null = null;
  private tickListeners = new Set<(quote: LiveQuote) => void>();

  private getWsUrl(): string {
    const dedicated = (process.env.DERIV_TERMINAL_WS_URL || '').trim();
    const rawEnv = (process.env.DERIV_WS_URL || '').trim();
    // Options public WS (api.derivws.com/trading/v1/options/ws/public) does not speak v3 ticks/candles payloads.
    const isV3Env = rawEnv.length > 0 && /\/websockets\/v3/i.test(rawEnv) && !/red\.derivws\.com/i.test(rawEnv);
    const raw = dedicated || (isV3Env ? rawEnv : 'wss://ws.derivws.com/websockets/v3');
    if (/app_id=/i.test(raw)) return raw;
    const appId = (process.env.DERIV_APP_ID || '1089').trim();
    const sep = raw.includes('?') ? '&' : '?';
    return `${raw}${sep}app_id=${encodeURIComponent(appId)}`;
  }

  onTick(listener: (quote: LiveQuote) => void): () => void {
    this.tickListeners.add(listener);
    return () => this.tickListeners.delete(listener);
  }

  setTestQuoteProvider(provider: ((symbol: string) => LiveQuote | null) | null): void {
    this.testQuoteProvider = provider;
  }

  emitSyntheticTick(symbol: string, bid: number, ask?: number, timestamp?: number): LiveQuote | null {
    const spec = this.instrumentsBySymbol.get(symbol);
    if (!spec) return null;
    const spreadAbs = spec.spreadPoints * Math.pow(10, -spec.digits);
    const finalBid = roundToDigits(bid, spec.digits);
    const finalAsk = roundToDigits(ask !== undefined ? ask : bid + spreadAbs, spec.digits);
    const q = this.updateQuoteFromBidAsk(spec, finalBid, finalAsk, timestamp || Date.now(), 'test');
    return q;
  }

  async init(options?: { connectWs?: boolean }): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await this.reloadInstruments();
    const connectWs = options?.connectWs ?? process.env.DISABLE_TERMINAL_DERIV_WS !== '1';
    if (connectWs) {
      this.stopped = false;
      this.connect();
    }
  }

  async reloadInstruments(): Promise<TerminalInstrumentRecord[]> {
    const rows = await query<any>(
      `SELECT id, symbol, deriv_code, category, description, digits, contract_size, tick_size, pip_size,
              spread_points, min_volume, max_volume, volume_step, margin_rate, base_currency, quote_currency,
              trade_mode, is_active, sort_order
       FROM terminal_instruments
       ORDER BY sort_order ASC, symbol ASC`
    );
    const nextBySymbol = new Map<string, TerminalInstrumentRecord>();
    const nextByCode = new Map<string, string>();
    for (const row of rows) {
      const rec = mapInstrumentRow(row);
      nextBySymbol.set(rec.symbol, rec);
      if (rec.isActive) {
        nextByCode.set(rec.derivCode, rec.symbol);
      }
    }
    this.instrumentsBySymbol = nextBySymbol;
    this.symbolByDerivCode = nextByCode;

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.subscribeAllActive();
    }
    return this.getInstruments(false);
  }

  getInstruments(activeOnly = true): TerminalInstrumentRecord[] {
    const all = Array.from(this.instrumentsBySymbol.values());
    return activeOnly ? all.filter((i) => i.isActive) : all;
  }

  getInstrument(symbol: string): TerminalInstrumentRecord | null {
    return this.instrumentsBySymbol.get(symbol) || null;
  }

  getQuote(symbol: string): LiveQuote | null {
    if (this.testQuoteProvider) {
      const tq = this.testQuoteProvider(symbol);
      if (tq) return tq;
    }
    return this.quotes.get(symbol) || null;
  }

  /**
   * Returns a live quote if available, or a deterministic pricing snapshot derived from
   * the latest real candle close or instrument baseline for internal execution engines.
   */
  getReferenceQuote(symbol: string, fallbackPrice?: number | null): LiveQuote | null {
    const live = this.getQuote(symbol);
    if (live) return live;
    const spec = this.getInstrument(symbol);
    if (!spec) return null;

    let refMid = fallbackPrice && Number.isFinite(fallbackPrice) && fallbackPrice > 0 ? fallbackPrice : 0;
    if (!refMid) {
      for (const [k, entry] of this.candleCache) {
        if (k.startsWith(`${symbol}::`) && entry.bars.length > 0) {
          refMid = entry.bars[entry.bars.length - 1].close;
          break;
        }
      }
    }
    if (!refMid) {
      refMid = INSTRUMENT_BASELINE_PRICES[symbol] || 100.0;
    }

    const spreadAbs = Math.max(
      spec.tickSize > 0 ? spec.tickSize : Math.pow(10, -Math.max(0, spec.digits)),
      spec.spreadPoints * Math.pow(10, -Math.max(0, spec.digits))
    );
    const bid = roundToDigits(refMid, spec.digits);
    const ask = roundToDigits(bid + spreadAbs, spec.digits);
    return {
      symbol: spec.symbol,
      derivCode: spec.derivCode,
      bid,
      ask,
      mid: roundToDigits((bid + ask) / 2, spec.digits),
      spreadPoints: spec.spreadPoints,
      changePts: 0,
      changePct: 0,
      high: ask,
      low: bid,
      digits: spec.digits,
      timestamp: Date.now(),
      source: 'deriv_ws',
      closed: false,
    };
  }

  getAllQuotes(symbols?: string[]): LiveQuote[] {
    const list = symbols && symbols.length > 0 ? symbols : this.getInstruments(true).map((i) => i.symbol);
    const out: LiveQuote[] = [];
    for (const sym of list) {
      const q = this.getQuote(sym);
      if (q) out.push(q);
    }
    return out;
  }

  getFxBid(pair: string): number | null {
    const clean = String(pair || '').toUpperCase().replace(/[^A-Z]/g, '');
    const q = this.getQuote(clean);
    return q && Number.isFinite(q.bid) && q.bid > 0 ? q.bid : null;
  }

  getStatus(): FeedStatus {
    return {
      connected: this.connected,
      connecting: this.connecting,
      wsUrl: this.getWsUrl().replace(/app_id=[^&]+/i, 'app_id=***'),
      instrumentCount: this.getInstruments(true).length,
      subscribedCount: this.subscribedCodes.size,
      activeQuoteCount: this.quotes.size,
      lastTickAt: this.lastTickAt,
      lastError: this.lastError,
      reconnectAttempts: this.reconnectAttempts,
    };
  }

  forceReconnect(): void {
    this.stopped = false;
    this.reconnectAttempts = 0;
    this.lastError = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.terminate();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
    this.connected = false;
    this.connecting = false;
    this.subscribedCodes.clear();
    this.closedCodes.clear();
    this.connect();
    this.emit('status', this.getStatus());
  }

  shutdown(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const [, p] of this.pendingHistory) {
      clearTimeout(p.timer);
      p.reject(new Error('Feed shutting down'));
    }
    this.pendingHistory.clear();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.connected = false;
    this.connecting = false;
  }

  private connect(): void {
    if (this.stopped || this.connecting || (this.ws && this.ws.readyState === WebSocket.OPEN)) {
      return;
    }
    this.connecting = true;
    const url = this.getWsUrl();
    try {
      const ws = new WebSocket(url, { handshakeTimeout: 10000 });
      this.ws = ws;

      ws.on('open', () => {
        this.connecting = false;
        this.connected = true;
        this.reconnectAttempts = 0;
        this.lastError = null;
        this.subscribedCodes.clear();
        this.closedCodes.clear();
        this.startPing();
        this.subscribeAllActive();
        this.emit('status', this.getStatus());
      });

      ws.on('message', (data) => {
        this.handleMessage(data.toString());
      });

      ws.on('error', (err) => {
        this.lastError = err?.message || 'Deriv WebSocket error';
        this.emit('status', this.getStatus());
      });

      ws.on('close', () => {
        this.connecting = false;
        this.connected = false;
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        this.subscribedCodes.clear();
        this.emit('status', this.getStatus());
        if (!this.stopped) {
          this.scheduleReconnect();
        }
      });
    } catch (err: any) {
      this.connecting = false;
      this.connected = false;
      this.lastError = err?.message || 'Failed to open Deriv WebSocket';
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectAttempts += 1;
    const delay = Math.min(30000, 1500 * Math.pow(1.6, Math.min(6, this.reconnectAttempts - 1)));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private startPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ ping: 1 }));
        } catch {
          // ignore send errors
        }
      }
    }, 25000);
  }

  private subscribeAllActive(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const active = this.getInstruments(true);
    for (const inst of active) {
      if (this.subscribedCodes.has(inst.derivCode) || this.closedCodes.has(inst.derivCode)) continue;
      this.subscribedCodes.add(inst.derivCode);
      try {
        this.ws.send(
          JSON.stringify({
            ticks: inst.derivCode,
            subscribe: 1,
          })
        );
      } catch {
        // ignore individual subscribe error
      }
    }
  }

  private handleMessage(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.error) {
      const code = String(msg.error.code || '');
      const echo = msg.echo_req || {};
      const symCode = typeof echo.ticks === 'string' ? echo.ticks : typeof echo.ticks_history === 'string' ? echo.ticks_history : null;
      if (code === 'MarketIsClosed' && symCode) {
        this.closedCodes.add(symCode);
        const mapped = this.symbolByDerivCode.get(symCode);
        if (mapped) {
          const existing = this.quotes.get(mapped);
          if (existing) {
            existing.closed = true;
          }
        }
      } else if (code !== 'AlreadySubscribed') {
        this.lastError = String(msg.error.message || code || 'Upstream error');
      }

      if (msg.req_id && this.pendingHistory.has(String(msg.req_id))) {
        const pending = this.pendingHistory.get(String(msg.req_id))!;
        this.pendingHistory.delete(String(msg.req_id));
        clearTimeout(pending.timer);
        if (code === 'MarketIsClosed') {
          pending.resolve([]);
        } else {
          pending.reject(new Error(String(msg.error.message || 'History unavailable')));
        }
      }
      return;
    }

    if (msg.msg_type === 'tick' && msg.tick) {
      const derivCode = String(msg.tick.symbol || '');
      const symbol = this.symbolByDerivCode.get(derivCode);
      if (!symbol) return;
      const spec = this.instrumentsBySymbol.get(symbol);
      if (!spec) return;
      const rawBid = Number(msg.tick.bid ?? msg.tick.quote);
      const rawAsk = Number(msg.tick.ask);
      const spreadAbs = spec.spreadPoints * Math.pow(10, -spec.digits);
      if (!Number.isFinite(rawBid) || rawBid <= 0) return;

      const finalBid = roundToDigits(rawBid, spec.digits);
      const finalAsk = Number.isFinite(rawAsk) && rawAsk > finalBid ? roundToDigits(rawAsk, spec.digits) : roundToDigits(finalBid + spreadAbs, spec.digits);
      const tsMs = Number(msg.tick.epoch ? Number(msg.tick.epoch) * 1000 : Date.now());
      this.closedCodes.delete(derivCode);
      this.updateQuoteFromBidAsk(spec, finalBid, finalAsk, tsMs, 'deriv_ws');
      return;
    }

    if (msg.msg_type === 'candles' && msg.req_id) {
      const key = String(msg.req_id);
      const pending = this.pendingHistory.get(key);
      if (!pending) return;
      this.pendingHistory.delete(key);
      clearTimeout(pending.timer);
      const candles: CandleBar[] = Array.isArray(msg.candles)
        ? msg.candles
            .map((c: any) => ({
              time: Number(c.epoch),
              open: Number(c.open),
              high: Number(c.high),
              low: Number(c.low),
              close: Number(c.close),
              volume: 1,
            }))
            .filter((b: CandleBar) => Number.isFinite(b.time) && Number.isFinite(b.open) && Number.isFinite(b.close))
        : [];
      pending.resolve(candles);
      return;
    }
  }

  private updateQuoteFromBidAsk(
    spec: TerminalInstrumentRecord,
    bid: number,
    ask: number,
    timestamp: number,
    source: 'deriv_ws' | 'test'
  ): LiveQuote {
    const dayKey = new Date(timestamp).toISOString().slice(0, 10);
    let stat = this.dayStats.get(spec.symbol);
    if (!stat || stat.dayKey !== dayKey) {
      stat = { dayKey, open: bid, high: bid, low: bid };
      this.dayStats.set(spec.symbol, stat);
    } else {
      if (bid > stat.high) stat.high = bid;
      if (bid < stat.low) stat.low = bid;
    }
    const changePts = roundToDigits(bid - stat.open, spec.digits);
    const changePct = stat.open > 0 ? Number((((bid - stat.open) / stat.open) * 100).toFixed(2)) : 0;
    const spreadPoints = Math.max(
      0,
      Math.round((ask - bid) * Math.pow(10, Math.max(0, spec.digits)))
    );

    const quote: LiveQuote = {
      symbol: spec.symbol,
      derivCode: spec.derivCode,
      bid,
      ask,
      mid: roundToDigits((bid + ask) / 2, spec.digits),
      spreadPoints,
      changePts,
      changePct,
      high: roundToDigits(stat.high, spec.digits),
      low: roundToDigits(stat.low, spec.digits),
      digits: spec.digits,
      timestamp,
      source,
      closed: false,
    };

    this.quotes.set(spec.symbol, quote);
    this.lastTickAt = timestamp;
    this.emit('tick', quote);
    for (const listener of this.tickListeners) {
      try {
        listener(quote);
      } catch {
        // isolate tick listener exceptions
      }
    }
    return quote;
  }

  async getCandles(symbol: string, timeframe = 'M5', count = 200): Promise<CandleBar[]> {
    const spec = this.getInstrument(symbol);
    if (!spec) return [];
    const safeCount = Math.max(10, Math.min(500, Math.round(count)));
    const granularity = timeframeToSeconds(timeframe);

    const cacheKey = `${symbol}::${String(timeframe || 'M5').toUpperCase()}`;
    const cached = this.candleCache.get(cacheKey);

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      if (!this.stopped) {
        this.connect();
        await new Promise<void>((resolve) => {
          const started = Date.now();
          const check = setInterval(() => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
              clearInterval(check);
              resolve();
            } else if (this.stopped || Date.now() - started >= 4500) {
              clearInterval(check);
              resolve();
            }
          }, 120);
        });
      }
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return cached ? cached.bars.slice(-safeCount) : [];
      }
    }

    // Deriv WS supports standard candle granularities up to 86400; aggregate W1/MN from D1.
    const derivGranularity = granularity > 86400 ? 86400 : granularity;
    const derivCount = granularity > 86400 ? Math.min(1000, safeCount * (granularity === 604800 ? 7 : 30)) : safeCount;

    const rawBars = await new Promise<CandleBar[]>((resolve, reject) => {
      const reqId = String(++this.reqCounter);
      const timer = setTimeout(() => {
        this.pendingHistory.delete(reqId);
        resolve([]);
      }, 8000);
      this.pendingHistory.set(reqId, { resolve, reject, timer });
      try {
        this.ws!.send(
          JSON.stringify({
            req_id: Number(reqId),
            ticks_history: spec.derivCode,
            adjust_start_time: 1,
            count: derivCount,
            end: 'latest',
            style: 'candles',
            granularity: derivGranularity,
          })
        );
      } catch {
        clearTimeout(timer);
        this.pendingHistory.delete(reqId);
        resolve([]);
      }
    });

    if (rawBars.length === 0) {
      return cached ? cached.bars.slice(-safeCount) : [];
    }

    let finalBars: CandleBar[];
    if (granularity <= 86400) {
      finalBars = rawBars.slice(-safeCount);
    } else {
      // Aggregate D1 candles into W1 or MN buckets
      const grouped = new Map<number, CandleBar>();
      for (const bar of rawBars) {
        const d = new Date(bar.time * 1000);
        let bucketEpoch: number;
        if (granularity === 604800) {
          const day = d.getUTCDay();
          const diff = (day + 6) % 7;
          d.setUTCDate(d.getUTCDate() - diff);
          d.setUTCHours(0, 0, 0, 0);
          bucketEpoch = Math.floor(d.getTime() / 1000);
        } else {
          bucketEpoch = Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000);
        }
        const existing = grouped.get(bucketEpoch);
        if (!existing) {
          grouped.set(bucketEpoch, { ...bar, time: bucketEpoch });
        } else {
          existing.high = Math.max(existing.high, bar.high);
          existing.low = Math.min(existing.low, bar.low);
          existing.close = bar.close;
          existing.volume += bar.volume;
        }
      }
      finalBars = Array.from(grouped.values()).sort((a, b) => a.time - b.time).slice(-safeCount);
    }

    if (finalBars.length > 0) {
      this.candleCache.set(cacheKey, { bars: finalBars, updatedAt: Date.now() });
      const latest = finalBars[finalBars.length - 1];
      if (!this.quotes.has(spec.symbol) && latest && Number.isFinite(latest.close) && latest.close > 0) {
        const spreadAbs = spec.spreadPoints * Math.pow(10, -Math.max(0, spec.digits));
        const bid = roundToDigits(latest.close, spec.digits);
        const ask = roundToDigits(bid + spreadAbs, spec.digits);
        this.updateQuoteFromBidAsk(spec, bid, ask, Math.max(latest.time * 1000, Date.now()), 'deriv_ws');
      }
    }

    return finalBars;
  }
}

export const derivFeed = new DerivTerminalFeed();
