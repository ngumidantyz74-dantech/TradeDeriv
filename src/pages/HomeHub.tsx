import React, { useState, useEffect, useRef } from 'react';
import {
  Plus,
  ArrowLeftRight,
  X,
  Bot,
  Zap,
  Calculator,
  CandlestickChart,
  Shield,
  Wallet,
  Sliders,
  ChevronLeft,
  ChevronRight,
  RotateCw,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getCanonicalBalances, getCfdAccountBucket } from '../lib/balances';
import {
  Mt5Badge,
  CTraderBadge,
  OptionsSquareBadge,
  TradingViewBadge,
  MoreDotsBadge,
  CrashBoomGraphic,
  AntChartGraphic,
  DerivExchangeTagsGraphic,
  TradingViewPairGraphic,
  AiAnalysisGraphic,
  DxnCandlesGraphic,
} from '../components/DerivBadges';
import { DepositSheet, TransferScreen } from '../components/CashierFlows';
import { DerivWordmark } from '../components/TradeDerivLogo';

type PromoSlide = {
  id: string;
  title: string;
  desc: string;
  symbol?: string;
  tab: 'mt5-tv' | 'cfds' | 'exchange' | 'options';
  kind: 'ant' | 'crash' | 'dxn' | 'tradingview' | 'ai';
};

const PROMO_SLIDE_DURATION_MS = 4500;
const PROMO_SLIDE_GAP_PX = 12;

const PROMO_SLIDES: PromoSlide[] = [
  {
    id: 'ant-cfd',
    title: 'ANT has entered the chart',
    desc: 'Trade Anthropic CFDs on MT5, cTrader and TradingView.',
    tab: 'mt5-tv',
    kind: 'ant',
  },
  {
    id: 'crash-boom',
    title: 'New Crash/Boom trades',
    desc: 'Trade the spikes with Rise/Fall. Now in demo.',
    symbol: 'BOOM1000',
    tab: 'mt5-tv',
    kind: 'crash',
  },
  {
    id: 'dxn-exchange',
    title: 'Deriv Exchange',
    desc: 'Buy, sell and trade popular crypto pairs on spot and futures 24/7.',
    tab: 'exchange',
    kind: 'dxn',
  },
  {
    id: 'tradingview',
    title: 'TradingView',
    desc: 'Advanced charts and tools for 24/7 Derived Indices.',
    symbol: '1HZ100V',
    tab: 'mt5-tv',
    kind: 'tradingview',
  },
  {
    id: 'ai-analysis',
    title: 'AI market analysis',
    desc: 'Get AI-powered insights on Gold, BTC, Silver, ETH, and more.',
    symbol: 'frxXAUUSD',
    tab: 'mt5-tv',
    kind: 'ai',
  },
];

const DxnSquareBadge: React.FC<{ size?: 'sm' | 'md'; slanted?: boolean }> = ({ size = 'md', slanted = false }) => (
  <div
    className={`${
      size === 'sm'
        ? slanted
          ? 'w-[34px] h-[34px] rounded-[8px] text-[10px] px-[2px]'
          : 'w-8 h-8 rounded-lg text-[10px]'
        : slanted
          ? 'w-[42px] h-[42px] rounded-[10px] text-[11.5px] px-[3px]'
          : 'w-10 h-10 rounded-xl text-[11px]'
    } ${slanted ? '-skew-x-[8deg]' : ''} bg-[#FF444F] text-white font-display font-black italic tracking-tighter flex items-center justify-center shrink-0 shadow-xs`}
    aria-hidden="true"
  >
    DXN
  </div>
);

const P2PSquareBadge: React.FC<{ slanted?: boolean }> = ({ slanted = false }) => (
  <div
    className={`${
      slanted ? 'w-[34px] h-[34px] rounded-[8px] text-[9.5px] px-[2px] -skew-x-[8deg]' : 'w-8 h-8 rounded-lg text-[9px]'
    } bg-[#FF444F] text-white font-display font-black italic flex items-center justify-center shrink-0 shadow-xs`}
    aria-hidden="true"
  >
    P2P
  </div>
);

const UsFlagCircleIcon: React.FC = () => (
  <svg viewBox="0 0 28 28" className="w-8 h-8 rounded-full shrink-0 border border-slate-200 dark:border-white/15" aria-hidden="true">
    <clipPath id="td-us-flag-circle">
      <circle cx="14" cy="14" r="14" />
    </clipPath>
    <g clipPath="url(#td-us-flag-circle)">
      <rect width="28" height="28" fill="#FFFFFF" />
      <rect y="0" width="28" height="2.2" fill="#B22234" />
      <rect y="4.3" width="28" height="2.2" fill="#B22234" />
      <rect y="8.6" width="28" height="2.2" fill="#B22234" />
      <rect y="12.9" width="28" height="2.2" fill="#B22234" />
      <rect y="17.2" width="28" height="2.2" fill="#B22234" />
      <rect y="21.5" width="28" height="2.2" fill="#B22234" />
      <rect y="25.8" width="28" height="2.2" fill="#B22234" />
      <rect width="14" height="15.1" fill="#3C3B6E" />
      <circle cx="3" cy="3" r="0.8" fill="#FFFFFF" />
      <circle cx="7" cy="3" r="0.8" fill="#FFFFFF" />
      <circle cx="11" cy="3" r="0.8" fill="#FFFFFF" />
      <circle cx="5" cy="5.8" r="0.8" fill="#FFFFFF" />
      <circle cx="9" cy="5.8" r="0.8" fill="#FFFFFF" />
      <circle cx="3" cy="8.6" r="0.8" fill="#FFFFFF" />
      <circle cx="7" cy="8.6" r="0.8" fill="#FFFFFF" />
      <circle cx="11" cy="8.6" r="0.8" fill="#FFFFFF" />
      <circle cx="5" cy="11.4" r="0.8" fill="#FFFFFF" />
      <circle cx="9" cy="11.4" r="0.8" fill="#FFFFFF" />
    </g>
  </svg>
);

export const HomeHub: React.FC = () => {
  const {
    user,
    accounts,
    exchangePairs,
    setActiveTab,
    setSelectedSymbol,
    hideBalances,
    currencyDisplay,
    kesRate,
    refreshAccounts,
    refreshAll,
    publicSettings,
  } = useApp();

  const appName = publicSettings.branding?.appName || 'DERIV';
  const [dismissedPromoIds, setDismissedPromoIds] = useState<string[]>([]);
  const [promoIdx, setPromoIdx] = useState(0);
  const [promoProgress, setPromoProgress] = useState(0);
  const [promoHovered, setPromoHovered] = useState(false);
  const [isDraggingPromo, setIsDraggingPromo] = useState(false);
  const [dragOffset, setDragOffset] = useState(0);
  const [carouselWidth, setCarouselWidth] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const [totalValueOpen, setTotalValueOpen] = useState(false);
  const [refreshingBalance, setRefreshingBalance] = useState(false);
  const [depositOpen, setDepositOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const highlightsRef = useRef<HTMLDivElement | null>(null);
  const carouselViewportRef = useRef<HTMLDivElement | null>(null);
  const promoElapsedRef = useRef(0);
  const promoDragRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    lastDx: number;
    movedBeyondTap: boolean;
    slideId: string | null;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    lastDx: 0,
    movedBeyondTap: false,
    slideId: null,
  });

  const visiblePromoSlides = PROMO_SLIDES.filter((s) => !dismissedPromoIds.includes(s.id));
  const safePromoIdx =
    visiblePromoSlides.length > 0 ? Math.min(promoIdx, visiblePromoSlides.length - 1) : 0;

  // Measure carousel viewport width for peeking edge geometry
  useEffect(() => {
    const el = carouselViewportRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setCarouselWidth(w);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [visiblePromoSlides.length]);

  // Smooth requestAnimationFrame 4500ms progress timer
  useEffect(() => {
    if (visiblePromoSlides.length <= 1 || promoHovered || isDraggingPromo) return;
    let rafId = 0;
    let lastTs = performance.now();

    const step = (now: number) => {
      if (document.visibilityState === 'hidden') {
        lastTs = now;
        rafId = requestAnimationFrame(step);
        return;
      }
      const delta = Math.max(0, now - lastTs);
      lastTs = now;
      promoElapsedRef.current += delta;

      if (promoElapsedRef.current >= PROMO_SLIDE_DURATION_MS) {
        promoElapsedRef.current = 0;
        setPromoProgress(0);
        setPromoIdx((prev) => (prev + 1) % visiblePromoSlides.length);
        return;
      }

      setPromoProgress((promoElapsedRef.current / PROMO_SLIDE_DURATION_MS) * 100);
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [visiblePromoSlides.length, safePromoIdx, promoHovered, isDraggingPromo]);

  const jumpToPromoSlide = (nextIdx: number) => {
    if (visiblePromoSlides.length === 0) return;
    const normalized = ((nextIdx % visiblePromoSlides.length) + visiblePromoSlides.length) % visiblePromoSlides.length;
    promoElapsedRef.current = 0;
    setPromoProgress(0);
    setPromoIdx(normalized);
  };

  const handleOpenPromoSlide = (slide: PromoSlide) => {
    if (slide.symbol) setSelectedSymbol(slide.symbol);
    setActiveTab(slide.tab);
  };

  const handleDismissPromo = (slideId: string) => {
    const nextList = visiblePromoSlides.filter((s) => s.id !== slideId);
    setDismissedPromoIds((prev) => (prev.includes(slideId) ? prev : [...prev, slideId]));
    promoElapsedRef.current = 0;
    setPromoProgress(0);
    if (nextList.length > 0 && promoIdx >= nextList.length) {
      setPromoIdx(nextList.length - 1);
    }
  };

  const promoOuterPadding = carouselWidth >= 640 ? 24 : 16;
  const promoSlideWidth =
    carouselWidth > 0 ? Math.max(260, carouselWidth - promoOuterPadding * 2) : 0;
  const promoTranslateX =
    promoSlideWidth > 0
      ? -(safePromoIdx * (promoSlideWidth + PROMO_SLIDE_GAP_PX)) + dragOffset
      : dragOffset;

  // Home balance & trading accounts ALWAYS display Real accounts separated from Demo
  const {
    mainUsdBal,
    optionsBal,
    mt5StdBal,
    mt5GoldBal,
    exchangeUsdt,
    totalPortfolioUsd,
  } = getCanonicalBalances(user, accounts, 'real', null, 'options', 'mt5_standard', exchangePairs);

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

  const formatBreakdownMoney = (usdAmount: number, unitOverride?: string) => {
    if (hideBalances) return '*****';
    const isKsh = currencyDisplay === 'KSH' && !unitOverride;
    const val = isKsh ? usdAmount * kesRate : usdAmount;
    const formatted = val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${formatted} ${unitOverride || (isKsh ? 'KSH' : 'USD')}`;
  };

  const renderSplitMoney = (usdAmount: number, size: 'hero' | 'card' = 'card', customUnit?: string) => {
    if (hideBalances) {
      return (
        <span
          className={`font-mono-num font-bold tracking-widest ${
            size === 'hero' ? 'text-[22px] sm:text-[26px] text-white' : 'text-[14px] text-[#111319] dark:text-white'
          }`}
        >
          *****
        </span>
      );
    }
    const isKsh = currencyDisplay === 'KSH' && !customUnit;
    const val = isKsh ? usdAmount * kesRate : usdAmount;
    const formatted = val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const unit = customUnit || (isKsh ? 'KSH' : 'USD');

    if (size === 'hero') {
      return (
        <span className="font-display text-[1.4rem] sm:text-[1.75rem] leading-tight font-bold tracking-tight tabular-nums text-white whitespace-nowrap">
          {formatted} {unit}
        </span>
      );
    }

    return (
      <span className="inline-flex items-baseline gap-1 tabular-nums flex-wrap">
        <span className="text-[1rem] font-bold text-[#111319] dark:text-white leading-tight">{formatted}</span>
        <span className="text-[0.6875rem] font-normal text-[#6B7280] dark:text-[#8E95A2]">{unit}</span>
      </span>
    );
  };

  const cfdRealAccounts = accounts.filter(
    (a) => a.status === 'active' && (a.platform?.includes('mt5') || a.platform === 'ctrader') && !a.is_virtual
  );

  const getDisplayedCfdCardBalance = (acc: {
    account_type?: string;
    platform?: string;
    balance?: number;
    balance_locked_by_admin?: boolean;
  }) => {
    const raw = Number(acc.balance || 0);
    if (raw > 0 || acc.balance_locked_by_admin) return raw;
    const bucket = getCfdAccountBucket(acc);
    const bucketAccs = cfdRealAccounts.filter((a) => getCfdAccountBucket(a) === bucket);
    const bucketSum = bucketAccs.reduce((s, a) => s + Number(a.balance || 0), 0);
    if (bucketSum === 0) {
      return bucket === 'mt5_gold' ? mt5GoldBal : mt5StdBal;
    }
    return raw;
  };

  const cfdCards =
    cfdRealAccounts.length >= 1
      ? cfdRealAccounts.map((acc, idx) => {
          const t = String(acc.account_type || 'CFDs | Standard');
          const lower = t.toLowerCase();
          const isCTrader = acc.platform === 'ctrader' || lower.includes('ctrader');
          const isSwf = lower.includes('swap');
          const isGold = lower.includes('gold');
          const mt5Variant: 'STD' | 'SWF' | 'GOLD' = isSwf
            ? 'SWF'
            : isGold
              ? 'GOLD'
              : 'STD';
          return {
            key: `${acc.id}-${idx}`,
            title: t,
            bal: getDisplayedCfdCardBalance(acc),
            unit: undefined as string | undefined,
            badgeType: isCTrader ? ('CT' as const) : ('MT5' as const),
            variant: mt5Variant,
            tab: 'cfds' as const,
          };
        })
      : [
          {
            key: 'std1',
            title: 'CFDs | Standard',
            bal: mt5StdBal,
            unit: undefined as string | undefined,
            badgeType: 'MT5' as const,
            variant: 'STD' as const,
            tab: 'cfds' as const,
          },
          {
            key: 'swf',
            title: 'Swap-Free',
            bal: mt5GoldBal,
            unit: undefined as string | undefined,
            badgeType: 'MT5' as const,
            variant: 'SWF' as const,
            tab: 'cfds' as const,
          },
        ];

  const accountCards = [
    {
      key: 'options-real',
      title: 'Options',
      bal: optionsBal,
      unit: undefined as string | undefined,
      badgeType: 'OPTIONS' as const,
      variant: 'STD' as const,
      tab: 'options' as const,
    },
    ...cfdCards.slice(0, 1),
    {
      key: 'dxn-exchange-real',
      title: 'Deriv Exchange',
      bal: exchangeUsdt,
      unit: 'USDT',
      badgeType: 'DXN' as const,
      variant: 'STD' as const,
      tab: 'exchange' as const,
    },
    ...cfdCards.slice(1),
  ];

  const scrollHighlights = (dir: -1 | 1) => {
    if (!highlightsRef.current) return;
    highlightsRef.current.scrollBy({ left: dir * 240, behavior: 'smooth' });
  };

  return (
    <div className="max-w-7xl mx-auto">
      {/* Upper Dark Hero Block matching exact Real Deriv compact horizontal row */}
      <section className="relative bg-[#171A21] text-white px-4 sm:px-8 pt-3 -mt-[2px] pb-5 rounded-b-[24px] shadow-[0_6px_18px_rgba(15,23,42,0.12)] lg:rounded-3xl lg:mx-6 lg:mt-4 lg:pt-5 lg:pb-6">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setTotalValueOpen(true)}
              className="inline-flex items-center gap-0.5 text-[0.75rem] text-[#9BA3B0] hover:text-white transition-colors cursor-pointer"
            >
              <span>Total value</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>

            <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
              {renderSplitMoney(totalPortfolioUsd, 'hero')}
              <button
                type="button"
                aria-label="Refresh balance"
                disabled={refreshingBalance}
                onClick={handleRefreshBalance}
                className="p-1 rounded-full hover:bg-white/10 text-[#C7CDD6] hover:text-white transition-colors cursor-pointer shrink-0"
              >
                <RotateCw className={`w-3.5 h-3.5 ${refreshingBalance ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <p className="text-[0.6875rem] text-[#8E95A2] mt-0.5">Updated just now</p>
          </div>

          <div className="flex items-start gap-3 sm:gap-5 shrink-0">
            <button
              type="button"
              onClick={() => setDepositOpen(true)}
              className="flex flex-col items-center gap-1 cursor-pointer group"
            >
              <span className="w-11 h-11 rounded-full bg-[#FF444F] group-hover:bg-[#E63946] text-white flex items-center justify-center transition-colors shadow-xs">
                <Plus className="w-5 h-5 stroke-[2.2]" />
              </span>
              <span className="text-[0.7rem] font-medium text-white/95 leading-tight">Deposit</span>
            </button>

            <button
              type="button"
              onClick={() => setTransferOpen(true)}
              className="flex flex-col items-center gap-1 cursor-pointer group"
            >
              <span className="w-11 h-11 rounded-full border border-white/40 bg-[#1E222C] group-hover:bg-white/10 text-white flex items-center justify-center transition-colors">
                <ArrowLeftRight className="w-4 h-4 stroke-[1.9]" />
              </span>
              <span className="text-[0.7rem] font-medium text-white/95 leading-tight">Transfer</span>
            </button>
          </div>
        </div>
      </section>

      {/* My trading accounts horizontal scroller */}
      <section className="px-4 sm:px-8 mt-5">
        <h2 className="font-display text-[1rem] font-bold text-[#111319] dark:text-white mb-3">
          My trading accounts
        </h2>
        <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1 lg:grid lg:grid-cols-4">
          {accountCards.map((card) => (
            <button
              key={card.key}
              type="button"
              onClick={() => setActiveTab(card.tab)}
              className="min-w-[44%] sm:min-w-[180px] text-left p-4 rounded-2xl bg-[#F4F5F7] dark:bg-[#181B22] border border-transparent hover:border-[#FF444F]/40 transition-colors cursor-pointer shrink-0"
            >
              <div className="mb-3">
                {card.badgeType === 'DXN' ? (
                  <DxnSquareBadge slanted />
                ) : card.badgeType === 'OPTIONS' ? (
                  <OptionsSquareBadge slanted />
                ) : card.badgeType === 'CT' ? (
                  <CTraderBadge slanted />
                ) : (
                  <Mt5Badge variant={card.variant} slanted />
                )}
              </div>
              <p className="text-[0.8125rem] font-medium text-[#374151] dark:text-[#E2E6ED] truncate">{card.title}</p>
              <div className="mt-1">{renderSplitMoney(card.bal, 'card', card.unit)}</div>
            </button>
          ))}
        </div>
      </section>

      {/* Production Promo Carousel with Peeking Edges, Pointer Drag & RAF Progress */}
      <section className="mt-5">
        {visiblePromoSlides.length === 0 ? (
          <div className="px-4 sm:px-6">
            <div className="bg-[#F4F5F7] dark:bg-[#181B22] rounded-2xl px-4 py-3 flex items-center justify-between gap-3 border border-slate-200/70 dark:border-white/[0.06]">
              <span className="text-[12.5px] font-medium text-[#6B7280] dark:text-[#9CA3AF]">
                Promotions hidden
              </span>
              <button
                type="button"
                onClick={() => {
                  promoElapsedRef.current = 0;
                  setPromoProgress(0);
                  setPromoIdx(0);
                  setDismissedPromoIds([]);
                }}
                className="text-[12.5px] font-semibold text-[#181C25] dark:text-white hover:underline cursor-pointer"
              >
                Show promotions
              </button>
            </div>
          </div>
        ) : (
          <>
            <div
              ref={carouselViewportRef}
              onMouseEnter={() => setPromoHovered(true)}
              onMouseLeave={() => setPromoHovered(false)}
              onPointerDown={(e) => {
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                const targetEl = e.target as HTMLElement | null;
                if (targetEl?.closest('[data-promo-dismiss="true"]')) return;
                const cardEl = targetEl?.closest('[data-promo-slide-id]') as HTMLElement | null;
                promoDragRef.current = {
                  active: true,
                  pointerId: e.pointerId,
                  startX: e.clientX,
                  startY: e.clientY,
                  lastDx: 0,
                  movedBeyondTap: false,
                  slideId: cardEl?.getAttribute('data-promo-slide-id') || null,
                };
                setIsDraggingPromo(true);
                setDragOffset(0);
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // ignore unsupported pointer capture
                }
              }}
              onPointerMove={(e) => {
                const st = promoDragRef.current;
                if (!st.active || st.pointerId !== e.pointerId) return;
                const dx = e.clientX - st.startX;
                const dy = e.clientY - st.startY;
                if (Math.abs(dx) >= 6 || Math.abs(dy) >= 6) {
                  st.movedBeyondTap = true;
                }
                st.lastDx = dx;
                setDragOffset(dx);
              }}
              onPointerUp={(e) => {
                const st = promoDragRef.current;
                if (!st.active || st.pointerId !== e.pointerId) return;
                const dx = e.clientX - st.startX;
                const totalMovement = Math.hypot(dx, e.clientY - st.startY);
                promoDragRef.current.active = false;
                promoDragRef.current.pointerId = null;
                setIsDraggingPromo(false);
                setDragOffset(0);
                try {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                } catch {
                  // ignore
                }

                if (dx < -45) {
                  jumpToPromoSlide(safePromoIdx + 1);
                } else if (dx > 45) {
                  jumpToPromoSlide(safePromoIdx - 1);
                } else if (!st.movedBeyondTap && totalMovement < 6 && st.slideId) {
                  const tapped = visiblePromoSlides.find((s) => s.id === st.slideId);
                  if (tapped) handleOpenPromoSlide(tapped);
                }
              }}
              onPointerCancel={(e) => {
                const st = promoDragRef.current;
                if (!st.active || st.pointerId !== e.pointerId) return;
                promoDragRef.current.active = false;
                promoDragRef.current.pointerId = null;
                setIsDraggingPromo(false);
                setDragOffset(0);
              }}
              className="w-full overflow-hidden touch-pan-y select-none"
            >
              <div
                className="flex gap-3 items-stretch will-change-transform"
                style={{
                  paddingLeft: promoOuterPadding,
                  paddingRight: promoOuterPadding,
                  transform: `translate3d(${promoTranslateX}px, 0px, 0px)`,
                  transition: isDraggingPromo
                    ? 'none'
                    : 'transform 420ms cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              >
                {visiblePromoSlides.map((slide) => (
                  <div
                    key={slide.id}
                    data-promo-slide-id={slide.id}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleOpenPromoSlide(slide);
                      }
                    }}
                    style={{
                      width: promoSlideWidth > 0 ? `${promoSlideWidth}px` : '100%',
                      background:
                        slide.kind === 'dxn'
                          ? 'linear-gradient(to right, #160A0C, #2A0E13, #3B1218)'
                          : '#14181F',
                    }}
                    className="shrink-0 rounded-2xl min-h-[104px] px-4 py-3.5 relative overflow-hidden flex justify-between items-center gap-2 cursor-pointer text-left"
                  >
                    <button
                      type="button"
                      data-promo-dismiss="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDismissPromo(slide.id);
                      }}
                      aria-label={`Dismiss ${slide.title}`}
                      className="absolute top-2 right-2 z-20 w-6 h-6 rounded-full bg-white/15 hover:bg-white/25 text-white/85 flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <svg viewBox="0 0 12 12" className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                        <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" />
                      </svg>
                    </button>

                    <div className="flex-1 min-w-0 pr-1 z-10">
                      <div className="flex items-center gap-2 min-w-0">
                        {slide.kind === 'dxn' && (
                          <span className="w-[22px] h-[22px] rounded-[6px] bg-[#D92D3A] text-white text-[7.5px] font-black tracking-tighter flex items-center justify-center shrink-0 select-none">
                            DXN
                          </span>
                        )}
                        <h3 className="font-display text-[15.5px] leading-[20px] font-bold text-white truncate">
                          {slide.title}
                        </h3>
                      </div>
                      <p className="text-[12.5px] leading-[17px] text-[#9CA3AF] line-clamp-2 mt-1">
                        {slide.desc}
                      </p>
                    </div>

                    <div className="w-[120px] h-[84px] shrink-0 pr-2 flex items-center justify-center">
                      {slide.kind === 'ant' ? (
                        <AntChartGraphic />
                      ) : slide.kind === 'crash' ? (
                        <CrashBoomGraphic />
                      ) : slide.kind === 'dxn' ? (
                        <DerivExchangeTagsGraphic />
                      ) : slide.kind === 'tradingview' ? (
                        <TradingViewPairGraphic />
                      ) : (
                        <AiAnalysisGraphic />
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Centered Progress Pagination Indicator */}
            <div className="mt-2.5 flex items-center justify-center gap-1.5">
              {visiblePromoSlides.map((s, index) => {
                const isActive = index === safePromoIdx;
                const isPast = index < safePromoIdx;
                if (isActive) {
                  return (
                    <button
                      key={s.id}
                      type="button"
                      aria-label={`Promo slide ${index + 1}`}
                      onClick={() => jumpToPromoSlide(index)}
                      className="w-9 h-[5px] rounded-full bg-[#D1D5DB] dark:bg-white/25 overflow-hidden relative cursor-pointer"
                    >
                      <span
                        className="block h-full rounded-full bg-[#181C25] dark:bg-white"
                        style={{ width: `${Math.min(100, Math.max(0, promoProgress))}%` }}
                      />
                    </button>
                  );
                }
                return (
                  <button
                    key={s.id}
                    type="button"
                    aria-label={`Promo slide ${index + 1}`}
                    onClick={() => jumpToPromoSlide(index)}
                    className={`w-[5px] h-[5px] rounded-full transition-colors cursor-pointer ${
                      isPast
                        ? 'bg-[#181C25] dark:bg-white/80'
                        : 'bg-[#CBD0D8] hover:bg-[#9CA3AF] dark:bg-white/25 dark:hover:bg-white/45'
                    }`}
                  />
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Explore Deriv 3x2 Circular Icon Grid matching Screenshots */}
      <section className="px-4 sm:px-8 mt-5">
        <h2 className="font-display text-[1rem] font-bold text-[#111319] dark:text-white mb-3">
          Explore{' '}
          {appName.toLowerCase() === 'deriv' ? (
            <DerivWordmark className="h-[0.92em] w-auto align-[-0.04em] ml-0.5" />
          ) : (
            appName
          )}
        </h2>
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-y-4 gap-x-4">
          {[
            {
              label: 'Exchange',
              isNew: true,
              badge: <DxnSquareBadge size="sm" slanted />,
              action: () => setActiveTab('exchange'),
            },
            {
              label: 'Options',
              badge: <OptionsSquareBadge size="sm" slanted />,
              action: () => setActiveTab('options'),
            },
            {
              label: 'TradingView',
              badge: <TradingViewBadge size="sm" slanted />,
              action: () => setActiveTab('mt5-tv'),
            },
            {
              label: 'Swap-Free',
              badge: <Mt5Badge variant="SWF" size="sm" slanted />,
              action: () => setActiveTab('cfds'),
            },
            {
              label: 'P2P',
              badge: <P2PSquareBadge slanted />,
              action: () => setDepositOpen(true),
            },
            {
              label: 'More',
              badge: <MoreDotsBadge size="sm" slanted />,
              action: () => setMoreOpen(true),
            },
          ].map((tile) => (
            <button
              key={tile.label}
              type="button"
              onClick={tile.action}
              className="flex flex-col items-center gap-1.5 group cursor-pointer relative"
            >
              <div className="relative w-14 h-14 sm:w-[60px] sm:h-[60px] rounded-full bg-[#F4F5F7] dark:bg-[#181B22] border border-transparent flex items-center justify-center group-hover:border-[#FF444F]/50 transition-colors">
                {tile.badge}
                {tile.isNew && (
                  <span className="absolute -top-1 -right-1.5 px-1.5 py-0.5 rounded-full bg-[#17B978] text-white text-[0.5625rem] font-bold leading-none shadow-xs">
                    New
                  </span>
                )}
              </div>
              <span className="text-[0.75rem] font-medium text-[#374151] dark:text-[#C7CDD6] text-center whitespace-nowrap">
                {tile.label}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Highlights horizontal graphic cards */}
      <section className="px-4 sm:px-8 mt-7 pb-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-display text-[17px] font-bold text-[#111319] dark:text-white">Highlights</h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => scrollHighlights(-1)}
              aria-label="Scroll highlights left"
              className="w-7 h-7 rounded-lg bg-[#F4F5F7] dark:bg-[#181B22] border border-slate-200/80 dark:border-white/10 flex items-center justify-center text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollHighlights(1)}
              aria-label="Scroll highlights right"
              className="w-7 h-7 rounded-lg bg-[#F4F5F7] dark:bg-[#181B22] border border-slate-200/80 dark:border-white/10 flex items-center justify-center text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
        <div
          ref={highlightsRef}
          className="flex gap-3 overflow-x-auto no-scrollbar pb-1 lg:grid lg:grid-cols-4"
        >
          {/* Card 1: DXN Futures */}
          <button
            type="button"
            onClick={() => setActiveTab('exchange')}
            className="min-w-[205px] text-left rounded-2xl bg-[#F4F5F7] dark:bg-[#181B22] border border-slate-200/80 dark:border-white/[0.06] overflow-hidden hover:border-[#FF444F]/50 transition-colors cursor-pointer shrink-0 flex flex-col"
          >
            <div className="h-28 w-full bg-gradient-to-br from-[#2A0E14] via-[#150D11] to-[#090B0E] relative overflow-hidden flex items-center justify-center">
              <span className="absolute top-2.5 left-2.5 px-1.5 py-0.5 rounded bg-[#FF444F] text-white text-[9px] font-black tracking-tight">
                DXN
              </span>
              <DxnCandlesGraphic />
            </div>
            <div className="p-3.5 flex-1 flex flex-col justify-between">
              <div>
                <h3 className="font-display text-[15px] font-bold text-[#111319] dark:text-white">DXN Futures</h3>
                <p className="text-[12px] text-[#525866] dark:text-[#9BA3B0] mt-1 leading-snug line-clamp-2">
                  Go long or short on top pairs, with up to 50x leverage.
                </p>
              </div>
              <div className="flex flex-wrap gap-1 mt-2.5">
                {['DXN', 'BTC', 'ETH', 'SOL'].map((tag) => (
                  <span
                    key={tag}
                    className="px-2 py-0.5 rounded bg-[#E5E7EB] dark:bg-[#272B36] text-[10px] font-medium text-[#374151] dark:text-[#C7CDD6]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          </button>

          {/* Card 2: Metals */}
          <button
            type="button"
            onClick={() => {
              setSelectedSymbol('frxXAUUSD');
              setActiveTab('mt5-tv');
            }}
            className="min-w-[205px] text-left rounded-2xl bg-[#F4F5F7] dark:bg-[#181B22] border border-slate-200/80 dark:border-white/[0.06] overflow-hidden hover:border-[#FF444F]/50 transition-colors cursor-pointer shrink-0 flex flex-col"
          >
            <div className="h-28 w-full bg-[#090B0E] relative overflow-hidden flex items-center justify-center">
              <svg viewBox="0 0 180 100" className="w-full h-full" aria-hidden="true">
                <polygon points="88,76 96,95 80,95" fill="#FF444F" />
                <line x1="20" y1="84" x2="162" y2="54" stroke="#64748B" strokeWidth="4" strokeLinecap="round" />
                <rect x="24" y="68" width="24" height="10" rx="2" transform="rotate(-12 24 68)" fill="#EAB308" />
                <rect x="108" y="49" width="26" height="10" rx="2" transform="rotate(-12 108 49)" fill="#FACC15" />
                <rect x="136" y="43" width="24" height="10" rx="2" transform="rotate(-12 136 43)" fill="#EAB308" />
                <rect x="115" y="38" width="24" height="10" rx="2" transform="rotate(-12 115 38)" fill="#CBD5E1" />
                <rect x="140" y="33" width="22" height="10" rx="2" transform="rotate(-12 140 33)" fill="#FACC15" />
              </svg>
            </div>
            <div className="p-3.5 flex-1 flex flex-col justify-between">
              <div>
                <h3 className="font-display text-[15px] font-bold text-[#111319] dark:text-white">Metals</h3>
                <p className="text-[12px] text-[#525866] dark:text-[#9BA3B0] mt-1 leading-snug line-clamp-2">
                  Key metals. Tight spreads. Up to 1:1000 leverage.
                </p>
              </div>
              <div className="flex flex-wrap gap-1 mt-2.5">
                {['MT5', 'Gold', 'Silver', 'Copper'].map((tag) => (
                  <span
                    key={tag}
                    className="px-2 py-0.5 rounded bg-[#E5E7EB] dark:bg-[#272B36] text-[10px] font-medium text-[#374151] dark:text-[#C7CDD6]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          </button>

          {/* Card 3: US Indices */}
          <button
            type="button"
            onClick={() => {
              setSelectedSymbol('1HZ100V');
              setActiveTab('mt5-tv');
            }}
            className="min-w-[205px] text-left rounded-2xl bg-[#F4F5F7] dark:bg-[#181B22] border border-slate-200/80 dark:border-white/[0.06] overflow-hidden hover:border-[#FF444F]/50 transition-colors cursor-pointer shrink-0 flex flex-col"
          >
            <div className="h-28 w-full bg-[#0E1320] relative overflow-hidden p-2.5 flex items-center justify-center">
              <div className="absolute inset-0 bg-gradient-to-br from-[#1D2D50] via-[#7F1D1D]/55 to-[#090B0E]" />
              <div className="relative z-10 flex items-center gap-1.5 -rotate-6">
                <div className="bg-white text-[#111319] px-2 py-2 rounded-lg shadow-md text-center">
                  <p className="text-[9px] font-bold leading-none">US Tech</p>
                  <p className="text-[7px] text-slate-500 mt-0.5">100</p>
                </div>
                <div className="bg-white text-[#111319] px-2 py-2 rounded-lg shadow-md text-center translate-y-2">
                  <p className="text-[9px] font-bold leading-none">US SP</p>
                  <p className="text-[7px] text-slate-500 mt-0.5">500</p>
                </div>
                <div className="bg-white text-[#111319] px-2 py-2 rounded-lg shadow-md text-center translate-y-4">
                  <p className="text-[9px] font-bold leading-none">Mid Cap</p>
                  <p className="text-[7px] text-slate-500 mt-0.5">400</p>
                </div>
              </div>
            </div>
            <div className="p-3.5 flex-1 flex flex-col justify-between">
              <div>
                <h3 className="font-display text-[15px] font-bold text-[#111319] dark:text-white">US Indices</h3>
                <p className="text-[12px] text-[#525866] dark:text-[#9BA3B0] mt-1 leading-snug line-clamp-2">
                  1:400 leverage and record-low spreads on America&apos;s top indices.
                </p>
              </div>
              <div className="flex flex-wrap gap-1 mt-2.5">
                {['US Tech', 'US 500'].map((tag) => (
                  <span
                    key={tag}
                    className="px-2 py-0.5 rounded bg-[#E5E7EB] dark:bg-[#272B36] text-[10px] font-medium text-[#374151] dark:text-[#C7CDD6]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          </button>

          {/* Card 4: Zero Spread */}
          <button
            type="button"
            onClick={() => setActiveTab('cfds')}
            className="min-w-[205px] text-left rounded-2xl bg-[#F4F5F7] dark:bg-[#181B22] border border-slate-200/80 dark:border-white/[0.06] overflow-hidden hover:border-[#FF444F]/50 transition-colors cursor-pointer shrink-0 flex flex-col"
          >
            <div className="h-28 w-full bg-[#090B0E] relative overflow-hidden flex items-center justify-center">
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
            <div className="p-3.5 flex-1 flex flex-col justify-between">
              <div>
                <h3 className="font-display text-[15px] font-bold text-[#111319] dark:text-white">Zero Spread</h3>
                <p className="text-[12px] text-[#525866] dark:text-[#9BA3B0] mt-1 leading-snug line-clamp-2">
                  Keep more profits with tight zero-pip spreads.
                </p>
              </div>
              <div className="flex flex-wrap gap-1 mt-2.5">
                {['MT5', 'Zero Pip'].map((tag) => (
                  <span
                    key={tag}
                    className="px-2 py-0.5 rounded bg-[#E5E7EB] dark:bg-[#272B36] text-[10px] font-medium text-[#374151] dark:text-[#C7CDD6]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          </button>
        </div>
      </section>

      {/* More Tools Bottom Sheet / Modal */}
      {moreOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-md bg-white dark:bg-[#181B22] text-[#111319] dark:text-white rounded-t-3xl sm:rounded-3xl p-6 border border-slate-200 dark:border-white/10">
            <div className="flex items-center justify-between mb-5">
              <h3 className="font-display text-lg font-bold">All Platforms &amp; Tools</h3>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {[
                { id: 'exchange', label: 'Deriv Exchange', icon: ArrowLeftRight },
                { id: 'mt5-tv', label: 'Deriv Trader', icon: CandlestickChart },
                { id: 'bot-builder', label: 'Deriv Bot', icon: Bot },
                { id: 'smart-trader', label: 'SmartTrader', icon: Sliders },
                { id: 'cfds', label: 'MT5 CFDs Hub', icon: Shield },
                { id: 'portfolio', label: 'Portfolio & Cashier', icon: Wallet },
                { id: 'trading-bots', label: 'Strategy Lab', icon: Bot },
                { id: 'bulk-trader', label: 'Bulk Trader', icon: Zap },
                { id: 'risk-calc', label: 'Risk Centre', icon: Calculator },
              ].map((tool) => {
                const Icon = tool.icon;
                return (
                  <button
                    key={tool.id}
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      setActiveTab(tool.id as any);
                    }}
                    className="flex items-center gap-3 p-3.5 rounded-2xl bg-[#F4F5F7] dark:bg-[#1D212A] hover:border-[#FF444F] border border-transparent text-left cursor-pointer"
                  >
                    <Icon className="w-5 h-5 text-[#FF444F] shrink-0" />
                    <span className="text-sm font-semibold">{tool.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Total value Breakdown Bottom Sheet */}
      {totalValueOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setTotalValueOpen(false)}
        >
          <div
            className="w-full sm:max-w-md bg-white dark:bg-[#181B22] text-[#111319] dark:text-white rounded-t-[26px] sm:rounded-3xl px-5 pt-3 pb-7 border-t sm:border border-slate-200 dark:border-white/10 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-white/20 mx-auto mb-4" />
            <h3 className="font-display text-[17px] font-bold text-center mb-5">Total value</h3>

            <div>
              <p className="text-[12px] font-medium text-[#6B7280] dark:text-[#8E95A2] mb-1">Wallet</p>
              <button
                type="button"
                onClick={() => {
                  setTotalValueOpen(false);
                  setActiveTab('portfolio');
                }}
                className="w-full py-3.5 flex items-center justify-between gap-3 border-b border-slate-200/80 dark:border-white/[0.08] text-left cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <UsFlagCircleIcon />
                  <span className="text-[14px] font-medium text-[#111319] dark:text-white">US Dollar</span>
                </div>
                <span className="font-mono-num text-[14px] font-semibold text-[#111319] dark:text-white shrink-0">
                  {formatBreakdownMoney(mainUsdBal)}
                </span>
              </button>
            </div>

            <div className="mt-5">
              <p className="text-[12px] font-medium text-[#6B7280] dark:text-[#8E95A2] mb-1">Trading</p>
              <div className="divide-y divide-slate-200/80 dark:divide-white/[0.08] border-b border-slate-200/80 dark:border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => {
                    setTotalValueOpen(false);
                    setActiveTab('cfds');
                  }}
                  className="w-full py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Mt5Badge variant="STD" size="sm" />
                    <span className="text-[14px] font-medium text-[#111319] dark:text-white">CFDs | Standard</span>
                  </div>
                  <span className="font-mono-num text-[14px] font-semibold text-[#111319] dark:text-white shrink-0">
                    {formatBreakdownMoney(mt5StdBal)}
                  </span>
                </button>

                {mt5GoldBal > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setTotalValueOpen(false);
                      setActiveTab('cfds');
                    }}
                    className="w-full py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Mt5Badge variant="SWF" size="sm" />
                      <span className="text-[14px] font-medium text-[#111319] dark:text-white">Swap-Free</span>
                    </div>
                    <span className="font-mono-num text-[14px] font-semibold text-[#111319] dark:text-white shrink-0">
                      {formatBreakdownMoney(mt5GoldBal)}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setTotalValueOpen(false);
                    setActiveTab('options');
                  }}
                  className="w-full py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <OptionsSquareBadge size="sm" />
                    <span className="text-[14px] font-medium text-[#111319] dark:text-white">Options</span>
                  </div>
                  <span className="font-mono-num text-[14px] font-semibold text-[#111319] dark:text-white shrink-0">
                    {formatBreakdownMoney(optionsBal)}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setTotalValueOpen(false);
                    setActiveTab('exchange');
                  }}
                  className="w-full py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <DxnSquareBadge size="sm" />
                    <span className="text-[14px] font-medium text-[#111319] dark:text-white">Crypto</span>
                  </div>
                  <span className="font-mono-num text-[14px] font-semibold text-[#111319] dark:text-white shrink-0">
                    {formatBreakdownMoney(exchangeUsdt, 'USDT')}
                  </span>
                </button>
              </div>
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
