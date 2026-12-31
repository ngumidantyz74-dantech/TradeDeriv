import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import type {
  NavTab,
  UserProfile,
  ConnectedAccount,
  MarketInstrument,
  TickData,
  OrderRecord,
  NotificationItem,
  PublicSettings,
  WorkspacePreferences,
  ExchangePair,
  BotTelemetry,
  QuantumPrediction,
} from '../types';
import { apiFetch, getStoredToken, setStoredToken, getClientDerivAppId, setClientDerivAppId } from '../lib/api';
import {
  getCfdAccountBucket,
  isCfdConnectedAccount,
  isTradingModeDbLocked,
  type CfdBucket,
  type TradingScope,
} from '../lib/balances';

export interface TradeLaunchPreset {
  symbol?: string;
  contractType?: string;
  side?: string;
  barrier?: string;
  growthRate?: number;
  analyserSync?: boolean;
  strategyType?: string;
  stake?: number;
  duration?: number;
  durationUnit?: string;
  quantumPredictionId?: string;
  quantumExpiresAt?: string;
}

export type AppToastType = 'success' | 'error' | 'info' | 'deposit' | 'withdrawal';

export interface AppToastInput {
  message: string;
  type?: AppToastType;
  variant?: 'standard' | 'truecaller';
  persistent?: boolean;
  ledgerId?: number;
  title?: string;
  appLabel?: string;
  senderName?: string;
  merchantName?: string;
  accountRef?: string;
  amountText?: string;
  amountUsdText?: string;
  smsBody?: string;
  mpesaCode?: string;
  counterpartyPhone?: string;
  timeLabel?: string;
  reference?: string;
  openMpesaChat?: boolean;
  actionTab?: NavTab;
  delayMs?: number;
  durationMs?: number;
}

export interface AppToastPayload {
  id: string;
  message: string;
  type: AppToastType;
  variant?: 'standard' | 'truecaller';
  persistent?: boolean;
  ledgerId?: number;
  title?: string;
  appLabel?: string;
  senderName?: string;
  merchantName?: string;
  accountRef?: string;
  amountText?: string;
  amountUsdText?: string;
  smsBody?: string;
  mpesaCode?: string;
  counterpartyPhone?: string;
  timeLabel?: string;
  reference?: string;
  openMpesaChat?: boolean;
  actionTab?: NavTab;
  durationMs: number;
  createdAt: number;
}

interface AppContextValue {
  token: string | null;
  user: UserProfile | null;
  accounts: ConnectedAccount[];
  accountMode: 'real' | 'demo';
  setAccountMode: (m: 'real' | 'demo') => void;
  tradingScope: TradingScope;
  setTradingScope: (s: TradingScope) => void;
  activeCfdBucket: CfdBucket;
  setActiveCfdBucket: (b: CfdBucket) => void;
  openCfdTrade: (opts?: { bucket?: CfdBucket; accountId?: number | null; symbol?: string }) => void;
  activeConnectedAccount: ConnectedAccount | null;
  setActiveConnectedAccountId: (id: number | null) => void;
  isDbLocked: boolean;
  currencyDisplay: 'USD' | 'KSH';
  setCurrencyDisplay: (c: 'USD' | 'KSH') => void;
  hideBalances: boolean;
  setHideBalances: (v: boolean) => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  activeTab: NavTab;
  setActiveTab: (t: NavTab) => void;
  selectedSymbol: string;
  setSelectedSymbol: (s: string) => void;
  tradePreset: TradeLaunchPreset | null;
  setTradePreset: (p: TradeLaunchPreset | null) => void;
  ticks: Record<string, TickData>;
  wsConnected: boolean;
  lastDerivTickAt: number | null;
  botTelemetryByMode: Record<'real' | 'demo', BotTelemetry | null>;
  setBotTelemetryForMode: (mode: 'real' | 'demo', telemetry: BotTelemetry | null) => void;
  instruments: MarketInstrument[];
  exchangePairs: ExchangePair[];
  orders: OrderRecord[];
  watchlist: string[];
  notifications: NotificationItem[];
  unreadCount: number;
  publicSettings: PublicSettings;
  kesRate: number;
  loadingAuth: boolean;
  workspacePreferences: WorkspacePreferences;
  saveWorkspacePreferences: (patch: WorkspacePreferences) => Promise<void>;
  adminGateOpen: boolean;
  setAdminGateOpen: (v: boolean) => void;
  openAdminPortal: () => void;
  searchOpen: boolean;
  setSearchOpen: (v: boolean) => void;
  openSearch: () => void;
  amyOpen: boolean;
  setAmyOpen: (v: boolean) => void;
  openAskAmy: () => void;
  mpesaChatOpen: boolean;
  setMpesaChatOpen: (v: boolean) => void;
  openMpesaMessages: () => void;
  registerLogoTap: () => void;
  registerHomeTap: () => void;
  formatMoney: (usdAmount: number, opts?: { hideable?: boolean; currencyOverride?: string }) => string;
  refreshAll: () => Promise<void>;
  refreshOrders: () => Promise<void>;
  refreshAccounts: (sync?: boolean) => Promise<void>;
  toggleWatchlist: (symbol: string) => Promise<void>;
  markNotificationRead: (id: number | 'all') => Promise<void>;
  loginWithToken: (jwt: string) => Promise<void>;
  logout: () => void;
  launchDerivOAuth: (prompt?: 'login' | 'registration') => Promise<void>;
  toast: AppToastPayload | null;
  persistentToast: AppToastPayload | null;
  persistentQueueCount: number;
  showToast: (input: string | AppToastInput, type?: AppToastType) => void;
  dismissToast: () => void;
  dismissPersistentPopup: (id?: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [token, setToken] = useState<string | null>(null);
  const sessionActiveRef = useRef<boolean>(false);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [accountMode, setAccountMode] = useState<'real' | 'demo'>('demo');
  const [tradingScope, setTradingScope] = useState<TradingScope>('options');
  const [activeCfdBucket, setActiveCfdBucket] = useState<CfdBucket>('mt5_standard');
  const [activeConnectedAccountId, setActiveConnectedAccountId] = useState<number | null>(null);
  const [currencyDisplay, setCurrencyDisplay] = useState<'USD' | 'KSH'>(() => {
    const saved = localStorage.getItem('td_currency_v2');
    return saved === 'KSH' ? 'KSH' : 'USD';
  });
  const [hideBalances, setHideBalances] = useState<boolean>(() => localStorage.getItem('td_hide_bal') === '1');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('td_theme_v3');
    return saved === 'dark' ? 'dark' : 'light';
  });
  const [activeTab, setActiveTabState] = useState<NavTab>('home');
  const activeTabRef = useRef<NavTab>('home');
  const [selectedSymbol, setSelectedSymbol] = useState<string>('1HZ100V');
  const [tradePreset, setTradePreset] = useState<TradeLaunchPreset | null>(null);
  const [ticks, setTicks] = useState<Record<string, TickData>>({});
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [lastDerivTickAt, setLastDerivTickAt] = useState<number | null>(null);
  const [botTelemetryByMode, setBotTelemetryByMode] = useState<Record<'real' | 'demo', BotTelemetry | null>>({
    real: null,
    demo: null,
  });
  const setBotTelemetryForMode = useCallback((mode: 'real' | 'demo', telemetry: BotTelemetry | null) => {
    setBotTelemetryByMode((prev) => ({ ...prev, [mode]: telemetry }));
  }, []);
  const [instruments, setInstruments] = useState<MarketInstrument[]>([]);
  const [exchangePairs, setExchangePairs] = useState<ExchangePair[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [watchlist, setWatchlist] = useState<string[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [workspacePreferences, setWorkspacePreferences] = useState<WorkspacePreferences>({});
  const [adminGateOpen, setAdminGateOpen] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [amyOpen, setAmyOpen] = useState<boolean>(false);
  const [mpesaChatOpen, setMpesaChatOpen] = useState<boolean>(false);
  const initialLiveSyncUserRef = useRef<number | null>(null);
  const [publicSettings, setPublicSettings] = useState<PublicSettings>({
    branding: {
      appName: 'DERIV',
      heroTitle: 'Trading for',
      heroSubtitle: 'Anyone Anywhere Anytime',
      heroDescription: 'Widest range of products, markets, platforms with 24/7 customer support.',
    },
    global: {
      kesRate: 130.0,
      tickerText: 'DERIV Live Markets · Synthetics, Forex, Crypto & Metals',
      adminPrivateSlug: 'pf-ops-9482',
    },
    announcements: [],
    partner: {
      referralLink: 'https://t.deriv.link?t=FSDRTFVTSKPA',
      referralCode: 'VNMH2VHBRTFN',
      affiliateTierRate: 30.0,
    },
  });
  const [loadingAuth, setLoadingAuth] = useState<boolean>(true);
  const [toast, setToast] = useState<AppToastPayload | null>(null);
  const [persistentPopups, setPersistentPopups] = useState<AppToastPayload[]>([]);
  const persistentPopupsRef = useRef<AppToastPayload[]>([]);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDelayedToastTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const dismissedPopupKeysRef = useRef<Set<string>>(new Set());
  const scheduledPopupKeysRef = useRef<Set<string>>(new Set());
  const lastPendingSyncAtRef = useRef<number>(0);
  const recentToastRefs = useRef<Map<string, number>>(new Map());
  const wsRef = useRef<WebSocket | null>(null);
  const directWsRef = useRef<WebSocket | null>(null);
  const directSubscribedRef = useRef<Set<string>>(new Set());
  const tapCountRef = useRef<number>(0);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const homeTapCountRef = useRef<number>(0);
  const homeTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDirectTickTsRef = useRef<Record<string, number>>({});

  const resetLogoTaps = useCallback(() => {
    tapCountRef.current = 0;
    if (tapTimerRef.current) {
      clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
    }
  }, []);

  const resetHomeTaps = useCallback(() => {
    homeTapCountRef.current = 0;
    if (homeTapTimerRef.current) {
      clearTimeout(homeTapTimerRef.current);
      homeTapTimerRef.current = null;
    }
  }, []);

  const setActiveTab = useCallback(
    (t: NavTab) => {
      resetLogoTaps();
      if (t !== 'home') {
        resetHomeTaps();
      }
      if (t === 'cfds') {
        setTradingScope('cfd');
        setActiveConnectedAccountId(null);
      } else if (!(t === 'mt5-tv' && activeTabRef.current === 'mt5-tv')) {
        setTradingScope('options');
        setActiveConnectedAccountId(null);
      }
      activeTabRef.current = t;
      setActiveTabState(t);
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    },
    [resetLogoTaps, resetHomeTaps]
  );

  const openCfdTrade = useCallback(
    (opts?: { bucket?: CfdBucket; accountId?: number | null; symbol?: string }) => {
      resetLogoTaps();
      resetHomeTaps();
      if (opts?.symbol) {
        setSelectedSymbol(opts.symbol);
      }
      setTradingScope('cfd');
      setActiveCfdBucket(opts?.bucket || 'mt5_standard');
      setActiveConnectedAccountId(opts?.accountId && opts.accountId > 0 ? opts.accountId : null);
      activeTabRef.current = 'mt5-tv';
      setActiveTabState('mt5-tv');
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    },
    [resetLogoTaps, resetHomeTaps]
  );

  const openAdminPortal = useCallback(() => {
    window.location.hash = '#/admin_console';
    setAdminGateOpen(true);
  }, []);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
  }, []);

  const openAskAmy = useCallback(() => {
    setAmyOpen(true);
  }, []);

  const openMpesaMessages = useCallback(() => {
    setMpesaChatOpen(true);
  }, []);

  // 30-tap logo gesture within 2.5s rolling timeout to open Administrator Console
  const registerLogoTap = useCallback(() => {
    if (tapTimerRef.current) {
      clearTimeout(tapTimerRef.current);
    }
    tapCountRef.current += 1;
    if (tapCountRef.current >= 30) {
      resetLogoTaps();
      window.location.hash = '#/admin_console';
      setAdminGateOpen(true);
      return;
    }
    tapTimerRef.current = setTimeout(() => {
      tapCountRef.current = 0;
      tapTimerRef.current = null;
    }, 2500);
  }, [resetLogoTaps]);

  // 30-tap Home icon gesture on the lower tabbar within 5s rolling timeout to open Administrator Console
  const registerHomeTap = useCallback(() => {
    if (homeTapTimerRef.current) {
      clearTimeout(homeTapTimerRef.current);
    }
    homeTapCountRef.current += 1;
    if (homeTapCountRef.current >= 30) {
      resetHomeTaps();
      window.location.hash = '#/admin_console';
      setAdminGateOpen(true);
      return;
    }
    homeTapTimerRef.current = setTimeout(() => {
      homeTapCountRef.current = 0;
      homeTapTimerRef.current = null;
    }, 5000);
  }, [resetHomeTaps]);

  const getPopupDedupeKeys = useCallback((opts: { ledgerId?: number; reference?: string }) => {
    const keys: string[] = [];
    if (opts.ledgerId && Number.isFinite(Number(opts.ledgerId)) && Number(opts.ledgerId) > 0) {
      keys.push(`L:${Number(opts.ledgerId)}`);
    }
    if (opts.reference && String(opts.reference).trim()) {
      keys.push(`R:${String(opts.reference).trim()}`);
    }
    return keys;
  }, []);

  const clearPendingDelayedToasts = useCallback(() => {
    for (const timer of pendingDelayedToastTimersRef.current) {
      clearTimeout(timer);
    }
    pendingDelayedToastTimersRef.current.clear();
    scheduledPopupKeysRef.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      clearPendingDelayedToasts();
    };
  }, [clearPendingDelayedToasts]);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  const dismissPersistentPopup = useCallback(
    (targetId?: string) => {
      const currentList = persistentPopupsRef.current;
      if (currentList.length === 0) return;
      const target = targetId ? currentList.find((p) => p.id === targetId) : currentList[0];
      if (!target) return;

      const nextList = currentList.filter((p) => p.id !== target.id);
      persistentPopupsRef.current = nextList;
      setPersistentPopups(nextList);

      const keys = getPopupDedupeKeys({ ledgerId: target.ledgerId, reference: target.reference });
      for (const k of keys) {
        dismissedPopupKeysRef.current.add(k);
        scheduledPopupKeysRef.current.delete(k);
      }

      if (sessionActiveRef.current) {
        if (target.ledgerId && Number.isFinite(Number(target.ledgerId)) && Number(target.ledgerId) > 0) {
          apiFetch(`/api/cashier/mpesa/popups/${Number(target.ledgerId)}/dismiss`, {
            method: 'POST',
            body: JSON.stringify({}),
          }).catch(() => {});
        } else if (target.reference && String(target.reference).trim()) {
          apiFetch('/api/cashier/mpesa/popups/by-ref/dismiss', {
            method: 'POST',
            body: JSON.stringify({ reference: String(target.reference).trim() }),
          }).catch(() => {});
        }
      }
    },
    [getPopupDedupeKeys]
  );

  const showToast = useCallback(
    (input: string | AppToastInput, type: AppToastType = 'info') => {
      const opts: AppToastInput = typeof input === 'string' ? { message: input, type } : input;
      const now = Date.now();
      const resolvedType = opts.type || type || 'info';
      const isCashierTx = resolvedType === 'deposit' || resolvedType === 'withdrawal';
      const resolvedVariant: 'truecaller' | 'standard' =
        isCashierTx && (opts.variant === 'truecaller' || Boolean(opts.smsBody))
          ? 'truecaller'
          : 'standard';
      const resolvedPersistent =
        opts.persistent !== undefined
          ? Boolean(opts.persistent)
          : resolvedVariant === 'truecaller' || (isCashierTx && opts.variant !== 'standard');
      const dedupeKeys = getPopupDedupeKeys({ ledgerId: opts.ledgerId, reference: opts.reference });

      if (resolvedPersistent) {
        const alreadyDismissed = dedupeKeys.some((k) => dismissedPopupKeysRef.current.has(k));
        const alreadyScheduled = dedupeKeys.some((k) => scheduledPopupKeysRef.current.has(k));
        const alreadyQueued = persistentPopupsRef.current.some((existing) => {
          const existingKeys = getPopupDedupeKeys({
            ledgerId: existing.ledgerId,
            reference: existing.reference,
          });
          return existingKeys.some((ek) => dedupeKeys.includes(ek));
        });
        if (alreadyDismissed || alreadyScheduled || alreadyQueued) {
          return;
        }
      } else if (opts.reference) {
        const prevAt = recentToastRefs.current.get(opts.reference) || 0;
        if (now - prevAt < 45000) {
          return;
        }
        recentToastRefs.current.set(opts.reference, now);
        if (recentToastRefs.current.size > 40) {
          for (const [k, ts] of recentToastRefs.current.entries()) {
            if (now - ts > 60000) recentToastRefs.current.delete(k);
          }
        }
      }

      const id = `${now}-${Math.random().toString(36).slice(2, 7)}`;
      const timeoutMs = resolvedPersistent ? 0 : (opts.durationMs ?? 2200);
      const delayMs = Math.max(
        0,
        Number(opts.delayMs ?? (resolvedPersistent || isCashierTx ? 20000 : 0))
      );

      // Keep standard non-M-Pesa app toasts discreet and leak-free
      let sanitizedMessage = opts.message;
      if (!resolvedPersistent && resolvedVariant === 'standard' && resolvedType !== 'error') {
        sanitizedMessage = sanitizedMessage
          .replace(/\$?\d[\d,]*(?:\.\d+)?\s*(?:USD|KSH|KES|USDT|BTC|ETH)\b/gi, '')
          .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '')
          .replace(/\b(?:CR|VRTC|MT5|ZUR|DEP|WDR)-[A-Z0-9-]+\b/gi, '')
          .replace(/\s{2,}/g, ' ')
          .replace(/\s+([·.,:;])/g, '$1')
          .trim();
        if (!sanitizedMessage || sanitizedMessage.length > 56) {
          sanitizedMessage = resolvedType === 'success' ? 'Done' : 'Updated';
        }
      }

      const activateToast = () => {
        for (const k of dedupeKeys) {
          scheduledPopupKeysRef.current.delete(k);
        }
        const shownAt = Date.now();
        const nextToast: AppToastPayload = {
          id,
          message: sanitizedMessage,
          type: resolvedType,
          variant: resolvedVariant,
          persistent: resolvedPersistent,
          ledgerId: opts.ledgerId,
          title: resolvedVariant === 'truecaller' || resolvedPersistent ? opts.title : undefined,
          appLabel: resolvedVariant === 'truecaller' || resolvedPersistent ? opts.appLabel : undefined,
          senderName: opts.senderName,
          merchantName: opts.merchantName,
          accountRef: opts.accountRef,
          amountText: resolvedVariant === 'truecaller' || resolvedPersistent ? opts.amountText : undefined,
          amountUsdText: resolvedVariant === 'truecaller' || resolvedPersistent ? opts.amountUsdText : undefined,
          smsBody: opts.smsBody,
          mpesaCode: opts.mpesaCode,
          counterpartyPhone: opts.counterpartyPhone,
          timeLabel: opts.timeLabel,
          reference: opts.reference,
          openMpesaChat: opts.openMpesaChat,
          actionTab: opts.actionTab,
          durationMs: timeoutMs,
          createdAt: shownAt,
        };

        if (resolvedPersistent) {
          if (dedupeKeys.some((k) => dismissedPopupKeysRef.current.has(k))) {
            return;
          }
          const alreadyExists = persistentPopupsRef.current.some((existing) => {
            if (existing.id === nextToast.id) return true;
            if (dedupeKeys.length === 0) return false;
            const existingKeys = getPopupDedupeKeys({
              ledgerId: existing.ledgerId,
              reference: existing.reference,
            });
            return existingKeys.some((ek) => dedupeKeys.includes(ek));
          });
          if (alreadyExists) return;

          const updatedQueue = [...persistentPopupsRef.current, nextToast];
          persistentPopupsRef.current = updatedQueue;
          setPersistentPopups(updatedQueue);
          return;
        }

        if (toastTimerRef.current) {
          clearTimeout(toastTimerRef.current);
          toastTimerRef.current = null;
        }

        setToast(nextToast);
        toastTimerRef.current = setTimeout(() => {
          setToast((prev) => (prev?.id === id ? null : prev));
          toastTimerRef.current = null;
        }, timeoutMs);
      };

      if (delayMs > 0) {
        if (resolvedPersistent) {
          for (const k of dedupeKeys) {
            scheduledPopupKeysRef.current.add(k);
          }
        }
        const delayTimer = setTimeout(() => {
          pendingDelayedToastTimersRef.current.delete(delayTimer);
          activateToast();
        }, delayMs);
        pendingDelayedToastTimersRef.current.add(delayTimer);
        return;
      }

      activateToast();
    },
    [getPopupDedupeKeys]
  );

  const syncPendingPopups = useCallback(
    async (force = false) => {
      if (!sessionActiveRef.current) return;
      const now = Date.now();
      if (!force && now - lastPendingSyncAtRef.current < 2500) {
        return;
      }
      lastPendingSyncAtRef.current = now;
      try {
        const res = await apiFetch<{ popups?: AppToastInput[] }>('/api/cashier/mpesa/pending-popups');
        const list = Array.isArray(res?.popups) ? res.popups : [];
        for (const item of list) {
          showToast({
            ...item,
            persistent: true,
            durationMs: 0,
          });
        }
      } catch {
        // ignore transient offline fetch error
      }
    },
    [showToast]
  );

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    const schemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (schemeMeta) {
      schemeMeta.setAttribute('content', theme === 'dark' ? 'dark' : 'light');
    }
    localStorage.setItem('td_theme_v3', theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('td_currency_v2', currencyDisplay);
  }, [currencyDisplay]);

  useEffect(() => {
    localStorage.setItem('td_hide_bal', hideBalances ? '1' : '0');
  }, [hideBalances]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const fetchPublicSettingsOnly = useCallback(async () => {
    try {
      const settingsRes = await apiFetch<PublicSettings>('/api/settings/public', { skipAuth: true });
      if (settingsRes?.global?.derivAppId) {
        setClientDerivAppId(settingsRes.global.derivAppId);
      }
      setPublicSettings(settingsRes);
    } catch {
      // ignore initial error
    }
  }, []);

  const fetchMarketCatalog = useCallback(async () => {
    const isQuantumIsolated =
      typeof window !== 'undefined' &&
      ((window as unknown as { __QUANTUM_ISOLATED__?: boolean }).__QUANTUM_ISOLATED__ === true ||
        window.location.hostname.toLowerCase() === 'dqianalyser.site' ||
        window.location.hostname.toLowerCase() === 'www.dqianalyser.site');
    try {
      const [instRes, exRes] = await Promise.all([
        apiFetch<{ instruments: MarketInstrument[] }>('/api/market/instruments?compact=1', { skipAuth: true }),
        isQuantumIsolated
          ? Promise.resolve({ pairs: [] as ExchangePair[] })
          : apiFetch<{ pairs: ExchangePair[] }>('/api/exchange/pairs?compact=1', { skipAuth: true }),
      ]);
      setInstruments(instRes.instruments || []);
      setExchangePairs(exRes.pairs || []);
    } catch {
      // ignore initial error
    }
  }, []);

  const refreshOrders = useCallback(async () => {
    if (!sessionActiveRef.current) return;
    try {
      const res = await apiFetch<{ orders: OrderRecord[] }>('/api/orders');
      setOrders(res.orders || []);
    } catch {
      // ignore
    }
  }, []);

  const refreshAccounts = useCallback(async (sync = false) => {
    if (!sessionActiveRef.current) return;
    try {
      const res = await apiFetch<{ accounts: ConnectedAccount[] }>(`/api/deriv/accounts${sync ? '?sync=1' : ''}`);
      setAccounts(res.accounts || []);
    } catch {
      // ignore
    }
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const meRes = await apiFetch<{ user: UserProfile; accounts: ConnectedAccount[] }>('/api/auth/me');
      if (!meRes?.user) {
        sessionActiveRef.current = false;
        setToken(null);
        setUser(null);
        setLoadingAuth(false);
        return;
      }
      sessionActiveRef.current = true;
      setToken('session');
      setUser(meRes.user);
      setAccounts(meRes.accounts || []);

      const [ordRes, wlRes, notifRes, prefRes] = await Promise.all([
        apiFetch<{ orders: OrderRecord[] }>('/api/orders').catch(() => null),
        apiFetch<{ symbols: string[] }>('/api/watchlists').catch(() => null),
        apiFetch<{ notifications: NotificationItem[] }>('/api/notifications?limit=15').catch(() => null),
        apiFetch<WorkspacePreferences>('/api/workspace/preferences').catch(() => null),
      ]);
      if (ordRes) setOrders(ordRes.orders || []);
      if (wlRes) setWatchlist(wlRes.symbols || []);
      if (notifRes) setNotifications(notifRes.notifications || []);
      if (prefRes) setWorkspacePreferences(prefRes);

      if (meRes.user) {
        syncPendingPopups().catch(() => {});
      }

      if (
        meRes.user &&
        (meRes.accounts || []).length > 0 &&
        initialLiveSyncUserRef.current !== meRes.user.id
      ) {
        initialLiveSyncUserRef.current = meRes.user.id;
        const prevSnapshot = (meRes.accounts || []).map((a) => `${a.id}:${a.balance}`).join('|');
        apiFetch<{ accounts: ConnectedAccount[] }>('/api/deriv/accounts?sync=1')
          .then(async (syncRes) => {
            if (syncRes?.accounts) {
              setAccounts(syncRes.accounts);
              const nextSnapshot = syncRes.accounts.map((a) => `${a.id}:${a.balance}`).join('|');
              if (nextSnapshot !== prevSnapshot) {
                const freshMe = await apiFetch<{ user: UserProfile; accounts: ConnectedAccount[] }>(
                  '/api/auth/me'
                ).catch(() => null);
                if (freshMe?.user) {
                  setUser(freshMe.user);
                  if (freshMe.accounts) setAccounts(freshMe.accounts);
                }
              }
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      const status = (err as { status?: number } | null)?.status;
      if (status === 401 || status === 403) {
        setStoredToken(null);
        sessionActiveRef.current = false;
        setToken(null);
        setUser(null);
      }
    } finally {
      setLoadingAuth(false);
    }
  }, [syncPendingPopups]);

  const saveWorkspacePreferences = useCallback(async (patch: WorkspacePreferences) => {
    setWorkspacePreferences((prev) => ({
      layout: patch.layout !== undefined ? patch.layout : prev.layout,
      chartDrawings: patch.chartDrawings !== undefined ? patch.chartDrawings : prev.chartDrawings,
      chartIndicators: patch.chartIndicators !== undefined ? patch.chartIndicators : prev.chartIndicators,
    }));
    if (!sessionActiveRef.current) return;
    try {
      await apiFetch('/api/workspace/preferences', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
    } catch {
      // ignore transient error
    }
  }, []);

  const clearLegacySessionCaches = useCallback(() => {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && (k.startsWith('td_bot_session_') || k === 'td_loaded_bot')) {
          toRemove.push(k);
        }
      }
      toRemove.forEach((k) => sessionStorage.removeItem(k));
    } catch {
      // ignore storage errors
    }
  }, []);

  const loginWithToken = useCallback(
    async (_sessionSentinel?: string) => {
      clearLegacySessionCaches();
      setStoredToken(null);
      sessionActiveRef.current = true;
      setToken('session');
      await refreshAll();
    },
    [clearLegacySessionCaches, refreshAll]
  );

  const logout = useCallback(() => {
    initialLiveSyncUserRef.current = null;
    clearPendingDelayedToasts();
    dismissToast();
    persistentPopupsRef.current = [];
    setPersistentPopups([]);
    dismissedPopupKeysRef.current.clear();
    recentToastRefs.current.clear();
    lastPendingSyncAtRef.current = 0;
    clearLegacySessionCaches();
    setStoredToken(null);
    sessionActiveRef.current = false;
    setToken(null);
    setUser(null);
    setAccounts([]);
    setOrders([]);
    setWorkspacePreferences({});
    setBotTelemetryByMode({ real: null, demo: null });
    setTradingScope('options');
    setActiveCfdBucket('mt5_standard');
    setActiveConnectedAccountId(null);
    setActiveTab('home');
    apiFetch('/api/auth/logout', { method: 'POST', skipAuth: true }).catch(() => {});
  }, [clearLegacySessionCaches, clearPendingDelayedToasts, dismissToast, setActiveTab]);

  // Clean up OAuth redirect hash fragments and scrub any legacy URL parameters
  useEffect(() => {
    const hash = window.location.hash || '';
    if (hash === '#tab=home' || hash.includes('tab=home')) {
      setActiveTab('home');
      window.history.replaceState({}, '', window.location.pathname || '/');
    }
  }, [setActiveTab]);

  // Consume deep link query params (?tab=bot-builder&quantum=...) cleanly without exposing Quantum UI inside main site
  useEffect(() => {
    if (!user || !token) return;
    const isQuantumIsolated =
      typeof window !== 'undefined' &&
      ((window as unknown as { __QUANTUM_ISOLATED__?: boolean }).__QUANTUM_ISOLATED__ === true ||
        Boolean(publicSettings.global?.quantumIsolated));
    if (isQuantumIsolated) return;
    const params = new URLSearchParams(window.location.search || '');
    const tabParam = params.get('tab') as NavTab | null;
    const quantumParam = params.get('quantum');
    if (!tabParam && !quantumParam) return;
    window.history.replaceState({}, '', window.location.pathname || '/');
    if (quantumParam) {
      apiFetch<{ prediction: QuantumPrediction }>(`/api/quantum/predictions/${encodeURIComponent(quantumParam)}`)
        .then((res) => {
          const pred = res?.prediction;
          if (pred) {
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
          }
        })
        .catch(() => {})
        .finally(() => {
          setActiveTab(tabParam || 'bot-builder');
        });
      return;
    }
    if (tabParam) setActiveTab(tabParam);
  }, [user, token, setActiveTab, publicSettings.global?.quantumIsolated]);

  // Listen for popup postMessage from /api/deriv/oauth/callback
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        loginWithToken('session').then(() => {
          setActiveTab('home');
          showToast('DERIV account synced successfully', 'success');
        });
      } else if (event.data?.type === 'DERIV_OAUTH_ERROR') {
        showToast(event.data.error || 'DERIV OAuth cancelled', 'error');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [loginWithToken, setActiveTab, showToast]);

  useEffect(() => {
    fetchPublicSettingsOnly();
    refreshAll();
  }, [fetchPublicSettingsOnly, refreshAll]);

  useEffect(() => {
    if (!token) return;
    fetchMarketCatalog();
  }, [token, fetchMarketCatalog]);

  const activeSymbolsSignature = [
    selectedSymbol,
    ...orders.filter((o) => o.status === 'OPEN').map((o) => o.symbol),
  ]
    .filter(Boolean)
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .sort()
    .join(',');
  const activeSymbolsRef = useRef(activeSymbolsSignature);
  activeSymbolsRef.current = activeSymbolsSignature;
  const instrumentsRef = useRef(instruments);
  instrumentsRef.current = instruments;

  // Connect to /ws only when authenticated, with tab-scoped channels, visibility awareness & auto-reconnect
  useEffect(() => {
    if (!token) {
      setWsConnected(false);
      return;
    }

    let disposed = false;
    let reconnectAttempt = 0;
    let lastActivityAt = Date.now();
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const sendSubscriptions = (socket: WebSocket | null) => {
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      const syms = activeSymbolsRef.current.split(',').filter(Boolean);
      socket.send(JSON.stringify({ type: 'sync_symbols', symbols: syms }));
      socket.send(
        JSON.stringify({
          type: 'subscribe_channel',
          channel: 'exchange',
          enabled: activeTabRef.current === 'exchange',
        })
      );
    };

    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const hiddenParam = document.visibilityState === 'hidden' ? '&hidden=1' : '';
      const exchangeParam = activeTabRef.current === 'exchange' ? '&exchange=1' : '';
      const wsUrl = `${proto}//${window.location.host}/ws?v=1${hiddenParam}${exchangeParam}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        reconnectAttempt = 0;
        lastActivityAt = Date.now();
        setWsConnected(true);
        sendSubscriptions(ws);
        syncPendingPopups().catch(() => {});
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (
            document.visibilityState !== 'hidden' &&
            ws.readyState === WebSocket.OPEN &&
            Date.now() - lastActivityAt >= 35000
          ) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 40000);
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!disposed) {
          const base = Math.min(20000, 1500 * Math.pow(1.5, Math.min(6, reconnectAttempt++)));
          const jitter = Math.round(Math.random() * Math.min(1800, base * 0.25));
          reconnectTimer = setTimeout(connect, base + jitter);
        }
      };

      ws.onerror = () => {
        setWsConnected(false);
      };

      ws.onmessage = (ev) => {
        lastActivityAt = Date.now();
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'ticks_snapshot' && msg.ticks) {
            setTicks((prev) => {
              const next = { ...prev };
              for (const [sym, incoming] of Object.entries(msg.ticks as Record<string, TickData>)) {
                const cur = next[sym];
                if (!cur || cur.source !== 'deriv_ws' || (incoming.source === 'deriv_ws' && incoming.epoch >= cur.epoch)) {
                  next[sym] = incoming;
                }
              }
              return next;
            });
            setLastDerivTickAt(Date.now());
          } else if (msg.type === 'tick' && msg.tick) {
            const sym = msg.tick.symbol;
            const lastDirectTs = lastDirectTickTsRef.current[sym] || 0;
            const derivFresh = Date.now() - lastDirectTs < 3000;
            setTicks((prev) => {
              if (derivFresh && msg.tick.source !== 'deriv_ws') {
                return prev;
              }
              return { ...prev, [sym]: msg.tick };
            });
            setLastDerivTickAt(Date.now());
          } else if (msg.type === 'exchange_ticks' && Array.isArray(msg.pairs)) {
            setExchangePairs((prev) => {
              const incoming = msg.pairs as Array<{ pair: string; price: number; change24h: number; base?: string; quote?: string; volume24hM?: number; color?: string; sparkline?: number[] }>;
              if (prev.length === 0 && incoming.length > 0 && incoming[0].sparkline) {
                return incoming as ExchangePair[];
              }
              if (prev.length === 0) return prev;
              const byPair = new Map(incoming.map((x) => [x.pair, x]));
              return prev.map((existing) => {
                const u = byPair.get(existing.pair);
                if (!u) return existing;
                const nextPrice = Number(u.price);
                if (!Number.isFinite(nextPrice)) return existing;
                return {
                  ...existing,
                  price: nextPrice,
                  change24h: Number.isFinite(Number(u.change24h)) ? Number(u.change24h) : existing.change24h,
                  sparkline: Array.isArray(u.sparkline)
                    ? u.sparkline
                    : [...(existing.sparkline || []).slice(-11), nextPrice],
                };
              });
            });
          } else if (msg.type === 'balance_updated' && msg.data) {
            setUser((prev) =>
              prev
                ? {
                    ...prev,
                    virtual_workspace_balance:
                      msg.data.virtual_workspace_balance !== undefined
                        ? Number(msg.data.virtual_workspace_balance)
                        : prev.virtual_workspace_balance,
                    real_wallets: msg.data.real_wallets ?? msg.data.realWallets ?? prev.real_wallets,
                    demo_wallets: msg.data.demo_wallets ?? msg.data.demoWallets ?? prev.demo_wallets,
                    exchange_balances: msg.data.exchange_balances ?? prev.exchange_balances,
                    real_exchange_balances: msg.data.real_exchange_balances ?? prev.real_exchange_balances,
                  }
                : prev
            );
            refreshAccounts(false);
          } else if (msg.type === 'order_opened' && msg.data) {
            setOrders((prev) => [msg.data, ...prev.filter((o) => o.id !== msg.data.id)]);
          } else if (msg.type === 'bot_order_opened' && msg.data?.order) {
            const ord = msg.data.order;
            setOrders((prev) => [ord, ...prev.filter((o) => o.id !== ord.id)]);
            if (msg.data.telemetry) {
              const tel = msg.data.telemetry as BotTelemetry;
              const mode = tel.accountMode === 'real' ? 'real' : 'demo';
              setBotTelemetryByMode((prev) => ({ ...prev, [mode]: tel }));
            }
          } else if (msg.type === 'bot_status' && msg.data) {
            const tel = msg.data as BotTelemetry;
            const mode = tel.accountMode === 'real' ? 'real' : 'demo';
            setBotTelemetryByMode((prev) => ({ ...prev, [mode]: tel }));
          } else if (msg.type === 'order_updated' && msg.data) {
            setOrders((prev) =>
              prev.map((o) =>
                o.id === msg.data.id
                  ? {
                      ...o,
                      current_price:
                        msg.data.current_price !== undefined ? Number(msg.data.current_price) : o.current_price,
                      pnl: msg.data.pnl !== undefined ? Number(msg.data.pnl) : o.pnl,
                      sl_price: msg.data.sl_price !== undefined ? msg.data.sl_price : o.sl_price,
                      tp_price: msg.data.tp_price !== undefined ? msg.data.tp_price : o.tp_price,
                      sl_usd: msg.data.sl_usd !== undefined ? msg.data.sl_usd : o.sl_usd,
                      tp_usd: msg.data.tp_usd !== undefined ? msg.data.tp_usd : o.tp_usd,
                    }
                  : o
              )
            );
          } else if (msg.type === 'order_closed' && msg.data) {
            setOrders((prev) => prev.map((o) => (o.id === msg.data.id ? msg.data : o)));
          } else if (msg.type === 'account_updated') {
            refreshAccounts(false);
            apiFetch<{ user: UserProfile }>('/api/auth/me')
              .then((me) => {
                if (me?.user) setUser(me.user);
              })
              .catch(() => {});
          } else if (msg.type === 'alert_triggered' && msg.data) {
            showToast(`Alert: ${msg.data.symbol} @ ${msg.data.triggerPrice}`, 'info');
            apiFetch<{ notifications: NotificationItem[] }>('/api/notifications?limit=15')
              .then((n) => setNotifications(n.notifications || []))
              .catch(() => {});
          } else if (msg.type === 'cashier_notification' && msg.data) {
            showToast({
              type: msg.data.type || 'info',
              variant: msg.data.variant,
              persistent: msg.data.persistent ?? true,
              ledgerId: msg.data.ledgerId,
              appLabel: msg.data.appLabel,
              senderName: msg.data.senderName,
              merchantName: msg.data.merchantName,
              accountRef: msg.data.accountRef,
              title: msg.data.title,
              message: msg.data.message,
              smsBody: msg.data.smsBody,
              mpesaCode: msg.data.mpesaCode,
              counterpartyPhone: msg.data.counterpartyPhone,
              amountText: msg.data.amountText,
              amountUsdText: msg.data.amountUsdText,
              timeLabel: msg.data.timeLabel,
              reference: msg.data.reference,
              openMpesaChat: msg.data.openMpesaChat ?? true,
              actionTab: msg.data.actionTab || 'portfolio',
              delayMs: msg.data.delayMs ?? 20000,
              durationMs: msg.data.durationMs ?? 0,
            });
            window.dispatchEvent(new CustomEvent('td:mpesa_ledger_updated', { detail: msg.data }));
            window.dispatchEvent(new CustomEvent('td:pending_withdrawals_updated', { detail: msg.data }));
            apiFetch<{ notifications: NotificationItem[] }>('/api/notifications?limit=15')
              .then((n) => setNotifications(n.notifications || []))
              .catch(() => {});
          } else if (msg.type === 'pending_withdrawals_updated') {
            window.dispatchEvent(new CustomEvent('td:pending_withdrawals_updated', { detail: msg.data }));
          } else if (msg.type === 'quantum_prediction' && msg.data) {
            window.dispatchEvent(new CustomEvent('td:quantum_prediction', { detail: msg.data }));
          }
        } catch {
          // ignore
        }
      };
    };

    connect();

    const onVisibility = () => {
      const hidden = document.visibilityState === 'hidden';
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'visibility', hidden }));
      }
      if (!hidden) {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          connect();
        } else {
          sendSubscriptions(wsRef.current);
          syncPendingPopups().catch(() => {});
        }
      }
    };
    const onOnline = () => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        connect();
      } else {
        sendSubscriptions(wsRef.current);
      }
      syncPendingPopups(true).catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      try {
        wsRef.current?.close();
      } catch {
        // ignore
      }
    };
  }, [token, refreshAccounts, showToast, syncPendingPopups]);

  useEffect(() => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'subscribe_channel',
        channel: 'exchange',
        enabled: activeTab === 'exchange',
      })
    );
  }, [activeTab, wsConnected]);

  const modeAccounts = accounts.filter((a) =>
    accountMode === 'demo' ? Boolean(a.is_virtual) : !a.is_virtual
  );
  const activeConnectedAccount =
    tradingScope === 'cfd'
      ? (() => {
          const cfdModeAccs = modeAccounts.filter(
            (a) => a.status === 'active' && isCfdConnectedAccount(a)
          );
          const byId = activeConnectedAccountId
            ? cfdModeAccs.find((a) => a.id === activeConnectedAccountId)
            : undefined;
          if (byId) return byId;
          const bucketMatches = cfdModeAccs.filter(
            (a) => getCfdAccountBucket(a) === activeCfdBucket
          );
          const pool = bucketMatches.length > 0 ? bucketMatches : cfdModeAccs;
          return (
            pool.find((a) => Number(a.balance || 0) > 0) ||
            pool.find((a) => String(a.account_type || '').toLowerCase().includes('standard 3')) ||
            pool[0] ||
            null
          );
        })()
      : (() => {
          const optModeAccs = modeAccounts.filter(
            (a) => a.status === 'active' && !isCfdConnectedAccount(a)
          );
          const byId = activeConnectedAccountId
            ? optModeAccs.find((a) => a.id === activeConnectedAccountId)
            : undefined;
          return byId || optModeAccs[0] || null;
        })();

  const isDbLocked = isTradingModeDbLocked(user, accounts, accountMode, activeConnectedAccount);

  // Direct multiplexed browser Deriv WS live feed when authenticated & unlocked,
  // OR simulated mock tick generator when authenticated & DB is locked by Admin
  useEffect(() => {
    if (!token) {
      try {
        directWsRef.current?.close();
      } catch {
        // ignore
      }
      directWsRef.current = null;
      directSubscribedRef.current.clear();
      return;
    }

    if (isDbLocked) {
      try {
        directWsRef.current?.close();
      } catch {
        // ignore
      }
      directWsRef.current = null;
      directSubscribedRef.current.clear();

      const mockTimer = setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        const syms = activeSymbolsRef.current.split(',').filter(Boolean);
        if (syms.length === 0) return;
        const nowEpoch = Math.floor(Date.now() / 1000);
        const instList = instrumentsRef.current;
        setTicks((prev) => {
          const next = { ...prev };
          for (const sym of syms) {
            const inst = instList.find((i) => i.symbol === sym);
            const cur = next[sym]?.quote ?? inst?.price ?? 1000;
            const pip = next[sym]?.pipSize ?? inst?.pip_size ?? 0.01;
            const dec = pip < 0.0001 ? 5 : pip < 0.001 ? 4 : pip < 0.01 ? 3 : 2;
            const step = Math.max(pip * 3, cur * 0.00018);
            const nextQuote = Number(Math.max(pip * 10, cur + (Math.random() - 0.5) * 2 * step).toFixed(dec));
            const spread = inst?.spread ?? pip * 10;
            next[sym] = {
              symbol: sym,
              quote: nextQuote,
              bid: Number((nextQuote - spread / 2).toFixed(dec)),
              ask: Number((nextQuote + spread / 2).toFixed(dec)),
              epoch: nowEpoch,
              pipSize: pip,
              source: 'live_pulse',
            };
          }
          return next;
        });
        setLastDerivTickAt(Date.now());
      }, 900);

      return () => clearInterval(mockTimer);
    }

    let disposed = false;
    let directAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const pushSubscriptions = (ws: WebSocket | null) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const wanted = Array.from(new Set(activeSymbolsRef.current.split(',').filter(Boolean)));
      for (const sym of wanted) {
        if (!directSubscribedRef.current.has(sym)) {
          directSubscribedRef.current.add(sym);
          ws.send(JSON.stringify({ ticks: sym, subscribe: 1 }));
        }
      }
    };

    const isDocHidden = () => document.visibilityState === 'hidden';

    const connectDirect = () => {
      if (disposed || isDocHidden()) return;
      try {
        const ws = new WebSocket(
          `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(getClientDerivAppId())}&l=EN&brand=deriv`
        );
        directWsRef.current = ws;

        ws.onopen = () => {
          if (disposed || isDocHidden()) {
            ws.close();
            return;
          }
          directAttempt = 0;
          directSubscribedRef.current.clear();
          pushSubscriptions(ws);
          if (pingTimer) clearInterval(pingTimer);
          pingTimer = setInterval(() => {
            if (document.visibilityState !== 'hidden' && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ ping: 1 }));
            }
          }, 40000);
        };

        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.msg_type === 'tick' && msg.tick) {
              const t = msg.tick;
              const quote = Number(t.quote);
              const pipSize = Number(t.pip_size || 0.01);
              const epoch = Number(t.epoch || Math.floor(Date.now() / 1000));
              if (!Number.isFinite(quote)) return;
              const tickObj: TickData = {
                symbol: t.symbol,
                quote,
                bid: t.bid ? Number(t.bid) : quote,
                ask: t.ask ? Number(t.ask) : quote,
                epoch,
                pipSize,
                source: 'deriv_ws',
              };
              lastDirectTickTsRef.current[t.symbol] = Date.now();
              setTicks((prev) => ({ ...prev, [t.symbol]: tickObj }));
              setLastDerivTickAt(Date.now());
              setWsConnected(true);
            }
          } catch {
            // ignore
          }
        };

        ws.onclose = () => {
          directSubscribedRef.current.clear();
          if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
          }
          if (!disposed && !isDocHidden()) {
            const base = Math.min(25000, 3000 * Math.pow(1.5, Math.min(6, directAttempt++)));
            const jitter = Math.round(Math.random() * Math.min(2200, base * 0.25));
            reconnectTimer = setTimeout(connectDirect, base + jitter);
          }
        };
      } catch {
        if (!disposed && !isDocHidden()) {
          const base = Math.min(25000, 3000 * Math.pow(1.5, Math.min(6, directAttempt++)));
          const jitter = Math.round(Math.random() * Math.min(2200, base * 0.25));
          reconnectTimer = setTimeout(connectDirect, base + jitter);
        }
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        try {
          directWsRef.current?.close();
        } catch {
          // ignore
        }
      } else if (!disposed && (!directWsRef.current || directWsRef.current.readyState !== WebSocket.OPEN)) {
        connectDirect();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    connectDirect();
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      directSubscribedRef.current.clear();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      try {
        directWsRef.current?.close();
      } catch {
        // ignore
      }
    };
  }, [token, isDbLocked]);

  useEffect(() => {
    const syms = activeSymbolsSignature.split(',').filter(Boolean);
    const wantedSet = new Set(syms);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'sync_symbols', symbols: syms }));
    }
    if (directWsRef.current && directWsRef.current.readyState === WebSocket.OPEN) {
      const removed = Array.from(directSubscribedRef.current).filter((s) => !wantedSet.has(s));
      if (removed.length > 0) {
        directWsRef.current.send(JSON.stringify({ forget_all: 'ticks' }));
        directSubscribedRef.current.clear();
      }
      for (const sym of syms) {
        if (!directSubscribedRef.current.has(sym)) {
          directSubscribedRef.current.add(sym);
          directWsRef.current.send(JSON.stringify({ ticks: sym, subscribe: 1 }));
        }
      }
    }
  }, [activeSymbolsSignature]);

  const launchDerivOAuth = useCallback(
    async (prompt: 'login' | 'registration' = 'login') => {
      try {
        const origin = window.location.origin;
        const endpoint = token
          ? `/api/deriv/oauth-url?origin=${encodeURIComponent(origin)}`
          : `/api/deriv/oauth-url/public?prompt=${prompt}&origin=${encodeURIComponent(origin)}`;
        const { url } = await apiFetch<{ url: string }>(endpoint, { skipAuth: !token });
        if (window.self === window.top) {
          window.location.assign(url);
          return;
        }
        try {
          if (window.top) {
            window.top.location.href = url;
            return;
          }
        } catch {
          // cross-origin iframe fallback to popup
        }
        const popup = window.open(url, 'deriv_oauth', 'width=540,height=720');
        if (!popup) {
          window.location.assign(url);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to launch DERIV OAuth2', 'error');
      }
    },
    [token, showToast]
  );

  const toggleWatchlist = useCallback(
    async (symbol: string) => {
      const exists = watchlist.includes(symbol);
      const res = exists
        ? await apiFetch<{ symbols: string[] }>(`/api/watchlists/${encodeURIComponent(symbol)}`, { method: 'DELETE' })
        : await apiFetch<{ symbols: string[] }>('/api/watchlists', {
            method: 'POST',
            body: JSON.stringify({ symbol }),
          });
      setWatchlist(res.symbols || []);
    },
    [watchlist]
  );

  const markNotificationRead = useCallback(async (id: number | 'all') => {
    await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
    setNotifications((prev) =>
      prev.map((n) => (id === 'all' || n.id === id ? { ...n, is_read: 1 } : n))
    );
  }, []);

  const kesRate = Number(publicSettings.global?.kesRate || 130.0);

  const formatMoney = useCallback(
    (usdAmount: number, opts?: { hideable?: boolean; currencyOverride?: string }) => {
      if (opts?.hideable && hideBalances) {
        return '*****';
      }
      if (opts?.currencyOverride && opts.currencyOverride !== 'USD') {
        return `${Number(usdAmount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${opts.currencyOverride}`;
      }
      if (currencyDisplay === 'KSH') {
        const ksh = usdAmount * kesRate;
        return `KSh ${ksh.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      }
      return `${usdAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`;
    },
    [hideBalances, currencyDisplay, kesRate]
  );

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  return (
    <AppContext.Provider
      value={{
        token,
        user,
        accounts,
        accountMode,
        setAccountMode,
        tradingScope,
        setTradingScope,
        activeCfdBucket,
        setActiveCfdBucket,
        openCfdTrade,
        activeConnectedAccount,
        setActiveConnectedAccountId,
        isDbLocked,
        currencyDisplay,
        setCurrencyDisplay,
        hideBalances,
        setHideBalances,
        theme,
        toggleTheme,
        activeTab,
        setActiveTab,
        selectedSymbol,
        setSelectedSymbol,
        tradePreset,
        setTradePreset,
        ticks,
        wsConnected,
        lastDerivTickAt,
        botTelemetryByMode,
        setBotTelemetryForMode,
        instruments,
        exchangePairs,
        orders,
        watchlist,
        notifications,
        unreadCount,
        publicSettings,
        kesRate,
        loadingAuth,
        workspacePreferences,
        saveWorkspacePreferences,
        adminGateOpen,
        setAdminGateOpen,
        openAdminPortal,
        searchOpen,
        setSearchOpen,
        openSearch,
        amyOpen,
        setAmyOpen,
        openAskAmy,
        mpesaChatOpen,
        setMpesaChatOpen,
        openMpesaMessages,
        registerLogoTap,
        registerHomeTap,
        formatMoney,
        refreshAll,
        refreshOrders,
        refreshAccounts,
        toggleWatchlist,
        markNotificationRead,
        loginWithToken,
        logout,
        launchDerivOAuth,
        toast,
        persistentToast: persistentPopups[0] || null,
        persistentQueueCount: persistentPopups.length,
        showToast,
        dismissToast,
        dismissPersistentPopup,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
