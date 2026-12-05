import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  createChart,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  BarChart2,
  ArrowLeftRight,
  BookOpen,
  PieChart,
  Settings,
  User,
  ChevronDown,
  Menu,
  X,
  Check,
  Activity,
  Play,
  Square,
  Pause,
  Download,
  RefreshCw,
  Trash2,
  Plus,
  Clock,
  Shuffle,
  Trophy,
  CircleDollarSign,
  Search,
  Cpu,
  Gauge,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  apiFetch,
  fetchDerivTickHistoryDirect,
  subscribeDerivTicksDirect,
  sanitizeUiError,
  getStoredToken,
  getDbotSettings,
  updateDbotSettings,
  stopQuantumAnalysis,
} from '../lib/api';
import { getCanonicalBalances } from '../lib/balances';
import { resolveTransactionDisplaySpots } from '../lib/transactionSpots';
import { BotInstrumentIcon, BotContractTypeIcon } from '../components/DerivBadges';
import type { QuantumPrediction, BotTelemetry, BotStrategy, CandleData } from '../types';

type QuantumNavTab = 'analysis' | 'transactions' | 'journal' | 'summary' | 'settings';
type AnalysisMode = 'auto' | 'digit' | 'directional';
type ExactContractType =
  | 'DIGITMATCH'
  | 'DIGITDIFF'
  | 'DIGITEVEN'
  | 'DIGITODD'
  | 'DIGITOVER'
  | 'DIGITUNDER'
  | 'CALL'
  | 'PUT'
  | 'TICKHIGH'
  | 'TICKLOW';
type BotContractChoice = ExactContractType | 'AUTO';

const SCAN_DURATION_SECONDS = 60;
const SCAN_DURATION_MS = SCAN_DURATION_SECONDS * 1000;

interface ScanTelemetry {
  dataPoints: number;
  targetDigit: number;
  targetDigitPct: number;
  digitDistribution: Array<{ digit: number; count: number; pct: number }>;
  trend: string;
  momentum: string;
  volatility: string;
  pattern: string;
}

interface JournalRow {
  id: number;
  symbol: string;
  side: string;
  strategy_key?: string;
  timeframe?: string;
  rationale?: string;
  emotions?: string;
  discipline_score?: number;
  lessons?: string;
  created_at: string;
}

interface PerformanceSummary {
  combined?: {
    totalTrades: number;
    openTrades: number;
    wins: number;
    losses: number;
    winRatePct: number;
    netPnlUsd: number;
    unrealizedPnlUsd: number;
    profitFactor: number;
    maxDrawdownUsd: number;
  };
  real?: {
    totalTrades: number;
    winRatePct: number;
    netPnlUsd: number;
  };
  demo?: {
    totalTrades: number;
    winRatePct: number;
    netPnlUsd: number;
  };
  periods?: {
    dailyPnlUsd: number;
    weeklyPnlUsd: number;
    monthlyPnlUsd: number;
  };
  bySymbol?: Array<{ symbol: string; trades: number; wins: number; netPnl: number }>;
}

const CONTRACT_OPTIONS: Array<{
  id: ExactContractType;
  title: string;
  shortLabel: string;
  mode: AnalysisMode;
}> = [
  { id: 'DIGITMATCH', title: 'Matches', shortLabel: 'MATCHES', mode: 'digit' },
  { id: 'DIGITDIFF', title: 'Differs', shortLabel: 'DIFFERS', mode: 'digit' },
  { id: 'DIGITEVEN', title: 'Even', shortLabel: 'EVEN', mode: 'digit' },
  { id: 'DIGITODD', title: 'Odd', shortLabel: 'ODD', mode: 'digit' },
  { id: 'DIGITOVER', title: 'Over', shortLabel: 'OVER', mode: 'digit' },
  { id: 'DIGITUNDER', title: 'Under', shortLabel: 'UNDER', mode: 'digit' },
  { id: 'CALL', title: 'Rise', shortLabel: 'RISE', mode: 'directional' },
  { id: 'PUT', title: 'Fall', shortLabel: 'FALL', mode: 'directional' },
  { id: 'TICKHIGH', title: 'High Tick', shortLabel: 'HIGH TICK', mode: 'directional' },
  { id: 'TICKLOW', title: 'Low Tick', shortLabel: 'LOW TICK', mode: 'directional' },
];

const RoboticEyeMark: React.FC<{ active?: boolean }> = ({ active = false }) => (
  <svg viewBox="0 0 40 40" className="w-8 h-8 shrink-0" fill="none" aria-hidden="true">
    <rect x="3" y="6" width="34" height="28" rx="8" fill="#0F172A" stroke={active ? '#10B981' : '#334155'} strokeWidth="1.8" />
    <path d="M9 12H13M27 12H31M9 28H13M27 28H31" stroke="#38BDF8" strokeWidth="1.6" strokeLinecap="round" />
    <circle cx="20" cy="20" r="7.5" stroke={active ? '#10B981' : '#E11D48'} strokeWidth="2" strokeDasharray="4 3" />
    <circle cx="20" cy="20" r="3.2" fill={active ? '#FACC15' : '#FF444F'} />
  </svg>
);

const ExecutorBotIcon: React.FC<{ running?: boolean }> = ({ running = false }) => (
  <svg viewBox="0 0 40 40" className="w-8 h-8 shrink-0" fill="none" aria-hidden="true">
    <rect x="18.5" y="3" width="3" height="5" rx="1.5" fill={running ? '#10B981' : '#E11D48'} />
    <circle cx="20" cy="3" r="2" fill={running ? '#10B981' : '#E11D48'} />
    <rect x="7" y="9" width="26" height="20" rx="6" fill="#0F172A" stroke={running ? '#10B981' : '#E11D48'} strokeWidth="1.8" />
    <rect x="10.5" y="13.5" width="19" height="9.5" rx="3" fill="#1E293B" />
    <circle cx="15.5" cy="18.2" r="2" fill={running ? '#10B981' : '#38BDF8'} />
    <circle cx="24.5" cy="18.2" r="2" fill={running ? '#10B981' : '#38BDF8'} />
    <path d="M16 25.5H24" stroke="#94A3B8" strokeWidth="1.8" strokeLinecap="round" />
    <rect x="3.5" y="15.5" width="3" height="7" rx="1.5" fill="#E11D48" />
    <rect x="33.5" y="15.5" width="3" height="7" rx="1.5" fill="#E11D48" />
  </svg>
);

export const AnalysisToolPage: React.FC<{ standalone?: boolean }> = () => {
  const {
    user,
    accounts,
    instruments,
    selectedSymbol,
    setSelectedSymbol,
    accountMode,
    setAccountMode,
    activeConnectedAccount,
    isDbLocked,
    wsConnected,
    botTelemetryByMode,
    setBotTelemetryForMode,
    orders,
    refreshOrders,
    refreshAll,
    formatMoney,
    logout,
    showToast,
  } = useApp();

  const { optionsBal } = getCanonicalBalances(user, accounts, accountMode, activeConnectedAccount);

  const [navTab, setNavTab] = useState<QuantumNavTab>('analysis');
  const [discoveredDigit, setDiscoveredDigit] = useState<number>(0);
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>('digit');
  const [selectedExactContract, setSelectedExactContract] = useState<ExactContractType>('DIGITMATCH');
  const [tickCount, setTickCount] = useState<number>(200);
  const [quantumStake, setQuantumStake] = useState<string>('1');
  const [autoScanEnabled, setAutoScanEnabled] = useState<boolean>(false);

  // Robotic 60s scanner live simulation state
  const [scanProgressPct, setScanProgressPct] = useState<number>(0);
  const [scanSecondsLeft, setScanSecondsLeft] = useState<number>(0);
  const [simMarketSpot, setSimMarketSpot] = useState<number | null>(null);
  const [simScanningDigit, setSimScanningDigit] = useState<number>(0);
  const [simTickTape, setSimTickTape] = useState<number[]>([]);
  const scanRunIdRef = useRef<number>(0);
  const scanIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Independent Auto Executor panel state (same /api/bots/* backend)
  const [botStrategies, setBotStrategies] = useState<BotStrategy[]>([]);
  const [botStrategyName, setBotStrategyName] = useState<string>('Quantum Strategy');
  const [botContractChoice, setBotContractChoice] = useState<BotContractChoice>('DIGITMATCH');
  const [botDuration, setBotDuration] = useState<number>(1);
  const [botDurationUnit, setBotDurationUnit] = useState<'t' | 's' | 'm'>('t');
  const [botTakeProfit, setBotTakeProfit] = useState<string>('10');
  const [botStopLoss, setBotStopLoss] = useState<string>('6');
  const [botMaxStake, setBotMaxStake] = useState<string>('5');
  const [botTelemetry, setBotTelemetry] = useState<BotTelemetry | null>(null);
  const [botBusy, setBotBusy] = useState<boolean>(false);

  const [prices, setPrices] = useState<number[]>([]);
  const pricesRef = useRef<number[]>([]);
  pricesRef.current = prices;
  const [ticksLoading, setTicksLoading] = useState<boolean>(true);
  const [isScanning, setIsScanning] = useState<boolean>(false);

  const [predictions, setPredictions] = useState<QuantumPrediction[]>([]);
  const [activePrediction, setActivePrediction] = useState<QuantumPrediction | null>(null);
  const [scanTelemetry, setScanTelemetry] = useState<ScanTelemetry | null>(null);
  const [detailsOpen, setDetailsOpen] = useState<boolean>(false);
  const [predictedPopupOpen, setPredictedPopupOpen] = useState<boolean>(false);
  const [analyzeSnapshot, setAnalyzeSnapshot] = useState<any>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Candlestick chart state & refs
  const [candles, setCandles] = useState<CandleData[]>([]);
  const [candlesLoading, setCandlesLoading] = useState<boolean>(true);
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const candleReqIdRef = useRef<number>(0);

  const [profileMenuOpen, setProfileMenuOpen] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);

  // Transactions filter
  const [txFilter, setTxFilter] = useState<'ALL' | 'OPEN' | 'CLOSED'>('ALL');
  const [txSearch, setTxSearch] = useState<string>('');

  // Journal & Summary states
  const [journalEntries, setJournalEntries] = useState<JournalRow[]>([]);
  const [journalLoading, setJournalLoading] = useState<boolean>(false);
  const [newJournalText, setNewJournalText] = useState<string>('');
  const [newJournalLessons, setNewJournalLessons] = useState<string>('');
  const [perfData, setPerfData] = useState<PerformanceSummary | null>(null);
  const [perfLoading, setPerfLoading] = useState<boolean>(false);
  const [executingTrade, setExecutingTrade] = useState<boolean>(false);

  const activeInst = instruments.find((i) => i.symbol === selectedSymbol) || instruments[0];
  const decimals =
    (activeInst?.pip_size ?? 0.01) < 0.0001
      ? 5
      : (activeInst?.pip_size ?? 0.01) < 0.001
        ? 4
        : (activeInst?.pip_size ?? 0.01) < 0.01
          ? 3
          : 2;

  // Live tick feed
  useEffect(() => {
    let active = true;
    setTicksLoading(true);
    setPrices([]);
    fetchDerivTickHistoryDirect(selectedSymbol, tickCount, isDbLocked)
      .then((list) => {
        if (active && list.length) {
          setPrices(list);
          setTicksLoading(false);
        }
      })
      .catch(() => {
        if (active) setTicksLoading(false);
      });

    const unsub = subscribeDerivTicksDirect(
      selectedSymbol,
      (quote) => {
        if (!active) return;
        setTicksLoading(false);
        setPrices((prev) => [...prev.slice(-(tickCount - 1)), quote]);
      },
      isDbLocked
    );

    return () => {
      active = false;
      unsub();
    };
  }, [selectedSymbol, tickCount, isDbLocked]);

  // Live candlestick loader
  const loadCandles = useCallback(async () => {
    const rid = ++candleReqIdRef.current;
    try {
      const res = await apiFetch<{ candles: CandleData[] }>(
        `/api/market/candles?symbol=${encodeURIComponent(selectedSymbol)}&granularity=60&count=120&mock=${isDbLocked ? '1' : '0'}&_t=${Date.now()}`,
        { skipAuth: true, cache: 'no-store' }
      );
      if (candleReqIdRef.current !== rid) return;
      if (Array.isArray(res.candles) && res.candles.length > 0) {
        setCandles(res.candles);
      }
    } catch {
      // ignore transient failure
    } finally {
      if (candleReqIdRef.current === rid) {
        setCandlesLoading(false);
      }
    }
  }, [selectedSymbol, isDbLocked]);

  useEffect(() => {
    setCandles([]);
    setCandlesLoading(true);
    loadCandles();
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') loadCandles();
    }, 5000);
    return () => clearInterval(timer);
  }, [loadCandles]);

  // Initialize lightweight-charts
  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el || navTab !== 'analysis') return;

    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight || 240,
      layout: {
        background: { type: ColorType.Solid, color: '#0F172A' },
        textColor: '#94A3B8',
        fontFamily: "'IBM Plex Sans', sans-serif",
      },
      grid: {
        vertLines: { color: '#1E293B' },
        horzLines: { color: '#1E293B' },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: {
        borderColor: '#334155',
        scaleMargins: { top: 0.12, bottom: 0.1 },
      },
      timeScale: {
        borderColor: '#334155',
        timeVisible: true,
        secondsVisible: true,
        rightOffset: 3,
      },
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#10B981',
      downColor: '#EF4444',
      borderVisible: false,
      wickUpColor: '#10B981',
      wickDownColor: '#EF4444',
      priceFormat: {
        type: 'price',
        precision: decimals,
        minMove: Math.pow(10, -decimals),
      },
    });

    chartRef.current = chart;
    candleSeriesRef.current = series;

    const ro = new ResizeObserver(() => {
      if (chartContainerRef.current) {
        chart.applyOptions({
          width: chartContainerRef.current.clientWidth,
          height: chartContainerRef.current.clientHeight || 240,
        });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
    };
  }, [navTab, decimals]);

  useEffect(() => {
    const s = candleSeriesRef.current;
    if (!s) return;
    if (candles.length === 0) {
      s.setData([]);
      return;
    }
    s.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );
  }, [candles]);

  useEffect(() => {
    const s = candleSeriesRef.current;
    if (!s || prices.length === 0 || candles.length === 0) return;
    const latestPrice = prices[prices.length - 1];
    const lastCandle = candles[candles.length - 1];
    if (!lastCandle || !Number.isFinite(latestPrice)) return;
    const bucket = Math.floor(Date.now() / 1000 / 60) * 60;
    if (bucket > lastCandle.time) {
      s.update({
        time: bucket as UTCTimestamp,
        open: latestPrice,
        high: latestPrice,
        low: latestPrice,
        close: latestPrice,
      });
    } else {
      s.update({
        time: lastCandle.time as UTCTimestamp,
        open: lastCandle.open,
        high: Math.max(lastCandle.high, latestPrice),
        low: Math.min(lastCandle.low, latestPrice),
        close: latestPrice,
      });
    }
  }, [prices, candles]);

  // 1s live timer
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Cleanup active scan interval on unmount
  useEffect(() => {
    return () => {
      if (scanIntervalRef.current) {
        clearInterval(scanIntervalRef.current);
        scanIntervalRef.current = null;
      }
    };
  }, []);

  const loadPredictions = useCallback(async () => {
    try {
      const res = await apiFetch<{ predictions: QuantumPrediction[] }>('/api/quantum/predictions');
      const list = res.predictions || [];
      setPredictions(list);
      if (list.length > 0) {
        setActivePrediction((curr) => curr || list[0]);
      }
    } catch {
      // ignore
    }
  }, []);

  const loadBotData = useCallback(async () => {
    try {
      const [statusRes, stratRes] = await Promise.all([
        apiFetch<{ telemetry: BotTelemetry | null }>(
          `/api/bots/status?accountMode=${encodeURIComponent(accountMode)}`
        ).catch(() => ({ telemetry: null })),
        apiFetch<{ strategies: BotStrategy[] }>('/api/bots/strategies').catch(() => ({ strategies: [] })),
      ]);
      if (statusRes) {
        const tel = statusRes.telemetry || null;
        setBotTelemetry(tel);
        setBotTelemetryForMode(accountMode, tel);
      }
      if (stratRes?.strategies?.length) setBotStrategies(stratRes.strategies);
    } catch {
      // ignore
    }
  }, [accountMode, setBotTelemetryForMode]);

  const loadJournal = useCallback(async () => {
    setJournalLoading(true);
    try {
      const res = await apiFetch<{ entries: JournalRow[] }>('/api/journal?limit=30');
      setJournalEntries(res.entries || []);
    } catch {
      // ignore
    } finally {
      setJournalLoading(false);
    }
  }, []);

  const loadSummary = useCallback(async () => {
    setPerfLoading(true);
    try {
      const res = await apiFetch<PerformanceSummary>('/api/analytics/performance?limit=250');
      setPerfData(res || null);
    } catch {
      // ignore
    } finally {
      setPerfLoading(false);
    }
  }, []);

  const loadDetailsAnalytics = useCallback(async () => {
    try {
      const res = await apiFetch<any>(
        `/api/intelligence/analyze?symbol=${encodeURIComponent(selectedSymbol)}&granularity=300&count=120&_t=${Date.now()}`,
        { skipAuth: true, cache: 'no-store' }
      );
      setAnalyzeSnapshot(res);
    } catch {
      // ignore
    }
  }, [selectedSymbol]);

  useEffect(() => {
    loadPredictions();
    loadSummary();
    loadBotData();
    getDbotSettings()
      .then(({ settings }) => {
        if (!settings) return;
        if (settings.stake_amount) setQuantumStake(String(settings.stake_amount));
        if (settings.max_stake) setBotMaxStake(String(settings.max_stake));
        if (settings.take_profit) setBotTakeProfit(String(settings.take_profit));
        if (settings.stop_loss) setBotStopLoss(String(settings.stop_loss));
        if (settings.duration) setBotDuration(Number(settings.duration) || 1);
      })
      .catch(() => {});
  }, [loadPredictions, loadSummary, loadBotData]);

  const wsBotTelemetry = botTelemetryByMode[accountMode];
  useEffect(() => {
    if (wsBotTelemetry) {
      setBotTelemetry(wsBotTelemetry);
    }
  }, [wsBotTelemetry]);

  const prevBotRunningRef = useRef<boolean>(false);
  useEffect(() => {
    const runningNow = Boolean(botTelemetry?.running);
    if (prevBotRunningRef.current && !runningNow) {
      refreshOrders();
      loadSummary();
    }
    prevBotRunningRef.current = runningNow;
  }, [botTelemetry?.running, refreshOrders, loadSummary]);

  useEffect(() => {
    const intervalMs = botTelemetry?.running ? 4500 : 25000;
    const id = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      loadBotData();
      if (botTelemetry?.running && navTab === 'summary') {
        loadSummary();
      }
    }, intervalMs);
    return () => clearInterval(id);
  }, [botTelemetry?.running, navTab, loadBotData, loadSummary]);

  useEffect(() => {
    if (navTab === 'journal') loadJournal();
    if (navTab === 'summary') loadSummary();
    if (navTab === 'transactions') refreshOrders();
  }, [navTab, loadJournal, loadSummary, refreshOrders]);

  useEffect(() => {
    if (detailsOpen) {
      loadDetailsAnalytics();
    }
  }, [detailsOpen, loadDetailsAnalytics]);

  // Live digit & regime telemetry computed continuously from real incoming ticks
  const liveAnalytics = useMemo(() => {
    const hasData = prices.length > 0;
    const list = hasData ? prices : [activeInst?.price ?? 1000];
    const counts = Array(10).fill(0);
    const digits: number[] = [];

    for (const p of list) {
      const str = Number(p).toFixed(decimals);
      const d = Number(str[str.length - 1] || 0);
      digits.push(d);
      counts[d] = (counts[d] || 0) + 1;
    }

    const n = Math.max(1, digits.length);
    const dist = counts.map((c, d) => ({
      digit: d,
      count: c,
      pct: Number(((c / n) * 100).toFixed(1)),
    }));

    const focusDigit =
      activePrediction?.barrier !== undefined && activePrediction.barrier !== ''
        ? Math.max(0, Math.min(9, Number(activePrediction.barrier) || 0))
        : discoveredDigit;
    const selectedCount = counts[focusDigit] || 0;
    const matchesPct = Number(((selectedCount / n) * 100).toFixed(2));
    const differsPct = Number((((n - selectedCount) / n) * 100).toFixed(2));
    const overPct = Number(((digits.filter((d) => d > focusDigit).length / n) * 100).toFixed(2));
    const underPct = Number(((digits.filter((d) => d < focusDigit).length / n) * 100).toFixed(2));
    const evenPct = Number(((digits.filter((d) => d % 2 === 0).length / n) * 100).toFixed(2));
    const oddPct = Number((100 - evenPct).toFixed(2));

    const last10 = list.slice(-10);
    const prev10 = list.slice(-20, -10);
    const avg10 = last10.reduce((a, b) => a + b, 0) / Math.max(1, last10.length);
    const avgPrev = prev10.length ? prev10.reduce((a, b) => a + b, 0) / prev10.length : avg10;
    const latestPrice = list[list.length - 1] ?? 0;

    const diffs = list.slice(1).map((v, i) => Math.abs(v - list[i]));
    const avgStep = diffs.reduce((a, b) => a + b, 0) / Math.max(1, diffs.length);
    const volRatio = latestPrice > 0 ? (avgStep / latestPrice) * 10000 : 0;

    const trend = avg10 > avgPrev * 1.0001 ? 'Uptrend' : avg10 < avgPrev * 0.9999 ? 'Downtrend' : 'Sideways';
    const momentum =
      Math.abs(latestPrice - avg10) > avgStep * 1.5
        ? 'Strong'
        : Math.abs(latestPrice - avg10) > avgStep * 0.65
          ? 'Moderate'
          : 'Steady';
    const volatility = volRatio > 8 ? 'High' : volRatio > 2.5 ? 'Moderate' : 'Low';
    const pattern =
      latestPrice >= (list[0] || latestPrice) && evenPct >= 50
        ? 'Bullish'
        : latestPrice < (list[0] || latestPrice) && oddPct > 50
          ? 'Bearish'
          : avg10 >= avgPrev
            ? 'Accumulation'
            : 'Distribution';

    const tailLen = Math.min(10, list.length);
    const recentSequence = hasData
      ? list.slice(-tailLen).map((p, idx) => {
          const d = digits[digits.length - tailLen + idx] ?? 0;
          return {
            seqIndex: digits.length - tailLen + idx + 1,
            digit: d,
            price: p,
            isLatest: idx === tailLen - 1,
          };
        })
      : [];

    return {
      hasData,
      latestPrice,
      lastDigit: digits[digits.length - 1] ?? 0,
      sampleSize: hasData ? digits.length : 0,
      selectedCount,
      matchesPct,
      differsPct,
      overPct,
      underPct,
      evenPct,
      oddPct,
      dist,
      recentSequence,
      trend,
      momentum,
      volatility,
      pattern,
    };
  }, [prices, activeInst?.price, decimals, activePrediction?.barrier, discoveredDigit]);

  // 60-second robotic market scan (accumulates live stream for 60s then commits backend scan so full 90s validity starts on lock)
  const executeQuantumScan = useCallback(
    async (
      silent = false,
      symbolOverride?: string,
      contractOverride?: ExactContractType
    ) => {
      const runId = ++scanRunIdRef.current;
      if (scanIntervalRef.current) {
        clearInterval(scanIntervalRef.current);
        scanIntervalRef.current = null;
      }

      const targetSymbol = symbolOverride || selectedSymbol;
      const exactCt = contractOverride || selectedExactContract;
      const totalDurationMs = SCAN_DURATION_MS;
      const startedAt = Date.now();
      const baseSpot = pricesRef.current[pricesRef.current.length - 1] ?? activeInst?.price ?? 1000;
      const stepUnit = Math.max(Math.pow(10, -decimals), baseSpot * 0.00035);
      let rollingSpot = baseSpot;
      const baseLastStr = Number(baseSpot).toFixed(decimals);
      const baseLastDigit = Number(baseLastStr[baseLastStr.length - 1] || 0);

      setIsScanning(true);
      setScanProgressPct(1);
      setScanSecondsLeft(SCAN_DURATION_SECONDS);
      setSimMarketSpot(baseSpot);
      setSimTickTape(
        pricesRef.current.length >= 10
          ? pricesRef.current.slice(-10).map((p) => {
              const s = Number(p).toFixed(decimals);
              return Number(s[s.length - 1] || 0);
            })
          : Array.from({ length: 10 }, (_, idx) => (baseLastDigit + idx) % 10)
      );

      let tapeStep = 0;
      await new Promise<void>((resolve) => {
        scanIntervalRef.current = setInterval(() => {
          if (scanRunIdRef.current !== runId) {
            resolve();
            return;
          }
          tapeStep += 1;
          const elapsed = Date.now() - startedAt;
          const ratio = Math.min(1, elapsed / totalDurationMs);
          const remaining = Math.max(0, Math.ceil((totalDurationMs - elapsed) / 1000));
          setScanSecondsLeft(remaining);
          setScanProgressPct(Math.max(1, Math.min(99, Math.round(ratio * 100))));

          const liveArr = pricesRef.current;
          const newestLive = liveArr[liveArr.length - 1];
          if (Number.isFinite(newestLive) && tapeStep % 2 === 0) {
            rollingSpot = newestLive;
          } else {
            const windowTick =
              liveArr.length > 0
                ? liveArr[Math.max(0, liveArr.length - 1 - (tapeStep % Math.min(10, liveArr.length)))]
                : undefined;
            rollingSpot =
              windowTick ?? Math.max(0.01, rollingSpot + ((tapeStep % 2 === 0 ? 1 : -1) * stepUnit * 1.4));
          }

          const spotStr = rollingSpot.toFixed(decimals);
          const simDigit = Number(spotStr[spotStr.length - 1] || 0);
          setSimMarketSpot(rollingSpot);
          setSimScanningDigit(simDigit);
          setSimTickTape((prev) => [...prev.slice(-9), simDigit]);

          if (elapsed >= totalDurationMs) {
            if (scanIntervalRef.current) {
              clearInterval(scanIntervalRef.current);
              scanIntervalRef.current = null;
            }
            resolve();
          }
        }, 160);
      });

      if (scanRunIdRef.current !== runId) return;

      try {
        const cleanStake = Math.max(0.5, Number(quantumStake) || 1);
        const res = await apiFetch<{
          prediction: QuantumPrediction;
          telemetry?: ScanTelemetry;
        }>('/api/quantum/scan', {
          method: 'POST',
          body: JSON.stringify({
            symbol: targetSymbol,
            stake: cleanStake,
            previousDigit: discoveredDigit,
            analysisMode,
            contractType: exactCt,
            duration: exactCt === 'TICKHIGH' || exactCt === 'TICKLOW' ? 5 : botDuration,
            durationUnit: botDurationUnit,
          }),
        });

        if (scanRunIdRef.current !== runId) return;

        if (res.telemetry) {
          setScanTelemetry(res.telemetry);
        }

        if (res.prediction) {
          const parsedDigit =
            res.prediction.barrier !== undefined &&
            res.prediction.barrier !== '' &&
            Number.isInteger(Number(res.prediction.barrier))
              ? Math.max(0, Math.min(9, Number(res.prediction.barrier)))
              : res.telemetry?.targetDigit !== undefined
                ? Math.max(0, Math.min(9, Number(res.telemetry.targetDigit)))
                : baseLastDigit;

          setDiscoveredDigit(parsedDigit);
          setActivePrediction(res.prediction);
          setPredictions((prev) => [
            res.prediction,
            ...prev.filter((p) => p.prediction_id !== res.prediction.prediction_id),
          ]);
          if (!silent) {
            setPredictedPopupOpen(true);
          }
          showToast(
            `${targetSymbol} · ${res.prediction.contract_type}${res.prediction.barrier ? ` (${res.prediction.barrier})` : ''} locked (${Number(res.prediction.probability).toFixed(1)}%)`,
            'success'
          );
        }
      } catch (err) {
        if (scanRunIdRef.current === runId && !silent) {
          showToast(sanitizeUiError(err, 'Scan failed.'), 'error');
        }
      } finally {
        if (scanRunIdRef.current === runId) {
          if (scanIntervalRef.current) {
            clearInterval(scanIntervalRef.current);
            scanIntervalRef.current = null;
          }
          setScanProgressPct(100);
          setScanSecondsLeft(0);
          setSimMarketSpot(null);
          setSimTickTape([]);
          setIsScanning(false);
        }
      }
    },
    [
      selectedSymbol,
      selectedExactContract,
      quantumStake,
      discoveredDigit,
      analysisMode,
      botDuration,
      botDurationUnit,
      showToast,
      activeInst?.price,
      decimals,
    ]
  );

  // Pick a random market and run full 60s robotic scan
  const handleRandomMarketScan = useCallback(() => {
    const pool = instruments.length > 0 ? instruments : [{ symbol: selectedSymbol }];
    const candidates = pool.length > 1 ? pool.filter((i) => i.symbol !== selectedSymbol) : pool;
    const pickedInst = candidates[Math.floor(Math.random() * candidates.length)] || pool[0];
    const nextSymbol = pickedInst?.symbol || selectedSymbol;

    setSelectedSymbol(nextSymbol);
    executeQuantumScan(false, nextSymbol, selectedExactContract);
  }, [instruments, selectedSymbol, selectedExactContract, setSelectedSymbol, executeQuantumScan]);

  // Continuous cycle mode when autoScanEnabled is toggled on by user
  useEffect(() => {
    if (!autoScanEnabled || isScanning) return;
    const id = setTimeout(() => {
      if (autoScanEnabled && !isScanning) {
        executeQuantumScan(true, selectedSymbol, selectedExactContract);
      }
    }, 5000);
    return () => clearTimeout(id);
  }, [autoScanEnabled, isScanning, selectedSymbol, selectedExactContract, executeQuantumScan]);

  const handleStopAnalysis = useCallback(async () => {
    scanRunIdRef.current += 1;
    if (scanIntervalRef.current) {
      clearInterval(scanIntervalRef.current);
      scanIntervalRef.current = null;
    }
    setIsScanning(false);
    setAutoScanEnabled(false);
    setScanProgressPct(0);
    setScanSecondsLeft(0);
    setSimMarketSpot(null);
    setSimTickTape([]);
    try {
      await stopQuantumAnalysis('Stopped manually');
      await loadPredictions();
      setActivePrediction((prev) =>
        prev
          ? { ...prev, validity_status: 'INVALID', execution_eligibility: 'EXPIRED', remainingSeconds: 0 }
          : null
      );
      showToast('Scan stopped.', 'info');
    } catch (err) {
      showToast(sanitizeUiError(err, 'Failed to stop scan'), 'error');
    }
  }, [loadPredictions, showToast]);

  const handleContractSelectChange = (nextCt: ExactContractType) => {
    const found = CONTRACT_OPTIONS.find((c) => c.id === nextCt) || CONTRACT_OPTIONS[0];
    setSelectedExactContract(found.id);
    setAnalysisMode(found.mode);
    setBotContractChoice(found.id);
  };

  const handleDownloadXml = async (pred: QuantumPrediction) => {
    try {
      const token = getStoredToken();
      const resp = await fetch(`/api/quantum/predictions/${encodeURIComponent(pred.prediction_id)}/xml`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(body?.error || 'Signal expired — run a new scan');
      }
      const xmlText = await resp.text();
      const blob = new Blob([xmlText], { type: 'application/xml' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `signal_${pred.prediction_id}.xml`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported XML (${pred.prediction_id})`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'XML download failed', 'error');
      loadPredictions();
    }
  };

  const handleQuickContractExecute = async (contractType: string, side: string, barrierValue: string) => {
    const isExpiredGamble = Boolean(activePrediction && !isPredValid);
    setExecutingTrade(true);
    try {
      const stakeVal = Math.max(0.5, Number(quantumStake) || 1);
      const lockedMatchingPrediction =
        activePrediction && isPredValid && activePrediction.contract_type === contractType
          ? activePrediction
          : null;
      const resolvedDigitBarrier =
        lockedMatchingPrediction?.barrier !== undefined && String(lockedMatchingPrediction.barrier).trim() !== ''
          ? String(lockedMatchingPrediction.barrier).trim()
          : barrierValue !== undefined && String(barrierValue).trim() !== ''
            ? String(barrierValue).trim()
            : predictedDigitDisplay;
      await apiFetch('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          symbol: selectedSymbol,
          side,
          contractType,
          stake: stakeVal,
          barrier: resolvedDigitBarrier,
          originalPredictedDigit: isExpiredGamble ? '' : resolvedDigitBarrier,
          originalContractType: contractType,
          duration: botDuration,
          durationUnit: botDurationUnit,
          strategyKey: 'quantum_analyser',
          accountMode,
          isAnalyserSynced: Boolean(lockedMatchingPrediction),
          quantumPredictionId: lockedMatchingPrediction?.prediction_id || null,
          executionMode: accountMode === 'real' && activeConnectedAccount && !isDbLocked ? 'deriv' : 'virtual',
          connectedAccountId: activeConnectedAccount?.id || null,
        }),
      });
      await Promise.all([refreshOrders(), refreshAll(), loadSummary()]);
      showToast(`Executed ${contractType} ($${stakeVal.toFixed(2)}) on ${selectedSymbol}`, 'success');
    } catch (err) {
      showToast(sanitizeUiError(err, 'Execution failed'), 'error');
    } finally {
      setExecutingTrade(false);
    }
  };

  const handleQuickExecute = async (pred: QuantumPrediction) => {
    const predRemaining = Math.max(0, Math.floor((new Date(pred.expires_at).getTime() - Date.now()) / 1000));
    if (pred.validity_status !== 'VALID' || pred.execution_eligibility === 'EXPIRED' || predRemaining <= 0) {
      showToast('Signal expired — run a new 60s scan.', 'error');
      return;
    }
    setExecutingTrade(true);
    try {
      const stakeVal = Math.max(0.5, Number(quantumStake) || 1);
      const resolvedDigitBarrier = String(pred.barrier ?? '').trim();
      await apiFetch('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          symbol: pred.instrument || selectedSymbol,
          side: pred.contract_type,
          contractType: pred.contract_type,
          stake: stakeVal,
          barrier: resolvedDigitBarrier,
          originalPredictedDigit: resolvedDigitBarrier,
          originalContractType: pred.contract_type,
          duration: pred.duration || botDuration,
          durationUnit: pred.duration_unit || botDurationUnit,
          strategyKey: 'quantum_analyser',
          accountMode,
          isAnalyserSynced: true,
          quantumPredictionId: pred.prediction_id,
          executionMode: accountMode === 'real' && activeConnectedAccount && !isDbLocked ? 'deriv' : 'virtual',
          connectedAccountId: activeConnectedAccount?.id || null,
        }),
      });
      await Promise.all([refreshOrders(), refreshAll(), loadSummary()]);
      showToast(
        `Executed ${pred.contract_type} (${resolvedDigitBarrier}) ($${stakeVal.toFixed(2)}) on ${pred.instrument || selectedSymbol}`,
        'success'
      );
    } catch (err) {
      showToast(sanitizeUiError(err, 'Execution failed'), 'error');
    } finally {
      setExecutingTrade(false);
    }
  };

  const handleStartBot = async () => {
    setBotBusy(true);
    try {
      const cleanStake = Math.max(0.5, Number(quantumStake) || 1);
      const cleanTp = Math.max(0.5, Number(botTakeProfit) || 10);
      const cleanSl = Math.max(0.5, Number(botStopLoss) || 6);

      const resolvedCt =
        activePrediction && isPredValid
          ? activePrediction.contract_type
          : botContractChoice === 'AUTO'
            ? selectedExactContract || 'DIGITMATCH'
            : botContractChoice;

      const resolvedDuration = resolvedCt === 'TICKHIGH' || resolvedCt === 'TICKLOW' ? 5 : botDuration;
      const resolvedBarrier =
        activePrediction && isPredValid && String(activePrediction.barrier ?? '').trim() !== ''
          ? String(activePrediction.barrier).trim()
          : String(discoveredDigit);

      const res = await apiFetch<{ telemetry: BotTelemetry }>('/api/bots/run', {
        method: 'POST',
        body: JSON.stringify({
          strategyName: botStrategyName || 'Quantum Strategy',
          strategyType: 'quantum_minimal_loss',
          symbol: activePrediction && isPredValid ? activePrediction.instrument || selectedSymbol : selectedSymbol,
          contractType: resolvedCt,
          contractSideMode: 'single',
          tradeSide: resolvedCt,
          baseStake: cleanStake,
          maxStake: Math.max(cleanStake, Number(botMaxStake) || cleanStake * 5),
          barrier: resolvedBarrier,
          targetDigit: resolvedBarrier,
          originalContractType: resolvedCt,
          duration: resolvedDuration,
          durationUnit: botDurationUnit,
          takeProfit: cleanTp,
          stopLoss: cleanSl,
          maxTrades: 3,
          executionIntervalMs: 3000,
          executionMode: accountMode === 'real' && activeConnectedAccount && !isDbLocked ? 'deriv' : 'virtual',
          connectedAccountId: activeConnectedAccount?.id || null,
          accountMode,
          executionSpeed: 'normal',
          analyserSync: Boolean(activePrediction && isPredValid),
          quantumPredictionId: activePrediction && isPredValid ? activePrediction.prediction_id : null,
        }),
      });
      updateDbotSettings({
        instrument: activePrediction && isPredValid ? activePrediction.instrument || selectedSymbol : selectedSymbol,
        contract_type: resolvedCt,
        target_digit: resolvedBarrier,
        stake_amount: cleanStake,
        max_stake: Math.max(cleanStake, Number(botMaxStake) || cleanStake * 5),
        take_profit: cleanTp,
        stop_loss: cleanSl,
        max_trades: 3,
        duration: resolvedDuration,
        duration_unit: botDurationUnit,
      }).catch(() => {});
      setBotTelemetry(res.telemetry || null);
      setBotTelemetryForMode(accountMode, res.telemetry || null);
      showToast(
        `Executor active: ${resolvedCt}${resolvedBarrier ? ` (${resolvedBarrier})` : ''} on ${selectedSymbol}`,
        'success'
      );
    } catch (err) {
      showToast(sanitizeUiError(err, 'Failed to start executor'), 'error');
    } finally {
      setBotBusy(false);
    }
  };

  const handleStopBot = async () => {
    setBotBusy(true);
    try {
      const res = await apiFetch<{ telemetry: BotTelemetry | null }>('/api/bots/stop', {
        method: 'POST',
        body: JSON.stringify({ accountMode }),
      });
      setBotTelemetry(res.telemetry || null);
      setBotTelemetryForMode(accountMode, res.telemetry || null);
      await Promise.all([refreshOrders(), refreshAll(), loadSummary()]);
      showToast('Executor stopped', 'info');
    } catch (err) {
      showToast(sanitizeUiError(err, 'Failed to stop executor'), 'error');
    } finally {
      setBotBusy(false);
    }
  };

  const handleAddJournalEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newJournalText.trim()) return;
    try {
      await apiFetch('/api/journal', {
        method: 'POST',
        body: JSON.stringify({
          symbol: selectedSymbol,
          side: activePrediction?.contract_type || selectedExactContract,
          strategy_key: 'quantum_analyser',
          timeframe: `${botDuration}${botDurationUnit}`,
          rationale: newJournalText.trim(),
          lessons: newJournalLessons.trim(),
          discipline_score: 9,
        }),
      });
      setNewJournalText('');
      setNewJournalLessons('');
      loadJournal();
      showToast('Saved entry', 'success');
    } catch (err) {
      showToast(sanitizeUiError(err, 'Could not save journal entry'), 'error');
    }
  };

  const handleDeleteJournalEntry = async (id: number) => {
    try {
      await apiFetch(`/api/journal/${id}`, { method: 'DELETE' });
      setJournalEntries((prev) => prev.filter((item) => item.id !== id));
    } catch {
      showToast('Failed to delete entry', 'error');
    }
  };

  // Active signal values
  const displayedPred = activePrediction;
  const remainingSecs = displayedPred
    ? Math.max(0, Math.floor((new Date(displayedPred.expires_at).getTime() - nowMs) / 1000))
    : 0;
  const isPredValid = Boolean(
    displayedPred &&
      displayedPred.validity_status === 'VALID' &&
      displayedPred.execution_eligibility !== 'EXPIRED' &&
      remainingSecs > 0
  );

  const displayedPct = displayedPred
    ? Number(displayedPred.probability).toFixed(1)
    : liveAnalytics.hasData
      ? liveAnalytics.matchesPct.toFixed(1)
      : '—';

  const selectedContractMeta =
    CONTRACT_OPTIONS.find((c) => c.id === selectedExactContract) || CONTRACT_OPTIONS[0];

  const displayedContract = displayedPred
    ? displayedPred.contract_type === 'DIGITDIFF'
      ? `DIFFERS ${displayedPred.barrier}`
      : displayedPred.contract_type === 'DIGITMATCH'
        ? `MATCHES ${displayedPred.barrier}`
        : displayedPred.contract_type === 'DIGITOVER'
          ? `OVER ${displayedPred.barrier}`
          : displayedPred.contract_type === 'DIGITUNDER'
            ? `UNDER ${displayedPred.barrier}`
            : displayedPred.contract_type === 'DIGITEVEN'
              ? 'EVEN'
              : displayedPred.contract_type === 'DIGITODD'
                ? 'ODD'
                : displayedPred.contract_type === 'CALL'
                  ? 'RISE'
                  : displayedPred.contract_type === 'PUT'
                    ? 'FALL'
                    : displayedPred.contract_type === 'TICKHIGH'
                      ? 'HIGH TICK'
                      : displayedPred.contract_type === 'TICKLOW'
                        ? 'LOW TICK'
                        : displayedPred.contract_type
    : `${selectedContractMeta.shortLabel} ${discoveredDigit}`;

  const predictedDigitDisplay =
    displayedPred?.barrier !== undefined && displayedPred.barrier !== ''
      ? displayedPred.barrier
      : String(discoveredDigit);
  const trendValue = scanTelemetry?.trend || liveAnalytics.trend;
  const momentumValue = scanTelemetry?.momentum || liveAnalytics.momentum;
  const volatilityValue = scanTelemetry?.volatility || liveAnalytics.volatility;
  const patternValue = scanTelemetry?.pattern || liveAnalytics.pattern;
  const distRows = scanTelemetry?.digitDistribution || liveAnalytics.dist;

  const summaryWinRate = Number(
    perfData?.combined?.winRatePct ??
      (botTelemetry && botTelemetry.tradesPlaced > 0
        ? (botTelemetry.wins / botTelemetry.tradesPlaced) * 100
        : 0)
  );
  const summaryTotalTrades = Number(
    perfData?.combined?.totalTrades ?? botTelemetry?.tradesPlaced ?? 0
  );
  const summaryNetPnl = Number(
    perfData?.combined?.netPnlUsd ?? botTelemetry?.realizedPnl ?? 0
  );

  const navItems: Array<{ id: QuantumNavTab; label: string; shortLabel: string; icon: React.ComponentType<any> }> = [
    { id: 'analysis', label: 'DQI Analyser', shortLabel: 'Analyser', icon: Cpu },
    { id: 'transactions', label: 'Transactions', shortLabel: 'Trades', icon: ArrowLeftRight },
    { id: 'journal', label: 'Journal', shortLabel: 'Journal', icon: BookOpen },
    { id: 'summary', label: 'Summary', shortLabel: 'Summary', icon: PieChart },
    { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: Settings },
  ];

  const recentOrders = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    return orders
      .filter((o) => (o.account_mode || (o.execution_mode === 'deriv' ? 'real' : 'demo')) === accountMode)
      .filter((o) => (txFilter === 'ALL' ? true : o.status === txFilter))
      .filter((o) =>
        q
          ? o.symbol.toLowerCase().includes(q) ||
            String(o.contract_type || '').toLowerCase().includes(q) ||
            String(o.barrier ?? '').toLowerCase().includes(q) ||
            String(o.quantum_prediction_id ?? '').toLowerCase().includes(q)
          : true
      )
      .slice(0, 50);
  }, [orders, accountMode, txFilter, txSearch]);

  const botRunning = Boolean(botTelemetry?.running);

  const countdownText = isPredValid
    ? `${Math.floor(remainingSecs / 60)}:${String(remainingSecs % 60).padStart(2, '0')}`
    : 'Expired';

  const scanClockText = `${String(Math.floor(scanSecondsLeft / 60)).padStart(2, '0')}:${String(
    scanSecondsLeft % 60
  ).padStart(2, '0')}`;

  // Circular SVG arc geometry for 60s scan progress ring
  const arcRadius = 64;
  const arcCircumference = 2 * Math.PI * arcRadius;
  const arcOffset = arcCircumference * (1 - (isScanning ? scanProgressPct : isPredValid ? 100 : 0) / 100);

  return (
    <div className="min-h-screen bg-[#F3F5F9] text-[#0F172A] flex flex-col overflow-x-hidden">
      {/* TOP BAR — Clean Standalone DQI Analyser Header */}
      <header className="bg-white border-b border-[#E2E8F0] h-16 px-4 lg:px-6 flex items-center justify-between shrink-0 z-30">
        <div className="flex items-center gap-3 min-w-0">
          <RoboticEyeMark active={isScanning} />
          <div className="min-w-0">
            <h1 className="font-display text-base sm:text-lg font-extrabold tracking-tight text-[#0F172A] leading-none truncate">
              DQI Analyser
            </h1>
            <div className="h-0.5 w-20 rounded-full bg-gradient-to-r from-[#10B981] via-[#38BDF8] to-[#E11D48] mt-1.5" />
          </div>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0 relative">
          <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                wsConnected ? 'bg-[#10B981] shadow-[0_0_8px_#10B981]' : isDbLocked ? 'bg-amber-500' : 'bg-[#EF4444]'
              }`}
            />
            <span className="font-semibold text-[#334155]">
              {wsConnected ? 'Live' : isDbLocked ? 'Sim' : 'Sync'}
            </span>
            <span className="text-[#CBD5E1]">|</span>
            <span className={accountMode === 'real' ? 'text-[#059669] font-bold' : 'text-amber-600 font-bold'}>
              {accountMode === 'real' ? 'Real' : 'Demo'}
            </span>
            <span className="font-mono-num font-bold text-[#0F172A]">{formatMoney(optionsBal)}</span>
          </div>

          <button
            type="button"
            onClick={() => setProfileMenuOpen((v) => !v)}
            aria-label="Account controls"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] transition-colors cursor-pointer"
          >
            <span className="w-6 h-6 rounded-full bg-[#0F172A] text-white flex items-center justify-center">
              <User className="w-3.5 h-3.5" />
            </span>
            <ChevronDown className="w-3.5 h-3.5 text-[#64748B] hidden sm:block" />
          </button>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="Toggle navigation menu"
            className="lg:hidden p-2 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] cursor-pointer"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>

          {profileMenuOpen && (
            <div className="absolute right-0 top-12 w-60 rounded-xl bg-white border border-[#E2E8F0] shadow-xl p-3 space-y-2.5 z-50">
              <div className="px-2 py-1.5 border-b border-[#F1F5F9]">
                <p className="text-xs font-bold text-[#0F172A] truncate">{user?.full_name || 'Operator'}</p>
                <p className="text-[11px] text-[#64748B] truncate">{user?.email}</p>
                <p className="text-[11px] font-mono-num text-[#0F172A] mt-1 sm:hidden">
                  {accountMode.toUpperCase()} · {formatMoney(optionsBal)}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setAccountMode('demo')}
                  className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                    accountMode === 'demo' ? 'bg-[#E11D48] text-white' : 'bg-[#F1F5F9] text-[#475569]'
                  }`}
                >
                  Demo
                </button>
                <button
                  type="button"
                  onClick={() => setAccountMode('real')}
                  className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                    accountMode === 'real' ? 'bg-[#10B981] text-white' : 'bg-[#F1F5F9] text-[#475569]'
                  }`}
                >
                  Real
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen(false);
                  logout();
                }}
                className="w-full px-3 py-2 rounded-lg bg-[#FFF1F2] hover:bg-[#FFE4E6] text-xs font-semibold text-[#E11D48] text-left cursor-pointer"
              >
                Log out
              </button>
            </div>
          )}
        </div>
      </header>

      {/* MOBILE DRAWER MENU */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-slate-950/50" onClick={() => setMobileMenuOpen(false)}>
          <div
            onClick={(e) => e.stopPropagation()}
            className="ml-auto w-72 h-full bg-white border-l border-[#E2E8F0] p-5 flex flex-col justify-between"
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <RoboticEyeMark active={isScanning} />
                  <span className="font-display font-bold text-sm text-[#0F172A]">DQI Analyser</span>
                </div>
                <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-1 text-[#64748B]">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
                <p className="text-xs font-bold text-[#0F172A] truncate">{user?.full_name || 'Operator'}</p>
                <p className="text-[11px] font-mono-num text-[#64748B] mt-0.5">
                  {accountMode.toUpperCase()} · {formatMoney(optionsBal)}
                </p>
                <div className="grid grid-cols-2 gap-1.5 mt-2.5">
                  <button
                    type="button"
                    onClick={() => setAccountMode('demo')}
                    className={`py-1.5 rounded-lg text-xs font-semibold ${
                      accountMode === 'demo' ? 'bg-[#E11D48] text-white' : 'bg-white border border-[#E2E8F0] text-[#475569]'
                    }`}
                  >
                    Demo
                  </button>
                  <button
                    type="button"
                    onClick={() => setAccountMode('real')}
                    className={`py-1.5 rounded-lg text-xs font-semibold ${
                      accountMode === 'real' ? 'bg-[#10B981] text-white' : 'bg-white border border-[#E2E8F0] text-[#475569]'
                    }`}
                  >
                    Real
                  </button>
                </div>
              </div>

              <nav className="space-y-1">
                {navItems.map((it) => {
                  const Icon = it.icon;
                  const active = navTab === it.id;
                  return (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => {
                        setNavTab(it.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full px-3 py-2.5 rounded-lg flex items-center gap-3 text-sm font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#FFF1F2] text-[#E11D48] border border-[#FECDD3]'
                          : 'text-[#334155] hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <Icon className={`w-4 h-4 ${active ? 'text-[#E11D48]' : 'text-[#64748B]'}`} />
                      <span>{it.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            <button
              type="button"
              onClick={logout}
              className="w-full py-2.5 rounded-lg bg-[#FFF1F2] text-[#E11D48] text-xs font-bold cursor-pointer"
            >
              Log out
            </button>
          </div>
        </div>
      )}

      {/* MAIN SHELL */}
      <div className="flex-1 flex w-full pb-16 lg:pb-0">
        {/* DESKTOP LEFT SIDEBAR */}
        <aside className="hidden lg:flex flex-col justify-between w-[216px] shrink-0 bg-white border-r border-[#E2E8F0] py-4 px-3">
          <nav className="space-y-1">
            {navItems.map((it) => {
              const Icon = it.icon;
              const active = navTab === it.id;
              return (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => setNavTab(it.id)}
                  className={`w-full px-3.5 py-2.5 rounded-xl flex items-center gap-3 text-[13px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#FFF1F2] text-[#E11D48] border border-[#FECDD3]'
                      : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A] border border-transparent'
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#E11D48]' : 'text-[#64748B]'}`} />
                  <span className="truncate">{it.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Compact Robotic Telemetry Module */}
          <div className="rounded-xl bg-[#0F172A] border border-[#1E293B] p-3.5 space-y-2.5 text-white">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
                Auto Cycle
              </span>
              <button
                type="button"
                onClick={() => setAutoScanEnabled((v) => !v)}
                aria-label="Toggle auto scan cycle"
                className={`w-10 h-5 rounded-full transition-colors p-0.5 cursor-pointer ${
                  autoScanEnabled ? 'bg-[#10B981]' : 'bg-[#334155]'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-white transition-transform shadow ${
                    autoScanEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono-num">
              <span className="text-[#94A3B8]">Window</span>
              <span className="text-[#10B981] font-bold">60s Scan</span>
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono-num">
              <span className="text-[#94A3B8]">Feed</span>
              <span className="text-[#38BDF8] font-bold">{liveAnalytics.sampleSize} ticks</span>
            </div>
          </div>
        </aside>

        {/* MAIN STAGE */}
        <main className="flex-1 min-w-0 p-3 sm:p-5 lg:p-6 flex flex-col justify-between gap-4 max-w-[1440px]">
          {navTab === 'analysis' && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                {/* LEFT COLUMN: ROBOTIC 60s SCANNER & SIGNAL CORE + LIVE SPOT + CHART */}
                <div className="lg:col-span-8 space-y-4 min-w-0">
                  {/* MACHINE SCANNER & SIGNAL CORE */}
                  <section className="rounded-2xl bg-[#0F172A] text-white border border-[#1E293B] shadow-[0_12px_34px_rgba(15,23,42,0.22)] overflow-hidden relative">
                    {/* Top Glowing Telemetry Beam */}
                    <div className="h-1 bg-gradient-to-r from-[#10B981] via-[#38BDF8] to-[#E11D48] relative overflow-hidden">
                      {isScanning && (
                        <div className="animate-dqi-beam absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/80 to-transparent" />
                      )}
                    </div>

                    <div className="p-4 sm:p-5 space-y-4">
                      {/* Machine Top Header */}
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                              isScanning
                                ? 'bg-[#10B981] shadow-[0_0_12px_#10B981] animate-ping'
                                : isPredValid
                                  ? 'bg-[#FACC15] shadow-[0_0_10px_#FACC15]'
                                  : 'bg-[#38BDF8] shadow-[0_0_10px_#38BDF8]'
                            }`}
                          />
                          <h2 className="font-display text-sm sm:text-base font-extrabold uppercase tracking-wider text-white truncate">
                            DQI Market Scanner
                          </h2>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="font-mono-num text-xs font-bold text-[#38BDF8]">
                            {isScanning ? `SCANNING ${scanClockText}` : '60S CYCLE'}
                          </span>
                          <button
                            type="button"
                            disabled={isScanning}
                            onClick={handleRandomMarketScan}
                            className="px-3 py-1.5 rounded-lg bg-[#1E293B] hover:bg-[#334155] border border-[#334155] text-xs font-bold text-[#38BDF8] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                          >
                            <Shuffle className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                            <span>Random</span>
                          </button>
                        </div>
                      </div>

                      {/* Compact Machine Control Deck: Market | Contract Selection Box | Stake | Ticks */}
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                        {/* Market Instrument */}
                        <div className="sm:col-span-4 rounded-xl bg-[#111827] border border-[#1E293B] p-2.5">
                          <label className="block text-[10px] font-bold uppercase tracking-wider text-[#94A3B8] mb-1">
                            Market
                          </label>
                          <div className="flex items-center gap-2">
                            <BotInstrumentIcon symbol={selectedSymbol} size="sm" />
                            <select
                              value={selectedSymbol}
                              onChange={(e) => setSelectedSymbol(e.target.value)}
                              aria-label="Market instrument"
                              className="flex-1 min-w-0 bg-transparent text-xs font-bold text-white outline-none cursor-pointer"
                            >
                              {instruments.map((inst) => (
                                <option key={inst.symbol} value={inst.symbol} className="bg-[#0F172A] text-white">
                                  {inst.display_name}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        {/* Stacked Contract Selection Box (Not displayed one-by-one) */}
                        <div className="sm:col-span-4 rounded-xl bg-[#111827] border border-[#1E293B] focus-within:border-[#10B981] p-2.5">
                          <label className="block text-[10px] font-bold uppercase tracking-wider text-[#94A3B8] mb-1">
                            Contract Type
                          </label>
                          <div className="flex items-center gap-2">
                            <BotContractTypeIcon
                              contractType={selectedExactContract}
                              barrier={predictedDigitDisplay}
                              className="w-4 h-4 shrink-0"
                            />
                            <select
                              value={selectedExactContract}
                              onChange={(e) => handleContractSelectChange(e.target.value as ExactContractType)}
                              aria-label="Contract type selection"
                              className="flex-1 min-w-0 bg-transparent text-xs font-bold text-[#10B981] outline-none cursor-pointer"
                            >
                              {CONTRACT_OPTIONS.map((c) => (
                                <option key={c.id} value={c.id} className="bg-[#0F172A] text-white">
                                  {c.title}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        {/* Stake */}
                        <div className="sm:col-span-2 rounded-xl bg-[#111827] border border-[#1E293B] p-2.5">
                          <label className="block text-[10px] font-bold uppercase tracking-wider text-[#94A3B8] mb-1">
                            Stake ($)
                          </label>
                          <div className="flex items-center">
                            <span className="text-xs font-mono-num text-[#64748B] mr-1">$</span>
                            <input
                              type="number"
                              min="0.5"
                              step="0.5"
                              value={quantumStake}
                              onChange={(e) => setQuantumStake(e.target.value)}
                              aria-label="Stake USD"
                              className="w-full bg-transparent text-xs sm:text-sm font-mono-num font-bold text-white outline-none"
                            />
                          </div>
                        </div>

                        {/* Ticks */}
                        <div className="sm:col-span-2 rounded-xl bg-[#111827] border border-[#1E293B] p-2.5">
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-[#94A3B8] mb-1">
                            Ticks
                          </span>
                          <div className="grid grid-cols-5 gap-1">
                            {[1, 2, 3, 4, 5].map((t) => {
                              const active =
                                (selectedExactContract === 'TICKHIGH' || selectedExactContract === 'TICKLOW'
                                  ? 5
                                  : botDuration) === t && botDurationUnit === 't';
                              return (
                                <button
                                  key={t}
                                  type="button"
                                  onClick={() => {
                                    setBotDuration(t);
                                    setBotDurationUnit('t');
                                  }}
                                  className={`py-1 rounded font-mono-num text-[11px] font-bold cursor-pointer transition-colors ${
                                    active
                                      ? 'bg-[#10B981] text-[#0F172A]'
                                      : 'bg-[#1E293B] text-[#94A3B8] hover:text-white'
                                  }`}
                                >
                                  {t}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      {/* ROBOTIC OPTICAL SCANNER + SIGNAL LOCK VAULT */}
                      <div className="relative rounded-2xl bg-[#111827] border border-[#1E293B] p-4 sm:p-5 overflow-hidden">
                        {/* Ambient machine glow */}
                        <div
                          className={`pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-80 h-48 rounded-full blur-3xl transition-opacity duration-500 ${
                            isScanning
                              ? 'bg-[#10B981]/20 opacity-100'
                              : isPredValid
                                ? 'bg-[#FACC15]/15 opacity-100'
                                : 'bg-[#38BDF8]/10 opacity-75'
                          }`}
                        />

                        {/* Corner machine reticles */}
                        <span className="pointer-events-none absolute top-2.5 left-2.5 w-3 h-3 border-t-2 border-l-2 border-[#38BDF8]/50" />
                        <span className="pointer-events-none absolute top-2.5 right-2.5 w-3 h-3 border-t-2 border-r-2 border-[#38BDF8]/50" />
                        <span className="pointer-events-none absolute bottom-2.5 left-2.5 w-3 h-3 border-b-2 border-l-2 border-[#38BDF8]/50" />
                        <span className="pointer-events-none absolute bottom-2.5 right-2.5 w-3 h-3 border-b-2 border-r-2 border-[#38BDF8]/50" />

                        <div className="relative z-10 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
                          {/* LEFT: ROBOTIC RADAR CORE & 60s COUNTDOWN / PREDICTED DIGIT */}
                          <div className="md:col-span-5 flex flex-col items-center justify-center py-1">
                            <div className="relative w-44 h-44 flex items-center justify-center">
                              {/* Outer rotating robotic dashed ring */}
                              <svg
                                viewBox="0 0 160 160"
                                className={`absolute inset-0 w-full h-full ${
                                  isScanning ? 'animate-dqi-spin-fast' : 'animate-dqi-spin'
                                }`}
                                fill="none"
                                aria-hidden="true"
                              >
                                <circle
                                  cx="80"
                                  cy="80"
                                  r="74"
                                  stroke={isScanning ? '#10B981' : '#38BDF8'}
                                  strokeOpacity="0.4"
                                  strokeWidth="1.5"
                                  strokeDasharray="6 6"
                                />
                                <path d="M80 2V12M80 148V158M2 80H12M148 80H158" stroke="#38BDF8" strokeWidth="2" strokeLinecap="round" />
                              </svg>

                              {/* Counter-rotating segmented arc ring */}
                              <svg
                                viewBox="0 0 160 160"
                                className={`absolute inset-0 w-full h-full ${isScanning ? 'animate-dqi-counter' : ''}`}
                                fill="none"
                                aria-hidden="true"
                              >
                                <circle
                                  cx="80"
                                  cy="80"
                                  r="56"
                                  stroke="#E11D48"
                                  strokeOpacity={isScanning ? '0.65' : '0.28'}
                                  strokeWidth="1.6"
                                  strokeDasharray="18 14"
                                />
                              </svg>

                              {/* Active 60s SVG Sweep Progress Ring */}
                              <svg viewBox="0 0 160 160" className="absolute inset-0 w-full h-full -rotate-90" fill="none" aria-hidden="true">
                                <circle cx="80" cy="80" r={arcRadius} stroke="#1E293B" strokeWidth="5" />
                                <circle
                                  cx="80"
                                  cy="80"
                                  r={arcRadius}
                                  stroke={isScanning ? '#10B981' : isPredValid ? '#FACC15' : '#38BDF8'}
                                  strokeWidth="5"
                                  strokeLinecap="round"
                                  strokeDasharray={arcCircumference}
                                  strokeDashoffset={arcOffset}
                                  className="transition-[stroke-dashoffset] duration-200"
                                  style={{
                                    filter: isScanning
                                      ? 'drop-shadow(0 0 8px rgba(16,185,129,0.7))'
                                      : isPredValid
                                        ? 'drop-shadow(0 0 8px rgba(250,204,21,0.65))'
                                        : 'none',
                                  }}
                                />
                              </svg>

                              {/* Center Robotic Chamber */}
                              {isScanning ? (
                                <div className="relative z-10 w-24 h-24 rounded-2xl bg-[#0F172A] border border-[#10B981]/60 shadow-[0_0_28px_rgba(16,185,129,0.3)] flex flex-col items-center justify-center">
                                  <span className="font-mono-num text-[10px] font-bold uppercase tracking-widest text-[#10B981]">
                                    {scanProgressPct}%
                                  </span>
                                  <span className="font-mono-num text-4xl font-black text-[#FACC15] leading-none my-0.5">
                                    {simScanningDigit}
                                  </span>
                                  <span className="font-mono-num text-[11px] font-bold text-[#38BDF8]">
                                    {scanClockText}
                                  </span>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setPredictedPopupOpen(true)}
                                  title="Expand signal"
                                  className="relative z-10 w-24 h-24 rounded-2xl border-2 border-[#FACC15] bg-[#0F172A] shadow-[0_0_32px_rgba(250,204,21,0.28)] flex flex-col items-center justify-center hover:scale-[1.03] transition-transform cursor-pointer"
                                >
                                  <span className="font-mono-num text-5xl font-black text-[#FACC15] leading-none">
                                    {predictedDigitDisplay}
                                  </span>
                                  <span className="absolute -top-2.5 -right-2.5 w-6 h-6 rounded-full bg-[#10B981] text-white flex items-center justify-center shadow-[0_0_12px_rgba(16,185,129,0.8)]">
                                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                                  </span>
                                </button>
                              )}
                            </div>
                          </div>

                          {/* RIGHT: SIGNAL READOUT + 0-9 DIGIT MATRIX */}
                          <div className="md:col-span-7 space-y-3.5 min-w-0">
                            {/* Signal Header & Metrics */}
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#1E293B]">
                              <div className="flex items-center gap-2 min-w-0">
                                <BotContractTypeIcon
                                  contractType={displayedPred?.contract_type || selectedExactContract}
                                  barrier={predictedDigitDisplay}
                                  className="w-5 h-5 shrink-0"
                                />
                                <span className="font-display text-lg font-extrabold tracking-wide text-[#10B981] truncate">
                                  {isScanning ? `SCANNING ${selectedContractMeta.shortLabel}` : displayedContract}
                                </span>
                              </div>

                              <div className="flex items-center gap-3 font-mono-num text-xs shrink-0">
                                <span className="text-white font-bold">{displayedPct}%</span>
                                <span className={isPredValid ? 'text-[#10B981] font-bold' : 'text-[#94A3B8]'}>
                                  {isScanning ? scanClockText : isPredValid ? countdownText : 'Idle'}
                                </span>
                              </div>
                            </div>

                            {/* Live Moving Spot Strip */}
                            <div className="flex items-center justify-between text-xs font-mono-num">
                              <span className="text-[#94A3B8]">
                                Spot:{' '}
                                <strong className="text-white">
                                  {isScanning && simMarketSpot !== null
                                    ? simMarketSpot.toFixed(decimals)
                                    : liveAnalytics.hasData
                                      ? liveAnalytics.latestPrice.toFixed(decimals)
                                      : '—'}
                                </strong>
                              </span>
                              <span className="text-[#94A3B8]">
                                Tick:{' '}
                                <strong className="text-[#E11D48]">
                                  {isScanning ? simScanningDigit : liveAnalytics.lastDigit}
                                </strong>
                              </span>
                              <span className="text-[#94A3B8]">
                                E/O:{' '}
                                <strong className="text-[#38BDF8]">
                                  {liveAnalytics.evenPct.toFixed(0)}/{liveAnalytics.oddPct.toFixed(0)}%
                                </strong>
                              </span>
                            </div>

                            {/* 0-9 Glowing Digit Matrix */}
                            <div className="grid grid-cols-5 sm:grid-cols-10 gap-1.5">
                              {distRows.map((row) => {
                                const isTarget = String(row.digit) === predictedDigitDisplay && !isScanning;
                                const isScanHit = isScanning && row.digit === simScanningDigit;
                                const isLiveLast = !isScanning && row.digit === liveAnalytics.lastDigit;
                                return (
                                  <div
                                    key={row.digit}
                                    className={`rounded-lg py-1.5 px-1 border text-center transition-all ${
                                      isTarget
                                        ? 'bg-[#FACC15]/15 border-[#FACC15] shadow-[0_0_14px_rgba(250,204,21,0.3)]'
                                        : isScanHit
                                          ? 'bg-[#10B981]/20 border-[#10B981] shadow-[0_0_12px_rgba(16,185,129,0.35)]'
                                          : isLiveLast
                                            ? 'bg-[#E11D48]/15 border-[#E11D48]/80'
                                            : 'bg-[#0F172A] border-[#1E293B]'
                                    }`}
                                  >
                                    <span
                                      className={`block font-mono-num text-xs font-extrabold ${
                                        isTarget
                                          ? 'text-[#FACC15]'
                                          : isScanHit
                                            ? 'text-[#10B981]'
                                            : isLiveLast
                                              ? 'text-[#FF444F]'
                                              : 'text-white'
                                      }`}
                                    >
                                      {row.digit}
                                    </span>
                                    <span className="block font-mono-num text-[9px] text-[#94A3B8]">
                                      {row.pct.toFixed(0)}%
                                    </span>
                                  </div>
                                );
                              })}
                            </div>

                            {/* Live Moving Tick Tape (10 slots) */}
                            {isScanning && simTickTape.length > 0 ? (
                              <div className="grid grid-cols-10 gap-1">
                                {simTickTape.map((digitVal, idx) => {
                                  const isLead = idx === simTickTape.length - 1;
                                  return (
                                    <div
                                      key={`sim-${idx}`}
                                      className={`py-1 rounded border text-center font-mono-num text-xs font-extrabold ${
                                        isLead
                                          ? 'bg-[#10B981]/20 border-[#10B981] text-[#10B981] shadow-[0_0_10px_rgba(16,185,129,0.4)]'
                                          : 'bg-[#0F172A] border-[#1E293B] text-[#CBD5E1]'
                                      }`}
                                    >
                                      {digitVal}
                                    </div>
                                  );
                                })}
                              </div>
                            ) : ticksLoading && liveAnalytics.recentSequence.length === 0 ? (
                              <div className="grid grid-cols-10 gap-1">
                                {Array.from({ length: 10 }).map((_, idx) => (
                                  <div key={idx} className="h-7 rounded bg-[#1E293B] animate-pulse" />
                                ))}
                              </div>
                            ) : (
                              liveAnalytics.recentSequence.length > 0 && (
                                <div className="grid grid-cols-10 gap-1">
                                  {liveAnalytics.recentSequence.map((item) => {
                                    const isDiscovered = String(item.digit) === predictedDigitDisplay;
                                    return (
                                      <div
                                        key={`${item.seqIndex}-${item.digit}`}
                                        className={`py-1 rounded border text-center font-mono-num text-xs font-extrabold ${
                                          item.isLatest
                                            ? 'bg-[#10B981]/20 border-[#10B981] text-[#10B981] shadow-[0_0_10px_rgba(16,185,129,0.3)]'
                                            : isDiscovered
                                              ? 'bg-[#FACC15]/10 border-[#FACC15]/50 text-[#FACC15]'
                                              : 'bg-[#0F172A] border-[#1E293B] text-[#94A3B8]'
                                        }`}
                                      >
                                        {item.digit}
                                      </div>
                                    );
                                  })}
                                </div>
                              )
                            )}
                          </div>
                        </div>
                      </div>

                      {/* PRIMARY ACTION BAR */}
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          disabled={isScanning}
                          onClick={() => executeQuantumScan(false)}
                          className="flex-1 min-w-[180px] h-11 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white font-display text-xs sm:text-sm font-extrabold uppercase tracking-wider inline-flex items-center justify-center gap-2 shadow-[0_0_22px_rgba(16,185,129,0.3)] cursor-pointer disabled:opacity-75"
                        >
                          {isScanning ? (
                            <>
                              <RefreshCw className="w-4 h-4 animate-spin" />
                              <span>Scanning ({scanClockText})</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-4 h-4 fill-white" />
                              <span>Start 60s Scan ({selectedContractMeta.title})</span>
                            </>
                          )}
                        </button>

                        {isScanning && (
                          <button
                            type="button"
                            onClick={handleStopAnalysis}
                            className="h-11 px-4 rounded-xl bg-[#1E293B] hover:bg-[#334155] border border-[#E11D48] text-white text-xs font-extrabold uppercase inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                          >
                            <Square className="w-3.5 h-3.5 fill-[#E11D48] text-[#E11D48]" />
                            <span>Stop</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={executingTrade || !liveAnalytics.hasData || isScanning}
                          onClick={() =>
                            displayedPred && isPredValid
                              ? handleQuickExecute(displayedPred)
                              : handleQuickContractExecute(
                                  selectedExactContract,
                                  selectedExactContract,
                                  predictedDigitDisplay
                                )
                          }
                          className="h-11 px-4 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-extrabold uppercase inline-flex items-center gap-1.5 shadow-[0_0_18px_rgba(225,29,72,0.28)] cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          <Activity className="w-3.5 h-3.5" />
                          <span>{executingTrade ? 'Executing...' : 'Execute'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setDetailsOpen(true)}
                          className="h-11 px-3.5 rounded-xl bg-[#111827] hover:bg-[#1E293B] border border-[#334155] text-[#38BDF8] text-xs font-bold cursor-pointer shrink-0"
                        >
                          Details
                        </button>

                        {displayedPred && (
                          <button
                            type="button"
                            onClick={() => handleDownloadXml(displayedPred)}
                            aria-label="Download XML"
                            className="h-11 px-3 rounded-xl bg-[#111827] hover:bg-[#1E293B] border border-[#334155] text-[#CBD5E1] text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>XML</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </section>

                  {/* VOLATILITY & LIVE SPOT TELEMETRY */}
                  <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-8 h-8 rounded-xl bg-[#FFF1F2] text-[#E11D48] flex items-center justify-center shrink-0">
                        <Gauge className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="font-display text-sm sm:text-base font-extrabold text-[#0F172A] truncate">
                          {activeInst?.display_name || selectedSymbol}
                        </p>
                        <p className="text-[11px] text-[#64748B] truncate">
                          {trendValue} · {momentumValue} · {volatilityValue}
                        </p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="font-mono-num text-xl sm:text-2xl font-extrabold text-[#0F172A] leading-none">
                        {liveAnalytics.hasData ? liveAnalytics.latestPrice.toFixed(decimals) : '—'}
                      </p>
                      <p className="text-[11px] text-[#64748B] mt-1 font-mono-num">
                        Digit <strong className="text-[#E11D48]">{liveAnalytics.lastDigit}</strong>
                      </p>
                    </div>
                  </section>

                  {/* LIVE CANDLESTICK CHART */}
                  <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <BotInstrumentIcon symbol={selectedSymbol} size="sm" />
                        <span className="font-bold text-[#0F172A]">{activeInst?.display_name || selectedSymbol}</span>
                        <span className="text-[#CBD5E1]">·</span>
                        <span className="text-[#64748B]">1m</span>
                      </div>
                      <span className="text-[#64748B] font-mono-num">
                        {patternValue}
                      </span>
                    </div>

                    <div className="relative h-[230px] w-full rounded-xl overflow-hidden border border-[#E2E8F0] bg-[#0F172A]">
                      <div ref={chartContainerRef} className="w-full h-full" />
                      {candlesLoading && candles.length === 0 && (
                        <div className="absolute inset-0 flex items-center justify-center text-xs text-[#94A3B8] bg-[#0F172A]/80">
                          Loading market feed...
                        </div>
                      )}
                    </div>
                  </section>
                </div>

                {/* RIGHT COLUMN: INDEPENDENT AUTO EXECUTOR PANEL */}
                <aside
                  id="quantum-dbot-panel"
                  className="lg:col-span-4 rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4 sm:p-5 space-y-4"
                >
                  <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#F1F5F9]">
                    <div className="flex items-center gap-3 min-w-0">
                      <ExecutorBotIcon running={botRunning} />
                      <div className="min-w-0">
                        <h2 className="font-display text-base font-extrabold text-[#0F172A] leading-tight truncate">
                          Auto Executor
                        </h2>
                        <p className="text-xs font-mono-num text-[#64748B] truncate">
                          {accountMode === 'real' ? 'Real' : 'Demo'} · {isPredValid ? `${countdownText}` : 'Standby'}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={botBusy}
                      onClick={() => (botRunning ? handleStopBot() : handleStartBot())}
                      aria-label={botRunning ? 'Stop executor' : 'Start executor'}
                      className={`w-12 h-6 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 disabled:opacity-60 ${
                        botRunning ? 'bg-[#10B981]' : 'bg-[#CBD5E1]'
                      }`}
                    >
                      <span
                        className={`block w-5 h-5 rounded-full bg-white transition-transform shadow ${
                          botRunning ? 'translate-x-6' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-[#334155] mb-1.5">Strategy</label>
                    <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] focus-within:border-[#E11D48]">
                      <BarChart2 className="w-4 h-4 text-[#E11D48] shrink-0" />
                      <select
                        value={botStrategyName}
                        onChange={(e) => setBotStrategyName(e.target.value)}
                        aria-label="Executor strategy"
                        className="flex-1 min-w-0 bg-transparent text-xs sm:text-sm font-semibold text-[#0F172A] outline-none cursor-pointer"
                      >
                        <option value="Quantum Strategy">DQI Matrix</option>
                        {botStrategies.map((s) => (
                          <option key={s.id} value={s.name}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-[#334155] mb-1.5">Contract Selection</label>
                    <select
                      value={botContractChoice}
                      onChange={(e) => {
                        const val = e.target.value as BotContractChoice;
                        setBotContractChoice(val);
                        if (val !== 'AUTO') {
                          handleContractSelectChange(val);
                        }
                      }}
                      aria-label="Executor contract selection"
                      className="w-full px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-xs sm:text-sm font-semibold text-[#0F172A] outline-none focus:border-[#E11D48] cursor-pointer"
                    >
                      <option value="DIGITMATCH">Matches ({predictedDigitDisplay})</option>
                      <option value="DIGITDIFF">Differs ({predictedDigitDisplay})</option>
                      <option value="DIGITEVEN">Even</option>
                      <option value="DIGITODD">Odd</option>
                      <option value="DIGITOVER">Over ({predictedDigitDisplay})</option>
                      <option value="DIGITUNDER">Under ({predictedDigitDisplay})</option>
                      <option value="CALL">Rise</option>
                      <option value="PUT">Fall</option>
                      <option value="TICKHIGH">High Tick (5 Ticks)</option>
                      <option value="TICKLOW">Low Tick (5 Ticks)</option>
                    </select>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-xs font-bold text-[#334155]">Stake (USD)</label>
                      <div className="flex items-center gap-1">
                        {['1', '2', '5', '10'].map((amt) => (
                          <button
                            key={amt}
                            type="button"
                            onClick={() => setQuantumStake(amt)}
                            className={`px-2 py-0.5 rounded-md text-[10px] font-mono-num font-bold cursor-pointer ${
                              quantumStake === amt
                                ? 'bg-[#0F172A] text-white'
                                : 'bg-[#F1F5F9] text-[#64748B] hover:text-[#0F172A]'
                            }`}
                          >
                            ${amt}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] focus-within:border-[#E11D48]">
                      <span className="text-sm font-mono-num text-[#64748B] mr-1">$</span>
                      <input
                        type="number"
                        min="0.5"
                        step="0.5"
                        value={quantumStake}
                        onChange={(e) => setQuantumStake(e.target.value)}
                        aria-label="Executor stake USD"
                        className="w-full bg-transparent text-sm font-mono-num font-bold text-[#0F172A] outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#334155] mb-1.5">Take Profit</label>
                      <input
                        type="number"
                        min="0.5"
                        step="0.5"
                        value={botTakeProfit}
                        onChange={(e) => setBotTakeProfit(e.target.value)}
                        aria-label="Take profit USD"
                        className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-mono-num font-bold text-[#059669] outline-none focus:border-[#E11D48]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#334155] mb-1.5">Stop Loss</label>
                      <input
                        type="number"
                        min="0.5"
                        step="0.5"
                        value={botStopLoss}
                        onChange={(e) => setBotStopLoss(e.target.value)}
                        aria-label="Stop loss USD"
                        className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-mono-num font-bold text-[#E11D48] outline-none focus:border-[#E11D48]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#334155] mb-1.5">Max Stake</label>
                      <input
                        type="number"
                        min="0.5"
                        step="0.5"
                        value={botMaxStake}
                        onChange={(e) => setBotMaxStake(e.target.value)}
                        aria-label="Max stake USD"
                        className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-mono-num font-bold text-[#0F172A] outline-none focus:border-[#E11D48]"
                      />
                    </div>
                  </div>

                  {botRunning ? (
                    <button
                      type="button"
                      disabled={botBusy}
                      onClick={handleStopBot}
                      className="w-full h-12 rounded-xl bg-[#0F172A] hover:bg-[#1E293B] border border-[#E11D48] text-white font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                    >
                      <Square className="w-4 h-4 fill-[#E11D48] text-[#E11D48]" />
                      <span>{botBusy ? 'Stopping...' : 'Stop Auto-Run'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={botBusy}
                      onClick={handleStartBot}
                      className="w-full h-12 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] text-white font-bold text-sm inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer disabled:opacity-60"
                    >
                      <Play className="w-4 h-4 fill-white" />
                      <span>{botBusy ? 'Starting...' : 'Start Auto-Run'}</span>
                    </button>
                  )}

                  {botTelemetry && (botTelemetry.running || botTelemetry.tradesPlaced > 0) && (
                    <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-[#64748B]">Progress</span>
                        <span className="font-mono-num font-bold text-[#0F172A]">
                          {botTelemetry.wins + botTelemetry.losses} / {Math.min(3, botTelemetry.maxTrades || 3)} ({botTelemetry.wins}W / {botTelemetry.losses}L)
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[#64748B]">Next Stake</span>
                        <span className="font-mono-num font-bold text-[#0F172A]">
                          ${Number(botTelemetry.nextStake ?? botTelemetry.currentStake ?? quantumStake).toFixed(2)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[#64748B]">Session P/L</span>
                        <span
                          className={`font-mono-num font-bold ${
                            botTelemetry.realizedPnl >= 0 ? 'text-[#059669]' : 'text-[#E11D48]'
                          }`}
                        >
                          {botTelemetry.realizedPnl >= 0 ? '+' : ''}$
                          {Number(botTelemetry.realizedPnl || 0).toFixed(2)}
                        </span>
                      </div>
                    </div>
                  )}
                </aside>
              </div>

              {/* BOTTOM 4-COLUMN PERFORMANCE SUMMARY STRIP */}
              <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm px-4 sm:px-6 py-3.5 grid grid-cols-2 lg:grid-cols-4 gap-4 items-center">
                <div className="flex items-center gap-3 lg:border-r lg:border-[#E2E8F0] lg:pr-4">
                  <div className="w-10 h-10 rounded-xl bg-amber-50 flex items-center justify-center text-amber-500 shrink-0">
                    <Trophy className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-xs text-[#64748B]">Win Rate</p>
                    <p className="font-mono-num text-xl sm:text-2xl font-extrabold text-[#0F172A] leading-tight">
                      {summaryWinRate.toFixed(0)}%
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 lg:border-r lg:border-[#E2E8F0] lg:pr-4">
                  <div className="w-10 h-10 rounded-xl bg-[#F1F5F9] flex items-center justify-center text-[#0F172A] shrink-0">
                    <BarChart2 className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-xs text-[#64748B]">Total Trades</p>
                    <p className="font-mono-num text-xl sm:text-2xl font-extrabold text-[#0F172A] leading-tight">
                      {summaryTotalTrades}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 lg:border-r lg:border-[#E2E8F0] lg:pr-4">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      summaryNetPnl >= 0 ? 'bg-[#ECFDF5] text-[#059669]' : 'bg-[#FFF1F2] text-[#E11D48]'
                    }`}
                  >
                    <CircleDollarSign className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-xs text-[#64748B]">Profit / Loss</p>
                    <p
                      className={`font-mono-num text-xl sm:text-2xl font-extrabold leading-tight ${
                        summaryNetPnl >= 0 ? 'text-[#059669]' : 'text-[#E11D48]'
                      }`}
                    >
                      {summaryNetPnl >= 0 ? '+' : '-'}${Math.abs(summaryNetPnl).toFixed(2)}
                    </p>
                  </div>
                </div>

                <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                        botRunning ? 'bg-[#10B981]' : 'bg-[#94A3B8]'
                      }`}
                    />
                    <div className="min-w-0">
                      <p className="text-[11px] text-[#64748B] leading-none">Status</p>
                      <p
                        className={`text-sm font-bold mt-1 leading-none truncate ${
                          botRunning ? 'text-[#059669]' : 'text-[#0F172A]'
                        }`}
                      >
                        {botRunning ? 'Running' : 'Standby'}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={botBusy}
                    onClick={() => (botRunning ? handleStopBot() : handleStartBot())}
                    aria-label={botRunning ? 'Pause executor' : 'Start executor'}
                    className="w-8 h-8 rounded-full bg-[#0F172A] hover:bg-[#1E293B] text-white flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    {botRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </section>
            </>
          )}

          {/* TRANSACTIONS VIEW */}
          {navTab === 'transactions' && (
            <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-base font-extrabold text-[#0F172A]">
                  Transactions ({accountMode.toUpperCase()})
                </h2>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                    <Search className="w-3.5 h-3.5 text-[#64748B]" />
                    <input
                      type="text"
                      value={txSearch}
                      onChange={(e) => setTxSearch(e.target.value)}
                      placeholder="Filter..."
                      className="bg-transparent text-xs text-[#0F172A] outline-none w-28 sm:w-36"
                    />
                  </div>

                  <div className="flex items-center gap-1 p-1 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                    {(['ALL', 'OPEN', 'CLOSED'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setTxFilter(st)}
                        className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                          txFilter === st ? 'bg-[#E11D48] text-white' : 'text-[#64748B] hover:text-[#0F172A]'
                        }`}
                      >
                        {st}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => refreshOrders()}
                    className="px-3 py-1.5 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Refresh
                  </button>
                </div>
              </div>

              {recentOrders.length === 0 ? (
                <div className="py-12 text-center space-y-3">
                  <p className="text-xs text-[#64748B]">No transactions yet.</p>
                  <button
                    type="button"
                    onClick={() => setNavTab('analysis')}
                    className="px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-xs font-bold text-white cursor-pointer"
                  >
                    Back to Analyser
                  </button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                        <th className="py-2.5 pr-3 font-semibold">Symbol</th>
                        <th className="py-2.5 pr-3 font-semibold">Contract</th>
                        <th className="py-2.5 pr-3 font-semibold">Stake</th>
                        <th className="py-2.5 pr-3 font-semibold">Entry / Exit</th>
                        <th className="py-2.5 pr-3 font-semibold">Status</th>
                        <th className="py-2.5 text-right font-semibold">P/L</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5F9]">
                      {recentOrders.map((o) => {
                        const isOpen = o.status === 'OPEN';
                        const pnl = Number(o.net_profit ?? o.pnl ?? 0);
                        const origContract = o.original_contract_type || o.contract_type;
                        const actualDigit = String(o.actual_settlement_digit || '').trim();
                        const settleStatus =
                          o.settlement_status ||
                          (isOpen ? 'PROCESSING' : pnl > 0 ? 'WON' : 'LOST');
                        const { entrySpot, exitSpot } = resolveTransactionDisplaySpots({
                          entryPrice: o.entry_price,
                          exitPrice: o.exit_price ?? o.current_price ?? o.entry_price,
                          isClosedWin: !isOpen && settleStatus === 'WON',
                          decimals: 2,
                        });
                        return (
                          <tr key={o.id} className="hover:bg-[#F8FAFC]">
                            <td className="py-2.5 pr-3 font-bold text-[#0F172A]">
                              <div className="inline-flex items-center gap-2">
                                <BotInstrumentIcon symbol={o.symbol} size="sm" />
                                <span>{o.symbol}</span>
                              </div>
                            </td>
                            <td className="py-2.5 pr-3 text-[#334155]">
                              <div className="inline-flex flex-wrap items-center gap-1.5">
                                <BotContractTypeIcon
                                  contractType={origContract}
                                  side={o.side}
                                  barrier={o.target_digit || o.barrier}
                                  className="w-4 h-4 shrink-0"
                                />
                                <span className="font-semibold">
                                  {origContract === 'DIGITMATCH'
                                    ? 'MATCHES'
                                    : origContract === 'DIGITDIFF'
                                      ? 'DIFFERS'
                                      : origContract}
                                </span>
                                {!isOpen && /^\d$/.test(actualDigit) && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] border border-[#CBD5E1] text-[10px] font-mono-num font-bold text-[#334155]">
                                    {actualDigit}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 pr-3 font-mono-num text-[#0F172A]">${Number(o.stake).toFixed(2)}</td>
                            <td className="py-2.5 pr-3 font-mono-num text-[#64748B]">
                              {isOpen ? 'Pending' : `${entrySpot} / ${exitSpot}`}
                            </td>
                            <td className="py-2.5 pr-3">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  isOpen
                                    ? 'bg-amber-50 text-amber-700'
                                    : settleStatus === 'WON'
                                      ? 'bg-[#ECFDF5] text-[#059669]'
                                      : 'bg-[#FFF1F2] text-[#E11D48]'
                                }`}
                              >
                                {isOpen ? 'OPEN' : settleStatus}
                              </span>
                            </td>
                            <td
                              className={`py-2.5 text-right font-mono-num font-extrabold ${
                                isOpen
                                  ? 'text-[#64748B]'
                                  : pnl > 0
                                    ? 'text-[#059669]'
                                    : pnl < 0
                                      ? 'text-[#E11D48]'
                                      : 'text-[#334155]'
                              }`}
                            >
                              {isOpen ? '—' : `${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USD`}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* JOURNAL VIEW */}
          {navTab === 'journal' && (
            <div className="space-y-4">
              <form
                onSubmit={handleAddJournalEntry}
                className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-base font-extrabold text-[#0F172A]">Trade Journal</h2>
                  <span className="text-xs text-[#64748B] inline-flex items-center gap-1.5">
                    <BotInstrumentIcon symbol={selectedSymbol} size="sm" />
                    <BotContractTypeIcon
                      contractType={activePrediction?.contract_type || selectedExactContract}
                      side={activePrediction?.contract_type || selectedExactContract}
                      className="w-4 h-4"
                    />
                    {selectedSymbol}
                  </span>
                </div>
                <input
                  type="text"
                  value={newJournalText}
                  onChange={(e) => setNewJournalText(e.target.value)}
                  placeholder="Entry note..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#0F172A] outline-none focus:border-[#E11D48]"
                />
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="text"
                    value={newJournalLessons}
                    onChange={(e) => setNewJournalLessons(e.target.value)}
                    placeholder="Tag / outcome note (optional)"
                    className="flex-1 px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#0F172A] outline-none focus:border-[#E11D48]"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add
                  </button>
                </div>
              </form>

              <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-extrabold text-[#0F172A]">Entries</h3>
                  {journalLoading && <span className="text-xs text-[#64748B]">Loading...</span>}
                </div>
                {journalEntries.length === 0 ? (
                  <p className="text-xs text-[#64748B] py-8 text-center">No entries saved.</p>
                ) : (
                  <div className="divide-y divide-[#F1F5F9]">
                    {journalEntries.map((entry) => (
                      <div key={entry.id} className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-3">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <BotInstrumentIcon symbol={entry.symbol} size="sm" />
                            <BotContractTypeIcon
                              contractType={entry.side}
                              side={entry.side}
                              className="w-4 h-4 shrink-0"
                            />
                            <span className="font-bold text-[#0F172A]">{entry.symbol}</span>
                            <span className="text-[#E11D48] font-bold">{entry.side}</span>
                            <span aria-hidden="true" className="text-[#CBD5E1]">·</span>
                            <span className="text-[#64748B] font-mono-num">
                              {new Date(entry.created_at).toLocaleString()}
                            </span>
                          </div>
                          {entry.rationale && <p className="text-xs text-[#334155]">{entry.rationale}</p>}
                          {entry.lessons && (
                            <p className="text-[11px] text-[#059669] font-medium">{entry.lessons}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteJournalEntry(entry.id)}
                          className="p-1.5 rounded-lg text-[#64748B] hover:text-[#E11D48] hover:bg-[#FFF1F2] cursor-pointer shrink-0"
                          aria-label="Delete journal entry"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* SUMMARY VIEW */}
          {navTab === 'summary' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4">
                  <p className="text-xs text-[#64748B]">Net P/L</p>
                  <p
                    className={`font-mono-num text-2xl font-extrabold mt-1 ${
                      (perfData?.combined?.netPnlUsd ?? 0) >= 0 ? 'text-[#059669]' : 'text-[#E11D48]'
                    }`}
                  >
                    {(perfData?.combined?.netPnlUsd ?? 0) >= 0 ? '+' : ''}
                    ${Number(perfData?.combined?.netPnlUsd ?? 0).toFixed(2)}
                  </p>
                </div>
                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4">
                  <p className="text-xs text-[#64748B]">Win Rate</p>
                  <p className="font-mono-num text-2xl font-extrabold text-[#0F172A] mt-1">
                    {Number(perfData?.combined?.winRatePct ?? 0).toFixed(1)}%
                  </p>
                </div>
                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4">
                  <p className="text-xs text-[#64748B]">Trades</p>
                  <p className="font-mono-num text-2xl font-extrabold text-[#0F172A] mt-1">
                    {perfData?.combined?.totalTrades ?? 0}
                  </p>
                </div>
                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4">
                  <p className="text-xs text-[#64748B]">Profit Factor</p>
                  <p className="font-mono-num text-2xl font-extrabold text-[#0F172A] mt-1">
                    {Number(perfData?.combined?.profitFactor ?? 0).toFixed(2)}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-extrabold text-[#0F172A]">Account Split</h3>
                    {perfLoading && <span className="text-xs text-[#64748B]">Loading...</span>}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] p-3.5">
                      <p className="text-xs text-[#059669] font-bold">Real</p>
                      <p className="font-mono-num text-lg font-extrabold text-[#0F172A] mt-1">
                        ${Number(perfData?.real?.netPnlUsd ?? 0).toFixed(2)}
                      </p>
                      <p className="text-[11px] font-mono-num text-[#475569] mt-0.5">
                        {perfData?.real?.totalTrades ?? 0} · {perfData?.real?.winRatePct ?? 0}%
                      </p>
                    </div>
                    <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5">
                      <p className="text-xs text-amber-700 font-bold">Demo</p>
                      <p className="font-mono-num text-lg font-extrabold text-[#0F172A] mt-1">
                        ${Number(perfData?.demo?.netPnlUsd ?? 0).toFixed(2)}
                      </p>
                      <p className="text-[11px] font-mono-num text-[#475569] mt-0.5">
                        {perfData?.demo?.totalTrades ?? 0} · {perfData?.demo?.winRatePct ?? 0}%
                      </p>
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 space-y-3">
                  <h3 className="text-sm font-extrabold text-[#0F172A]">Recent Signals ({predictions.length})</h3>
                  {predictions.length === 0 ? (
                    <p className="text-xs text-[#64748B] py-4">No signals scanned yet.</p>
                  ) : (
                    <div className="divide-y divide-[#F1F5F9] max-h-56 overflow-y-auto pr-1">
                      {predictions.slice(0, 8).map((p) => {
                        const rem = Math.max(
                          0,
                          Math.floor((new Date(p.expires_at).getTime() - nowMs) / 1000)
                        );
                        return (
                          <div
                            key={p.prediction_id}
                            className="py-2.5 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0 flex items-center gap-2">
                              <BotInstrumentIcon symbol={p.instrument} size="sm" />
                              <BotContractTypeIcon
                                contractType={p.contract_type}
                                barrier={p.barrier}
                                className="w-4 h-4 shrink-0"
                              />
                              <span className="font-bold text-[#0F172A]">{p.instrument}</span>
                              <span className="text-[#059669] font-bold">
                                {p.contract_type} {p.barrier}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-mono-num font-extrabold text-[#0F172A]">
                                {Number(p.probability).toFixed(1)}%
                              </span>
                              <span className="text-[11px] font-mono-num text-[#64748B]">
                                {rem > 0 && p.validity_status === 'VALID' ? `${rem}s` : 'Expired'}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* SETTINGS VIEW */}
          {navTab === 'settings' && (
            <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 sm:p-6 space-y-5 max-w-3xl">
              <h2 className="font-display text-base font-extrabold text-[#0F172A]">Scanner Settings</h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div>
                  <label className="block text-[#334155] font-bold mb-1.5">Instrument</label>
                  <select
                    value={selectedSymbol}
                    onChange={(e) => setSelectedSymbol(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] font-semibold outline-none focus:border-[#E11D48]"
                  >
                    {instruments.map((inst) => (
                      <option key={inst.symbol} value={inst.symbol}>
                        {inst.display_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[#334155] font-bold mb-1.5">Stake (USD)</label>
                  <input
                    type="number"
                    min="0.5"
                    step="0.5"
                    value={quantumStake}
                    onChange={(e) => setQuantumStake(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] font-mono-num font-bold outline-none focus:border-[#E11D48]"
                  />
                </div>

                <div>
                  <label className="block text-[#334155] font-bold mb-1.5">Tick History Sample</label>
                  <select
                    value={tickCount}
                    onChange={(e) => setTickCount(Number(e.target.value))}
                    className="w-full px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] font-semibold outline-none focus:border-[#E11D48]"
                  >
                    <option value={50}>50 Ticks</option>
                    <option value={100}>100 Ticks</option>
                    <option value={200}>200 Ticks</option>
                    <option value={500}>500 Ticks</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[#334155] font-bold mb-1.5">Contract Type</label>
                  <select
                    value={selectedExactContract}
                    onChange={(e) => handleContractSelectChange(e.target.value as ExactContractType)}
                    className="w-full px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] font-semibold outline-none focus:border-[#E11D48]"
                  >
                    {CONTRACT_OPTIONS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </section>
          )}
        </main>
      </div>

      {/* MOBILE BOTTOM NAV */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E2E8F0] grid grid-cols-5 h-14 px-1">
        {navItems.map((it) => {
          const Icon = it.icon;
          const active = navTab === it.id;
          return (
            <button
              key={it.id}
              type="button"
              onClick={() => setNavTab(it.id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
                active ? 'text-[#E11D48]' : 'text-[#64748B]'
              }`}
            >
              <Icon className="w-[18px] h-[18px]" />
              <span className="truncate max-w-full px-1">{it.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* TELEMETRY DETAILS MODAL */}
      {detailsOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4"
          onClick={() => setDetailsOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[#0F172A] text-white border border-[#1E293B] p-5 sm:p-6 space-y-5 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[#1E293B] pb-3.5">
              <div>
                <h3 className="font-display text-lg font-extrabold text-white">
                  {activeInst?.display_name || selectedSymbol} · Digit {predictedDigitDisplay}
                </h3>
                <p className="text-xs font-mono-num text-[#94A3B8]">
                  {liveAnalytics.sampleSize} ticks
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailsOpen(false)}
                className="p-2 rounded-lg bg-[#1E293B] text-[#94A3B8] hover:text-white cursor-pointer"
                aria-label="Close details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-5 sm:grid-cols-10 gap-2">
              {distRows.map((row) => {
                const isTarget = String(row.digit) === predictedDigitDisplay;
                return (
                  <div
                    key={row.digit}
                    className={`rounded-xl p-2.5 border text-center ${
                      isTarget
                        ? 'bg-[#FACC15]/15 border-[#FACC15] shadow-[0_0_14px_rgba(250,204,21,0.28)]'
                        : 'bg-[#111827] border-[#1E293B]'
                    }`}
                  >
                    <div className="h-16 flex items-end justify-center pb-1">
                      <div
                        className={`w-3.5 rounded-t ${isTarget ? 'bg-[#FACC15]' : 'bg-[#10B981]'}`}
                        style={{ height: `${Math.min(100, Math.max(12, row.pct * 4.5))}%` }}
                      />
                    </div>
                    <p className="text-xs font-mono-num font-bold text-white">{row.digit}</p>
                    <p className="text-[10px] font-mono-num text-[#94A3B8]">{row.pct}%</p>
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="rounded-xl bg-[#111827] border border-[#1E293B] p-3">
                <p className="text-[#94A3B8]">Matches / Differs</p>
                <p className="font-mono-num font-extrabold text-[#10B981] text-sm mt-1">
                  {liveAnalytics.matchesPct.toFixed(1)}% / {liveAnalytics.differsPct.toFixed(1)}%
                </p>
              </div>
              <div className="rounded-xl bg-[#111827] border border-[#1E293B] p-3">
                <p className="text-[#94A3B8]">Over / Under ({predictedDigitDisplay})</p>
                <p className="font-mono-num font-extrabold text-white text-sm mt-1">
                  {liveAnalytics.overPct.toFixed(0)}% / {liveAnalytics.underPct.toFixed(0)}%
                </p>
              </div>
              <div className="rounded-xl bg-[#111827] border border-[#1E293B] p-3">
                <p className="text-[#94A3B8]">Even / Odd</p>
                <p className="font-mono-num font-extrabold text-[#38BDF8] text-sm mt-1">
                  {liveAnalytics.evenPct.toFixed(0)}% / {liveAnalytics.oddPct.toFixed(0)}%
                </p>
              </div>
              <div className="rounded-xl bg-[#111827] border border-[#1E293B] p-3">
                <p className="text-[#94A3B8]">RSI / Regime</p>
                <p className="font-mono-num font-extrabold text-white text-sm mt-1">
                  {analyzeSnapshot?.indicators?.rsi14 ? Number(analyzeSnapshot.indicators.rsi14).toFixed(1) : '—'} ·{' '}
                  {analyzeSnapshot?.smc?.bias || liveAnalytics.trend}
                </p>
              </div>
            </div>

            {displayedPred && (
              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[#1E293B]">
                <button
                  type="button"
                  onClick={() => handleDownloadXml(displayedPred)}
                  className="px-4 py-2 rounded-xl bg-[#1E293B] hover:bg-[#334155] border border-[#334155] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> XML
                </button>
                <button
                  type="button"
                  disabled={executingTrade}
                  onClick={() => handleQuickExecute(displayedPred)}
                  className="px-4 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {executingTrade ? 'Executing...' : `Execute ($${displayedPred.stake})`}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* PREDICTED DIGIT LOCK POPUP */}
      {predictedPopupOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPredictedPopupOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-md rounded-3xl bg-[#111827] text-white border-2 border-[#FACC15]/85 p-6 sm:p-8 shadow-[0_0_50px_rgba(250,204,21,0.22)] space-y-5 text-center"
          >
            <button
              type="button"
              onClick={() => setPredictedPopupOpen(false)}
              aria-label="Close predicted digit popup"
              className="absolute top-4 right-4 w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex flex-col items-center space-y-3">
              <span
                className={`px-3 py-1 rounded-full text-[11px] font-mono-num font-bold uppercase tracking-wider inline-flex items-center gap-1.5 ${
                  isPredValid
                    ? 'bg-[#10B981]/15 border border-[#10B981]/40 text-[#10B981]'
                    : 'bg-amber-500/15 border border-amber-400/40 text-amber-300'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                {isPredValid ? `${countdownText}` : 'EXPIRED'}
              </span>

              <div className="relative w-40 h-40 sm:w-48 sm:h-48 rounded-3xl border-[3px] border-[#FACC15] bg-[#0F172A] flex items-center justify-center shadow-[0_0_42px_rgba(250,204,21,0.34)]">
                <span className="font-mono-num text-8xl sm:text-9xl font-black text-[#FACC15] leading-none select-none">
                  {predictedDigitDisplay}
                </span>
                <span className="absolute -top-3 -right-3 w-9 h-9 rounded-full bg-[#10B981] text-white flex items-center justify-center shadow-[0_0_16px_rgba(16,185,129,0.75)]">
                  <Check className="w-5 h-5 stroke-[3]" />
                </span>
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="inline-flex items-center gap-2 justify-center">
                  <BotContractTypeIcon
                    contractType={displayedPred?.contract_type || selectedExactContract}
                    barrier={predictedDigitDisplay}
                    className="w-6 h-6"
                  />
                  <h4 className="font-display text-2xl font-extrabold tracking-wide text-[#10B981]">
                    {displayedContract}
                  </h4>
                </div>
                <p className="text-xs text-[#CBD5E1] font-mono-num">
                  {activeInst?.display_name || selectedSymbol} · {botDuration}{' '}
                  {botDurationUnit === 't' ? 'T' : botDurationUnit} · {displayedPct}%
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              {displayedPred && (
                <button
                  type="button"
                  disabled={executingTrade || !isPredValid}
                  onClick={() => {
                    setPredictedPopupOpen(false);
                    handleQuickExecute(displayedPred);
                  }}
                  className="flex-1 py-3 px-4 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-extrabold uppercase tracking-wide cursor-pointer disabled:opacity-50"
                >
                  {executingTrade ? 'Executing...' : `Execute ($${displayedPred.stake})`}
                </button>
              )}
              <button
                type="button"
                onClick={() => setPredictedPopupOpen(false)}
                className="py-3 px-4 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
