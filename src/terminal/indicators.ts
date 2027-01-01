import type { TerminalCandle } from './types';

export function computeSMA(closes: number[], period: number): Array<number | null> {
  const p = Math.max(1, Math.round(period));
  const out: Array<number | null> = new Array(closes.length).fill(null);
  let sum = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i];
    if (i >= p) sum -= closes[i - p];
    if (i >= p - 1) out[i] = sum / p;
  }
  return out;
}

export function computeEMA(closes: number[], period: number): Array<number | null> {
  const p = Math.max(1, Math.round(period));
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length < p) return out;
  const k = 2 / (p + 1);
  let seed = 0;
  for (let i = 0; i < p; i++) seed += closes[i];
  let prev = seed / p;
  out[p - 1] = prev;
  for (let i = p; i < closes.length; i++) {
    prev = closes[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function computeBollingerBands(
  closes: number[],
  period = 20,
  stdDevMult = 2
): { upper: Array<number | null>; middle: Array<number | null>; lower: Array<number | null> } {
  const p = Math.max(2, Math.round(period));
  const middle = computeSMA(closes, p);
  const upper: Array<number | null> = new Array(closes.length).fill(null);
  const lower: Array<number | null> = new Array(closes.length).fill(null);
  for (let i = p - 1; i < closes.length; i++) {
    const mean = middle[i];
    if (mean === null) continue;
    let sqSum = 0;
    for (let j = i - p + 1; j <= i; j++) {
      const d = closes[j] - mean;
      sqSum += d * d;
    }
    const sd = Math.sqrt(sqSum / p);
    upper[i] = mean + stdDevMult * sd;
    lower[i] = mean - stdDevMult * sd;
  }
  return { upper, middle, lower };
}

/**
 * Wilder RSI indicator.
 * Flat market (avgGain === 0 && avgLoss === 0) strictly returns 50 (never 100).
 */
export function computeRSI(closes: number[], period = 14): Array<number | null> {
  const p = Math.max(1, Math.round(period));
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= p) return out;

  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= p; i++) {
    const delta = closes[i] - closes[i - 1];
    if (delta > 0) gains += delta;
    else losses -= delta;
  }

  let avgGain = gains / p;
  let avgLoss = losses / p;

  const toRsi = (ag: number, al: number): number => {
    if (ag === 0 && al === 0) return 50;
    if (al === 0) return 100;
    if (ag === 0) return 0;
    const rs = ag / al;
    return 100 - 100 / (1 + rs);
  };

  out[p] = toRsi(avgGain, avgLoss);

  for (let i = p + 1; i < closes.length; i++) {
    const delta = closes[i] - closes[i - 1];
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (p - 1) + gain) / p;
    avgLoss = (avgLoss * (p - 1) + loss) / p;
    out[i] = toRsi(avgGain, avgLoss);
  }
  return out;
}

export function computeMACD(
  closes: number[],
  fast = 12,
  slow = 26,
  signal = 9
): {
  macd: Array<number | null>;
  signal: Array<number | null>;
  histogram: Array<number | null>;
} {
  const emaFast = computeEMA(closes, fast);
  const emaSlow = computeEMA(closes, slow);
  const macd: Array<number | null> = closes.map((_, i) =>
    emaFast[i] !== null && emaSlow[i] !== null ? (emaFast[i] as number) - (emaSlow[i] as number) : null
  );
  const validIndices: number[] = [];
  const validValues: number[] = [];
  macd.forEach((v, i) => {
    if (v !== null) {
      validIndices.push(i);
      validValues.push(v);
    }
  });
  const sigRaw = computeEMA(validValues, signal);
  const signalArr: Array<number | null> = new Array(closes.length).fill(null);
  const histogram: Array<number | null> = new Array(closes.length).fill(null);
  validIndices.forEach((idx, k) => {
    const s = sigRaw[k];
    signalArr[idx] = s;
    const m = macd[idx];
    if (m !== null && s !== null) {
      histogram[idx] = m - s;
    }
  });
  return { macd, signal: signalArr, histogram };
}

export function getCandleCloses(candles: TerminalCandle[]): number[] {
  return candles.map((c) => c.close);
}
