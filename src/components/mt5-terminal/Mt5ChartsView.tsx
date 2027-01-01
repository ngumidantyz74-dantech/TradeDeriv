import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart,
  CandlestickSeries,
  LineSeries,
  ColorType,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type IPriceLine,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  Crosshair,
  Plus,
  Minus,
  Trash2,
  Eye,
  EyeOff,
  X,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import type {
  Mt5Candle,
  Mt5IndicatorConfig,
  Mt5IndicatorKind,
  Mt5Instrument,
  Mt5OrderType,
  Mt5Quote,
  Mt5Timeframe,
} from './mt5-types';
import {
  MT5_TIMEFRAMES,
  calcBollinger,
  calcEMA,
  calcRSI,
  calcSMA,
  formatBarCountdown,
  getTimeframeSeconds,
  mt5ApiFetch,
  splitMt5Price,
} from './mt5-utils';

interface Mt5ChartsViewProps {
  symbol: string;
  timeframe: Mt5Timeframe;
  instruments: Mt5Instrument[];
  quotes: Record<string, Mt5Quote>;
  onChangeSymbol: (symbol: string) => void;
  onChangeTimeframe: (tf: Mt5Timeframe) => void;
  onQuickTrade: (side: 'BUY' | 'SELL', volume: number) => Promise<void>;
  onOpenOrderDrawer: () => void;
  onNotify: (msg: string, type?: 'ok' | 'err') => void;
}

const INDICATOR_COLORS: Record<Mt5IndicatorKind, string> = {
  SMA: '#F59E0B',
  EMA: '#38BDF8',
  BB: '#A78BFA',
  RSI: '#10B981',
};

const QUICK_DEFAULT_SYMBOLS = [
  'stpRNG',
  'BOOM1000',
  'BOOM500',
  'CRASH1000',
  'CRASH500',
  'R_10',
  'R_25',
  'R_50',
  'R_75',
  'R_100',
  '1HZ100V',
  'frxEURUSD',
  'frxXAUUSD',
];

export const Mt5ChartsView: React.FC<Mt5ChartsViewProps> = ({
  symbol,
  timeframe,
  instruments,
  quotes,
  onChangeSymbol,
  onChangeTimeframe,
  onQuickTrade,
  onOpenOrderDrawer,
  onNotify,
}) => {
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const bidLineRef = useRef<IPriceLine | null>(null);
  const askLineRef = useRef<IPriceLine | null>(null);
  const indicatorSeriesRefs = useRef<Array<ISeriesApi<'Line'>>>([]);
  const rsiChartRef = useRef<IChartApi | null>(null);
  const rsiContainerRef = useRef<HTMLDivElement | null>(null);
  const candlesRef = useRef<Mt5Candle[]>([]);

  const [candles, setCandles] = useState<Mt5Candle[]>([]);
  const [loading, setLoading] = useState(false);
  const [volume, setVolume] = useState('0.10');
  const [busyTrade, setBusyTrade] = useState(false);
  const [showAskLine, setShowAskLine] = useState(true);
  const [crosshairActive, setCrosshairActive] = useState(false);
  const [crosshairBar, setCrosshairBar] = useState<Mt5Candle | null>(null);
  const [countdown, setCountdown] = useState(() => formatBarCountdown(timeframe));
  const [indicatorModalOpen, setIndicatorModalOpen] = useState(false);
  const [newIndKind, setNewIndKind] = useState<Mt5IndicatorKind>('SMA');
  const [newIndPeriod, setNewIndPeriod] = useState('14');
  const [indicators, setIndicators] = useState<Mt5IndicatorConfig[]>([
    { id: 'ind_ema20', kind: 'EMA', period: 20, color: '#38BDF8', enabled: true },
  ]);

  const spec = useMemo(() => instruments.find((i) => i.symbol === symbol), [instruments, symbol]);
  const digits = spec?.digits ?? 2;
  const quote = quotes[symbol];

  const orderedSymbols = useMemo(() => {
    const map = new Map(instruments.map((i) => [i.symbol, i]));
    const first = QUICK_DEFAULT_SYMBOLS.filter((s) => map.has(s)).map((s) => map.get(s)!);
    const rest = instruments.filter((i) => !QUICK_DEFAULT_SYMBOLS.includes(i.symbol));
    return [...first, ...rest];
  }, [instruments]);

  const hasRsi = indicators.some((ind) => ind.kind === 'RSI' && ind.enabled);

  // Fetch historical candles
  const loadCandles = useCallback(async () => {
    setLoading(true);
    try {
      const res = await mt5ApiFetch<{ ok: boolean; candles: Mt5Candle[] }>(
        `/api/mt5/history/candles?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(timeframe)}&count=220`
      );
      const list = Array.isArray(res.candles) ? res.candles : [];
      candlesRef.current = list;
      setCandles(list);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load chart candles', 'err');
    } finally {
      setLoading(false);
    }
  }, [symbol, timeframe, onNotify]);

  useEffect(() => {
    void loadCandles();
  }, [loadCandles]);

  // Countdown timer
  useEffect(() => {
    const tick = () => setCountdown(formatBarCountdown(timeframe));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [timeframe]);

  // Initialize main candlestick chart
  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#0B0E11' },
        textColor: '#8B95A5',
        fontFamily: 'Inter, system-ui, sans-serif',
      },
      grid: {
        vertLines: { color: '#161B24' },
        horzLines: { color: '#161B24' },
      },
      crosshair: {
        vertLine: { color: '#3B4659', style: LineStyle.Dashed },
        horzLine: { color: '#3B4659', style: LineStyle.Dashed },
      },
      rightPriceScale: {
        borderColor: '#1E242E',
      },
      timeScale: {
        borderColor: '#1E242E',
        timeVisible: true,
        secondsVisible: false,
      },
      handleScroll: true,
      handleScale: true,
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#10B981',
      downColor: '#EF4444',
      borderUpColor: '#10B981',
      borderDownColor: '#EF4444',
      wickUpColor: '#10B981',
      wickDownColor: '#EF4444',
      priceFormat: {
        type: 'price',
        precision: digits,
        minMove: digits > 0 ? Math.pow(10, -digits) : 1,
      },
    });

    chart.subscribeCrosshairMove((param) => {
      if (!param.time || !param.seriesData) {
        setCrosshairBar(null);
        return;
      }
      const datum = param.seriesData.get(candleSeries) as Mt5Candle | undefined;
      if (datum && typeof datum.open === 'number') {
        setCrosshairBar(datum);
      }
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    bidLineRef.current = null;
    askLineRef.current = null;
    indicatorSeriesRefs.current = [];

    const resizeObserver = new ResizeObserver(() => {
      if (!el) return;
      chart.applyOptions({ width: el.clientWidth, height: el.clientHeight });
    });
    resizeObserver.observe(el);

    return () => {
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      bidLineRef.current = null;
      askLineRef.current = null;
      indicatorSeriesRefs.current = [];
    };
  }, [digits]);

  // Populate candles + overlay indicators
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries) return;

    const formatted = candles.map((c) => ({
      time: c.time as UTCTimestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    }));
    candleSeries.setData(formatted);

    // Clear old indicator line series
    for (const s of indicatorSeriesRefs.current) {
      try {
        chart.removeSeries(s);
      } catch {
        // already removed
      }
    }
    indicatorSeriesRefs.current = [];

    for (const ind of indicators) {
      if (!ind.enabled) continue;
      if (ind.kind === 'SMA') {
        const ls = chart.addSeries(LineSeries, { color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
        ls.setData(calcSMA(candles, ind.period).map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
        indicatorSeriesRefs.current.push(ls);
      } else if (ind.kind === 'EMA') {
        const ls = chart.addSeries(LineSeries, { color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
        ls.setData(calcEMA(candles, ind.period).map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
        indicatorSeriesRefs.current.push(ls);
      } else if (ind.kind === 'BB') {
        const bb = calcBollinger(candles, ind.period, ind.deviation || 2);
        const upper = chart.addSeries(LineSeries, { color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
        const mid = chart.addSeries(LineSeries, { color: ind.color, lineWidth: 1, lineStyle: LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false });
        const lower = chart.addSeries(LineSeries, { color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
        upper.setData(bb.upper.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
        mid.setData(bb.middle.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
        lower.setData(bb.lower.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
        indicatorSeriesRefs.current.push(upper, mid, lower);
      }
    }
  }, [candles, indicators]);

  // Separate RSI oscillator pane
  useEffect(() => {
    const el = rsiContainerRef.current;
    if (!hasRsi || !el) {
      if (rsiChartRef.current) {
        rsiChartRef.current.remove();
        rsiChartRef.current = null;
      }
      return;
    }

    const rsiChart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#0B0E11' },
        textColor: '#8B95A5',
      },
      grid: {
        vertLines: { color: '#161B24' },
        horzLines: { color: '#161B24' },
      },
      rightPriceScale: { borderColor: '#1E242E' },
      timeScale: { borderColor: '#1E242E', visible: false },
    });
    rsiChartRef.current = rsiChart;

    const activeRsis = indicators.filter((i) => i.kind === 'RSI' && i.enabled);
    for (const ind of activeRsis) {
      const s = rsiChart.addSeries(LineSeries, { color: ind.color, lineWidth: 1 });
      const data = calcRSI(candles, ind.period);
      s.setData(data.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
      s.createPriceLine({ price: 70, color: '#475569', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false });
      s.createPriceLine({ price: 30, color: '#475569', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false });
    }

    const ro = new ResizeObserver(() => {
      if (el) rsiChart.applyOptions({ width: el.clientWidth, height: el.clientHeight });
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      rsiChart.remove();
      rsiChartRef.current = null;
    };
  }, [hasRsi, candles, indicators]);

  // Live tick candle updates + Bid/Ask lines
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series || !quote) return;

    const bid = Number(quote.bid);
    const ask = Number(quote.ask);
    if (!Number.isFinite(bid) || bid <= 0) return;

    if (bidLineRef.current) {
      bidLineRef.current.applyOptions({ price: bid });
    } else {
      bidLineRef.current = series.createPriceLine({
        price: bid,
        color: '#8B95A5',
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: 'Bid',
      });
    }

    if (showAskLine && Number.isFinite(ask) && ask > 0) {
      if (askLineRef.current) {
        askLineRef.current.applyOptions({ price: ask });
      } else {
        askLineRef.current = series.createPriceLine({
          price: ask,
          color: '#EF4444',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: 'Ask',
        });
      }
    } else if (askLineRef.current) {
      series.removePriceLine(askLineRef.current);
      askLineRef.current = null;
    }

    const tfSec = getTimeframeSeconds(timeframe);
    const bucket = Math.floor((quote.epoch || Math.floor(Date.now() / 1000)) / tfSec) * tfSec;
    const list = candlesRef.current;
    if (list.length > 0) {
      const last = list[list.length - 1];
      if (bucket === last.time) {
        const updated: Mt5Candle = {
          time: last.time,
          open: last.open,
          high: Math.max(last.high, bid),
          low: Math.min(last.low, bid),
          close: bid,
        };
        list[list.length - 1] = updated;
        series.update({ ...updated, time: updated.time as UTCTimestamp });
      } else if (bucket > last.time) {
        const added: Mt5Candle = {
          time: bucket,
          open: last.close,
          high: Math.max(last.close, bid),
          low: Math.min(last.close, bid),
          close: bid,
        };
        list.push(added);
        series.update({ ...added, time: added.time as UTCTimestamp });
      }
    }
  }, [quote, showAskLine, timeframe]);

  const handleQuickVolumeStep = (delta: number) => {
    const min = spec?.minVolume ?? 0.01;
    const max = spec?.maxVolume ?? 100;
    const next = Math.min(max, Math.max(min, (Number(volume) || 0.1) + delta));
    setVolume(next.toFixed(2));
  };

  const handleOneClick = async (side: 'BUY' | 'SELL') => {
    setBusyTrade(true);
    try {
      await onQuickTrade(side, Number(volume) || 0.1);
    } finally {
      setBusyTrade(false);
    }
  };

  const addIndicator = () => {
    const period = Math.max(2, Math.min(200, Math.round(Number(newIndPeriod) || 14)));
    setIndicators((prev) => [
      ...prev,
      {
        id: `ind_${Date.now()}`,
        kind: newIndKind,
        period,
        deviation: newIndKind === 'BB' ? 2 : undefined,
        color: INDICATOR_COLORS[newIndKind],
        enabled: true,
      },
    ]);
    setNewIndPeriod(newIndKind === 'RSI' ? '14' : '20');
  };

  const bidParts = splitMt5Price(quote?.bid, digits);
  const askParts = splitMt5Price(quote?.ask, digits);
  const displayBar = crosshairBar || candles[candles.length - 1] || null;

  return (
    <div className="flex flex-col h-full bg-[#0B0E11] text-[#E6E9EF] overflow-hidden">
      {/* Top One-Click Trade Bar */}
      <div className="px-2 py-1.5 border-b border-[#1E242E] bg-[#131722] grid grid-cols-12 items-center gap-1.5 shrink-0">
        <button
          type="button"
          disabled={busyTrade}
          onClick={() => void handleOneClick('SELL')}
          className="col-span-4 h-11 rounded bg-[#EF4444] hover:bg-[#DC2626] disabled:opacity-60 text-white px-2 flex flex-col items-start justify-center cursor-pointer transition-colors"
        >
          <span className="text-[9px] font-bold uppercase tracking-wider opacity-90 leading-none">SELL</span>
          <span className="tabular-nums font-bold leading-tight">
            <span className="text-xs opacity-90">{bidParts.prefix}</span>
            <span className="text-base">{bidParts.highlight}</span>
            {bidParts.fractional && <sup className="text-[10px] -top-1 ml-0.5">{bidParts.fractional}</sup>}
          </span>
        </button>

        <div className="col-span-4 h-11 bg-[#0B0E11] border border-[#242C38] rounded flex items-center justify-between px-1">
          <button
            type="button"
            onClick={() => handleQuickVolumeStep(-0.01)}
            className="w-7 h-8 rounded hover:bg-[#1B2230] flex items-center justify-center text-[#9AA4B2] cursor-pointer"
            aria-label="Decrease lot size"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <input
            type="number"
            step="0.01"
            min={0.01}
            max={100}
            value={volume}
            onChange={(e) => setVolume(e.target.value)}
            className="w-full min-w-0 bg-transparent text-center text-sm font-bold text-white tabular-nums outline-none"
            aria-label="Lot size"
          />
          <button
            type="button"
            onClick={() => handleQuickVolumeStep(0.01)}
            className="w-7 h-8 rounded hover:bg-[#1B2230] flex items-center justify-center text-[#9AA4B2] cursor-pointer"
            aria-label="Increase lot size"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          disabled={busyTrade}
          onClick={() => void handleOneClick('BUY')}
          className="col-span-4 h-11 rounded bg-[#2962FF] hover:bg-[#1E53E5] disabled:opacity-60 text-white px-2 flex flex-col items-end justify-center cursor-pointer transition-colors"
        >
          <span className="text-[9px] font-bold uppercase tracking-wider opacity-90 leading-none">BUY</span>
          <span className="tabular-nums font-bold leading-tight">
            <span className="text-xs opacity-90">{askParts.prefix}</span>
            <span className="text-base">{askParts.highlight}</span>
            {askParts.fractional && <sup className="text-[10px] -top-1 ml-0.5">{askParts.fractional}</sup>}
          </span>
        </button>
      </div>

      {/* Symbol + Timeframe + Chart Controls */}
      <div className="px-2 py-1.5 border-b border-[#1E242E] bg-[#0F1319] flex items-center gap-2 overflow-x-auto no-scrollbar shrink-0">
        <select
          value={symbol}
          onChange={(e) => onChangeSymbol(e.target.value)}
          className="px-2 py-1 rounded bg-[#161B26] border border-[#242C38] text-xs font-bold text-white outline-none focus:border-[#2962FF] shrink-0 max-w-[165px]"
          aria-label="Chart symbol"
        >
          {orderedSymbols.map((inst) => (
            <option key={inst.symbol} value={inst.symbol} className="bg-[#0B0E11]">
              {inst.displayName}
            </option>
          ))}
        </select>

        <div className="flex items-center gap-0.5 shrink-0">
          {MT5_TIMEFRAMES.map((item) => (
            <button
              key={item.tf}
              type="button"
              onClick={() => onChangeTimeframe(item.tf)}
              className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer transition-colors ${
                timeframe === item.tf
                  ? 'bg-[#2962FF] text-white'
                  : 'text-[#8B95A5] hover:text-white hover:bg-[#1B2230]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="ml-auto flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setCrosshairActive((v) => !v)}
            title="Crosshair readout"
            className={`p-1.5 rounded cursor-pointer ${
              crosshairActive ? 'bg-[#1E2636] text-[#60A5FA]' : 'text-[#8B95A5] hover:text-white'
            }`}
          >
            <Crosshair className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowAskLine((v) => !v)}
            title="Toggle Ask line"
            className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer ${
              showAskLine ? 'bg-[#EF4444]/15 text-[#F87171]' : 'text-[#6B778C] hover:text-white'
            }`}
          >
            Ask
          </button>
          <button
            type="button"
            onClick={() => setIndicatorModalOpen(true)}
            title="Indicators"
            className="px-2 py-1 rounded text-[11px] font-bold text-[#9AA4B2] hover:text-white hover:bg-[#1B2230] flex items-center gap-1 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            f
          </button>
          <button
            type="button"
            onClick={onOpenOrderDrawer}
            title="Order ticket"
            className="px-2 py-1 rounded bg-[#1B2230] hover:bg-[#252F42] text-[11px] font-bold text-white flex items-center gap-1 cursor-pointer"
          >
            <TrendingUp className="w-3.5 h-3.5 text-[#2962FF]" />
            Order
          </button>
        </div>
      </div>

      {/* OHLC Overlay Readout + Bar Countdown */}
      <div className="px-3 py-1 bg-[#0B0E11] border-b border-[#161B24] flex items-center justify-between gap-2 text-[11px] tabular-nums shrink-0">
        <div className="flex items-center gap-2 min-w-0 truncate">
          <span className="font-bold text-white">{spec?.displayName || symbol}, {timeframe}</span>
          {displayBar ? (
            <span className="text-[#8B95A5] truncate">
              O:{displayBar.open.toFixed(digits)} H:{displayBar.high.toFixed(digits)} L:{displayBar.low.toFixed(digits)} C:{displayBar.close.toFixed(digits)}
            </span>
          ) : loading ? (
            <span className="text-[#6B778C]">Loading bars…</span>
          ) : null}
        </div>
        <span className="text-[#60A5FA] font-semibold shrink-0">{countdown}</span>
      </div>

      {/* Lightweight Charts Canvas */}
      <div className="flex-1 min-h-[260px] flex flex-col relative">
        <div ref={chartContainerRef} className={`w-full ${hasRsi ? 'h-[72%]' : 'h-full'} min-h-[200px]`} />
        {hasRsi && (
          <div className="h-[28%] min-h-[90px] border-t border-[#1E242E] relative">
            <span className="absolute left-2 top-1 z-10 text-[10px] font-semibold text-[#10B981]">
              RSI ({indicators.find((i) => i.kind === 'RSI' && i.enabled)?.period || 14})
            </span>
            <div ref={rsiContainerRef} className="w-full h-full" />
          </div>
        )}
      </div>

      {/* Indicator Manager Modal */}
      {indicatorModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={() => setIndicatorModalOpen(false)}
        >
          <div
            className="w-full md:max-w-md bg-[#131722] border-t md:border border-[#242C38] md:rounded-lg p-4 space-y-4 max-h-[85vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#1E242E] pb-2">
              <h3 className="text-sm font-bold text-white truncate">
                Indicators on {spec?.displayName || symbol}, {timeframe}
              </h3>
              <button
                type="button"
                onClick={() => setIndicatorModalOpen(false)}
                className="p-1 text-[#7F8A9C] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-12 gap-2">
              <select
                value={newIndKind}
                onChange={(e) => setNewIndKind(e.target.value as Mt5IndicatorKind)}
                className="col-span-5 px-2.5 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-xs text-white outline-none focus:border-[#2962FF]"
              >
                <option value="SMA">SMA</option>
                <option value="EMA">EMA</option>
                <option value="BB">Bollinger Bands</option>
                <option value="RSI">RSI</option>
              </select>
              <input
                type="number"
                min={2}
                max={200}
                value={newIndPeriod}
                onChange={(e) => setNewIndPeriod(e.target.value)}
                placeholder="Period"
                className="col-span-4 px-2.5 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-xs text-white tabular-nums outline-none focus:border-[#2962FF]"
              />
              <button
                type="button"
                onClick={addIndicator}
                className="col-span-3 rounded bg-[#2962FF] hover:bg-[#1E53E5] text-xs font-bold text-white cursor-pointer"
              >
                Add
              </button>
            </div>

            <div className="divide-y divide-[#1C222D]">
              {indicators.length === 0 ? (
                <p className="py-4 text-center text-xs text-[#6B778C]">No active indicators.</p>
              ) : (
                indicators.map((ind) => (
                  <div key={ind.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: ind.color }} />
                      <span className="font-semibold text-white">
                        {ind.kind} ({ind.period}{ind.deviation ? `, ${ind.deviation}` : ''})
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setIndicators((prev) =>
                            prev.map((p) => (p.id === ind.id ? { ...p, enabled: !p.enabled } : p))
                          )
                        }
                        className="p-1.5 text-[#9AA4B2] hover:text-white cursor-pointer"
                        aria-label={ind.enabled ? 'Hide indicator' : 'Show indicator'}
                      >
                        {ind.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 opacity-50" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => setIndicators((prev) => prev.filter((p) => p.id !== ind.id))}
                        className="p-1.5 text-[#F87171] hover:text-[#EF4444] cursor-pointer"
                        aria-label="Delete indicator"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
