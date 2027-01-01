import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Menu,
  BarChart2,
  CandlestickChart,
  Briefcase,
  History,
  Mail,
} from 'lucide-react';
import type {
  Mt5Account,
  Mt5Instrument,
  Mt5Order,
  Mt5OrderType,
  Mt5Position,
  Mt5Quote,
  Mt5Snapshot,
  Mt5StreamInfo,
  Mt5Tab,
  Mt5Timeframe,
  Mt5User,
} from './mt5-types';
import { mt5ApiFetch, setMt5SessionToken } from './mt5-utils';
import { Mt5LoginView } from './Mt5LoginView';
import { Mt5Drawer } from './Mt5Drawer';
import { Mt5QuotesView } from './Mt5QuotesView';
import { Mt5ChartsView } from './Mt5ChartsView';
import { Mt5TradeView } from './Mt5TradeView';
import { Mt5HistoryView } from './Mt5HistoryView';
import { Mt5MessagesView } from './Mt5MessagesView';
import { Mt5OrderDrawer } from './Mt5OrderDrawer';

function parseHashLaunchParams(): { ticket: string | null; account: string | null } {
  if (typeof window === 'undefined') return { ticket: null, account: null };
  const rawHash = window.location.hash.replace(/^#/, '');
  if (!rawHash) return { ticket: null, account: null };
  const queryPart = rawHash.includes('?') ? rawHash.split('?')[1] : rawHash;
  const params = new URLSearchParams(queryPart);
  const ticket = params.get('ticket');
  const account = params.get('account');
  if (ticket && ticket.startsWith('td_sso_')) {
    return { ticket, account };
  }
  return { ticket: null, account: null };
}

export const Mt5TerminalApp: React.FC = () => {
  const [authState, setAuthState] = useState<'checking' | 'login' | 'ready'>('checking');
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  const [user, setUser] = useState<Mt5User | null>(null);
  const [accounts, setAccounts] = useState<Mt5Account[]>([]);
  const [activeAccount, setActiveAccount] = useState<Mt5Account | null>(null);
  const [streamInfo, setStreamInfo] = useState<Mt5StreamInfo | null>(null);

  const [activeTab, setActiveTab] = useState<Mt5Tab>('quotes');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [orderDrawerOpen, setOrderDrawerOpen] = useState(false);
  const [orderDrawerSymbol, setOrderDrawerSymbol] = useState('stpRNG');
  const [switchingRef, setSwitchingRef] = useState<string | null>(null);

  const [instruments, setInstruments] = useState<Mt5Instrument[]>([]);
  const [watchlist, setWatchlist] = useState<string[]>([]);
  const [quotes, setQuotes] = useState<Record<string, Mt5Quote>>({});
  const [positions, setPositions] = useState<Mt5Position[]>([]);
  const [orders, setOrders] = useState<Mt5Order[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [historyRefreshSignal, setHistoryRefreshSignal] = useState(0);

  const [chartSymbol, setChartSymbol] = useState('stpRNG');
  const [chartTimeframe, setChartTimeframe] = useState<Mt5Timeframe>('M5');
  const [wsConnected, setWsConnected] = useState(false);
  const [toast, setToast] = useState<{ msg: string; type: 'ok' | 'err' } | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ msg, type });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  const loadInstruments = useCallback(async () => {
    try {
      const res = await mt5ApiFetch<{ ok: boolean; instruments: Mt5Instrument[] }>('/api/mt5/instruments');
      if (Array.isArray(res.instruments) && res.instruments.length > 0) {
        setInstruments(res.instruments);
        setChartSymbol((prev) =>
          res.instruments.some((i) => i.symbol === prev) ? prev : res.instruments[0].symbol
        );
      }
    } catch {
      // ignore initial catalog failure
    }
  }, []);

  const refreshSnapshot = useCallback(async () => {
    try {
      const snap = await mt5ApiFetch<{ ok: boolean } & Mt5Snapshot>('/api/mt5/account/snapshot');
      if (snap.account) {
        setActiveAccount(snap.account);
        setAccounts((prev) =>
          prev.some((a) => a.metat5AccountRef === snap.account.metat5AccountRef)
            ? prev.map((a) => (a.metat5AccountRef === snap.account.metat5AccountRef ? snap.account : a))
            : [...prev, snap.account]
        );
      }
      setPositions(Array.isArray(snap.positions) ? snap.positions : []);
      setOrders(Array.isArray(snap.orders) ? snap.orders : []);
    } catch {
      // keep existing snapshot during transient drops
    }
  }, []);

  const refreshWatchlistAndUnread = useCallback(async () => {
    try {
      const [wl, msg] = await Promise.all([
        mt5ApiFetch<{ ok: boolean; symbols: string[] }>('/api/mt5/watchlist').catch(() => null),
        mt5ApiFetch<{ ok: boolean; unreadCount: number }>('/api/mt5/messages').catch(() => null),
      ]);
      if (wl?.symbols && wl.symbols.length > 0) setWatchlist(wl.symbols);
      if (msg && typeof msg.unreadCount === 'number') setUnreadCount(msg.unreadCount);
    } catch {
      // ignore
    }
  }, []);

  const applyAuthSession = useCallback(
    (payload: {
      user: Mt5User;
      activeAccount: Mt5Account;
      accounts: Mt5Account[];
      stream: Mt5StreamInfo;
    }) => {
      setUser(payload.user);
      setActiveAccount(payload.activeAccount);
      setAccounts(payload.accounts || [payload.activeAccount]);
      setStreamInfo(payload.stream || null);
      setAuthState('ready');
      setLoginNotice(null);
      void Promise.all([refreshSnapshot(), refreshWatchlistAndUnread()]);
    },
    [refreshSnapshot, refreshWatchlistAndUnread]
  );

  // Initial auth bootstrap + single-use SSO ticket redemption
  useEffect(() => {
    let active = true;
    void loadInstruments();

    const bootstrap = async () => {
      const { ticket, account } = parseHashLaunchParams();
      if (ticket) {
        // Strip single-use ticket from browser history immediately
        window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
        try {
          const res = await mt5ApiFetch<{
            ok: boolean;
            sessionToken?: string;
            user: Mt5User;
            activeAccount: Mt5Account;
            accounts: Mt5Account[];
            stream: Mt5StreamInfo;
          }>('/api/mt5/auth/sso-redeem', {
            method: 'POST',
            body: JSON.stringify({ ticket, accountRef: account || undefined }),
          });
          if (!active) return;
          if (res.sessionToken) setMt5SessionToken(res.sessionToken);
          applyAuthSession({
            user: res.user,
            activeAccount: res.activeAccount,
            accounts: res.accounts,
            stream: res.stream,
          });
          return;
        } catch (err) {
          if (!active) return;
          setLoginNotice(
            err instanceof Error
              ? err.message
              : 'Launch ticket expired or already used. Please sign in.'
          );
          setAuthState('login');
          return;
        }
      }

      try {
        const me = await mt5ApiFetch<{
          ok: boolean;
          user: Mt5User;
          activeAccount: Mt5Account;
          accounts: Mt5Account[];
          stream: Mt5StreamInfo;
        }>('/api/mt5/auth/me');
        if (!active) return;
        applyAuthSession(me);
      } catch {
        if (!active) return;
        setAuthState('login');
      }
    };

    void bootstrap();
    return () => {
      active = false;
    };
  }, [applyAuthSession, loadInstruments]);

  // Shared /ws/metat5 WebSocket quote & broker event stream
  useEffect(() => {
    if (authState !== 'ready' || !activeAccount) return;

    let cancelled = false;
    const connect = async () => {
      if (cancelled) return;
      let token = streamInfo?.token;
      if (!token) {
        const tokRes = await mt5ApiFetch<{ ok: boolean; stream: Mt5StreamInfo }>('/api/mt5/stream-token', {
          method: 'POST',
        }).catch(() => null);
        token = tokRes?.stream?.token;
        if (tokRes?.stream) setStreamInfo(tokRes.stream);
      }
      if (!token || cancelled) return;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws/metat5?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) return;
        setWsConnected(true);
        const subs = Array.from(new Set([...watchlist, chartSymbol, ...positions.map((p) => p.symbol)])).filter(Boolean);
        if (subs.length > 0) {
          ws.send(JSON.stringify({ type: 'subscribe', symbols: subs }));
        }
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data || '{}'));
          if (msg.type === 'quote' && msg.symbol) {
            const bid = Number(msg.bid ?? msg.quote);
            const ask = Number(msg.ask ?? bid);
            if (!Number.isFinite(bid) || bid <= 0) return;
            setQuotes((prev) => {
              const existing = prev[msg.symbol];
              const low = existing?.low ? Math.min(existing.low, bid) : bid;
              const high = existing?.high ? Math.max(existing.high, ask) : ask;
              return {
                ...prev,
                [msg.symbol]: {
                  symbol: msg.symbol,
                  bid,
                  ask,
                  quote: Number(msg.quote ?? bid),
                  low,
                  high,
                  epoch: Number(msg.epoch || Math.floor(Date.now() / 1000)),
                  pipSize: msg.pipSize ? Number(msg.pipSize) : undefined,
                  source: msg.source,
                },
              };
            });
          } else if (msg.type === 'broker.event') {
            void refreshSnapshot();
            setHistoryRefreshSignal((s) => s + 1);
          }
        } catch {
          // ignore malformed frame
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!cancelled) {
          reconnectTimerRef.current = window.setTimeout(() => {
            void connect();
          }, 2500);
        }
      };

      ws.onerror = () => {
        setWsConnected(false);
      };
    };

    void connect();
    return () => {
      cancelled = true;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [authState, activeAccount?.metat5AccountRef]);

  // Keep WS symbol subscriptions updated when watchlist/chart changes
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const subs = Array.from(new Set([...watchlist, chartSymbol, ...positions.map((p) => p.symbol)])).filter(Boolean);
    if (subs.length > 0) {
      ws.send(JSON.stringify({ type: 'subscribe', symbols: subs }));
    }
  }, [watchlist, chartSymbol, positions]);

  const handleUpdateWatchlist = useCallback(async (nextSymbols: string[]) => {
    setWatchlist(nextSymbols);
    try {
      await mt5ApiFetch('/api/mt5/watchlist', {
        method: 'PUT',
        body: JSON.stringify({ symbols: nextSymbols }),
      });
    } catch {
      notify('Unable to persist watchlist', 'err');
    }
  }, [notify]);

  const handleSwitchAccount = useCallback(
    async (accountRef: string) => {
      setSwitchingRef(accountRef);
      try {
        const res = await mt5ApiFetch<{ ok: boolean; activeAccount: Mt5Account; stream: Mt5StreamInfo }>(
          '/api/mt5/accounts/switch',
          {
            method: 'POST',
            body: JSON.stringify({ accountRef }),
          }
        );
        setActiveAccount(res.activeAccount);
        setStreamInfo(res.stream);
        setQuotes({});
        await refreshSnapshot();
        setHistoryRefreshSignal((s) => s + 1);
        notify(`Switched to ${res.activeAccount.mt5Server} (${res.activeAccount.mt5Login})`);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Unable to switch account', 'err');
      } finally {
        setSwitchingRef(null);
      }
    },
    [refreshSnapshot, notify]
  );

  const handleEnsureDemo = useCallback(async () => {
    try {
      const res = await mt5ApiFetch<{ ok: boolean; account: Mt5Account; accounts: Mt5Account[] }>(
        '/api/mt5/accounts/demo',
        { method: 'POST' }
      );
      if (Array.isArray(res.accounts)) setAccounts(res.accounts);
      if (res.account?.metat5AccountRef) {
        await handleSwitchAccount(res.account.metat5AccountRef);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to open Demo account', 'err');
    }
  }, [handleSwitchAccount, notify]);

  const handleLogout = useCallback(async () => {
    await mt5ApiFetch('/api/mt5/auth/logout', { method: 'POST' }).catch(() => {});
    setMt5SessionToken(null);
    setUser(null);
    setActiveAccount(null);
    setAccounts([]);
    setPositions([]);
    setOrders([]);
    setStreamInfo(null);
    setDrawerOpen(false);
    setAuthState('login');
  }, []);

  const handleSubmitOrder = useCallback(
    async (payload: {
      symbol: string;
      orderType: Mt5OrderType;
      side: 'BUY' | 'SELL';
      volume: number;
      triggerPrice?: number;
      limitPrice?: number;
      sl?: number | null;
      tp?: number | null;
      comment?: string;
    }) => {
      await mt5ApiFetch('/api/mt5/orders', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      await refreshSnapshot();
      setHistoryRefreshSignal((s) => s + 1);
      notify(`${payload.side} ${payload.volume} ${payload.symbol} submitted`);
    },
    [refreshSnapshot, notify]
  );

  const handleQuickTrade = useCallback(
    async (side: 'BUY' | 'SELL', volume: number) => {
      try {
        await handleSubmitOrder({
          symbol: chartSymbol,
          orderType: 'MARKET',
          side,
          volume,
        });
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Order rejected', 'err');
      }
    },
    [chartSymbol, handleSubmitOrder, notify]
  );

  const handleClosePosition = useCallback(
    async (positionUid: string) => {
      try {
        await mt5ApiFetch(`/api/mt5/positions/${encodeURIComponent(positionUid)}/close`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        await refreshSnapshot();
        setHistoryRefreshSignal((s) => s + 1);
        notify('Position closed');
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Unable to close position', 'err');
      }
    },
    [refreshSnapshot, notify]
  );

  const handleModifyPosition = useCallback(
    async (positionUid: string, sl: number | null, tp: number | null) => {
      try {
        await mt5ApiFetch(`/api/mt5/positions/${encodeURIComponent(positionUid)}`, {
          method: 'PATCH',
          body: JSON.stringify({ sl, tp }),
        });
        await refreshSnapshot();
        notify('Position SL/TP updated');
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Unable to modify position', 'err');
      }
    },
    [refreshSnapshot, notify]
  );

  const handleCancelOrder = useCallback(
    async (orderUid: string) => {
      try {
        await mt5ApiFetch(`/api/mt5/orders/${encodeURIComponent(orderUid)}`, {
          method: 'DELETE',
        });
        await refreshSnapshot();
        setHistoryRefreshSignal((s) => s + 1);
        notify('Pending order cancelled');
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Unable to cancel order', 'err');
      }
    },
    [refreshSnapshot, notify]
  );

  const navItems = useMemo(
    () => [
      { id: 'quotes' as const, label: 'Quotes', icon: BarChart2 },
      { id: 'charts' as const, label: 'Charts', icon: CandlestickChart },
      { id: 'trade' as const, label: 'Trade', icon: Briefcase, badge: positions.length || undefined },
      { id: 'history' as const, label: 'History', icon: History },
      { id: 'messages' as const, label: 'Messages', icon: Mail, badge: unreadCount || undefined },
    ],
    [positions.length, unreadCount]
  );

  if (authState === 'checking') {
    return (
      <div className="min-h-screen bg-[#0B0E11] text-[#E6E9EF] flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-10 h-10 rounded bg-[#FF444F] text-white font-display font-black text-2xl flex items-center justify-center mx-auto">
            d
          </div>
          <p className="text-xs text-[#7F8A9C]">Connecting to MT5 terminal…</p>
        </div>
      </div>
    );
  }

  if (authState === 'login' || !user || !activeAccount) {
    return (
      <Mt5LoginView
        initialNotice={loginNotice}
        onCancel={user && activeAccount ? () => setAuthState('ready') : undefined}
        onAuthenticated={applyAuthSession}
      />
    );
  }

  return (
    <div className="h-dvh w-full bg-[#0B0E11] text-[#E6E9EF] flex flex-col overflow-hidden">
      {/* Top Bar */}
      <header className="h-12 px-3 border-b border-[#1E242E] bg-[#131722] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="p-1.5 -ml-1 text-[#CBD5E1] hover:text-white cursor-pointer"
            aria-label="Open navigation drawer"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="w-7 h-7 rounded bg-[#FF444F] text-white font-display font-black text-lg flex items-center justify-center leading-none shrink-0">
            d
          </div>
          <div className="min-w-0 leading-tight">
            <p className="text-xs font-bold text-white truncate">
              {activeAccount.mt5Login || activeAccount.metat5AccountRef} · {activeAccount.mt5Server}
            </p>
            <p className="text-[10px] text-[#7F8A9C] truncate">
              {activeAccount.mt5BrokerName || 'Deriv (SVG) LLC'} ·{' '}
              <span className={activeAccount.isVirtual ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                {activeAccount.isVirtual ? 'Demo' : 'Real'}
              </span>
            </p>
          </div>
        </div>

        <span
          className={`text-[10px] font-semibold uppercase tracking-wider shrink-0 ${
            wsConnected ? 'text-[#10B981]' : 'text-[#F59E0B]'
          }`}
        >
          {wsConnected ? 'Live' : 'Sync'}
        </span>
      </header>

      {/* Main Content + Desktop Rail */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <nav className="hidden md:flex w-16 border-r border-[#1E242E] bg-[#131722] flex-col items-center py-3 gap-1.5 shrink-0">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative w-12 h-12 rounded flex flex-col items-center justify-center gap-1 text-[9px] font-semibold cursor-pointer transition-colors ${
                  active ? 'bg-[#1E2636] text-[#2962FF]' : 'text-[#7F8A9C] hover:text-white hover:bg-[#171C27]'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{item.label}</span>
                {item.badge ? (
                  <span className="absolute top-1 right-1 text-[9px] font-bold text-[#FF444F] tabular-nums">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <main className="flex-1 min-w-0 min-h-0 overflow-hidden">
          {activeTab === 'quotes' && (
            <Mt5QuotesView
              instruments={instruments}
              watchlist={watchlist}
              quotes={quotes}
              selectedSymbol={chartSymbol}
              onUpdateWatchlist={handleUpdateWatchlist}
              onOpenChart={(sym) => {
                setChartSymbol(sym);
                setActiveTab('charts');
              }}
              onOpenOrder={(sym) => {
                setOrderDrawerSymbol(sym);
                setOrderDrawerOpen(true);
              }}
            />
          )}

          {activeTab === 'charts' && (
            <Mt5ChartsView
              symbol={chartSymbol}
              timeframe={chartTimeframe}
              instruments={instruments}
              quotes={quotes}
              onChangeSymbol={setChartSymbol}
              onChangeTimeframe={setChartTimeframe}
              onQuickTrade={handleQuickTrade}
              onOpenOrderDrawer={() => {
                setOrderDrawerSymbol(chartSymbol);
                setOrderDrawerOpen(true);
              }}
              onNotify={notify}
            />
          )}

          {activeTab === 'trade' && (
            <Mt5TradeView
              account={activeAccount}
              positions={positions}
              orders={orders}
              instruments={instruments}
              quotes={quotes}
              onClosePosition={handleClosePosition}
              onModifyPosition={handleModifyPosition}
              onCancelOrder={handleCancelOrder}
              onOpenOrderModal={(sym) => {
                setOrderDrawerSymbol(sym || chartSymbol);
                setOrderDrawerOpen(true);
              }}
              onOpenChart={(sym) => {
                setChartSymbol(sym);
                setActiveTab('charts');
              }}
            />
          )}

          {activeTab === 'history' && (
            <Mt5HistoryView
              accountRef={activeAccount.metat5AccountRef}
              currency={activeAccount.currency || 'USD'}
              refreshSignal={historyRefreshSignal}
            />
          )}

          {activeTab === 'messages' && (
            <Mt5MessagesView
              accountRef={activeAccount.metat5AccountRef}
              onUnreadChange={setUnreadCount}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav className="md:hidden h-14 border-t border-[#1E242E] bg-[#131722] grid grid-cols-5 shrink-0">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
                active ? 'text-[#2962FF]' : 'text-[#7F8A9C]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{item.label}</span>
              {item.badge ? (
                <span className="absolute top-1.5 right-4 text-[9px] font-bold text-[#FF444F] tabular-nums">
                  {item.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      {/* Navigation & Accounts Drawer */}
      <Mt5Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        user={user}
        activeAccount={activeAccount}
        accounts={accounts}
        unreadCount={unreadCount}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onSwitchAccount={(ref) => void handleSwitchAccount(ref)}
        onEnsureDemo={() => void handleEnsureDemo()}
        onAddAccount={() => setAuthState('login')}
        onLogout={() => void handleLogout()}
        switchingRef={switchingRef}
      />

      {/* Order Execution Drawer */}
      <Mt5OrderDrawer
        open={orderDrawerOpen}
        onClose={() => setOrderDrawerOpen(false)}
        account={activeAccount}
        instruments={instruments}
        initialSymbol={orderDrawerSymbol}
        quotes={quotes}
        onSubmitOrder={handleSubmitOrder}
      />

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-16 md:bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded border text-xs font-semibold shadow-lg whitespace-nowrap ${
            toast.type === 'err'
              ? 'bg-[#2A1315] border-[#EF4444]/60 text-[#FCA5A5]'
              : 'bg-[#10231B] border-[#10B981]/60 text-[#6EE7B7]'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
};
