import type { Mt5Candle, Mt5Instrument, Mt5Position, Mt5Quote, Mt5Timeframe } from './mt5-types';

// In-memory bearer fallback for environments where cross-subdomain cookies are restricted
let inMemoryMt5SessionToken: string | null = null;

export function setMt5SessionToken(token: string | null): void {
  inMemoryMt5SessionToken = token && token.trim() ? token.trim() : null;
}

export function getMt5SessionToken(): string | null {
  return inMemoryMt5SessionToken;
}

export class Mt5ApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function mt5ApiFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
    ...((init.headers as Record<string, string>) || {}),
  };
  if (init.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (inMemoryMt5SessionToken && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${inMemoryMt5SessionToken}`;
  }
  const resp = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
    cache: 'no-store',
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Mt5ApiError(
      resp.status,
      String(data?.error || data?.message || `Request failed (${resp.status})`),
      data?.code ? String(data.code) : undefined
    );
  }
  return data as T;
}

export const MT5_TIMEFRAMES: Array<{ tf: Mt5Timeframe; seconds: number; label: string }> = [
  { tf: 'M1', seconds: 60, label: 'M1' },
  { tf: 'M5', seconds: 300, label: 'M5' },
  { tf: 'M15', seconds: 900, label: 'M15' },
  { tf: 'M30', seconds: 1800, label: 'M30' },
  { tf: 'H1', seconds: 3600, label: 'H1' },
  { tf: 'H4', seconds: 14400, label: 'H4' },
  { tf: 'D1', seconds: 86400, label: 'D1' },
  { tf: 'W1', seconds: 604800, label: 'W1' },
  { tf: 'MN', seconds: 2592000, label: 'MN' },
];

export function getTimeframeSeconds(tf: Mt5Timeframe): number {
  return MT5_TIMEFRAMES.find((item) => item.tf === tf)?.seconds || 60;
}

export function getSymbolBadge(symbol: string, assetClass?: string): {
  letter: 'S' | 'B' | 'C' | 'V';
  bgClass: string;
  textClass: string;
} {
  const s = symbol.toUpperCase();
  if (s.startsWith('BOOM')) return { letter: 'B', bgClass: 'bg-[#10B981]/20 border-[#10B981]/50', textClass: 'text-[#34D399]' };
  if (s.startsWith('CRASH')) return { letter: 'C', bgClass: 'bg-[#EF4444]/20 border-[#EF4444]/50', textClass: 'text-[#F87171]' };
  if (s.startsWith('STP') || s.includes('STEP')) return { letter: 'S', bgClass: 'bg-[#F59E0B]/20 border-[#F59E0B]/50', textClass: 'text-[#FBBF24]' };
  if (s.startsWith('R_') || s.startsWith('1HZ')) return { letter: 'V', bgClass: 'bg-[#2962FF]/20 border-[#2962FF]/50', textClass: 'text-[#60A5FA]' };
  if ((assetClass || '').toLowerCase() === 'forex' || s.startsWith('FRX')) {
    return { letter: 'S', bgClass: 'bg-[#38BDF8]/20 border-[#38BDF8]/50', textClass: 'text-[#7DD3FC]' };
  }
  return { letter: 'V', bgClass: 'bg-[#64748B]/25 border-[#64748B]/50', textClass: 'text-[#CBD5E1]' };
}

export function splitMt5Price(price: number | undefined | null, digits = 2): {
  prefix: string;
  highlight: string;
  fractional: string;
} {
  const val = Number(price);
  if (!Number.isFinite(val)) {
    return { prefix: '—', highlight: '', fractional: '' };
  }
  const safeDigits = Math.max(0, Math.min(8, Math.round(digits)));
  const str = val.toFixed(safeDigits);
  if (safeDigits === 0) {
    return { prefix: str.slice(0, -2), highlight: str.slice(-2), fractional: '' };
  }
  if (safeDigits === 1) {
    const dot = str.indexOf('.');
    return {
      prefix: str.slice(0, Math.max(0, dot - 1)),
      highlight: str.slice(Math.max(0, dot - 1), dot + 1),
      fractional: str.slice(dot + 1),
    };
  }
  if (safeDigits === 2) {
    return { prefix: str.slice(0, -2), highlight: str.slice(-2), fractional: '' };
  }
  // Classic MT5 styling: last digit superscript, previous 2 digits emphasized
  return {
    prefix: str.slice(0, -3),
    highlight: str.slice(-3, -1),
    fractional: str.slice(-1),
  };
}

export function calculateSpreadPoints(quote: Mt5Quote | undefined, spec: Mt5Instrument | undefined): number {
  if (!quote || !spec) return 0;
  const diff = Number(quote.ask) - Number(quote.bid);
  if (!Number.isFinite(diff) || diff <= 0) return 0;
  const point = spec.digits > 0 ? Math.pow(10, -spec.digits) : 1;
  return Math.round(diff / point);
}

export function calculatePositionFloatingPnl(
  pos: Pick<Mt5Position, 'symbol' | 'side' | 'volume' | 'entryPrice' | 'swap' | 'commission'>,
  quote: Mt5Quote | undefined,
  spec: Mt5Instrument | undefined
): { markPrice: number; pnl: number } {
  const markPrice = quote
    ? pos.side === 'BUY'
      ? Number(quote.bid)
      : Number(quote.ask)
    : Number(pos.entryPrice);
  const priceDelta = pos.side === 'BUY' ? markPrice - pos.entryPrice : pos.entryPrice - markPrice;

  if (!spec) {
    const fallback = priceDelta * pos.volume;
    return { markPrice, pnl: Number(fallback.toFixed(2)) };
  }

  let gross = 0;
  if (spec.tickSize > 0 && spec.tickValue > 0) {
    const ticks = priceDelta / spec.tickSize;
    gross = ticks * spec.tickValue * pos.volume;
  } else {
    gross = priceDelta * spec.contractSize * pos.volume;
    if (spec.quoteCurrency && spec.quoteCurrency.toUpperCase() !== 'USD' && markPrice > 0) {
      gross = gross / markPrice;
    }
  }
  const net = gross + Number(pos.swap || 0) - Number(pos.commission || 0);
  return { markPrice, pnl: Number(net.toFixed(2)) };
}

export function formatMoney(val: number | null | undefined, digits = 2): string {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n)) return '0.00';
  return n.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatTimeHms(epochSec?: number): string {
  if (!epochSec || !Number.isFinite(epochSec)) return '--:--:--';
  const d = new Date(epochSec * 1000);
  return d.toISOString().slice(11, 19);
}

export function formatBarCountdown(tf: Mt5Timeframe, nowMs = Date.now()): string {
  const sec = getTimeframeSeconds(tf);
  const nowSec = Math.floor(nowMs / 1000);
  const rem = sec - (nowSec % sec);
  const h = Math.floor(rem / 3600);
  const m = Math.floor((rem % 3600) / 60);
  const s = rem % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function calcSMA(candles: Mt5Candle[], period: number): Array<{ time: number; value: number }> {
  const out: Array<{ time: number; value: number }> = [];
  if (period < 1 || candles.length < period) return out;
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += candles[i].close;
    if (i >= period) sum -= candles[i - period].close;
    if (i >= period - 1) out.push({ time: candles[i].time, value: sum / period });
  }
  return out;
}

export function calcEMA(candles: Mt5Candle[], period: number): Array<{ time: number; value: number }> {
  const out: Array<{ time: number; value: number }> = [];
  if (period < 1 || candles.length < period) return out;
  const k = 2 / (period + 1);
  let ema = candles.slice(0, period).reduce((acc, c) => acc + c.close, 0) / period;
  out.push({ time: candles[period - 1].time, value: ema });
  for (let i = period; i < candles.length; i++) {
    ema = candles[i].close * k + ema * (1 - k);
    out.push({ time: candles[i].time, value: ema });
  }
  return out;
}

export function calcBollinger(
  candles: Mt5Candle[],
  period: number,
  deviation = 2
): {
  upper: Array<{ time: number; value: number }>;
  middle: Array<{ time: number; value: number }>;
  lower: Array<{ time: number; value: number }>;
} {
  const upper: Array<{ time: number; value: number }> = [];
  const middle: Array<{ time: number; value: number }> = [];
  const lower: Array<{ time: number; value: number }> = [];
  if (period < 2 || candles.length < period) return { upper, middle, lower };

  for (let i = period - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += candles[j].close;
    const mean = sum / period;
    let varSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = candles[j].close - mean;
      varSum += diff * diff;
    }
    const std = Math.sqrt(varSum / period);
    const t = candles[i].time;
    middle.push({ time: t, value: mean });
    upper.push({ time: t, value: mean + deviation * std });
    lower.push({ time: t, value: mean - deviation * std });
  }
  return { upper, middle, lower };
}

export function calcRSI(candles: Mt5Candle[], period: number): Array<{ time: number; value: number }> {
  const out: Array<{ time: number; value: number }> = [];
  if (period < 2 || candles.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const ch = candles[i].close - candles[i - 1].close;
    if (ch >= 0) gainSum += ch;
    else lossSum -= ch;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  const rs0 = avgLoss === 0 ? 100 : avgGain / avgLoss;
  out.push({ time: candles[period].time, value: 100 - 100 / (1 + rs0) });

  for (let i = period + 1; i < candles.length; i++) {
    const ch = candles[i].close - candles[i - 1].close;
    const gain = ch > 0 ? ch : 0;
    const loss = ch < 0 ? -ch : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
    out.push({ time: candles[i].time, value: 100 - 100 / (1 + rs) });
  }
  return out;
}

export function getMainAppReturnUrl(): string {
  if (typeof window === 'undefined') return '/';
  const h = window.location.hostname.toLowerCase();
  if (h.startsWith('mt5.')) {
    return `${window.location.protocol}//app.${h.slice(4)}/`;
  }
  return '/';
}
