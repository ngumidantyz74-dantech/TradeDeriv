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
  BookOpen,
  PieChart,
  Settings,
  User,
  ChevronDown,
  Menu,
  X,
  Check,
  Play,
  Square,
  Download,
  RefreshCw,
  Trash2,
  Plus,
  Clock,
  Shuffle,
  Cpu,
  Gauge,
  Activity,
  TrendingUp,
  TrendingDown,
  ShieldCheck,
} from 'lucide-react';
import {
  QUANTUM_THEMES,
  normalizeQuantumUiConfig,
  type QuantumUiConfig,
} from '../lib/quantumTheme';
import { useApp } from '../context/AppContext';
import {
  apiFetch,
  fetchDerivTickHistoryDirect,
  subscribeDerivTicksDirect,
  sanitizeUiError,
  stopQuantumAnalysis,
} from '../lib/api';
import { BotInstrumentIcon, BotContractTypeIcon } from '../components/DerivBadges';
import type { QuantumPrediction, CandleData } from '../types';

type QuantumNavTab = 'analysis' | 'journal' | 'summary' | 'settings';
type AnalysisMode = 'auto' | 'digit' | 'directional';
type ContractFamily =
  | 'digit_barrier'
  | 'digit_parity'
  | 'directional'
  | 'barrier_option'
  | 'range_option'
  | 'fixed_ticks'
  | 'run_ticks'
  | 'accumulator'
  | 'multiplier';

type ExactContractType =
  | 'DIGITMATCH'
  | 'DIGITDIFF'
  | 'DIGITOVER'
  | 'DIGITUNDER'
  | 'DIGITEVEN'
  | 'DIGITODD'
  | 'CALL'
  | 'PUT'
  | 'HIGHER'
  | 'LOWER'
  | 'ONETOUCH'
  | 'NOTOUCH'
  | 'EXPIRYRANGE'
  | 'EXPIRYMISS'
  | 'ENDSIN'
  | 'ENDSOUT'
  | 'ASIANU'
  | 'ASIAND'
  | 'RESETCALL'
  | 'RESETPUT'
  | 'TICKHIGH'
  | 'TICKLOW'
  | 'RUNHIGH'
  | 'RUNLOW'
  | 'ACCU'
  | 'MULTUP'
  | 'MULTDOWN';

const SCAN_DURATION_SECONDS = 30;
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

interface ContractOptionDef {
  id: ExactContractType;
  category: string;
  title: string;
  shortLabel: string;
  mode: AnalysisMode;
  family: ContractFamily;
  syntheticOnly: boolean;
}

const CONTRACT_OPTIONS: ContractOptionDef[] = [
  // Digits
  { id: 'DIGITMATCH', category: 'Digits', title: 'Matches', shortLabel: 'MATCHES', mode: 'digit', family: 'digit_barrier', syntheticOnly: true },
  { id: 'DIGITDIFF', category: 'Digits', title: 'Differs', shortLabel: 'DIFFERS', mode: 'digit', family: 'digit_barrier', syntheticOnly: true },
  { id: 'DIGITOVER', category: 'Digits', title: 'Over', shortLabel: 'OVER', mode: 'digit', family: 'digit_barrier', syntheticOnly: true },
  { id: 'DIGITUNDER', category: 'Digits', title: 'Under', shortLabel: 'UNDER', mode: 'digit', family: 'digit_barrier', syntheticOnly: true },
  { id: 'DIGITEVEN', category: 'Digits', title: 'Even', shortLabel: 'EVEN', mode: 'digit', family: 'digit_parity', syntheticOnly: true },
  { id: 'DIGITODD', category: 'Digits', title: 'Odd', shortLabel: 'ODD', mode: 'digit', family: 'digit_parity', syntheticOnly: true },
  // Up/Down
  { id: 'CALL', category: 'Up/Down', title: 'Rise', shortLabel: 'RISE', mode: 'directional', family: 'directional', syntheticOnly: false },
  { id: 'PUT', category: 'Up/Down', title: 'Fall', shortLabel: 'FALL', mode: 'directional', family: 'directional', syntheticOnly: false },
  { id: 'HIGHER', category: 'Up/Down', title: 'Higher', shortLabel: 'HIGHER', mode: 'directional', family: 'barrier_option', syntheticOnly: false },
  { id: 'LOWER', category: 'Up/Down', title: 'Lower', shortLabel: 'LOWER', mode: 'directional', family: 'barrier_option', syntheticOnly: false },
  // Touch/No Touch
  { id: 'ONETOUCH', category: 'Touch/No Touch', title: 'Touch', shortLabel: 'TOUCH', mode: 'directional', family: 'barrier_option', syntheticOnly: false },
  { id: 'NOTOUCH', category: 'Touch/No Touch', title: 'No Touch', shortLabel: 'NO TOUCH', mode: 'directional', family: 'barrier_option', syntheticOnly: false },
  // In/Out
  { id: 'EXPIRYRANGE', category: 'In/Out', title: 'Stays In', shortLabel: 'STAYS IN', mode: 'directional', family: 'range_option', syntheticOnly: false },
  { id: 'EXPIRYMISS', category: 'In/Out', title: 'Goes Out', shortLabel: 'GOES OUT', mode: 'directional', family: 'range_option', syntheticOnly: false },
  { id: 'ENDSIN', category: 'In/Out', title: 'Ends In', shortLabel: 'ENDS IN', mode: 'directional', family: 'range_option', syntheticOnly: false },
  { id: 'ENDSOUT', category: 'In/Out', title: 'Ends Out', shortLabel: 'ENDS OUT', mode: 'directional', family: 'range_option', syntheticOnly: false },
  // Asians
  { id: 'ASIANU', category: 'Asians', title: 'Asian Up', shortLabel: 'ASIAN UP', mode: 'directional', family: 'directional', syntheticOnly: true },
  { id: 'ASIAND', category: 'Asians', title: 'Asian Down', shortLabel: 'ASIAN DOWN', mode: 'directional', family: 'directional', syntheticOnly: true },
  // Reset Call/Reset Put
  { id: 'RESETCALL', category: 'Reset Call/Reset Put', title: 'Reset Call', shortLabel: 'RESET CALL', mode: 'directional', family: 'directional', syntheticOnly: true },
  { id: 'RESETPUT', category: 'Reset Call/Reset Put', title: 'Reset Put', shortLabel: 'RESET PUT', mode: 'directional', family: 'directional', syntheticOnly: true },
  // High/Low Ticks
  { id: 'TICKHIGH', category: 'High/Low Ticks', title: 'High Tick', shortLabel: 'HIGH TICK', mode: 'directional', family: 'fixed_ticks', syntheticOnly: true },
  { id: 'TICKLOW', category: 'High/Low Ticks', title: 'Low Tick', shortLabel: 'LOW TICK', mode: 'directional', family: 'fixed_ticks', syntheticOnly: true },
  // Only Ups/Only Downs
  { id: 'RUNHIGH', category: 'Only Ups/Only Downs', title: 'Only Ups', shortLabel: 'ONLY UPS', mode: 'directional', family: 'run_ticks', syntheticOnly: true },
  { id: 'RUNLOW', category: 'Only Ups/Only Downs', title: 'Only Downs', shortLabel: 'ONLY DOWNS', mode: 'directional', family: 'run_ticks', syntheticOnly: true },
  // Accumulators
  { id: 'ACCU', category: 'Accumulators', title: 'Accumulators', shortLabel: 'ACCU', mode: 'directional', family: 'accumulator', syntheticOnly: true },
  // Multipliers
  { id: 'MULTUP', category: 'Multipliers', title: 'Multipliers Up', shortLabel: 'MULT UP', mode: 'directional', family: 'multiplier', syntheticOnly: false },
  { id: 'MULTDOWN', category: 'Multipliers', title: 'Multipliers Down', shortLabel: 'MULT DOWN', mode: 'directional', family: 'multiplier', syntheticOnly: false },
];

const CONTRACT_GROUPS = Array.from(new Set(CONTRACT_OPTIONS.map((c) => c.category))).map((cat) => ({
  category: cat,
  items: CONTRACT_OPTIONS.filter((c) => c.category === cat),
}));

const GROWTH_RATE_OPTIONS = [1, 2, 3, 4, 5];
const MULTIPLIER_OPTIONS = [50, 100, 200, 500, 1000];

function getContractMeta(ct: string): ContractOptionDef {
  const upper = String(ct || 'DIGITMATCH').toUpperCase().trim();
  return CONTRACT_OPTIONS.find((c) => c.id === upper) || CONTRACT_OPTIONS[0];
}

function getContractCapabilities(ct: string) {
  const meta = getContractMeta(ct);
  const f = meta.family;
  return {
    meta,
    isDigitBarrier: f === 'digit_barrier',
    isDigitParity: f === 'digit_parity',
    isFixedTicks: f === 'fixed_ticks',
    isRunTicks: f === 'run_ticks',
    isAccumulator: f === 'accumulator',
    isMultiplier: f === 'multiplier',
    isBarrierOption: f === 'barrier_option',
    isRangeOption: f === 'range_option',
    usesTicks: f !== 'accumulator' && f !== 'multiplier',
    tickChoices: f === 'fixed_ticks' ? [5] : f === 'run_ticks' ? [2, 3, 4, 5] : [1, 2, 3, 4, 5],
  };
}

function isSyntheticSymbol(symbol: string): boolean {
  return /^(1HZ|R_|JD|RDBULL|RDBEAR|STPIDX)/i.test(String(symbol || '').trim());
}

function formatContractHeading(contractType: string, barrier?: string | number | null): string {
  const ct = String(contractType || 'DIGITMATCH').toUpperCase().trim();
  const b = barrier !== undefined && barrier !== null ? String(barrier).trim() : '';
  if (ct === 'DIGITMATCH') return b ? `MATCHES ${b}` : 'MATCHES';
  if (ct === 'DIGITDIFF') return b ? `DIFFERS ${b}` : 'DIFFERS';
  if (ct === 'DIGITOVER') return b ? `OVER ${b}` : 'OVER';
  if (ct === 'DIGITUNDER') return b ? `UNDER ${b}` : 'UNDER';
  const meta = CONTRACT_OPTIONS.find((c) => c.id === ct);
  return meta ? meta.shortLabel : ct;
}

function randomDigit0to9(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % 10;
  }
  return Math.floor(Math.random() * 10);
}

function generateRandomMovingTick(
  prevSpot: number,
  decimals: number,
  stepUnit: number
): { spot: number; digit: number; dir: 'up' | 'down' } {
  const digit = randomDigit0to9();
  const factor = Math.pow(10, decimals);
  const dirSign = Math.random() >= 0.5 ? 1 : -1;
  const magnitude = stepUnit * (0.35 + Math.random() * 2.65);
  const rough = Math.max(1 / factor, prevSpot + dirSign * magnitude);
  const scaled = Math.round(rough * factor);
  const baseTen = Math.floor(scaled / 10) * 10;
  let spot = (baseTen + digit) / factor;
  if (spot <= 0) spot = (10 + digit) / factor;
  return {
    spot,
    digit,
    dir: spot >= prevSpot ? 'up' : 'down',
  };
}

const RoboticEyeMark: React.FC<{ active?: boolean }> = ({ active = false }) => (
  <svg viewBox="0 0 40 40" className="w-8 h-8 shrink-0" fill="none" aria-hidden="true">
    <rect x="3" y="6" width="34" height="28" rx="8" fill="#0F172A" stroke={active ? '#10B981' : '#334155'} strokeWidth="1.8" />
    <path d="M9 12H13M27 12H31M9 28H13M27 28H31" stroke="#38BDF8" strokeWidth="1.6" strokeLinecap="round" />
    <circle cx="20" cy="20" r="7.5" stroke={active ? '#10B981' : '#E11D48'} strokeWidth="2" strokeDasharray="4 3" />
    <circle cx="20" cy="20" r="3.2" fill={active ? '#FACC15' : '#FF444F'} />
  </svg>
);

interface QuantumBillingStatus {
  monthlyUsd: number;
  paidUsd: number;
  balanceDueUsd: number;
  status: string;
  scanningFrozen: boolean;
  suspended: boolean;
}

export const AnalysisToolPage: React.FC<{
  standalone?: boolean;
  onQuantumLogout?: () => void;
  quantumBilling?: QuantumBillingStatus | null;
  quantumUiConfig?: Partial<QuantumUiConfig> | null;
}> = ({
  standalone = false,
  onQuantumLogout,
  quantumBilling = null,
  quantumUiConfig = null,
}) => {
  const {
    user,
    instruments,
    selectedSymbol,
    setSelectedSymbol,
    isDbLocked,
    wsConnected,
    logout,
    showToast,
  } = useApp();
  const [liveQuantumBilling, setLiveQuantumBilling] = useState<QuantumBillingStatus | null>(quantumBilling);

  useEffect(() => {
    setLiveQuantumBilling(quantumBilling);
  }, [quantumBilling]);

  const uiConfig = useMemo(() => normalizeQuantumUiConfig(quantumUiConfig), [quantumUiConfig]);
  const uiTheme = QUANTUM_THEMES[uiConfig.theme];
  const isRightSidebar = uiConfig.alignment === 'right';
  const isTopNav = uiConfig.alignment === 'top-nav';
  const isCenteredLayout = uiConfig.alignment === 'center';
  const isSplitLayout = uiConfig.alignment === 'split';
  const stageDensityClass =
    uiConfig.density === 'compact'
      ? 'p-2.5 sm:p-3.5 lg:p-4 gap-2.5'
      : uiConfig.density === 'spacious'
        ? 'p-4 sm:p-7 lg:p-8 gap-6'
        : 'p-3 sm:p-5 lg:p-6 gap-4';
  const scannerOrderClass =
    uiConfig.panelOrder === 'scanner-first'
      ? 'order-1'
      : uiConfig.panelOrder === 'chart-first'
        ? 'order-2'
        : 'order-3';
  const chartOrderClass =
    uiConfig.panelOrder === 'chart-first'
      ? 'order-1'
      : uiConfig.panelOrder === 'telemetry-first'
        ? 'order-2'
        : 'order-2';
  const telemetryOrderClass =
    uiConfig.panelOrder === 'telemetry-first'
      ? 'order-1'
      : 'order-3';

  const handleLogout = useCallback(async () => {
    if (standalone) {
      try {
        await fetch('/api/quantum/auth/logout', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
        });
      } catch {
        // still clear local Quantum view state
      }
      onQuantumLogout?.();
      return;
    }
    logout();
  }, [standalone, onQuantumLogout, logout]);

  const [navTab, setNavTab] = useState<QuantumNavTab>('analysis');
  const [discoveredDigit, setDiscoveredDigit] = useState<number>(0);
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>('digit');
  const [selectedExactContract, setSelectedExactContract] = useState<ExactContractType>('DIGITMATCH');
  const [tickCount, setTickCount] = useState<number>(200);
  const [quantumStake, setQuantumStake] = useState<string>('1');
  const [scanDuration, setScanDuration] = useState<number>(1);
  const [accuGrowthRate, setAccuGrowthRate] = useState<number>(3);
  const [multiplierValue, setMultiplierValue] = useState<number>(200);
  const [autoScanEnabled, setAutoScanEnabled] = useState<boolean>(false);

  // Robotic 30s scanner simulation state
  const [scanProgressPct, setScanProgressPct] = useState<number>(0);
  const [scanSecondsLeft, setScanSecondsLeft] = useState<number>(0);
  const [simMarketSpot, setSimMarketSpot] = useState<number | null>(null);
  const [simScanningDigit, setSimScanningDigit] = useState<number>(0);
  const [simTickTape, setSimTickTape] = useState<number[]>([]);
  const [simDirectionTape, setSimDirectionTape] = useState<Array<'up' | 'down'>>([]);
  const [simDigitDist, setSimDigitDist] = useState<Array<{ digit: number; count: number; pct: number }>>([]);
  const [simParity, setSimParity] = useState<{ evenPct: number; oddPct: number }>({ evenPct: 50, oddPct: 50 });
  const [simTrend, setSimTrend] = useState<{ risePct: number; fallPct: number }>({ risePct: 50, fallPct: 50 });
  const [simSampleCount, setSimSampleCount] = useState<number>(0);
  const scanRunIdRef = useRef<number>(0);
  const scanIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastLiveTickAtRef = useRef<number>(Date.now());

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

  // Journal states
  const [journalEntries, setJournalEntries] = useState<JournalRow[]>([]);
  const [journalLoading, setJournalLoading] = useState<boolean>(false);
  const [newJournalText, setNewJournalText] = useState<string>('');
  const [newJournalLessons, setNewJournalLessons] = useState<string>('');

  const contractCaps = useMemo(
    () => getContractCapabilities(selectedExactContract),
    [selectedExactContract]
  );

  // Enforce Deriv contract-compatible markets (Digits, High/Low Ticks, Only Ups/Downs, Asians, Reset, Accumulators run on Derived indices)
  const compatibleInstruments = useMemo(() => {
    if (!contractCaps.meta.syntheticOnly) return instruments;
    const synthetics = instruments.filter((i) => isSyntheticSymbol(i.symbol));
    return synthetics.length > 0 ? synthetics : instruments;
  }, [instruments, contractCaps.meta.syntheticOnly]);

  useEffect(() => {
    if (
      contractCaps.meta.syntheticOnly &&
      compatibleInstruments.length > 0 &&
      !compatibleInstruments.some((i) => i.symbol === selectedSymbol)
    ) {
      setSelectedSymbol(compatibleInstruments[0].symbol);
    }
  }, [contractCaps.meta.syntheticOnly, compatibleInstruments, selectedSymbol, setSelectedSymbol]);

  const activeInst =
    compatibleInstruments.find((i) => i.symbol === selectedSymbol) ||
    instruments.find((i) => i.symbol === selectedSymbol) ||
    compatibleInstruments[0] ||
    instruments[0];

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
        lastLiveTickAtRef.current = Date.now();
        setTicksLoading(false);
        setPrices((prev) => [...prev.slice(-(tickCount - 1)), quote]);
      },
      isDbLocked
    );

    const idleRandomPulse = setInterval(() => {
      if (!active) return;
      if (Date.now() - lastLiveTickAtRef.current < 900) return;
      setPrices((prev) => {
        const base = prev[prev.length - 1] ?? activeInst?.price ?? 1000;
        const step = Math.max(Math.pow(10, -decimals), base * 0.00035);
        const tick = generateRandomMovingTick(base, decimals, step);
        return [...prev.slice(-(tickCount - 1)), tick.spot];
      });
    }, 800);

    return () => {
      active = false;
      clearInterval(idleRandomPulse);
      unsub();
    };
  }, [selectedSymbol, tickCount, isDbLocked, activeInst?.price, decimals]);

  // Live candlestick loader
  const loadCandles = useCallback(async () => {
    const rid = ++candleReqIdRef.current;
    try {
      const res = await apiFetch<{ candles: CandleData[] }>(
        `/api/market/candles?symbol=${encodeURIComponent(selectedSymbol)}&granularity=60&count=120&mock=${isDbLocked ? '1' : '0'}`,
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
    }, 15000);
    return () => clearInterval(timer);
  }, [loadCandles]);

  // Initialize lightweight-charts
  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el || navTab !== 'analysis') return;

    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight || 230,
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
          height: chartContainerRef.current.clientHeight || 230,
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
      const res = await apiFetch<{ predictions: QuantumPrediction[] }>('/api/quantum/predictions', {
        cache: 'no-store',
      });
      const list = res.predictions || [];
      setPredictions(list);
      if (list.length > 0) {
        setActivePrediction((curr) => curr || list[0]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        standalone &&
        onQuantumLogout &&
        /401|revoked|quantum.*auth|sign in|expired|session/i.test(msg)
      ) {
        onQuantumLogout();
      }
    }
  }, [standalone, onQuantumLogout]);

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

  const loadDetailsAnalytics = useCallback(async () => {
    try {
      const res = await apiFetch<any>(
        `/api/intelligence/analyze?symbol=${encodeURIComponent(selectedSymbol)}&granularity=300&count=120`,
        { skipAuth: true, cache: 'no-store' }
      );
      setAnalyzeSnapshot(res);
    } catch {
      // ignore
    }
  }, [selectedSymbol]);

  useEffect(() => {
    loadPredictions();
  }, [loadPredictions]);

  useEffect(() => {
    if (navTab === 'journal') loadJournal();
  }, [navTab, loadJournal]);

  useEffect(() => {
    if (detailsOpen) {
      loadDetailsAnalytics();
    }
  }, [detailsOpen, loadDetailsAnalytics]);

  // Live digit, parity & directional telemetry computed continuously from real incoming ticks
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
      activePrediction?.barrier !== undefined &&
      activePrediction.barrier !== '' &&
      Number.isInteger(Number(activePrediction.barrier))
        ? Math.max(0, Math.min(9, Number(activePrediction.barrier) || 0))
        : discoveredDigit;

    const selectedCount = counts[focusDigit] || 0;
    const matchesPct = Number(((selectedCount / n) * 100).toFixed(2));
    const differsPct = Number((((n - selectedCount) / n) * 100).toFixed(2));
    const overPct = Number(((digits.filter((d) => d > focusDigit).length / n) * 100).toFixed(2));
    const underPct = Number(((digits.filter((d) => d < focusDigit).length / n) * 100).toFixed(2));
    const evenPct = Number(((digits.filter((d) => d % 2 === 0).length / n) * 100).toFixed(2));
    const oddPct = Number((100 - evenPct).toFixed(2));

    let rises = 0;
    let falls = 0;
    for (let i = 1; i < list.length; i++) {
      if (list[i] >= list[i - 1]) rises++;
      else falls++;
    }
    const risePct = Number(((rises / Math.max(1, rises + falls)) * 100).toFixed(1));
    const fallPct = Number((100 - risePct).toFixed(1));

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
    const startIdx = list.length - tailLen;
    const recentSequence = hasData
      ? list.slice(-tailLen).map((p, idx) => {
          const globalIdx = startIdx + idx;
          const d = digits[globalIdx] ?? 0;
          const prevPrice = globalIdx > 0 ? list[globalIdx - 1] : p;
          return {
            seqIndex: globalIdx + 1,
            digit: d,
            price: p,
            dir: p >= prevPrice ? ('up' as const) : ('down' as const),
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
      risePct,
      fallPct,
      dist,
      recentSequence,
      trend,
      momentum,
      volatility,
      pattern,
    };
  }, [prices, activeInst?.price, decimals, activePrediction?.barrier, discoveredDigit]);

  // 30-second randomized robotic market scan (Deriv third-party digit analyser style)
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
      const caps = getContractCapabilities(exactCt);
      const effectiveDuration = caps.isFixedTicks
        ? 5
        : caps.isRunTicks
          ? Math.max(2, Math.min(5, scanDuration))
          : scanDuration;

      const totalDurationMs = SCAN_DURATION_MS;
      const startedAt = Date.now();
      const baseSpot = pricesRef.current[pricesRef.current.length - 1] ?? activeInst?.price ?? 1000;
      const stepUnit = Math.max(Math.pow(10, -decimals), baseSpot * 0.00035);
      let rollingSpot = baseSpot;

      const simCounts = Array(10).fill(0);
      let simTotal = 0;
      let simEven = 0;
      let simRise = 0;
      const initialTape: number[] = [];
      const initialDirs: Array<'up' | 'down'> = [];

      for (let i = 0; i < 10; i++) {
        const seedTick = generateRandomMovingTick(rollingSpot, decimals, stepUnit);
        rollingSpot = seedTick.spot;
        simCounts[seedTick.digit] += 1;
        simTotal += 1;
        if (seedTick.digit % 2 === 0) simEven += 1;
        if (seedTick.dir === 'up') simRise += 1;
        initialTape.push(seedTick.digit);
        initialDirs.push(seedTick.dir);
      }

      setScanTelemetry(null);
      setIsScanning(true);
      setScanProgressPct(1);
      setScanSecondsLeft(SCAN_DURATION_SECONDS);
      setSimMarketSpot(rollingSpot);
      setSimScanningDigit(initialTape[initialTape.length - 1] ?? randomDigit0to9());
      setSimTickTape(initialTape);
      setSimDirectionTape(initialDirs);
      setSimSampleCount(simTotal);
      setSimDigitDist(
        simCounts.map((c, d) => ({
          digit: d,
          count: c,
          pct: Number(((c / Math.max(1, simTotal)) * 100).toFixed(1)),
        }))
      );
      setSimParity({
        evenPct: Number(((simEven / Math.max(1, simTotal)) * 100).toFixed(1)),
        oddPct: Number((((simTotal - simEven) / Math.max(1, simTotal)) * 100).toFixed(1)),
      });
      setSimTrend({
        risePct: Number(((simRise / Math.max(1, simTotal)) * 100).toFixed(1)),
        fallPct: Number((((simTotal - simRise) / Math.max(1, simTotal)) * 100).toFixed(1)),
      });

      await new Promise<void>((resolve) => {
        scanIntervalRef.current = setInterval(() => {
          if (scanRunIdRef.current !== runId) {
            resolve();
            return;
          }

          const elapsed = Date.now() - startedAt;
          const ratio = Math.min(1, elapsed / totalDurationMs);
          const remaining = Math.max(0, Math.ceil((totalDurationMs - elapsed) / 1000));
          setScanSecondsLeft(remaining);
          setScanProgressPct(Math.max(1, Math.min(99, Math.round(ratio * 100))));

          const nextTick = generateRandomMovingTick(rollingSpot, decimals, stepUnit);
          rollingSpot = nextTick.spot;
          simCounts[nextTick.digit] += 1;
          simTotal += 1;
          if (nextTick.digit % 2 === 0) simEven += 1;
          if (nextTick.dir === 'up') simRise += 1;

          setSimMarketSpot(rollingSpot);
          setSimScanningDigit(nextTick.digit);
          setSimTickTape((prev) => [...prev.slice(-9), nextTick.digit]);
          setSimDirectionTape((prev) => [...prev.slice(-9), nextTick.dir]);
          setSimSampleCount(simTotal);
          setSimDigitDist(
            simCounts.map((c, d) => ({
              digit: d,
              count: c,
              pct: Number(((c / Math.max(1, simTotal)) * 100).toFixed(1)),
            }))
          );
          setSimParity({
            evenPct: Number(((simEven / Math.max(1, simTotal)) * 100).toFixed(1)),
            oddPct: Number((((simTotal - simEven) / Math.max(1, simTotal)) * 100).toFixed(1)),
          });
          setSimTrend({
            risePct: Number(((simRise / Math.max(1, simTotal)) * 100).toFixed(1)),
            fallPct: Number((((simTotal - simRise) / Math.max(1, simTotal)) * 100).toFixed(1)),
          });

          if (elapsed >= totalDurationMs) {
            if (scanIntervalRef.current) {
              clearInterval(scanIntervalRef.current);
              scanIntervalRef.current = null;
            }
            resolve();
          }
        }, 170);
      });

      if (scanRunIdRef.current !== runId) return;

      const finalSimDist = simCounts.map((c, d) => ({
        digit: d,
        count: c,
        pct: Number(((c / Math.max(1, simTotal)) * 100).toFixed(1)),
      }));
      const hotPool = [...finalSimDist].sort((a, b) => b.count - a.count || Math.random() - 0.5);
      const coldPool = [...finalSimDist].sort((a, b) => a.count - b.count || Math.random() - 0.5);

      let finalDigit = randomDigit0to9();
      if (exactCt === 'DIGITMATCH') {
        const candidates = hotPool.slice(0, 3);
        finalDigit =
          Math.random() < 0.72
            ? candidates[Math.floor(Math.random() * candidates.length)].digit
            : randomDigit0to9();
      } else if (exactCt === 'DIGITDIFF') {
        const candidates = coldPool.slice(0, 3);
        finalDigit =
          Math.random() < 0.72
            ? candidates[Math.floor(Math.random() * candidates.length)].digit
            : randomDigit0to9();
      } else if (exactCt === 'DIGITOVER') {
        const lowBarriers = [0, 1, 2, 3, 4];
        finalDigit = lowBarriers[Math.floor(Math.random() * lowBarriers.length)];
      } else if (exactCt === 'DIGITUNDER') {
        const highBarriers = [5, 6, 7, 8, 9];
        finalDigit = highBarriers[Math.floor(Math.random() * highBarriers.length)];
      }

      const simEvenPct = (simEven / Math.max(1, simTotal)) * 100;
      const simRisePct = (simRise / Math.max(1, simTotal)) * 100;
      const finalConfidence = Number(
        (exactCt === 'DIGITDIFF'
          ? 85.2 + Math.random() * 9.8
          : exactCt === 'DIGITMATCH'
            ? 73.5 + Math.random() * 18.5
            : exactCt === 'DIGITOVER' || exactCt === 'DIGITUNDER'
              ? 68.4 + Math.random() * 22.0
              : 66.5 + Math.random() * 23.0
        ).toFixed(1)
      );

      const finalSimTelemetry: ScanTelemetry = {
        dataPoints: simTotal,
        targetDigit: finalDigit,
        targetDigitPct: finalSimDist[finalDigit]?.pct ?? 10,
        digitDistribution: finalSimDist,
        trend: simRisePct >= 52 ? 'Uptrend' : simRisePct <= 48 ? 'Downtrend' : 'Sideways',
        momentum: Math.abs(simRisePct - 50) > 6 ? 'Strong' : 'Moderate',
        volatility: 'Moderate',
        pattern: simEvenPct >= 50 ? 'Bullish' : 'Bearish',
      };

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
            scannedDigit: String(finalDigit),
            scannedProbability: finalConfidence,
            analysisMode,
            contractType: exactCt,
            duration: effectiveDuration,
            durationUnit: 't',
          }),
        });

        if (scanRunIdRef.current !== runId) return;

        setScanTelemetry(finalSimTelemetry);

        if (res.prediction) {
          const syncedPrediction = res.prediction;
          const lockedDigit =
            syncedPrediction.barrier !== undefined &&
            syncedPrediction.barrier !== '' &&
            Number.isInteger(Number(syncedPrediction.barrier))
              ? Math.max(0, Math.min(9, Number(syncedPrediction.barrier)))
              : finalDigit;

          setDiscoveredDigit(lockedDigit);
          setActivePrediction(syncedPrediction);
          setPredictions((prev) => [
            syncedPrediction,
            ...prev.filter((p) => p.prediction_id !== syncedPrediction.prediction_id),
          ]);

          const emailKey = String(user?.email || '').trim().toLowerCase();
          if (emailKey) {
            const bridgePayload = {
              type: 'QUANTUM_SIGNAL',
              userEmail: emailKey,
              predictionId: syncedPrediction.prediction_id,
              symbol: syncedPrediction.instrument,
              contractType: syncedPrediction.contract_type,
              barrier: String(syncedPrediction.barrier ?? lockedDigit),
              expiresAt: syncedPrediction.expires_at,
            };
            try {
              localStorage.setItem(`td_quantum_dbot_bridge:${emailKey}`, JSON.stringify(bridgePayload));
            } catch {
              // ignore storage errors
            }
            if (typeof BroadcastChannel !== 'undefined') {
              try {
                const ch = new BroadcastChannel('td_quantum_dbot_bridge');
                ch.postMessage(bridgePayload);
                ch.close();
              } catch {
                // ignore broadcast errors
              }
            }
          }

          if (!silent) {
            setPredictedPopupOpen(true);
          }
          const heading = formatContractHeading(
            syncedPrediction.contract_type,
            syncedPrediction.barrier
          );
          showToast(
            `${targetSymbol} · ${heading} locked (${Number(syncedPrediction.probability).toFixed(1)}%)`,
            'success'
          );
        }
      } catch (err) {
        const msg = sanitizeUiError(err, 'Scan failed.');
        if (/frozen|suspended|20 USD/i.test(msg)) {
          setLiveQuantumBilling((prev) =>
            prev
              ? { ...prev, scanningFrozen: true, suspended: /suspended/i.test(msg) }
              : {
                  monthlyUsd: 20,
                  paidUsd: 0,
                  balanceDueUsd: 20,
                  status: /suspended/i.test(msg) ? 'suspended' : 'frozen',
                  scanningFrozen: true,
                  suspended: /suspended/i.test(msg),
                }
          );
        }
        if (scanRunIdRef.current === runId && !silent) {
          showToast(msg, 'error');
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
          setSimDirectionTape([]);
          setSimDigitDist([]);
          setSimSampleCount(0);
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
      scanDuration,
      showToast,
      activeInst?.price,
      decimals,
      user?.email,
    ]
  );

  // Pick a random contract-compatible market and run full 30s robotic scan
  const handleRandomMarketScan = useCallback(() => {
    const pool = compatibleInstruments.length > 0 ? compatibleInstruments : instruments;
    const candidates = pool.length > 1 ? pool.filter((i) => i.symbol !== selectedSymbol) : pool;
    const pickedInst = candidates[Math.floor(Math.random() * candidates.length)] || pool[0];
    const nextSymbol = pickedInst?.symbol || selectedSymbol;

    setSelectedSymbol(nextSymbol);
    executeQuantumScan(false, nextSymbol, selectedExactContract);
  }, [compatibleInstruments, instruments, selectedSymbol, selectedExactContract, setSelectedSymbol, executeQuantumScan]);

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
    setSimDirectionTape([]);
    setSimDigitDist([]);
    setSimSampleCount(0);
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
    const found = getContractMeta(nextCt);
    const caps = getContractCapabilities(found.id);
    setSelectedExactContract(found.id);
    setAnalysisMode(found.mode);
    if (caps.isFixedTicks) {
      setScanDuration(5);
    } else if (caps.isRunTicks && (scanDuration < 2 || scanDuration > 5)) {
      setScanDuration(5);
    }
  };

  const handleDownloadXml = async (pred: QuantumPrediction) => {
    try {
      const resp = await fetch(`/api/quantum/predictions/${encodeURIComponent(pred.prediction_id)}/xml`, {
        credentials: 'same-origin',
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

  const handleAddJournalEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newJournalText.trim()) return;
    try {
      await apiFetch('/api/journal', {
        method: 'POST',
        body: JSON.stringify({
          symbol: selectedSymbol,
          side: activePrediction?.contract_type || selectedExactContract,
          strategy_key: 'dqi_analyser',
          timeframe: contractCaps.isAccumulator
            ? `${accuGrowthRate}%`
            : contractCaps.isMultiplier
              ? `x${multiplierValue}`
              : `${scanDuration}t`,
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

  // Active signal values (prioritize live selection if activePrediction matches or display active signal cleanly)
  const displayedPred = activePrediction;
  const effectiveContractId = displayedPred?.contract_type || selectedExactContract;
  const activeCaps = useMemo(
    () => getContractCapabilities(isScanning ? selectedExactContract : effectiveContractId),
    [isScanning, selectedExactContract, effectiveContractId]
  );

  const remainingSecs = displayedPred
    ? Math.max(0, Math.floor((new Date(displayedPred.expires_at).getTime() - nowMs) / 1000))
    : 0;
  const isPredValid = Boolean(
    displayedPred &&
      displayedPred.validity_status === 'VALID' &&
      displayedPred.execution_eligibility !== 'EXPIRED' &&
      remainingSecs > 0
  );

  const liveEvenPct = isScanning ? simParity.evenPct : liveAnalytics.evenPct;
  const liveOddPct = isScanning ? simParity.oddPct : liveAnalytics.oddPct;
  const liveRisePct = isScanning ? simTrend.risePct : liveAnalytics.risePct;
  const liveFallPct = isScanning ? simTrend.fallPct : liveAnalytics.fallPct;

  const displayedPct = isScanning
    ? activeCaps.isDigitParity
      ? Math.max(liveEvenPct, liveOddPct).toFixed(1)
      : activeCaps.isDigitBarrier
        ? (simDigitDist[simScanningDigit]?.pct ?? 10).toFixed(1)
        : Math.max(liveRisePct, liveFallPct).toFixed(1)
    : displayedPred
      ? Number(displayedPred.probability).toFixed(1)
      : liveAnalytics.hasData
        ? activeCaps.isDigitParity
          ? Math.max(liveAnalytics.evenPct, liveAnalytics.oddPct).toFixed(1)
          : activeCaps.isDigitBarrier
            ? liveAnalytics.matchesPct.toFixed(1)
            : Math.max(liveAnalytics.risePct, liveAnalytics.fallPct).toFixed(1)
        : '—';

  const predictedDigitDisplay =
    displayedPred?.barrier !== undefined && displayedPred.barrier !== ''
      ? displayedPred.barrier
      : String(discoveredDigit);

  const displayedContract = displayedPred
    ? formatContractHeading(displayedPred.contract_type, displayedPred.barrier)
    : activeCaps.isDigitBarrier
      ? `${activeCaps.meta.shortLabel} ${discoveredDigit}`
      : activeCaps.meta.shortLabel;

  const trendValue = scanTelemetry?.trend || liveAnalytics.trend;
  const momentumValue = scanTelemetry?.momentum || liveAnalytics.momentum;
  const volatilityValue = scanTelemetry?.volatility || liveAnalytics.volatility;
  const patternValue = scanTelemetry?.pattern || liveAnalytics.pattern;
  const distRows =
    isScanning && simDigitDist.length > 0
      ? simDigitDist
      : (isPredValid ? scanTelemetry?.digitDistribution : null) || liveAnalytics.dist;
  const maxDigitPct = Math.max(...distRows.map((r) => r.pct), 0);
  const minDigitPct = Math.min(...distRows.map((r) => r.pct), 100);

  // Signal analytics derived purely from scanner predictions (zero main-site trade/wallet leakage)
  const activeSignalsCount = useMemo(
    () =>
      predictions.filter(
        (p) =>
          p.validity_status === 'VALID' &&
          p.execution_eligibility !== 'EXPIRED' &&
          new Date(p.expires_at).getTime() > nowMs
      ).length,
    [predictions, nowMs]
  );

  const avgSignalConfidence = useMemo(() => {
    if (predictions.length === 0) return 0;
    const total = predictions.reduce((sum, p) => sum + Number(p.probability || 0), 0);
    return total / predictions.length;
  }, [predictions]);

  const contractDistribution = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of predictions) {
      const k = p.contract_type || 'DIGITMATCH';
      map.set(k, (map.get(k) || 0) + 1);
    }
    return Array.from(map.entries())
      .map(([contractType, count]) => ({
        contractType,
        title: getContractMeta(contractType).title,
        count,
      }))
      .sort((a, b) => b.count - a.count);
  }, [predictions]);

  const navItems: Array<{ id: QuantumNavTab; label: string; shortLabel: string; icon: React.ComponentType<any> }> = [
    { id: 'analysis', label: 'DQI Analyser', shortLabel: 'Analyser', icon: Cpu },
    { id: 'journal', label: 'Journal', shortLabel: 'Journal', icon: BookOpen },
    { id: 'summary', label: 'Summary', shortLabel: 'Summary', icon: PieChart },
    { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: Settings },
  ];

  const countdownText = isPredValid
    ? `${Math.floor(remainingSecs / 60)}:${String(remainingSecs % 60).padStart(2, '0')}`
    : 'Expired';

  const scanClockText = `${String(Math.floor(scanSecondsLeft / 60)).padStart(2, '0')}:${String(
    scanSecondsLeft % 60
  ).padStart(2, '0')}`;

  // Circular SVG arc geometry for 30s scan progress ring
  const arcRadius = 64;
  const arcCircumference = 2 * Math.PI * arcRadius;
  const arcOffset = arcCircumference * (1 - (isScanning ? scanProgressPct : isPredValid ? 100 : 0) / 100);

  // Center chamber badge text & sublabel adapted strictly to the active contract type
  const centerCoreContent = useMemo(() => {
    if (isScanning) {
      if (contractCaps.isDigitBarrier) {
        return { main: String(simScanningDigit), sub: `${scanProgressPct}%`, sizeCls: 'text-4xl' };
      }
      if (contractCaps.isDigitParity) {
        return { main: simScanningDigit % 2 === 0 ? 'EVEN' : 'ODD', sub: `${scanProgressPct}%`, sizeCls: 'text-xl' };
      }
      if (contractCaps.isAccumulator) {
        return { main: `+${accuGrowthRate}%`, sub: 'ACCU', sizeCls: 'text-2xl' };
      }
      if (contractCaps.isMultiplier) {
        return { main: `x${multiplierValue}`, sub: contractCaps.meta.id === 'MULTUP' ? 'UP' : 'DOWN', sizeCls: 'text-2xl' };
      }
      return {
        main: activeCaps.meta.shortLabel.split(' ')[0],
        sub: `${scanProgressPct}%`,
        sizeCls: 'text-lg',
      };
    }

    if (activeCaps.isDigitBarrier) {
      return { main: predictedDigitDisplay, sub: 'DIGIT', sizeCls: 'text-5xl' };
    }
    if (activeCaps.isDigitParity) {
      const parity = (displayedPred?.contract_type || selectedExactContract) === 'DIGITODD' ? 'ODD' : 'EVEN';
      return { main: parity, sub: `${displayedPct}%`, sizeCls: 'text-2xl' };
    }
    if (activeCaps.isAccumulator) {
      return { main: `+${accuGrowthRate}%`, sub: 'GROWTH', sizeCls: 'text-2xl' };
    }
    if (activeCaps.isMultiplier) {
      const dir = (displayedPred?.contract_type || selectedExactContract) === 'MULTDOWN' ? 'DN' : 'UP';
      return { main: `x${multiplierValue}`, sub: `MULT ${dir}`, sizeCls: 'text-2xl' };
    }
    return {
      main: activeCaps.meta.shortLabel,
      sub: activeCaps.isFixedTicks ? '5 TICKS' : `${displayedPct}%`,
      sizeCls: activeCaps.meta.shortLabel.length > 6 ? 'text-sm' : 'text-lg',
    };
  }, [
    isScanning,
    contractCaps,
    activeCaps,
    simScanningDigit,
    scanProgressPct,
    accuGrowthRate,
    multiplierValue,
    predictedDigitDisplay,
    displayedPred?.contract_type,
    selectedExactContract,
    displayedPct,
  ]);

  return (
    <div
      data-quantum-theme={uiConfig.theme}
      data-quantum-alignment={uiConfig.alignment}
      data-quantum-density={uiConfig.density}
      data-quantum-panel-order={uiConfig.panelOrder}
      className="min-h-screen flex flex-col overflow-x-hidden transition-colors"
      style={{ backgroundColor: uiTheme.pageBg, color: uiTheme.textPrimary }}
    >
      {/* TOP BAR — Independent Standalone DQI Analyser Header */}
      <header
        className="border-b h-16 px-4 lg:px-6 flex items-center justify-between shrink-0 z-30 transition-colors"
        style={{ backgroundColor: uiTheme.headerBg, borderColor: uiTheme.headerBorder }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <RoboticEyeMark active={isScanning} />
          <div className="min-w-0">
            <h1
              className="font-display text-base sm:text-lg font-extrabold tracking-tight leading-none truncate"
              style={{ color: uiTheme.textPrimary }}
            >
              DQI Analyser
            </h1>
            <div
              className="h-0.5 w-20 rounded-full mt-1.5"
              style={{ backgroundImage: uiTheme.beamGradient }}
            />
          </div>
        </div>

        {/* Right Controls — Zero main-site balances or Demo/Real links */}
        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0 relative">
          <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#0F172A] border border-[#1E293B] text-xs text-white">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                isScanning
                  ? 'bg-[#10B981] shadow-[0_0_10px_#10B981] animate-ping'
                  : wsConnected
                    ? 'bg-[#10B981] shadow-[0_0_8px_#10B981]'
                    : 'bg-[#38BDF8]'
              }`}
            />
            <span className="font-mono-num font-bold tracking-wider text-[11px] text-[#38BDF8]">
              {isScanning ? `SCAN ${scanClockText}` : '30S ENGINE'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setProfileMenuOpen((v) => !v)}
            aria-label="Operator controls"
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
            <div className="absolute right-0 top-12 w-56 rounded-xl bg-white border border-[#E2E8F0] shadow-xl p-3 space-y-2 z-50">
              <div className="px-2 py-1.5 border-b border-[#F1F5F9]">
                <p className="text-xs font-bold text-[#0F172A] truncate">{user?.full_name || 'Operator'}</p>
                <p className="text-[11px] text-[#64748B] truncate">{user?.email}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen(false);
                  void handleLogout();
                }}
                className="w-full px-3 py-2 rounded-lg bg-[#FFF1F2] hover:bg-[#FFE4E6] text-xs font-semibold text-[#E11D48] text-left cursor-pointer"
              >
                Log out
              </button>
            </div>
          )}
        </div>
      </header>

      {liveQuantumBilling && (liveQuantumBilling.scanningFrozen || liveQuantumBilling.suspended) && (
        <div className="mx-3 sm:mx-6 mt-3 px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong>
              {liveQuantumBilling.suspended
                ? 'Quantum Analyser Suspended — Payment Required'
                : 'Quantum Scanning Frozen — Unpaid Balance'}
            </strong>
            <span className="ml-2">
              Separate monthly fee: $20.00 USD · Paid: ${Number(liveQuantumBilling.paidUsd || 0).toFixed(2)} USD · Balance due:{' '}
              <strong>
                ${Number(liveQuantumBilling.balanceDueUsd > 0 ? liveQuantumBilling.balanceDueUsd : 20).toFixed(2)} USD
              </strong>
              . Payment instructions have been sent to your email.
            </span>
          </div>
        </div>
      )}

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

              <div className="p-3 rounded-xl bg-[#0F172A] text-white border border-[#1E293B]">
                <p className="text-xs font-bold truncate">{user?.full_name || 'Operator'}</p>
                <p className="text-[11px] font-mono-num text-[#38BDF8] mt-1">
                  {activeInst?.display_name || selectedSymbol} · {contractCaps.meta.title}
                </p>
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
              onClick={() => void handleLogout()}
              className="w-full py-2.5 rounded-lg bg-[#FFF1F2] text-[#E11D48] text-xs font-bold cursor-pointer"
            >
              Log out
            </button>
          </div>
        </div>
      )}

      {/* OPTIONAL TOP-NAV BAR (Super Admin top-nav alignment mode) */}
      {isTopNav && (
        <div
          className="hidden lg:flex items-center justify-between px-6 py-2.5 border-b shrink-0"
          style={{ backgroundColor: uiTheme.sidebarBg, borderColor: uiTheme.headerBorder }}
        >
          <nav className="flex items-center gap-2">
            {navItems.map((it) => {
              const Icon = it.icon;
              const active = navTab === it.id;
              return (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => setNavTab(it.id)}
                  className="px-3.5 py-2 rounded-xl flex items-center gap-2 text-[13px] font-semibold transition-colors cursor-pointer whitespace-nowrap border"
                  style={
                    active
                      ? { backgroundColor: `${uiConfig.accent}1A`, color: uiConfig.accent, borderColor: `${uiConfig.accent}55` }
                      : { color: uiTheme.textMuted, borderColor: 'transparent' }
                  }
                >
                  <Icon className="w-4 h-4 shrink-0" style={{ color: active ? uiConfig.accent : uiTheme.textMuted }} />
                  <span>{it.label}</span>
                </button>
              );
            })}
          </nav>
          <div className="flex items-center gap-3 text-[11px] font-mono-num" style={{ color: uiTheme.textMuted }}>
            <span>Auto Cycle</span>
            <button
              type="button"
              onClick={() => setAutoScanEnabled((v) => !v)}
              aria-label="Toggle auto scan cycle"
              className="w-9 h-5 rounded-full transition-colors p-0.5 cursor-pointer"
              style={{ backgroundColor: autoScanEnabled ? uiConfig.accent : '#334155' }}
            >
              <span
                className={`block w-4 h-4 rounded-full bg-white transition-transform shadow ${
                  autoScanEnabled ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </div>
      )}

      {/* MAIN SHELL */}
      <div className={`flex-1 flex w-full pb-16 lg:pb-0 ${isRightSidebar ? 'lg:flex-row-reverse' : 'lg:flex-row'}`}>
        {/* DESKTOP SIDEBAR (Left / Right / Compact Split) */}
        {!isTopNav && (
          <aside
            className={`hidden lg:flex flex-col justify-between shrink-0 py-4 px-3 ${
              isSplitLayout ? 'w-[184px]' : 'w-[216px]'
            } ${isRightSidebar ? 'border-l' : 'border-r'}`}
            style={{ backgroundColor: uiTheme.sidebarBg, borderColor: uiTheme.headerBorder }}
          >
            <nav className="space-y-1">
              {navItems.map((it) => {
                const Icon = it.icon;
                const active = navTab === it.id;
                return (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => setNavTab(it.id)}
                    className="w-full px-3.5 py-2.5 rounded-xl flex items-center gap-3 text-[13px] font-semibold transition-colors cursor-pointer whitespace-nowrap border"
                    style={
                      active
                        ? { backgroundColor: `${uiConfig.accent}1A`, color: uiConfig.accent, borderColor: `${uiConfig.accent}55` }
                        : { color: uiTheme.textMuted, borderColor: 'transparent' }
                    }
                  >
                    <Icon className="w-4 h-4 shrink-0" style={{ color: active ? uiConfig.accent : uiTheme.textMuted }} />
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
                  className="w-10 h-5 rounded-full transition-colors p-0.5 cursor-pointer"
                  style={{ backgroundColor: autoScanEnabled ? uiConfig.accent : '#334155' }}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform shadow ${
                      autoScanEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono-num">
                <span className="text-[#94A3B8]">Sweep</span>
                <span className="font-bold" style={{ color: uiConfig.accent }}>30s Scan</span>
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono-num">
                <span className="text-[#94A3B8]">Sample</span>
                <span className="text-[#38BDF8] font-bold">
                  {isScanning ? simSampleCount : liveAnalytics.sampleSize} ticks
                </span>
              </div>
            </div>
          </aside>
        )}

        {/* MAIN STAGE */}
        <main
          className={`flex-1 min-w-0 flex flex-col justify-between ${stageDensityClass} ${
            isCenteredLayout ? 'max-w-[1080px] mx-auto w-full' : isSplitLayout ? 'max-w-none w-full' : 'max-w-[1440px]'
          }`}
        >
          {navTab === 'analysis' && (
            <div className={`flex flex-col ${uiConfig.density === 'compact' ? 'gap-2.5' : uiConfig.density === 'spacious' ? 'gap-6' : 'gap-4'} min-w-0`}>
              {/* MACHINE SCANNER & SIGNAL CORE */}
              <section
                className={`${scannerOrderClass} rounded-2xl text-white border shadow-[0_14px_38px_rgba(15,23,42,0.24)] overflow-hidden relative`}
                style={{ backgroundColor: uiTheme.scannerBg, borderColor: uiTheme.scannerBorder }}
              >
                {/* Top Glowing Telemetry Beam */}
                <div className="h-1 relative overflow-hidden" style={{ backgroundImage: uiTheme.beamGradient }}>
                  {isScanning && (
                    <div className="animate-dqi-beam absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/80 to-transparent" />
                  )}
                </div>

                  <div className="p-4 sm:p-5 lg:p-6 space-y-4">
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
                          DQI Optical Market Scanner
                        </h2>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="font-mono-num text-xs font-bold text-[#38BDF8]">
                          {isScanning ? `SCANNING ${scanClockText}` : '30S CYCLE'}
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

                    {/* Control Deck: Market | Grouped Deriv Contract Box | Stake | Contract-Specific Element */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                      {/* Market Instrument */}
                      <div className="sm:col-span-4 rounded-xl bg-[#111827] border border-[#1E293B] focus-within:border-[#38BDF8] p-2.5">
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-[#94A3B8] mb-1">
                          Market {contractCaps.meta.syntheticOnly ? '· Derived' : ''}
                        </label>
                        <div className="flex items-center gap-2">
                          <BotInstrumentIcon symbol={selectedSymbol} size="sm" />
                          <select
                            value={selectedSymbol}
                            onChange={(e) => setSelectedSymbol(e.target.value)}
                            aria-label="Market instrument"
                            className="flex-1 min-w-0 bg-transparent text-xs font-bold text-white outline-none cursor-pointer"
                          >
                            {compatibleInstruments.map((inst) => (
                              <option key={inst.symbol} value={inst.symbol} className="bg-[#0F172A] text-white">
                                {inst.display_name}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Exact Deriv Contract Selection Box (Stacked Select) */}
                      <div className="sm:col-span-4 rounded-xl bg-[#111827] border border-[#1E293B] focus-within:border-[#10B981] p-2.5">
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-[#94A3B8] mb-1">
                          Contract Type · {contractCaps.meta.category}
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
                            {CONTRACT_GROUPS.map((grp) => (
                              <optgroup key={grp.category} label={grp.category} className="bg-[#0F172A] text-[#94A3B8]">
                                {grp.items.map((c) => (
                                  <option key={c.id} value={c.id} className="bg-[#0F172A] text-white">
                                    {c.title}
                                  </option>
                                ))}
                              </optgroup>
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

                      {/* Contract-Specific Parameter Control */}
                      {contractCaps.isAccumulator ? (
                        <div className="sm:col-span-2 rounded-xl bg-[#111827] border border-[#1E293B] p-2.5">
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-[#38BDF8] mb-1">
                            Growth Rate
                          </span>
                          <div className="grid grid-cols-5 gap-1">
                            {GROWTH_RATE_OPTIONS.map((rate) => {
                              const active = accuGrowthRate === rate;
                              return (
                                <button
                                  key={rate}
                                  type="button"
                                  onClick={() => setAccuGrowthRate(rate)}
                                  className={`py-1 rounded font-mono-num text-[10px] font-bold cursor-pointer transition-colors ${
                                    active
                                      ? 'bg-[#38BDF8] text-[#0F172A]'
                                      : 'bg-[#1E293B] text-[#94A3B8] hover:text-white'
                                  }`}
                                >
                                  {rate}%
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ) : contractCaps.isMultiplier ? (
                        <div className="sm:col-span-2 rounded-xl bg-[#111827] border border-[#1E293B] p-2.5">
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-[#FACC15] mb-1">
                            Multiplier
                          </span>
                          <select
                            value={multiplierValue}
                            onChange={(e) => setMultiplierValue(Number(e.target.value))}
                            aria-label="Multiplier factor"
                            className="w-full bg-[#1E293B] rounded px-2 py-1 font-mono-num text-xs font-bold text-[#FACC15] outline-none cursor-pointer"
                          >
                            {MULTIPLIER_OPTIONS.map((m) => (
                              <option key={m} value={m} className="bg-[#0F172A] text-white">
                                x{m}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : contractCaps.isFixedTicks ? (
                        <div className="sm:col-span-2 rounded-xl bg-[#111827] border border-[#1E293B] p-2.5 flex flex-col justify-between">
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-[#94A3B8]">
                            Ticks Lock
                          </span>
                          <div className="mt-1 py-1 px-2 rounded bg-[#1E293B] border border-[#38BDF8]/40 text-center font-mono-num text-[11px] font-bold text-[#38BDF8]">
                            5 TICKS FIXED
                          </div>
                        </div>
                      ) : (
                        <div className="sm:col-span-2 rounded-xl bg-[#111827] border border-[#1E293B] p-2.5">
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-[#94A3B8] mb-1">
                            Ticks {contractCaps.isRunTicks ? '(2–5)' : ''}
                          </span>
                          <div
                            className={`grid gap-1 ${
                              contractCaps.tickChoices.length === 4 ? 'grid-cols-4' : 'grid-cols-5'
                            }`}
                          >
                            {contractCaps.tickChoices.map((t) => {
                              const active = scanDuration === t;
                              return (
                                <button
                                  key={t}
                                  type="button"
                                  onClick={() => setScanDuration(t)}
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
                      )}
                    </div>

                    {/* ROBOTIC OPTICAL SCANNER + CONTRACT-ADAPTIVE SIGNAL DISPLAY */}
                    <div className="relative rounded-2xl bg-[#111827] border border-[#1E293B] p-4 sm:p-5 overflow-hidden">
                      {/* Ambient machine glow */}
                      <div
                        className={`pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-96 h-48 rounded-full blur-3xl transition-opacity duration-500 ${
                          isScanning
                            ? 'bg-[#10B981]/25 opacity-100'
                            : isPredValid
                              ? 'bg-[#FACC15]/15 opacity-100'
                              : 'bg-[#38BDF8]/12 opacity-75'
                        }`}
                      />

                      {/* Corner machine reticles */}
                      <span className="pointer-events-none absolute top-2.5 left-2.5 w-3 h-3 border-t-2 border-l-2 border-[#38BDF8]/50" />
                      <span className="pointer-events-none absolute top-2.5 right-2.5 w-3 h-3 border-t-2 border-r-2 border-[#38BDF8]/50" />
                      <span className="pointer-events-none absolute bottom-2.5 left-2.5 w-3 h-3 border-b-2 border-l-2 border-[#38BDF8]/50" />
                      <span className="pointer-events-none absolute bottom-2.5 right-2.5 w-3 h-3 border-b-2 border-r-2 border-[#38BDF8]/50" />

                      <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
                        {/* LEFT: ROBOTIC RADAR CORE & 30s COUNTDOWN / LOCK CHAMBER */}
                        <div className="lg:col-span-4 flex flex-col items-center justify-center py-1">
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

                            {/* Active 30s SVG Sweep Progress Ring */}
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
                              <div className="relative z-10 w-24 h-24 rounded-2xl bg-[#0F172A] border border-[#10B981]/60 shadow-[0_0_28px_rgba(16,185,129,0.3)] flex flex-col items-center justify-center px-1 text-center">
                                <span className="font-mono-num text-[9px] font-bold uppercase tracking-widest text-[#10B981]">
                                  {centerCoreContent.sub}
                                </span>
                                <span className={`font-mono-num font-black text-[#FACC15] leading-none my-1 ${centerCoreContent.sizeCls}`}>
                                  {centerCoreContent.main}
                                </span>
                                <span className="font-mono-num text-[10px] font-bold text-[#38BDF8]">
                                  {scanClockText}
                                </span>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setPredictedPopupOpen(true)}
                                title="Expand signal"
                                className="relative z-10 w-24 h-24 rounded-2xl border-2 border-[#FACC15] bg-[#0F172A] shadow-[0_0_32px_rgba(250,204,21,0.28)] flex flex-col items-center justify-center px-1 text-center hover:scale-[1.03] transition-transform cursor-pointer"
                              >
                                <span className={`font-mono-num font-black text-[#FACC15] leading-tight ${centerCoreContent.sizeCls}`}>
                                  {centerCoreContent.main}
                                </span>
                                <span className="font-mono-num text-[9px] font-bold text-[#38BDF8] mt-0.5">
                                  {centerCoreContent.sub}
                                </span>
                                <span className="absolute -top-2.5 -right-2.5 w-6 h-6 rounded-full bg-[#10B981] text-white flex items-center justify-center shadow-[0_0_12px_rgba(16,185,129,0.8)]">
                                  <Check className="w-3.5 h-3.5 stroke-[3]" />
                                </span>
                              </button>
                            )}
                          </div>
                        </div>

                        {/* RIGHT: CONTRACT-SPECIFIC SIGNAL READOUT */}
                        <div className="lg:col-span-8 space-y-3.5 min-w-0">
                          {/* Signal Header & Metrics */}
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#1E293B]">
                            <div className="flex items-center gap-2 min-w-0">
                              <BotContractTypeIcon
                                contractType={isScanning ? selectedExactContract : effectiveContractId}
                                barrier={predictedDigitDisplay}
                                className="w-5 h-5 shrink-0"
                              />
                              <span className="font-display text-lg font-extrabold tracking-wide text-[#10B981] truncate">
                                {isScanning ? `SCANNING ${contractCaps.meta.shortLabel}` : displayedContract}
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
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono-num">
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
                            {(activeCaps.isDigitBarrier || activeCaps.isDigitParity) ? (
                              <>
                                <span className="text-[#94A3B8]">
                                  Tick Digit:{' '}
                                  <strong className="text-[#E11D48]">
                                    {isScanning ? simScanningDigit : liveAnalytics.lastDigit}
                                  </strong>
                                </span>
                                <span className="text-[#94A3B8]">
                                  E/O:{' '}
                                  <strong className="text-[#38BDF8]">
                                    {liveEvenPct.toFixed(0)}/{liveOddPct.toFixed(0)}%
                                  </strong>
                                </span>
                              </>
                            ) : (
                              <>
                                <span className="text-[#94A3B8]">
                                  Trend:{' '}
                                  <strong className="text-[#10B981]">{trendValue}</strong>
                                </span>
                                <span className="text-[#94A3B8]">
                                  Volatility:{' '}
                                  <strong className="text-[#38BDF8]">{volatilityValue}</strong>
                                </span>
                              </>
                            )}
                          </div>

                          {/* CONTRACT-SPECIFIC MODULE 1: 0-9 DIGIT MATRIX ONLY FOR DIGIT BARRIER CONTRACTS */}
                          {activeCaps.isDigitBarrier && (
                            <>
                              <div className="grid grid-cols-5 sm:grid-cols-10 gap-x-1.5 gap-y-2.5 py-1">
                                {distRows.map((row) => {
                                  const isTarget = String(row.digit) === predictedDigitDisplay && !isScanning && isPredValid;
                                  const isScanHit = isScanning && row.digit === simScanningDigit;
                                  const isLiveLast = !isScanning && row.digit === liveAnalytics.lastDigit;
                                  const isHottest = row.pct === maxDigitPct && maxDigitPct > minDigitPct;
                                  const isColdest = row.pct === minDigitPct && maxDigitPct > minDigitPct;
                                  const ringColor = isTarget
                                    ? '#FACC15'
                                    : isScanHit || isHottest
                                      ? '#10B981'
                                      : isColdest
                                        ? '#EF4444'
                                        : '#64748B';
                                  const fillPct = Math.min(100, Math.max(8, row.pct * 5));
                                  const radius = 21;
                                  const circ = 2 * Math.PI * radius;
                                  const dashOffset = circ * (1 - fillPct / 100);
                                  return (
                                    <div key={row.digit} className="flex flex-col items-center">
                                      <div
                                        className={`relative w-12 h-12 flex items-center justify-center rounded-full transition-transform duration-150 ${
                                          isScanHit
                                            ? 'scale-110 bg-[#10B981]/15'
                                            : isTarget
                                              ? 'scale-105 bg-[#FACC15]/10'
                                              : isLiveLast
                                                ? 'bg-[#EF4444]/10'
                                                : 'bg-[#0B1120]'
                                        }`}
                                      >
                                        <svg className="absolute inset-0 w-full h-full -rotate-90" viewBox="0 0 50 50" aria-hidden="true">
                                          <circle
                                            cx="25"
                                            cy="25"
                                            r={radius}
                                            fill="none"
                                            stroke="#1E293B"
                                            strokeWidth="3.5"
                                          />
                                          <circle
                                            cx="25"
                                            cy="25"
                                            r={radius}
                                            fill="none"
                                            stroke={ringColor}
                                            strokeWidth="3.5"
                                            strokeLinecap="round"
                                            strokeDasharray={circ}
                                            strokeDashoffset={dashOffset}
                                            className="transition-all duration-200"
                                          />
                                        </svg>
                                        <div className="relative z-10 text-center leading-none">
                                          <span
                                            className={`block font-mono-num text-sm font-extrabold ${
                                              isTarget
                                                ? 'text-[#FACC15]'
                                                : isScanHit || isHottest
                                                  ? 'text-[#10B981]'
                                                  : isColdest
                                                    ? 'text-[#F87171]'
                                                    : 'text-white'
                                            }`}
                                          >
                                            {row.digit}
                                          </span>
                                          <span className="block font-mono-num text-[9px] font-semibold text-[#94A3B8] mt-0.5">
                                            {row.pct.toFixed(1)}%
                                          </span>
                                        </div>
                                      </div>
                                      <div className="h-2.5 flex items-center justify-center mt-0.5">
                                        {(isLiveLast || isScanHit) && (
                                          <span
                                            className="w-0 h-0 border-l-[5px] border-l-transparent border-r-[5px] border-r-transparent border-b-[7px] border-b-[#EF4444]"
                                            aria-label="Current digit cursor"
                                          />
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>

                              {/* 10-slot Digit Tick Tape */}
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
                            </>
                          )}

                          {/* CONTRACT-SPECIFIC MODULE 2: EVEN / ODD PARITY METER & PARITY SEQUENCE */}
                          {activeCaps.isDigitParity && (
                            <div className="space-y-2.5">
                              <div className="rounded-xl bg-[#0F172A] border border-[#1E293B] p-3 space-y-2">
                                <div className="flex items-center justify-between text-xs font-mono-num">
                                  <span className="font-bold text-[#10B981]">EVEN {liveEvenPct.toFixed(1)}%</span>
                                  <span className="font-bold text-[#E11D48]">ODD {liveOddPct.toFixed(1)}%</span>
                                </div>
                                <div className="h-2.5 rounded-full bg-[#1E293B] overflow-hidden flex">
                                  <div
                                    className="bg-[#10B981] transition-all duration-200"
                                    style={{ width: `${Math.min(100, Math.max(0, liveEvenPct))}%` }}
                                  />
                                  <div
                                    className="bg-[#E11D48] transition-all duration-200"
                                    style={{ width: `${Math.min(100, Math.max(0, liveOddPct))}%` }}
                                  />
                                </div>
                              </div>

                              <div className="grid grid-cols-10 gap-1">
                                {(isScanning && simTickTape.length > 0
                                  ? simTickTape.map((d, i) => ({ key: `sp-${i}`, d, isLatest: i === simTickTape.length - 1 }))
                                  : liveAnalytics.recentSequence.map((it) => ({ key: `lp-${it.seqIndex}`, d: it.digit, isLatest: it.isLatest }))
                                ).map((entry) => {
                                  const isEven = entry.d % 2 === 0;
                                  return (
                                    <div
                                      key={entry.key}
                                      className={`py-1.5 rounded border text-center font-mono-num text-xs font-extrabold ${
                                        entry.isLatest
                                          ? 'border-[#FACC15] bg-[#FACC15]/15 text-[#FACC15]'
                                          : isEven
                                            ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#10B981]'
                                            : 'border-[#E11D48]/40 bg-[#E11D48]/10 text-[#E11D48]'
                                      }`}
                                    >
                                      {isEven ? 'E' : 'O'}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* CONTRACT-SPECIFIC MODULE 3: DIRECTIONAL / MULTIPLIER / ACCUMULATOR / BARRIER TELEMETRY */}
                          {!activeCaps.isDigitBarrier && !activeCaps.isDigitParity && (
                            <div className="space-y-2.5">
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                <div className="rounded-xl bg-[#0F172A] border border-[#1E293B] p-2.5">
                                  <span className="block text-[10px] uppercase tracking-wider text-[#94A3B8]">Momentum</span>
                                  <strong className="font-mono-num text-xs text-white mt-0.5 block">{momentumValue}</strong>
                                </div>
                                <div className="rounded-xl bg-[#0F172A] border border-[#1E293B] p-2.5">
                                  <span className="block text-[10px] uppercase tracking-wider text-[#94A3B8]">Pattern</span>
                                  <strong className="font-mono-num text-xs text-[#38BDF8] mt-0.5 block">{patternValue}</strong>
                                </div>
                                <div className="rounded-xl bg-[#0F172A] border border-[#1E293B] p-2.5">
                                  <span className="block text-[10px] uppercase tracking-wider text-[#94A3B8]">
                                    {activeCaps.isAccumulator
                                      ? 'Growth Target'
                                      : activeCaps.isMultiplier
                                        ? 'Leverage'
                                        : 'Tick Window'}
                                  </span>
                                  <strong className="font-mono-num text-xs text-[#FACC15] mt-0.5 block">
                                    {activeCaps.isAccumulator
                                      ? `+${accuGrowthRate}% / tick`
                                      : activeCaps.isMultiplier
                                        ? `x${multiplierValue}`
                                        : activeCaps.isFixedTicks
                                          ? '5 Ticks'
                                          : `${scanDuration} Ticks`}
                                  </strong>
                                </div>
                                <div className="rounded-xl bg-[#0F172A] border border-[#1E293B] p-2.5">
                                  <span className="block text-[10px] uppercase tracking-wider text-[#94A3B8]">Impulse Bias</span>
                                  <strong className="font-mono-num text-xs text-[#10B981] mt-0.5 block">
                                    {liveRisePct.toFixed(0)}/{liveFallPct.toFixed(0)}%
                                  </strong>
                                </div>
                              </div>

                              <div className="rounded-xl bg-[#0F172A] border border-[#1E293B] p-2.5 space-y-1.5">
                                <div className="flex items-center justify-between text-[11px] font-mono-num">
                                  <span className="text-[#10B981] inline-flex items-center gap-1 font-bold">
                                    <TrendingUp className="w-3.5 h-3.5" /> UP {liveRisePct.toFixed(1)}%
                                  </span>
                                  <span className="text-[#E11D48] inline-flex items-center gap-1 font-bold">
                                    DOWN {liveFallPct.toFixed(1)}% <TrendingDown className="w-3.5 h-3.5" />
                                  </span>
                                </div>
                                <div className="h-2 rounded-full bg-[#1E293B] overflow-hidden flex">
                                  <div
                                    className="bg-[#10B981] transition-all duration-200"
                                    style={{ width: `${Math.min(100, Math.max(0, liveRisePct))}%` }}
                                  />
                                  <div
                                    className="bg-[#E11D48] transition-all duration-200"
                                    style={{ width: `${Math.min(100, Math.max(0, liveFallPct))}%` }}
                                  />
                                </div>
                              </div>

                              <div className="grid grid-cols-10 gap-1">
                                {(isScanning && simDirectionTape.length > 0
                                  ? simDirectionTape.map((dir, i) => ({ key: `sd-${i}`, dir, isLatest: i === simDirectionTape.length - 1 }))
                                  : liveAnalytics.recentSequence.map((it) => ({ key: `ld-${it.seqIndex}`, dir: it.dir, isLatest: it.isLatest }))
                                ).map((entry) => (
                                  <div
                                    key={entry.key}
                                    className={`py-1 rounded border text-center font-mono-num text-xs font-extrabold ${
                                      entry.isLatest
                                        ? 'border-[#FACC15] bg-[#FACC15]/15 text-[#FACC15]'
                                        : entry.dir === 'up'
                                          ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#10B981]'
                                          : 'border-[#E11D48]/40 bg-[#E11D48]/10 text-[#E11D48]'
                                    }`}
                                  >
                                    {entry.dir === 'up' ? '▲' : '▼'}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* PRIMARY ACTION BAR — Pure Analyser & XML Export (Zero Live Execution) */}
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        disabled={isScanning}
                        onClick={() => executeQuantumScan(false)}
                        className="flex-1 min-w-[200px] h-11 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white font-display text-xs sm:text-sm font-extrabold uppercase tracking-wider inline-flex items-center justify-center gap-2 shadow-[0_0_22px_rgba(16,185,129,0.3)] cursor-pointer disabled:opacity-75"
                      >
                        {isScanning ? (
                          <>
                            <RefreshCw className="w-4 h-4 animate-spin" />
                            <span>Scanning ({scanClockText})</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-4 h-4 fill-white" />
                            <span>Start 30s Scan ({contractCaps.meta.title})</span>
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
                        onClick={() => setDetailsOpen(true)}
                        className="h-11 px-4 rounded-xl bg-[#111827] hover:bg-[#1E293B] border border-[#334155] text-[#38BDF8] text-xs font-bold cursor-pointer shrink-0"
                      >
                        Details
                      </button>

                      {displayedPred && (
                        <button
                          type="button"
                          onClick={() => handleDownloadXml(displayedPred)}
                          aria-label="Download XML"
                          className="h-11 px-3.5 rounded-xl bg-[#111827] hover:bg-[#1E293B] border border-[#334155] text-[#CBD5E1] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>XML</span>
                        </button>
                      )}
                    </div>
                  </div>
                </section>

                {/* VOLATILITY & LIVE SPOT TELEMETRY + CANDLESTICK CHART */}
                <div className={`${chartOrderClass} grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch`}>
                  <section className="lg:col-span-4 rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4 sm:p-5 flex flex-col justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-9 h-9 rounded-xl bg-[#FFF1F2] text-[#E11D48] flex items-center justify-center shrink-0">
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

                    <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3.5 flex items-baseline justify-between gap-2">
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">Live Spot</p>
                        <p className="font-mono-num text-2xl font-extrabold text-[#0F172A] leading-tight mt-0.5">
                          {liveAnalytics.hasData ? liveAnalytics.latestPrice.toFixed(decimals) : '—'}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">Last Digit</p>
                        <p className="font-mono-num text-2xl font-extrabold text-[#E11D48] leading-tight mt-0.5">
                          {liveAnalytics.lastDigit}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-2.5">
                        <span className="block text-[10px] text-[#64748B]">Sample</span>
                        <strong className="font-mono-num text-[#0F172A]">{liveAnalytics.sampleSize} ticks</strong>
                      </div>
                      <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-2.5">
                        <span className="block text-[10px] text-[#64748B]">Pattern</span>
                        <strong className="font-mono-num text-[#0F172A]">{patternValue}</strong>
                      </div>
                    </div>
                  </section>

                  <section className="lg:col-span-8 rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <BotInstrumentIcon symbol={selectedSymbol} size="sm" />
                        <span className="font-bold text-[#0F172A]">{activeInst?.display_name || selectedSymbol}</span>
                        <span className="text-[#CBD5E1]">·</span>
                        <span className="text-[#64748B]">1m</span>
                      </div>
                      <span className="text-[#64748B] font-mono-num">{patternValue}</span>
                    </div>

                    <div className="relative h-[220px] w-full rounded-xl overflow-hidden border border-[#E2E8F0] bg-[#0F172A]">
                      <div ref={chartContainerRef} className="w-full h-full" />
                      {candlesLoading && candles.length === 0 && (
                        <div className="absolute inset-0 flex items-center justify-center text-xs text-[#94A3B8] bg-[#0F172A]/80">
                          Loading market feed...
                        </div>
                      )}
                    </div>
                  </section>
                </div>

              {/* BOTTOM 4-COLUMN SCANNER ENGINE STRIP (No Execution / No Main-Site Account State) */}
              <section className={`${telemetryOrderClass} rounded-2xl bg-white border border-[#E2E8F0] shadow-sm px-4 sm:px-6 py-3.5 grid grid-cols-2 lg:grid-cols-4 gap-4 items-center`}>
                <div className="flex items-center gap-3 lg:border-r lg:border-[#E2E8F0] lg:pr-4">
                  <div className="w-10 h-10 rounded-xl bg-[#ECFDF5] flex items-center justify-center text-[#059669] shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-xs text-[#64748B]">Avg Confidence</p>
                    <p className="font-mono-num text-xl sm:text-2xl font-extrabold text-[#0F172A] leading-tight">
                      {avgSignalConfidence > 0 ? `${avgSignalConfidence.toFixed(1)}%` : `${displayedPct}%`}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 lg:border-r lg:border-[#E2E8F0] lg:pr-4">
                  <div className="w-10 h-10 rounded-xl bg-[#F1F5F9] flex items-center justify-center text-[#0F172A] shrink-0">
                    <BarChart2 className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-xs text-[#64748B]">Signals Locked</p>
                    <p className="font-mono-num text-xl sm:text-2xl font-extrabold text-[#0F172A] leading-tight">
                      {predictions.length}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 lg:border-r lg:border-[#E2E8F0] lg:pr-4">
                  <div className="w-10 h-10 rounded-xl bg-[#EFF6FF] text-[#0284C7] flex items-center justify-center shrink-0">
                    <Activity className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-xs text-[#64748B]">Signal Window</p>
                    <p className="font-mono-num text-xl sm:text-2xl font-extrabold text-[#0F172A] leading-tight">
                      {isScanning ? scanClockText : isPredValid ? countdownText : 'Ready'}
                    </p>
                  </div>
                </div>

                <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                        isScanning ? 'bg-[#10B981] animate-ping' : isPredValid ? 'bg-[#FACC15]' : 'bg-[#94A3B8]'
                      }`}
                    />
                    <div className="min-w-0">
                      <p className="text-[11px] text-[#64748B] leading-none">Scanner</p>
                      <p
                        className={`text-sm font-bold mt-1 leading-none truncate ${
                          isScanning ? 'text-[#059669]' : 'text-[#0F172A]'
                        }`}
                      >
                        {isScanning ? 'Scanning' : isPredValid ? 'Locked' : 'Standby'}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => (isScanning ? handleStopAnalysis() : executeQuantumScan(false))}
                    aria-label={isScanning ? 'Stop scan' : 'Start 30s scan'}
                    className="w-8 h-8 rounded-full bg-[#0F172A] hover:bg-[#1E293B] text-white flex items-center justify-center cursor-pointer shrink-0"
                  >
                    {isScanning ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </section>
            </div>
          )}

          {/* JOURNAL VIEW */}
          {navTab === 'journal' && (
            <div className="space-y-4">
              <form
                onSubmit={handleAddJournalEntry}
                className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-base font-extrabold text-[#0F172A]">Signal Journal</h2>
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
                    placeholder="Observation tag (optional)"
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

          {/* SUMMARY VIEW — Standalone Signal Analytics Only */}
          {navTab === 'summary' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4">
                  <p className="text-xs text-[#64748B]">Signals Scanned</p>
                  <p className="font-mono-num text-2xl font-extrabold text-[#0F172A] mt-1">
                    {predictions.length}
                  </p>
                </div>
                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4">
                  <p className="text-xs text-[#64748B]">Avg Confidence</p>
                  <p className="font-mono-num text-2xl font-extrabold text-[#059669] mt-1">
                    {avgSignalConfidence.toFixed(1)}%
                  </p>
                </div>
                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4">
                  <p className="text-xs text-[#64748B]">Active Locks</p>
                  <p className="font-mono-num text-2xl font-extrabold text-[#0284C7] mt-1">
                    {activeSignalsCount}
                  </p>
                </div>
                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-4">
                  <p className="text-xs text-[#64748B]">Scan Cycle</p>
                  <p className="font-mono-num text-2xl font-extrabold text-[#0F172A] mt-1">
                    30s
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 space-y-3">
                  <h3 className="text-sm font-extrabold text-[#0F172A]">Contract Breakdown</h3>
                  {contractDistribution.length === 0 ? (
                    <p className="text-xs text-[#64748B] py-4">Run a scan to inspect contract analytics.</p>
                  ) : (
                    <div className="space-y-2">
                      {contractDistribution.slice(0, 6).map((item) => (
                        <div
                          key={item.contractType}
                          className="flex items-center justify-between rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] px-3 py-2.5 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <BotContractTypeIcon contractType={item.contractType} className="w-4 h-4 shrink-0" />
                            <span className="font-bold text-[#0F172A]">{item.title}</span>
                          </div>
                          <span className="font-mono-num font-extrabold text-[#059669]">{item.count} scans</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-2xl bg-white border border-[#E2E8F0] shadow-sm p-5 space-y-3">
                  <h3 className="text-sm font-extrabold text-[#0F172A]">Recent Signals ({predictions.length})</h3>
                  {predictions.length === 0 ? (
                    <p className="text-xs text-[#64748B] py-4">No signals scanned yet.</p>
                  ) : (
                    <div className="divide-y divide-[#F1F5F9] max-h-60 overflow-y-auto pr-1">
                      {predictions.slice(0, 10).map((p) => {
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
                                {formatContractHeading(p.contract_type, p.barrier)}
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
                    {compatibleInstruments.map((inst) => (
                      <option key={inst.symbol} value={inst.symbol}>
                        {inst.display_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[#334155] font-bold mb-1.5">Reference Stake (USD)</label>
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
                    {CONTRACT_GROUPS.map((grp) => (
                      <optgroup key={grp.category} label={grp.category}>
                        {grp.items.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.title}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
              </div>
            </section>
          )}
        </main>
      </div>

      {/* MOBILE BOTTOM NAV (4 standalone tabs) */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E2E8F0] grid grid-cols-4 h-14 px-1">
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
                  {activeInst?.display_name || selectedSymbol} · {displayedContract}
                </h3>
                <p className="text-xs font-mono-num text-[#94A3B8]">
                  {liveAnalytics.sampleSize} ticks · 30s Sweep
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

            {activeCaps.isDigitBarrier && (
              <div className="grid grid-cols-5 sm:grid-cols-10 gap-2 py-1">
                {distRows.map((row) => {
                  const isTarget = String(row.digit) === predictedDigitDisplay;
                  const isLiveLast = row.digit === liveAnalytics.lastDigit;
                  const isHottest = row.pct === maxDigitPct && maxDigitPct > minDigitPct;
                  const isColdest = row.pct === minDigitPct && maxDigitPct > minDigitPct;
                  const ringColor = isTarget
                    ? '#FACC15'
                    : isHottest
                      ? '#10B981'
                      : isColdest
                        ? '#EF4444'
                        : '#64748B';
                  const fillPct = Math.min(100, Math.max(8, row.pct * 5));
                  const radius = 21;
                  const circ = 2 * Math.PI * radius;
                  const dashOffset = circ * (1 - fillPct / 100);
                  return (
                    <div key={row.digit} className="flex flex-col items-center">
                      <div className="relative w-12 h-12 flex items-center justify-center rounded-full bg-[#111827]">
                        <svg className="absolute inset-0 w-full h-full -rotate-90" viewBox="0 0 50 50" aria-hidden="true">
                          <circle cx="25" cy="25" r={radius} fill="none" stroke="#1E293B" strokeWidth="3.5" />
                          <circle
                            cx="25"
                            cy="25"
                            r={radius}
                            fill="none"
                            stroke={ringColor}
                            strokeWidth="3.5"
                            strokeLinecap="round"
                            strokeDasharray={circ}
                            strokeDashoffset={dashOffset}
                          />
                        </svg>
                        <div className="relative z-10 text-center leading-none">
                          <span
                            className={`block font-mono-num text-sm font-extrabold ${
                              isTarget ? 'text-[#FACC15]' : isHottest ? 'text-[#10B981]' : isColdest ? 'text-[#F87171]' : 'text-white'
                            }`}
                          >
                            {row.digit}
                          </span>
                          <span className="block font-mono-num text-[9px] text-[#94A3B8] mt-0.5">{row.pct.toFixed(1)}%</span>
                        </div>
                      </div>
                      <div className="h-2.5 flex items-center justify-center mt-0.5">
                        {isLiveLast && (
                          <span className="w-0 h-0 border-l-[5px] border-l-transparent border-r-[5px] border-r-transparent border-b-[7px] border-b-[#EF4444]" />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              {activeCaps.isDigitBarrier && (
                <>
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
                </>
              )}
              {(activeCaps.isDigitBarrier || activeCaps.isDigitParity) && (
                <div className="rounded-xl bg-[#111827] border border-[#1E293B] p-3">
                  <p className="text-[#94A3B8]">Even / Odd</p>
                  <p className="font-mono-num font-extrabold text-[#38BDF8] text-sm mt-1">
                    {liveAnalytics.evenPct.toFixed(0)}% / {liveAnalytics.oddPct.toFixed(0)}%
                  </p>
                </div>
              )}
              {!activeCaps.isDigitBarrier && !activeCaps.isDigitParity && (
                <div className="rounded-xl bg-[#111827] border border-[#1E293B] p-3">
                  <p className="text-[#94A3B8]">Impulse Bias</p>
                  <p className="font-mono-num font-extrabold text-[#10B981] text-sm mt-1">
                    {liveAnalytics.risePct.toFixed(1)}% / {liveAnalytics.fallPct.toFixed(1)}%
                  </p>
                </div>
              )}
              <div className="rounded-xl bg-[#111827] border border-[#1E293B] p-3">
                <p className="text-[#94A3B8]">RSI / Regime</p>
                <p className="font-mono-num font-extrabold text-white text-sm mt-1">
                  {analyzeSnapshot?.indicators?.rsi14 ? Number(analyzeSnapshot.indicators.rsi14).toFixed(1) : '—'} ·{' '}
                  {analyzeSnapshot?.smc?.bias || trendValue}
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
                  onClick={() => setDetailsOpen(false)}
                  className="px-4 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold cursor-pointer"
                >
                  Done
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* PREDICTED SIGNAL LOCK POPUP */}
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
              aria-label="Close predicted signal popup"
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

              <div className="relative w-40 h-40 sm:w-48 sm:h-48 rounded-3xl border-[3px] border-[#FACC15] bg-[#0F172A] flex flex-col items-center justify-center p-3 shadow-[0_0_42px_rgba(250,204,21,0.34)]">
                <span
                  className={`font-mono-num font-black text-[#FACC15] leading-none select-none ${
                    activeCaps.isDigitBarrier
                      ? 'text-8xl sm:text-9xl'
                      : activeCaps.isDigitParity || activeCaps.isAccumulator || activeCaps.isMultiplier
                        ? 'text-4xl sm:text-5xl'
                        : 'text-2xl sm:text-3xl'
                  }`}
                >
                  {centerCoreContent.main}
                </span>
                {!activeCaps.isDigitBarrier && (
                  <span className="font-mono-num text-xs font-bold text-[#38BDF8] mt-2">
                    {centerCoreContent.sub}
                  </span>
                )}
                <span className="absolute -top-3 -right-3 w-9 h-9 rounded-full bg-[#10B981] text-white flex items-center justify-center shadow-[0_0_16px_rgba(16,185,129,0.75)]">
                  <Check className="w-5 h-5 stroke-[3]" />
                </span>
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="inline-flex items-center gap-2 justify-center">
                  <BotContractTypeIcon
                    contractType={effectiveContractId}
                    barrier={predictedDigitDisplay}
                    className="w-6 h-6"
                  />
                  <h4 className="font-display text-2xl font-extrabold tracking-wide text-[#10B981]">
                    {displayedContract}
                  </h4>
                </div>
                <p className="text-xs text-[#CBD5E1] font-mono-num">
                  {activeInst?.display_name || selectedSymbol} ·{' '}
                  {activeCaps.isAccumulator
                    ? `Growth ${accuGrowthRate}%`
                    : activeCaps.isMultiplier
                      ? `x${multiplierValue}`
                      : activeCaps.isFixedTicks
                        ? '5 T'
                        : `${scanDuration} T`}{' '}
                  · {displayedPct}%
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              {displayedPred && (
                <button
                  type="button"
                  onClick={() => handleDownloadXml(displayedPred)}
                  className="flex-1 py-3 px-4 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-extrabold uppercase tracking-wide inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Export XML
                </button>
              )}
              <button
                type="button"
                onClick={() => setPredictedPopupOpen(false)}
                className="flex-1 py-3 px-4 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold cursor-pointer"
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
