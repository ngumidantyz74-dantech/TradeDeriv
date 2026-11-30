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
  const { toast, dismissToast, setActiveTab } = useApp();
  const [renderedToast, setRenderedToast] = useState<AppToastPayload | null>(null);
  const [visible, setVisible] = useState(false);
  const [dragY, setDragY] = useState(0);
  const dragStartYRef = useRef<number | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    if (toast) {
      setRenderedToast(toast);
      setDragY(0);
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

  if (!renderedToast) return null;

  const tType = renderedToast.type;
  const isDeposit = tType === 'deposit' || tType === 'success';
  const isWithdrawal = tType === 'withdrawal';
  const isError = tType === 'error';

  const surfaceClass = isWithdrawal
    ? 'bg-[#FDF4EC]/95 dark:bg-[#241B14]/95 border-[#D9822B]/40 dark:border-[#D9822B]/35'
    : isDeposit
      ? 'bg-[#F3FBF7]/95 dark:bg-[#13221D]/95 border-[#00A878]/40 dark:border-[#00A878]/35'
      : isError
        ? 'bg-[#FFF3F4]/95 dark:bg-[#291418]/95 border-[#FF444F]/45 dark:border-[#FF444F]/40'
        : 'bg-white/95 dark:bg-[#191E28]/95 border-slate-200 dark:border-white/12';

  const iconWrapClass = isWithdrawal
    ? 'bg-[#D97706] text-white'
    : isDeposit
      ? 'bg-[#00A878] text-white'
      : isError
        ? 'bg-[#FF444F] text-white'
        : 'bg-[#2563EB] text-white';

  const amountClass = isWithdrawal
    ? 'text-[#B45309] dark:text-[#FBBF24]'
    : isDeposit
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
      : tType === 'deposit'
        ? 'Deposit Credited'
        : isError
          ? 'Action Required'
          : tType === 'success'
            ? 'Confirmed'
            : 'Notification');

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
            {tType === 'deposit' ? (
              <ArrowDownLeft className="w-[18px] h-[18px]" />
            ) : isWithdrawal ? (
              <ArrowUpRight className="w-[18px] h-[18px]" />
            ) : isError ? (
              <AlertTriangle className="w-[17px] h-[17px]" />
            ) : tType === 'success' ? (
              <CheckCircle2 className="w-[17px] h-[17px]" />
            ) : (
              <Bell className="w-[17px] h-[17px]" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2 text-[11px] leading-tight text-slate-500 dark:text-slate-400">
              <span className="truncate font-medium">
                {appLabel} · now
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
