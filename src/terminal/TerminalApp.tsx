import React, { useEffect, useState, useCallback, useRef } from 'react';
import { ArrowUpDown, TrendingUp, History, MessagesSquare, Smartphone, Monitor } from 'lucide-react';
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
import {
  calculateAccountMetrics,
  calculatePnl,
  getExitPrice,
  type Mt5OrderType,
} from './utils/mt5Math';

const CandlesticksIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className}>
    <line x1="8" y1="3" x2="8" y2="7" />
    <rect x="6" y="7" width="4" height="9" rx="0.6" />
    <line x1="8" y1="16" x2="8" y2="21" />
    <line x1="16" y1="5" x2="16" y2="10" />
    <rect x="14" y="10" width="4" height="7" rx="0.6" />
    <line x1="16" y1="17" x2="16" y2="21" />
  </svg>
);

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
import { BrokerLoginScreen } from './components/BrokerLoginScreen';
import { AccountManagementScreen } from './components/AccountManagementScreen';
import { QuotesScreen } from './components/QuotesScreen';
import { ChartsScreen } from './components/ChartsScreen';
import { TradeScreen } from './components/TradeScreen';
import { HistoryScreen } from './components/HistoryScreen';
import { NewOrderModal } from './components/NewOrderModal';
import { NavigationDrawer } from './components/NavigationDrawer';
import { UtilityScreen } from './components/UtilityScreens';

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
  watchlist: [
    'Step Index',
    'Boom 1000 Index',
    'Crash 1000 Index',
    'Boom 500 Index',
    'Crash 500 Index',
    'Volatility 10 Index',
    'Volatility 25 Index',
    'Volatility 50 Index',
    'Volatility 75 Index',
    'Volatility 100 Index',
    'Volatility 25 (1s) Index',
    'Volatility 50 (1s) Index',
    'Volatility 100 (1s) Index',
    'EURUSD',
    'GBPUSD',
    'XAUUSD',
  ],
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
  const [chartSymbol, setChartSymbol] = useState('Step Index');
  const [preferences, setPreferences] = useState<TerminalPreferences>(DEFAULT_PREFS);
  const [metrics, setMetrics] = useState<TerminalMetrics>(EMPTY_METRICS);
  const [positions, setPositions] = useState<TerminalPosition[]>([]);
  const [pendingOrders, setPendingOrders] = useState<TerminalOrder[]>([]);
  const [unreadMailbox, setUnreadMailbox] = useState(0);
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [orderModalSymbol, setOrderModalSymbol] = useState('Step Index');
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null);

  const [candleCount, setCandleCount] = useState(200);
  const [promptLoginGate, setPromptLoginGate] = useState(false);
  const [sessionUserId, setSessionUserId] = useState<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const instrumentsRef = useRef<TerminalInstrument[]>([]);
  const quotesRef = useRef<Record<string, TerminalQuote>>({});
  const activeAccountRef = useRef<TerminalAccount | null>(null);
  const positionsRef = useRef<TerminalPosition[]>([]);
  const candleRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    instrumentsRef.current = instruments;
  }, [instruments]);
  useEffect(() => {
    quotesRef.current = quotes;
  }, [quotes]);
  useEffect(() => {
    activeAccountRef.current = activeAccount;
  }, [activeAccount]);
  useEffect(() => {
    positionsRef.current = positions;
  }, [positions]);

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
      if (res.account) setActiveAccount(res.account);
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
      if (bars.length === 0 && attempt < 4) {
        candleRetryRef.current = setTimeout(() => {
          void loadCandles(sym, tf, count, attempt + 1);
        }, 1600);
      }
    } catch {
      if (attempt < 3) {
        candleRetryRef.current = setTimeout(() => {
          void loadCandles(sym, tf, count, attempt + 1);
        }, 2000);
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
            setPreferences({
              ...DEFAULT_PREFS,
              ...sessRes.preferences,
              consentAcceptedAt: resolvedConsent,
            });
            if (sessRes.preferences.watchlist?.[0]) {
              setChartSymbol(sessRes.preferences.watchlist[0]);
            }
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

  // Initial quotes snapshot + candle fetch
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

  // WebSocket real-time ticks & account updates
  useEffect(() => {
    if (!authenticated) return;
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(getTerminalWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'subscribe_quotes', symbols: preferences.watchlist }));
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
          quotesRef.current = { ...quotesRef.current, [tick.symbol]: tick };
          setQuotes((prev) => ({ ...prev, [tick.symbol]: tick }));

          // Immediately mark open positions & equity to the live tick without waiting for server DB round-trip
          const curPositions = positionsRef.current;
          const acc = activeAccountRef.current;
          if (acc && curPositions.some((p) => p.symbol === tick.symbol)) {
            const spec = instrumentsRef.current.find((i) => i.symbol === tick.symbol);
            const getFxBid = (pair: string) => {
              const found = quotesRef.current[pair];
              return found ? Number(found.bid) : null;
            };
            const nextPositions = curPositions.map((p) => {
              if (p.symbol !== tick.symbol) return p;
              const exitPrice = getExitPrice(p.side, tick);
              const nextProfit = spec
                ? calculatePnl({
                    side: p.side,
                    openPrice: p.openPrice,
                    closePrice: exitPrice,
                    volume: p.volume,
                    spec,
                    accountCurrency: acc.currency || 'USD',
                    getFxBid,
                  })
                : p.profit;
              return { ...p, currentPrice: exitPrice, profit: nextProfit };
            });
            positionsRef.current = nextPositions;
            setPositions(nextPositions);
            setMetrics((prevMetrics) =>
              calculateAccountMetrics({
                balance: prevMetrics.balance,
                credit: prevMetrics.credit,
                positions: nextPositions,
              })
            );
          }
        } else if (msg.type === 'quotes:snapshot' && Array.isArray(msg.data)) {
          const map: Record<string, TerminalQuote> = {};
          for (const q of msg.data) map[q.symbol] = q;
          quotesRef.current = { ...quotesRef.current, ...map };
          setQuotes((prev) => ({ ...prev, ...map }));
        } else if (msg.type === 'trade:update' && msg.data) {
          if (msg.data.metrics) setMetrics(msg.data.metrics);
          if (Array.isArray(msg.data.positions)) {
            positionsRef.current = msg.data.positions;
            setPositions(msg.data.positions);
          }
          if (Array.isArray(msg.data.pendingOrders)) setPendingOrders(msg.data.pendingOrders);
          if (msg.data.account) {
            const updatedAcc = msg.data.account;
            setActiveAccount(updatedAcc);
            setAccounts((prev) => prev.map((a) => (a.id === updatedAcc.id ? updatedAcc : a)));
          }
        } else if (msg.type === 'account:equity' && msg.data) {
          if (msg.data.metrics) setMetrics(msg.data.metrics);
          if (Array.isArray(msg.data.positions)) {
            positionsRef.current = msg.data.positions;
            setPositions(msg.data.positions);
          }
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

  // Re-sync balance immediately when returning to the terminal tab/window
  useEffect(() => {
    if (!authenticated || !activeAccount?.id) return;
    const handleSync = () => {
      if (document.visibilityState === 'visible') {
        void loadOverview(activeAccount.id);
      }
    };
    window.addEventListener('focus', handleSync);
    document.addEventListener('visibilitychange', handleSync);
    return () => {
      window.removeEventListener('focus', handleSync);
      document.removeEventListener('visibilitychange', handleSync);
    };
  }, [authenticated, activeAccount?.id, loadOverview]);

  // Update subscribed symbols when watchlist changes
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'subscribe_quotes', symbols: preferences.watchlist }));
    }
  }, [preferences.watchlist]);

  const updatePreferences = useCallback(async (patch: Partial<TerminalPreferences>) => {
    setPreferences((prev) => ({ ...prev, ...patch }));
    try {
      const res = await terminalFetch('/api/terminal/preferences', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      if (res.preferences) {
        const merged = { ...DEFAULT_PREFS, ...res.preferences };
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
      // fallback via preferences endpoint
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
      setPreferences({ ...DEFAULT_PREFS, ...res.preferences });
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
    const tempId = -Date.now();
    const prevPositions = positions;
    const liveQ = quotes[payload.symbol];
    if (payload.type === 'market' && liveQ) {
      const entry = payload.side === 'buy' ? liveQ.ask : liveQ.bid;
      const inst = instruments.find((i) => i.symbol === payload.symbol);
      setPositions((cur) => [
        {
          id: tempId,
          ticketNumber: 'PENDING',
          accountId: activeAccount.id,
          symbol: payload.symbol,
          side: payload.side,
          volume: payload.volume,
          openPrice: entry,
          currentPrice: payload.side === 'buy' ? liveQ.bid : liveQ.ask,
          stopLoss: payload.stopLoss ?? null,
          takeProfit: payload.takeProfit ?? null,
          swap: 0,
          commission: 0,
          profit: 0,
          margin: 0,
          digits: liveQ.digits ?? inst?.digits ?? 2,
          volumeStep: inst?.volumeStep ?? 0.01,
          comment: '',
          openedAt: new Date().toISOString(),
        },
        ...cur,
      ]);
    }
    try {
      const res = await terminalFetch('/api/terminal/orders', {
        method: 'POST',
        body: JSON.stringify({ ...payload, accountId: activeAccount.id }),
      });
      if (res.overview?.metrics) setMetrics(res.overview.metrics);
      if (Array.isArray(res.overview?.positions)) {
        positionsRef.current = res.overview.positions;
        setPositions(res.overview.positions);
      }
      if (Array.isArray(res.overview?.pendingOrders)) setPendingOrders(res.overview.pendingOrders);
      if (res.overview?.account) {
        const updatedAcc = res.overview.account;
        setActiveAccount(updatedAcc);
        setAccounts((prev) => prev.map((a) => (a.id === updatedAcc.id ? updatedAcc : a)));
      }
      showToast(`${payload.side.toUpperCase()} ${payload.volume} ${payload.symbol} executed`);
    } catch (err: any) {
      if (payload.type === 'market' && liveQ) setPositions(prevPositions);
      showToast(err?.message || 'Order failed', 'err');
      throw err;
    }
  };

  const handleClosePosition = async (positionId: number, volume?: number) => {
    const prevPositions = positions;
    if (!volume) {
      setPositions((cur) => cur.filter((p) => p.id !== positionId));
    }
    try {
      const res = await terminalFetch(`/api/terminal/positions/${positionId}/close`, {
        method: 'POST',
        body: JSON.stringify(volume ? { volume } : {}),
      });
      if (res.overview?.metrics) setMetrics(res.overview.metrics);
      if (Array.isArray(res.overview?.positions)) setPositions(res.overview.positions);
      if (res.overview?.account) setActiveAccount(res.overview.account);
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
      if (res.overview?.account) setActiveAccount(res.overview.account);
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
            instruments={instruments}
            watchlist={preferences.watchlist}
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
            watchlist={preferences.watchlist}
            quotes={quotes}
            candles={candles}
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
          />
        );
    }
  };

  const navItems: Array<{ view: TerminalView; label: string; icon: React.ComponentType<any>; badge?: number }> = [
    { view: 'quotes', label: 'Quotes', icon: ArrowUpDown },
    { view: 'charts', label: 'Charts', icon: CandlesticksIcon },
    { view: 'trade', label: 'Trade', icon: TrendingUp },
    { view: 'history', label: 'History', icon: History },
    { view: 'messages', label: 'Messages', icon: MessagesSquare, badge: unreadMailbox },
  ];

  const isMobileShellView = view === 'quotes' || view === 'charts' || view === 'trade' || view === 'history' || view === 'messages';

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
            <nav className="h-14 bg-[#0B0D12] border-t border-[#1A1F2B] grid grid-cols-5 shrink-0">
              {navItems.map((n) => {
                const Icon = n.icon;
                const active = view === n.view;
                return (
                  <button
                    key={n.view}
                    type="button"
                    onClick={() => setView(n.view)}
                    className={`flex flex-col items-center justify-center gap-0.5 text-[10px] cursor-pointer relative ${
                      active ? 'text-[#2196F3]' : 'text-slate-400'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {n.view === 'trade' ? (
                      <span
                        className={`px-1.5 py-0.2 rounded-full text-[9px] terminal-mono font-bold leading-tight ${
                          metrics.floatingPnl !== 0
                            ? metrics.floatingPnl >= 0
                              ? 'bg-[#2196F3]/20 text-[#2196F3]'
                              : 'bg-[#EF5350]/20 text-[#EF5350]'
                            : 'bg-[#1D2432] text-slate-300'
                        }`}
                      >
                        {(metrics.floatingPnl !== 0 ? metrics.floatingPnl : metrics.balance).toFixed(2)}
                      </span>
                    ) : (
                      <span>{n.label}</span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      ) : (
        <>
          {/* Mobile <1024px single-pane + bottom 5-tab nav */}
          <div className="flex-1 min-h-0 flex flex-col lg:hidden">
            <div className="flex-1 min-h-0">{renderScreen(view)}</div>
            <nav className="h-14 bg-[#0B0D12] border-t border-[#1A1F2B] grid grid-cols-5 shrink-0 pb-safe">
              {navItems.map((n) => {
                const Icon = n.icon;
                const active = view === n.view;
                return (
                  <button
                    key={n.view}
                    type="button"
                    onClick={() => setView(n.view)}
                    className={`flex flex-col items-center justify-center gap-0.5 text-[10px] cursor-pointer relative ${
                      active ? 'text-[#2196F3]' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {n.view === 'trade' ? (
                      <span
                        className={`px-1.5 py-0.2 rounded-full text-[9px] terminal-mono font-bold leading-tight ${
                          metrics.floatingPnl !== 0
                            ? metrics.floatingPnl >= 0
                              ? 'bg-[#2196F3]/20 text-[#2196F3]'
                              : 'bg-[#EF5350]/20 text-[#EF5350]'
                            : 'bg-[#1D2432] text-slate-300'
                        }`}
                      >
                        {(metrics.floatingPnl !== 0 ? metrics.floatingPnl : metrics.balance).toFixed(2)}
                      </span>
                    ) : (
                      <span>{n.label}</span>
                    )}
                    {n.badge && n.badge > 0 ? (
                      <span className="absolute top-1.5 right-4 w-2 h-2 rounded-full bg-[#EF5350]" />
                    ) : null}
                  </button>
                );
              })}
            </nav>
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
