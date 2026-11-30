import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  CheckCircle2,
  AlertTriangle,
  X,
} from 'lucide-react';
import { useApp, type AppToastPayload } from '../context/AppContext';

export const AndroidToastOverlay: React.FC = () => {
  const { toast, dismissToast, setActiveTab, markNotificationRead } = useApp();
  const [renderedToast, setRenderedToast] = useState<AppToastPayload | null>(null);
  const [visible, setVisible] = useState(false);
  const [dragY, setDragY] = useState(0);
  const [progressPct, setProgressPct] = useState(100);
  const dragStartYRef = useRef<number | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    if (toast) {
      setRenderedToast(toast);
      setDragY(0);
      setProgressPct(100);
      const raf = requestAnimationFrame(() => {
        setVisible(true);
      });
      return () => cancelAnimationFrame(raf);
    }
    setVisible(false);
    const t = setTimeout(() => {
      setRenderedToast(null);
      setDragY(0);
    }, 260);
    return () => clearTimeout(t);
  }, [toast]);

  // Smooth 25s (or custom durationMs) countdown bar for Truecaller SMS popups
  useEffect(() => {
    if (!renderedToast || !toast) return;
    const totalMs = Math.max(1000, renderedToast.durationMs || 25000);
    const startAt = renderedToast.createdAt || Date.now();
    const tick = setInterval(() => {
      const elapsed = Date.now() - startAt;
      const pct = Math.max(0, Math.min(100, 100 - (elapsed / totalMs) * 100));
      setProgressPct(pct);
    }, 250);
    return () => clearInterval(tick);
  }, [renderedToast, toast]);

  if (!renderedToast) return null;

  const tType = renderedToast.type;
  const isWithdrawal = tType === 'withdrawal';
  const isDeposit = tType === 'deposit';
  const isTruecaller =
    renderedToast.variant === 'truecaller' ||
    Boolean(renderedToast.smsBody) ||
    ((isDeposit || isWithdrawal) && renderedToast.appLabel === 'truecaller');

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragStartYRef.current = e.clientY;
    draggingRef.current = false;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null) return;
    const dy = e.clientY - dragStartYRef.current;
    if (dy < -4) {
      draggingRef.current = true;
      setDragY(Math.max(-96, dy));
    }
  };

  const handlePointerUp = () => {
    if (dragY < -32) {
      dismissToast();
    } else {
      setDragY(0);
    }
    dragStartYRef.current = null;
    setTimeout(() => {
      draggingRef.current = false;
    }, 50);
  };

  if (isTruecaller && (isDeposit || isWithdrawal)) {
    // Truecaller popup: GREEN for Withdrawals, BRIGHT BROWN for Deposits
    const frameBgClass = isWithdrawal
      ? 'bg-[#0F9D58] border-[#0A7E45]'
      : 'bg-[#C25E00] border-[#9A4700]';
    const amountTextClass = isWithdrawal ? 'text-[#0F9D58]' : 'text-[#B45309]';
    const actionBtnTextClass = isWithdrawal
      ? 'text-[#0F9D58] hover:bg-emerald-50/80'
      : 'text-[#B45309] hover:bg-amber-50/80';

    const senderName = renderedToast.senderName || 'MPESA';
    const merchantName = renderedToast.merchantName || 'NIZOR LIMITED';
    const accountRef = renderedToast.accountRef || (isDeposit ? 'NIO-S001FMFI' : 'Account');
    const timeLabel =
      renderedToast.timeLabel ||
      new Date(renderedToast.createdAt).toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      });
    const smsText = renderedToast.smsBody || renderedToast.message;

    // Highlight saf.cx link inside the M-Pesa SMS message cleanly without dangerouslySetInnerHTML
    const linkToken = 'https://saf.cx/kWQpy';
    const linkIdx = smsText.indexOf(linkToken);

    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed left-1/2 -translate-x-1/2 z-[999] w-[calc(100%-20px)] max-w-[404px] pointer-events-none"
        style={{ top: 'max(10px, env(safe-area-inset-top))' }}
      >
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{
            transform: visible
              ? `translate3d(0, ${dragY}px, 0) scale(1)`
              : 'translate3d(0, -120%, 0) scale(0.97)',
            opacity: visible ? Math.max(0, 1 + dragY / 100) : 0,
            transition:
              dragStartYRef.current !== null && dragY < 0
                ? 'none'
                : 'transform 280ms cubic-bezier(0.16, 1, 0.3, 1), opacity 220ms ease-out',
          }}
          className={`pointer-events-auto select-none rounded-[20px] border-[1.5px] p-[5px] shadow-[0_20px_50px_-10px_rgba(0,0,0,0.62)] ${frameBgClass}`}
        >
          {/* Exact Truecaller Header Strip: wordmark left, SMS • time center, X right */}
          <div className="px-3 pt-1 pb-2 flex items-center justify-between text-white">
            <span className="text-[15px] font-extrabold lowercase tracking-tight leading-none">
              truecaller
            </span>
            <span className="text-[12px] font-medium text-white/95 tracking-tight">
              SMS &bull; {timeLabel}
            </span>
            <button
              type="button"
              aria-label="Close Truecaller popup"
              onClick={(e) => {
                e.stopPropagation();
                dismissToast();
              }}
              className="w-7 h-7 -mr-1 rounded-full flex items-center justify-center text-white/95 hover:bg-white/15 cursor-pointer"
            >
              <X className="w-[17px] h-[17px] stroke-[2.4]" />
            </button>
          </div>

          {/* Crisp White Truecaller Inner Card */}
          <div className="bg-white text-[#111827] rounded-[15px] overflow-hidden shadow-xs">
            <div className="px-4 pt-3.5 pb-3">
              {/* Sender Header Row */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-7 h-7 rounded-lg flex items-center justify-center text-white font-black text-[13px] shrink-0 ${
                      isWithdrawal ? 'bg-[#0F9D58]' : 'bg-[#C25E00]'
                    }`}
                  >
                    M
                  </div>
                  <div className="min-w-0">
                    <p className="text-[15px] font-semibold text-[#111827] truncate leading-tight">
                      {senderName}
                    </p>
                  </div>
                </div>
                {renderedToast.amountUsdText && (
                  <span className="text-[11px] font-semibold tabular-nums text-slate-500 shrink-0">
                    {renderedToast.amountUsdText}
                  </span>
                )}
              </div>

              {/* Large Colored Amount */}
              {renderedToast.amountText && (
                <p className={`mt-2.5 text-[24px] font-extrabold tabular-nums tracking-tight leading-none ${amountTextClass}`}>
                  {renderedToast.amountText}
                </p>
              )}

              {/* Exact Truecaller Bold Action Summary */}
              <p className="mt-1.5 text-[13.5px] leading-snug text-[#1F2937]">
                {isWithdrawal ? (
                  <>
                    <span className="font-bold">Received</span> from{' '}
                    <span className="font-bold">{merchantName}</span> to{' '}
                    <span className="font-bold">{accountRef}</span>
                  </>
                ) : (
                  <>
                    <span className="font-bold">Sent</span> to{' '}
                    <span className="font-bold">{merchantName}</span> for account{' '}
                    <span className="font-bold">{accountRef}</span>
                  </>
                )}
              </p>

              {/* Full Safaricom M-Pesa SMS Message Body */}
              <div className="mt-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200/90 px-3 py-2 text-[11.5px] leading-relaxed text-[#334155] select-text break-words">
                {linkIdx >= 0 ? (
                  <>
                    <span>{smsText.slice(0, linkIdx)}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveTab(renderedToast.actionTab || 'portfolio');
                        dismissToast();
                      }}
                      className={`underline font-semibold cursor-pointer ${
                        isWithdrawal ? 'text-[#0F9D58]' : 'text-[#B45309]'
                      }`}
                    >
                      {linkToken}
                    </button>
                    <span>{smsText.slice(linkIdx + linkToken.length)}</span>
                  </>
                ) : (
                  <span>{smsText}</span>
                )}
              </div>
            </div>

            {/* Exact Truecaller Split Bottom Action Bar */}
            <div className="grid grid-cols-2 border-t border-slate-200 divide-x divide-slate-200 bg-white">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  markNotificationRead('all').catch(() => {});
                  dismissToast();
                }}
                className={`min-h-[44px] py-2.5 text-[13.5px] font-semibold transition-colors cursor-pointer ${actionBtnTextClass}`}
              >
                Mark as read
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveTab(renderedToast.actionTab || 'portfolio');
                  dismissToast();
                }}
                className={`min-h-[44px] py-2.5 text-[13.5px] font-semibold transition-colors cursor-pointer ${actionBtnTextClass}`}
              >
                View profile
              </button>
            </div>
          </div>

          {/* 25-Second Auto-Dismiss Countdown Bar */}
          <div className="mt-[4px] mx-1.5 h-[3px] rounded-full bg-white/25 overflow-hidden">
            <div
              className="h-full bg-white/95 rounded-full transition-[width] duration-200 ease-linear"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      </div>
    );
  }

  // Standard compact Android heads-up notification for non-M-Pesa alerts
  const isSuccess = tType === 'success' || isDeposit;
  const isError = tType === 'error';

  const surfaceClass = isWithdrawal
    ? 'bg-[#F3FBF7]/95 dark:bg-[#13221D]/95 border-[#00A878]/40 dark:border-[#00A878]/35'
    : isDeposit
      ? 'bg-[#FDF4EC]/95 dark:bg-[#241B14]/95 border-[#D9822B]/40 dark:border-[#D9822B]/35'
      : isSuccess
        ? 'bg-[#F3FBF7]/95 dark:bg-[#13221D]/95 border-[#00A878]/40 dark:border-[#00A878]/35'
        : isError
          ? 'bg-[#FFF3F4]/95 dark:bg-[#291418]/95 border-[#FF444F]/45 dark:border-[#FF444F]/40'
          : 'bg-white/95 dark:bg-[#191E28]/95 border-slate-200 dark:border-white/12';

  const iconWrapClass = isWithdrawal
    ? 'bg-[#00A878] text-white'
    : isDeposit
      ? 'bg-[#C25E00] text-white'
      : isSuccess
        ? 'bg-[#00A878] text-white'
        : isError
          ? 'bg-[#FF444F] text-white'
          : 'bg-[#2563EB] text-white';

  const amountClass = isWithdrawal
    ? 'text-[#00875A] dark:text-[#34D399]'
    : isDeposit
      ? 'text-[#B45309] dark:text-[#FBBF24]'
      : isSuccess
        ? 'text-[#00875A] dark:text-[#34D399]'
        : isError
          ? 'text-[#DC2626] dark:text-[#FB7185]'
          : 'text-slate-700 dark:text-slate-200';

  const defaultLabel = isWithdrawal || isDeposit ? 'DERIV · Cashier' : isError ? 'DERIV Alert' : 'DERIV Messages';
  const appLabel = renderedToast.appLabel || defaultLabel;
  const heading =
    renderedToast.title ||
    (isWithdrawal
      ? 'Withdrawal Update'
      : isDeposit
        ? 'Deposit Credited'
        : isError
          ? 'Action Required'
          : isSuccess
            ? 'Confirmed'
            : 'Notification');

  const handleTapBanner = () => {
    if (draggingRef.current) return;
    if (renderedToast.actionTab) {
      setActiveTab(renderedToast.actionTab);
    }
    dismissToast();
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed left-1/2 -translate-x-1/2 z-[999] w-[calc(100%-20px)] max-w-[420px] pointer-events-none"
      style={{ top: 'max(10px, env(safe-area-inset-top))' }}
    >
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onClick={handleTapBanner}
        style={{
          transform: visible
            ? `translate3d(0, ${dragY}px, 0) scale(1)`
            : 'translate3d(0, -120%, 0) scale(0.97)',
          opacity: visible ? Math.max(0, 1 + dragY / 100) : 0,
          transition:
            dragStartYRef.current !== null && dragY < 0
              ? 'none'
              : 'transform 280ms cubic-bezier(0.16, 1, 0.3, 1), opacity 220ms ease-out',
        }}
        className={`android-toast-card pointer-events-auto cursor-pointer select-none touch-pan-x rounded-[22px] border backdrop-blur-xl shadow-[0_14px_38px_-10px_rgba(0,0,0,0.42)] px-3.5 py-3 text-slate-900 dark:text-white ${surfaceClass}`}
      >
        <div className="flex items-start gap-3">
          <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 mt-0.5 shadow-xs ${iconWrapClass}`}>
            {isDeposit ? (
              <ArrowDownLeft className="w-[18px] h-[18px]" />
            ) : isWithdrawal ? (
              <ArrowUpRight className="w-[18px] h-[18px]" />
            ) : isError ? (
              <AlertTriangle className="w-[17px] h-[17px]" />
            ) : isSuccess ? (
              <CheckCircle2 className="w-[17px] h-[17px]" />
            ) : (
              <Bell className="w-[17px] h-[17px]" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2 text-[11px] leading-tight text-slate-500 dark:text-slate-400">
              <span className="truncate font-medium">
                {appLabel} &middot; now
              </span>
              {renderedToast.amountText && (
                <span className={`font-bold tabular-nums shrink-0 ${amountClass}`}>
                  {renderedToast.amountText}
                </span>
              )}
            </div>

            <p className="mt-0.5 text-[13.5px] font-bold leading-snug text-slate-950 dark:text-white truncate">
              {heading}
            </p>
            <p className="mt-0.5 text-[12px] leading-snug text-slate-600 dark:text-slate-300 line-clamp-2">
              {renderedToast.message}
            </p>
          </div>

          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={(e) => {
              e.stopPropagation();
              dismissToast();
            }}
            className="w-8 h-8 -mr-1 -mt-0.5 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:text-slate-400 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-2 mx-auto w-9 h-[3px] rounded-full bg-slate-400/35 dark:bg-white/20" />
      </div>
    </div>
  );
};
