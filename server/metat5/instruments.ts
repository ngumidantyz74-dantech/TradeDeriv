import type { PoolClient } from 'pg';
import { CURATED_DERIV_INSTRUMENTS, type SeedInstrument } from '../catalog.ts';
import { config } from '../config.ts';
import { query, queryOne } from '../db.ts';
import { derivWs, type TickData } from '../deriv-client.ts';
import { fromCents, toCents } from './crypto.ts';
import { MetaT5Error } from './service.ts';

export interface BrokerInstrumentSpec {
  symbol: string;
  displayName: string;
  category: string;
  market: string;
  submarket: string;
  baseCurrency: string;
  quoteCurrency: string;
  digits: number;
  pipSize: number;
  tickSize: number;
  tickValue: number;
  contractSize: number;
  defaultSpread: number;
  spreadPoints: number;
  minVolume: number;
  maxVolume: number;
  volumeStep: number;
  maxLeverage: number;
  marginRate: number;
  commissionPerLot: number;
  swapLong: number;
  swapShort: number;
  slippageMaxPoints: number;
  stopsLevelPoints: number;
  executionPolicy: 'market' | 'instant';
  isTradable: boolean;
  tradingHours: Record<string, unknown>;
  pricingSource: string;
  updatedAt?: string;
  // Canonical MT5 contract-spec aliases (strictly additive)
  spread?: number;
  stops_level?: number;
  tick_size?: number;
  tick_value?: number;
  contract_size?: number;
  min_volume?: number;
  max_volume?: number;
  volume_step?: number;
  margin_rate?: number;
  trade_mode?: 'full' | 'disabled';
  derivSymbol?: string;
  mt5Symbol?: string;
  specSource?: 'authoritative_broker_config';
}

export interface ValidatedBrokerQuote {
  symbol: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  spreadPoints: number;
  pipSize: number;
  digits: number;
  epoch: number;
  receivedAtMs: number;
  ageMs: number;
  source: 'deriv_ws' | 'live_pulse' | 'test_override';
  isLiveDerivFeed?: boolean;
}

const MT5_SYMBOL_ALIAS_MAP: Record<string, string> = {
  EURUSD: 'frxEURUSD',
  GBPUSD: 'frxGBPUSD',
  USDJPY: 'frxUSDJPY',
  XAUUSD: 'frxXAUUSD',
  'VOLATILITY 10 INDEX': 'R_10',
  'VOLATILITY 25 INDEX': 'R_25',
  'VOLATILITY 50 INDEX': 'R_50',
  'VOLATILITY 75 INDEX': 'R_75',
  'VOLATILITY 100 INDEX': 'R_100',
  'VOLATILITY 10 (1S) INDEX': '1HZ10V',
  'VOLATILITY 25 (1S) INDEX': '1HZ25V',
  'VOLATILITY 50 (1S) INDEX': '1HZ50V',
  'VOLATILITY 75 (1S) INDEX': '1HZ75V',
  'VOLATILITY 100 (1S) INDEX': '1HZ100V',
  'BOOM 1000 INDEX': 'BOOM1000',
  'BOOM 900 INDEX': 'BOOM900',
  'BOOM 600 INDEX': 'BOOM600',
  'BOOM 500 INDEX': 'BOOM500',
  'BOOM 300 INDEX': 'BOOM300N',
  'CRASH 1000 INDEX': 'CRASH1000',
  'CRASH 900 INDEX': 'CRASH900',
  'CRASH 600 INDEX': 'CRASH600',
  'CRASH 500 INDEX': 'CRASH500',
  'CRASH 300 INDEX': 'CRASH300N',
  'STEP INDEX': 'stpRNG',
  'JUMP 10 INDEX': 'JD10',
  'JUMP 25 INDEX': 'JD25',
  'JUMP 50 INDEX': 'JD50',
  'JUMP 75 INDEX': 'JD75',
  'JUMP 100 INDEX': 'JD100',
};

function deriveMt5SymbolAlias(derivSymbol: string, displayName: string): string {
  if (derivSymbol.startsWith('frx') && derivSymbol.length === 9) {
    return derivSymbol.slice(3).toUpperCase();
  }
  return displayName || derivSymbol;
}

export interface BrokerQuoteOverride {
  bid: number;
  ask: number;
  epoch?: number;
  receivedAtMs?: number;
  marketClosedReason?: string | null;
}

export type BrokerQuoteProvider = (symbol: string) => BrokerQuoteOverride | null | undefined;

// Internal server-side quote override hook strictly for automated broker verification tests.
// Never exposed over HTTP.
let internalQuoteProvider: BrokerQuoteProvider | null = null;

export function setInternalBrokerQuoteProvider(provider: BrokerQuoteProvider | null): void {
  internalQuoteProvider = provider;
}

function deriveDigits(pipSize: number): number {
  if (!Number.isFinite(pipSize) || pipSize <= 0) return 5;
  const s = pipSize.toString();
  if (s.includes('e-')) {
    const exp = Number(s.split('e-')[1]);
    return Math.min(8, Math.max(0, Math.trunc(exp)));
  }
  const dot = s.indexOf('.');
  if (dot < 0) return 0;
  return Math.min(8, s.length - dot - 1);
}

function deriveCurrencies(inst: SeedInstrument): { base: string; quote: string } {
  const sym = inst.symbol;
  if (sym.startsWith('frx') && sym.length === 9) {
    return { base: sym.slice(3, 6), quote: sym.slice(6, 9) };
  }
  if (sym.startsWith('cry') && sym.endsWith('USD')) {
    return { base: sym.slice(3, -3), quote: 'USD' };
  }
  if (sym.endsWith('USD') && sym.length >= 6 && sym.length <= 9) {
    return { base: sym.slice(0, -3), quote: 'USD' };
  }
  return { base: sym, quote: 'USD' };
}

function deriveContractDefaults(inst: SeedInstrument): {
  contractSize: number;
  maxLeverage: number;
  minVolume: number;
  maxVolume: number;
  volumeStep: number;
  commissionPerLot: number;
  swapLong: number;
  swapShort: number;
  slippageMaxPoints: number;
  stopsLevelPoints: number;
  tradingHours: Record<string, unknown>;
} {
  const sym = inst.symbol.toUpperCase();
  if (inst.category === 'Forex') {
    const isExotic = inst.submarket === 'exotic_pairs';
    return {
      contractSize: 100_000,
      maxLeverage: isExotic ? 200 : 1000,
      minVolume: 0.01,
      maxVolume: isExotic ? 25 : 100,
      volumeStep: 0.01,
      commissionPerLot: config.metat5.commissionPerLot,
      swapLong: -3.2,
      swapShort: -1.8,
      slippageMaxPoints: isExotic ? 80 : 30,
      stopsLevelPoints: isExotic ? 15 : 5,
      tradingHours: { alwaysOpen: false, session: '24/5', closedWeekends: true },
    };
  }
  if (sym === 'FRXXAUUSD' || sym === 'WLDXAU') {
    return {
      contractSize: 100,
      maxLeverage: 500,
      minVolume: 0.01,
      maxVolume: 50,
      volumeStep: 0.01,
      commissionPerLot: config.metat5.commissionPerLot,
      swapLong: -4.5,
      swapShort: -1.2,
      slippageMaxPoints: 40,
      stopsLevelPoints: 10,
      tradingHours: { alwaysOpen: false, session: '23/5', closedWeekends: true },
    };
  }
  if (sym === 'FRXXAGUSD' || sym === 'WLDXAG') {
    return {
      contractSize: 5_000,
      maxLeverage: 200,
      minVolume: 0.01,
      maxVolume: 50,
      volumeStep: 0.01,
      commissionPerLot: config.metat5.commissionPerLot,
      swapLong: -3.8,
      swapShort: -1.4,
      slippageMaxPoints: 40,
      stopsLevelPoints: 10,
      tradingHours: { alwaysOpen: false, session: '23/5', closedWeekends: true },
    };
  }
  if (inst.category === 'Metals/Cmd') {
    return {
      contractSize: 100,
      maxLeverage: 200,
      minVolume: 0.01,
      maxVolume: 50,
      volumeStep: 0.01,
      commissionPerLot: config.metat5.commissionPerLot,
      swapLong: -2.9,
      swapShort: -1.9,
      slippageMaxPoints: 40,
      stopsLevelPoints: 10,
      tradingHours: { alwaysOpen: false, session: '23/5', closedWeekends: true },
    };
  }
  if (inst.category === 'Crypto') {
    return {
      contractSize: 1,
      maxLeverage: 100,
      minVolume: 0.01,
      maxVolume: 50,
      volumeStep: 0.01,
      commissionPerLot: Math.max(0, config.metat5.commissionPerLot * 0.5),
      swapLong: -5.0,
      swapShort: -2.5,
      slippageMaxPoints: 100,
      stopsLevelPoints: 10,
      tradingHours: { alwaysOpen: true, session: '24/7', closedWeekends: false },
    };
  }
  if (inst.category === 'Indices') {
    return {
      contractSize: 1,
      maxLeverage: 200,
      minVolume: 0.1,
      maxVolume: 100,
      volumeStep: 0.1,
      commissionPerLot: 0,
      swapLong: -2.2,
      swapShort: -1.4,
      slippageMaxPoints: 50,
      stopsLevelPoints: 10,
      tradingHours: { alwaysOpen: false, session: '23/5', closedWeekends: true },
    };
  }
  // Synthetics (24/7)
  return {
    contractSize: 1,
    maxLeverage: 1000,
    minVolume: 0.01,
    maxVolume: 100,
    volumeStep: 0.01,
    commissionPerLot: 0,
    swapLong: -1.5,
    swapShort: -1.5,
    slippageMaxPoints: 50,
    stopsLevelPoints: 5,
    tradingHours: { alwaysOpen: true, session: '24/7', closedWeekends: false },
  };
}

export function buildDefaultInstrumentSpec(inst: SeedInstrument): BrokerInstrumentSpec {
  const digits = deriveDigits(inst.pip_size);
  const { base, quote } = deriveCurrencies(inst);
  const defaults = deriveContractDefaults(inst);
  const tickSize = inst.pip_size;
  const tickValue = Number((defaults.contractSize * tickSize).toFixed(8)) || 0.01;
  const spreadPoints = inst.pip_size > 0 ? Number((inst.spread / inst.pip_size).toFixed(2)) : 0;
  const marginRate = Number((1 / defaults.maxLeverage).toFixed(6));

  return {
    symbol: inst.symbol,
    displayName: inst.display_name,
    category: inst.category,
    market: inst.market,
    submarket: inst.submarket,
    baseCurrency: base,
    quoteCurrency: quote,
    digits,
    pipSize: inst.pip_size,
    tickSize,
    tickValue,
    contractSize: defaults.contractSize,
    defaultSpread: inst.spread,
    spreadPoints,
    minVolume: defaults.minVolume,
    maxVolume: defaults.maxVolume,
    volumeStep: defaults.volumeStep,
    maxLeverage: defaults.maxLeverage,
    marginRate,
    commissionPerLot: defaults.commissionPerLot,
    swapLong: defaults.swapLong,
    swapShort: defaults.swapShort,
    slippageMaxPoints: defaults.slippageMaxPoints,
    stopsLevelPoints: defaults.stopsLevelPoints,
    executionPolicy: 'market',
    isTradable: true,
    tradingHours: defaults.tradingHours,
    pricingSource: 'deriv_public_feed',
    spread: inst.spread,
    stops_level: defaults.stopsLevelPoints,
    tick_size: tickSize,
    tick_value: tickValue,
    contract_size: defaults.contractSize,
    min_volume: defaults.minVolume,
    max_volume: defaults.maxVolume,
    volume_step: defaults.volumeStep,
    margin_rate: marginRate,
    trade_mode: 'full',
    derivSymbol: inst.symbol,
    mt5Symbol: deriveMt5SymbolAlias(inst.symbol, inst.display_name),
    specSource: 'authoritative_broker_config',
  };
}

function rowToSpec(row: any): BrokerInstrumentSpec {
  const digits = Number(row.digits ?? 5);
  const tickSize = Number(row.tick_size);
  const tickValue = Number(row.tick_value);
  const contractSize = Number(row.contract_size);
  const defaultSpread = Number(row.default_spread);
  const minVolume = Number(row.min_volume);
  const maxVolume = Number(row.max_volume);
  const volumeStep = Number(row.volume_step);
  const marginRate = Number(row.margin_rate);
  const stopsLevelPoints = Number(row.stops_level_points);
  const isTradable = Boolean(row.is_tradable);
  return {
    symbol: row.symbol,
    displayName: row.display_name,
    category: row.category,
    market: row.market,
    submarket: row.submarket || '',
    baseCurrency: row.base_currency || '',
    quoteCurrency: row.quote_currency || 'USD',
    digits,
    pipSize: Number(row.pip_size),
    tickSize,
    tickValue,
    contractSize,
    defaultSpread,
    spreadPoints: Number(row.spread_points),
    minVolume,
    maxVolume,
    volumeStep,
    maxLeverage: Number(row.max_leverage),
    marginRate,
    commissionPerLot: Number(row.commission_per_lot),
    swapLong: Number(row.swap_long),
    swapShort: Number(row.swap_short),
    slippageMaxPoints: Number(row.slippage_max_points),
    stopsLevelPoints,
    executionPolicy: row.execution_policy === 'instant' ? 'instant' : 'market',
    isTradable,
    tradingHours: (row.trading_hours_json && typeof row.trading_hours_json === 'object'
      ? row.trading_hours_json
      : { alwaysOpen: true }) as Record<string, unknown>,
    pricingSource: row.pricing_source || 'deriv_public_feed',
    updatedAt: row.updated_at,
    spread: defaultSpread,
    stops_level: stopsLevelPoints,
    tick_size: tickSize,
    tick_value: tickValue,
    contract_size: contractSize,
    min_volume: minVolume,
    max_volume: maxVolume,
    volume_step: volumeStep,
    margin_rate: marginRate,
    trade_mode: isTradable ? 'full' : 'disabled',
    derivSymbol: row.symbol,
    mt5Symbol: deriveMt5SymbolAlias(String(row.symbol), String(row.display_name || '')),
    specSource: 'authoritative_broker_config',
  };
}

/**
 * Idempotently seeds authoritative CFD instrument specs into metat5_instruments.
 * Uses ON CONFLICT DO NOTHING so operator/admin customizations are always preserved.
 */
export async function seedBrokerInstruments(client?: PoolClient): Promise<number> {
  let count = 0;
  const sql = `
    INSERT INTO metat5_instruments (
      symbol, display_name, category, market, submarket, base_currency, quote_currency,
      digits, pip_size, tick_size, tick_value, contract_size, default_spread, spread_points,
      min_volume, max_volume, volume_step, max_leverage, margin_rate, commission_per_lot,
      swap_long, swap_short, slippage_max_points, stops_level_points, execution_policy,
      is_tradable, trading_hours_json, pricing_source
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7,
      $8, $9, $10, $11, $12, $13, $14,
      $15, $16, $17, $18, $19, $20,
      $21, $22, $23, $24, $25,
      $26, $27::jsonb, $28
    )
    ON CONFLICT (symbol) DO NOTHING
  `;
  for (const inst of CURATED_DERIV_INSTRUMENTS) {
    const spec = buildDefaultInstrumentSpec(inst);
    const params = [
      spec.symbol,
      spec.displayName,
      spec.category,
      spec.market,
      spec.submarket,
      spec.baseCurrency,
      spec.quoteCurrency,
      spec.digits,
      spec.pipSize,
      spec.tickSize,
      spec.tickValue,
      spec.contractSize,
      spec.defaultSpread,
      spec.spreadPoints,
      spec.minVolume,
      spec.maxVolume,
      spec.volumeStep,
      spec.maxLeverage,
      spec.marginRate,
      spec.commissionPerLot,
      spec.swapLong,
      spec.swapShort,
      spec.slippageMaxPoints,
      spec.stopsLevelPoints,
      spec.executionPolicy,
      spec.isTradable,
      JSON.stringify(spec.tradingHours),
      spec.pricingSource,
    ];
    if (client) {
      await client.query(sql, params);
    } else {
      const res = await query(sql, params);
      void res;
    }
    count++;
  }
  return count;
}

const INSTRUMENT_CACHE_TTL_MS = 60_000;
let allInstrumentsCache: { at: number; items: BrokerInstrumentSpec[] } | null = null;
const instrumentBySymbolCache = new Map<string, { at: number; spec: BrokerInstrumentSpec }>();

export function invalidateBrokerInstrumentCache(): void {
  allInstrumentsCache = null;
  instrumentBySymbolCache.clear();
}

export async function listBrokerInstruments(opts?: {
  category?: string;
  search?: string;
  tradableOnly?: boolean;
}): Promise<BrokerInstrumentSpec[]> {
  const isUnfiltered = !opts?.search && (!opts?.category || opts.category === 'All') && opts?.tradableOnly !== false;
  if (isUnfiltered && allInstrumentsCache && Date.now() - allInstrumentsCache.at < INSTRUMENT_CACHE_TTL_MS) {
    return allInstrumentsCache.items;
  }

  // If unfiltered cache is warm, filter in-memory with zero DB queries
  if (allInstrumentsCache && Date.now() - allInstrumentsCache.at < INSTRUMENT_CACHE_TTL_MS && opts?.tradableOnly !== false) {
    const q = opts?.search ? String(opts.search).trim().toLowerCase() : '';
    const cat = opts?.category && opts.category !== 'All' ? String(opts.category).toLowerCase() : '';
    return allInstrumentsCache.items.filter((spec) => {
      if (cat && spec.category.toLowerCase() !== cat) return false;
      if (q && !spec.symbol.toLowerCase().includes(q) && !spec.displayName.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  const conds: string[] = [];
  const vals: unknown[] = [];
  if (opts?.category && opts.category !== 'All') {
    vals.push(opts.category);
    conds.push(`LOWER(category) = LOWER($${vals.length})`);
  }
  if (opts?.tradableOnly !== false) {
    conds.push(`is_tradable = TRUE`);
  }
  if (opts?.search) {
    const q = `%${String(opts.search).trim().toLowerCase()}%`;
    vals.push(q);
    conds.push(`(LOWER(symbol) LIKE $${vals.length} OR LOWER(display_name) LIKE $${vals.length})`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  let rows = await query<any>(
    `SELECT * FROM metat5_instruments ${where} ORDER BY category ASC, symbol ASC`,
    vals
  );
  if (rows.length === 0 && !opts?.search) {
    await seedBrokerInstruments();
    invalidateBrokerInstrumentCache();
    rows = await query<any>(
      `SELECT * FROM metat5_instruments ${where} ORDER BY category ASC, symbol ASC`,
      vals
    );
  }
  const items = rows.map(rowToSpec);
  if (isUnfiltered) {
    allInstrumentsCache = { at: Date.now(), items };
  }
  return items;
}

export async function getBrokerInstrument(symbol: string, client?: PoolClient): Promise<BrokerInstrumentSpec> {
  const clean = String(symbol || '').trim();
  if (!clean || clean.length > 40) {
    throw new MetaT5Error(400, 'INVALID_SYMBOL', 'A valid instrument symbol is required.');
  }
  const cacheKey = clean.toUpperCase();
  if (!client) {
    const cached = instrumentBySymbolCache.get(cacheKey);
    if (cached && Date.now() - cached.at < INSTRUMENT_CACHE_TTL_MS) {
      return cached.spec;
    }
  }
  const resolvedAlias = MT5_SYMBOL_ALIAS_MAP[cacheKey] || clean;
  const sql = 'SELECT * FROM metat5_instruments WHERE symbol = $1 LIMIT 1';
  let row = client
    ? (await client.query<any>(sql, [resolvedAlias])).rows[0]
    : await queryOne<any>(sql, [resolvedAlias]);
  if (!row) {
    // Case-insensitive symbol or display_name fallback lookup
    const ciSql =
      'SELECT * FROM metat5_instruments WHERE UPPER(symbol) = UPPER($1) OR UPPER(display_name) = UPPER($2) LIMIT 1';
    row = client
      ? (await client.query<any>(ciSql, [resolvedAlias, clean])).rows[0]
      : await queryOne<any>(ciSql, [resolvedAlias, clean]);
  }
  if (!row) {
    // Seed from curated catalog once if table wasn't populated yet
    const seedMatch = CURATED_DERIV_INSTRUMENTS.find(
      (i) =>
        i.symbol.toUpperCase() === resolvedAlias.toUpperCase() ||
        i.display_name.toUpperCase() === clean.toUpperCase()
    );
    if (seedMatch) {
      await seedBrokerInstruments(client);
      invalidateBrokerInstrumentCache();
      row = client
        ? (await client.query<any>(sql, [seedMatch.symbol])).rows[0]
        : await queryOne<any>(sql, [seedMatch.symbol]);
    }
  }
  if (!row) {
    throw new MetaT5Error(404, 'SYMBOL_NOT_FOUND', `Instrument "${clean}" is not offered by the broker.`);
  }
  const spec = rowToSpec(row);
  if (!client) {
    if (instrumentBySymbolCache.size >= 250) {
      instrumentBySymbolCache.clear();
    }
    instrumentBySymbolCache.set(cacheKey, { at: Date.now(), spec });
    instrumentBySymbolCache.set(spec.symbol.toUpperCase(), { at: Date.now(), spec });
  }
  return spec;
}

export function roundPrice(price: number, digits: number): number {
  const d = Math.min(8, Math.max(0, Math.trunc(digits)));
  return Number(price.toFixed(d));
}

export function validateVolume(spec: BrokerInstrumentSpec, rawVolume: unknown): number {
  const volume = Number(rawVolume);
  if (!Number.isFinite(volume) || volume <= 0) {
    throw new MetaT5Error(400, 'INVALID_VOLUME', 'Order volume must be a positive number.');
  }
  if (volume < spec.minVolume) {
    throw new MetaT5Error(
      400,
      'VOLUME_BELOW_MIN',
      `Volume (${volume}) is below minimum (${spec.minVolume}) for ${spec.symbol}.`
    );
  }
  if (volume > spec.maxVolume) {
    throw new MetaT5Error(
      400,
      'VOLUME_ABOVE_MAX',
      `Volume (${volume}) exceeds maximum (${spec.maxVolume}) for ${spec.symbol}.`
    );
  }
  const steps = Math.round(volume / spec.volumeStep);
  if (Math.abs(steps * spec.volumeStep - volume) > 1e-6) {
    throw new MetaT5Error(
      400,
      'INVALID_VOLUME_STEP',
      `Volume (${volume}) must align with step ${spec.volumeStep} for ${spec.symbol}.`
    );
  }
  return Number((steps * spec.volumeStep).toFixed(4));
}

/**
 * Resolves a validated, timestamped bid/ask quote for broker execution and valuation.
 * Uses Official Deriv strictly as public market-data feed (never brokerage auth/execution).
 * Rejects stale, cached, invalid, or market-closed quotes transparently.
 */
export async function getValidatedBrokerQuote(
  spec: BrokerInstrumentSpec,
  opts?: {
    allowStale?: boolean;
    maxQuoteAgeMs?: number;
    fetchIfMissing?: boolean;
  }
): Promise<ValidatedBrokerQuote> {
  const maxAgeMs = opts?.maxQuoteAgeMs ?? config.metat5.maxQuoteAgeMs;
  const nowMs = Date.now();

  // 1. Internal deterministic override strictly for automated unit/integration tests
  if (internalQuoteProvider) {
    const ov = internalQuoteProvider(spec.symbol);
    if (ov) {
      if (ov.marketClosedReason) {
        throw new MetaT5Error(409, 'MARKET_CLOSED', ov.marketClosedReason, { symbol: spec.symbol });
      }
      const bid = Number(ov.bid);
      const ask = Number(ov.ask);
      if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) {
        throw new MetaT5Error(503, 'INVALID_QUOTE', `Invalid quote received for ${spec.symbol}.`);
      }
      const receivedAtMs = ov.receivedAtMs ?? nowMs;
      const ageMs = Math.max(0, nowMs - receivedAtMs);
      if (!opts?.allowStale && ageMs > maxAgeMs) {
        throw new MetaT5Error(
          409,
          'STALE_PRICE',
          `Quote for ${spec.symbol} is stale (${ageMs}ms old; max ${maxAgeMs}ms).`,
          { symbol: spec.symbol, ageMs, maxQuoteAgeMs: maxAgeMs }
        );
      }
      const spread = roundPrice(ask - bid, spec.digits);
      const spreadPoints = spec.pipSize > 0 ? Number((spread / spec.pipSize).toFixed(2)) : 0;
      return {
        symbol: spec.symbol,
        bid: roundPrice(bid, spec.digits),
        ask: roundPrice(ask, spec.digits),
        mid: roundPrice((bid + ask) / 2, spec.digits),
        spread,
        spreadPoints,
        pipSize: spec.pipSize,
        digits: spec.digits,
        epoch: ov.epoch ?? Math.floor(receivedAtMs / 1000),
        receivedAtMs,
        ageMs,
        source: 'test_override',
        isLiveDerivFeed: false,
      };
    }
  }

  // 2. Market closure check from public feed
  const closedReason = derivWs.isMarketClosed(spec.symbol);
  if (closedReason) {
    throw new MetaT5Error(409, 'MARKET_CLOSED', closedReason, { symbol: spec.symbol });
  }

  // 3. Live quote from Official Deriv public market-data stream
  let tick: TickData | undefined = derivWs.getLatestTick(spec.symbol);
  if ((!tick || tick.source === 'cached') && opts?.fetchIfMissing !== false) {
    try {
      tick = await derivWs.getLiveQuote(spec.symbol);
    } catch {
      // handled below as unavailable/stale
    }
  }

  if (!tick || !Number.isFinite(tick.quote) || tick.quote <= 0) {
    throw new MetaT5Error(
      503,
      'QUOTE_UNAVAILABLE',
      `Live market quote is currently unavailable for ${spec.symbol}.`,
      { symbol: spec.symbol }
    );
  }

  const tickSource = tick.source || 'cached';
  if (tickSource === 'cached' && !opts?.allowStale) {
    throw new MetaT5Error(
      409,
      'STALE_PRICE',
      `Only cached quote is available for ${spec.symbol}; execution rejected.`,
      { symbol: spec.symbol, source: tickSource }
    );
  }
  if (config.metat5.strictDerivQuotes && tickSource !== 'deriv_ws' && !opts?.allowStale) {
    throw new MetaT5Error(
      409,
      'STALE_PRICE',
      `Strict Deriv quote mode rejected non-deriv_ws quote (${tickSource}) for ${spec.symbol}.`,
      { symbol: spec.symbol, source: tickSource }
    );
  }

  const tickEpochMs = tick.epoch > 1e12 ? tick.epoch : tick.epoch * 1000;
  const ageMs = Math.max(0, nowMs - tickEpochMs);
  if (!opts?.allowStale && ageMs > maxAgeMs) {
    throw new MetaT5Error(
      409,
      'STALE_PRICE',
      `Quote for ${spec.symbol} is stale (${ageMs}ms old; max ${maxAgeMs}ms).`,
      { symbol: spec.symbol, ageMs, maxQuoteAgeMs: maxAgeMs, source: tickSource }
    );
  }

  const rawBid = Number.isFinite(tick.bid) && tick.bid > 0 ? tick.bid : tick.quote - spec.defaultSpread / 2;
  const rawAsk = Number.isFinite(tick.ask) && tick.ask > 0 ? tick.ask : tick.quote + spec.defaultSpread / 2;
  const halfSpread = Math.max(0, spec.defaultSpread / 2);
  const bid = roundPrice(rawAsk >= rawBid ? rawBid : tick.quote - halfSpread, spec.digits);
  const ask = roundPrice(rawAsk >= rawBid ? rawAsk : tick.quote + halfSpread, spec.digits);
  const spread = roundPrice(Math.max(0, ask - bid), spec.digits);
  const spreadPoints = spec.pipSize > 0 ? Number((spread / spec.pipSize).toFixed(2)) : 0;

  return {
    symbol: spec.symbol,
    bid,
    ask,
    mid: roundPrice((bid + ask) / 2, spec.digits),
    spread,
    spreadPoints,
    pipSize: spec.pipSize,
    digits: spec.digits,
    epoch: Math.floor(tickEpochMs / 1000),
    receivedAtMs: tickEpochMs,
    ageMs,
    source: tickSource === 'deriv_ws' ? 'deriv_ws' : 'live_pulse',
    isLiveDerivFeed: tickSource === 'deriv_ws',
  };
}

/**
 * Computes USD conversion factor for quote currency PnL / margin valuation.
 * If quote currency is USD (most CFDs/Synthetics/Metals/Crypto/XXXUSD), factor is 1.
 * If base currency is USD (USDJPY, USDCAD, USDCHF, USDZAR, etc.), divides by price.
 */
function quoteToUsdFactor(spec: BrokerInstrumentSpec, price: number): number {
  const quote = (spec.quoteCurrency || 'USD').toUpperCase();
  const base = (spec.baseCurrency || '').toUpperCase();
  if (quote === 'USD' || quote === 'USDT') return 1;
  if (base === 'USD' && price > 0) return 1 / price;
  // Cross pair fallback using live USD quote if available
  const direct = derivWs.getLatestTick(`frx${quote}USD`);
  if (direct && direct.quote > 0) return direct.quote;
  const inverse = derivWs.getLatestTick(`frxUSD${quote}`);
  if (inverse && inverse.quote > 0) return 1 / inverse.quote;
  return 1;
}

export function calculateRequiredMargin(params: {
  spec: BrokerInstrumentSpec;
  volume: number;
  price: number;
  accountLeverage: number;
}): { marginRequired: number; effectiveLeverage: number; notionalUsd: number } {
  const effectiveLeverage = Math.max(1, Math.min(params.accountLeverage || 1000, params.spec.maxLeverage));
  const rawNotional = params.volume * params.spec.contractSize * params.price;
  const factor = quoteToUsdFactor(params.spec, params.price);
  const notionalUsd = rawNotional * factor;
  const marginRequired = fromCents(Math.max(1, toCents(notionalUsd / effectiveLeverage)));
  return {
    marginRequired,
    effectiveLeverage,
    notionalUsd: fromCents(toCents(notionalUsd)),
  };
}

export function calculateUnrealizedPnl(params: {
  spec: BrokerInstrumentSpec;
  side: 'BUY' | 'SELL';
  volume: number;
  openPrice: number;
  markPrice: number;
}): number {
  const diff = params.side === 'BUY' ? params.markPrice - params.openPrice : params.openPrice - params.markPrice;
  const rawPnl = diff * params.volume * params.spec.contractSize;
  const usdPnl = rawPnl * quoteToUsdFactor(params.spec, params.markPrice);
  return fromCents(toCents(usdPnl));
}

export function calculateCommission(spec: BrokerInstrumentSpec, volume: number): number {
  if (!spec.commissionPerLot || spec.commissionPerLot <= 0) return 0;
  return fromCents(toCents(spec.commissionPerLot * volume));
}
