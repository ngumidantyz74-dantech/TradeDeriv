import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  createChart,
  AreaSeries,
  ColorType,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  Play,
  Square,
  Download,
  RotateCcw,
  CandlestickChart,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  ChevronUp,
  LayoutGrid,
  Sparkles,
  Search,
  X,
  FolderOpen,
  Save,
  Undo2,
  Redo2,
  ZoomIn,
  ZoomOut,
  Home,
  LineChart,
  Menu as MenuIcon,
  MoreVertical,
  Moon,
  Globe,
  LogOut,
  FileText,
  Clock,
  Monitor,
  Info,
  SlidersHorizontal,
  Check,
  BookOpen,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiFetch, getDbotSettings, updateDbotSettings } from '../lib/api';
import { getCanonicalBalances, computeLiveOrderMetrics } from '../lib/balances';
import { DepositSheet } from '../components/CashierFlows';
import { BotInstrumentIcon, BotContractTypeIcon, TradeTypeCell } from '../components/DerivBadges';
import { BotBlocklyCanvas } from '../components/BotBlocklyCanvas';
import {
  createDefaultXmlWorkspaceState,
  QUICK_STRATEGIES,
  getAssignmentVal,
  setAssignmentVal,
  resolveSubtypeDef,
  inferTradeCategoryFromContract,
  inferMarketFromSymbol,
  serializeBotWorkspaceXml,
  parseBotWorkspaceXml,
  type BotXmlWorkspaceState,
  type QuickStrategyDef,
} from '../lib/botXml';
import {
  DerivBotInitializingLoader,
  BlocklyOverlayLoader,
} from '../components/DerivLoadingModal';
import type { BotTelemetry, BotJournalEntry, CandleData, QuantumPrediction } from '../types';

interface SavedBotItem {
  id: string;
  name: string;
  lastModified: string;
  status: 'Unsaved' | 'Local';
  symbol: string;
  contractType: string;
  stake: string;
  duration: string;
  durationUnit: string;
  barrier: string;
  martingale: string;
  takeProfit: string;
  stopLoss: string;
  winStep?: string;
  maxWinSteps?: string;
  growthRate?: number;
  xmlSnapshot?: BotXmlWorkspaceState;
}

const DEFAULT_SAVED_BOTS: SavedBotItem[] = [
  {
    id: 'preset-matches',
    name: 'MatchesScalper',
    lastModified: 'Just now',
    status: 'Local',
    symbol: '1HZ100V',
    contractType: 'DIGITMATCH',
    stake: '1',
    duration: '1',
    durationUnit: 't',
    barrier: '4',
    martingale: '1.2',
    takeProfit: '10',
    stopLoss: '6',
    winStep: '0.5',
    maxWinSteps: '3',
  },
  {
    id: 'preset-contwin',
    name: 'Contwin',
    lastModified: '23 Nov 2026',
    status: 'Local',
    symbol: '1HZ100V',
    contractType: 'CALL',
    stake: '1',
    duration: '1',
    durationUnit: 't',
    barrier: '1',
    martingale: '2.1',
    takeProfit: '10',
    stopLoss: '6',
    winStep: '0.5',
    maxWinSteps: '3',
  },
];

function getContractDisplayLabel(ct: string): string {
  const u = String(ct || '').toUpperCase();
  if (u === 'DIGITMATCH') return 'Matches';
  if (u === 'DIGITDIFF') return 'Differs';
  if (u === 'DIGITOVER') return 'Over';
  if (u === 'DIGITUNDER') return 'Under';
  if (u === 'DIGITEVEN') return 'Even';
  if (u === 'DIGITODD') return 'Odd';
  if (u === 'CALL' || u === 'CALLE') return 'Rise';
  if (u === 'PUT' || u === 'PUTE') return 'Fall';
  if (u === 'HIGHER') return 'Higher';
  if (u === 'LOWER') return 'Lower';
  if (u === 'ONETOUCH' || u === 'TOUCH') return 'Touch';
  if (u === 'NOTOUCH') return 'No Touch';
  if (u === 'EXPIRYRANGE') return 'Stays In';
  if (u === 'EXPIRYMISS') return 'Goes Out';
  if (u === 'ENDSIN') return 'Ends In';
  if (u === 'ENDSOUT') return 'Ends Out';
  if (u === 'ASIANU') return 'Asian Up';
  if (u === 'ASIAND') return 'Asian Down';
  if (u === 'RESETCALL') return 'Reset Call';
  if (u === 'RESETPUT') return 'Reset Put';
  if (u === 'TICKHIGH') return 'High Tick';
  if (u === 'TICKLOW') return 'Low Tick';
  if (u === 'RUNHIGH') return 'Only Ups';
  if (u === 'RUNLOW') return 'Only Downs';
  if (u === 'ACCU') return 'Accumulators';
  if (u === 'MULTUP') return 'Mult Up';
  if (u === 'MULTDOWN') return 'Mult Down';
  return u || 'Options';
}

function estimateContractPayout(
  contractType?: string | null,
  stakeRaw?: number | string | null,
  barrierRaw?: string | number | null,
  isAnalyserSynced?: boolean
): number {
  const stake = Number(stakeRaw || 0);
  if (!Number.isFinite(stake) || stake <= 0) return 0;
  if (isAnalyserSynced) return Number((stake * 1.9).toFixed(2));
  const ct = String(contractType || '').toUpperCase().trim();
  const b = Number(barrierRaw ?? 5);
  let mult = 1.95;
  if (ct === 'DIGITMATCH') mult = 9.09;
  else if (ct === 'DIGITDIFF') mult = 1.11;
  else if (ct === 'DIGITOVER') mult = 9.5 / Math.max(1, 9 - (Number.isFinite(b) ? b : 2));
  else if (ct === 'DIGITUNDER') mult = 9.5 / Math.max(1, Number.isFinite(b) ? b : 7);
  else if (ct === 'HIGHER' || ct === 'LOWER') mult = 2.15;
  return Number((stake * mult).toFixed(2));
}


function formatGmtStamp(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toISOString().replace('T', ' ').slice(0, 19) + ' GMT';
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' GMT';
}

function formatJournalTime(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  const s = d.toISOString();
  return `${s.slice(0, 10)} | ${s.slice(11, 19)} GMT`;
}

function getOrderRunKey(notes?: string | null): string | null {
  const m = String(notes || '').match(/run:([^\s|]+)/i);
  return m?.[1] || null;
}

export const BotBuilderPage: React.FC = () => {
  const {
    user,
    accounts,
    instruments,
    selectedSymbol,
    accountMode,
    setAccountMode,
    activeConnectedAccount,
    isDbLocked,
    setActiveTab,
    setSelectedSymbol,
    tradePreset,
    setTradePreset,
    ticks,
    orders,
    loadingAuth,
    theme,
    toggleTheme,
    hideBalances,
    logout,
    refreshOrders,
    refreshAll,
    showToast,
    botTelemetryByMode,
    setBotTelemetryForMode,
  } = useApp();

  // Deriv Bot initialization & Blockly splash sequence (Screenshots 152354 & 152357)
  const [initLoading, setInitLoading] = useState<boolean>(true);
  const [blocklyLoading, setBlocklyLoading] = useState<boolean>(false);

  useEffect(() => {
    const t1 = setTimeout(() => {
      setInitLoading(false);
      setBlocklyLoading(true);
    }, 380);
    const t2 = setTimeout(() => {
      setBlocklyLoading(false);
    }, 760);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, []);

  // Deriv Bot Sub-view: Dashboard | Bot Builder | Chart
  const [botView, setBotView] = useState<'dashboard' | 'builder' | 'chart'>('builder');
  const [telemetryOpen, setTelemetryOpen] = useState<boolean>(false);
  const [telemetryTab, setTelemetryTab] = useState<'summary' | 'transactions' | 'journal'>('summary');
  const [txDetailOpen, setTxDetailOpen] = useState<boolean>(false);
  const [whatsThisOpen, setWhatsThisOpen] = useState<boolean>(false);
  const [journalFilter, setJournalFilter] = useState<'all' | 'error' | 'profit' | 'bought'>('all');
  const [filterMenuOpen, setFilterMenuOpen] = useState<boolean>(false);
  const [accountSheetOpen, setAccountSheetOpen] = useState<boolean>(false);
  const [depositOpen, setDepositOpen] = useState<boolean>(false);
  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  const [utcNow, setUtcNow] = useState<string>(() => formatGmtStamp());

  // Load Strategy Modal (Screenshots 152508 & 152544)
  const [loadModalOpen, setLoadModalOpen] = useState<boolean>(false);
  const [loadModalTab, setLoadModalTab] = useState<'local' | 'drive'>('local');
  const [previewZoom, setPreviewZoom] = useState<number>(55);
  const [resetConfirmOpen, setResetConfirmOpen] = useState<boolean>(false);
  const [importToast, setImportToast] = useState<string | null>(null);
  const [xmlImportError, setXmlImportError] = useState<string | null>(null);
  const [validatingXml, setValidatingXml] = useState<boolean>(false);
  const [pendingXmlImport, setPendingXmlImport] = useState<{
    fileName: string;
    symbol?: string;
    contractType?: string;
    stake?: string;
    duration?: string;
    barrier?: string;
    martingale?: string;
    takeProfit?: string;
    stopLoss?: string;
    parsedState?: Partial<BotXmlWorkspaceState>;
  } | null>(null);

  // Saved Bots List (Dashboard "Your bots:" - session memory only, zero browser storage caching)
  const [savedBots, setSavedBots] = useState<SavedBotItem[]>(DEFAULT_SAVED_BOTS);
  const [botRowMenuId, setBotRowMenuId] = useState<string | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    setUtcNow(formatGmtStamp());
    const id = setInterval(() => setUtcNow(formatGmtStamp()), 1000);
    return () => clearInterval(id);
  }, [menuOpen]);

  // XML Blockly Workspace State + Undo / Redo Stacks
  const [xmlState, setXmlState] = useState<BotXmlWorkspaceState>(() => {
    const base = createDefaultXmlWorkspaceState();
    const sym = selectedSymbol || base.symbol;
    const inf = inferMarketFromSymbol(sym);
    return { ...base, symbol: sym, market: inf.market, submarket: inf.submarket };
  });
  const [undoStack, setUndoStack] = useState<BotXmlWorkspaceState[]>([]);
  const [redoStack, setRedoStack] = useState<BotXmlWorkspaceState[]>([]);
  const [canvasZoom, setCanvasZoom] = useState<number>(100);
  const [qsStep2Symbol, setQsStep2Symbol] = useState<string>(xmlState.symbol);
  const [qsStep2Stake, setQsStep2Stake] = useState<string>('1');
  const [qsStep2Factor, setQsStep2Factor] = useState<string>('2.1');
  const [qsStep2TP, setQsStep2TP] = useState<string>('10');
  const [qsStep2SL, setQsStep2SL] = useState<string>('6');
  const [qsStep2Growth, setQsStep2Growth] = useState<number>(0.02);

  // Derived active parameters from XML Workspace
  const symbol = xmlState.symbol;
  const baseStake = getAssignmentVal(xmlState.assignments, 'initialStake', xmlState.stake || '1');
  const winStep = getAssignmentVal(xmlState.assignments, 'winStep', '0.5');
  const maxWinSteps = getAssignmentVal(xmlState.assignments, 'maxWinSteps', '3');
  const takeProfit = getAssignmentVal(
    xmlState.assignments,
    'profitThreshold',
    xmlState.hasRestartRules ? '10' : '0'
  );
  const stopLoss = getAssignmentVal(
    xmlState.assignments,
    'lossThreshold',
    xmlState.hasRestartRules ? '6' : '0'
  );
  const tradeSide =
    xmlState.beforeHasIf === true
      ? getAssignmentVal(xmlState.assignments, 'tradeSide', xmlState.thenPurchase || 'CALL')
      : xmlState.thenPurchase || getAssignmentVal(xmlState.assignments, 'tradeSide', 'CALL');
  const subtypeDef = resolveSubtypeDef(xmlState.tradeCategory, xmlState.tradeSubtype);
  const contractType =
    xmlState.contractTypeSelection !== 'Both'
      ? xmlState.contractTypeSelection
      : xmlState.thenPurchase || subtypeDef.legs[0].value;

  const updateXmlState = useCallback(
    (updater: (prev: BotXmlWorkspaceState) => BotXmlWorkspaceState) => {
      setXmlState((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        setUndoStack((u) => [...u.slice(-39), prev]);
        setRedoStack([]);
        if (next.symbol !== prev.symbol) {
          setSelectedSymbol(next.symbol);
        }
        return next;
      });
    },
    [setSelectedSymbol]
  );

  const handleUndo = () => {
    setUndoStack((u) => {
      if (u.length === 0) return u;
      const target = u[u.length - 1];
      setXmlState((curr) => {
        setRedoStack((r) => [curr, ...r.slice(0, 39)]);
        return target;
      });
      return u.slice(0, -1);
    });
  };

  const handleRedo = () => {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const target = r[0];
      setXmlState((curr) => {
        setUndoStack((u) => [...u.slice(-39), curr]);
        return target;
      });
      return r.slice(1);
    });
  };

  // Quick Strategy 2-Step Modal (Exact 14 Deriv strategies)
  const [qsOpen, setQsOpen] = useState(false);
  const [qsStep, setQsStep] = useState<1 | 2>(1);
  const [qsSearch, setQsSearch] = useState('');
  const [qsFilter, setQsFilter] = useState<'All' | 'Accumulators' | 'Options'>('All');
  const [qsSelected, setQsSelected] = useState<QuickStrategyDef>(QUICK_STRATEGIES[0]);

  const [telemetry, setTelemetry] = useState<BotTelemetry | null>(null);
  const [sameEmailPrediction, setSameEmailPrediction] = useState<{
    predictionId: string;
    symbol: string;
    contractType: string;
    barrier: string;
    expiresAt: string;
    eligibility: 'VALID' | 'EXPIRED';
  } | null>(null);
  const [resetAfterOrderId, setResetAfterOrderId] = useState<number | null>(null);
  const [dismissedOutcomeKey, setDismissedOutcomeKey] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // Sync active Quantum Analyser predictions strictly for the SAME logged-in email account
  // Works across same-origin storage/BroadcastChannel AND cross-subdomain (/ws + /api/quantum/predictions)
  useEffect(() => {
    const email = String(user?.email || '').trim().toLowerCase();
    if (!email) {
      setSameEmailPrediction(null);
      return;
    }

    const bridgeKey = `td_quantum_dbot_bridge:${email}`;
    const applyBridgePayload = (raw: any) => {
      if (!raw || raw.type !== 'QUANTUM_SIGNAL') return;
      const payloadEmail = String(raw.userEmail || '').trim().toLowerCase();
      if (!payloadEmail || payloadEmail !== email) return;
      const expMs = new Date(raw.expiresAt || '').getTime();
      if (!Number.isFinite(expMs)) return;
      const eligibility: 'VALID' | 'EXPIRED' = expMs > Date.now() ? 'VALID' : 'EXPIRED';
      setSameEmailPrediction({
        predictionId: String(raw.predictionId || ''),
        symbol: String(raw.symbol || ''),
        contractType: String(raw.contractType || ''),
        barrier: String(raw.barrier ?? ''),
        expiresAt: String(raw.expiresAt),
        eligibility,
      });
    };

    const applyServerPrediction = (p: QuantumPrediction) => {
      const expMs = new Date(p.expires_at || '').getTime();
      const isFresh =
        p.validity_status === 'VALID' &&
        p.execution_eligibility !== 'EXPIRED' &&
        Number.isFinite(expMs) &&
        expMs > Date.now();
      setSameEmailPrediction({
        predictionId: p.prediction_id,
        symbol: p.instrument,
        contractType: p.contract_type,
        barrier: String(p.barrier ?? ''),
        expiresAt: p.expires_at,
        eligibility: isFresh ? 'VALID' : 'EXPIRED',
      });
    };

    const readLocalBridge = () => {
      try {
        const stored = localStorage.getItem(bridgeKey);
        if (stored) applyBridgePayload(JSON.parse(stored));
      } catch {
        // ignore storage errors
      }
    };

    const fetchServerEmailPredictions = () => {
      apiFetch<{ predictions: QuantumPrediction[] }>('/api/quantum/predictions')
        .then((res) => {
          const list = res.predictions || [];
          const valid = list.find(
            (p) =>
              p.validity_status === 'VALID' &&
              p.execution_eligibility !== 'EXPIRED' &&
              new Date(p.expires_at).getTime() > Date.now()
          );
          if (valid) {
            applyServerPrediction(valid);
          } else if (list.length > 0) {
            // Preserve the most recent prediction as EXPIRED with its original digit & contract (never substitute)
            applyServerPrediction(list[0]);
          }
        })
        .catch(() => {});
    };

    readLocalBridge();
    fetchServerEmailPredictions();

    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        ch = new BroadcastChannel('td_quantum_dbot_bridge');
        ch.onmessage = (ev) => applyBridgePayload(ev.data);
      } catch {
        ch = null;
      }
    }

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === bridgeKey && ev.newValue) {
        try {
          applyBridgePayload(JSON.parse(ev.newValue));
        } catch {
          // ignore
        }
      }
    };
    const onWsQuantumPrediction = (ev: Event) => {
      const detail = (ev as CustomEvent<QuantumPrediction>).detail;
      if (detail && detail.prediction_id) {
        applyServerPrediction(detail);
      }
    };
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'hidden') return;
      readLocalBridge();
      fetchServerEmailPredictions();
    };

    const pollTimer = setInterval(fetchServerEmailPredictions, 12000);
    window.addEventListener('storage', onStorage);
    window.addEventListener('td:quantum_prediction', onWsQuantumPrediction);
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      clearInterval(pollTimer);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('td:quantum_prediction', onWsQuantumPrediction);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      try {
        ch?.close();
      } catch {
        // ignore
      }
    };
  }, [user?.email]);

  // Reset telemetry and order-ID session cursor whenever active user or accountMode changes
  useEffect(() => {
    setTelemetry(botTelemetryByMode[accountMode] || null);
    setResetAfterOrderId(null);
    setDismissedOutcomeKey('');
  }, [user?.id, accountMode]);

  // Initialize order-ID cursor once initial auth/orders settle without relying on client clock
  useEffect(() => {
    if (loadingAuth || resetAfterOrderId !== null) return;
    const activeRunId = telemetry?.runId || '';
    const nonActiveIds = orders
      .filter((o) => {
        if (o.source !== 'bot') return false;
        const mode = o.account_mode || (o.execution_mode === 'deriv' ? 'real' : 'demo');
        if (mode !== accountMode) return false;
        if (activeRunId && getOrderRunKey(o.notes) === activeRunId) return false;
        return true;
      })
      .map((o) => Number(o.id))
      .filter((id) => Number.isFinite(id));
    const maxId = nonActiveIds.length > 0 ? Math.max(...nonActiveIds) : 0;
    setResetAfterOrderId(maxId);
  }, [loadingAuth, orders, accountMode, telemetry?.runId, resetAfterOrderId]);

  // Embedded Lightweight Chart refs (for Deriv Bot Chart tab)
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Area'> | null>(null);
  const [candles, setCandles] = useState<CandleData[]>([]);

  const { optionsBal } = getCanonicalBalances(user, accounts, accountMode, activeConnectedAccount);

  // Consume tradePreset from OptionsHub or Strategy Lab
  useEffect(() => {
    if (!tradePreset) return;
    updateXmlState((prev) => {
      let next = { ...prev };
      if (tradePreset.symbol) {
        const infMkt = inferMarketFromSymbol(tradePreset.symbol);
        next.symbol = tradePreset.symbol;
        next.market = infMkt.market;
        next.submarket = infMkt.submarket;
      }
      if (tradePreset.contractType) {
        const infCat = inferTradeCategoryFromContract(tradePreset.contractType);
        const sub = resolveSubtypeDef(infCat.tradeCategory, infCat.tradeSubtype);
        next.tradeCategory = infCat.tradeCategory;
        next.tradeSubtype = infCat.tradeSubtype;
        next.contractTypeSelection = tradePreset.contractType;
        next.thenPurchase = tradePreset.contractType;
        next.elsePurchase = sub.legs.find((l) => l.value !== tradePreset.contractType)?.value || tradePreset.contractType;
        if (next.assignments.some((a) => a.variable === 'tradeSide')) {
          next.assignments = setAssignmentVal(next.assignments, 'tradeSide', tradePreset.contractType);
        }
      }
      if (tradePreset.barrier !== undefined) next.prediction = String(tradePreset.barrier);
      if (tradePreset.growthRate) next.growthRate = tradePreset.growthRate;
      if (tradePreset.stake && tradePreset.stake > 0) {
        next.stake = String(tradePreset.stake);
        if (next.assignments.some((a) => a.variable === 'initialStake')) {
          next.assignments = setAssignmentVal(next.assignments, 'initialStake', String(tradePreset.stake));
        }
      }
      if (tradePreset.duration !== undefined) next.duration = String(tradePreset.duration);
      if (tradePreset.durationUnit) next.durationUnit = tradePreset.durationUnit;
      if (tradePreset.strategyType) next.strategyType = tradePreset.strategyType;
      next.quantumPredictionId = tradePreset.quantumPredictionId ?? null;
      next.quantumExpiresAt = tradePreset.quantumExpiresAt ?? null;
      return next;
    });
    setBotView('builder');
    setTradePreset(null);
  }, [tradePreset, updateXmlState, setTradePreset]);

  useEffect(() => {
    if (!importToast) return;
    const t = setTimeout(() => setImportToast(null), 4000);
    return () => clearTimeout(t);
  }, [importToast]);

  const pollStatus = useCallback(async () => {
    try {
      const res = await apiFetch<{ telemetry: BotTelemetry | null }>(
        `/api/bots/status?accountMode=${encodeURIComponent(accountMode)}`
      );
      const tel = res.telemetry;
      if (tel && tel.accountMode && tel.accountMode !== accountMode) {
        return;
      }
      setTelemetry(tel);
      setBotTelemetryForMode(accountMode, tel || null);
    } catch {
      // ignore
    }
  }, [accountMode, setBotTelemetryForMode]);

  const wsModeTelemetry = botTelemetryByMode[accountMode];
  useEffect(() => {
    if (wsModeTelemetry) {
      setTelemetry(wsModeTelemetry);
    }
  }, [wsModeTelemetry]);

  const isBotRunning = Boolean(telemetry?.running);

  // Hydrate persisted per-user DBOT configuration once per authenticated user when idle
  const hydratedUserIdRef = useRef<number | null>(null);
  useEffect(() => {
    const uid = user?.id ? Number(user.id) : null;
    if (!uid || hydratedUserIdRef.current === uid || isBotRunning || tradePreset) return;
    hydratedUserIdRef.current = uid;
    getDbotSettings()
      .then((res) => {
        const s = res?.settings;
        if (!s || tradePreset) return;
        updateXmlState((prev) => {
          const next = { ...prev };
          if (s.instrument) {
            const inf = inferMarketFromSymbol(s.instrument);
            next.symbol = s.instrument;
            next.market = inf.market;
            next.submarket = inf.submarket;
          }
          if (s.contract_type) {
            const infCat = inferTradeCategoryFromContract(s.contract_type);
            const sub = resolveSubtypeDef(infCat.tradeCategory, infCat.tradeSubtype);
            next.tradeCategory = infCat.tradeCategory;
            next.tradeSubtype = infCat.tradeSubtype;
            next.contractTypeSelection = s.contract_type;
            next.thenPurchase = s.contract_type;
            next.elsePurchase = sub.legs.find((l) => l.value !== s.contract_type)?.value || s.contract_type;
          }
          if (s.target_digit !== undefined && s.target_digit !== null) {
            next.prediction = String(s.target_digit);
          }
          if (Number(s.stake_amount) > 0) {
            next.stake = String(s.stake_amount);
            if (next.assignments.some((a) => a.variable === 'initialStake')) {
              next.assignments = setAssignmentVal(next.assignments, 'initialStake', String(s.stake_amount));
            }
          }
          if (Number(s.max_stake) > 0) {
            next.assignments = setAssignmentVal(next.assignments, 'maxStake', String(s.max_stake));
          }
          if (Number(s.take_profit) > 0) {
            next.assignments = setAssignmentVal(next.assignments, 'profitThreshold', String(s.take_profit));
          }
          if (Number(s.stop_loss) > 0) {
            next.assignments = setAssignmentVal(next.assignments, 'lossThreshold', String(s.stop_loss));
          }
          next.maxTrades = String(Math.max(1, Math.min(3, Number(s.max_trades) || 3)));
          return next;
        });
      })
      .catch(() => {});
  }, [user?.id, isBotRunning, tradePreset, updateXmlState]);

  // Lightweight fallback sync only; live trade & status updates stream immediately via /ws
  useEffect(() => {
    pollStatus();
    const timer = setInterval(pollStatus, isBotRunning ? 3500 : 7500);
    return () => clearInterval(timer);
  }, [pollStatus, isBotRunning]);

  // Sync full account/order snapshot when a run finishes (in-flight orders/balances update via /ws)
  const prevBotRunningRef = useRef<boolean>(false);
  useEffect(() => {
    const runningNow = Boolean(telemetry?.running);
    if (prevBotRunningRef.current && !runningNow) {
      refreshOrders();
      refreshAll();
    }
    prevBotRunningRef.current = runningNow;
  }, [telemetry?.running, refreshOrders, refreshAll]);

  // Embedded Lightweight Chart when botView === 'chart'
  useEffect(() => {
    if (botView !== 'chart') return;
    let active = true;
    const load = () => {
      apiFetch<{ candles: CandleData[] }>(
        `/api/market/candles?symbol=${encodeURIComponent(symbol)}&granularity=60&count=120&mock=${isDbLocked ? '1' : '0'}&_t=${Date.now()}`,
        { skipAuth: true, cache: 'no-store' }
      )
        .then((res) => {
          if (active && Array.isArray(res.candles)) setCandles(res.candles);
        })
        .catch(() => {});
    };
    load();
    const id = setInterval(load, 2500);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [botView, symbol, isDbLocked]);

  useEffect(() => {
    if (botView !== 'chart') return;
    const el = chartContainerRef.current;
    if (!el) return;
    const isDark = theme === 'dark';
    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight || 440,
      layout: {
        background: { type: ColorType.Solid, color: isDark ? '#151820' : '#FFFFFF' },
        textColor: isDark ? '#94A3B8' : '#8E95A2',
      },
      grid: {
        vertLines: { color: isDark ? '#1F2430' : '#F3F4F6' },
        horzLines: { color: isDark ? '#1F2430' : '#F3F4F6' },
      },
      rightPriceScale: {
        borderVisible: false,
      },
      timeScale: { timeVisible: true, secondsVisible: true, borderVisible: false },
    });
    const series = chart.addSeries(AreaSeries, {
      lineColor: isDark ? '#E2E8F0' : '#111319',
      topColor: isDark ? 'rgba(226, 232, 240, 0.18)' : 'rgba(17, 19, 25, 0.14)',
      bottomColor: isDark ? 'rgba(226, 232, 240, 0.01)' : 'rgba(17, 19, 25, 0.01)',
      lineWidth: 2,
      priceLineColor: isDark ? '#94A3B8' : '#111319',
      lastValueVisible: true,
    });
    chartRef.current = chart;
    seriesRef.current = series;

    const ro = new ResizeObserver(() => {
      if (chartContainerRef.current) {
        chart.applyOptions({
          width: chartContainerRef.current.clientWidth,
          height: chartContainerRef.current.clientHeight || 440,
        });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [botView, theme]);

  useEffect(() => {
    if (botView !== 'chart' || !seriesRef.current || candles.length === 0) return;
    seriesRef.current.setData(candles.map((c) => ({ time: c.time as UTCTimestamp, value: c.close })));
    chartRef.current?.timeScale().scrollToRealTime();
  }, [botView, candles]);

  useEffect(() => {
    const t = ticks[symbol];
    if (botView !== 'chart' || !seriesRef.current || !t || candles.length === 0) return;
    if (t.source !== 'deriv_ws' && t.source !== 'live_pulse') return;
    try {
      const bucket = Math.floor(t.epoch / 60) * 60;
      seriesRef.current.update({ time: bucket as UTCTimestamp, value: t.quote });
    } catch {
      // ignore out-of-order point
    }
  }, [botView, ticks, symbol, candles.length]);

  const handleResetDefaults = () => {
    setResetConfirmOpen(true);
  };

  const confirmResetWorkspace = () => {
    setXmlState(createDefaultXmlWorkspaceState());
    setUndoStack([]);
    setRedoStack([]);
    setResetConfirmOpen(false);
    setImportToast('Bot blocks have been reset.');
  };

  const handleSwitchAccount = (mode: 'demo' | 'real') => {
    setAccountSheetOpen(false);
    if (mode !== accountMode) {
      setTelemetry(null);
      setBlocklyLoading(true);
      setAccountMode(mode);
      setTimeout(() => setBlocklyLoading(false), 450);
    }
  };

  const handleRunBot = async (e?: React.FormEvent, overrides?: Partial<Record<string, any>>) => {
    if (e) e.preventDefault();
    setSubmitting(true);
    try {
      // Trade with REAL Deriv account only in Real mode when connected & NOT altered/locked by admin
      const isLiveDerivUnlocked = accountMode === 'real' && Boolean(activeConnectedAccount) && !isDbLocked;

      const resolvedMaxStake = Number(getAssignmentVal(xmlState.assignments, 'maxStake', xmlState.maxStake || '0')) || undefined;
      const resolvedSellTicks = Number(getAssignmentVal(xmlState.assignments, 'Tick Count', xmlState.sellTickCount || '0')) || 0;
      const resolvedMaxLosses = Number(xmlState.maxLosses || '0') || undefined;

      if (resetAfterOrderId === null) {
        const modeIds = orders
          .filter((o) => {
            if (o.source !== 'bot') return false;
            const mode = o.account_mode || (o.execution_mode === 'deriv' ? 'real' : 'demo');
            return mode === accountMode;
          })
          .map((o) => Number(o.id))
          .filter((id) => Number.isFinite(id));
        setResetAfterOrderId(modeIds.length > 0 ? Math.max(...modeIds) : 0);
      }

      const resolvedTpRaw = overrides?.takeProfit ?? xmlState.accumulatorTakeProfit ?? takeProfit;
      const resolvedSlRaw = overrides?.stopLoss ?? stopLoss;
      const parsedTp = Number(resolvedTpRaw);
      const parsedSl = Number(resolvedSlRaw);

      const resolvedPredictionId =
        overrides?.quantumPredictionId !== undefined
          ? overrides.quantumPredictionId
          : xmlState.quantumPredictionId ??
            (sameEmailPrediction &&
            sameEmailPrediction.eligibility === 'VALID' &&
            new Date(sameEmailPrediction.expiresAt).getTime() > Date.now()
              ? sameEmailPrediction.predictionId
              : null);

      // Block executing an explicitly locked prediction if its 5-minute window has expired
      if (resolvedPredictionId) {
        const matchingPred =
          sameEmailPrediction && sameEmailPrediction.predictionId === resolvedPredictionId
            ? sameEmailPrediction
            : null;
        const expIso = matchingPred?.expiresAt || xmlState.quantumExpiresAt;
        const expMs = expIso ? new Date(expIso).getTime() : NaN;
        const explicitExpired =
          matchingPred?.eligibility === 'EXPIRED' ||
          (Number.isFinite(expMs) && expMs <= Date.now());
        if (explicitExpired) {
          showToast('Prediction EXPIRED after 5 minutes. Run a new Quantum scan without digit substitution.', 'error');
          setSubmitting(false);
          return;
        }
      }

      const validSameEmailPred =
        sameEmailPrediction &&
        sameEmailPrediction.eligibility === 'VALID' &&
        new Date(sameEmailPrediction.expiresAt).getTime() > Date.now()
          ? sameEmailPrediction
          : null;

      const targetSymbol = overrides?.symbol ?? (resolvedPredictionId && validSameEmailPred?.symbol ? validSameEmailPred.symbol : symbol);
      const resolvedAnalyserSync =
        overrides?.analyserSync !== undefined
          ? Boolean(overrides.analyserSync)
          : Boolean(resolvedPredictionId);
      const predBarrier =
        validSameEmailPred?.barrier && /^\d$/.test(String(validSameEmailPred.barrier).trim())
          ? String(validSameEmailPred.barrier).trim()
          : '';
      const userInputDigit = /^\d$/.test(String(xmlState.prediction || '').trim())
        ? String(xmlState.prediction).trim()
        : '';
      const resolvedRunBarrier =
        overrides?.barrier ?? (userInputDigit || predBarrier || xmlState.prediction);
      const resolvedContractType =
        overrides?.contractType ??
        (resolvedPredictionId && validSameEmailPred?.contractType ? validSameEmailPred.contractType : contractType);
      const resolvedTradeSide =
        overrides?.tradeSide ?? (resolvedPredictionId ? resolvedContractType : tradeSide);
      const resolvedContractSideMode = resolvedPredictionId
        ? 'single'
        : overrides?.contractSideMode ?? (xmlState.contractTypeSelection === 'Both' ? 'both' : 'single');

      const resolvedMaxTrades = Math.min(
        3,
        Math.max(1, Number(overrides?.maxTrades ?? xmlState.maxTrades) || 3)
      );
      const resolvedBaseStake = Number(overrides?.baseStake ?? baseStake) || 1;
      const effectiveMaxStake = resolvedMaxStake ?? Math.max(resolvedBaseStake, 5);

      const payload = {
        strategyName: overrides?.strategyName ?? xmlState.strategyName,
        strategyType: overrides?.strategyType ?? xmlState.strategyType,
        symbol: targetSymbol,
        contractType: resolvedContractType,
        contractSideMode: resolvedContractSideMode,
        tradeSide: resolvedTradeSide,
        winStep: 0.5,
        maxWinSteps: 3,
        baseStake: resolvedBaseStake,
        barrier: resolvedRunBarrier,
        targetDigit: String(resolvedRunBarrier ?? '0'),
        originalContractType: resolvedContractType,
        duration: Number(overrides?.duration ?? xmlState.duration) || 1,
        durationUnit: overrides?.durationUnit ?? xmlState.durationUnit,
        candleInterval: overrides?.candleInterval ?? xmlState.candleInterval,
        multiplier: 100,
        martingale: Number(overrides?.martingale ?? xmlState.martingaleFactor) || 2.1,
        takeProfit: Number.isFinite(parsedTp) && parsedTp > 0 ? parsedTp : 0,
        stopLoss: Number.isFinite(parsedSl) && parsedSl > 0 ? parsedSl : 0,
        maxStake: effectiveMaxStake,
        sellTickCount: resolvedSellTicks,
        sellByCountdown: overrides?.sellByCountdown ?? Boolean(xmlState.sellByCountdown),
        beforeHasIf: resolvedPredictionId ? false : overrides?.beforeHasIf ?? Boolean(xmlState.beforeHasIf),
        ifLeftVar: overrides?.ifLeftVar ?? xmlState.ifLeftVar,
        ifOperator: overrides?.ifOperator ?? xmlState.ifOperator,
        ifCompareValue: overrides?.ifCompareValue ?? xmlState.ifCompareValue,
        thenPurchase: resolvedPredictionId ? resolvedContractType : overrides?.thenPurchase ?? xmlState.thenPurchase,
        elseEnabled: resolvedPredictionId ? false : overrides?.elseEnabled ?? Boolean(xmlState.elseEnabled),
        elsePurchase: overrides?.elsePurchase ?? xmlState.elsePurchase,
        restartBuySellOnError: overrides?.restartBuySellOnError ?? Boolean(xmlState.restartBuySellOnError),
        restartLastTradeOnError: overrides?.restartLastTradeOnError ?? xmlState.restartLastTradeOnError !== false,
        hasRestartRules: overrides?.hasRestartRules ?? Boolean(xmlState.hasRestartRules),
        maxLosses: resolvedMaxLosses,
        maxTrades: resolvedMaxTrades,
        executionIntervalMs: 3000,
        growthRate: overrides?.growthRate ?? xmlState.growthRate,
        analyserSync: resolvedAnalyserSync,
        quantumPredictionId: resolvedPredictionId,
        accountMode,
        executionSpeed: 'normal',
        executionMode: isLiveDerivUnlocked ? 'deriv' : 'virtual',
        connectedAccountId: activeConnectedAccount?.id || null,
      };
      updateDbotSettings({
        instrument: targetSymbol,
        contract_type: resolvedContractType,
        target_digit: String(resolvedRunBarrier ?? '0'),
        stake_amount: resolvedBaseStake,
        max_stake: effectiveMaxStake,
        max_trades: resolvedMaxTrades,
        take_profit: Number.isFinite(parsedTp) && parsedTp > 0 ? parsedTp : 0,
        stop_loss: Number.isFinite(parsedSl) && parsedSl > 0 ? parsedSl : 0,
        duration: Number(overrides?.duration ?? xmlState.duration) || 1,
        duration_unit: overrides?.durationUnit ?? xmlState.durationUnit,
      }).catch(() => {});
      const res = await apiFetch<{ telemetry: BotTelemetry }>('/api/bots/run', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setDismissedOutcomeKey('');
      setTelemetry(res.telemetry);
      setBotTelemetryForMode(accountMode, res.telemetry);
      setTelemetryOpen(true);
      refreshOrders().catch(() => {});
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to start bot', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStopBot = async () => {
    try {
      const res = await apiFetch<{ telemetry: BotTelemetry | null }>('/api/bots/stop', {
        method: 'POST',
        body: JSON.stringify({ accountMode }),
      });
      setTelemetry(res.telemetry);
      setBotTelemetryForMode(accountMode, res.telemetry || null);
      await Promise.all([refreshOrders(), refreshAll()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to stop bot', 'error');
    }
  };

  const handleImportXmlFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setXmlImportError(null);
    setValidatingXml(true);
    const reader = new FileReader();
    reader.onload = async () => {
      const xml = String(reader.result || '');
      try {
        const validation = await apiFetch<{
          valid: boolean;
          summary?: {
            symbol: string;
            contractType: string;
            stake: number;
            duration: number;
            durationUnit: string;
            barrier: string;
          };
        }>('/api/quantum/validate-xml', {
          method: 'POST',
          body: JSON.stringify({ xml }),
        });

        const parsed = parseBotWorkspaceXml(xml, xmlState);
        const parsedAssignments = parsed.assignments || xmlState.assignments;
        parsed.quantumPredictionId = null;
        parsed.quantumExpiresAt = null;

        setPreviewZoom(55);
        setPendingXmlImport({
          fileName: file.name,
          symbol: validation.summary?.symbol || parsed.symbol,
          contractType: validation.summary?.contractType || parsed.thenPurchase || parsed.contractTypeSelection,
          stake: validation.summary?.stake ? String(validation.summary.stake) : getAssignmentVal(parsedAssignments, 'initialStake', parsed.stake || baseStake),
          duration: validation.summary?.duration ? String(validation.summary.duration) : parsed.duration,
          barrier: validation.summary?.barrier ?? parsed.prediction,
          martingale: parsed.martingaleFactor,
          takeProfit: getAssignmentVal(parsedAssignments, 'profitThreshold', takeProfit),
          stopLoss: getAssignmentVal(parsedAssignments, 'lossThreshold', stopLoss),
          parsedState: parsed,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid XML file.';
        setPendingXmlImport(null);
        setXmlImportError(msg);
      } finally {
        setValidatingXml(false);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const confirmOpenPendingXml = () => {
    if (!pendingXmlImport) return;
    const p = pendingXmlImport;
    const cleanName = p.fileName.replace(/\.xml$/i, '');

    const nextSnapshot: BotXmlWorkspaceState = {
      ...xmlState,
      importedGroups: [],
      customBlocks: [],
      blockPositions: {},
      hasSellConditions: true,
      sellHasMarketAction: false,
      hasNotifyBlocks: false,
      beforeHasIf: false,
      hasRestartRules: false,
      sellByCountdown: false,
      ...(p.parsedState || {}),
      quantumPredictionId: null,
      quantumExpiresAt: null,
      strategyName: cleanName,
      strategyType: p.parsedState?.strategyType || 'xml_block_flow',
    };

    updateXmlState(() => nextSnapshot);
    setXmlImportError(null);

    const parsedAssignments = nextSnapshot.assignments || xmlState.assignments;
    const resolvedContract =
      nextSnapshot.contractTypeSelection !== 'Both'
        ? nextSnapshot.contractTypeSelection
        : nextSnapshot.thenPurchase || contractType;

    setSavedBots((prev) => [
      {
        id: `xml-${Date.now()}`,
        name: cleanName,
        lastModified: 'Just now',
        status: 'Local',
        symbol: nextSnapshot.symbol || symbol,
        contractType: resolvedContract,
        stake: getAssignmentVal(parsedAssignments, 'initialStake', nextSnapshot.stake || baseStake),
        duration: nextSnapshot.duration || xmlState.duration,
        durationUnit: nextSnapshot.durationUnit || xmlState.durationUnit,
        barrier: nextSnapshot.prediction || xmlState.prediction,
        martingale: nextSnapshot.martingaleFactor || xmlState.martingaleFactor,
        takeProfit: getAssignmentVal(parsedAssignments, 'profitThreshold', takeProfit),
        stopLoss: getAssignmentVal(parsedAssignments, 'lossThreshold', stopLoss),
        winStep: getAssignmentVal(parsedAssignments, 'winStep', winStep),
        maxWinSteps: getAssignmentVal(parsedAssignments, 'maxWinSteps', maxWinSteps),
        growthRate: nextSnapshot.growthRate ?? xmlState.growthRate,
        xmlSnapshot: nextSnapshot,
      },
      ...prev.filter((b) => b.name !== cleanName),
    ]);

    setPendingXmlImport(null);
    setLoadModalOpen(false);
    setBotView('builder');
    setImportToast("You've successfully imported a bot.");
  };

  const handleSaveAndExportXml = () => {
    const xml = serializeBotWorkspaceXml(xmlState);
    const blob = new Blob([xml], { type: 'application/xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${xmlState.strategyName.replace(/[^a-z0-9_-]/gi, '_')}.xml`;
    a.click();
    URL.revokeObjectURL(url);

    setSavedBots((prev) => [
      {
        id: `local-${Date.now()}`,
        name: xmlState.strategyName,
        lastModified: 'Just now',
        status: 'Local',
        symbol,
        contractType,
        stake: baseStake,
        duration: xmlState.duration,
        durationUnit: xmlState.durationUnit,
        barrier: xmlState.prediction,
        martingale: xmlState.martingaleFactor,
        takeProfit,
        stopLoss,
        winStep,
        maxWinSteps,
        growthRate: xmlState.growthRate,
        xmlSnapshot: xmlState,
      },
      ...prev.filter((b) => b.name !== xmlState.strategyName),
    ]);
    showToast('Strategy saved & Blockly XML exported', 'success');
  };

  const loadSavedBot = (b: SavedBotItem) => {
    if (b.xmlSnapshot) {
      updateXmlState(() => b.xmlSnapshot!);
    } else {
      updateXmlState((prev) => {
        const infCat = inferTradeCategoryFromContract(b.contractType);
        const sub = resolveSubtypeDef(infCat.tradeCategory, infCat.tradeSubtype);
        const infMkt = inferMarketFromSymbol(b.symbol);
        let assignments = setAssignmentVal(prev.assignments, 'initialStake', b.stake);
        assignments = setAssignmentVal(assignments, 'profitThreshold', b.takeProfit);
        assignments = setAssignmentVal(assignments, 'lossThreshold', b.stopLoss);
        if (b.winStep) assignments = setAssignmentVal(assignments, 'winStep', b.winStep);
        if (b.maxWinSteps) assignments = setAssignmentVal(assignments, 'maxWinSteps', b.maxWinSteps);
        assignments = setAssignmentVal(assignments, 'tradeSide', b.contractType);
        return {
          ...prev,
          quantumPredictionId: null,
          quantumExpiresAt: null,
          strategyName: b.name,
          market: infMkt.market,
          submarket: infMkt.submarket,
          symbol: b.symbol,
          tradeCategory: infCat.tradeCategory,
          tradeSubtype: infCat.tradeSubtype,
          contractTypeSelection: 'Both',
          thenPurchase: b.contractType,
          elsePurchase: sub.legs.find((l) => l.value !== b.contractType)?.value || b.contractType,
          duration: b.duration,
          durationUnit: b.durationUnit,
          prediction: b.barrier,
          stake: b.stake,
          martingaleFactor: b.martingale,
          growthRate: b.growthRate ?? prev.growthRate,
          hasNotifyBlocks: true,
          beforeHasIf: b.contractType !== 'ACCU',
          hasSellConditions: true,
          sellHasMarketAction: b.contractType === 'ACCU',
          hasRestartRules: true,
          assignments,
        };
      });
    }
    setBotRowMenuId(null);
    setBotView('builder');
    showToast(`Loaded ${b.name}`, 'success');
  };

  const openQuickStrategyModal = () => {
    setQsStep2Symbol(xmlState.symbol);
    setQsStep2Stake(baseStake || '1');
    setQsStep2Factor(xmlState.martingaleFactor || '2.1');
    setQsStep2TP(takeProfit || '10');
    setQsStep2SL(stopLoss || '6');
    setQsStep2Growth(xmlState.growthRate || 0.02);
    setQsStep(1);
    setQsOpen(true);
  };

  const filteredQuickStrategies = useMemo(() => {
    const q = qsSearch.trim().toLowerCase();
    return QUICK_STRATEGIES.filter((s) => {
      if (qsFilter !== 'All' && s.category !== qsFilter) return false;
      if (q && !s.name.toLowerCase().includes(q) && !s.desc.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [qsSearch, qsFilter]);

  const applyQuickStrategy = (runNow: boolean) => {
    const sub = resolveSubtypeDef(qsSelected.tradeCategory, qsSelected.tradeSubtype);
    const infMkt = inferMarketFromSymbol(qsStep2Symbol);

    updateXmlState((prev) => {
      let assignments = setAssignmentVal(prev.assignments, 'initialStake', qsStep2Stake);
      assignments = setAssignmentVal(assignments, 'profitThreshold', qsStep2TP);
      assignments = setAssignmentVal(assignments, 'lossThreshold', qsStep2SL);
      assignments = setAssignmentVal(assignments, 'tradeSide', qsSelected.contractType);
      return {
        ...prev,
        quantumPredictionId: null,
        quantumExpiresAt: null,
        strategyName: qsSelected.name,
        strategyType: qsSelected.key,
        market: infMkt.market,
        submarket: infMkt.submarket,
        symbol: qsStep2Symbol,
        tradeCategory: qsSelected.tradeCategory,
        tradeSubtype: qsSelected.tradeSubtype,
        contractTypeSelection: qsSelected.contractType === 'ACCU' ? 'ACCU' : 'Both',
        thenPurchase: qsSelected.contractType,
        elsePurchase: sub.legs.find((l) => l.value !== qsSelected.contractType)?.value || qsSelected.contractType,
        stake: qsStep2Stake,
        martingaleFactor: qsStep2Factor,
        growthRate: qsStep2Growth,
        hasNotifyBlocks: true,
        beforeHasIf: qsSelected.contractType !== 'ACCU',
        hasSellConditions: true,
        sellHasMarketAction: qsSelected.contractType === 'ACCU',
        hasRestartRules: true,
        assignments,
      };
    });

    setQsOpen(false);
    setBotView('builder');
    if (runNow) {
      handleRunBot(undefined, {
        strategyName: qsSelected.name,
        strategyType: qsSelected.key,
        symbol: qsStep2Symbol,
        contractType: qsSelected.contractType,
        contractSideMode: qsSelected.contractType === 'ACCU' ? 'single' : 'both',
        tradeSide: qsSelected.contractType,
        baseStake: Number(qsStep2Stake) || 1,
        martingale: Number(qsStep2Factor) || 2.1,
        takeProfit: Number(qsStep2TP) || 10,
        stopLoss: Number(qsStep2SL) || 6,
        growthRate: qsStep2Growth,
        beforeHasIf: qsSelected.contractType !== 'ACCU',
        hasRestartRules: true,
        sellByCountdown: false,
      });
    } else {
      showToast(`${qsSelected.name} XML blocks loaded into workspace`, 'success');
    }
  };

  const botOrders = useMemo(
    () =>
      orders.filter((o) => {
        if (o.source !== 'bot') return false;
        const mode = o.account_mode || (o.execution_mode === 'deriv' ? 'real' : 'demo');
        if (mode !== accountMode) return false;
        if (telemetry?.runId && getOrderRunKey(o.notes) === telemetry.runId) {
          return true;
        }
        if (resetAfterOrderId !== null) {
          return Number(o.id) > resetAfterOrderId;
        }
        return false;
      }),
    [orders, accountMode, telemetry?.runId, resetAfterOrderId]
  );

  const closedBotOrders = useMemo(
    () => botOrders.filter((o) => o.status === 'CLOSED'),
    [botOrders]
  );

  // Totals for the 2x3 Drawer Footer — derived cleanly from session orders so profit/loss matches the header balance to the cent
  const totalStake = useMemo(
    () => Number(botOrders.reduce((s, o) => s + Number(o.stake || 0), 0).toFixed(2)),
    [botOrders]
  );
  const totalPayout = useMemo(
    () =>
      Number(
        closedBotOrders
          .reduce((s, o) => {
            const p = Number(o.pnl || 0);
            if (p > 0) return s + Number(o.payout || Number(o.stake || 0) + p);
            return s + Math.max(0, Number(o.payout || 0));
          }, 0)
          .toFixed(2)
      ),
    [closedBotOrders]
  );
  const totalRuns = botOrders.length;
  const contractsWon = useMemo(
    () => closedBotOrders.filter((o) => Number(o.pnl || 0) > 0).length,
    [closedBotOrders]
  );
  const contractsLost = useMemo(
    () => closedBotOrders.filter((o) => Number(o.pnl || 0) <= 0).length,
    [closedBotOrders]
  );
  const totalProfitLoss = useMemo(
    () => Number(closedBotOrders.reduce((s, o) => s + Number(o.pnl || 0), 0).toFixed(2)),
    [closedBotOrders]
  );

  const latestBotOrder = botOrders[0];
  const latestMetrics = latestBotOrder ? computeLiveOrderMetrics(latestBotOrder, ticks) : null;
  const activeInst = instruments.find((i) => i.symbol === symbol) || instruments[0];
  const latestQuote = ticks[symbol]?.quote ?? candles[candles.length - 1]?.close ?? activeInst?.price ?? 1684.45;
  const prevQuote = candles.length > 1 ? candles[candles.length - 2].close : latestQuote;
  const quoteDiff = latestQuote - prevQuote;
  const quotePct = prevQuote > 0 ? Math.abs((quoteDiff / prevQuote) * 100) : 0.01;

  const journalEntries: BotJournalEntry[] = useMemo(() => {
    const raw = telemetry?.journal || [];
    if (raw.length === 0) {
      return [
        {
          id: 'init-acct',
          time: new Date().toISOString(),
          type: 'info',
          text: activeConnectedAccount && !isDbLocked
            ? `You are using your live ${accountMode === 'demo' ? 'Demo' : 'Real'} Deriv account (${activeConnectedAccount.deriv_account_id}).`
            : 'You are using your USD account (Mock Mode).',
        },
      ];
    }
    return raw.filter((j) => {
      if (journalFilter === 'all') return true;
      if (journalFilter === 'error') return j.type === 'error' || j.type === 'warning';
      if (journalFilter === 'profit') return j.type === 'profit' || j.type === 'loss' || j.type === 'session_profit';
      if (journalFilter === 'bought') return j.type === 'bought' || j.type === 'stake';
      return true;
    });
  }, [telemetry?.journal, journalFilter, activeConnectedAccount, accountMode, isDbLocked]);

  const handleDownloadTransactions = () => {
    const rows = [
      'Ref ID,Prediction ID,Symbol,Contract,Target Digit,Settlement Digit,Entry Spot,Exit Spot,Buy Price,Settlement Status,Profit/Loss,Timestamp',
      ...botOrders.map((o) => {
        const refId = o.deriv_contract_id || `4150${String(o.id).padStart(6, '0')}`;
        const exitSpot = o.exit_price ?? o.current_price ?? o.entry_price;
        const origContract = o.original_contract_type || o.contract_type;
        const targetDigitVal = String(o.target_digit || o.barrier || '').trim();
        const settleDigit = o.status === 'OPEN' ? '' : String(o.actual_settlement_digit || '').trim();
        const settleStatus =
          o.settlement_status ||
          (o.status === 'OPEN' ? 'OPEN' : Number(o.pnl || 0) > 0 ? 'WON' : 'LOST');
        return `${refId},${o.quantum_prediction_id || ''},${o.symbol},${getContractDisplayLabel(origContract)},${targetDigitVal},${settleDigit},${Number(o.entry_price).toFixed(2)},${Number(exitSpot).toFixed(2)},${Number(o.stake).toFixed(2)},${settleStatus},${Number(o.net_profit ?? o.pnl ?? 0).toFixed(2)},${formatGmtStamp(o.opened_at)}`;
      }),
    ].join('\n');
    const blob = new Blob([rows], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `deriv_bot_transactions_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadJournal = () => {
    const txt = journalEntries.map((j) => `[${formatJournalTime(j.time)}] ${j.text}`).join('\n');
    const blob = new Blob([txt], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `deriv_bot_journal_${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleResetSummaryStats = () => {
    if (telemetry?.running) return;
    const modeIds = orders
      .filter((o) => {
        if (o.source !== 'bot') return false;
        const mode = o.account_mode || (o.execution_mode === 'deriv' ? 'real' : 'demo');
        return mode === accountMode;
      })
      .map((o) => Number(o.id))
      .filter((id) => Number.isFinite(id));
    setResetAfterOrderId(modeIds.length > 0 ? Math.max(...modeIds) : 0);
    setDismissedOutcomeKey('');
    setTelemetry(null);
    setBotTelemetryForMode(accountMode, null);
  };

  const runState = telemetry?.runState || (telemetry?.running ? 'buying' : 'idle');
  const outcomeKey = `${runState}:${telemetry?.tradesPlaced ?? 0}:${telemetry?.startedAt ?? ''}:${telemetry?.realizedPnl ?? 0}`;
  const showOutcomePill =
    (runState === 'won' || runState === 'lost') && !telemetry?.running && dismissedOutcomeKey !== outcomeKey;

  if (initLoading) {
    return <DerivBotInitializingLoader />;
  }

  return (
    <div className="relative h-[100dvh] lg:h-[calc(100vh-64px)] flex flex-col bg-white dark:bg-[#0F1115] text-[#111319] dark:text-white overflow-hidden select-none">
      {blocklyLoading && <BlocklyOverlayLoader />}

      {/* 1. EXACT DERIV BOT TOP HEADER (Screenshots 152359, 152411, 152825, 152836) */}
      <header className="h-[54px] shrink-0 px-3.5 bg-white dark:bg-[#151820] border-b border-slate-200/80 dark:border-white/[0.08] flex items-center justify-between gap-2 z-30">
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-[34px] h-[34px] rounded-[6px] bg-[#FF444F] text-white font-display font-bold text-[15px] flex items-center justify-center shrink-0 tracking-tight">
            DB
          </span>
          <button
            type="button"
            onClick={() => setAccountSheetOpen(true)}
            className="flex flex-col items-start text-left cursor-pointer min-w-0"
          >
            <span
              className={`inline-flex items-center gap-1.5 text-[12px] font-medium leading-tight ${
                accountMode === 'demo' ? 'text-[#E5A93B]' : 'text-[#2A9D8F]'
              }`}
            >
              {accountMode === 'demo' ? 'Demo account' : 'Real account'}
              <ChevronDown
                className={`w-3.5 h-3.5 text-[#333333] dark:text-slate-300 transition-transform ${
                  accountSheetOpen ? 'rotate-180' : ''
                }`}
              />
            </span>
            <span className="font-mono-num text-[14px] font-bold text-[#111319] dark:text-white leading-tight tabular-nums">
              {hideBalances ? '*****' : `${optionsBal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`}
            </span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setDepositOpen(true)}
          className="px-4 py-[7px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white text-[13px] font-bold cursor-pointer shrink-0 transition-colors"
        >
          Deposit
        </button>
      </header>

      {/* 2. MAIN WORKSPACE AREA */}
      <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden bg-[#F4F5F7]/60 dark:bg-[#0F1115]">
        {/* VIEW 1: DASHBOARD (Screenshot 152836) */}
        {botView === 'dashboard' && (
          <div className="flex-1 overflow-y-auto bg-white dark:bg-[#0F1115] px-4 py-4 space-y-5">
            <p className="text-[13px] text-[#374151] dark:text-[#9BA3B0] leading-relaxed">
              Import a bot from your computer or Google Drive, build it from scratch, or start with a quick strategy.
            </p>

            {/* 4 Square Centered Action Tiles */}
            <div className="grid grid-cols-4 gap-2.5 max-w-xl">
              <button
                type="button"
                onClick={() => {
                  setLoadModalTab('local');
                  setPendingXmlImport(null);
                  setLoadModalOpen(true);
                }}
                className="flex flex-col items-center gap-2 cursor-pointer group"
              >
                <span className="w-[54px] h-[54px] rounded-xl bg-[#F4F5F7] dark:bg-[#181C25] flex items-center justify-center group-hover:ring-2 group-hover:ring-[#FF444F]/40">
                  <svg viewBox="0 0 28 36" className="w-7 h-8" aria-hidden="true">
                    <rect x="4" y="2" width="20" height="32" rx="3" fill="#0F4C6C" stroke="#7BB3B8" strokeWidth="1.5" />
                    <circle cx="14" cy="29.5" r="1.4" fill="#E2E8F0" />
                    <rect x="11" y="5" width="6" height="1.5" rx="0.75" fill="#7BB3B8" />
                  </svg>
                </span>
                <span className="text-[11px] font-medium text-[#374151] dark:text-[#C7CDD6]">Local</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setLoadModalTab('drive');
                  setLoadModalOpen(true);
                }}
                className="flex flex-col items-center gap-2 cursor-pointer group"
              >
                <span className="w-[54px] h-[54px] rounded-xl bg-[#F4F5F7] dark:bg-[#181C25] flex items-center justify-center group-hover:ring-2 group-hover:ring-[#FF444F]/40">
                  <svg viewBox="0 0 36 32" className="w-8 h-7" aria-hidden="true">
                    <polygon points="12,3 24,3 33,19 21,19" fill="#FBC02D" />
                    <polygon points="3,19 12,3 18,13.5 9,29" fill="#0F9D58" />
                    <polygon points="9,29 15,19 33,19 27,29" fill="#4285F4" />
                  </svg>
                </span>
                <span className="text-[11px] font-medium text-[#374151] dark:text-[#C7CDD6]">Google Drive</span>
              </button>

              <button
                type="button"
                onClick={() => setBotView('builder')}
                className="flex flex-col items-center gap-2 cursor-pointer group"
              >
                <span className="w-[54px] h-[54px] rounded-xl bg-[#F4F5F7] dark:bg-[#181C25] flex items-center justify-center group-hover:ring-2 group-hover:ring-[#FF444F]/40">
                  <svg viewBox="0 0 32 32" className="w-7 h-7" aria-hidden="true">
                    <path d="M12 4h6v5a2 2 0 1 0 0 4v5h-6v-3a2 2 0 1 1 0-4V4z" fill="#0F4C6C" />
                    <path d="M10 15h8v10H10z" fill="#5CA3AC" />
                  </svg>
                </span>
                <span className="text-[11px] font-medium text-[#374151] dark:text-[#C7CDD6]">Bot Builder</span>
              </button>

              <button
                type="button"
                onClick={openQuickStrategyModal}
                className="flex flex-col items-center gap-2 cursor-pointer group"
              >
                <span className="w-[54px] h-[54px] rounded-xl bg-[#F4F5F7] dark:bg-[#181C25] flex items-center justify-center group-hover:ring-2 group-hover:ring-[#FF444F]/40">
                  <svg viewBox="0 0 32 32" className="w-7 h-7" aria-hidden="true">
                    <rect x="4" y="4" width="11" height="11" rx="2" fill="#0F4C6C" />
                    <rect x="17" y="4" width="11" height="11" rx="2" fill="#68A3AA" />
                    <rect x="4" y="17" width="11" height="11" rx="2" fill="#68A3AA" />
                    <rect x="17" y="17" width="11" height="11" rx="2" fill="#0F4C6C" />
                  </svg>
                </span>
                <span className="text-[11px] font-medium text-[#374151] dark:text-[#C7CDD6]">Quick strategy</span>
              </button>
            </div>

            {/* Your bots: table matching Screenshot 152836 */}
            <div className="pt-1">
              <h2 className="text-[14px] font-bold text-[#111319] dark:text-white mb-2.5">Your bots:</h2>
              <div className="overflow-visible">
                <table className="w-full text-[12px]">
                  <thead>
                    <tr className="text-left text-[#111319] dark:text-slate-300 font-bold border-b border-slate-100 dark:border-white/[0.06]">
                      <th className="py-2 pr-2">Bot name</th>
                      <th className="py-2 px-2">Last modified</th>
                      <th className="py-2 pl-2">Status</th>
                      <th className="py-2 w-8"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {savedBots.map((b) => (
                      <tr key={b.id} className="hover:bg-[#F8F9FA] dark:hover:bg-white/[0.02]">
                        <td
                          onClick={() => loadSavedBot(b)}
                          className="py-3 pr-2 font-normal text-[#1F2329] dark:text-white cursor-pointer"
                        >
                          {b.name}
                        </td>
                        <td className="py-3 px-2 text-[#525866] dark:text-[#9BA3B0] whitespace-nowrap">
                          {b.lastModified}
                        </td>
                        <td className="py-3 pl-2 text-[#525866] dark:text-[#9BA3B0]">
                          <span className="inline-flex items-center gap-1.5">
                            {b.status === 'Local' ? (
                              <Monitor className="w-3.5 h-3.5 text-[#0F4C6C] dark:text-[#7BB3B8]" />
                            ) : (
                              <FileText className="w-3.5 h-3.5 text-[#525866]" />
                            )}
                            {b.status}
                          </span>
                        </td>
                        <td className="py-3 text-right relative">
                          <button
                            type="button"
                            onClick={() => setBotRowMenuId(botRowMenuId === b.id ? null : b.id)}
                            className="p-1 rounded hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
                            aria-label="Bot actions"
                          >
                            <MoreVertical className="w-4 h-4 text-[#525866]" />
                          </button>
                          {botRowMenuId === b.id && (
                            <div className="absolute right-0 top-9 z-40 w-36 bg-white dark:bg-[#1E222B] border border-slate-200 dark:border-white/10 rounded-xl shadow-lg py-1 text-left text-xs">
                              <button
                                type="button"
                                onClick={() => loadSavedBot(b)}
                                className="w-full px-3 py-2 hover:bg-[#F4F5F7] dark:hover:bg-white/5 font-medium cursor-pointer"
                              >
                                Open in Builder
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSavedBots((prev) => prev.filter((item) => item.id !== b.id));
                                  setBotRowMenuId(null);
                                }}
                                className="w-full px-3 py-2 hover:bg-[#F4F5F7] dark:hover:bg-white/5 text-[#FF444F] font-medium cursor-pointer"
                              >
                                Delete
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* VIEW 2: CHART TAB (Screenshot 152825) */}
        {botView === 'chart' && (
          <div className="relative flex-1 bg-white dark:bg-[#151820] overflow-hidden">
            {/* Floating Symbol Card Top-Left matching Screenshot 152825 */}
            <div className="absolute top-3 left-3 z-20 bg-white/95 dark:bg-[#181C25]/95 backdrop-blur-sm border border-slate-200 dark:border-white/10 rounded-lg shadow-md px-3 py-2 flex items-center gap-2.5 max-w-[300px]">
              <BotInstrumentIcon symbol={symbol} size="md" />
              <div className="min-w-0">
                <div className="flex items-center gap-1">
                  <select
                    value={symbol}
                    onChange={(e) => {
                      const nextSym = e.target.value;
                      const infMkt = inferMarketFromSymbol(nextSym);
                      updateXmlState((prev) => ({
                        ...prev,
                        symbol: nextSym,
                        market: infMkt.market,
                        submarket: infMkt.submarket,
                      }));
                    }}
                    aria-label="Chart symbol"
                    className="bg-transparent text-[13px] font-bold text-[#111319] dark:text-white outline-none cursor-pointer truncate max-w-[165px]"
                  >
                    {instruments.map((inst) => (
                      <option key={inst.symbol} value={inst.symbol} className="text-[#111319]">
                        {inst.display_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] font-mono-num tabular-nums mt-0.5">
                  <span className="font-semibold text-[#525866] dark:text-slate-300">
                    {latestQuote.toFixed(2)}
                  </span>
                  <span className="text-[#525866] dark:text-slate-400">
                    {quoteDiff >= 0 ? '+' : '-'}
                    {Math.abs(quoteDiff).toFixed(2)} ({quotePct.toFixed(2)}%)
                  </span>
                  <span className={quoteDiff >= 0 ? 'text-[#2A9D8F]' : 'text-[#FF444F]'}>
                    {quoteDiff >= 0 ? '▲' : '▼'}
                  </span>
                </div>
              </div>
            </div>

            <div ref={chartContainerRef} className="w-full h-full" />
          </div>
        )}

        {/* VIEW 3: EXACT DERIV BOT XML BLOCKLY WORKSPACE (Screenshots 205837, 210134, 210512, 210517, 210527) */}
        {botView === 'builder' && (
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* Left Vertical Workspace Icon Rail */}
            <aside className="w-[46px] shrink-0 bg-white dark:bg-[#151820] border-r border-slate-200/80 dark:border-white/[0.08] flex flex-col items-center py-3 gap-4 z-10 overflow-y-auto no-scrollbar">
              <button
                type="button"
                onClick={handleResetDefaults}
                title="Reset"
                className="p-1.5 text-[#374151] dark:text-slate-300 hover:text-[#FF444F] cursor-pointer"
              >
                <RotateCcw className="w-[18px] h-[18px]" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setLoadModalTab('local');
                  setPendingXmlImport(null);
                  setLoadModalOpen(true);
                }}
                title="Import / Load XML"
                className="p-1.5 text-[#374151] dark:text-slate-300 hover:text-[#0F4C6C] cursor-pointer"
              >
                <FolderOpen className="w-[18px] h-[18px]" />
              </button>
              <button
                type="button"
                onClick={handleSaveAndExportXml}
                title="Save XML"
                className="p-1.5 text-[#374151] dark:text-slate-300 hover:text-[#00A878] cursor-pointer"
              >
                <Save className="w-[18px] h-[18px]" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setCanvasZoom(100);
                  showToast('Blocks aligned to 100% zoom', 'info');
                }}
                title="Clean up blocks"
                className="p-1.5 rounded cursor-pointer text-[#374151] dark:text-slate-300 hover:text-[#111319] dark:hover:text-white"
              >
                <SlidersHorizontal className="w-[18px] h-[18px]" />
              </button>

              <button
                type="button"
                disabled={undoStack.length === 0}
                onClick={handleUndo}
                title="Undo"
                className="p-1.5 text-[#6B7280] dark:text-slate-400 hover:text-[#111319] dark:hover:text-white disabled:opacity-35 cursor-pointer"
              >
                <Undo2 className="w-[18px] h-[18px]" />
              </button>
              <button
                type="button"
                disabled={redoStack.length === 0}
                onClick={handleRedo}
                title="Redo"
                className="p-1.5 text-[#6B7280] dark:text-slate-400 hover:text-[#111319] dark:hover:text-white disabled:opacity-35 cursor-pointer"
              >
                <Redo2 className="w-[18px] h-[18px]" />
              </button>

              <button
                type="button"
                onClick={() => setCanvasZoom((z) => Math.min(120, z + 5))}
                title="Zoom in"
                className="p-1.5 text-[#374151] dark:text-slate-300 hover:text-[#111319] dark:hover:text-white cursor-pointer"
              >
                <ZoomIn className="w-[18px] h-[18px]" />
              </button>
              <button
                type="button"
                onClick={() => setCanvasZoom((z) => Math.max(80, z - 5))}
                title="Zoom out"
                className="p-1.5 text-[#374151] dark:text-slate-300 hover:text-[#111319] dark:hover:text-white cursor-pointer"
              >
                <ZoomOut className="w-[18px] h-[18px]" />
              </button>
            </aside>

            {/* Right Clean Blockly XML Canvas */}
            <BotBlocklyCanvas
              state={xmlState}
              onChange={updateXmlState}
              instruments={instruments}
              canvasZoom={canvasZoom}
              onOpenQuickStrategy={openQuickStrategyModal}
            />
          </div>
        )}

        {/* EXPANDED RUN SUMMARY / TRANSACTIONS / JOURNAL DRAWER (Screenshots 152525 - 152731) */}
        {telemetryOpen && botView !== 'dashboard' && (
          <section className="absolute inset-0 z-25 bg-white dark:bg-[#151820] flex flex-col">
            {/* Drawer Header Bar: centered down chevron + Reset button */}
            <div className="relative h-10 shrink-0 px-3 border-b border-slate-200/80 dark:border-white/[0.08] flex items-center justify-center bg-[#F9FAFB] dark:bg-[#181C25]">
              <button
                type="button"
                onClick={() => setTelemetryOpen(false)}
                aria-label="Collapse run summary"
                className="p-1.5 cursor-pointer text-[#374151] dark:text-slate-200"
              >
                <ChevronDown className="w-5 h-5" />
              </button>
              <button
                type="button"
                disabled={Boolean(telemetry?.running)}
                onClick={handleResetSummaryStats}
                className="absolute right-3 px-3 py-1 rounded-[4px] border border-slate-200 dark:border-white/15 bg-white dark:bg-[#111319] text-[12px] font-bold text-[#6B7280] dark:text-slate-300 disabled:opacity-45 cursor-pointer"
              >
                Reset
              </button>
            </div>

            {/* 3 Tabs: Summary | Transactions | Journal */}
            <div className="grid grid-cols-3 border-b border-slate-200 dark:border-white/[0.08] shrink-0 text-[13px]">
              {(['summary', 'transactions', 'journal'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setTelemetryTab(tab)}
                  className={`py-2.5 font-semibold capitalize border-b-2 transition-colors cursor-pointer ${
                    telemetryTab === tab
                      ? 'border-[#FF444F] text-[#111319] dark:text-white font-bold'
                      : 'border-transparent text-[#6B7280] dark:text-slate-400'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>

            {/* Tab Content */}
            <div className="flex-1 overflow-y-auto">
              {/* SUMMARY TAB (Screenshots 152631, 152655) */}
              {telemetryTab === 'summary' && (
                <div>
                  {latestBotOrder ? (
                    <>
                      {/* Edge-to-edge pink gradient header matching Screenshot 152655 */}
                      <div
                        className={`px-4 py-3 flex items-center justify-between border-b border-[#f0f1f2] dark:border-white/[0.06] bg-gradient-to-r ${
                          (latestMetrics?.pnl ?? 0) >= 0
                            ? 'from-[#e2f5f2] via-[#f4fbfa] to-white dark:from-[#2A9D8F]/15 dark:via-[#181C25] dark:to-[#181C25]'
                            : 'from-[#f9dfe4] via-[#fdf2f4] to-white dark:from-[#FF444F]/15 dark:via-[#181C25] dark:to-[#181C25]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <BotInstrumentIcon symbol={latestBotOrder.symbol} size="md" />
                          <span className="text-[13px] font-bold text-[#111319] dark:text-white truncate">
                            {instruments.find((i) => i.symbol === latestBotOrder.symbol)?.display_name ||
                              latestBotOrder.symbol}
                          </span>
                        </div>
                        <span className="inline-flex items-center gap-1.5 text-[13px] font-bold text-[#111319] dark:text-white shrink-0">
                          <BotContractTypeIcon
                            contractType={latestBotOrder.contract_type}
                            side={latestBotOrder.side}
                            barrier={latestBotOrder.barrier}
                            className="w-4 h-4 shrink-0"
                          />
                          {getContractDisplayLabel(latestBotOrder.contract_type)}
                          {/^\d$/.test(String(latestBotOrder.barrier ?? '').trim())
                            ? ` (${String(latestBotOrder.barrier).trim()})`
                            : ''}
                        </span>
                      </div>

                      <div className="px-5 py-4 space-y-3 text-[12px]">
                        <span className="inline-block px-2 py-0.5 rounded-[5px] bg-[#80a9a7] text-white font-bold text-[11px]">
                          USD
                        </span>

                        <div className="grid grid-cols-3 gap-2 items-center">
                          <div>
                            <p className="text-[#777d84] dark:text-slate-400">Total profit/loss:</p>
                            {latestBotOrder.status === 'OPEN' ? (
                              <span className="mt-1.5 block w-16 h-3.5 rounded bg-slate-200 dark:bg-white/10 animate-pulse" />
                            ) : (
                              <p
                                className={`font-mono-num font-bold text-[13px] mt-0.5 ${
                                  (latestMetrics?.pnl ?? 0) >= 0 ? 'text-[#2A9D8F]' : 'text-[#ed4b5b]'
                                }`}
                              >
                                {(latestMetrics?.pnl ?? 0) >= 0 ? '+' : ''}
                                {(latestMetrics?.pnl ?? 0).toFixed(2)}{' '}
                                {(latestMetrics?.pnl ?? 0) >= 0 ? '▲' : '▼'}
                              </p>
                            )}
                          </div>
                          <div>
                            <p className="text-[#777d84] dark:text-slate-400">Contract value:</p>
                            {latestBotOrder.status === 'OPEN' ? (
                              <span className="mt-1.5 block w-16 h-3.5 rounded bg-slate-200 dark:bg-white/10 animate-pulse" />
                            ) : (
                              <p
                                className={`font-mono-num font-bold text-[13px] mt-0.5 ${
                                  (latestMetrics?.pnl ?? 0) >= 0 ? 'text-[#2A9D8F]' : 'text-[#ed4b5b]'
                                }`}
                              >
                                {(latestMetrics?.pnl ?? 0) > 0
                                  ? (Number(latestBotOrder.gross_payout ?? latestBotOrder.payout ?? (Number(latestBotOrder.stake) + (latestMetrics?.pnl ?? 0)))).toFixed(2)
                                  : '0.00'}{' '}
                                {(latestMetrics?.pnl ?? 0) > 0 ? '▲' : '▼'}
                              </p>
                            )}
                          </div>
                          <div className="text-right">
                            <p className="text-[#555] dark:text-slate-300 font-medium">
                              {latestBotOrder.status === 'OPEN'
                                ? `Tick 0 / ${latestBotOrder.duration || 1}`
                                : `Closed · ${telemetry?.wins ?? contractsWon + contractsLost}/${Math.min(3, telemetry?.maxTrades || 3)}`}
                            </p>
                            <span
                              className={`inline-block w-2.5 h-2.5 rounded-full mt-1 ${
                                latestBotOrder.status === 'OPEN'
                                  ? 'bg-[#80aaa8] animate-pulse'
                                  : (latestMetrics?.pnl ?? 0) > 0
                                    ? 'bg-[#2A9D8F]'
                                    : 'bg-[#ed4b5b]'
                              }`}
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2 pt-1">
                          <div>
                            <p className="text-[#777d84] dark:text-slate-400">Stake:</p>
                            <p className="font-mono-num font-bold text-[13px] mt-0.5 text-[#111319] dark:text-white">
                              {Number(latestBotOrder.stake || 0).toFixed(2)}
                            </p>
                          </div>
                          <div>
                            <p className="text-[#777d84] dark:text-slate-400">Potential payout:</p>
                            <p className="font-mono-num font-bold text-[13px] mt-0.5 text-[#111319] dark:text-white">
                              {(
                                Number(latestBotOrder.gross_payout || latestBotOrder.payout || 0) ||
                                estimateContractPayout(
                                  latestBotOrder.contract_type,
                                  latestBotOrder.stake,
                                  latestBotOrder.barrier,
                                  Boolean(
                                    latestBotOrder.quantum_prediction_id ||
                                      String(latestBotOrder.notes || '').includes('analyser_sync')
                                  )
                                )
                              ).toFixed(2)}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="text-[#777d84] dark:text-slate-400">Next stake:</p>
                            <p className="font-mono-num font-bold text-[13px] mt-0.5 text-[#111319] dark:text-white">
                              ${Number(telemetry?.nextStake ?? telemetry?.currentStake ?? latestBotOrder.stake ?? 1).toFixed(2)}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="py-4 border-t border-[#f4f4f4] dark:border-white/[0.06] text-center text-[12px] text-[#777d84] dark:text-slate-400">
                        Resale not offered
                      </div>
                    </>
                  ) : (
                    <div className="py-14 px-4 text-center">
                      <p className="text-[13px] font-medium text-[#525866] dark:text-slate-300">
                        You have no open positions.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* TRANSACTIONS TAB (Screenshots 152544, 152613, 152615) */}
              {telemetryTab === 'transactions' && (
                <div>
                  <div className="p-3 flex items-center gap-2 border-b border-slate-100 dark:border-white/[0.06]">
                    <button
                      type="button"
                      disabled={botOrders.length === 0}
                      onClick={handleDownloadTransactions}
                      className="px-4 py-1.5 rounded-[4px] border border-slate-300 dark:border-white/20 text-[12px] font-bold text-[#374151] dark:text-slate-200 disabled:opacity-45 cursor-pointer"
                    >
                      Download
                    </button>
                    <button
                      type="button"
                      disabled={botOrders.length === 0}
                      onClick={() => setTxDetailOpen(true)}
                      className="px-4 py-1.5 rounded-[4px] border border-slate-400 dark:border-white/25 text-[12px] font-bold text-[#111319] dark:text-white disabled:opacity-45 cursor-pointer"
                    >
                      View Detail
                    </button>
                  </div>

                  <div className="grid grid-cols-3 px-4 py-2.5 text-[12px] font-bold text-[#374151] dark:text-slate-300 border-b border-slate-100 dark:border-white/[0.06]">
                    <span>Type</span>
                    <span className="text-center">Entry/Exit spot</span>
                    <span className="text-right">Buy price and P/L</span>
                  </div>

                  {telemetry?.running && runState === 'buying' && botOrders.length === 0 && (
                    <div className="px-4 py-3 flex items-center justify-between border-b border-slate-100 dark:border-white/[0.06] animate-pulse">
                      <div className="flex gap-2">
                        <span className="w-5 h-5 rounded bg-slate-200 dark:bg-white/10" />
                        <span className="w-5 h-5 rounded bg-slate-200 dark:bg-white/10" />
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-2">
                          <span className="w-2.5 h-2.5 rounded-full border-2 border-[#FF444F]" />
                          <span className="w-16 h-2.5 rounded bg-slate-200 dark:bg-white/10" />
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="w-2.5 h-2.5 rounded-full border-2 border-slate-400" />
                          <span className="w-16 h-2.5 rounded bg-slate-200 dark:bg-white/10" />
                        </div>
                      </div>
                      <div className="space-y-1.5 flex flex-col items-end">
                        <span className="w-14 h-2.5 rounded bg-slate-200 dark:bg-white/10" />
                        <span className="w-14 h-2.5 rounded bg-slate-200 dark:bg-white/10" />
                      </div>
                    </div>
                  )}

                  <div>
                    {botOrders.slice(0, 40).map((o, idx, arr) => {
                      const live = computeLiveOrderMetrics(o, ticks);
                      const win = live.pnl >= 0;
                      const exitVal = Number(o.exit_price ?? live.currentPrice ?? o.entry_price);
                      const prevOrder = idx > 0 ? arr[idx - 1] : null;
                      let hasRunSeparator = false;
                      if (prevOrder) {
                        const prevRun = getOrderRunKey(prevOrder.notes);
                        const currRun = getOrderRunKey(o.notes);
                        if (prevRun && currRun) {
                          hasRunSeparator = prevRun !== currRun;
                        } else if (Boolean(prevRun) !== Boolean(currRun)) {
                          hasRunSeparator = true;
                        } else {
                          const prevTs = new Date(prevOrder.opened_at).getTime();
                          const currTs = new Date(o.opened_at).getTime();
                          if (Number.isFinite(prevTs) && Number.isFinite(currTs) && Math.abs(prevTs - currTs) > 45000) {
                            hasRunSeparator = true;
                          }
                        }
                      }
                      const origContract = o.original_contract_type || o.contract_type;
                      const isProcessing = o.status === 'OPEN';
                      const actualDigit = String(o.actual_settlement_digit || '').trim();
                      const settleStatus =
                        o.settlement_status ||
                        (isProcessing ? 'OPEN' : win ? 'WON' : 'LOST');
                      return (
                        <React.Fragment key={o.id}>
                          {hasRunSeparator && (
                            <div
                              aria-hidden="true"
                              className="h-[6px] w-full bg-[#e6e8eb] dark:bg-[#0B0E14]"
                            />
                          )}
                          <div
                            onClick={() => setTxDetailOpen(true)}
                            title={`${getContractDisplayLabel(origContract)} · ${settleStatus}${o.quantum_prediction_id ? ` · ${o.quantum_prediction_id}` : ''}`}
                            className="grid grid-cols-3 items-center px-4 py-3 text-[12px] border-b-[5px] border-[#f0f1f2] dark:border-[#0E1015] hover:bg-[#fafafa] dark:hover:bg-white/[0.02] cursor-pointer"
                          >
                            <div className="inline-flex items-center gap-1.5 min-w-0">
                              <TradeTypeCell
                                symbol={o.symbol}
                                contractType={origContract}
                                side={o.side}
                                barrier={o.target_digit || o.barrier}
                                size="sm"
                                iconClassName="w-5 h-5 shrink-0"
                              />
                            </div>

                            {isProcessing ? (
                              <div className="flex flex-col items-center space-y-1.5 animate-pulse">
                                <div className="flex items-center gap-2">
                                  <span className="w-2.5 h-2.5 rounded-full border-2 border-[#FF444F] shrink-0" />
                                  <span className="w-16 h-2.5 rounded bg-slate-200 dark:bg-white/10" />
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="w-2.5 h-2.5 rounded-full border-2 border-slate-400 shrink-0" />
                                  <span className="w-16 h-2.5 rounded bg-slate-200 dark:bg-white/10" />
                                </div>
                              </div>
                            ) : (
                              <div className="flex flex-col items-center font-mono-num tabular-nums space-y-0.5 text-[#525866] dark:text-slate-300">
                                <div className="flex items-center gap-2">
                                  <span className="w-2.5 h-2.5 rounded-full border-2 border-[#e75c68] shrink-0" />
                                  <span>{Number(o.entry_price || 0).toFixed(2)}</span>
                                </div>
                                <div className="flex items-center gap-1.5 text-[#62666b] dark:text-slate-400">
                                  <span className="w-2.5 h-2.5 rounded-full border-2 border-[#a9adb0] shrink-0" />
                                  <span>{exitVal.toFixed(2)}</span>
                                  {/^\d$/.test(actualDigit) && (
                                    <span className="text-[9px] font-bold px-1 rounded bg-slate-100 dark:bg-white/10 text-[#475569] dark:text-slate-300">
                                      D{actualDigit}
                                    </span>
                                  )}
                                </div>
                              </div>
                            )}

                            <div className="text-right font-mono-num tabular-nums space-y-0.5">
                              <p className="text-[#525866] dark:text-slate-300">
                                {Number(o.stake || 0).toFixed(2)} USD
                              </p>
                              {isProcessing ? (
                                <span className="inline-block w-16 h-3 rounded bg-slate-200 dark:bg-white/10 animate-pulse" />
                              ) : (
                                <p className={`font-semibold ${win ? 'text-[#55a99f]' : 'text-[#d66c72]'}`}>
                                  {win ? '+' : ''}
                                  {live.pnl.toFixed(2)} USD
                                </p>
                              )}
                            </div>
                          </div>
                        </React.Fragment>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* JOURNAL TAB (Screenshots 152525, 152731) */}
              {telemetryTab === 'journal' && (
                <div>
                  <div className="p-3 flex items-center justify-between border-b border-slate-100 dark:border-white/[0.06] relative">
                    <button
                      type="button"
                      onClick={handleDownloadJournal}
                      className="px-4 py-1.5 rounded-[4px] border border-slate-300 dark:border-white/20 text-[12px] font-bold text-[#111319] dark:text-white cursor-pointer"
                    >
                      Download
                    </button>

                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setFilterMenuOpen((v) => !v)}
                        className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#111319] dark:text-white cursor-pointer"
                      >
                        Filters <SlidersHorizontal className="w-3.5 h-3.5" />
                      </button>
                      {filterMenuOpen && (
                        <div className="absolute right-0 top-7 z-40 w-36 bg-white dark:bg-[#1E222B] border border-slate-200 dark:border-white/10 rounded-xl shadow-lg py-1 text-xs">
                          {(
                            [
                              { id: 'all', label: 'All entries' },
                              { id: 'bought', label: 'Bought / Stake' },
                              { id: 'profit', label: 'Profit / Loss' },
                              { id: 'error', label: 'Errors only' },
                            ] as const
                          ).map((f) => (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => {
                                setJournalFilter(f.id);
                                setFilterMenuOpen(false);
                              }}
                              className={`w-full px-3 py-2 text-left hover:bg-[#F4F5F7] dark:hover:bg-white/5 cursor-pointer ${
                                journalFilter === f.id ? 'font-bold text-[#FF444F]' : ''
                              }`}
                            >
                              {f.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    {journalEntries.map((entry, idx) => {
                      const stripeBg =
                        idx % 2 === 1 ? 'bg-[#F4F5F7] dark:bg-[#181C25]' : 'bg-white dark:bg-[#151820]';
                      const colonIdx = entry.text.indexOf(':');
                      const prefix = colonIdx > 0 ? entry.text.slice(0, colonIdx + 1) : '';
                      const rest = colonIdx > 0 ? entry.text.slice(colonIdx + 1) : entry.text;
                      const prefixColor =
                        entry.type === 'error'
                          ? 'text-[#FF444F]'
                          : entry.type === 'warning'
                            ? 'text-[#D99B26]'
                            : entry.type === 'session_profit' || entry.type === 'profit'
                              ? 'text-[#2A9D8F]'
                              : entry.type === 'bought' || entry.type === 'stake'
                                ? 'text-[#2563EB] dark:text-[#60A5FA]'
                                : entry.type === 'loss'
                                  ? 'text-[#374151] dark:text-slate-200'
                                  : 'text-[#111319] dark:text-white';

                      const hasTradeIcon =
                        entry.type === 'bought' ||
                        entry.type === 'stake' ||
                        entry.type === 'profit' ||
                        entry.type === 'loss' ||
                        Boolean(entry.contractType);
                      const entrySymbol = entry.symbol || symbol;
                      const entryCt = entry.contractType || contractType;

                      return (
                        <div key={entry.id} className={`px-3.5 py-2.5 ${stripeBg}`}>
                          <div className="flex items-start gap-2.5">
                            {hasTradeIcon && (
                              <div className="inline-flex items-center gap-1.5 shrink-0 pt-0.5">
                                <BotInstrumentIcon symbol={entrySymbol} size="sm" />
                                <BotContractTypeIcon
                                  contractType={entryCt}
                                  side={entry.side}
                                  barrier={entry.barrier}
                                  className="w-4 h-4 shrink-0"
                                />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="text-[12px] leading-snug break-words">
                                {entry.type === 'error' ? (
                                  <span className="text-[#FF444F]">{entry.text}</span>
                                ) : entry.type === 'warning' ? (
                                  <span className="text-[#D99B26] font-medium">{entry.text}</span>
                                ) : entry.type === 'session_profit' ? (
                                  <span className="text-[#2A9D8F] font-medium">{entry.text}</span>
                                ) : entry.type === 'stake' ? (
                                  <span className="text-[#2563EB] dark:text-[#60A5FA]">{entry.text}</span>
                                ) : prefix ? (
                                  <>
                                    <span className={`${prefixColor} font-medium`}>{prefix}</span>
                                    <span
                                      className={
                                        entry.type === 'loss'
                                          ? 'text-[#FF444F] font-medium'
                                          : entry.type === 'profit'
                                            ? 'text-[#2A9D8F] font-medium'
                                            : 'text-[#111319] dark:text-slate-200'
                                      }
                                    >
                                      {rest}
                                    </span>
                                  </>
                                ) : (
                                  <span className="text-[#111319] dark:text-slate-200">{entry.text}</span>
                                )}
                              </p>
                              <p className="text-[10px] text-[#8E95A2] mt-1 font-mono-num">
                                {formatJournalTime(entry.time)}
                              </p>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Pinned 2x3 Session Totals Footer inside Drawer (Screenshots 152613, 152655) */}
            <div className="relative shrink-0 bg-[#f1f2f5] dark:bg-[#181C25] border-t border-slate-200 dark:border-white/[0.08] px-4 py-3.5 grid grid-cols-3 gap-y-3.5 text-center text-[12px]">
              {whatsThisOpen && (
                <div
                  onClick={() => setWhatsThisOpen(false)}
                  className="absolute right-3 bottom-full mb-2 w-64 rounded-lg bg-[#242a33] text-white text-left text-[11px] p-3 shadow-xl z-40"
                >
                  Tracks cumulative bot session stake, payout, closed runs, wins/losses, and net realized profit/loss for the active {accountMode.toUpperCase()} account.
                </div>
              )}
              <div>
                <p className="font-bold text-[#374151] dark:text-slate-300">Total stake</p>
                <p className="font-mono-num mt-1 text-[#555] dark:text-white">
                  {totalStake.toFixed(2)} USD
                </p>
              </div>
              <div>
                <p className="font-bold text-[#374151] dark:text-slate-300">Total payout</p>
                <p className="font-mono-num mt-1 text-[#555] dark:text-white">
                  {totalPayout.toFixed(2)} USD
                </p>
              </div>
              <div>
                <button
                  type="button"
                  onClick={() => setWhatsThisOpen((v) => !v)}
                  className="text-[11px] underline decoration-dotted text-[#777] dark:text-slate-400 cursor-pointer block mx-auto mb-0.5"
                >
                  What&apos;s this?
                </button>
                <p className="font-bold text-[#374151] dark:text-slate-300">No. of runs</p>
                <p className="font-mono-num mt-1 text-[#555] dark:text-white">{totalRuns}</p>
              </div>

              <div>
                <p className="font-bold text-[#374151] dark:text-slate-300">Contracts lost</p>
                <p className="font-mono-num mt-1 text-[#555] dark:text-white">{contractsLost}</p>
              </div>
              <div>
                <p className="font-bold text-[#374151] dark:text-slate-300">Contracts won</p>
                <p className="font-mono-num mt-1 text-[#555] dark:text-white">{contractsWon}</p>
              </div>
              <div>
                <p className="font-bold text-[#374151] dark:text-slate-300">Total profit/loss</p>
                <p
                  className={`font-mono-num font-bold mt-1 ${
                    totalProfitLoss > 0
                      ? 'text-[#55a99f]'
                      : totalProfitLoss < 0
                        ? 'text-[#d66c72]'
                        : 'text-[#111319] dark:text-white'
                  }`}
                >
                  {totalProfitLoss > 0 ? '+' : ''}
                  {totalProfitLoss.toFixed(2)} USD
                </p>
              </div>
            </div>
          </section>
        )}

        {/* TRANSACTIONS DETAILED SUMMARY MODAL VIEW (Screenshot 152706) */}
        {txDetailOpen && (
          <div className="absolute inset-0 z-35 bg-white dark:bg-[#0F1115] flex flex-col">
            <div className="h-12 shrink-0 px-4 border-b border-slate-200 dark:border-white/[0.08] flex items-center justify-between">
              <h3 className="text-[15px] font-bold text-[#111319] dark:text-white">
                Transactions detailed summary
              </h3>
              <button
                type="button"
                onClick={() => setTxDetailOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
                aria-label="Close detailed summary"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5 bg-white dark:bg-[#0F1115]">
              {botOrders.map((o) => {
                const live = computeLiveOrderMetrics(o, ticks);
                const win = live.pnl >= 0;
                const refId = o.deriv_contract_id || `4150${String(o.id).padStart(6, '0')}`;
                const exitVal = Number(o.exit_price ?? live.currentPrice ?? o.entry_price);
                const origContract = o.original_contract_type || o.contract_type;
                const isProcessing = o.status === 'OPEN';
                const targetDigitVal = String(o.target_digit || o.barrier || '').trim();
                const settleDigit = isProcessing ? '' : String(o.actual_settlement_digit || '').trim();
                const settleStatus =
                  o.settlement_status ||
                  (isProcessing ? 'OPEN' : live.pnl > 0 ? 'WON' : 'LOST');
                return (
                  <div
                    key={o.id}
                    className="bg-[#f1f2f4] dark:bg-[#181C25] rounded-[10px] p-4 space-y-3.5 text-[12px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <TradeTypeCell
                        symbol={o.symbol}
                        contractType={origContract}
                        side={o.side}
                        barrier={targetDigitVal || o.barrier}
                        size="md"
                        iconClassName="w-5 h-5 shrink-0"
                      />
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                          isProcessing
                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                            : settleStatus === 'WON'
                              ? 'bg-[#e2f5f2] text-[#2A9D8F] dark:bg-[#2A9D8F]/20'
                              : 'bg-[#f9dfe4] text-[#d66c72] dark:bg-[#FF444F]/20'
                        }`}
                      >
                        {isProcessing ? 'Contract bought' : settleStatus}
                      </span>
                    </div>
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="font-bold text-[#111319] dark:text-white text-[12px]">Ref. / Deriv Contract ID</p>
                        <p className="font-mono-num text-[#676b70] dark:text-slate-300 mt-1 text-[13px]">{refId}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-[#111319] dark:text-white text-[12px]">Contract</p>
                        <p className="font-mono-num font-bold text-[#111319] dark:text-white mt-1 text-[13px]">
                          {getContractDisplayLabel(origContract)}
                          {targetDigitVal ? ` (${targetDigitVal})` : ''}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="font-bold text-[#111319] dark:text-white text-[12px]">Prediction ID</p>
                        <p className="font-mono-num text-[#676b70] dark:text-slate-300 mt-1 text-[12px] break-all">
                          {o.quantum_prediction_id || '—'}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-[#111319] dark:text-white text-[12px]">Settlement Digit</p>
                        {isProcessing ? (
                          <span className="mt-1.5 inline-block w-10 h-3.5 rounded bg-slate-300 dark:bg-white/10 animate-pulse" />
                        ) : (
                          <p className="font-mono-num font-bold text-[#111319] dark:text-white mt-1 text-[13px]">
                            {settleDigit || '—'}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="font-bold text-[#111319] dark:text-white text-[12px]">Account Mode</p>
                        <p className="font-mono-num text-[#676b70] dark:text-slate-300 mt-1 text-[13px] uppercase">
                          {o.account_mode || 'demo'}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-[#111319] dark:text-white text-[12px]">Timestamp</p>
                        <p className="text-[#676b70] dark:text-slate-300 mt-1 font-mono-num text-[13px]">
                          {formatGmtStamp(o.opened_at)}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="font-bold text-[#111319] dark:text-white text-[12px]">Entry Spot</p>
                        {isProcessing ? (
                          <span className="mt-1.5 inline-block w-16 h-3.5 rounded bg-slate-300 dark:bg-white/10 animate-pulse" />
                        ) : (
                          <p className="font-mono-num text-[#676b70] dark:text-slate-300 mt-1 text-[13px]">
                            {Number(o.entry_price || 0).toFixed(2)}
                          </p>
                        )}
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-[#111319] dark:text-white text-[12px]">Exit Spot</p>
                        {isProcessing ? (
                          <span className="mt-1.5 inline-block w-16 h-3.5 rounded bg-slate-300 dark:bg-white/10 animate-pulse" />
                        ) : (
                          <p className="font-mono-num text-[#676b70] dark:text-slate-300 mt-1 text-[13px]">
                            {exitVal.toFixed(2)}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="font-bold text-[#111319] dark:text-white text-[12px]">Buy Price</p>
                        <p className="font-mono-num text-[#676b70] dark:text-slate-300 mt-1 text-[13px]">
                          {Number(o.stake || 0).toFixed(2)} USD
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-[#111319] dark:text-white text-[12px]">Profit / Loss</p>
                        {isProcessing ? (
                          <span className="mt-1.5 inline-block w-20 h-3.5 rounded bg-slate-300 dark:bg-white/10 animate-pulse" />
                        ) : (
                          <p className={`font-mono-num font-bold mt-1 text-[13px] ${win ? 'text-[#55a99f]' : 'text-[#d66c72]'}`}>
                            {win ? '+' : ''}
                            {live.pnl.toFixed(2)} USD
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="shrink-0 bg-[#f1f2f5] dark:bg-[#151820] border-t border-slate-200 dark:border-white/[0.08] px-4 py-3 grid grid-cols-3 text-center text-[12px]">
              <div>
                <p className="font-bold text-[#374151] dark:text-slate-300">Total stake</p>
                <p className="font-mono-num mt-0.5 text-[#555] dark:text-white">{totalStake.toFixed(2)} USD</p>
              </div>
              <div>
                <p className="font-bold text-[#374151] dark:text-slate-300">Total payout</p>
                <p className="font-mono-num mt-0.5 text-[#555] dark:text-white">{totalPayout.toFixed(2)} USD</p>
              </div>
              <div>
                <p className="text-[10px] underline decoration-dotted text-[#777] dark:text-slate-400">
                  What&apos;s this?
                </p>
                <p className="font-bold text-[#374151] dark:text-slate-300">No. of runs</p>
                <p className="font-mono-num mt-0.5 text-[#555] dark:text-white">{totalRuns}</p>
              </div>
            </div>
          </div>
        )}

        {/* LOAD STRATEGY SHEET / MODAL (Screenshots 152508 & 152544) */}
        {loadModalOpen && (
          <div className="absolute inset-0 z-35 bg-white dark:bg-[#151820] flex flex-col">
            <div className="h-12 shrink-0 px-4 border-b border-slate-200 dark:border-white/[0.08] flex items-center justify-between">
              <h3 className="text-[15px] font-bold text-[#111319] dark:text-white">Load strategy</h3>
              <button
                type="button"
                onClick={() => {
                  setPendingXmlImport(null);
                  setLoadModalOpen(false);
                }}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
                aria-label="Close Load Strategy"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 border-b border-slate-200 dark:border-white/[0.08] text-[13px] shrink-0">
              <button
                type="button"
                onClick={() => setLoadModalTab('local')}
                className={`py-2.5 border-b-2 cursor-pointer ${
                  loadModalTab === 'local'
                    ? 'border-[#FF444F] font-bold text-[#111319] dark:text-white'
                    : 'border-transparent text-[#6B7280]'
                }`}
              >
                Local
              </button>
              <button
                type="button"
                onClick={() => setLoadModalTab('drive')}
                className={`py-2.5 border-b-2 cursor-pointer ${
                  loadModalTab === 'drive'
                    ? 'border-[#FF444F] font-bold text-[#111319] dark:text-white'
                    : 'border-transparent text-[#6B7280]'
                }`}
              >
                Google Drive
              </button>
            </div>

            <input ref={fileRef} type="file" accept=".xml,text/xml,application/xml" onChange={handleImportXmlFile} className="hidden" />

            <div className="flex-1 overflow-y-auto p-3.5 flex flex-col gap-3">
              {/* Warm amber notice matching official Deriv Bot */}
              <div className="rounded-md bg-[#FFF9E6] dark:bg-amber-500/10 border border-[#FDE68A] dark:border-amber-500/30 px-3 py-2.5 flex items-start gap-2.5 text-[12px] text-[#374151] dark:text-amber-100">
                <Info className="w-4 h-4 text-[#D99B26] shrink-0 mt-0.5" />
                <span>Importing XML files from Binary Bot and other third-party platforms may take longer.</span>
              </div>

              {xmlImportError && (
                <div className="rounded-md bg-[#FF444F]/10 border border-[#FF444F]/35 px-3 py-2.5 text-[12px] text-[#FF444F] font-semibold">
                  {xmlImportError}
                </div>
              )}

              {loadModalTab === 'local' ? (
                pendingXmlImport ? (
                  <div className="flex-1 flex flex-col justify-between gap-3 min-h-0">
                    <div className="flex-1 flex flex-col min-h-0 gap-1.5">
                      <span className="text-[13px] font-medium text-[#111319] dark:text-slate-200">Preview</span>
                      <div className="relative flex-1 min-h-[340px] border border-slate-200 dark:border-white/15 rounded-[4px] overflow-hidden bg-white dark:bg-[#0B0E14] flex flex-col">
                        <button
                          type="button"
                          aria-label="Clear preview"
                          onClick={() => {
                            setPendingXmlImport(null);
                            setXmlImportError(null);
                          }}
                          className="absolute top-2.5 right-2.5 z-20 w-7 h-7 rounded-full bg-white/90 dark:bg-[#181C25]/90 flex items-center justify-center text-[#111319] dark:text-white hover:bg-slate-100 cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>

                        <BotBlocklyCanvas
                          state={{
                            ...xmlState,
                            importedGroups: [],
                            customBlocks: [],
                            blockPositions: {},
                            hasSellConditions: true,
                            sellHasMarketAction: false,
                            hasNotifyBlocks: false,
                            beforeHasIf: false,
                            hasRestartRules: false,
                            sellByCountdown: false,
                            ...(pendingXmlImport.parsedState || {}),
                          }}
                          onChange={() => {}}
                          instruments={instruments}
                          canvasZoom={previewZoom}
                          onOpenQuickStrategy={() => {}}
                          previewOnly
                        />

                        <div className="absolute right-3 bottom-3 z-20 bg-white dark:bg-[#151820] border border-slate-200 dark:border-white/15 rounded-full shadow-md flex flex-col items-center py-1 px-1">
                          <button
                            type="button"
                            aria-label="Zoom in preview"
                            onClick={() => setPreviewZoom((z) => Math.min(110, z + 10))}
                            className="w-7 h-7 flex items-center justify-center text-[#374151] dark:text-slate-200 hover:text-[#111319] cursor-pointer"
                          >
                            +
                          </button>
                          <button
                            type="button"
                            aria-label="Zoom out preview"
                            onClick={() => setPreviewZoom((z) => Math.max(35, z - 10))}
                            className="w-7 h-7 flex items-center justify-center text-[#374151] dark:text-slate-200 hover:text-[#111319] cursor-pointer"
                          >
                            −
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-3 pt-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setPendingXmlImport(null);
                          setXmlImportError(null);
                        }}
                        className="px-6 py-2.5 rounded-[4px] border border-[#111319] dark:border-white/30 text-[13px] font-bold cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={confirmOpenPendingXml}
                        className="px-7 py-2.5 rounded-[4px] bg-[#FF444F] hover:bg-[#E63946] text-white text-[13px] font-bold cursor-pointer"
                      >
                        Open
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex-1 border-2 border-dashed border-slate-300 dark:border-white/15 rounded-lg flex flex-col items-center justify-center p-6 gap-5">
                    <svg viewBox="0 0 48 64" className="w-12 h-16" aria-hidden="true">
                      <rect x="6" y="4" width="36" height="56" rx="6" fill="#0F4C6C" stroke="#7BB3B8" strokeWidth="2.5" />
                      <circle cx="24" cy="52" r="2.6" fill="#E2E8F0" />
                    </svg>
                    <button
                      type="button"
                      disabled={validatingXml}
                      onClick={() => fileRef.current?.click()}
                      className="px-5 py-2.5 rounded-[4px] bg-[#FF444F] hover:bg-[#E63946] text-white text-[13px] font-bold cursor-pointer disabled:opacity-50"
                    >
                      {validatingXml ? 'Loading XML...' : 'Select an XML file from your device'}
                    </button>
                  </div>
                )
              ) : (
                <div className="flex-1 border-2 border-dashed border-slate-300 dark:border-white/15 rounded-lg flex flex-col items-center justify-center p-6 text-center gap-4">
                  <p className="text-[13px] text-[#525866] dark:text-slate-300 max-w-xs">
                    Select a saved XML strategy from your device storage.
                  </p>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="px-4 py-2 rounded-[4px] bg-[#FF444F] text-white text-xs font-bold cursor-pointer"
                  >
                    Select XML from your device
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 3. DRAWER HANDLE + STICKY RUN / STOP PROGRESS BAR (Screenshots 152359, 152544, 152613, 152655) */}
      <div className="shrink-0 bg-white dark:bg-[#151820] border-t border-slate-200 dark:border-white/[0.08] z-30">
        {botView !== 'dashboard' && !telemetryOpen && (
          <button
            type="button"
            onClick={() => setTelemetryOpen(true)}
            aria-label="Open bot run summary"
            className="w-full h-7 flex items-center justify-center border-b border-slate-100 dark:border-white/[0.06] text-[#374151] dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-white/5 cursor-pointer"
          >
            <ChevronUp className="w-4 h-4" />
          </button>
        )}

        <div className="px-3.5 py-2 flex items-center gap-0">
          {!telemetry?.running ? (
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleRunBot()}
              className="px-4 h-[44px] rounded-l-[5px] rounded-r-none bg-[#4bb5ad] hover:bg-[#3fa39b] text-white font-bold text-[14px] flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              {submitting ? 'Starting' : 'Run'}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStopBot}
              className="px-4 h-[44px] rounded-l-[5px] rounded-r-none bg-[#ed4b5b] hover:bg-[#dc3c4c] text-white font-bold text-[14px] flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop
            </button>
          )}

          {/* Seamless Joined Status & Progress Bar matching Screenshots 152655 & 152836 */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => botView !== 'dashboard' && setTelemetryOpen((v) => !v)}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && botView !== 'dashboard') {
                setTelemetryOpen((v) => !v);
              }
            }}
            className={`relative flex-1 h-[44px] rounded-r-[5px] rounded-l-none border border-l-0 px-3 flex flex-col justify-center cursor-pointer overflow-hidden ${
              showOutcomePill && runState === 'won'
                ? 'bg-gradient-to-r from-[#2A9D8F]/5 via-[#2A9D8F]/12 to-[#2A9D8F]/5 border-[#2A9D8F]/30'
                : showOutcomePill && runState === 'lost'
                  ? 'bg-gradient-to-r from-[#FF444F]/5 via-[#FF444F]/12 to-[#FF444F]/5 border-[#FF444F]/30'
                  : 'bg-white dark:bg-[#111319] border-[#d4d6d8] dark:border-white/[0.12]'
            }`}
          >
            <div className="flex items-center justify-center gap-2 text-[13px] font-bold">
              {showOutcomePill && runState === 'won' ? (
                <>
                  <span className="text-[#2A9D8F]">Won</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDismissedOutcomeKey(outcomeKey);
                    }}
                    aria-label="Dismiss won status"
                    className="w-4 h-4 rounded-full border border-[#111319] dark:border-slate-300 text-[#111319] dark:text-slate-200 flex items-center justify-center hover:bg-black/5 cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" strokeWidth={2.5} />
                  </button>
                </>
              ) : showOutcomePill && runState === 'lost' ? (
                <>
                  <span className="text-[#FF444F]">Lost</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDismissedOutcomeKey(outcomeKey);
                    }}
                    aria-label="Dismiss lost status"
                    className="w-4 h-4 rounded-full border border-[#111319] dark:border-slate-300 text-[#111319] dark:text-slate-200 flex items-center justify-center hover:bg-black/5 cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" strokeWidth={2.5} />
                  </button>
                </>
              ) : telemetry?.running && runState === 'won' ? (
                <span className="text-[#2A9D8F] text-[12.5px]">Won</span>
              ) : telemetry?.running && runState === 'lost' ? (
                <span className="text-[#FF444F] text-[12.5px]">Lost</span>
              ) : runState === 'bought' ? (
                <span className="text-[#111319] dark:text-white text-[12.5px]">Contract bought</span>
              ) : runState === 'buying' ? (
                <span className="text-[#111319] dark:text-white text-[12.5px]">Buying contract</span>
              ) : (
                <span className="text-[#33363a] dark:text-slate-300 text-[12.5px]">Bot is not running</span>
              )}
            </div>

            {/* Progress track + endpoint circles */}
            <div className="relative w-full h-[4px] bg-[#d6d8d9] dark:bg-white/10 rounded-full mt-1.5">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  runState === 'bought'
                    ? 'bg-[#80aaa8] w-1/2'
                    : (showOutcomePill || telemetry?.running) && runState === 'won'
                      ? 'bg-[#4bb5ad] w-full'
                      : runState === 'buying'
                        ? 'bg-[#80aaa8] w-1/4'
                        : (showOutcomePill || telemetry?.running) && runState === 'lost'
                          ? 'bg-[#ed4b5b] w-full'
                          : 'w-0'
                }`}
              />
              <span
                className={`absolute left-0 top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full ${
                  telemetry?.running ? 'bg-[#ed4b5b]/45' : 'bg-[#9ca3af]/60'
                }`}
              />
              <span
                className={`absolute left-1/2 -translate-x-1/2 top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full ${
                  runState === 'bought'
                    ? 'bg-[#ed4b5b]/45'
                    : (showOutcomePill || telemetry?.running) && runState === 'won'
                      ? 'bg-[#4bb5ad]/60'
                      : 'bg-transparent'
                }`}
              />
              <span
                className={`absolute right-0 top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full ${
                  telemetry?.running || (showOutcomePill && runState === 'won')
                    ? 'bg-[#80aaa8]/60'
                    : 'bg-[#9ca3af]/60'
                }`}
              />
            </div>
          </div>
        </div>

        {/* 4. DERIV BOT BOTTOM 5-TAB BAR (Home | Dashboard | Bot builder | Chart | Menu) */}
        <nav className="grid grid-cols-5 h-[56px] border-t border-slate-200/80 dark:border-white/[0.08] bg-white dark:bg-[#151820] pb-safe">
          <button
            type="button"
            onClick={() => setActiveTab('options')}
            className="flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-[#525866] dark:text-[#9BA3B0] cursor-pointer"
          >
            <Home className="w-[18px] h-[18px]" />
            <span>Home</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTelemetryOpen(false);
              setBotView('dashboard');
            }}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
              botView === 'dashboard' ? 'text-[#FF444F]' : 'text-[#525866] dark:text-[#9BA3B0]'
            }`}
          >
            <LayoutGrid className="w-[18px] h-[18px]" />
            <span>Dashboard</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTelemetryOpen(false);
              setBotView('builder');
            }}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
              botView === 'builder' ? 'text-[#FF444F]' : 'text-[#525866] dark:text-[#9BA3B0]'
            }`}
          >
            <Sparkles className="w-[18px] h-[18px]" />
            <span>Bot builder</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTelemetryOpen(false);
              setBotView('chart');
            }}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
              botView === 'chart' ? 'text-[#FF444F]' : 'text-[#525866] dark:text-[#9BA3B0]'
            }`}
          >
            <LineChart className="w-[18px] h-[18px]" />
            <span>Chart</span>
          </button>

          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
              menuOpen ? 'text-[#FF444F]' : 'text-[#525866] dark:text-[#9BA3B0]'
            }`}
          >
            <MenuIcon className="w-[18px] h-[18px]" />
            <span>Menu</span>
          </button>
        </nav>
      </div>

      {/* ACCOUNT SWITCHER BOTTOM SHEET (Screenshot 152404) */}
      {accountSheetOpen && (
        <div
          onClick={() => setAccountSheetOpen(false)}
          className="fixed inset-0 z-50 bg-black/45 flex items-end justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-white dark:bg-[#181C25] rounded-t-[20px] p-4 pb-7 space-y-2.5 shadow-2xl"
          >
            <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-white/20 mx-auto mb-2" />
            {(
              [
                {
                  mode: 'demo' as const,
                  label: 'Demo account',
                  labelColor: 'text-[#E5A93B]',
                  bal: getCanonicalBalances(user, accounts, 'demo', null).optionsBal,
                },
                {
                  mode: 'real' as const,
                  label: 'Real account',
                  labelColor: 'text-[#2A9D8F]',
                  bal: getCanonicalBalances(user, accounts, 'real', activeConnectedAccount).optionsBal,
                },
              ] as const
            ).map((opt) => {
              const selected = accountMode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => handleSwitchAccount(opt.mode)}
                  className={`w-full px-4 py-3.5 rounded-xl flex items-center justify-between text-left cursor-pointer ${
                    selected ? 'bg-[#F4F5F7] dark:bg-white/10' : 'hover:bg-[#F8F9FA] dark:hover:bg-white/5'
                  }`}
                >
                  <div>
                    <p className={`text-[13px] font-medium ${opt.labelColor}`}>{opt.label}</p>
                    <p className="font-mono-num text-[15px] font-bold text-[#111319] dark:text-white mt-0.5">
                      {hideBalances
                        ? '*****'
                        : `${opt.bal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`}
                    </p>
                  </div>
                  {selected && <Check className="w-4 h-4 text-[#00A878]" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* FULLSCREEN MENU OVERLAY (Screenshot 152813) */}
      {menuOpen && (
        <div className="fixed inset-0 z-[80] bg-white dark:bg-[#0F1115] flex flex-col">
          <div className="px-4 pt-4 pb-2 flex items-center justify-end">
            <button
              type="button"
              onClick={() => setMenuOpen(false)}
              className="w-8 h-8 rounded-full bg-[#F4F5F7] dark:bg-white/10 flex items-center justify-center cursor-pointer"
              aria-label="Close menu"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-2 space-y-6 text-[14px]">
            <div>
              <h3 className="font-bold text-[15px] text-[#111319] dark:text-white mb-2">Guide</h3>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setActiveTab('learning-hub');
                }}
                className="w-full py-3.5 flex items-center justify-between border-b border-slate-100 dark:border-white/[0.06] cursor-pointer"
              >
                <span className="inline-flex items-center gap-3 text-[#374151] dark:text-slate-200">
                  <BookOpen className="w-4 h-4" /> Tutorials
                </span>
                <ChevronRight className="w-4 h-4 text-[#8E95A2]" />
              </button>
            </div>

            <div>
              <h3 className="font-bold text-[15px] text-[#111319] dark:text-white mb-2">Reports</h3>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setActiveTab('portfolio');
                }}
                className="w-full py-3.5 flex items-center justify-between border-b border-slate-100 dark:border-white/[0.06] cursor-pointer"
              >
                <span className="inline-flex items-center gap-3 text-[#374151] dark:text-slate-200">
                  <Clock className="w-4 h-4" /> Open positions
                </span>
                <ChevronRight className="w-4 h-4 text-[#8E95A2]" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setActiveTab('reports');
                }}
                className="w-full py-3.5 flex items-center justify-between border-b border-slate-100 dark:border-white/[0.06] cursor-pointer"
              >
                <span className="inline-flex items-center gap-3 text-[#374151] dark:text-slate-200">
                  <FileText className="w-4 h-4" /> Trade table
                </span>
                <ChevronRight className="w-4 h-4 text-[#8E95A2]" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setActiveTab('reports');
                }}
                className="w-full py-3.5 flex items-center justify-between border-b border-slate-100 dark:border-white/[0.06] cursor-pointer"
              >
                <span className="inline-flex items-center gap-3 text-[#374151] dark:text-slate-200">
                  <FileText className="w-4 h-4" /> Statement
                </span>
                <ChevronRight className="w-4 h-4 text-[#8E95A2]" />
              </button>
            </div>

            <div>
              <h3 className="font-bold text-[15px] text-[#111319] dark:text-white mb-2">Settings</h3>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setActiveTab('profile');
                }}
                className="w-full py-3.5 flex items-center justify-between border-b border-slate-100 dark:border-white/[0.06] cursor-pointer"
              >
                <span className="inline-flex items-center gap-3 text-[#374151] dark:text-slate-200">
                  <Globe className="w-4 h-4" /> Language
                </span>
                <ChevronRight className="w-4 h-4 text-[#8E95A2]" />
              </button>

              <div className="w-full py-3.5 flex items-center justify-between border-b border-slate-100 dark:border-white/[0.06]">
                <span className="inline-flex items-center gap-3 text-[#374151] dark:text-slate-200">
                  <Moon className="w-4 h-4" /> Dark theme
                </span>
                <button
                  type="button"
                  onClick={toggleTheme}
                  aria-label="Toggle dark theme"
                  className={`w-11 h-6 rounded-full p-0.5 transition-colors flex items-center cursor-pointer ${
                    theme === 'dark' ? 'bg-[#00A878] justify-end' : 'bg-slate-300 justify-start'
                  }`}
                >
                  <span className="w-5 h-5 rounded-full bg-white shadow-xs" />
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                logout();
              }}
              className="py-3 inline-flex items-center gap-3 text-[#FF444F] font-medium cursor-pointer"
            >
              <LogOut className="w-4 h-4" /> Log out
            </button>
          </div>

          <div className="shrink-0 h-11 px-4 border-t border-slate-200 dark:border-white/[0.08] flex items-center justify-center gap-2 text-[12px] text-[#525866] dark:text-slate-400 font-mono-num">
            <span>{utcNow}</span>
            <span className="w-2.5 h-2.5 rounded-full bg-[#2A9D8F]" />
          </div>
        </div>
      )}

      {/* EXACT 2-STEP QUICK STRATEGY VIEW (Matches Screenshots 210110, 210125, 210129) */}
      {qsOpen && (
        <div className="absolute top-[54px] bottom-[56px] inset-x-0 z-45 bg-white dark:bg-[#151820] flex flex-col">
          <div className="px-4 py-3.5 flex items-center justify-between border-b border-slate-100 dark:border-white/[0.06] shrink-0">
            <h3 className="text-[15px] font-bold text-[#111319] dark:text-white">
              Step {qsStep}/2: {qsStep === 1 ? 'Choose your strategy' : qsSelected.name}
            </h3>
            <button
              type="button"
              onClick={() => setQsOpen(false)}
              aria-label="Close Quick Strategy"
              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer text-[#374151] dark:text-slate-300"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="h-[3px] bg-slate-200 dark:bg-[#111319] w-full shrink-0">
            <div className={`h-full bg-[#FF444F] transition-all ${qsStep === 1 ? 'w-1/2' : 'w-full'}`} />
          </div>

          {qsStep === 1 ? (
            <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4">
              {/* Search + Video Guide Box (Matches 210110) */}
              <div className="flex items-center gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[#6B7280] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={qsSearch}
                    onChange={(e) => setQsSearch(e.target.value)}
                    placeholder="Search"
                    className="w-full pl-9 pr-3 py-2 rounded-[4px] bg-[#F2F3F5] dark:bg-[#111319] text-[13px] text-[#111319] dark:text-white placeholder:text-[#8E95A2] outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setQsOpen(false);
                    setActiveTab('learning-hub');
                  }}
                  title="Strategy video guide"
                  className="w-9 h-9 rounded-[4px] border border-slate-200 dark:border-white/15 flex items-center justify-center hover:bg-slate-50 dark:hover:bg-white/5 cursor-pointer shrink-0"
                >
                  <svg viewBox="0 0 24 24" className="w-4 h-4 text-[#111319] dark:text-slate-200" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <rect x="3" y="4" width="18" height="14" rx="2" />
                    <polygon points="10,8 16,11 10,14" fill="currentColor" stroke="none" />
                    <path d="M8 21h8" strokeLinecap="round" />
                  </svg>
                </button>
              </div>

              {/* Filter Chips: All | Accumulators | Options */}
              <div className="flex items-center gap-2">
                {(['All', 'Accumulators', 'Options'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setQsFilter(cat)}
                    className={`px-3.5 py-1 rounded-full text-[12px] font-medium border cursor-pointer transition-colors ${
                      qsFilter === cat
                        ? 'bg-[#111319] text-white border-[#111319] dark:bg-white dark:text-[#111319]'
                        : 'bg-white dark:bg-transparent border-slate-200 dark:border-white/15 text-[#374151] dark:text-slate-300'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              {/* Grouped Strategy Rows matching Screenshots 210110 & 210125 */}
              <div className="space-y-4 pb-6">
                {(['Accumulators', 'Options'] as const).map((groupName) => {
                  const groupItems = filteredQuickStrategies.filter((s) => s.category === groupName);
                  if (groupItems.length === 0) return null;
                  return (
                    <div key={groupName}>
                      <h4 className="text-[13px] font-bold text-[#111319] dark:text-white mb-1">
                        {groupName}
                      </h4>
                      <div className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {groupItems.map((strat) => (
                          <button
                            key={strat.key}
                            type="button"
                            onClick={() => {
                              setQsSelected(strat);
                              setQsStep2Factor(strat.defaultFactor);
                              if (strat.contractType === 'ACCU') setQsStep2Growth(0.02);
                              setQsStep(2);
                            }}
                            className="w-full py-3.5 flex items-center justify-between text-left hover:bg-[#F8F9FA] dark:hover:bg-white/[0.03] cursor-pointer"
                          >
                            <span className="text-[13.5px] font-normal text-[#1F2329] dark:text-slate-100">
                              {strat.name}
                            </span>
                            <ChevronRight className="w-4 h-4 text-[#6B7280] shrink-0" />
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              <p className="text-[12.5px] text-[#525866] dark:text-slate-300 leading-relaxed">
                {qsSelected.desc}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#525866] dark:text-slate-400 mb-1">
                    Underlying Market
                  </label>
                  <select
                    value={qsStep2Symbol}
                    onChange={(e) => setQsStep2Symbol(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-[4px] bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 font-semibold outline-none"
                  >
                    {instruments.slice(0, 24).map((inst) => (
                      <option key={inst.symbol} value={inst.symbol}>
                        {inst.display_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#525866] dark:text-slate-400 mb-1">
                    Initial Stake (USD)
                  </label>
                  <input
                    type="number"
                    min="0.35"
                    step="0.5"
                    value={qsStep2Stake}
                    onChange={(e) => setQsStep2Stake(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-[4px] bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 font-mono-num font-bold outline-none"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#525866] dark:text-slate-400 mb-1">
                    Factor / Multiplier
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="0.1"
                    value={qsStep2Factor}
                    onChange={(e) => setQsStep2Factor(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-[4px] bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 font-mono-num font-bold outline-none"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#525866] dark:text-slate-400 mb-1">
                    Take Profit / Stop Loss ($)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      min="1"
                      value={qsStep2TP}
                      onChange={(e) => setQsStep2TP(e.target.value)}
                      className="w-1/2 px-2.5 py-2.5 rounded-[4px] bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 font-mono-num font-bold text-[#2A9D8F] outline-none"
                    />
                    <input
                      type="number"
                      min="1"
                      value={qsStep2SL}
                      onChange={(e) => setQsStep2SL(e.target.value)}
                      className="w-1/2 px-2.5 py-2.5 rounded-[4px] bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 font-mono-num font-bold text-[#FF444F] outline-none"
                    />
                  </div>
                </div>
              </div>

              {qsSelected.category === 'Accumulators' && (
                <div>
                  <label className="block font-semibold text-[#525866] dark:text-slate-400 mb-1.5">
                    Accumulator Growth Rate
                  </label>
                  <div className="grid grid-cols-5 gap-1.5">
                    {[0.01, 0.02, 0.03, 0.04, 0.05].map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setQsStep2Growth(r)}
                        className={`py-2 rounded-[4px] font-mono-num font-bold cursor-pointer ${
                          qsStep2Growth === r
                            ? 'bg-[#FF444F] text-white'
                            : 'bg-[#F4F5F7] dark:bg-[#111319] text-[#111319] dark:text-slate-200'
                        }`}
                      >
                        {(r * 100).toFixed(0)}%
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => setQsStep(1)}
                  className="px-4 py-2.5 rounded-[4px] border border-slate-200 dark:border-white/15 font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Back
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => applyQuickStrategy(false)}
                    className="px-4 py-2.5 rounded-[4px] border border-slate-300 dark:border-white/20 font-bold cursor-pointer"
                  >
                    Load
                  </button>
                  <button
                    type="button"
                    onClick={() => applyQuickStrategy(true)}
                    className="px-5 py-2.5 rounded-[4px] bg-[#FF444F] hover:bg-[#E63946] text-white font-bold cursor-pointer"
                  >
                    Run
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* RESET CONFIRMATION MODAL (Matches official Deriv Bot Reset dialog) */}
      {resetConfirmOpen && (
        <div
          onClick={() => setResetConfirmOpen(false)}
          className="fixed inset-0 z-[90] bg-black/50 flex items-center justify-center p-5"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[340px] bg-white dark:bg-[#181C25] rounded-[8px] p-6 shadow-2xl border border-slate-200 dark:border-white/10"
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[16px] font-bold text-[#111319] dark:text-white">Are you sure?</h3>
              <button
                type="button"
                aria-label="Close reset confirmation"
                onClick={() => setResetConfirmOpen(false)}
                className="p-1 text-[#525866] dark:text-slate-400 hover:text-[#111319] dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[13.5px] text-[#374151] dark:text-slate-300 mb-6">
              Any unsaved changes will be lost.
            </p>
            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setResetConfirmOpen(false)}
                className="px-4 py-2 rounded-[4px] border border-[#111319] dark:border-white/30 text-[13px] font-bold text-[#111319] dark:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmResetWorkspace}
                className="px-5 py-2 rounded-[4px] bg-[#FF444F] hover:bg-[#E63946] text-white text-[13px] font-bold cursor-pointer"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}

      {/* OFFICIAL DARK PILL IMPORT / RESET TOAST */}
      {importToast && (
        <div className="fixed bottom-[120px] left-1/2 -translate-x-1/2 z-[95] bg-[#1F242D] text-white px-4 py-2.5 rounded-[6px] shadow-xl flex items-center gap-3 text-[13px] font-medium whitespace-nowrap">
          <span>{importToast}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setImportToast(null)}
            className="text-white/75 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* IN-APP DEPOSIT CASHIER SHEET */}
      <DepositSheet open={depositOpen} onClose={() => setDepositOpen(false)} />
    </div>
  );
};
