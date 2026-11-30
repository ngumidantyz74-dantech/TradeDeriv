import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useApp, type AppToastPayload } from '../context/AppContext';

export const AndroidToastOverlay: React.FC = () => {
  const { toast, dismissToast, markNotificationRead, setMpesaChatOpen, setActiveTab } = useApp();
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
    }, 240);
    return () => clearTimeout(t);
  }, [toast]);

  // Smooth 25s countdown bar for Truecaller SMS popups
  useEffect(() => {
    if (!renderedToast || !toast) return;
    if (renderedToast.variant !== 'truecaller') return;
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
    (isDeposit || isWithdrawal) &&
    (renderedToast.variant === 'truecaller' || Boolean(renderedToast.smsBody));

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
    if (dragY < -30) {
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
    // Truecaller popup: GREEN for Received/Withdrawals, BRIGHT BROWN for Sent/Deposits
    const amountTextClass = isWithdrawal ? 'text-[#15965b]' : 'text-[#C25E00]';
    const progressBarClass = isWithdrawal ? 'bg-[#15965b]' : 'bg-[#C25E00]';
    const senderName = renderedToast.senderName || 'MPESA';
    const merchantName = renderedToast.merchantName || 'NIZOR LIMITED';
    const timeLabel =
      renderedToast.timeLabel ||
      new Date(renderedToast.createdAt).toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });

    const openChatFromPopup = () => {
      if (draggingRef.current) return;
      dismissToast();
      if (renderedToast.openMpesaChat !== false) {
        setMpesaChatOpen(true);
      } else {
        setActiveTab(renderedToast.actionTab || 'portfolio');
      }
    };

    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed left-1/2 -translate-x-1/2 z-[999] w-[calc(100%-10px)] max-w-[540px] pointer-events-none"
        style={{ top: 'max(8px, env(safe-area-inset-top))' }}
      >
        {/* Outer Truecaller Bright Blue Frame */}
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{
            transform: visible
              ? `translate3d(0, ${dragY}px, 0) scale(1)`
              : 'translate3d(0, -120%, 0) scale(0.98)',
            opacity: visible ? Math.max(0, 1 + dragY / 100) : 0,
            transition:
              dragStartYRef.current !== null && dragY < 0
                ? 'none'
                : 'transform 260ms cubic-bezier(0.16, 1, 0.3, 1), opacity 200ms ease-out',
          }}
          className="pointer-events-auto select-none rounded-[16px] bg-[#0a6be5] p-[6px] pt-0 shadow-[0_14px_34px_rgba(0,0,0,0.42)]"
        >
          {/* Compact Truecaller Blue Topbar */}
          <header className="min-h-[38px] px-3 flex items-center justify-between text-white">
            <span className="text-[17px] font-extrabold italic tracking-[-0.5px] leading-none">
              truecaller
            </span>
            <span className="text-[13px] font-medium opacity-95">
              SMS &bull; {timeLabel}
            </span>
            <button
              type="button"
              aria-label="Close Truecaller popup"
              onClick={(e) => {
                e.stopPropagation();
                dismissToast();
              }}
              className="w-7 h-7 -mr-1 rounded-full flex items-center justify-center text-white/95 hover:bg-white/15 text-[22px] leading-none font-light cursor-pointer"
            >
              &times;
            </button>
          </header>

          {/* Compact White Inner Card (hides full SMS until tapped) */}
          <div className="rounded-[11px] overflow-hidden bg-white text-[#30343b]">
            <div
              onClick={openChatFromPopup}
              className="px-3.5 pt-2.5 pb-2 bg-white cursor-pointer active:bg-slate-50 transition-colors"
            >
              {/* Compact M-PESA Sender Line */}
              <div className="flex items-center gap-2 mb-1">
                <span
                  aria-hidden="true"
                  className="inline-flex items-center font-extrabold tracking-[-0.04em] leading-none text-[#15965b] text-[10px] shrink-0"
                >
                  <span>M-</span>
                  <span className="inline-block w-[3px] h-[6px] rounded-[1px] bg-[#ef4444] mx-[0.5px] -rotate-12" />
                  <span>PESA</span>
                </span>
                <span className="text-[14px] font-medium text-[#52565c] tracking-tight truncate">
                  {senderName}
                </span>
              </div>

              {/* Bold Amount (+ KSH ... Green / - KSH ... Bright Brown) */}
              {renderedToast.amountText && (
                <p className={`text-[23px] leading-[1.15] font-extrabold tracking-[-0.4px] tabular-nums ${amountTextClass}`}>
                  {renderedToast.amountText}
                </p>
              )}

              {/* Concise 1-Line Counterparty Action */}
              <p className="mt-0.5 text-[13.5px] leading-[1.28] font-medium text-[#4a4f57] truncate">
                {isWithdrawal ? (
                  <>
                    Received from <span className="font-semibold text-[#30343b]">{merchantName}</span>
                  </>
                ) : (
                  <>
                    Sent to <span className="font-semibold text-[#30343b]">{merchantName}</span>
                  </>
                )}
              </p>
            </div>

            {/* Compact Truecaller Action Footer */}
            <footer className="grid grid-cols-2 min-h-[38px] bg-[#f1f6fc] border-t border-[#e5ecf5]">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  markNotificationRead('all').catch(() => {});
                  dismissToast();
                }}
                className="grid place-items-center text-[#287bd1] hover:bg-[#e3eefc] text-[13.5px] font-bold transition-colors cursor-pointer"
              >
                Mark as read
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openChatFromPopup();
                }}
                className="grid place-items-center border-l border-[#dce7f4] text-[#287bd1] hover:bg-[#e3eefc] text-[13.5px] font-bold transition-colors cursor-pointer"
              >
                View profile
              </button>
            </footer>

            {/* Thin 25-Second Auto-Dismiss Indicator */}
            <div className="h-[2px] w-full bg-[#e8f3ff]">
              <div
                className={`h-full transition-[width] duration-200 ease-linear ${progressBarClass}`}
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Negligible, discreet micro-status pill for non-M-Pesa events (prevents leaking sensitive details)
  const isError = tType === 'error';
  const isSuccess = tType === 'success';

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-16 sm:bottom-5 left-1/2 -translate-x-1/2 z-[980] max-w-[90vw] pointer-events-none"
    >
      <div
        style={{
          transform: visible ? 'translate3d(0, 0, 0)' : 'translate3d(0, 12px, 0)',
          opacity: visible ? 1 : 0,
          transition: 'transform 180ms ease-out, opacity 160ms ease-out',
        }}
        className={`pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11.5px] font-medium shadow-md border backdrop-blur-md ${
          isError
            ? 'bg-[#291418]/90 border-[#FF444F]/40 text-[#FDA4AF]'
            : isSuccess
              ? 'bg-[#111827]/85 dark:bg-[#1C222D]/90 border-white/10 text-white/90'
              : 'bg-[#111827]/80 dark:bg-[#1C222D]/90 border-white/10 text-white/85'
        }`}
      >
        {isError ? (
          <AlertTriangle className="w-3.5 h-3.5 text-[#FF444F] shrink-0" />
        ) : isSuccess ? (
          <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
        ) : (
          <Info className="w-3.5 h-3.5 text-slate-300 shrink-0" />
        )}
        <span className="truncate max-w-[260px]">{renderedToast.message}</span>
        <button
          type="button"
          aria-label="Close"
          onClick={dismissToast}
          className="ml-0.5 text-white/60 hover:text-white cursor-pointer"
        >
          <X className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
};
