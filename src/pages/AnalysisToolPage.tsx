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
  HelpCircle,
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
  ExternalLink,
  RefreshCw,
  Trash2,
  Plus,
  Clock,
  ShieldCheck,
  Shuffle,
  Trophy,
  CircleDollarSign,
  Search,
  Cpu,
  Wifi,
  WifiOff,
  Gauge,
  Sparkles,
  CheckCircle2,
  Palette,
  LayoutGrid,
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

type QuantumNavTab = 'analysis' | 'transactions' | 'journal' | 'summary' | 'settings' | 'about';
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

function getQuantumBridgeKey(email?: string | null): string {
  return `td_quantum_dbot_bridge:${String(email || '').trim().toLowerCase()}`;
}

const SEPARATED_CONTRACTS: Array<{
  id: ExactContractType;
  title: string;
  subtitle: string;
  tag: string;
  svg: string;
  mode: AnalysisMode;
  needsDigit: boolean;
}> = [
  {
    id: 'DIGITMATCH',
    title: 'Matches',
    subtitle: 'Exact target last-digit match',
    tag: 'DEFAULT',
    svg: '/matches.svg',
    mode: 'digit',
    needsDigit: true,
  },
  {
    id: 'DIGITDIFF',
    title: 'Differs',
    subtitle: 'Exclude target last-digit',
    tag: 'DIGIT',
    svg: '/falling.svg',
    mode: 'digit',
    needsDigit: true,
  },
  {
    id: 'DIGITEVEN',
    title: 'Even',
    subtitle: 'Exact last digit is Even',
    tag: 'PARITY',
    svg: '/even_odd.svg',
    mode: 'digit',
    needsDigit: false,
  },
  {
    id: 'DIGITODD',
    title: 'Odd',
    subtitle: 'Exact last digit is Odd',
    tag: 'PARITY',
    svg: '/even_odd.svg',
    mode: 'digit',
    needsDigit: false,
  },
  {
    id: 'DIGITOVER',
    title: 'Over',
    subtitle: 'Exit digit strictly Over barrier',
    tag: 'BARRIER',
    svg: '/over_under.svg',
    mode: 'digit',
    needsDigit: true,
  },
  {
    id: 'DIGITUNDER',
    title: 'Under',
    subtitle: 'Exit digit strictly Under barrier',
    tag: 'BARRIER',
    svg: '/over_under.svg',
    mode: 'digit',
    needsDigit: true,
  },
  {
    id: 'CALL',
    title: 'Rise',
    subtitle: 'Spot closes higher than entry',
    tag: 'BULLISH',
    svg: '/rising.svg',
    mode: 'directional',
    needsDigit: false,
  },
  {
    id: 'PUT',
    title: 'Fall',
    subtitle: 'Spot closes lower than entry',
    tag: 'BEARISH',
    svg: '/falling.svg',
    mode: 'directional',
    needsDigit: false,
  },
  {
    id: 'TICKHIGH',
    title: 'High Tick',
    subtitle: '5-tick highest peak detection',
    tag: 'EXTREME',
    svg: '/rising.svg',
    mode: 'directional',
    needsDigit: false,
  },
  {
    id: 'TICKLOW',
    title: 'Low Tick',
    subtitle: '5-tick lowest trough detection',
    tag: 'EXTREME',
    svg: '/falling.svg',
    mode: 'directional',
    needsDigit: false,
  },
];

const ENGINE_LOG_LINES = [
  '> Streaming live Deriv market tick window...',
  '> Simulating moving market price & digit stream...',
  '> Measuring 0–9 digit cluster dispersion & parity...',
  '> Selecting highest-confidence digit for this run...',
];

const DerivChevronMark: React.FC = () => (
  <svg viewBox="0 0 24 24" className="w-5 h-5 shrink-0" fill="none" aria-hidden="true">
    <path d="M5 4L14.5 12L5 20H10.5L20 12L10.5 4H5Z" fill="#FF444F" />
  </svg>
);

const DerivBotRobotIcon: React.FC = () => (
  <svg viewBox="0 0 40 40" className="w-8 h-8 shrink-0" fill="none" aria-hidden="true">
    <rect x="18.5" y="3" width="3" height="5" rx="1.5" fill="#FF444F" />
    <circle cx="20" cy="3" r="2" fill="#FF444F" />
    <rect x="7" y="9" width="26" height="20" rx="6" fill="#FF444F" />
    <rect x="10.5" y="13" width="19" height="10.5" rx="3.5" fill="#FFFFFF" />
    <circle cx="15.5" cy="18.2" r="2.1" fill="#12161F" />
    <circle cx="24.5" cy="18.2" r="2.1" fill="#12161F" />
    <path d="M16 26H24" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
    <rect x="3.5" y="15.5" width="3" height="7" rx="1.5" fill="#E11D48" />
    <rect x="33.5" y="15.5" width="3" height="7" rx="1.5" fill="#E11D48" />
  </svg>
);

export const AnalysisToolPage: React.FC<{ standalone?: boolean }> = ({ standalone = true }) => {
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
    setActiveTab,
    setTradePreset,
    formatMoney,
    logout,
    showToast,
    publicSettings,
  } = useApp();

  const isQuantumIsolated =
    (typeof window !== 'undefined' &&
      Boolean((window as unknown as { __QUANTUM_ISOLATED__?: boolean }).__QUANTUM_ISOLATED__)) ||
    Boolean(publicSettings.global?.quantumIsolated);
  const externalDbotBase = publicSettings.global?.mainSiteUrl || '';

  const { optionsBal } = getCanonicalBalances(user, accounts, accountMode, activeConnectedAccount);

  const [navTab, setNavTab] = useState<QuantumNavTab>('analysis');
  const [discoveredDigit, setDiscoveredDigit] = useState<number>(0);
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>('digit');
  const [selectedExactContract, setSelectedExactContract] = useState<ExactContractType>('DIGITMATCH');
  const [signalFocusTab, setSignalFocusTab] = useState<'MATCHES' | 'DIFFERS'>('MATCHES');
  const [tickCount, setTickCount] = useState<number>(200);
  const [quantumStake, setQuantumStake] = useState<string>('1');
  const [autoScanEnabled, setAutoScanEnabled] = useState<boolean>(true);
  const [autoGenerateEvery30s, setAutoGenerateEvery30s] = useState<boolean>(false);
  const [autoBroadcast, setAutoBroadcast] = useState<boolean>(true);

  // Neural scanner moving-market simulation & progress feedback
  const [scanProgressPct, setScanProgressPct] = useState<number>(100);
  const [scanStepIdx, setScanStepIdx] = useState<number>(4);
  const [simMarketSpot, setSimMarketSpot] = useState<number | null>(null);
  const [simScanningDigit, setSimScanningDigit] = useState<number>(0);
  const [simTickTape, setSimTickTape] = useState<number[]>([]);
  const scanRunIdRef = useRef<number>(0);
  const scanIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Bot control panel states (wired to real /api/bots/* backend — default Matches, max 3 trades)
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
  const [ticksLoading, setTicksLoading] = useState<boolean>(true);
  const [isScanning, setIsScanning] = useState<boolean>(false);

  const [predictions, setPredictions] = useState<QuantumPrediction[]>([]);
  const [activePrediction, setActivePrediction] = useState<QuantumPrediction | null>(null);
  const [scanTelemetry, setScanTelemetry] = useState<ScanTelemetry | null>(null);
  const [detailsOpen, setDetailsOpen] = useState<boolean>(false);
  const [predictedPopupOpen, setPredictedPopupOpen] = useState<boolean>(false);
  const [analyzeSnapshot, setAnalyzeSnapshot] = useState<any>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Candlestick chart state & refs (lightweight-charts v5)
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

  // Journal & Summary real DB states
  const [journalEntries, setJournalEntries] = useState<JournalRow[]>([]);
  const [journalLoading, setJournalLoading] = useState<boolean>(false);
  const [newJournalText, setNewJournalText] = useState<string>('');
  const [newJournalLessons, setNewJournalLessons] = useState<string>('');
  const [perfData, setPerfData] = useState<PerformanceSummary | null>(null);
  const [perfLoading, setPerfLoading] = useState<boolean>(false);
  const [executingTrade, setExecutingTrade] = useState<boolean>(false);

  const lastAutoKeyRef = useRef<string>('');

  const activeInst = instruments.find((i) => i.symbol === selectedSymbol) || instruments[0];
  const decimals =
    (activeInst?.pip_size ?? 0.01) < 0.0001
      ? 5
      : (activeInst?.pip_size ?? 0.01) < 0.001
        ? 4
        : (activeInst?.pip_size ?? 0.01) < 0.01
          ? 3
          : 2;

  // Subscribe to real Deriv ticks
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

  // Load real candlesticks for chart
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
      // ignore transient poll failure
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

  // Initialize lightweight-charts CandlestickSeries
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

  // 1s live countdown ticker for 1m 30s (90s) Quantum signals
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Cleanup any active scan simulation interval on unmount
  useEffect(() => {
    return () => {
      if (scanIntervalRef.current) {
        clearInterval(scanIntervalRef.current);
        scanIntervalRef.current = null;
      }
    };
  }, []);

  const broadcastSignalToDbot = useCallback(
    (pred: QuantumPrediction) => {
      const userEmail = String(user?.email || '').trim().toLowerCase();
      if (!userEmail) return;
      const payload = {
        type: 'QUANTUM_SIGNAL',
        userEmail,
        predictionId: pred.prediction_id,
        symbol: pred.instrument,
        contractType: pred.contract_type,
        barrier: pred.barrier,
        stake: Number(pred.stake || 1),
        duration: Number(pred.duration || 1),
        durationUnit: pred.duration_unit || 't',
        probability: Number(pred.probability || 0),
        predictedCondition: pred.predicted_condition,
        expiresAt: pred.expires_at,
        sentAt: Date.now(),
      };
      try {
        localStorage.removeItem('td_quantum_dbot_bridge');
        localStorage.setItem(getQuantumBridgeKey(userEmail), JSON.stringify(payload));
        if (typeof BroadcastChannel !== 'undefined') {
          const ch = new BroadcastChannel('td_quantum_dbot_bridge');
          ch.postMessage(payload);
          ch.close();
        }
      } catch {
        // ignore storage/channel errors
      }
    },
    [user?.email]
  );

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

  // Sync live WS bot telemetry immediately without HTTP poll storms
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

  // Lightweight fallback status sync; live bot trades & status arrive over /ws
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

  // Live digit & regime analytics computed continuously from real incoming ticks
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

    // Parity skew / edge strength derived from observed distribution
    const paritySkew = Math.abs(evenPct - oddPct);
    const maxDigitPct = Math.max(...dist.map((x) => x.pct), 10);
    const edgeScore = Math.min(98.9, Math.max(76.4, Number((82 + paritySkew * 0.35 + (maxDigitPct - 10) * 0.45).toFixed(1))));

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
      edgeScore,
      dist,
      recentSequence,
      trend,
      momentum,
      volatility,
      pattern,
    };
  }, [prices, activeInst?.price, decimals, activePrediction?.barrier, discoveredDigit]);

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
      lastAutoKeyRef.current = `${targetSymbol}:${exactCt}:${analysisMode}`;
      setIsScanning(true);
      setScanProgressPct(8);
      setScanStepIdx(1);

      // Realistic moving-market simulation duration (~2.8s - 3.5s on manual scan, ~950ms on auto-switch)
      const simDurationMs = silent ? 950 : 2800;
      const startedAt = Date.now();
      const baseSpot = prices[prices.length - 1] ?? activeInst?.price ?? 1000;
      const stepUnit = Math.max(Math.pow(10, -decimals), baseSpot * 0.00035);
      let rollingSpot = baseSpot;
      const baseLastStr = Number(baseSpot).toFixed(decimals);
      const baseLastDigit = Number(baseLastStr[baseLastStr.length - 1] || 0);

      setSimMarketSpot(baseSpot);
      setSimTickTape(
        prices.length >= 10
          ? prices.slice(-10).map((p) => {
              const s = Number(p).toFixed(decimals);
              return Number(s[s.length - 1] || 0);
            })
          : Array.from({ length: 10 }, (_, idx) => (baseLastDigit + idx) % 10)
      );

      let tapeStep = 0;
      scanIntervalRef.current = setInterval(() => {
        if (scanRunIdRef.current !== runId) return;
        tapeStep += 1;
        const elapsed = Date.now() - startedAt;
        const ratio = Math.min(0.96, elapsed / simDurationMs);
        setScanProgressPct(Math.max(8, Math.min(96, Math.round(10 + ratio * 86))));
        setScanStepIdx(
          Math.min(ENGINE_LOG_LINES.length, Math.max(1, Math.ceil(ratio * ENGINE_LOG_LINES.length)))
        );
        const liveTick = prices[Math.max(0, prices.length - 1 - (tapeStep % Math.max(1, Math.min(10, prices.length))))];
        rollingSpot = liveTick ?? Math.max(0.01, rollingSpot + ((tapeStep % 2 === 0 ? 1 : -1) * stepUnit * 1.5));
        const spotStr = rollingSpot.toFixed(decimals);
        const simDigit = Number(spotStr[spotStr.length - 1] || 0);
        setSimMarketSpot(rollingSpot);
        setSimScanningDigit(simDigit);
        setSimTickTape((prev) => [...prev.slice(-9), simDigit]);
      }, 110);

      try {
        const cleanStake = Math.max(0.5, Number(quantumStake) || 1);
        const [res] = await Promise.all([
          apiFetch<{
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
          }),
          new Promise<void>((resolve) => setTimeout(resolve, simDurationMs)),
        ]);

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
          if (autoBroadcast) {
            broadcastSignalToDbot(res.prediction);
          }
          if (!silent) {
            setPredictedPopupOpen(true);
            showToast(
              `${targetSymbol} · ${res.prediction.contract_type}${res.prediction.barrier ? ` (${res.prediction.barrier})` : ''} scanned (${Number(res.prediction.probability).toFixed(1)}%)`,
              'success'
            );
          }
        }
      } catch (err) {
        if (scanRunIdRef.current === runId && !silent) {
          showToast(sanitizeUiError(err, 'Quantum scan failed.'), 'error');
        }
      } finally {
        if (scanRunIdRef.current === runId) {
          if (scanIntervalRef.current) {
            clearInterval(scanIntervalRef.current);
            scanIntervalRef.current = null;
          }
          setScanProgressPct(100);
          setScanStepIdx(ENGINE_LOG_LINES.length);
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
      autoBroadcast,
      broadcastSignalToDbot,
      showToast,
      prices,
      activeInst?.price,
      decimals,
    ]
  );

  // Auto-scan when symbol, exact contract, or mode changes
  useEffect(() => {
    if (!autoScanEnabled) return;
    const key = `${selectedSymbol}:${selectedExactContract}:${analysisMode}`;
    if (lastAutoKeyRef.current === key || prices.length < 5) return;
    lastAutoKeyRef.current = key;
    executeQuantumScan(true);
  }, [
    autoScanEnabled,
    selectedSymbol,
    selectedExactContract,
    analysisMode,
    prices.length,
    executeQuantumScan,
  ]);

  // Pick a RANDOM market and simulate moving market to discover best confident digit
  const handleRandomMarketScan = useCallback(
    (silent = false) => {
      const pool = instruments.length > 0 ? instruments : [{ symbol: selectedSymbol }];
      const candidates = pool.length > 1 ? pool.filter((i) => i.symbol !== selectedSymbol) : pool;
      const pickedInst = candidates[Math.floor(Math.random() * candidates.length)] || pool[0];
      const nextSymbol = pickedInst?.symbol || selectedSymbol;

      setSelectedSymbol(nextSymbol);
      executeQuantumScan(silent, nextSymbol, selectedExactContract);
    },
    [instruments, selectedSymbol, selectedExactContract, setSelectedSymbol, executeQuantumScan]
  );

  // Optional 30s auto-signal interval (simulates random moving market each interval)
  useEffect(() => {
    if (!autoGenerateEvery30s) return;
    const id = setInterval(() => {
      handleRandomMarketScan(true);
    }, 30_000);
    return () => clearInterval(id);
  }, [autoGenerateEvery30s, handleRandomMarketScan]);

  const handleStopAnalysis = useCallback(async () => {
    scanRunIdRef.current += 1;
    if (scanIntervalRef.current) {
      clearInterval(scanIntervalRef.current);
      scanIntervalRef.current = null;
    }
    setIsScanning(false);
    setAutoScanEnabled(false);
    setAutoGenerateEvery30s(false);
    setSimMarketSpot(null);
    setSimTickTape([]);
    try {
      await stopQuantumAnalysis('Stopped manually by trader');
      await loadPredictions();
      setActivePrediction((prev) =>
        prev
          ? { ...prev, validity_status: 'INVALID', execution_eligibility: 'EXPIRED', remainingSeconds: 0 }
          : null
      );
      showToast('Market analysis session stopped.', 'info');
    } catch (err) {
      showToast(sanitizeUiError(err, 'Failed to stop analysis session'), 'error');
    }
  }, [loadPredictions, showToast]);

  const handleSelectContractCard = (card: (typeof SEPARATED_CONTRACTS)[number]) => {
    setSelectedExactContract(card.id);
    setAnalysisMode(card.mode);
    setBotContractChoice(card.id);
    if (card.id === 'DIGITMATCH') setSignalFocusTab('MATCHES');
    if (card.id === 'DIGITDIFF') setSignalFocusTab('DIFFERS');
    executeQuantumScan(true, selectedSymbol, card.id);
  };

  const handleDownloadXml = async (pred: QuantumPrediction) => {
    try {
      const token = getStoredToken();
      const resp = await fetch(`/api/quantum/predictions/${encodeURIComponent(pred.prediction_id)}/xml`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(body?.error || 'Prediction expired — run a new scan');
      }
      const xmlText = await resp.text();
      const blob = new Blob([xmlText], { type: 'application/xml' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `quantum_${pred.prediction_id}.xml`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported signed XML (${pred.prediction_id})`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'XML download failed', 'error');
      loadPredictions();
    }
  };

  const focusInPageDbotPanel = useCallback(() => {
    setNavTab('analysis');
    setProfileMenuOpen(false);
    setMobileMenuOpen(false);
    setTimeout(() => {
      document.getElementById('quantum-dbot-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  }, []);

  const handleSyncToDbot = (pred: QuantumPrediction) => {
    broadcastSignalToDbot(pred);
    if (!standalone) {
      setSelectedSymbol(pred.instrument);
      setTradePreset({
        symbol: pred.instrument,
        contractType: pred.contract_type,
        barrier: pred.barrier,
        stake: Number(pred.stake || 1),
        duration: Number(pred.duration || 1),
        durationUnit: pred.duration_unit || 't',
        strategyType: 'quantum_minimal_loss',
        analyserSync: true,
        quantumPredictionId: pred.prediction_id,
        quantumExpiresAt: pred.expires_at,
      });
      setActiveTab('bot-builder');
      return;
    }
    if (isQuantumIsolated) {
      setSelectedSymbol(pred.instrument);
      const exactCard = SEPARATED_CONTRACTS.find((c) => c.id === pred.contract_type);
      if (exactCard) {
        setSelectedExactContract(exactCard.id);
        setBotContractChoice(exactCard.id);
      }
      if (pred.stake) setQuantumStake(String(pred.stake));
      if (pred.duration) setBotDuration(Number(pred.duration) || 1);
      if (pred.duration_unit === 't' || pred.duration_unit === 's' || pred.duration_unit === 'm') {
        setBotDurationUnit(pred.duration_unit);
      }
      focusInPageDbotPanel();
      showToast(`Signal ${pred.prediction_id} loaded into Deriv Bot panel (valid 1m 30s)`, 'success');
      return;
    }
    showToast(`Signal ${pred.prediction_id} synced to DBOT (valid 1m 30s)`, 'success');
    const url = `/?tab=bot-builder&quantum=${encodeURIComponent(pred.prediction_id)}`;
    window.open(url, '_blank', 'noopener,noreferrer') || (window.location.href = url);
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
      showToast(
        isExpiredGamble
          ? `Prediction expired — executed instant gamble ${contractType} ($${stakeVal.toFixed(2)}) on ${selectedSymbol}`
          : `Executed ${contractType} ($${stakeVal.toFixed(2)}) on ${selectedSymbol}`,
        'success'
      );
    } catch (err) {
      showToast(sanitizeUiError(err, 'Execution failed'), 'error');
    } finally {
      setExecutingTrade(false);
    }
  };

  const handleQuickExecute = async (pred: QuantumPrediction) => {
    const predRemaining = Math.max(0, Math.floor((new Date(pred.expires_at).getTime() - Date.now()) / 1000));
    if (pred.validity_status !== 'VALID' || pred.execution_eligibility === 'EXPIRED' || predRemaining <= 0) {
      showToast('Quantum prediction EXPIRED (> 1m 30s). Bot will gamble instantly or run a new scan.', 'error');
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
    const startingInGambleMode = Boolean(activePrediction && !isPredValid);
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

      const contractSideMode = 'single';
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
          contractSideMode,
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
        startingInGambleMode
          ? `Prediction expired (>1m 30s) — Deriv Bot started in instant gamble mode: ${resolvedCt}${resolvedBarrier ? ` (${resolvedBarrier})` : ''} on ${selectedSymbol}`
          : `Deriv Bot started (max 3 trades, 3s interval): ${resolvedCt}${resolvedBarrier ? ` (${resolvedBarrier})` : ''} on ${selectedSymbol}`,
        startingInGambleMode ? 'info' : 'success'
      );
    } catch (err) {
      showToast(sanitizeUiError(err, 'Failed to start Deriv Bot'), 'error');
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
      showToast('Deriv Bot stopped', 'info');
    } catch (err) {
      showToast(sanitizeUiError(err, 'Failed to stop bot'), 'error');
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
          side: activePrediction?.contract_type || 'CALL',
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
      showToast('Saved entry to Trading Journal', 'success');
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

  // Active signal summary values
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
    : `MATCHES ${discoveredDigit}`;

  const predictedDigitDisplay =
    displayedPred?.barrier !== undefined && displayedPred.barrier !== ''
      ? displayedPred.barrier
      : String(discoveredDigit);
  const trendValue = scanTelemetry?.trend || liveAnalytics.trend;
  const momentumValue = scanTelemetry?.momentum || liveAnalytics.momentum;
  const volatilityValue = scanTelemetry?.volatility || liveAnalytics.volatility;
  const patternValue = scanTelemetry?.pattern || liveAnalytics.pattern;
  const distRows = scanTelemetry?.digitDistribution || liveAnalytics.dist;

  const matchesDisplayPct =
    displayedPred?.contract_type === 'DIGITMATCH' && displayedPred.barrier === predictedDigitDisplay
      ? Number(displayedPred.probability).toFixed(1)
      : liveAnalytics.hasData
        ? liveAnalytics.matchesPct.toFixed(1)
        : '—';

  const differsDisplayPct =
    displayedPred?.contract_type === 'DIGITDIFF' && displayedPred.barrier === predictedDigitDisplay
      ? Number(displayedPred.probability).toFixed(1)
      : liveAnalytics.hasData
        ? liveAnalytics.differsPct.toFixed(1)
        : '—';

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
    { id: 'analysis', label: 'Quantum Analyser', shortLabel: 'Analyser', icon: BarChart2 },
    { id: 'transactions', label: 'Transactions', shortLabel: 'Trades', icon: ArrowLeftRight },
    { id: 'journal', label: 'Journal', shortLabel: 'Journal', icon: BookOpen },
    { id: 'summary', label: 'Summary', shortLabel: 'Summary', icon: PieChart },
    { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: Settings },
    { id: 'about', label: 'Help', shortLabel: 'Help', icon: HelpCircle },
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

  // Format remaining countdown MM:SS
  const countdownText = isPredValid
    ? `${Math.floor(remainingSecs / 60)}:${String(remainingSecs % 60).padStart(2, '0')}`
    : 'Expired';

  return (
    <div className="min-h-screen bg-[#F3F5F9] text-[#0F172A] flex flex-col overflow-x-hidden">
      {/* TOP BAR — Clean DerivLite / Quantum Analyser Header */}
      <header className="bg-white border-b border-[#E2E8F0] h-16 px-4 lg:px-6 flex items-center justify-between shrink-0 z-30 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#0F172A] text-white flex items-center justify-center shrink-0 shadow-sm">
            <LayoutGrid className="w-5 h-5 text-[#38BDF8]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="font-display text-base sm:text-lg font-extrabold tracking-tight text-[#0F172A] leading-none truncate">
                Quantum Analyser
              </h1>
              <span className="px-2 py-0.5 rounded-md bg-[#F1F5F9] border border-[#E2E8F0] text-[10px] font-mono-num font-semibold text-[#475569] shrink-0">
                v2.4.1
              </span>
            </div>
            <div className="h-0.5 w-24 rounded-full bg-gradient-to-r from-[#0EA5E9] to-[#E11D48] mt-1.5" />
          </div>
        </div>

        {/* Right Controls: Live Status, Mode/Balance, Theme Chip, Profile */}
        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0 relative">
          <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
            <Palette className="w-3.5 h-3.5 text-[#E11D48]" />
            <span className="text-[#475569] font-medium">English</span>
          </div>

          <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                wsConnected ? 'bg-[#10B981]' : isDbLocked ? 'bg-amber-500' : 'bg-[#EF4444]'
              }`}
            />
            <span className="font-semibold text-[#334155]">
              {wsConnected ? 'Live' : isDbLocked ? 'Simulated' : 'Connecting'}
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
            <div className="absolute right-0 top-12 w-64 rounded-xl bg-white border border-[#E2E8F0] shadow-xl p-3 space-y-2.5 z-50">
              <div className="px-2 py-1.5 border-b border-[#F1F5F9]">
                <p className="text-xs font-bold text-[#0F172A] truncate">{user?.full_name || 'Trader'}</p>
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
              {!isQuantumIsolated || externalDbotBase ? (
                <a
                  href={`${isQuantumIsolated ? externalDbotBase : ''}/?tab=bot-builder`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full px-3 py-2 rounded-lg bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0] text-xs font-semibold text-[#0F172A] flex items-center justify-between"
                >
                  <span>Open DBOT Workspace</span>
                  <ExternalLink className="w-3.5 h-3.5 text-[#64748B]" />
                </a>
              ) : (
                <button
                  type="button"
                  onClick={focusInPageDbotPanel}
                  className="w-full px-3 py-2 rounded-lg bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0] text-xs font-semibold text-[#0F172A] flex items-center justify-between cursor-pointer"
                >
                  <span>Open Deriv Bot Panel</span>
                  <Activity className="w-3.5 h-3.5 text-[#E11D48]" />
                </button>
              )}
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
                  <DerivChevronMark />
                  <span className="font-display font-bold text-sm text-[#0F172A]">Quantum Analyser</span>
                </div>
                <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-1 text-[#64748B]">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
                <p className="text-xs font-bold text-[#0F172A] truncate">{user?.full_name || 'Trader'}</p>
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

              {!isQuantumIsolated || externalDbotBase ? (
                <a
                  href={`${isQuantumIsolated ? externalDbotBase : ''}/?tab=bot-builder`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full px-3 py-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-semibold text-[#0F172A] flex items-center justify-between"
                >
                  <span>Open DBOT Workspace</span>
                  <ExternalLink className="w-3.5 h-3.5 text-[#64748B]" />
                </a>
              ) : (
                <button
                  type="button"
                  onClick={focusInPageDbotPanel}
                  className="w-full px-3 py-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-semibold text-[#0F172A] flex items-center justify-between cursor-pointer"
                >
                  <span>Open Deriv Bot Panel</span>
                  <Activity className="w-3.5 h-3.5 text-[#E11D48]" />
                </button>
              )}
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
        <aside className="hidden lg:flex flex-col justify-between w-[224px] shrink-0 bg-white border-r border-[#E2E8F0] py-4 px-3">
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

          {/* DBOT 90-Second (1m 30s) Sync Status Card */}
          <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#0F172A]">DBOT 1m 30s Sync</span>
              <button
                type="button"
                onClick={() => setAutoBroadcast((v) => !v)}
                aria-label="Toggle auto-broadcast to DBOT"
                className={`w-10 h-5 rounded-full transition-colors p-0.5 cursor-pointer ${
                  autoBroadcast ? 'bg-[#10B981]' : 'bg-[#CBD5E1]'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-white transition-transform shadow ${
                    autoBroadcast ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            <p className="text-[11px] text-[#64748B] leading-snug">
              {autoBroadcast
                ? '1m 30s (90s) signed predictions stream automatically to DBOT.'
                : 'Manual sync enabled for DBOT export.'}
            </p>
            {!isQuantumIsolated || externalDbotBase ? (
              <a
                href={`${isQuantumIsolated ? externalDbotBase : ''}/?tab=bot-builder`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-2 px-2.5 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-[11px] font-semibold text-white flex items-center justify-center gap-1.5"
              >
                <span>Open DBOT Builder</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            ) : (
              <button
                type="button"
                onClick={focusInPageDbotPanel}
                className="w-full py-2 px-2.5 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span>Focus Deriv Bot</span>
                <Activity className="w-3 h-3 text-[#FF444F]" />
              </button>
            )}
          </div>
        </aside>

        {/* MAIN STAGE */}
        <main className="flex-1 min-w-0 p-3 sm:p-5 lg:p-6 flex flex-col justify-between gap-4 max-w-[1440px]">
          {navTab === 'analysis' && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                {/* LEFT COLUMN: DIGITS SCANNER PRIORITY + NEURAL ENGINE + VOLATILITY + CHART */}
                <div className="lg:col-span-8 space-y-4 min-w-0">
                  {/* CARD 1 (TOP PRIORITY): DIGITS SCANNING & CLEAR SETTINGS */}
                  <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm overflow-hidden">
                    <div className="h-1.5 bg-gradient-to-r from-[#10B981] via-[#0EA5E9] to-[#E11D48]" />
                    <div className="p-4 sm:p-5 space-y-4">
                      {/* Header + Market Selector + Random Scan */}
                      <div className="flex flex-wrap items-center justify-between gap-2.5">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded bg-[#ECFDF5] border border-[#A7F3D0] text-[10px] font-bold uppercase tracking-wider text-[#059669]">
                              Priority Scanner
                            </span>
                            <h2 className="font-display text-sm sm:text-base font-extrabold text-[#0F172A] truncate">
                              Digits Scanning &amp; Clear Settings
                            </h2>
                          </div>
                          <p className="text-xs text-[#64748B] mt-0.5">
                            Pick market, stake, tick duration, and exact contract. Each scan simulates the moving market to determine the highest-confidence digit.
                          </p>
                        </div>

                        <button
                          type="button"
                          disabled={isScanning}
                          onClick={() => handleRandomMarketScan(false)}
                          className="px-3 py-2 rounded-xl bg-[#FFF1F2] hover:bg-[#FFE4E6] border border-[#FECDD3] text-xs font-bold text-[#E11D48] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 shrink-0"
                        >
                          <Shuffle className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                          <span>Random Market Scan</span>
                        </button>
                      </div>

                      {/* Clear Settings Row: Market, Stake (USD), Duration (1-5 Ticks), Live Spot */}
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                        {/* Market Selector */}
                        <div className="sm:col-span-5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3">
                          <label className="block text-[10px] font-bold uppercase tracking-wider text-[#64748B] mb-1.5">
                            Market Instrument
                          </label>
                          <div className="flex items-center gap-2">
                            <BotInstrumentIcon symbol={selectedSymbol} size="sm" />
                            <select
                              value={selectedSymbol}
                              onChange={(e) => setSelectedSymbol(e.target.value)}
                              aria-label="Market instrument"
                              className="flex-1 min-w-0 bg-transparent text-xs sm:text-sm font-bold text-[#0F172A] outline-none cursor-pointer"
                            >
                              {instruments.map((inst) => (
                                <option key={inst.symbol} value={inst.symbol}>
                                  {inst.display_name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="flex items-center justify-between mt-2 pt-2 border-t border-[#E2E8F0] text-[11px]">
                            <span className="text-[#64748B]">
                              {isScanning ? 'Moving Spot:' : 'Spot:'}{' '}
                              <strong className="font-mono-num text-[#0F172A]">
                                {isScanning && simMarketSpot !== null
                                  ? simMarketSpot.toFixed(decimals)
                                  : liveAnalytics.hasData
                                    ? liveAnalytics.latestPrice.toFixed(decimals)
                                    : '—'}
                              </strong>
                            </span>
                            <span className="font-mono-num text-[#64748B]">
                              Last:{' '}
                              <strong className="text-[#E11D48]">
                                {isScanning ? simScanningDigit : liveAnalytics.lastDigit}
                              </strong>
                            </span>
                          </div>
                        </div>

                        {/* Clear Stake Setting */}
                        <div className="sm:col-span-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3">
                          <div className="flex items-center justify-between mb-1.5">
                            <label className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                              Stake (USD)
                            </label>
                            <div className="flex items-center gap-1">
                              {['1', '2', '5'].map((amt) => (
                                <button
                                  key={amt}
                                  type="button"
                                  onClick={() => setQuantumStake(amt)}
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono-num font-bold cursor-pointer ${
                                    quantumStake === amt
                                      ? 'bg-[#0F172A] text-white'
                                      : 'bg-white border border-[#E2E8F0] text-[#64748B]'
                                  }`}
                                >
                                  ${amt}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="flex items-center px-2.5 py-1.5 rounded-lg bg-white border border-[#E2E8F0] focus-within:border-[#10B981]">
                            <span className="text-xs font-mono-num text-[#64748B] mr-1">$</span>
                            <input
                              type="number"
                              min="0.5"
                              step="0.5"
                              value={quantumStake}
                              onChange={(e) => setQuantumStake(e.target.value)}
                              aria-label="Scanner stake USD"
                              className="w-full bg-transparent text-sm font-mono-num font-bold text-[#0F172A] outline-none"
                            />
                          </div>
                        </div>

                        {/* Clear Duration Setting (1 to 5 Ticks) */}
                        <div className="sm:col-span-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3">
                          <div className="flex items-center justify-between mb-1.5">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748B] inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" /> Duration (Ticks)
                            </span>
                            <span className="text-[11px] font-mono-num font-bold text-[#0F172A]">
                              {selectedExactContract === 'TICKHIGH' || selectedExactContract === 'TICKLOW'
                                ? '5 Ticks'
                                : `${botDuration} ${botDuration === 1 ? 'Tick' : 'Ticks'}`}
                            </span>
                          </div>
                          <div className="grid grid-cols-5 gap-1.5">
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
                                  className={`py-1.5 rounded-lg font-mono-num text-xs font-bold border transition-colors cursor-pointer ${
                                    active
                                      ? 'bg-[#0F172A] border-[#0F172A] text-white'
                                      : 'bg-white border-[#E2E8F0] text-[#475569] hover:border-[#94A3B8]'
                                  }`}
                                >
                                  {t}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      {/* Moving Market Tick Stream (Read-only Live / Simulating Tape — No Manual Digit Selection) */}
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-[#0F172A] inline-flex items-center gap-1.5">
                            <span
                              className={`w-2 h-2 rounded-full ${
                                isScanning ? 'bg-[#10B981] animate-ping' : 'bg-[#10B981]'
                              }`}
                            />
                            {isScanning ? 'Simulating Moving Market Ticks...' : 'Live Moving Market Stream'}
                          </span>
                          <span className="text-[11px] text-[#64748B]">
                            Even/Odd:{' '}
                            <strong className="font-mono-num text-[#0F172A]">
                              {liveAnalytics.evenPct.toFixed(0)}%/{liveAnalytics.oddPct.toFixed(0)}%
                            </strong>{' '}
                            · Scanned Digit:{' '}
                            <strong className="font-mono-num text-[#E11D48]">
                              {isScanning ? '...' : predictedDigitDisplay}
                            </strong>
                          </span>
                        </div>

                        {isScanning && simTickTape.length > 0 ? (
                          <div className="grid grid-cols-5 sm:grid-cols-10 gap-2">
                            {simTickTape.map((digitVal, idx) => {
                              const isLead = idx === simTickTape.length - 1;
                              return (
                                <div
                                  key={`sim-${idx}`}
                                  className={`py-1.5 px-1 rounded-xl border flex flex-col items-center justify-center transition-all ${
                                    isLead
                                      ? 'bg-[#0F172A] border-[#10B981] text-[#10B981] shadow-sm'
                                      : 'bg-[#F8FAFC] border-[#CBD5E1] text-[#334155]'
                                  }`}
                                >
                                  <span className="text-[9px] font-mono-num uppercase text-[#64748B]">
                                    {isLead ? 'SCAN' : `T-${simTickTape.length - 1 - idx}`}
                                  </span>
                                  <span className="font-mono-num text-base font-extrabold leading-tight">{digitVal}</span>
                                </div>
                              );
                            })}
                          </div>
                        ) : ticksLoading && liveAnalytics.recentSequence.length === 0 ? (
                          <div className="grid grid-cols-5 sm:grid-cols-10 gap-2">
                            {Array.from({ length: 10 }).map((_, idx) => (
                              <div key={idx} className="h-12 rounded-xl bg-[#F1F5F9] animate-pulse" />
                            ))}
                          </div>
                        ) : (
                          liveAnalytics.recentSequence.length > 0 && (
                            <div className="grid grid-cols-5 sm:grid-cols-10 gap-2">
                              {liveAnalytics.recentSequence.map((item) => {
                                const isDiscovered = String(item.digit) === predictedDigitDisplay;
                                return (
                                  <div
                                    key={`${item.seqIndex}-${item.digit}`}
                                    className={`py-1.5 px-1 rounded-xl border flex flex-col items-center justify-center ${
                                      item.isLatest
                                        ? isDiscovered
                                          ? 'bg-[#ECFDF5] border-[#10B981] text-[#047857]'
                                          : 'bg-[#FFF1F2] border-[#E11D48] text-[#BE123C]'
                                        : isDiscovered
                                          ? 'bg-[#ECFDF5]/60 border-[#A7F3D0] text-[#065F46]'
                                          : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#334155]'
                                    }`}
                                  >
                                    <span className="text-[9px] font-mono-num uppercase text-[#64748B]">
                                      {item.isLatest ? 'NOW' : `#${item.seqIndex}`}
                                    </span>
                                    <span className="font-mono-num text-base font-extrabold leading-tight">{item.digit}</span>
                                  </div>
                                );
                              })}
                            </div>
                          )
                        )}
                      </div>

                      {/* Separated Exact Contract Strategy Buttons (No Paired Flipping) */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
                            Exact Contract Selection (Separated — Scans Exact Contract)
                          </span>
                          <span className="text-[11px] font-mono-num font-bold text-[#059669]">
                            {SEPARATED_CONTRACTS.find((c) => c.id === selectedExactContract)?.title || 'Matches'}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                          {SEPARATED_CONTRACTS.map((card) => {
                            const selected = selectedExactContract === card.id;
                            return (
                              <button
                                key={card.id}
                                type="button"
                                onClick={() => handleSelectContractCard(card)}
                                className={`rounded-xl border p-2.5 text-left transition-all cursor-pointer flex items-center gap-2.5 ${
                                  selected
                                    ? 'bg-[#0F172A] border-[#0F172A] text-white shadow-sm'
                                    : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0F172A] hover:border-[#94A3B8]'
                                }`}
                              >
                                <div
                                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                                    selected ? 'bg-white/10' : 'bg-white border border-[#E2E8F0]'
                                  }`}
                                >
                                  <img
                                    src={card.svg}
                                    alt={card.title}
                                    className={`w-4 h-4 object-contain ${selected ? 'brightness-0 invert' : ''}`}
                                  />
                                </div>
                                <div className="min-w-0">
                                  <p className="font-display text-xs font-extrabold truncate">{card.title}</p>
                                  <p
                                    className={`text-[9px] font-bold uppercase tracking-wider truncate ${
                                      selected ? 'text-[#10B981]' : 'text-[#64748B]'
                                    }`}
                                  >
                                    {card.tag}
                                  </p>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Primary Green EXECUTE ANALYSIS CTA + Stop Analysis Button */}
                      <div className="space-y-1.5 pt-1">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isScanning}
                            onClick={() => {
                              setAutoScanEnabled(true);
                              executeQuantumScan(false);
                            }}
                            className="flex-1 h-12 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white font-display text-sm font-extrabold tracking-wide uppercase inline-flex items-center justify-center gap-2.5 shadow-sm cursor-pointer disabled:opacity-75"
                          >
                            {isScanning ? (
                              <>
                                <RefreshCw className="w-4 h-4 animate-spin" />
                                <span>
                                  Scanning Moving Market ({scanProgressPct}%)...
                                </span>
                              </>
                            ) : (
                              <>
                                <Play className="w-4 h-4 fill-white" />
                                <span>
                                  Scan Market:{' '}
                                  {SEPARATED_CONTRACTS.find((c) => c.id === selectedExactContract)?.title || 'Matches'}
                                </span>
                              </>
                            )}
                          </button>
                          {(isScanning || isPredValid) && (
                            <button
                              type="button"
                              onClick={handleStopAnalysis}
                              className="h-12 px-4 rounded-xl bg-[#0F172A] hover:bg-[#1E293B] border border-[#E11D48] text-white font-display text-xs font-extrabold uppercase inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                            >
                              <Square className="w-3.5 h-3.5 fill-[#E11D48] text-[#E11D48]" />
                              <span>Stop Analysis</span>
                            </button>
                          )}
                        </div>
                        <p className="text-center text-[11px] font-mono-num text-[#64748B]">
                          {isScanning
                            ? 'Simulating moving market ticks to isolate the best confident digit...'
                            : `Simulates moving market for ${SEPARATED_CONTRACTS.find((c) => c.id === selectedExactContract)?.title || 'Matches'} · 1m 30s (90s) window`}
                        </p>
                      </div>
                    </div>
                  </section>

                  {/* CARD 2: NEURAL ANALYSIS ENGINE (PROCESSING / COMPLETE RESULT + TRADING SIGNALS) */}
                  <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm overflow-hidden">
                    <div className="h-1.5 bg-gradient-to-r from-[#8B5CF6] via-[#EC4899] to-[#10B981]" />
                    <div className="p-4 sm:p-5 space-y-4">
                      {/* Engine Header */}
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-9 h-9 rounded-xl bg-[#F5F3FF] border border-[#DDD6FE] text-[#7C3AED] flex items-center justify-center shrink-0">
                            <Cpu className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <h3 className="font-display text-sm font-extrabold uppercase tracking-wide text-[#0F172A] truncate">
                              Neural Analysis Engine
                            </h3>
                            <p className="text-[11px] text-[#64748B] truncate">v2.4.1 | Exact Contract Radar</p>
                          </div>
                        </div>

                        <span
                          className={`px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider inline-flex items-center gap-1.5 shrink-0 ${
                            isScanning
                              ? 'bg-[#334155] text-white'
                              : isPredValid
                                ? 'bg-[#0F172A] text-[#10B981]'
                                : 'bg-[#F1F5F9] text-[#64748B]'
                          }`}
                        >
                          <span
                            className={`w-2 h-2 rounded-full ${
                              isScanning ? 'bg-[#38BDF8] animate-ping' : isPredValid ? 'bg-[#10B981]' : 'bg-[#94A3B8]'
                            }`}
                          />
                          {isScanning ? 'Processing' : isPredValid ? 'Complete' : 'Ready'}
                        </span>
                      </div>

                      {/* State A: Scanning Progress + Terminal Log */}
                      {isScanning ? (
                        <div className="space-y-4 py-2">
                          <div className="rounded-xl bg-[#1E293B] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-2 text-xs font-mono-num">
                              <span className="w-2 h-2 rounded-full bg-[#10B981] animate-pulse" />
                              <span className="font-bold tracking-wide">SIMULATING MOVING MARKET</span>
                            </div>
                            <div className="flex items-center gap-3 font-mono-num text-xs text-[#94A3B8]">
                              <span>
                                SPOT:{' '}
                                <strong className="text-white">
                                  {simMarketSpot !== null ? simMarketSpot.toFixed(decimals) : '—'}
                                </strong>
                              </span>
                              <span>
                                DIGIT: <strong className="text-[#FACC15]">{simScanningDigit}</strong>
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center justify-center gap-6 py-2">
                            <div className="w-28 h-28 rounded-full border-4 border-[#E2E8F0] border-t-[#10B981] flex flex-col items-center justify-center bg-[#F8FAFC]">
                              <Activity className="w-5 h-5 text-[#10B981] mb-1" />
                              <span className="font-mono-num text-xl font-extrabold text-[#10B981]">
                                {scanProgressPct}%
                              </span>
                            </div>
                            <div className="rounded-2xl border-2 border-[#E2E8F0] bg-[#0F172A] w-24 h-24 flex flex-col items-center justify-center text-white">
                              <span className="text-[9px] font-bold uppercase tracking-wider text-[#94A3B8]">
                                Testing
                              </span>
                              <span className="font-mono-num text-4xl font-black text-[#FACC15] leading-tight">
                                {simScanningDigit}
                              </span>
                            </div>
                          </div>

                          <div className="rounded-xl bg-[#0F172A] p-4 font-mono-num text-xs space-y-1.5 text-[#CBD5E1]">
                            <div className="flex items-center justify-between text-[11px] pb-1.5 border-b border-white/10">
                              <span className="text-[#94A3B8]">&gt; ENGINE_LOG</span>
                              <span className="text-[#F43F5E] font-bold">
                                STEP {scanStepIdx}/{ENGINE_LOG_LINES.length}
                              </span>
                            </div>
                            {ENGINE_LOG_LINES.slice(0, scanStepIdx).map((line, idx) => (
                              <p
                                key={idx}
                                className={idx === scanStepIdx - 1 ? 'text-[#38BDF8]' : 'text-[#10B981]'}
                              >
                                {line}
                              </p>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <>
                          {/* State B: Dark Navy Predicted Digit Card */}
                          <div className="rounded-2xl bg-[#111827] text-white p-5 sm:p-6 space-y-4 border-t-2 border-t-[#10B981]">
                            <div className="flex flex-col items-center text-center space-y-3">
                              <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#94A3B8]">
                                Predicted Digit
                              </p>

                              {/* Gold Bordered Square Box with Checkmark Badge */}
                              <button
                                type="button"
                                onClick={() => setPredictedPopupOpen(true)}
                                title="Click to expand predicted digit"
                                className="relative w-24 h-24 rounded-2xl border-2 border-[#FACC15] bg-[#1E293B] flex items-center justify-center shadow-lg hover:scale-[1.03] transition-transform cursor-pointer"
                              >
                                <span className="font-mono-num text-5xl font-extrabold text-[#FACC15]">
                                  {predictedDigitDisplay}
                                </span>
                                <span className="absolute -top-2.5 -right-2.5 w-7 h-7 rounded-full bg-[#10B981] text-white flex items-center justify-center shadow">
                                  <Check className="w-4 h-4 stroke-[3]" />
                                </span>
                              </button>

                              <div className="space-y-1">
                                <div className="inline-flex items-center gap-2 justify-center">
                                  <BotContractTypeIcon
                                    contractType={displayedPred?.contract_type || 'DIGITMATCH'}
                                    barrier={predictedDigitDisplay}
                                    className="w-5 h-5"
                                  />
                                  <h4 className="font-display text-lg font-extrabold tracking-wide text-[#10B981]">
                                    {displayedContract}
                                  </h4>
                                </div>
                                <p className="text-xs text-[#CBD5E1] max-w-md">
                                  {displayedPred?.rationale ||
                                    `Digit ${predictedDigitDisplay} calibrated across ${liveAnalytics.sampleSize} live ${selectedSymbol} ticks.`}
                                </p>
                              </div>

                              <div className="text-xs text-[#94A3B8] font-mono-num">
                                {activeInst?.display_name || selectedSymbol} · {botDuration}{' '}
                                {botDurationUnit === 't' ? 'Ticks' : botDurationUnit} ·{' '}
                                <span className={isPredValid ? 'text-[#10B981]' : 'text-amber-400'}>
                                  {isPredValid
                                    ? `Valid ${countdownText} / 1:30`
                                    : displayedPred
                                      ? `EXPIRED (${displayedContract}) · Gambling / Scan Again`
                                      : 'Scan to refresh 1m 30s window'}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                                <span className="px-3 py-1 rounded-full border border-[#10B981]/50 bg-[#10B981]/10 text-[11px] font-bold uppercase tracking-wider text-[#10B981]">
                                  Exact Scan Signal
                                </span>
                                <span className="font-mono-num text-xs font-semibold text-white">
                                  {displayedPct}% Confidence
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setDetailsOpen(true)}
                                  className="text-xs font-semibold text-[#38BDF8] hover:underline cursor-pointer"
                                >
                                  Details
                                </button>
                              </div>
                            </div>
                          </div>

                          {/* Trading Signals Bar & Direct Exact Contract Execution Strip */}
                          <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <img src="/matches.svg" alt="Trading Signals" className="w-4 h-4" />
                                <span className="text-xs font-extrabold text-[#0F172A]">Trading Signals</span>
                              </div>

                              <div className="inline-flex rounded-lg bg-[#E2E8F0] p-0.5 text-xs font-bold">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSignalFocusTab('MATCHES');
                                    setSelectedExactContract('DIGITMATCH');
                                    setBotContractChoice('DIGITMATCH');
                                  }}
                                  className={`px-3 py-1 rounded-md cursor-pointer ${
                                    signalFocusTab === 'MATCHES' ? 'bg-[#0EA5E9] text-white' : 'text-[#475569]'
                                  }`}
                                >
                                  Matches
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSignalFocusTab('DIFFERS');
                                    setSelectedExactContract('DIGITDIFF');
                                    setBotContractChoice('DIGITDIFF');
                                  }}
                                  className={`px-3 py-1 rounded-md cursor-pointer ${
                                    signalFocusTab === 'DIFFERS' ? 'bg-[#0F172A] text-white' : 'text-[#475569]'
                                  }`}
                                >
                                  Differs
                                </button>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <button
                                type="button"
                                disabled={executingTrade || !liveAnalytics.hasData}
                                onClick={() => handleQuickContractExecute('DIGITMATCH', 'MATCH', predictedDigitDisplay)}
                                className="py-2.5 px-3 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                              >
                                <img src="/matches.svg" alt="Matches" className="w-4 h-4 brightness-0 invert" />
                                <span>Matches ({predictedDigitDisplay}) · {matchesDisplayPct}%</span>
                              </button>

                              <button
                                type="button"
                                disabled={executingTrade || !liveAnalytics.hasData}
                                onClick={() => handleQuickContractExecute('DIGITDIFF', 'DIFF', predictedDigitDisplay)}
                                className="py-2.5 px-3 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                              >
                                <img src="/falling.svg" alt="Differs" className="w-4 h-4 brightness-0 invert" />
                                <span>Differs ({predictedDigitDisplay}) · {differsDisplayPct}%</span>
                              </button>

                              <button
                                type="button"
                                disabled={executingTrade || !liveAnalytics.hasData || !displayedPred}
                                onClick={() => displayedPred && handleQuickExecute(displayedPred)}
                                className="py-2.5 px-3 rounded-xl bg-[#0F172A] hover:bg-[#1E293B] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                              >
                                <Play className="w-3.5 h-3.5 fill-white" />
                                <span>Trade {displayedContract}</span>
                              </button>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                              <label className="inline-flex items-center gap-2 text-[#475569] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={autoGenerateEvery30s}
                                  onChange={(e) => setAutoGenerateEvery30s(e.target.checked)}
                                  className="rounded border-[#CBD5E1] text-[#10B981]"
                                />
                                <span>Auto-generate every 30s (moving market scan)</span>
                              </label>

                              {displayedPred && (
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => handleSyncToDbot(displayedPred)}
                                    className="px-3 py-1 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-white text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    <span>Sync DBOT</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDownloadXml(displayedPred)}
                                    className="px-3 py-1 rounded-lg bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                                  >
                                    <Download className="w-3 h-3" />
                                    <span>Signed XML</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  </section>

                  {/* CARD 3: AUTOMATED VOLATILITY SCANNER & LIVE SPOT SUMMARY */}
                  <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm overflow-hidden">
                    <div className="h-1 bg-gradient-to-r from-[#E11D48] via-[#F43F5E] to-[#FB7185]" />
                    <div className="p-4 sm:p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-7 h-7 rounded-full bg-[#FFF1F2] text-[#E11D48] flex items-center justify-center shrink-0">
                            <Gauge className="w-4 h-4" />
                          </span>
                          <h3 className="font-display text-xs sm:text-sm font-extrabold tracking-wide uppercase text-[#0F172A] truncate">
                            Live Spot Ticker &amp; Volatility Scanner
                          </h3>
                        </div>

                        <div className="flex items-center gap-2 text-xs">
                          <span className="px-2.5 py-1 rounded-md bg-[#ECFDF5] border border-[#A7F3D0] font-mono-num text-[#059669] font-semibold">
                            {liveAnalytics.sampleSize} ticks
                          </span>
                          <button
                            type="button"
                            onClick={() => setAutoScanEnabled((v) => !v)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                              autoScanEnabled ? 'bg-[#10B981] text-white' : 'bg-[#E2E8F0] text-[#475569]'
                            }`}
                          >
                            {autoScanEnabled ? 'Auto On' : 'Manual'}
                          </button>
                        </div>
                      </div>

                      <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-display text-base sm:text-lg font-extrabold text-[#0F172A] truncate">
                            {activeInst?.display_name || selectedSymbol}
                          </p>
                          <p className="text-[11px] text-[#64748B] truncate">
                            {trendValue} · {momentumValue} Momentum · {volatilityValue} Volatility
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-mono-num text-2xl font-extrabold text-[#0F172A] leading-none">
                            {liveAnalytics.hasData ? liveAnalytics.latestPrice.toFixed(decimals) : '—'}
                          </p>
                          <p className="text-[11px] text-[#64748B] mt-1">
                            Last Digit: <strong className="font-mono-num text-[#E11D48]">{liveAnalytics.lastDigit}</strong>
                          </p>
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* CARD 4: LIVE CANDLESTICK CHART */}
                  <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs">
                        <BotInstrumentIcon symbol={selectedSymbol} size="sm" />
                        <span className="font-bold text-[#0F172A]">{activeInst?.display_name || selectedSymbol}</span>
                        <span className="text-[#CBD5E1]">·</span>
                        <span className="text-[#64748B]">1m Live Candlesticks</span>
                      </div>
                      <div className="flex items-center gap-3 text-xs">
                        <span className="text-[#64748B]">
                          Pattern: <strong className="text-[#0F172A]">{patternValue}</strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => setDetailsOpen(true)}
                          className="font-bold text-[#E11D48] hover:underline cursor-pointer"
                        >
                          Full Breakdown
                        </button>
                      </div>
                    </div>

                    <div className="relative h-[240px] w-full rounded-xl overflow-hidden border border-[#E2E8F0] bg-[#0F172A]">
                      <div ref={chartContainerRef} className="w-full h-full" />
                      {candlesLoading && candles.length === 0 && (
                        <div className="absolute inset-0 flex items-center justify-center text-xs text-[#94A3B8] bg-[#0F172A]/80">
                          Loading market candlesticks...
                        </div>
                      )}
                    </div>
                  </section>
                </div>

                {/* RIGHT COLUMN: DERIV BOT AUTOMATED TRADING PANEL */}
                <aside
                  id="quantum-dbot-panel"
                  className="lg:col-span-4 rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4 sm:p-5 space-y-4"
                >
                  <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#F1F5F9]">
                    <div className="flex items-center gap-3 min-w-0">
                      <DerivBotRobotIcon />
                      <div className="min-w-0">
                        <h2 className="font-display text-base font-extrabold text-[#0F172A] leading-tight truncate">
                          Deriv Bot
                        </h2>
                        <p className="text-xs text-[#64748B] truncate">Synced 90s Analyser Execution</p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={botBusy}
                      onClick={() => (botRunning ? handleStopBot() : handleStartBot())}
                      aria-label={botRunning ? 'Stop Deriv Bot' : 'Start Deriv Bot'}
                      className={`w-12 h-6 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 disabled:opacity-60 ${
                        botRunning ? 'bg-[#E11D48]' : 'bg-[#CBD5E1]'
                      }`}
                    >
                      <span
                        className={`block w-5 h-5 rounded-full bg-white transition-transform shadow ${
                          botRunning ? 'translate-x-6' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Active Signal Countdown & Connection Summary */}
                  <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3 flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <BotInstrumentIcon symbol={selectedSymbol} size="sm" />
                      <div className="min-w-0">
                        <p className="font-bold text-[#0F172A] truncate">
                          {activeInst?.display_name || selectedSymbol}
                        </p>
                        <p className="text-[11px] text-[#64748B]">
                          {accountMode === 'real' ? 'Real Account' : 'Demo Account'} ·{' '}
                          {activeConnectedAccount && !isDbLocked ? 'Deriv Live' : 'Virtual Engine'}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-bold shrink-0 ${
                        isPredValid ? 'bg-[#ECFDF5] text-[#059669]' : 'bg-[#FFF1F2] text-[#E11D48]'
                      }`}
                    >
                      {isPredValid ? `90s Valid (${countdownText})` : displayedPred ? 'EXPIRED · Gamble' : 'Needs Scan'}
                    </span>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-[#334155] mb-1.5">Strategy</label>
                    <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] focus-within:border-[#E11D48]">
                      <BarChart2 className="w-4 h-4 text-[#E11D48] shrink-0" />
                      <select
                        value={botStrategyName}
                        onChange={(e) => setBotStrategyName(e.target.value)}
                        aria-label="Bot strategy"
                        className="flex-1 min-w-0 bg-transparent text-xs sm:text-sm font-semibold text-[#0F172A] outline-none cursor-pointer"
                      >
                        <option value="Quantum Strategy">Quantum Strategy</option>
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
                          setSelectedExactContract(val);
                        }
                      }}
                      aria-label="Contract selection"
                      className="w-full px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-xs sm:text-sm font-semibold text-[#0F172A] outline-none focus:border-[#E11D48] cursor-pointer"
                    >
                      <option value="DIGITMATCH">Matches (Scanned Digit {predictedDigitDisplay})</option>
                      <option value="DIGITDIFF">Differs (Scanned Digit {predictedDigitDisplay})</option>
                      <option value="DIGITEVEN">Even (Last Digit Even)</option>
                      <option value="DIGITODD">Odd (Last Digit Odd)</option>
                      <option value="DIGITOVER">Over (Last Digit &gt; {predictedDigitDisplay})</option>
                      <option value="DIGITUNDER">Under (Last Digit &lt; {predictedDigitDisplay})</option>
                      <option value="CALL">Rise (CALL)</option>
                      <option value="PUT">Fall (PUT)</option>
                      <option value="TICKHIGH">High Tick (5 Ticks)</option>
                      <option value="TICKLOW">Low Tick (5 Ticks)</option>
                      <option value="AUTO">Auto from Analyser ({displayedContract})</option>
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
                        aria-label="Bot stake USD"
                        className="w-full bg-transparent text-sm font-mono-num font-bold text-[#0F172A] outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-[#334155] mb-1.5">Take Profit ($)</label>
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
                      <label className="block text-xs font-bold text-[#334155] mb-1.5">Stop Loss ($)</label>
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
                      <label className="block text-xs font-bold text-[#334155] mb-1.5">Max Stake ($)</label>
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
                      <span>{botBusy ? 'Stopping Bot...' : 'Stop Bot'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={botBusy}
                      onClick={handleStartBot}
                      className="w-full h-12 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] text-white font-bold text-sm inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer disabled:opacity-60"
                    >
                      <Play className="w-4 h-4 fill-white" />
                      <span>{botBusy ? 'Starting Bot...' : 'Start Bot (Max 3 Trades)'}</span>
                    </button>
                  )}

                  {botTelemetry && (botTelemetry.running || botTelemetry.tradesPlaced > 0) && (
                    <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-[#64748B]">Run Progress</span>
                        <span className="font-mono-num font-bold text-[#0F172A]">
                          {botTelemetry.wins + botTelemetry.losses} / {Math.min(3, botTelemetry.maxTrades || 3)} ({botTelemetry.wins}W / {botTelemetry.losses}L)
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[#64748B]">Next Trade Stake</span>
                        <span className="font-mono-num font-bold text-[#0F172A]">
                          ${Number(botTelemetry.nextStake ?? botTelemetry.currentStake ?? quantumStake).toFixed(2)}
                          {botTelemetry.progressionActive && (
                            <span className="ml-1.5 text-[10px] text-[#059669]">
                              (+0.5 · {botTelemetry.progressionTradesRemaining || 0} left)
                            </span>
                          )}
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
                      {botTelemetry.lastSignal && (
                        <p className="text-[11px] text-[#64748B] truncate pt-1 border-t border-[#E2E8F0]">
                          Signal: {botTelemetry.lastSignal}
                        </p>
                      )}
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
                      <p className="text-[11px] text-[#64748B] leading-none">Bot Status:</p>
                      <p
                        className={`text-sm font-bold mt-1 leading-none truncate ${
                          botRunning ? 'text-[#059669]' : 'text-[#0F172A]'
                        }`}
                      >
                        {botRunning ? 'Running...' : 'Idle · Ready'}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={botBusy}
                    onClick={() => (botRunning ? handleStopBot() : handleStartBot())}
                    aria-label={botRunning ? 'Pause bot' : 'Start bot'}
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
                <div>
                  <h2 className="font-display text-base font-extrabold text-[#0F172A]">
                    Live Transactions ({accountMode.toUpperCase()})
                  </h2>
                  <p className="text-xs text-[#64748B]">
                    Real-time orders &amp; Deriv Bot settlements synced with your account
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                    <Search className="w-3.5 h-3.5 text-[#64748B]" />
                    <input
                      type="text"
                      value={txSearch}
                      onChange={(e) => setTxSearch(e.target.value)}
                      placeholder="Filter symbol..."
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
                  <p className="text-xs text-[#64748B]">
                    No matching transactions recorded on your {accountMode} account yet.
                  </p>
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
                        <th className="py-2.5 pr-3 font-semibold">Symbol / Ref</th>
                        <th className="py-2.5 pr-3 font-semibold">Contract</th>
                        <th className="py-2.5 pr-3 font-semibold">Stake</th>
                        <th className="py-2.5 pr-3 font-semibold">Entry / Exit</th>
                        <th className="py-2.5 pr-3 font-semibold">Settlement</th>
                        <th className="py-2.5 text-right font-semibold">Profit / Loss</th>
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
                                <div>
                                  <span>{o.symbol}</span>
                                  {(o.quantum_prediction_id || o.deriv_contract_id) && (
                                    <p className="text-[10px] font-mono-num font-normal text-[#64748B]">
                                      {o.quantum_prediction_id ? `${o.quantum_prediction_id} · ` : ''}
                                      {o.deriv_contract_id ? `#${o.deriv_contract_id}` : ''}
                                    </p>
                                  )}
                                </div>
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
                                    Settle {actualDigit}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 pr-3 font-mono-num text-[#0F172A]">${Number(o.stake).toFixed(2)}</td>
                            <td className="py-2.5 pr-3 font-mono-num text-[#64748B]">
                              {isOpen ? (
                                <span className="inline-flex items-center gap-1.5">
                                  <span className="w-12 h-3 rounded bg-slate-200 animate-pulse inline-block" />
                                  <span>/</span>
                                  <span className="w-12 h-3 rounded bg-slate-200 animate-pulse inline-block" />
                                </span>
                              ) : (
                                `${entrySpot} / ${exitSpot}`
                              )}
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
                                {isOpen ? 'Contract bought' : settleStatus}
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
                              {isOpen ? (
                                <span className="w-16 h-3.5 rounded bg-slate-200 animate-pulse inline-block" />
                              ) : (
                                `${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USD`
                              )}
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
                  <h2 className="font-display text-base font-extrabold text-[#0F172A]">Quantum Trade Journal</h2>
                  <span className="text-xs text-[#64748B] inline-flex items-center gap-1.5">
                    <BotInstrumentIcon symbol={selectedSymbol} size="sm" />
                    <BotContractTypeIcon
                      contractType={activePrediction?.contract_type || 'CALL'}
                      side={activePrediction?.contract_type || 'CALL'}
                      className="w-4 h-4"
                    />
                    {selectedSymbol}
                  </span>
                </div>
                <input
                  type="text"
                  value={newJournalText}
                  onChange={(e) => setNewJournalText(e.target.value)}
                  placeholder="Record setup rationale (e.g. Random volatility scan synced to DBOT)..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#0F172A] outline-none focus:border-[#E11D48]"
                />
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="text"
                    value={newJournalLessons}
                    onChange={(e) => setNewJournalLessons(e.target.value)}
                    placeholder="Key takeaway / risk discipline note (optional)"
                    className="flex-1 px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#0F172A] outline-none focus:border-[#E11D48]"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Note
                  </button>
                </div>
              </form>

              <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-extrabold text-[#0F172A]">Recorded Entries</h3>
                  {journalLoading && <span className="text-xs text-[#64748B]">Syncing...</span>}
                </div>
                {journalEntries.length === 0 ? (
                  <p className="text-xs text-[#64748B] py-8 text-center">No journal notes saved yet.</p>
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
                            <p className="text-[11px] text-[#059669] font-medium">Lesson: {entry.lessons}</p>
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
                  <p className="text-xs text-[#64748B]">Net Profit / Loss</p>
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
                  <p className="text-xs text-[#64748B]">Closed Trades</p>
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
                    <h3 className="text-sm font-extrabold text-[#0F172A]">Real vs Demo Account Split</h3>
                    {perfLoading && <span className="text-xs text-[#64748B]">Loading...</span>}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] p-3.5">
                      <p className="text-xs text-[#059669] font-bold">Real Account</p>
                      <p className="font-mono-num text-lg font-extrabold text-[#0F172A] mt-1">
                        ${Number(perfData?.real?.netPnlUsd ?? 0).toFixed(2)}
                      </p>
                      <p className="text-[11px] font-mono-num text-[#475569] mt-0.5">
                        {perfData?.real?.totalTrades ?? 0} trades · {perfData?.real?.winRatePct ?? 0}% win
                      </p>
                    </div>
                    <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5">
                      <p className="text-xs text-amber-700 font-bold">Demo Account</p>
                      <p className="font-mono-num text-lg font-extrabold text-[#0F172A] mt-1">
                        ${Number(perfData?.demo?.netPnlUsd ?? 0).toFixed(2)}
                      </p>
                      <p className="text-[11px] font-mono-num text-[#475569] mt-0.5">
                        {perfData?.demo?.totalTrades ?? 0} trades · {perfData?.demo?.winRatePct ?? 0}% win
                      </p>
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 space-y-3">
                  <h3 className="text-sm font-extrabold text-[#0F172A]">Recent Quantum Signals ({predictions.length})</h3>
                  {predictions.length === 0 ? (
                    <p className="text-xs text-[#64748B] py-4">No predictions generated yet.</p>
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
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <BotInstrumentIcon symbol={p.instrument} size="sm" />
                                <BotContractTypeIcon
                                  contractType={p.contract_type}
                                  barrier={p.barrier}
                                  className="w-4 h-4"
                                />
                                <span className="font-bold text-[#0F172A]">{p.instrument}</span>
                                <span className="text-[#059669] font-bold">{p.contract_type}</span>
                              </div>
                              <p className="text-[11px] text-[#64748B] truncate mt-0.5">{p.predicted_condition}</p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-mono-num font-extrabold text-[#0F172A]">
                                {Number(p.probability).toFixed(1)}%
                              </span>
                              {rem > 0 && p.validity_status === 'VALID' ? (
                                <button
                                  type="button"
                                  onClick={() => handleSyncToDbot(p)}
                                  className="px-2.5 py-1 rounded bg-[#E11D48] hover:bg-[#BE123C] text-white text-[11px] font-bold cursor-pointer"
                                >
                                  DBOT
                                </button>
                              ) : (
                                <span className="text-[11px] text-[#94A3B8]">Expired</span>
                              )}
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
              <div>
                <h2 className="font-display text-base font-extrabold text-[#0F172A]">Analyser &amp; Bot Settings</h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Configure instrument sampling, stake sizing, and 1m 30s (90s) DBOT synchronization.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div>
                  <label className="block text-[#334155] font-bold mb-1.5">Active Instrument</label>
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
                  <label className="block text-[#334155] font-bold mb-1.5">Signal Stake (USD)</label>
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
                    <option value={50}>50 Ticks (Fast)</option>
                    <option value={100}>100 Ticks (Standard)</option>
                    <option value={200}>200 Ticks (Calibrated)</option>
                    <option value={500}>500 Ticks (Institutional)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[#334155] font-bold mb-1.5">Prediction Mode</label>
                  <select
                    value={analysisMode}
                    onChange={(e) => setAnalysisMode(e.target.value as AnalysisMode)}
                    className="w-full px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] font-semibold outline-none focus:border-[#E11D48]"
                  >
                    <option value="auto">Auto (Digits &amp; Direction)</option>
                    <option value="digit">Digit Contracts (Matches / Differs)</option>
                    <option value="directional">Directional Momentum (Rise / Fall)</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-between p-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
                <div>
                  <p className="text-xs font-bold text-[#0F172A]">Auto-Broadcast Scans to DBOT</p>
                  <p className="text-[11px] text-[#64748B] mt-0.5">
                    Pushes 1m 30s (90s) signed signals automatically to Deriv Bot Builder
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAutoBroadcast((v) => !v)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    autoBroadcast ? 'bg-[#10B981] text-white' : 'bg-[#E2E8F0] text-[#475569]'
                  }`}
                >
                  {autoBroadcast ? 'Enabled' : 'Disabled'}
                </button>
              </div>
            </section>
          )}

          {/* HELP VIEW */}
          {navTab === 'about' && (
            <section className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 sm:p-6 space-y-4 max-w-3xl">
              <div className="flex items-center gap-3">
                <ShieldCheck className="w-6 h-6 text-[#E11D48]" />
                <h2 className="font-display text-base font-extrabold text-[#0F172A]">
                  Quantum Analyser Calibration &amp; Execution
                </h2>
              </div>
              <p className="text-xs text-[#334155] leading-relaxed">
                Quantum Analyser ingests live Deriv WebSocket tick feeds and evaluates 0–9 last-digit frequencies,
                EMA/RSI directional slope, and volatility to compute 1m 30s (90s) HMAC-SHA256 signed signals synced
                with Deriv Bot.
              </p>
              <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-4 text-xs text-[#475569] space-y-1.5">
                <p className="font-bold text-[#0F172A]">Moving-Market Scanner &amp; Bot Sync Window</p>
                <p>
                  Click <strong className="text-[#0F172A]">Scan Market</strong> or{' '}
                  <strong className="text-[#0F172A]">Random Market Scan</strong> to simulate a moving market and
                  determine the highest-confidence digit automatically. Bots started within 1m 30s (90s) of an active
                  prediction lock onto that exact predicted digit; upon expiry, DBOT transitions immediately into gamble mode.
                </p>
              </div>
            </section>
          )}
        </main>
      </div>

      {/* MOBILE BOTTOM NAV */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E2E8F0] grid grid-cols-5 h-14 px-1">
        {navItems.slice(0, 5).map((it) => {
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

      {/* ANALYSIS DETAILS MODAL */}
      {detailsOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
          onClick={() => setDetailsOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white border border-[#E2E8F0] p-5 sm:p-6 space-y-5 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[#E2E8F0] pb-3.5">
              <div>
                <h3 className="font-display text-lg font-extrabold text-[#0F172A]">
                  Detailed Digit Analysis · {activeInst?.display_name || selectedSymbol} (Scanned Digit {predictedDigitDisplay})
                </h3>
                <p className="text-xs text-[#64748B]">
                  Live tick distribution across {liveAnalytics.sampleSize} recent ticks
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailsOpen(false)}
                className="p-2 rounded-lg bg-[#F8FAFC] text-[#475569] hover:text-[#0F172A] cursor-pointer"
                aria-label="Close analysis details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5">
              <p className="text-xs font-bold text-[#475569]">Digit Frequency Distribution (0 – 9)</p>
              <div className="grid grid-cols-5 sm:grid-cols-10 gap-2">
                {distRows.map((row) => {
                  const isTarget = String(row.digit) === predictedDigitDisplay;
                  return (
                    <div
                      key={row.digit}
                      className={`rounded-xl p-2.5 border text-center ${
                        isTarget ? 'bg-[#FFF1F2] border-[#E11D48]' : 'bg-[#F8FAFC] border-[#E2E8F0]'
                      }`}
                    >
                      <div className="h-16 flex items-end justify-center pb-1">
                        <div
                          className={`w-3.5 rounded-t ${isTarget ? 'bg-[#E11D48]' : 'bg-[#10B981]'}`}
                          style={{ height: `${Math.min(100, Math.max(12, row.pct * 4.5))}%` }}
                        />
                      </div>
                      <p className="text-xs font-mono-num font-bold text-[#0F172A]">{row.digit}</p>
                      <p className="text-[10px] font-mono-num text-[#64748B]">{row.pct}%</p>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3">
                <p className="text-[#64748B]">Differs ({predictedDigitDisplay})</p>
                <p className="font-mono-num font-extrabold text-[#059669] text-sm mt-1">
                  {liveAnalytics.differsPct.toFixed(1)}%
                </p>
              </div>
              <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3">
                <p className="text-[#64748B]">
                  Over {predictedDigitDisplay} / Under {predictedDigitDisplay}
                </p>
                <p className="font-mono-num font-extrabold text-[#0F172A] text-sm mt-1">
                  {liveAnalytics.overPct.toFixed(0)}% / {liveAnalytics.underPct.toFixed(0)}%
                </p>
              </div>
              <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3">
                <p className="text-[#64748B]">Even / Odd</p>
                <p className="font-mono-num font-extrabold text-[#0F172A] text-sm mt-1">
                  {liveAnalytics.evenPct.toFixed(0)}% / {liveAnalytics.oddPct.toFixed(0)}%
                </p>
              </div>
              <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3">
                <p className="text-[#64748B]">RSI (14) / Bias</p>
                <p className="font-mono-num font-extrabold text-[#0F172A] text-sm mt-1">
                  {analyzeSnapshot?.indicators?.rsi14 ? Number(analyzeSnapshot.indicators.rsi14).toFixed(1) : '—'} ·{' '}
                  {analyzeSnapshot?.smc?.bias || liveAnalytics.trend}
                </p>
              </div>
            </div>

            {displayedPred && (
              <div className="rounded-xl bg-[#F8FAFC] border border-[#A7F3D0] p-4 space-y-3">
                <div>
                  <span className="text-xs font-mono-num font-bold text-[#059669]">
                    {displayedPred.prediction_id} · {displayedPred.contract_type}
                  </span>
                  <p className="text-xs text-[#334155] mt-1">{displayedPred.rationale}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleSyncToDbot(displayedPred)}
                    className="px-4 py-2 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Open &amp; Sync in DBOT
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadXml(displayedPred)}
                    className="px-4 py-2 rounded-xl bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> Download Signed XML
                  </button>
                  <button
                    type="button"
                    disabled={executingTrade}
                    onClick={() => handleQuickExecute(displayedPred)}
                    className="px-4 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {executingTrade ? 'Executing...' : `Trade Now ($${displayedPred.stake})`}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* BIG PREDICTED DIGIT POPUP MODAL (5-MINUTE SIGNAL WINDOW) */}
      {predictedPopupOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPredictedPopupOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-md rounded-3xl bg-[#111827] text-white border-2 border-[#FACC15]/85 p-6 sm:p-8 shadow-2xl space-y-5 text-center"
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
                className={`px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider inline-flex items-center gap-1.5 ${
                  isPredValid
                    ? 'bg-[#10B981]/15 border border-[#10B981]/40 text-[#10B981]'
                    : 'bg-amber-500/15 border border-amber-400/40 text-amber-300'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                {isPredValid ? `Expires in ${countdownText} / 1:30` : 'EXPIRED — Instant Gamble / Scan'}
              </span>

              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-[#94A3B8]">
                Predicted Digit
              </p>

              {/* Huge Predicted Digit Box */}
              <div className="relative w-40 h-40 sm:w-48 sm:h-48 rounded-3xl border-[3px] border-[#FACC15] bg-[#1E293B] flex items-center justify-center shadow-[0_0_40px_rgba(250,204,21,0.28)]">
                <span className="font-mono-num text-8xl sm:text-9xl font-black text-[#FACC15] leading-none select-none">
                  {predictedDigitDisplay}
                </span>
                <span className="absolute -top-3 -right-3 w-9 h-9 rounded-full bg-[#10B981] text-white flex items-center justify-center shadow-lg">
                  <Check className="w-5 h-5 stroke-[3]" />
                </span>
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="inline-flex items-center gap-2 justify-center">
                  <BotContractTypeIcon
                    contractType={displayedPred?.contract_type || 'DIGITMATCH'}
                    barrier={predictedDigitDisplay}
                    className="w-6 h-6"
                  />
                  <h4 className="font-display text-2xl font-extrabold tracking-wide text-[#10B981]">
                    {displayedContract}
                  </h4>
                </div>
                <p className="text-xs text-[#CBD5E1] font-mono-num">
                  {activeInst?.display_name || selectedSymbol} · {botDuration}{' '}
                  {botDurationUnit === 't' ? 'Ticks' : botDurationUnit} · {displayedPct}% Confidence
                </p>
                {displayedPred?.rationale && (
                  <p className="text-xs text-[#94A3B8] max-w-sm mx-auto leading-relaxed">
                    {displayedPred.rationale}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              {displayedPred && (
                <>
                  <button
                    type="button"
                    disabled={executingTrade || !isPredValid}
                    onClick={() => {
                      setPredictedPopupOpen(false);
                      handleQuickExecute(displayedPred);
                    }}
                    className="flex-1 py-3 px-4 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-extrabold uppercase tracking-wide cursor-pointer disabled:opacity-50"
                  >
                    {executingTrade ? 'Executing...' : `Trade Now ($${displayedPred.stake})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPredictedPopupOpen(false);
                      handleSyncToDbot(displayedPred);
                    }}
                    className="flex-1 py-3 px-4 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-extrabold uppercase tracking-wide inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Sync DBOT</span>
                  </button>
                </>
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
