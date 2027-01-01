export interface Mt5InstrumentSpec {
  symbol: string;
  derivCode?: string;
  digits: number;
  contractSize: number;
  tickSize: number;
  pipSize: number;
  spreadPoints: number;
  minVolume: number;
  maxVolume: number;
  volumeStep: number;
  marginRate?: number | null;
  baseCurrency: string;
  quoteCurrency: string;
}

export type Mt5Side = 'buy' | 'sell';

export type Mt5OrderType =
  | 'market'
  | 'buy_limit'
  | 'sell_limit'
  | 'buy_stop'
  | 'sell_stop'
  | 'buy_stop_limit'
  | 'sell_stop_limit';

export interface Mt5QuoteLike {
  bid: number;
  ask: number;
}

export type FxRateLookup = (pair: string) => number | null | undefined;

export function roundToDigits(value: number, digits: number): number {
  const factor = Math.pow(10, Math.max(0, Math.min(8, Math.round(digits))));
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function roundVolume(volume: number, step = 0.001): number {
  const safeStep = step > 0 ? step : 0.001;
  const decimals = Math.max(0, (String(safeStep).split('.')[1] || '').length);
  const steps = Math.round(volume / safeStep);
  return Number((steps * safeStep).toFixed(Math.max(decimals, 6)));
}

export function getVolumeDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 2;
  const s = step.toString();
  if (s.includes('e-')) {
    return Number(s.split('e-')[1]) || 3;
  }
  const idx = s.indexOf('.');
  return idx === -1 ? 0 : Math.min(6, s.length - idx - 1);
}

export function formatVolume(volume: number, step = 0.01): string {
  const n = Number(volume);
  if (!Number.isFinite(n)) return '0';
  const dec = Math.max(getVolumeDecimals(step), n < 0.01 ? 3 : 2);
  return n.toFixed(Math.min(6, dec)).replace(/0+$/, (zeros) => (zeros.length > Math.max(2, getVolumeDecimals(step)) ? '' : zeros));
}

export function getFillPrice(side: Mt5Side, quote: Mt5QuoteLike): number {
  return side === 'buy' ? Number(quote.ask) : Number(quote.bid);
}

export function getExitPrice(side: Mt5Side, quote: Mt5QuoteLike): number {
  return side === 'buy' ? Number(quote.bid) : Number(quote.ask);
}

export function convertToAccountCurrency(
  amount: number,
  fromCurrency: string,
  accountCurrency: string,
  getFxBid?: FxRateLookup,
  fallbackPairPrice?: number
): number {
  const from = (fromCurrency || 'USD').toUpperCase();
  const to = (accountCurrency || 'USD').toUpperCase();
  if (from === to || !Number.isFinite(amount)) return amount;

  if (getFxBid) {
    const direct = getFxBid(`${from}${to}`);
    if (direct && Number.isFinite(direct) && direct > 0) return amount * direct;
    const inverse = getFxBid(`${to}${from}`);
    if (inverse && Number.isFinite(inverse) && inverse > 0) return amount / inverse;
  }

  // If quoting directly in USDJPY/USDCAD/USDCHF and converting to USD, divide by pair mark price
  if (fallbackPairPrice && Number.isFinite(fallbackPairPrice) && fallbackPairPrice > 0) {
    return amount / fallbackPairPrice;
  }
  return amount;
}

export function calculatePnl(params: {
  side: Mt5Side;
  openPrice: number;
  closePrice: number;
  volume: number;
  spec: Mt5InstrumentSpec;
  accountCurrency?: string;
  getFxBid?: FxRateLookup;
}): number {
  const { side, openPrice, closePrice, volume, spec, accountCurrency = 'USD', getFxBid } = params;
  const priceDiff = side === 'buy' ? closePrice - openPrice : openPrice - closePrice;
  const raw = priceDiff * Number(volume) * Number(spec.contractSize || 1);
  const quoteCcy = (spec.quoteCurrency || 'USD').toUpperCase();
  const needsFallback = quoteCcy !== accountCurrency.toUpperCase() && (spec.baseCurrency || '').toUpperCase() === accountCurrency.toUpperCase();
  const converted = convertToAccountCurrency(raw, quoteCcy, accountCurrency, getFxBid, needsFallback ? closePrice : undefined);
  return Math.round((converted + Number.EPSILON) * 100) / 100;
}

export function calculateRequiredMargin(params: {
  spec: Mt5InstrumentSpec;
  volume: number;
  price: number;
  leverage: number;
  accountCurrency?: string;
  getFxBid?: FxRateLookup;
}): number {
  const { spec, volume, price, leverage, accountCurrency = 'USD', getFxBid } = params;
  const safePrice = Number(price);
  const safeVol = Number(volume);
  if (!Number.isFinite(safePrice) || safePrice <= 0 || !Number.isFinite(safeVol) || safeVol <= 0) {
    return 0;
  }
  const notionalQuote = safeVol * Number(spec.contractSize || 1) * safePrice;
  const baseCcy = (spec.baseCurrency || '').toUpperCase();
  const quoteCcy = (spec.quoteCurrency || 'USD').toUpperCase();
  const acctCcy = accountCurrency.toUpperCase();

  let notionalAcct = notionalQuote;
  if (quoteCcy !== acctCcy) {
    const baseEqAcct = baseCcy === acctCcy;
    notionalAcct = convertToAccountCurrency(
      notionalQuote,
      quoteCcy,
      acctCcy,
      getFxBid,
      baseEqAcct ? safePrice : undefined
    );
  }

  const rate =
    spec.marginRate !== null && spec.marginRate !== undefined && Number(spec.marginRate) > 0
      ? Number(spec.marginRate)
      : 1 / Math.max(1, Number(leverage || 1000));

  const margin = notionalAcct * rate;
  return Math.round((margin + Number.EPSILON) * 100) / 100;
}

export function calculateAccountMetrics(params: {
  balance: number;
  credit?: number;
  positions: Array<{ profit: number; swap?: number; commission?: number; margin?: number }>;
  usedMargin?: number;
}): {
  balance: number;
  credit: number;
  floatingPnl: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevelPct: number;
} {
  const balance = Number(params.balance || 0);
  const credit = Number(params.credit || 0);
  const floatingPnl = Number(
    params.positions
      .reduce((sum, p) => sum + Number(p.profit || 0) + Number(p.swap || 0) + Number(p.commission || 0), 0)
      .toFixed(2)
  );
  const margin =
    params.usedMargin !== undefined
      ? Number(params.usedMargin.toFixed(2))
      : Number(params.positions.reduce((sum, p) => sum + Number(p.margin || 0), 0).toFixed(2));
  const equity = Number((balance + credit + floatingPnl).toFixed(2));
  const freeMargin = Number((equity - margin).toFixed(2));
  const marginLevelPct = margin > 0 ? Number(((equity / margin) * 100).toFixed(2)) : 0;
  return { balance, credit, floatingPnl, equity, margin, freeMargin, marginLevelPct };
}

/**
 * Splits an MT5 price string into prefix, emphasized core digits, and superscript pipettes:
 * - digits >= 4: last 2 digits superscript
 * - digits === 3: last 1 digit superscript
 * - digits <= 2: none superscript
 */
export function splitPipettePrice(
  price: number | undefined | null,
  digits = 2
): { prefix: string; main: string; sup: string } {
  const val = Number(price);
  if (!Number.isFinite(val)) return { prefix: '—', main: '', sup: '' };
  const safeDigits = Math.max(0, Math.min(8, Math.round(digits)));
  const str = val.toFixed(safeDigits);
  if (safeDigits >= 4) {
    return {
      prefix: str.slice(0, Math.max(0, str.length - 4)),
      main: str.slice(Math.max(0, str.length - 4), str.length - 2),
      sup: str.slice(-2),
    };
  }
  if (safeDigits === 3) {
    return {
      prefix: str.slice(0, Math.max(0, str.length - 3)),
      main: str.slice(Math.max(0, str.length - 3), str.length - 1),
      sup: str.slice(-1),
    };
  }
  return {
    prefix: str.slice(0, Math.max(0, str.length - 2)),
    main: str.slice(-2),
    sup: '',
  };
}

export function validateOrderVolume(volume: number, spec: Mt5InstrumentSpec): string | null {
  if (!Number.isFinite(volume) || volume <= 0) return 'Volume must be a positive number.';
  if (volume + 1e-9 < spec.minVolume) return `Minimum volume for ${spec.symbol} is ${spec.minVolume}.`;
  if (volume - 1e-9 > spec.maxVolume) return `Maximum volume for ${spec.symbol} is ${spec.maxVolume}.`;
  const ratio = (volume - spec.minVolume) / spec.volumeStep;
  if (Math.abs(ratio - Math.round(ratio)) > 1e-4) {
    return `Volume for ${spec.symbol} must increment in steps of ${spec.volumeStep}.`;
  }
  return null;
}
