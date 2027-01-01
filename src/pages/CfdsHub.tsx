import React, { useState, useEffect, useRef } from 'react';
import {
  CandlestickChart,
  X,
  Check,
  ArrowLeft,
  Eye,
  EyeOff,
  Plus,
  RotateCcw,
  MoreHorizontal,
  Receipt,
  ArrowLeftRight,
  RotateCw,
  Smartphone,
  Globe,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiFetch } from '../lib/api';
import {
  getCanonicalBalances,
  getCfdAccountBucket,
  getEffectiveCfdBalance,
  type CfdBucket,
} from '../lib/balances';
import { Mt5Badge, CTraderBadge } from '../components/DerivBadges';
import { DepositSheet, TransferScreen } from '../components/CashierFlows';

function formatBrokerDisplayName(raw?: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.toUpperCase() === 'DERIV SVG LLC') {
    return 'Deriv SVG LLC';
  }
  return trimmed;
}

function isPlaceholderCfdLogin(loginId?: string | null): boolean {
  const val = String(loginId || '').trim().toUpperCase();
  return !val || val.startsWith('TRADE-DERIV-CFD') || /^TD[0-9A-Z_-]*$/.test(val);
}

interface SelectedCfdDetail {
  code: 'STD' | 'SWF' | 'GOLD' | 'FIN' | 'ZRS' | 'cT';
  title: string;
  bucket: CfdBucket;
  accountId: number | null;
  defaultLoginId: string;
  isWalletFallback?: boolean;
}

export const CfdsHub: React.FC = () => {
  const {
    user,
    accounts,
    accountMode,
    setAccountMode,
    hideBalances,
    setHideBalances,
    orders,
    currencyDisplay,
    kesRate,
    formatMoney,
    refreshAccounts,
    refreshAll,
    openCfdTrade,
    setSelectedSymbol,
    showToast,
  } = useApp();

  const [compareOpen, setCompareOpen] = useState(false);
  const [activating, setActivating] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<SelectedCfdDetail | null>(null);
  const [detailsModalOpen, setDetailsModalOpen] = useState(false);
  const [resettingDemo, setResettingDemo] = useState(false);
  const [refreshingBalance, setRefreshingBalance] = useState(false);
  const [featuredSlide, setFeaturedSlide] = useState<0 | 1>(0);
  const [featuredPaused, setFeaturedPaused] = useState(false);
  const featuredTouchStartX = useRef<number | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [depositOpen, setDepositOpen] = useState(false);
  const [tradeSheetOpen, setTradeSheetOpen] = useState(false);
  const [tradeSheetSource, setTradeSheetSource] = useState<'hero' | 'detail'>('hero');
  const [tradeSheetPlatform, setTradeSheetPlatform] = useState<'mt5' | 'ctrader'>('mt5');
  const [tradeSheetSelectedKey, setTradeSheetSelectedKey] = useState<string | null>(null);
  const [metat5Config, setMetat5Config] = useState<{
    enabled: boolean;
    terminalUrl: string;
    status: 'available' | 'unavailable' | 'error';
    brokerName?: string;
    realServer?: string;
    demoServer?: string;
    realServerRegion?: string;
    demoServerRegion?: string;
  } | null>(null);
  const [wakingBroker, setWakingBroker] = useState(false);
  const launchingMetat5Ref = useRef(false);

  useEffect(() => {
    if (!user?.id) {
      setMetat5Config(null);
      setWakingBroker(false);
      return;
    }
    let active = true;
    apiFetch<{
      ok?: boolean;
      enabled?: boolean;
      status?: string;
      terminalUrl?: string;
      broker?: {
        brokerName?: string;
        companyName?: string;
        realServer?: string;
        demoServer?: string;
        realServerRegion?: string;
        demoServerRegion?: string;
      };
    }>('/api/integrations/metat5/config', {
      retryOnColdStart: true,
      maxRetries: 3,
      onWaking: () => {
        if (active) setWakingBroker(true);
      },
    })
      .then((res) => {
        if (!active) return;
        setWakingBroker(false);
        const enabled = Boolean(res?.enabled && res?.terminalUrl);
        setMetat5Config({
          enabled,
          terminalUrl: String(res?.terminalUrl || ''),
          status: enabled ? 'available' : 'unavailable',
          brokerName: res?.broker?.brokerName || res?.broker?.companyName,
          realServer: res?.broker?.realServer,
          demoServer: res?.broker?.demoServer,
          realServerRegion: res?.broker?.realServerRegion,
          demoServerRegion: res?.broker?.demoServerRegion,
        });
      })
      .catch(() => {
        if (!active) return;
        setWakingBroker(false);
        setMetat5Config({ enabled: false, terminalUrl: '', status: 'error' });
      });
    return () => {
      active = false;
    };
  }, [user?.id]);

  const launchCfdOrMetat5 = async (params: {
    bucket: CfdBucket;
    accountId: number | null;
    accountRef?: string | null;
  }) => {
    if (launchingMetat5Ref.current) return;
    launchingMetat5Ref.current = true;
    try {
      const cleanRef =
        params.accountRef && /^MT5A_[A-F0-9]{12,32}$/i.test(params.accountRef.trim())
          ? params.accountRef.trim().toUpperCase()
          : undefined;
      const wantedClass = accountMode === 'demo' ? 'demo' : 'real';
      const defaultServer = wantedClass === 'demo' ? 'Deriv-Demo' : metat5Config?.realServer || 'Deriv-Server-02';
      let numericLogin = '';
      let resolvedServer = defaultServer;

      try {
        const sessionQs = new URLSearchParams({ mode: wantedClass });
        if (cleanRef) sessionQs.set('accountRef', cleanRef);
        const sessRes = await apiFetch<{
          ok?: boolean;
          authenticated?: boolean;
          accounts?: Array<{
            accountNumber: string;
            serverName: string;
            classification: string;
            linkedMetaT5Ref?: string | null;
          }>;
          activeAccount?: {
            accountNumber: string;
            serverName: string;
            classification: string;
            linkedMetaT5Ref?: string | null;
          } | null;
        }>(`/api/terminal/auth/session?${sessionQs.toString()}`).catch(() => null);

        if (sessRes?.authenticated) {
          const matchedAcc =
            (cleanRef
              ? sessRes.accounts?.find((a) => String(a.linkedMetaT5Ref || '').toUpperCase() === cleanRef)
              : null) ||
            sessRes.accounts?.find((a) => a.classification === wantedClass) ||
            sessRes.activeAccount ||
            null;
          if (matchedAcc?.accountNumber && /^\d{6,12}$/.test(String(matchedAcc.accountNumber).trim())) {
            numericLogin = String(matchedAcc.accountNumber).trim();
          }
          if (matchedAcc?.serverName) {
            resolvedServer = String(matchedAcc.serverName).trim();
          }
        }
      } catch {
        // continue with deterministic numeric login resolution below
      }

      if (!numericLogin && params.accountId) {
        const foundCard = accounts.find((a) => a.id === params.accountId);
        const rawDigits = String(foundCard?.deriv_account_id || foundCard?.deriv_login_id || '').replace(/\D+/g, '');
        if (rawDigits.length >= 6) numericLogin = rawDigits.slice(-8);
      }

      const qs = new URLSearchParams();
      if (numericLogin) qs.set('account', numericLogin);
      if (resolvedServer) qs.set('server', resolvedServer);
      qs.set('mode', wantedClass);
      qs.set('promptLogin', '1');
      window.location.assign(`/terminal?${qs.toString()}`);
      return;
    } catch (err) {
      setWakingBroker(false);
      showToast(err instanceof Error ? err.message : 'Unable to open trading terminal', 'error');
    } finally {
      launchingMetat5Ref.current = false;
    }
  };

  useEffect(() => {
    if (featuredPaused) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      setFeaturedSlide((prev) => (prev === 0 ? 1 : 0));
    }, 4200);
    return () => clearInterval(id);
  }, [featuredPaused]);

  // Auto-sync balances whenever user returns to CFDs Hub (e.g., from /terminal after trading)
  useEffect(() => {
    if (!user?.id) return;
    let lastSyncAt = Date.now();
    const syncNow = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastSyncAt < 800) return;
      lastSyncAt = now;
      void refreshAccounts(false);
    };
    void refreshAccounts(false);
    window.addEventListener('focus', syncNow);
    document.addEventListener('visibilitychange', syncNow);
    return () => {
      window.removeEventListener('focus', syncNow);
      document.removeEventListener('visibilitychange', syncNow);
    };
  }, [user?.id, refreshAccounts]);

  const demoEnsuredRef = useRef(false);
  useEffect(() => {
    if (!user?.id || accountMode !== 'demo' || demoEnsuredRef.current) return;
    const hasBoundDemo = accounts.some(
      (a) =>
        a.status === 'active' &&
        Boolean(a.is_virtual) &&
        /^MT5A_[A-F0-9]{12,32}$/i.test(String(a.metat5_account_ref || '').trim())
    );
    if (hasBoundDemo) {
      demoEnsuredRef.current = true;
      return;
    }
    demoEnsuredRef.current = true;
    apiFetch<{ ok?: boolean }>('/api/integrations/metat5/accounts/demo/ensure', {
      method: 'POST',
    })
      .then((res) => {
        if (res?.ok) {
          void refreshAccounts(true);
        }
      })
      .catch(() => {
        demoEnsuredRef.current = false;
      });
  }, [user?.id, accountMode, accounts, refreshAccounts]);

  const rawCfdAccounts = accounts.filter(
    (a) =>
      a.status === 'active' &&
      (a.platform?.includes('mt5') || a.platform === 'ctrader') &&
      (accountMode === 'demo' ? Boolean(a.is_virtual) : !a.is_virtual)
  );
  // Suppress duplicate or placeholder unmapped CFD rows (TRADE-DERIV-CFD / TD...) when an active MT5A_ binding already exists
  const seenAccountRefs = new Set<string>();
  const boundBuckets = new Set<CfdBucket>();
  for (const a of rawCfdAccounts) {
    const ref = String(a.metat5_account_ref || '').trim().toUpperCase();
    if (/^MT5A_[A-F0-9]{12,32}$/.test(ref)) {
      boundBuckets.add(getCfdAccountBucket(a));
    }
  }
  const cfdAccounts = rawCfdAccounts.filter((a) => {
    const ref = String(a.metat5_account_ref || '').trim().toUpperCase();
    if (/^MT5A_[A-F0-9]{12,32}$/.test(ref)) {
      if (seenAccountRefs.has(ref)) return false;
      seenAccountRefs.add(ref);
      return true;
    }
    if (boundBuckets.has(getCfdAccountBucket(a)) && isPlaceholderCfdLogin(a.deriv_account_id || a.deriv_login_id)) {
      return false;
    }
    return true;
  });

  const {
    mt5StdBal: stdWalletBal,
    mt5GoldBal: goldWalletBal,
    cfdsTotalBal: totalValue,
  } = getCanonicalBalances(user, accounts, accountMode, null, 'cfd');

  const getDisplayedCfdCardBalance = (acc: {
    id: number;
    account_type?: string;
    platform?: string;
    balance?: number;
    metat5_account_ref?: string | null;
    allocated_balance?: number | null;
    equity?: number | null;
    balance_locked_by_admin?: boolean;
  }) => {
    const effective = getEffectiveCfdBalance(acc);
    const hasBinding = Boolean(
      acc.metat5_account_ref &&
        /^MT5A_[A-F0-9]{12,32}$/i.test(String(acc.metat5_account_ref).trim()) &&
        acc.allocated_balance !== null &&
        acc.allocated_balance !== undefined &&
        Number.isFinite(Number(acc.allocated_balance))
    );
    if (effective > 0 || acc.balance_locked_by_admin || hasBinding) return effective;
    const bucket = getCfdAccountBucket(acc);
    const bucketAccs = cfdAccounts.filter((a) => getCfdAccountBucket(a) === bucket);
    const bucketSum = bucketAccs.reduce((s, a) => s + getEffectiveCfdBalance(a), 0);
    if (bucketSum === 0) {
      return bucket === 'mt5_gold' ? goldWalletBal : stdWalletBal;
    }
    return effective;
  };

  const renderSplitMoney = (usdAmount: number, hero = false) => {
    if (hideBalances) {
      return (
        <span
          className={`font-mono-num font-bold tracking-widest ${
            hero ? 'text-[22px] text-white' : 'text-[14px] text-[#111319] dark:text-white'
          }`}
        >
          *****
        </span>
      );
    }
    const isKsh = currencyDisplay === 'KSH';
    const val = isKsh ? usdAmount * kesRate : usdAmount;
    const formatted = val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const unit = isKsh ? 'KSH' : 'USD';
    if (hero) {
      return (
        <span className="font-display text-[26px] sm:text-[30px] font-bold tracking-tight tabular-nums text-white">
          {formatted} {unit}
        </span>
      );
    }
    return (
      <span className="inline-flex items-baseline gap-1 tabular-nums">
        <span className="text-[16px] font-bold text-[#111319] dark:text-white">{formatted}</span>
        <span className="text-[11px] font-normal text-[#6B7280] dark:text-[#8E95A2]">{unit}</span>
      </span>
    );
  };

  const handleActivate = async (accountType: string, platform = 'mt5') => {
    setActivating(accountType);
    try {
      await apiFetch('/api/account/create-trading-account', {
        method: 'POST',
        body: JSON.stringify({
          account_type: accountType,
          platform,
          is_virtual: accountMode === 'demo',
          currency: 'USD',
        }),
      });
      await refreshAccounts(false);
      showToast(`${accountType} (${accountMode}) account activated`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Activation failed', 'error');
    } finally {
      setActivating(null);
    }
  };

  const liveDetail = selectedDetail
    ? (() => {
        const matchedAcc =
          (selectedDetail.accountId && selectedDetail.accountId > 0
            ? cfdAccounts.find((a) => a.id === selectedDetail.accountId)
            : null) ||
          cfdAccounts.find(
            (a) => String(a.account_type || '').toLowerCase() === selectedDetail.title.toLowerCase()
          ) ||
          null;
        const isDemo = accountMode === 'demo';
        const balance = matchedAcc
          ? getDisplayedCfdCardBalance(matchedAcc)
          : selectedDetail.isWalletFallback
            ? selectedDetail.bucket === 'mt5_gold'
              ? goldWalletBal
              : stdWalletBal
            : 0;
        return {
          ...selectedDetail,
          accountId: matchedAcc?.id ?? (selectedDetail.accountId && selectedDetail.accountId > 0 ? selectedDetail.accountId : null),
          balance,
          server: isDemo
            ? metat5Config?.demoServer || 'Deriv-Demo'
            : metat5Config?.realServer || 'Deriv-Server-02',
          loginId: matchedAcc?.deriv_account_id || selectedDetail.defaultLoginId,
          metat5AccountRef: matchedAcc?.metat5_account_ref || null,
          leverage: matchedAcc?.leverage
            ? `1:${matchedAcc.leverage}`
            : selectedDetail.code === 'GOLD'
              ? '1:500'
              : '1:1000',
          isDemo,
        };
      })()
    : null;

  const handleRefreshBalance = async () => {
    if (refreshingBalance) return;
    setRefreshingBalance(true);
    try {
      await refreshAccounts(true);
      await refreshAll();
    } finally {
      setRefreshingBalance(false);
    }
  };

  const handleResetDemo = async () => {
    setResettingDemo(true);
    try {
      await apiFetch('/api/orders/reset-balance', {
        method: 'POST',
        body: JSON.stringify({
          accountMode: 'demo',
          target: liveDetail ? liveDetail.bucket : 'cfd',
          accountId: liveDetail?.accountId || undefined,
        }),
      });
      await refreshAll();
      showToast('Demo balance reset successfully', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to reset demo balance', 'error');
    } finally {
      setResettingDemo(false);
    }
  };

  const openDetailForAccount = (
    name: string,
    code: SelectedCfdDetail['code'],
    accountId: number | null,
    loginId: string,
    isWalletFallback = false
  ) => {
    const bucket: CfdBucket = code === 'GOLD' || code === 'SWF' || code === 'cT' ? 'mt5_gold' : 'mt5_standard';
    setSelectedDetail({
      code,
      title: name,
      bucket,
      accountId: accountId && accountId > 0 ? accountId : null,
      defaultLoginId: loginId,
      isWalletFallback,
    });
  };

  if (liveDetail) {
    const accountOrders = orders
      .filter(
        (o) =>
          (o.account_mode || (o.execution_mode === 'deriv' ? 'real' : 'demo')) === accountMode &&
          (o.wallet_bucket === 'mt5_standard' || o.wallet_bucket === 'mt5_gold')
      )
      .slice(0, 12);
    return (
      <div className="min-h-[82vh] bg-white dark:bg-[#0E0F13] text-[#111319] dark:text-white">
        <div className="max-w-3xl mx-auto px-5 pt-5 pb-12">
          <div className="flex items-center justify-between mb-8">
            <button
              type="button"
              onClick={() => setSelectedDetail(null)}
              className="w-10 h-10 rounded-full bg-[#F4F5F7] dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 flex items-center justify-center cursor-pointer"
              aria-label="Back to CFDs"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => setHideBalances(!hideBalances)}
              className="w-10 h-10 rounded-full bg-[#F4F5F7] dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 flex items-center justify-center cursor-pointer"
              aria-label="Toggle balance visibility"
            >
              {hideBalances ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          <div className="flex flex-col items-center text-center pb-8 border-b border-slate-200 dark:border-white/10">
            <div className="mb-5">
              {liveDetail.code === 'cT' ? (
                <CTraderBadge />
              ) : (
                <Mt5Badge variant={liveDetail.code} size="lg" />
              )}
            </div>

            <div className="inline-flex items-center justify-center gap-2">
              <p className="font-mono-num text-3xl sm:text-4xl font-bold">
                {formatMoney(liveDetail.balance, { hideable: true })}
              </p>
              <button
                type="button"
                aria-label="Refresh balance"
                disabled={refreshingBalance}
                onClick={handleRefreshBalance}
                className="p-1.5 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-500 dark:text-[#C7CDD6] cursor-pointer"
              >
                <RotateCw className={`w-4 h-4 ${refreshingBalance ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="flex items-center gap-2 mt-2">
              <span className="text-sm text-[#525866] dark:text-slate-300">{liveDetail.title}</span>
              {liveDetail.isDemo && (
                <span className="px-2 py-0.5 rounded border border-slate-300 dark:border-white/25 text-[10px] font-semibold text-[#525866] dark:text-slate-300">
                  Demo
                </span>
              )}
            </div>

            <div className="flex items-center justify-center gap-10 mt-8">
              {!liveDetail.isDemo && (
                <button
                  type="button"
                  onClick={() => setDepositOpen(true)}
                  className="flex flex-col items-center gap-2 cursor-pointer"
                >
                  <span className="w-12 h-12 rounded-full bg-[#FF444F] hover:bg-[#E63946] flex items-center justify-center">
                    <Plus className="w-5 h-5 text-white" />
                  </span>
                  <span className="text-xs font-medium">Deposit</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setTradeSheetSource('detail');
                  setTradeSheetPlatform(liveDetail.code === 'cT' ? 'ctrader' : 'mt5');
                  setTradeSheetSelectedKey(`${liveDetail.bucket}:${liveDetail.accountId ?? 'wallet'}`);
                  setTradeSheetOpen(true);
                }}
                className="flex flex-col items-center gap-2 cursor-pointer"
              >
                <span
                  className={`w-12 h-12 rounded-full flex items-center justify-center ${
                    liveDetail.isDemo
                      ? 'bg-[#FF444F] hover:bg-[#E63946] text-white'
                      : 'border border-slate-300 dark:border-white/30 hover:bg-black/5 dark:hover:bg-white/10 text-[#111319] dark:text-white'
                  }`}
                >
                  <CandlestickChart className="w-5 h-5" />
                </span>
                <span className="text-xs font-medium">Trade</span>
              </button>

              {liveDetail.isDemo && (
                <button
                  type="button"
                  disabled={resettingDemo}
                  onClick={handleResetDemo}
                  className="flex flex-col items-center gap-2 cursor-pointer"
                >
                  <span className="w-12 h-12 rounded-full border border-slate-300 dark:border-white/30 hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-center">
                    <RotateCcw className={`w-5 h-5 ${resettingDemo ? 'animate-spin' : ''}`} />
                  </span>
                  <span className="text-xs font-medium">Reset balance</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setDetailsModalOpen(true)}
                className="flex flex-col items-center gap-2 cursor-pointer"
              >
                <span className="w-12 h-12 rounded-full border border-slate-300 dark:border-white/30 hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-center">
                  <MoreHorizontal className="w-5 h-5" />
                </span>
                <span className="text-xs font-medium">Details</span>
              </button>
            </div>
          </div>

          <div className="pt-8">
            <h3 className="text-[15px] font-bold text-[#111319] dark:text-white mb-4">Transactions</h3>
            {accountOrders.length === 0 ? (
              <div className="py-4 space-y-4">
                <div className="flex items-center justify-between text-xs border-b border-slate-200 dark:border-white/10 pb-3">
                  <div className="flex items-center gap-3">
                    <span className="w-8 h-8 rounded-full bg-[#F4F5F7] dark:bg-white/10 flex items-center justify-center text-slate-500">
                      <Receipt className="w-4 h-4" />
                    </span>
                    <span className="font-medium text-[#111319] dark:text-white">
                      {liveDetail.isDemo ? 'Balance reset' : 'No transactions yet'}
                    </span>
                  </div>
                  {liveDetail.isDemo && (
                    <span className="font-mono-num font-semibold text-[#111319] dark:text-white">
                      {formatMoney(liveDetail.balance, { hideable: true })}
                    </span>
                  )}
                </div>
                <p className="text-center text-xs text-slate-400">End of transaction</p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {accountOrders.map((o) => (
                  <div
                    key={o.id}
                    className="p-3.5 rounded-2xl bg-[#F4F5F7] dark:bg-[#181B22] border border-slate-200 dark:border-white/10 flex items-center justify-between text-xs"
                  >
                    <div>
                      <p className="font-bold">
                        {o.symbol} · {o.side}
                      </p>
                      <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                        Stake ${Number(o.stake).toFixed(2)} · {o.status}
                      </p>
                    </div>
                    <span className={`font-mono-num font-bold ${Number(o.pnl) >= 0 ? 'text-[#00A878]' : 'text-[#FF444F]'}`}>
                      {Number(o.pnl) >= 0 ? '+' : ''}${Number(o.pnl || 0).toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {detailsModalOpen && (
          <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-sm bg-white dark:bg-[#181B22] rounded-3xl p-6 border border-slate-200 dark:border-white/10 text-[#111319] dark:text-white">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-display text-lg font-bold">Account Details</h3>
                <button
                  type="button"
                  onClick={() => setDetailsModalOpen(false)}
                  className="p-2 rounded-full hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-3 text-xs">
                <div className="flex justify-between py-2 border-b border-white/10">
                  <span className="text-slate-400">Broker</span>
                  <span className="font-semibold">{formatBrokerDisplayName(metat5Config?.brokerName)}</span>
                </div>
                <div className="flex justify-between py-2 border-b border-white/10">
                  <span className="text-slate-400">Server</span>
                  <span className="font-mono-num font-semibold">{liveDetail.server}</span>
                </div>
                <div className="flex justify-between py-2 border-b border-white/10">
                  <span className="text-slate-400">Region</span>
                  <span className="font-mono-num font-semibold">
                    {liveDetail.isDemo
                      ? metat5Config?.demoServerRegion || 'SVG'
                      : metat5Config?.realServerRegion || 'SVG'}
                  </span>
                </div>
                <div className="flex justify-between py-2 border-b border-white/10">
                  <span className="text-slate-400">METAT5 Terminal</span>
                  <span className="font-semibold">
                    {wakingBroker
                      ? 'Waking broker service...'
                      : metat5Config === null
                        ? 'Checking…'
                        : metat5Config.status === 'available'
                          ? 'Available'
                          : metat5Config.status === 'error'
                            ? 'Status unavailable'
                            : 'Unavailable (TradeDeriv fallback)'}
                  </span>
                </div>
                {liveDetail.metat5AccountRef && (
                  <div className="flex justify-between py-2 border-b border-white/10">
                    <span className="text-slate-400">METAT5 Ref</span>
                    <span className="font-mono-num font-semibold">{liveDetail.metat5AccountRef}</span>
                  </div>
                )}
                <div className="flex justify-between py-2 border-b border-white/10">
                  <span className="text-slate-400">Login ID</span>
                  <span className="font-mono-num font-semibold">{liveDetail.loginId}</span>
                </div>
                <div className="flex justify-between py-2">
                  <span className="text-slate-400">Max Leverage</span>
                  <span className="font-mono-num font-semibold">{liveDetail.leverage}</span>
                </div>
              </div>
              <button
                type="button"
                disabled={wakingBroker}
                onClick={() => {
                  setDetailsModalOpen(false);
                  void launchCfdOrMetat5({
                    bucket: liveDetail.bucket,
                    accountId: liveDetail.accountId,
                    accountRef: liveDetail.metat5AccountRef,
                  });
                }}
                className="w-full mt-5 py-3 rounded-full bg-[#FF444F] hover:bg-[#E63946] disabled:opacity-70 text-white font-semibold text-sm cursor-pointer"
              >
                {wakingBroker
                  ? 'Waking broker service...'
                  : metat5Config?.status === 'available'
                    ? 'Open METAT5 Terminal'
                    : 'Open Web Terminal'}
              </button>
            </div>
          </div>
        )}

        {tradeSheetOpen && tradeSheetSource === 'detail' && (
        <div
          className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setTradeSheetOpen(false)}
        >
          <div
            className="w-full sm:max-w-md rounded-t-[28px] sm:rounded-3xl bg-white text-[#111319] px-5 pt-3 pb-7 shadow-2xl space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-slate-300 mx-auto" />
            <div className="flex items-center justify-between">
              <h3 className="text-[19px] font-extrabold text-[#111319]">Trade</h3>
              <button
                type="button"
                onClick={() => setTradeSheetOpen(false)}
                className="p-1.5 rounded-full hover:bg-slate-100 text-slate-500 cursor-pointer"
                aria-label="Close trade sheet"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-[14px] text-[#525866] leading-relaxed">
              Access {liveDetail.code === 'cT' ? 'cTrader' : 'MT5'} in your browser or mobile app to start trading.
            </p>
            <div className="space-y-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  setTradeSheetOpen(false);
                  void launchCfdOrMetat5({
                    bucket: liveDetail.bucket,
                    accountId: liveDetail.accountId,
                    accountRef: liveDetail.metat5AccountRef,
                  });
                }}
                className="w-full h-12 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white text-[14px] font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <Smartphone className="w-4 h-4" />
                <span>{liveDetail.code === 'cT' ? 'cTrader app' : 'MetaTrader 5 app'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setTradeSheetOpen(false);
                  void launchCfdOrMetat5({
                    bucket: liveDetail.bucket,
                    accountId: liveDetail.accountId,
                    accountRef: liveDetail.metat5AccountRef,
                  });
                }}
                className="w-full h-12 rounded-full bg-white border border-[#111319] hover:bg-slate-50 text-[#111319] text-[14px] font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <Globe className="w-4 h-4" />
                <span>{liveDetail.code === 'cT' ? 'cTrader web terminal' : 'MetaTrader 5 web terminal'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <DepositSheet open={depositOpen} onClose={() => setDepositOpen(false)} />
      </div>
    );
  }

  const fallbackCfdBaseId =
    accountMode === 'demo'
      ? user?.demo_client_id || 'DOT0000000'
      : user?.deriv_client_id || 'ROT0000000';

  const displayedAccounts =
    cfdAccounts.length > 0
      ? cfdAccounts
      : accountMode === 'demo'
        ? [
            {
              id: 0,
              deriv_account_id: fallbackCfdBaseId,
              account_type: 'CFDs | Standard',
              balance: stdWalletBal,
            },
          ]
        : [
            {
              id: 0,
              deriv_account_id: fallbackCfdBaseId,
              account_type: 'CFDs | Standard 2',
              balance: 0,
            },
            {
              id: -1,
              deriv_account_id: fallbackCfdBaseId,
              account_type: 'CFDs | Standard 3',
              balance: stdWalletBal,
            },
            {
              id: -2,
              deriv_account_id: fallbackCfdBaseId,
              account_type: 'Swap-Free',
              balance: goldWalletBal,
            },
          ];

  const availableCards =
    accountMode === 'demo'
      ? [
          {
            name: 'cTrader',
            desc: 'CFDs copy trading with 150+ assets',
            tag: 'Copy Trading',
            badge: <CTraderBadge size="sm" />,
            code: 'cT' as const,
            platform: 'ctrader',
          },
          {
            name: 'Zero Spread',
            desc: 'Cost-efficient trades, starting from 0 pips',
            tag: 'Trade with your terms',
            badge: <Mt5Badge variant="ZRS" size="sm" />,
            code: 'ZRS' as const,
            platform: 'mt5',
          },
          {
            name: 'Financial',
            desc: 'Tight spreads for financial markets',
            tag: 'Financial markets',
            badge: <Mt5Badge variant="FIN" size="sm" />,
            code: 'FIN' as const,
            platform: 'mt5',
          },
        ]
      : [
          {
            name: 'cTrader',
            desc: 'CFDs copy trading with 150+ assets',
            tag: 'Copy Trading',
            badge: <CTraderBadge size="sm" />,
            code: 'cT' as const,
            platform: 'ctrader',
          },
          {
            name: 'Financial',
            desc: 'Tight spreads for financial markets',
            tag: 'Financial markets',
            badge: <Mt5Badge variant="FIN" size="sm" />,
            code: 'FIN' as const,
            platform: 'mt5',
          },
          {
            name: 'Zero Spread',
            desc: 'Cost-efficient trades, starting from 0 pips',
            tag: 'Trade with your terms',
            badge: <Mt5Badge variant="ZRS" size="sm" />,
            code: 'ZRS' as const,
            platform: 'mt5',
          },
        ];

  const heroCfdAcc =
    cfdAccounts.find((a) => getDisplayedCfdCardBalance(a) > 0) ||
    cfdAccounts.find((a) => String(a.account_type || '').toLowerCase().includes('standard 3')) ||
    cfdAccounts[0] ||
    null;

  const tradeSheetOptions = (() => {
    const mapped = cfdAccounts.map((a) => {
      const bucket: CfdBucket = getCfdAccountBucket(a);
      const acctType = String(a.account_type || '').toLowerCase();
      const plat = String(a.platform || '').toLowerCase();
      const isCt = plat === 'ctrader' || acctType.includes('ctrader');
      const code: 'STD' | 'SWF' | 'GOLD' | 'FIN' | 'ZRS' | 'cT' = isCt
        ? 'cT'
        : bucket === 'mt5_gold' || acctType.includes('gold')
          ? 'GOLD'
          : acctType.includes('financial')
            ? 'FIN'
            : acctType.includes('zero')
              ? 'ZRS'
              : acctType.includes('swap')
                ? 'SWF'
                : 'STD';
      const title = isCt
        ? 'cTrader'
        : code === 'GOLD'
          ? 'Gold'
          : code === 'FIN'
            ? 'Financial'
            : code === 'ZRS'
              ? 'Zero Spread'
              : code === 'SWF'
                ? 'Swap-Free'
                : 'CFDs | Standard';
      return {
        key: `${bucket}:${code}:${a.id}`,
        platform: (isCt ? 'ctrader' : 'mt5') as 'mt5' | 'ctrader',
        code,
        title,
        subtitle: isCt ? 'Copy Trading' : title === 'Gold' ? 'Gold' : 'CFDs | Standard',
        balance: getDisplayedCfdCardBalance(a),
        bucket,
        accountId: a.id as number | null,
        accountRef: (a.metat5_account_ref || null) as string | null,
      };
    });

    if (accountMode === 'demo') {
      const mt5List = mapped.filter((m) => m.platform === 'mt5');
      const ctList = mapped.filter((m) => m.platform === 'ctrader');
      if (mt5List.length === 0) {
        mapped.push({
          key: 'mt5_standard:demo-default',
          platform: 'mt5',
          code: 'STD',
          title: 'CFDs | Standard',
          subtitle: 'Standard',
          balance: stdWalletBal,
          bucket: 'mt5_standard',
          accountId: heroCfdAcc?.id || null,
          accountRef: heroCfdAcc?.metat5_account_ref || null,
        });
      }
      if (ctList.length === 0) {
        mapped.push({
          key: 'ctrader:demo-default',
          platform: 'ctrader',
          code: 'cT',
          title: 'cTrader',
          subtitle: 'Copy Trading',
          balance: 0,
          bucket: 'mt5_standard',
          accountId: null,
          accountRef: null,
        });
      }
    } else if (mapped.length === 0) {
      mapped.push({
        key: 'mt5_standard:wallet-default',
        platform: 'mt5',
        code: 'STD',
        title: 'CFDs | Standard',
        subtitle: 'Standard',
        balance: stdWalletBal,
        bucket: 'mt5_standard',
        accountId: heroCfdAcc?.id || null,
        accountRef: heroCfdAcc?.metat5_account_ref || null,
      });
    }
    return mapped;
  })();

  const visibleTradeSheetOptions =
    accountMode === 'demo'
      ? tradeSheetOptions.filter((o) => o.platform === tradeSheetPlatform)
      : tradeSheetOptions.filter((o) => o.platform === 'mt5');

  const selectedTradeOption =
    visibleTradeSheetOptions.find((o) => o.key === tradeSheetSelectedKey) ||
    (accountMode === 'real' ? visibleTradeSheetOptions[0] || null : null);

  const handleOpenHeroTrade = () => {
    setTradeSheetSource('hero');
    setTradeSheetPlatform('mt5');
    if (accountMode === 'real') {
      const firstReal = tradeSheetOptions.find((o) => o.platform === 'mt5');
      setTradeSheetSelectedKey(firstReal?.key || null);
    } else {
      setTradeSheetSelectedKey(null);
    }
    setTradeSheetOpen(true);
  };

  return (
    <div className="max-w-7xl mx-auto">
      {/* Upper Dark Hero Block matching 105311 (Real) & 105321 (Demo) */}
      <section className="relative bg-[#171A21] text-white px-4 sm:px-8 pt-[10px] -mt-[2px] pb-6 rounded-b-[24px] shadow-[0_6px_18px_rgba(15,23,42,0.12)] lg:rounded-3xl lg:mx-6 lg:mt-4 lg:pt-2">
        <div className="hidden lg:flex items-center mb-4">
          <div className="inline-flex items-center bg-[#232732] p-1 rounded-full">
            <button
              type="button"
              onClick={() => setAccountMode('real')}
              className={`px-5 py-1 rounded-full text-xs font-semibold cursor-pointer ${
                accountMode === 'real' ? 'bg-[#383D4A] text-white' : 'text-[#8E95A2]'
              }`}
            >
              Real
            </button>
            <button
              type="button"
              onClick={() => setAccountMode('demo')}
              className={`px-5 py-1 rounded-full text-xs font-semibold cursor-pointer ${
                accountMode === 'demo' ? 'bg-[#383D4A] text-white' : 'text-[#8E95A2]'
              }`}
            >
              Demo
            </button>
          </div>
        </div>

        <p className="text-[13px] text-[#9BA3B0]">Total trading value</p>
        <div className="mt-0.5 flex items-center gap-2">
          {renderSplitMoney(totalValue, true)}
          <button
            type="button"
            aria-label="Refresh balance"
            disabled={refreshingBalance}
            onClick={handleRefreshBalance}
            className="p-1 rounded-full hover:bg-white/10 text-[#C7CDD6] hover:text-white transition-colors cursor-pointer shrink-0"
          >
            <RotateCw className={`w-[15px] h-[15px] ${refreshingBalance ? 'animate-spin' : ''}`} />
          </button>
        </div>
        <p className="text-[12px] text-[#8E95A2] mt-0.5">Updated just now</p>

        {accountMode === 'real' ? (
          <div className="grid grid-cols-2 max-w-md mx-auto lg:mx-0 lg:flex lg:items-center lg:gap-20 mt-6">
            <button
              type="button"
              onClick={handleOpenHeroTrade}
              className="flex flex-col items-center gap-1.5 cursor-pointer group"
            >
              <span className="w-11 h-11 rounded-full bg-[#FF444F] group-hover:bg-[#E63946] flex items-center justify-center transition-colors">
                <CandlestickChart className="w-5 h-5 text-white" />
              </span>
              <span className="text-[12px] font-medium text-white/95">Trade</span>
            </button>

            <button
              type="button"
              onClick={() => setTransferOpen(true)}
              className="flex flex-col items-center gap-1.5 cursor-pointer group"
            >
              <span className="w-11 h-11 rounded-full border border-white/75 group-hover:bg-white/10 flex items-center justify-center transition-colors">
                <ArrowLeftRight className="w-[18px] h-[18px] text-white" />
              </span>
              <span className="text-[12px] font-medium text-white/95">Transfer</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 max-w-md mx-auto lg:mx-0 lg:flex lg:items-center lg:gap-20 mt-6">
            <button
              type="button"
              onClick={handleOpenHeroTrade}
              className="flex flex-col items-center gap-1.5 cursor-pointer group"
            >
              <span className="w-11 h-11 rounded-full bg-[#FF444F] group-hover:bg-[#E63946] flex items-center justify-center transition-colors">
                <CandlestickChart className="w-5 h-5 text-white" />
              </span>
              <span className="text-[12px] font-medium text-white/95">Trade</span>
            </button>

            <button
              type="button"
              disabled={resettingDemo}
              onClick={handleResetDemo}
              className="flex flex-col items-center gap-1.5 cursor-pointer group"
            >
              <span className="w-11 h-11 rounded-full border border-white/75 group-hover:bg-white/10 flex items-center justify-center transition-colors">
                <RotateCcw className={`w-[18px] h-[18px] text-white ${resettingDemo ? 'animate-spin' : ''}`} />
              </span>
              <span className="text-[12px] font-medium text-white/95">Reset balance</span>
            </button>
          </div>
        )}
      </section>

      {/* My accounts */}
      <section className="px-4 sm:px-8 mt-6">
        <h2 className="font-display text-[17px] font-bold text-[#111319] dark:text-white mb-3">My accounts</h2>
        <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1 lg:grid lg:grid-cols-3">
          {displayedAccounts.map((acc) => {
            const name = String(acc.account_type || 'CFDs | Standard');
            const lower = name.toLowerCase();
            const isCTrader = lower.includes('ctrader') || ('platform' in acc && acc.platform === 'ctrader');
            const isGold = lower.includes('gold');
            const isSwf = lower.includes('swap');
            const isZrs = lower.includes('zero');
            const isFin = lower.includes('fin');
            const badgeCode: SelectedCfdDetail['code'] = isCTrader
              ? 'cT'
              : isGold
                ? 'GOLD'
                : isSwf
                  ? 'SWF'
                  : isZrs
                    ? 'ZRS'
                    : isFin
                      ? 'FIN'
                      : 'STD';
            const cardBalance = cfdAccounts.length > 0 ? getDisplayedCfdCardBalance(acc) : Number(acc.balance || 0);
            const isFallbackCard = cfdAccounts.length === 0 && (acc.id === 0 || acc.id === -1 || acc.id === -2);
            return (
              <button
                key={acc.id}
                type="button"
                onClick={() =>
                  openDetailForAccount(name, badgeCode, acc.id, acc.deriv_account_id, isFallbackCard)
                }
                className="min-w-[164px] text-left p-3.5 rounded-2xl bg-[#F4F5F7] dark:bg-[#181B22] border border-slate-200/80 dark:border-white/[0.06] hover:border-[#1958B7] transition-colors cursor-pointer shrink-0"
              >
                <div className="mb-3">
                  {badgeCode === 'cT' ? <CTraderBadge size="sm" /> : <Mt5Badge variant={badgeCode} />}
                </div>
                <p className="text-[13px] font-medium text-[#374151] dark:text-[#E2E6ED] truncate">{name}</p>
                <div className="mt-1">{renderSplitMoney(cardBalance, false)}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Auto-sliding Featured Stacked Carousel matching Home tab */}
      <section className="px-4 sm:px-8 mt-6">
        <h2 className="font-display text-[17px] font-bold text-[#111319] dark:text-white mb-3">Featured</h2>
        <div
          className="max-w-md mx-auto lg:mx-0 lg:max-w-xl"
          onMouseEnter={() => setFeaturedPaused(true)}
          onMouseLeave={() => setFeaturedPaused(false)}
          onTouchStart={(e) => {
            setFeaturedPaused(true);
            featuredTouchStartX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            const startX = featuredTouchStartX.current;
            const endX = e.changedTouches[0]?.clientX ?? null;
            if (startX !== null && endX !== null && Math.abs(endX - startX) > 36) {
              setFeaturedSlide((prev) => (prev === 0 ? 1 : 0));
            }
            featuredTouchStartX.current = null;
            setFeaturedPaused(false);
          }}
        >
          <div className="mx-3 h-2 rounded-t-2xl bg-[#E5E7EB] dark:bg-[#1E222B] border-t border-x border-slate-200 dark:border-white/[0.08]" />
          <div className="rounded-2xl overflow-hidden bg-[#F4F5F7] dark:bg-[#181B22] border border-slate-200/80 dark:border-white/[0.08]">
            <div
              className="flex transition-transform duration-500 ease-out"
              style={{ transform: `translateX(-${featuredSlide * 100}%)` }}
            >
              {/* Slide 0: Precious metals */}
              <div className="w-full shrink-0">
                <div className="p-3.5 pb-0">
                  <div className="h-36 sm:h-44 w-full rounded-xl bg-[#07090C] relative overflow-hidden">
                    <img
                      src="/src/assets/images/mt5_gold_bars.webp"
                      alt="Precious metals gold bullion"
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                </div>

                <div className="p-4">
                  <h3 className="font-display text-[16px] font-bold text-[#111319] dark:text-white">
                    Precious metals
                  </h3>
                  <p className="text-[13px] text-[#525866] dark:text-[#9BA3B0] mt-1 leading-snug">
                    Trade gold, silver, copper, and more with tight spreads.
                  </p>

                  <div className="mt-4 bg-[#EAECEF] dark:bg-[#232732] rounded-xl p-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <Mt5Badge variant="GOLD" size="sm" />
                      <span className="text-sm font-semibold text-[#111319] dark:text-white">Gold</span>
                    </div>
                    <button
                      type="button"
                      disabled={activating === 'Gold'}
                      onClick={() => {
                        handleActivate('Gold', 'mt5');
                        setSelectedSymbol('frxXAUUSD');
                      }}
                      className="px-4 py-1.5 rounded-full border border-slate-700 dark:border-white/70 hover:bg-black/5 dark:hover:bg-white/10 text-xs font-semibold text-[#111319] dark:text-white cursor-pointer"
                    >
                      {activating === 'Gold' ? '...' : 'Activate'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Slide 1: Zero Spread CFDs */}
              <div className="w-full shrink-0">
                <div className="p-3.5 pb-0">
                  <div className="h-36 sm:h-44 w-full rounded-xl bg-[#090B0E] relative overflow-hidden flex items-center justify-center">
                    <svg viewBox="0 0 180 100" className="w-full h-full" aria-hidden="true">
                      <ellipse cx="90" cy="50" rx="74" ry="30" fill="none" stroke="#B91C1C" strokeWidth="1.2" opacity="0.6" />
                      <ellipse cx="90" cy="50" rx="54" ry="22" fill="none" stroke="#FF444F" strokeWidth="1.4" opacity="0.8" />
                      <ellipse cx="90" cy="50" rx="34" ry="14" fill="none" stroke="#FF444F" strokeWidth="1.5" />
                      <circle cx="90" cy="50" r="20" fill="#FFFFFF" />
                      <text x="90" y="56" textAnchor="middle" fill="#0E1117" fontSize="18" fontWeight="800">
                        0
                      </text>
                    </svg>
                  </div>
                </div>

                <div className="p-4">
                  <h3 className="font-display text-[16px] font-bold text-[#111319] dark:text-white">
                    Zero Spread CFDs
                  </h3>
                  <p className="text-[13px] text-[#525866] dark:text-[#9BA3B0] mt-1 leading-snug">
                    Execute major forex pairs from 0.0 pips with deep liquidity.
                  </p>

                  <div className="mt-4 bg-[#EAECEF] dark:bg-[#232732] rounded-xl p-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <Mt5Badge variant="ZRS" size="sm" />
                      <span className="text-sm font-semibold text-[#111319] dark:text-white">Zero Spread</span>
                    </div>
                    <button
                      type="button"
                      disabled={activating === 'Zero Spread'}
                      onClick={() => {
                        handleActivate('Zero Spread', 'mt5');
                        setSelectedSymbol('frxEURUSD');
                      }}
                      className="px-4 py-1.5 rounded-full border border-slate-700 dark:border-white/70 hover:bg-black/5 dark:hover:bg-white/10 text-xs font-semibold text-[#111319] dark:text-white cursor-pointer"
                    >
                      {activating === 'Zero Spread' ? '...' : 'Activate'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-center gap-1.5 mt-2.5">
            {([0, 1] as const).map((idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setFeaturedSlide(idx)}
                aria-label={`Featured slide ${idx + 1}`}
                className={`h-1 rounded-full transition-all cursor-pointer ${
                  featuredSlide === idx ? 'w-5 bg-[#111319] dark:bg-white' : 'w-1.5 bg-[#D1D5DB] dark:bg-white/25'
                }`}
              />
            ))}
          </div>
        </div>
      </section>

      {/* Available accounts matching 105311 & 105321 */}
      <section className="px-4 sm:px-8 mt-6 pb-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-display text-[17px] font-bold text-[#111319] dark:text-white">Available accounts</h2>
          <button
            type="button"
            onClick={() => setCompareOpen(true)}
            className="px-3.5 py-1 rounded-full border border-slate-300 dark:border-white/25 text-xs font-semibold text-[#111319] dark:text-white hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
          >
            Compare
          </button>
        </div>

        <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1 lg:grid lg:grid-cols-3">
          {availableCards.map((item) => {
            const existing = cfdAccounts.find(
              (a) =>
                a.platform === item.platform ||
                String(a.account_type || '').toLowerCase().includes(item.name.toLowerCase())
            );
            return (
              <button
                key={item.name}
                type="button"
                onClick={() =>
                  openDetailForAccount(
                    item.name,
                    item.code,
                    existing?.id || null,
                    existing?.deriv_account_id || fallbackCfdBaseId
                  )
                }
                className="min-w-[280px] sm:min-w-[300px] lg:min-w-0 text-left p-4 rounded-2xl bg-[#F4F5F7] dark:bg-[#181B22] border border-slate-200/80 dark:border-white/[0.06] hover:border-[#FF444F]/50 flex items-center justify-between gap-3 cursor-pointer shrink-0"
              >
              <div className="min-w-0">
                <h3 className="font-display text-[15px] font-bold text-[#111319] dark:text-white">{item.name}</h3>
                <p className="text-[12px] text-[#525866] dark:text-[#9BA3B0] mt-0.5 line-clamp-1">{item.desc}</p>
                <span className="inline-block mt-2.5 px-2.5 py-0.5 rounded border border-slate-400 dark:border-white/25 text-[10px] font-medium text-[#374151] dark:text-slate-200">
                  {item.tag}
                </span>
              </div>
              {item.badge}
              </button>
            );
          })}
        </div>
      </section>

      {/* Compare Accounts Modal */}
      {compareOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white dark:bg-[#181B22] text-[#111319] dark:text-white rounded-3xl p-6 border border-slate-200 dark:border-white/10 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-display text-lg font-bold">Compare CFD Accounts</h3>
              <button
                type="button"
                onClick={() => setCompareOpen(false)}
                className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-slate-200 dark:border-white/10 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 pr-4">Feature</th>
                    <th className="py-2.5 px-3">Standard</th>
                    <th className="py-2.5 px-3">Gold</th>
                    <th className="py-2.5 px-3">Zero Spread</th>
                    <th className="py-2.5 px-3">Swap-Free</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/10">
                  <tr>
                    <td className="py-3 pr-4 font-semibold">Max Leverage</td>
                    <td className="py-3 px-3 font-mono-num">1:1000</td>
                    <td className="py-3 px-3 font-mono-num">1:500</td>
                    <td className="py-3 px-3 font-mono-num">1:500</td>
                    <td className="py-3 px-3 font-mono-num">1:400</td>
                  </tr>
                  <tr>
                    <td className="py-3 pr-4 font-semibold">Spreads From</td>
                    <td className="py-3 px-3 font-mono-num">0.5 pips</td>
                    <td className="py-3 px-3 font-mono-num">0.28 USD</td>
                    <td className="py-3 px-3 font-mono-num">0.0 pips</td>
                    <td className="py-3 px-3 font-mono-num">0.8 pips</td>
                  </tr>
                  <tr>
                    <td className="py-3 pr-4 font-semibold">Overnight Swap</td>
                    <td className="py-3 px-3">Standard</td>
                    <td className="py-3 px-3">Standard</td>
                    <td className="py-3 px-3">Standard</td>
                    <td className="py-3 px-3 text-[#00A878] font-semibold inline-flex items-center gap-1">
                      <Check className="w-3.5 h-3.5" /> None
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* White Trade Bottom Sheet (181204 Real, 181214/181223/181226 Demo) */}
      {tradeSheetOpen && tradeSheetSource === 'hero' && (
        <div
          className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setTradeSheetOpen(false)}
        >
          <div
            className="w-full sm:max-w-md rounded-t-[28px] sm:rounded-3xl bg-white text-[#111319] px-5 pt-3 pb-7 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-slate-300 mx-auto" />
            <div className="flex items-center justify-between">
              <h3 className="text-[19px] font-extrabold text-[#111319]">Trade</h3>
              <button
                type="button"
                onClick={() => setTradeSheetOpen(false)}
                className="p-1.5 rounded-full hover:bg-slate-100 text-slate-500 cursor-pointer"
                aria-label="Close trade sheet"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {accountMode === 'demo' && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setTradeSheetPlatform('mt5');
                    setTradeSheetSelectedKey(null);
                  }}
                  className={`px-5 py-2 rounded-full text-[13px] font-bold transition-colors cursor-pointer ${
                    tradeSheetPlatform === 'mt5'
                      ? 'bg-[#FF444F] text-white'
                      : 'bg-[#F4F5F7] text-[#525866] hover:bg-slate-200'
                  }`}
                >
                  MT5
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTradeSheetPlatform('ctrader');
                    setTradeSheetSelectedKey(null);
                  }}
                  className={`px-5 py-2 rounded-full text-[13px] font-bold transition-colors cursor-pointer ${
                    tradeSheetPlatform === 'ctrader'
                      ? 'bg-[#FF444F] text-white'
                      : 'bg-[#F4F5F7] text-[#525866] hover:bg-slate-200'
                  }`}
                >
                  cTrader
                </button>
              </div>
            )}

            <div className="space-y-2.5 max-h-[42vh] overflow-y-auto">
              {visibleTradeSheetOptions.map((opt) => {
                const isSelected = selectedTradeOption?.key === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setTradeSheetSelectedKey(opt.key)}
                    className={`w-full p-3.5 rounded-2xl border flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-[#111319] bg-[#F8F9FB]'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {opt.code === 'cT' ? (
                        <CTraderBadge size="sm" />
                      ) : (
                        <Mt5Badge variant={opt.code} size="sm" />
                      )}
                      <div className="min-w-0">
                        <p className="text-[14px] font-bold text-[#111319] truncate">{opt.title}</p>
                        <p className="text-[12px] text-[#525866] truncate">{opt.subtitle}</p>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono-num text-[13px] font-bold text-[#111319]">
                        {formatMoney(opt.balance, { hideable: true })}
                      </p>
                      {isSelected && (
                        <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-[#111319] text-white mt-0.5">
                          <Check className="w-3 h-3" />
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                disabled={!selectedTradeOption}
                onClick={() => {
                  if (!selectedTradeOption) return;
                  setTradeSheetOpen(false);
                  void launchCfdOrMetat5({
                    bucket: selectedTradeOption.bucket,
                    accountId: selectedTradeOption.accountId,
                    accountRef: selectedTradeOption.accountRef,
                  });
                }}
                className={`w-full h-12 rounded-full text-[14px] font-bold flex items-center justify-center gap-2 transition-colors ${
                  selectedTradeOption
                    ? 'bg-[#FF444F] hover:bg-[#E63946] text-white cursor-pointer'
                    : 'bg-[#FF444F]/35 text-white cursor-not-allowed'
                }`}
              >
                <Smartphone className="w-4 h-4" />
                <span>{tradeSheetPlatform === 'ctrader' ? 'cTrader app' : 'MetaTrader 5 app'}</span>
              </button>
              <button
                type="button"
                disabled={!selectedTradeOption}
                onClick={() => {
                  if (!selectedTradeOption) return;
                  setTradeSheetOpen(false);
                  void launchCfdOrMetat5({
                    bucket: selectedTradeOption.bucket,
                    accountId: selectedTradeOption.accountId,
                    accountRef: selectedTradeOption.accountRef,
                  });
                }}
                className={`w-full h-12 rounded-full border text-[14px] font-bold flex items-center justify-center gap-2 transition-colors ${
                  selectedTradeOption
                    ? 'bg-white border-[#111319] hover:bg-slate-50 text-[#111319] cursor-pointer'
                    : 'bg-white border-slate-200 text-slate-300 cursor-not-allowed'
                }`}
              >
                <Globe className="w-4 h-4" />
                <span>{tradeSheetPlatform === 'ctrader' ? 'cTrader web terminal' : 'MetaTrader 5 web terminal'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <DepositSheet open={depositOpen} onClose={() => setDepositOpen(false)} />
      <TransferScreen
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        onOpenDeposit={() => setDepositOpen(true)}
      />
    </div>
  );
};
