import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { ArrowUpDown, TrendingUp, History, Smartphone, Monitor } from 'lucide-react';
import { terminalFetch, getTerminalWsUrl } from './api';
import type {
  IndicatorConfig,
  TerminalAccount,
  TerminalBroker,
  TerminalCandle,
  TerminalInstrument,
  TerminalMetrics,
  TerminalOrder,
  TerminalPosition,
  TerminalPreferences,
  TerminalQuote,
  TerminalServer,
  TerminalView,
} from './types';
import type { Mt5OrderType } from './utils/mt5Math';
import { BrokerLoginScreen } from './components/BrokerLoginScreen';
import { AccountManagementScreen } from './components/AccountManagementScreen';
import { QuotesScreen } from './components/QuotesScreen';
import { ChartsScreen } from './components/ChartsScreen';
import { TradeScreen } from './components/TradeScreen';
import { HistoryScreen } from './components/HistoryScreen';
import { NewOrderModal } from './components/NewOrderModal';
import { NavigationDrawer } from './components/NavigationDrawer';
import { UtilityScreen } from './components/UtilityScreens';

const CandlesticksIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className}>
    <line x1="7" y1="3" x2="7" y2="7" />
    <rect x="5" y="7" width="4" height="9" rx="0.6" />
    <line x1="7" y1="16" x2="7" y2="21" />
    <line x1="17" y1="5" x2="17" y2="10" />
    <rect x="15" y="10" width="4" height="7" rx="0.6" />
    <line x1="17" y1="17" x2="17" y2="21" />
  </svg>
);

const MessagesBubbleIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
    <path d="M5 4h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" />
    <path d="M9 17h7l4 3v-3h1a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1h-1" />
  </svg>
);

const VOLATILITY_DEFAULT_WATCHLIST = [
  'Volatility 10 Index',
  'Volatility 25 Index',
  'Volatility 50 Index',
  'Volatility 75 Index',
  'Volatility 100 Index',
  'Volatility 10 (1s) Index',
  'Volatility 15 (1s) Index',
  'Volatility 25 (1s) Index',
  'Volatility 30 (1s) Index',
  'Volatility 50 (1s) Index',
  'Volatility 75 (1s) Index',
  'Volatility 90 (1s) Index',
  'Volatility 100 (1s) Index',
  'Volatility 150 (1s) Index',
  'Volatility 200 (1s) Index',
  'Volatility 250 (1s) Index',
  'Volatility 300 (1s) Index',
];

function isVolatilitySymbol(symbol: string): boolean {
  return /^Volatility\s/i.test(String(symbol || '').trim());
}

function normalizeVolatilityWatchlist(list: unknown): string[] {
  if (!Array.isArray(list)) return VOLATILITY_DEFAULT_WATCHLIST;
  const filtered = list.map((s) => String(s || '').trim()).filter((s) => s && isVolatilitySymbol(s));
  return filtered.length > 0 ? filtered : VOLATILITY_DEFAULT_WATCHLIST;
}

const CONSENT_STORAGE_PREFIX = 'deriv_terminal_oct_consent_v1_';
function readLocalConsent(userId?: number | null): string | null {
  if (typeof window === 'undefined' || !userId) return null;
  try {
    return window.localStorage.getItem(`${CONSENT_STORAGE_PREFIX}${userId}`);
  } catch {
    return null;
  }
}
function writeLocalConsent(userId?: number | null, iso?: string | null): void {
  if (typeof window === 'undefined' || !userId || !iso) return;
  try {
    window.localStorage.setItem(`${CONSENT_STORAGE_PREFIX}${userId}`, iso);
  } catch {
    // ignore storage quota errors
  }
}

const EMPTY_METRICS: TerminalMetrics = {
  balance: 0,
  credit: 0,
  floatingPnl: 0,
  equity: 0,
  margin: 0,
  freeMargin: 0,
  marginLevelPct: 0,
};

const DEFAULT_PREFS: TerminalPreferences = {
  watchlist: VOLATILITY_DEFAULT_WATCHLIST,
  defaultLot: 0.01,
  quoteMode: 'advanced',
  timeframe: 'M5',
  indicators: [],
  consentAcceptedAt: null,
};

export const TerminalApp: React.FC = () => {
  const [booting, setBooting] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [view, setView] = useState<TerminalView>('quotes');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [phonePreview, setPhonePreview] = useState(false);

  const [brokers, setBrokers] = useState<TerminalBroker[]>([]);
  const [servers, setServers] = useState<TerminalServer[]>([]);
  const [accounts, setAccounts] = useState<TerminalAccount[]>([]);
  const [activeAccount, setActiveAccount] = useState<TerminalAccount | null>(null);
  const [instruments, setInstruments] = useState<TerminalInstrument[]>([]);
  const [quotes, setQuotes] = useState<Record<string, TerminalQuote>>({});
  const [candles, setCandles] = useState<TerminalCandle[]>([]);
  const [candlesLoading, setCandlesLoading] = useState(false);
  const [chartSymbol, setChartSymbol] = useState('Volatility 75 Index');
  const [preferences, setPreferences] = useState<TerminalPreferences>(DEFAULT_PREFS);
  const [metrics, setMetrics] = useState<TerminalMetrics>(EMPTY_METRICS);
  const [positions, setPositions] = useState<TerminalPosition[]>([]);
  const [pendingOrders, setPendingOrders] = useState<TerminalOrder[]>([]);
  const [unreadMailbox, setUnreadMailbox] = useState(0);
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [orderModalSymbol, setOrderModalSymbol] = useState('Volatility 75 Index');
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null);

  const [candleCount, setCandleCount] = useState(200);
  const [promptLoginGate, setPromptLoginGate] = useState(false);
  const [sessionUserId, setSessionUserId] = useState<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const activeAccountRef = useRef<TerminalAccount | null>(null);
  const candleRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    activeAccountRef.current = activeAccount;
  }, [activeAccount]);

  // Quotes exclusively displays Deriv Volatility indices (zero Forex pairs)
  const volatilityInstruments = useMemo(
    () => instruments.filter((i) => isVolatilitySymbol(i.symbol)),
    [instruments]
  );
  const volatilityWatchlist = useMemo(
    () => normalizeVolatilityWatchlist(preferences.watchlist),
    [preferences.watchlist]
  );

  const showToast = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3200);
  }, []);

  const urlParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
  const initialAccParam = urlParams.get('account') || '';
  const initialSrvParam = urlParams.get('server') || '';
  const initialModeParam = urlParams.get('mode') || '';
  const initialRefParam = urlParams.get('accountRef') || '';
  const promptLoginParam = urlParams.get('promptLogin') === '1';

  const loadOverview = useCallback(async (accountId: number) => {
    try {
      const res = await terminalFetch(`/api/terminal/overview?accountId=${accountId}`);
      if (res.account) {
        setActiveAccount(res.account);
        setAccounts((prev) => prev.map((a) => (a.id === res.account.id ? res.account : a)));
      }
      if (res.metrics) setMetrics(res.metrics);
      if (Array.isArray(res.positions)) setPositions(res.positions);
      if (Array.isArray(res.pendingOrders)) setPendingOrders(res.pendingOrders);
    } catch {
      // ignore transient error
    }
  }, []);

  const loadCandles = useCallback(async (sym: string, tf: string, count = 200, attempt = 0) => {
    if (candleRetryRef.current) {
      clearTimeout(candleRetryRef.current);
      candleRetryRef.current = null;
    }
    if (attempt === 0) setCandlesLoading(true);
    try {
      const res = await terminalFetch(
        `/api/terminal/candles?symbol=${encodeURIComponent(sym)}&timeframe=${encodeURIComponent(tf)}&count=${count}`
      );
      const bars = Array.isArray(res.candles) ? res.candles : [];
      if (bars.length > 0 || attempt === 0) {
        setCandles(bars);
      }
      if (res.quote) {
        setQuotes((prev) => ({ ...prev, [sym]: res.quote }));
      }
      if (bars.length > 0) {
        setCandlesLoading(false);
      } else if (attempt < 4) {
        candleRetryRef.current = setTimeout(() => {
          void loadCandles(sym, tf, count, attempt + 1);
        }, 1600);
      } else {
        setCandlesLoading(false);
      }
    } catch {
      if (attempt < 3) {
        candleRetryRef.current = setTimeout(() => {
          void loadCandles(sym, tf, count, attempt + 1);
        }, 2000);
      } else {
        setCandlesLoading(false);
      }
    }
  }, []);

  // Bootstrap session + directory + instruments
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const sessQs = new URLSearchParams();
        if (initialAccParam) sessQs.set('account', initialAccParam);
        if (initialSrvParam) sessQs.set('server', initialSrvParam);
        if (initialModeParam) sessQs.set('mode', initialModeParam);
        if (initialRefParam) sessQs.set('accountRef', initialRefParam);
        const sessUrl = `/api/terminal/auth/session${sessQs.toString() ? `?${sessQs.toString()}` : ''}`;
        const [brokerRes, instRes, sessRes] = await Promise.all([
          terminalFetch('/api/terminal/brokers').catch(() => ({ brokers: [], servers: [] })),
          terminalFetch('/api/terminal/instruments').catch(() => ({ instruments: [] })),
          terminalFetch(sessUrl).catch(() => ({ authenticated: false })),
        ]);
        if (!active) return;
        setBrokers(brokerRes.brokers || []);
        setServers(brokerRes.servers || []);
        setInstruments(instRes.instruments || []);

        if (promptLoginParam && initialAccParam) {
          setPromptLoginGate(true);
          setAuthenticated(false);
          setView('login');
          return;
        }

        if (sessRes?.authenticated && sessRes.activeAccount) {
          const uid = Number(sessRes.user?.id || sessRes.activeAccount?.userId || 0) || null;
          setSessionUserId(uid);
          setAuthenticated(true);
          setAccounts(sessRes.accounts || []);
          setActiveAccount(sessRes.activeAccount);
          if (sessRes.preferences) {
            const serverConsent = sessRes.preferences.consentAcceptedAt || null;
            const localConsent = readLocalConsent(uid);
            const resolvedConsent = serverConsent || localConsent || null;
            if (serverConsent) writeLocalConsent(uid, serverConsent);
            const cleanWatchlist = normalizeVolatilityWatchlist(sessRes.preferences.watchlist);
            setPreferences({
              ...DEFAULT_PREFS,
              ...sessRes.preferences,
              watchlist: cleanWatchlist,
              consentAcceptedAt: resolvedConsent,
            });
            setChartSymbol(cleanWatchlist[0] || 'Volatility 75 Index');
          }
          setUnreadMailbox(Number(sessRes.unreadMailbox || 0));
          await loadOverview(sessRes.activeAccount.id);
        } else {
          setAuthenticated(false);
          setView('login');
        }
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [initialAccParam, initialSrvParam, initialModeParam, initialRefParam, promptLoginParam, loadOverview]);

  // Initial quotes snapshot
  useEffect(() => {
    if (!authenticated) return;
    terminalFetch('/api/terminal/quotes')
      .then((res) => {
        if (Array.isArray(res.quotes)) {
          const map: Record<string, TerminalQuote> = {};
          for (const q of res.quotes) map[q.symbol] = q;
          setQuotes((prev) => ({ ...prev, ...map }));
        }
      })
      .catch(() => {});
  }, [authenticated]);

  useEffect(() => {
    setCandleCount(200);
  }, [chartSymbol, preferences.timeframe]);

  useEffect(() => {
    if (!authenticated || !chartSymbol) return;
    void loadCandles(chartSymbol, preferences.timeframe, candleCount);
  }, [authenticated, chartSymbol, preferences.timeframe, candleCount, loadCandles]);

  const handleLoadMoreCandles = useCallback(() => {
    setCandleCount((c) => Math.min(500, c + 120));
  }, []);

  // WebSocket real-time ticks & authoritative account updates
  useEffect(() => {
    if (!authenticated) return;
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(getTerminalWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'subscribe_quotes', symbols: Array.from(new Set([...volatilityWatchlist, chartSymbol])) }));
        if (activeAccount?.id) {
          ws.send(JSON.stringify({ type: 'subscribe_account', accountId: activeAccount.id }));
        }
      };

      ws.onmessage = (ev) => {
        let msg: any;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.type === 'tick' && msg.data?.symbol) {
          const tick: TerminalQuote = msg.data;
          setQuotes((prev) => ({ ...prev, [tick.symbol]: tick }));
        } else if (msg.type === 'quotes:snapshot' && Array.isArray(msg.data)) {
          const map: Record<string, TerminalQuote> = {};
          for (const q of msg.data) map[q.symbol] = q;
          setQuotes((prev) => ({ ...prev, ...map }));
        } else if (msg.type === 'trade:update' && msg.data) {
          if (msg.data.metrics) setMetrics(msg.data.metrics);
          if (Array.isArray(msg.data.positions)) setPositions(msg.data.positions);
          if (Array.isArray(msg.data.pendingOrders)) setPendingOrders(msg.data.pendingOrders);
          if (msg.data.account) {
            const updatedAcc = msg.data.account;
            setActiveAccount(updatedAcc);
            setAccounts((prev) => prev.map((a) => (a.id === updatedAcc.id ? updatedAcc : a)));
          }
        } else if (msg.type === 'account:equity' && msg.data) {
          if (msg.data.metrics) setMetrics(msg.data.metrics);
          if (Array.isArray(msg.data.positions)) setPositions(msg.data.positions);
        } else if (msg.type === 'balance:update' && msg.data) {
          if (msg.data.metrics) setMetrics(msg.data.metrics);
          if (msg.data.account) {
            const updatedAcc = msg.data.account;
            setActiveAccount(updatedAcc);
            setAccounts((prev) => prev.map((a) => (a.id === updatedAcc.id ? updatedAcc : a)));
          } else if (typeof msg.data.balance === 'number') {
            const nextBal = msg.data.balance;
            const targetId = Number(msg.accountId || 0);
            setActiveAccount((prev) =>
              prev && (!targetId || prev.id === targetId) ? { ...prev, balance: nextBal } : prev
            );
            setAccounts((prev) =>
              prev.map((a) => (targetId && a.id === targetId ? { ...a, balance: nextBal } : a))
            );
          }
        }
      };

      ws.onclose = () => {
        if (!closed) {
          retryTimer = setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      try {
        wsRef.current?.close();
      } catch {
        // ignore
      }
    };
  }, [authenticated, activeAccount?.id]);

  // Keep account balance/equity/positions strictly synced on focus & periodic gentle fallback
  useEffect(() => {
    if (!authenticated || !activeAccount?.id) return;
    const accId = activeAccount.id;
    const handleSync = () => {
      if (document.visibilityState === 'visible') {
        void loadOverview(accId);
      }
    };
    window.addEventListener('focus', handleSync);
    document.addEventListener('visibilitychange', handleSync);
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible' && wsRef.current?.readyState !== WebSocket.OPEN) {
        void loadOverview(accId);
      }
    }, 3500);
    return () => {
      window.removeEventListener('focus', handleSync);
      document.removeEventListener('visibilitychange', handleSync);
      clearInterval(poll);
    };
  }, [authenticated, activeAccount?.id, loadOverview]);

  // Update subscribed symbols when watchlist or chart symbol changes
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'subscribe_quotes',
          symbols: Array.from(new Set([...volatilityWatchlist, chartSymbol])),
        })
      );
    }
  }, [volatilityWatchlist, chartSymbol]);

  const updatePreferences = useCallback(async (patch: Partial<TerminalPreferences>) => {
    const nextPatch = patch.watchlist
      ? { ...patch, watchlist: normalizeVolatilityWatchlist(patch.watchlist) }
      : patch;
    setPreferences((prev) => ({ ...prev, ...nextPatch }));
    try {
      const res = await terminalFetch('/api/terminal/preferences', {
        method: 'PUT',
        body: JSON.stringify(nextPatch),
      });
      if (res.preferences) {
        const merged = {
          ...DEFAULT_PREFS,
          ...res.preferences,
          watchlist: normalizeVolatilityWatchlist(res.preferences.watchlist),
        };
        if (!merged.consentAcceptedAt) {
          merged.consentAcceptedAt = readLocalConsent(sessionUserId);
        } else {
          writeLocalConsent(sessionUserId, merged.consentAcceptedAt);
        }
        setPreferences(merged);
      }
    } catch {
      // ignore
    }
  }, [sessionUserId]);

  const handleAcceptConsent = useCallback(async () => {
    const nowIso = new Date().toISOString();
    writeLocalConsent(sessionUserId, nowIso);
    setPreferences((prev) => ({ ...prev, consentAcceptedAt: prev.consentAcceptedAt || nowIso }));
    try {
      const res = await terminalFetch('/api/terminal/auth/consent', { method: 'POST' });
      const ts = res?.consentAcceptedAt || nowIso;
      writeLocalConsent(sessionUserId, ts);
      setPreferences((prev) => ({ ...prev, consentAcceptedAt: ts }));
    } catch {
      void updatePreferences({ consentAcceptedAt: nowIso });
    }
  }, [sessionUserId, updatePreferences]);

  const handleLogin = async (payload: {
    accountNumber?: string;
    serverName?: string;
    email?: string;
    password: string;
    savePassword: boolean;
  }) => {
    const res = await terminalFetch('/api/terminal/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setPromptLoginGate(false);
    setAuthenticated(true);
    setAccounts(res.accounts || []);
    setActiveAccount(res.activeAccount || null);
    if (res.preferences) {
      setPreferences({
        ...DEFAULT_PREFS,
        ...res.preferences,
        watchlist: normalizeVolatilityWatchlist(res.preferences.watchlist),
      });
    }
    if (res.activeAccount?.id) {
      await loadOverview(res.activeAccount.id);
    }
    setView('quotes');
    showToast('Connected to Deriv (SVG) LLC');
  };

  const handleOpenDemo = async (opts: { holderName: string; deposit: number; leverage: number }) => {
    const res = await terminalFetch('/api/terminal/accounts/demo/open', {
      method: 'POST',
      body: JSON.stringify(opts),
    });
    if (res.account) {
      setAccounts(Array.isArray(res.accounts) ? res.accounts : [res.account]);
      setActiveAccount(res.account);
      setAuthenticated(true);
      setPromptLoginGate(false);
      await loadOverview(res.account.id);
      setView('quotes');
      showToast(`Demo ${res.account.accountNumber} opened`);
    }
  };

  const handleSelectAccount = async (acc: TerminalAccount) => {
    try {
      const res = await terminalFetch(`/api/terminal/accounts/${acc.id}/select`, { method: 'POST' });
      setActiveAccount(res.account);
      if (res.overview?.metrics) setMetrics(res.overview.metrics);
      if (Array.isArray(res.overview?.positions)) setPositions(res.overview.positions);
      if (Array.isArray(res.overview?.pendingOrders)) setPendingOrders(res.overview.pendingOrders);
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'subscribe_account', accountId: acc.id }));
      }
      setView('quotes');
      showToast(`Switched to ${acc.accountNumber} (${acc.serverName})`);
    } catch (err: any) {
      showToast(err?.message || 'Unable to switch account', 'err');
    }
  };

  const handleEnsureDemo = async () => {
    try {
      const res = await terminalFetch('/api/terminal/accounts/demo/ensure', { method: 'POST' });
      if (Array.isArray(res.accounts)) setAccounts(res.accounts);
      showToast('Demo account ready on Deriv-Demo');
    } catch (err: any) {
      showToast(err?.message || 'Failed to provision demo account', 'err');
    }
  };

  const handleToggleNotifications = async (accountId: number, enabled: boolean) => {
    try {
      const res = await terminalFetch(`/api/terminal/accounts/${accountId}/notifications`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      });
      if (res.account) {
        setActiveAccount(res.account);
        setAccounts((cur) => cur.map((a) => (a.id === accountId ? res.account : a)));
      }
    } catch {
      // ignore
    }
  };

  const handleLogout = async () => {
    await terminalFetch('/api/terminal/auth/logout', { method: 'POST' }).catch(() => {});
    setAuthenticated(false);
    setActiveAccount(null);
    setAccounts([]);
    setPositions([]);
    setPendingOrders([]);
    setMetrics(EMPTY_METRICS);
    setView('login');
  };

  const handlePlaceOrder = async (payload: {
    symbol: string;
    side: 'buy' | 'sell';
    type: Mt5OrderType;
    volume: number;
    price?: number | null;
    limitPrice?: number | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
    deviation?: number;
    comment?: string;
  }) => {
    if (!activeAccount) throw new Error('No active account');
    try {
      const res = await terminalFetch('/api/terminal/orders', {
        method: 'POST',
        body: JSON.stringify({ ...payload, accountId: activeAccount.id }),
      });
      if (res.overview?.metrics) setMetrics(res.overview.metrics);
      if (Array.isArray(res.overview?.positions)) setPositions(res.overview.positions);
      if (Array.isArray(res.overview?.pendingOrders)) setPendingOrders(res.overview.pendingOrders);
      if (res.overview?.account) {
        const updatedAcc = res.overview.account;
        setActiveAccount(updatedAcc);
        setAccounts((prev) => prev.map((a) => (a.id === updatedAcc.id ? updatedAcc : a)));
      }
      showToast(`${payload.side.toUpperCase()} ${payload.volume} ${payload.symbol} executed`);
    } catch (err: any) {
      showToast(err?.message || 'Order failed', 'err');
      throw err;
    }
  };

  const handleClosePosition = async (positionId: number, volume?: number) => {
    const prevPositions = positions;
    if (!volume) setPositions((cur) => cur.filter((p) => p.id !== positionId));
    try {
      const res = await terminalFetch(`/api/terminal/positions/${positionId}/close`, {
        method: 'POST',
        body: JSON.stringify(volume ? { volume } : {}),
      });
      if (res.overview?.metrics) setMetrics(res.overview.metrics);
      if (Array.isArray(res.overview?.positions)) setPositions(res.overview.positions);
      if (res.overview?.account) {
        setActiveAccount(res.overview.account);
        setAccounts((prev) => prev.map((a) => (a.id === res.overview.account.id ? res.overview.account : a)));
      }
      showToast(`Position closed (${Number(res.realizedProfit || 0).toFixed(2)})`);
    } catch (err: any) {
      setPositions(prevPositions);
      showToast(err?.message || 'Close failed', 'err');
    }
  };

  const handleBulkClose = async (scope: 'all' | 'profitable' | 'losing') => {
    if (!activeAccount) return;
    const prevPositions = positions;
    setPositions((cur) =>
      cur.filter((p) => {
        if (scope === 'profitable') return p.profit <= 0;
        if (scope === 'losing') return p.profit >= 0;
        return false;
      })
    );
    try {
      const res = await terminalFetch('/api/terminal/positions/bulk-close', {
        method: 'POST',
        body: JSON.stringify({ accountId: activeAccount.id, scope }),
      });
      if (res.overview?.metrics) setMetrics(res.overview.metrics);
      if (Array.isArray(res.overview?.positions)) setPositions(res.overview.positions);
      if (res.overview?.account) {
        setActiveAccount(res.overview.account);
        setAccounts((prev) => prev.map((a) => (a.id === res.overview.account.id ? res.overview.account : a)));
      }
      showToast(`Closed ${Number(res.closedCount || 0)} position(s) (${Number(res.totalRealizedProfit || 0).toFixed(2)})`);
    } catch (err: any) {
      setPositions(prevPositions);
      showToast(err?.message || 'Bulk close failed', 'err');
    }
  };

  const handleModifyPosition = async (positionId: number, sl: number | null, tp: number | null) => {
    try {
      const res = await terminalFetch(`/api/terminal/positions/${positionId}`, {
        method: 'PATCH',
        body: JSON.stringify({ stopLoss: sl, takeProfit: tp }),
      });
      if (Array.isArray(res.overview?.positions)) setPositions(res.overview.positions);
      showToast('SL/TP updated');
    } catch (err: any) {
      showToast(err?.message || 'Modify failed', 'err');
    }
  };

  const handleCancelOrder = async (orderId: number) => {
    const prevOrders = pendingOrders;
    setPendingOrders((cur) => cur.filter((o) => o.id !== orderId));
    try {
      const res = await terminalFetch(`/api/terminal/orders/${orderId}`, { method: 'DELETE' });
      if (Array.isArray(res.overview?.pendingOrders)) setPendingOrders(res.overview.pendingOrders);
      showToast('Pending order cancelled');
    } catch (err: any) {
      setPendingOrders(prevOrders);
      showToast(err?.message || 'Cancel failed', 'err');
    }
  };

  if (booting) {
    return (
      <div className="terminal-root min-h-screen flex items-center justify-center bg-[#000000] text-slate-400 text-sm">
        Connecting to Deriv (SVG) LLC...
      </div>
    );
  }

  if (!authenticated || view === 'login') {
    return (
      <div className="terminal-root min-h-screen bg-[#000000]">
        <BrokerLoginScreen
          brokers={brokers}
          servers={servers}
          initialAccountNumber={initialAccParam}
          initialServer={initialSrvParam || 'Deriv-Demo'}
          initialMode={initialModeParam}
          lockAccount={promptLoginGate || promptLoginParam}
          canGoBack={authenticated}
          onBack={() => setView('accounts')}
          onLogin={handleLogin}
          onOpenDemo={authenticated ? handleOpenDemo : undefined}
        />
      </div>
    );
  }

  const renderScreen = (target: TerminalView) => {
    switch (target) {
      case 'quotes':
        return (
          <QuotesScreen
            instruments={volatilityInstruments}
            watchlist={volatilityWatchlist}
            quotes={quotes}
            quoteMode={preferences.quoteMode}
            onOpenMenu={() => setDrawerOpen(true)}
            onUpdateWatchlist={(wl) => updatePreferences({ watchlist: wl })}
            onToggleQuoteMode={(m) => updatePreferences({ quoteMode: m })}
            onOpenChart={(sym) => {
              setChartSymbol(sym);
              setView('charts');
            }}
            onOpenOrder={(sym) => {
              setOrderModalSymbol(sym);
              setOrderModalOpen(true);
            }}
          />
        );
      case 'charts':
        return (
          <ChartsScreen
            symbol={chartSymbol}
            timeframe={preferences.timeframe}
            instruments={instruments}
            watchlist={volatilityWatchlist}
            quotes={quotes}
            candles={candles}
            candlesLoading={candlesLoading}
            positions={positions}
            pendingOrders={pendingOrders}
            indicators={preferences.indicators}
            defaultLot={preferences.defaultLot}
            consentAcceptedAt={preferences.consentAcceptedAt}
            onAcceptConsent={() => {
              void handleAcceptConsent();
            }}
            onOpenMenu={() => setDrawerOpen(true)}
            onChangeSymbol={setChartSymbol}
            onChangeTimeframe={(tf) => updatePreferences({ timeframe: tf })}
            onUpdateIndicators={(ind: IndicatorConfig[]) => updatePreferences({ indicators: ind })}
            onLoadMoreCandles={handleLoadMoreCandles}
            onRetryCandles={() => void loadCandles(chartSymbol, preferences.timeframe, candleCount)}
            onOpenSettings={() => setView('settings')}
            onQuickOrder={handlePlaceOrder}
            onOpenOrderModal={(sym) => {
              setOrderModalSymbol(sym);
              setOrderModalOpen(true);
            }}
          />
        );
      case 'trade':
        return (
          <TradeScreen
            account={activeAccount}
            metrics={metrics}
            positions={positions}
            pendingOrders={pendingOrders}
            onOpenMenu={() => setDrawerOpen(true)}
            onOpenNewOrder={(sym) => {
              setOrderModalSymbol(sym || chartSymbol);
              setOrderModalOpen(true);
            }}
            onOpenChart={(sym) => {
              setChartSymbol(sym);
              setView('charts');
            }}
            onClosePosition={handleClosePosition}
            onBulkClose={handleBulkClose}
            onModifyPosition={handleModifyPosition}
            onCancelOrder={handleCancelOrder}
            onBalanceAction={(action) => {
              const targetUrl = action === 'deposit' ? '/?tab=wallets&action=deposit' : '/?tab=wallets&action=withdraw';
              window.location.assign(targetUrl);
            }}
          />
        );
      case 'history':
        return <HistoryScreen account={activeAccount} onOpenMenu={() => setDrawerOpen(true)} />;
      case 'accounts':
        return (
          <AccountManagementScreen
            accounts={accounts}
            activeAccount={activeAccount}
            onOpenMenu={() => setDrawerOpen(true)}
            onSelectAccount={handleSelectAccount}
            onOpenLogin={() => setView('login')}
            onToggleNotifications={handleToggleNotifications}
            onEnsureDemo={handleEnsureDemo}
            onLogout={handleLogout}
          />
        );
      default:
        return (
          <UtilityScreen
            view={target}
            account={activeAccount}
            preferences={preferences}
            onOpenMenu={() => setDrawerOpen(true)}
            onUpdatePreferences={updatePreferences}
            onUnreadChange={setUnreadMailbox}
            onSyncAccount={() => {
              if (activeAccountRef.current?.id) void loadOverview(activeAccountRef.current.id);
            }}
            onToast={showToast}
          />
        );
    }
  };

  const navItems: Array<{ view: TerminalView; label: string; icon: React.ComponentType<any>; badge?: number }> = [
    { view: 'quotes', label: 'Quotes', icon: ArrowUpDown },
    { view: 'charts', label: 'Charts', icon: CandlesticksIcon },
    { view: 'trade', label: 'Trade', icon: TrendingUp },
    { view: 'history', label: 'History', icon: History },
    { view: 'messages', label: 'Messages', icon: MessagesBubbleIcon, badge: unreadMailbox },
  ];

  const isMobileShellView = view === 'quotes' || view === 'charts' || view === 'trade' || view === 'history' || view === 'messages';

  const renderBottomNav = (extraClass = '') => (
    <nav className={`h-[56px] bg-[#000000] border-t border-[#181B22] grid grid-cols-5 shrink-0 ${extraClass}`}>
      {navItems.map((n) => {
        const Icon = n.icon;
        const active = view === n.view;
        const hasOpen = positions.length > 0 && metrics.floatingPnl !== 0;
        const tradePillValue = hasOpen ? metrics.floatingPnl : metrics.balance;
        const tradePillClass = hasOpen
          ? metrics.floatingPnl >= 0
            ? 'bg-[#1D3557] text-[#4C9AFF]'
            : 'bg-[#3B191B] text-[#EF5350]'
          : 'bg-[#2C2E33] text-[#D1D5DB]';
        return (
          <button
            key={n.view}
            type="button"
            onClick={() => setView(n.view)}
            className={`flex flex-col items-center justify-center gap-[3px] text-[10.5px] leading-none cursor-pointer relative ${
              active ? 'text-[#2997FF]' : 'text-[#8E95A2] hover:text-white'
            }`}
          >
            <div className="relative flex items-center justify-center">
              <Icon className="w-[21px] h-[21px]" />
              {n.badge && n.badge > 0 ? (
                <span className="absolute -top-1.5 -right-2.5 min-w-[15px] h-[15px] px-1 rounded-full bg-[#E53935] text-white text-[9.5px] font-bold flex items-center justify-center leading-none">
                  {n.badge > 99 ? '99+' : n.badge}
                </span>
              ) : null}
            </div>
            {n.view === 'trade' ? (
              <span className={`px-2 py-[1.5px] rounded-full text-[9.5px] terminal-mono font-bold leading-none ${tradePillClass}`}>
                {tradePillValue.toFixed(2)}
              </span>
            ) : (
              <span className={active ? 'font-medium' : 'font-normal'}>{n.label}</span>
            )}
          </button>
        );
      })}
    </nav>
  );

  return (
    <div className="terminal-root h-screen w-screen bg-[#000000] text-white overflow-hidden flex flex-col">
      {/* Desktop Preview Toggle (only visible >=1024px) */}
      <div className="hidden lg:flex h-8 bg-[#07090D] border-b border-[#161B26] px-3 items-center justify-between text-[11px] shrink-0">
        <div className="flex items-center gap-2 text-slate-400">
          <span className="w-2 h-2 rounded-full bg-[#26A69A]" />
          <span className="font-semibold text-white">Deriv (SVG) LLC</span>
          {activeAccount && (
            <span className="terminal-mono text-slate-400">
              · {activeAccount.accountNumber} ({activeAccount.serverName})
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPhonePreview((v) => !v)}
            className="px-2 py-0.5 rounded bg-[#141925] hover:bg-[#1D2536] text-slate-200 flex items-center gap-1 cursor-pointer"
          >
            {phonePreview ? <Monitor className="w-3 h-3" /> : <Smartphone className="w-3 h-3" />}
            {phonePreview ? 'Desktop Grid' : '390×810 Preview'}
          </button>
        </div>
      </div>

      {/* Main Content */}
      {phonePreview ? (
        <div className="flex-1 flex items-center justify-center bg-[#06070A] overflow-auto p-4">
          <div className="w-[390px] h-[810px] rounded-[28px] border-[3px] border-[#1F2636] overflow-hidden flex flex-col bg-[#000000] shadow-2xl">
            <div className="flex-1 min-h-0">{renderScreen(view)}</div>
            {renderBottomNav()}
          </div>
        </div>
      ) : (
        <>
          {/* Mobile <1024px single-pane + bottom 5-tab nav */}
          <div className="flex-1 min-h-0 flex flex-col lg:hidden">
            <div className="flex-1 min-h-0">{renderScreen(view)}</div>
            {renderBottomNav('pb-safe')}
          </div>

          {/* Desktop >=1024px 3-column grid (Quotes | Charts | Trade/History) */}
          <div className="hidden lg:grid flex-1 min-h-0 grid-cols-[310px_1fr_360px] divide-x divide-[#1A1F2B]">
            <div className="min-h-0">{renderScreen('quotes')}</div>
            <div className="min-h-0">{renderScreen(isMobileShellView ? 'charts' : view)}</div>
            <div className="min-h-0 flex flex-col">
              <div className="h-9 bg-[#0B0D12] border-b border-[#1A1F2B] grid grid-cols-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setView('trade')}
                  className={`text-[11px] font-bold uppercase tracking-wider cursor-pointer border-b-2 ${
                    view !== 'history' ? 'text-[#2196F3] border-[#2196F3]' : 'text-slate-400 border-transparent'
                  }`}
                >
                  Trade
                </button>
                <button
                  type="button"
                  onClick={() => setView('history')}
                  className={`text-[11px] font-bold uppercase tracking-wider cursor-pointer border-b-2 ${
                    view === 'history' ? 'text-[#2196F3] border-[#2196F3]' : 'text-slate-400 border-transparent'
                  }`}
                >
                  History
                </button>
              </div>
              <div className="flex-1 min-h-0">
                {renderScreen(view === 'history' ? 'history' : 'trade')}
              </div>
            </div>
          </div>
        </>
      )}

      <NavigationDrawer
        open={drawerOpen}
        activeAccount={activeAccount}
        unreadMailbox={unreadMailbox}
        onClose={() => setDrawerOpen(false)}
        onNavigate={setView}
      />

      <NewOrderModal
        open={orderModalOpen}
        initialSymbol={orderModalSymbol}
        account={activeAccount}
        instruments={instruments}
        quotes={quotes}
        defaultLot={preferences.defaultLot}
        onClose={() => setOrderModalOpen(false)}
        onSubmit={handlePlaceOrder}
      />

      {toast && (
        <div
          className={`fixed bottom-16 lg:bottom-6 left-1/2 -translate-x-1/2 z-[60] px-4 py-2 rounded-full text-xs font-semibold shadow-2xl border ${
            toast.kind === 'err'
              ? 'bg-[#2A1012] border-[#EF5350]/50 text-[#FF8A80]'
              : 'bg-[#0F1E24] border-[#26A69A]/50 text-[#80CBC4]'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
};
