import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useApp, type AppToastPayload } from '../context/AppContext';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  return sharedAudioCtx;
}

function playIncomingMessageChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const scheduleNotes = () => {
    const now = ctx.currentTime + 0.012;

    // Master studio bus: gentle warmth filter + dynamics limiter + short room tail
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.88, now);

    const warmthFilter = ctx.createBiquadFilter();
    warmthFilter.type = 'lowpass';
    warmthFilter.frequency.setValueAtTime(5200, now);
    warmthFilter.Q.setValueAtTime(0.65, now);

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-14, now);
    compressor.knee.setValueAtTime(12, now);
    compressor.ratio.setValueAtTime(4, now);
    compressor.attack.setValueAtTime(0.003, now);
    compressor.release.setValueAtTime(0.12, now);

    // Subtle acoustic room reflection like a real smartphone Truecaller .ogg chime
    const echoDelay = ctx.createDelay(0.25);
    echoDelay.delayTime.setValueAtTime(0.068, now);
    const echoFilter = ctx.createBiquadFilter();
    echoFilter.type = 'lowpass';
    echoFilter.frequency.setValueAtTime(2400, now);
    const echoGain = ctx.createGain();
    echoGain.gain.setValueAtTime(0.14, now);

    warmthFilter.connect(compressor);
    warmthFilter.connect(echoDelay);
    echoDelay.connect(echoFilter);
    echoFilter.connect(echoGain);
    echoGain.connect(compressor);
    compressor.connect(masterGain);
    masterGain.connect(ctx.destination);

    // Synthesize a glassy liquid-marimba / bell-pop note characteristic of Truecaller's default SMS tone
    const playTruecallerPop = (
      freq: number,
      startOffset: number,
      duration: number,
      peakGain: number,
      options?: { glideFromRatio?: number; bodyFreq?: number; shimmerFreq?: number }
    ) => {
      const t0 = now + startOffset;
      const glideRatio = options?.glideFromRatio ?? 0.935;

      // Primary glassy fundamental
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * glideRatio, t0);
      osc.frequency.exponentialRampToValueAtTime(freq, t0 + 0.013);

      // Marimba 2nd harmonic (decays quickly for crisp percussive attack)
      const harmonic2 = ctx.createOscillator();
      harmonic2.type = 'triangle';
      harmonic2.frequency.setValueAtTime(freq * 2, t0);
      const h2Gain = ctx.createGain();
      h2Gain.gain.setValueAtTime(peakGain * 0.24, t0);
      h2Gain.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.min(duration * 0.55, 0.095));

      // Brief glassy 3rd sparkle transient
      const harmonic3 = ctx.createOscillator();
      harmonic3.type = 'sine';
      harmonic3.frequency.setValueAtTime(freq * 3, t0);
      const h3Gain = ctx.createGain();
      h3Gain.gain.setValueAtTime(peakGain * 0.08, t0);
      h3Gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.038);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(peakGain, t0 + 0.006);
      env.gain.exponentialRampToValueAtTime(peakGain * 0.42, t0 + Math.min(0.045, duration * 0.35));
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

      osc.connect(env);
      harmonic2.connect(h2Gain);
      h2Gain.connect(warmthFilter);
      harmonic3.connect(h3Gain);
      h3Gain.connect(warmthFilter);
      env.connect(warmthFilter);

      osc.start(t0);
      harmonic2.start(t0);
      harmonic3.start(t0);
      osc.stop(t0 + duration + 0.03);
      harmonic2.stop(t0 + duration + 0.03);
      harmonic3.stop(t0 + 0.06);

      // Optional warm sub-body / shimmer harmonic on the final resolution chime
      if (options?.bodyFreq) {
        const bodyOsc = ctx.createOscillator();
        bodyOsc.type = 'sine';
        bodyOsc.frequency.setValueAtTime(options.bodyFreq, t0);
        const bodyGain = ctx.createGain();
        bodyGain.gain.setValueAtTime(0.0001, t0);
        bodyGain.gain.linearRampToValueAtTime(peakGain * 0.22, t0 + 0.008);
        bodyGain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration * 0.85);
        bodyOsc.connect(bodyGain);
        bodyGain.connect(warmthFilter);
        bodyOsc.start(t0);
        bodyOsc.stop(t0 + duration + 0.03);
      }

      if (options?.shimmerFreq) {
        const shimmerOsc = ctx.createOscillator();
        shimmerOsc.type = 'sine';
        shimmerOsc.frequency.setValueAtTime(options.shimmerFreq, t0);
        const shimmerGain = ctx.createGain();
        shimmerGain.gain.setValueAtTime(0.0001, t0);
        shimmerGain.gain.linearRampToValueAtTime(peakGain * 0.16, t0 + 0.01);
        shimmerGain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration * 0.72);
        shimmerOsc.connect(shimmerGain);
        shimmerGain.connect(warmthFilter);
        shimmerOsc.start(t0);
        shimmerOsc.stop(t0 + duration + 0.03);
      }
    };

    // Iconic Truecaller default incoming message cadence: snappy rising B5 -> E6 -> G#6 glassy chime
    playTruecallerPop(987.77, 0, 0.105, 0.24, { glideFromRatio: 0.91 });
    playTruecallerPop(1318.51, 0.072, 0.125, 0.26, { glideFromRatio: 0.93 });
    playTruecallerPop(1661.22, 0.148, 0.38, 0.3, {
      glideFromRatio: 0.95,
      bodyFreq: 659.25,
      shimmerFreq: 1975.53,
    });
  };

  if (ctx.state === 'suspended') {
    ctx.resume().then(scheduleNotes).catch(() => {});
  } else {
    scheduleNotes();
  }
}

function triggerIncomingVibration(): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([130, 70, 175]);
    } catch {
      // ignore unsupported/blocked vibration context
    }
  }
}

export const AndroidToastOverlay: React.FC = () => {
  const {
    toast,
    persistentToast,
    persistentQueueCount,
    dismissToast,
    dismissPersistentPopup,
    markNotificationRead,
    mpesaChatOpen,
    setMpesaChatOpen,
    setActiveTab,
  } = useApp();

  const [renderedPersistent, setRenderedPersistent] = useState<AppToastPayload | null>(null);
  const renderedPersistentIdRef = useRef<string | null>(null);
  const lastAlertedPopupIdRef = useRef<string | null>(null);
  const [persistentVisible, setPersistentVisible] = useState(false);
  const [dragY, setDragY] = useState(0);
  const [progressPct, setProgressPct] = useState(100);
  const dragStartYRef = useRef<number | null>(null);
  const draggingRef = useRef(false);

  const [renderedMicro, setRenderedMicro] = useState<AppToastPayload | null>(null);
  const [microVisible, setMicroVisible] = useState(false);

  const activePersistent = mpesaChatOpen ? null : persistentToast;

  // Unlock browser audio context on first interaction so delayed 20s popups chime cleanly
  useEffect(() => {
    const unlock = () => {
      const ctx = getAudioContext();
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('touchstart', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  // Sound + vibration when an incoming popup message arrives
  useEffect(() => {
    if (!activePersistent) return;
    if (lastAlertedPopupIdRef.current === activePersistent.id) return;
    lastAlertedPopupIdRef.current = activePersistent.id;
    playIncomingMessageChime();
    triggerIncomingVibration();
  }, [activePersistent]);

  useEffect(() => {
    if (!activePersistent) {
      setPersistentVisible(false);
      const t = setTimeout(() => {
        renderedPersistentIdRef.current = null;
        setRenderedPersistent(null);
        setDragY(0);
      }, 220);
      return () => clearTimeout(t);
    }

    const prevId = renderedPersistentIdRef.current;
    if (prevId && prevId !== activePersistent.id) {
      setPersistentVisible(false);
      const swapTimer = setTimeout(() => {
        renderedPersistentIdRef.current = activePersistent.id;
        setRenderedPersistent(activePersistent);
        setDragY(0);
        setProgressPct(100);
        requestAnimationFrame(() => {
          setPersistentVisible(true);
        });
      }, 160);
      return () => clearTimeout(swapTimer);
    }

    renderedPersistentIdRef.current = activePersistent.id;
    setRenderedPersistent(activePersistent);
    setDragY(0);
    setProgressPct(100);
    const raf = requestAnimationFrame(() => {
      setPersistentVisible(true);
    });
    return () => cancelAnimationFrame(raf);
  }, [activePersistent]);

  // Only show countdown bar for non-persistent timed popups
  useEffect(() => {
    if (!renderedPersistent || !activePersistent) return;
    if (renderedPersistent.persistent || !renderedPersistent.durationMs || renderedPersistent.durationMs <= 0) {
      return;
    }
    const totalMs = Math.max(1000, renderedPersistent.durationMs);
    const startAt = renderedPersistent.createdAt || Date.now();
    const tick = setInterval(() => {
      const elapsed = Date.now() - startAt;
      const pct = Math.max(0, Math.min(100, 100 - (elapsed / totalMs) * 100));
      setProgressPct(pct);
    }, 250);
    return () => clearInterval(tick);
  }, [renderedPersistent, activePersistent]);

  useEffect(() => {
    if (toast) {
      setRenderedMicro(toast);
      const raf = requestAnimationFrame(() => {
        setMicroVisible(true);
      });
      return () => cancelAnimationFrame(raf);
    }
    setMicroVisible(false);
    const t = setTimeout(() => {
      setRenderedMicro(null);
    }, 200);
    return () => clearTimeout(t);
  }, [toast]);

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
    if (dragY < -30 && renderedPersistent) {
      dismissPersistentPopup(renderedPersistent.id);
    } else {
      setDragY(0);
    }
    dragStartYRef.current = null;
    setTimeout(() => {
      draggingRef.current = false;
    }, 50);
  };

  const renderPersistentPopup = () => {
    if (!renderedPersistent) return null;
    const tType = renderedPersistent.type;
    const isWithdrawal = tType === 'withdrawal';
    const isDeposit = tType === 'deposit';
    const isTruecaller =
      (isDeposit || isWithdrawal) &&
      (renderedPersistent.variant === 'truecaller' ||
        Boolean(renderedPersistent.smsBody) ||
        Boolean(renderedPersistent.persistent));

    if (!isTruecaller) return null;

    // Truecaller popup: GREEN for Received/Withdrawals, BRIGHT BROWN for Sent/Deposits
    const amountTextClass = isWithdrawal ? 'text-[#15965b]' : 'text-[#C25E00]';
    const progressBarClass = isWithdrawal ? 'bg-[#15965b]' : 'bg-[#C25E00]';
    const senderName = renderedPersistent.senderName || 'MPESA';
    const merchantName = renderedPersistent.merchantName || 'NIZOR LIMITED';
    const timeLabel =
      renderedPersistent.timeLabel ||
      new Date(renderedPersistent.createdAt).toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    const showCountdownBar =
      !renderedPersistent.persistent && Number(renderedPersistent.durationMs || 0) > 0;

    const openChatFromPopup = () => {
      if (draggingRef.current) return;
      dismissPersistentPopup(renderedPersistent.id);
      if (renderedPersistent.openMpesaChat !== false) {
        setMpesaChatOpen(true);
      } else {
        setActiveTab(renderedPersistent.actionTab || 'portfolio');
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
            transform: persistentVisible
              ? `translate3d(0, ${dragY}px, 0) scale(1)`
              : 'translate3d(0, -120%, 0) scale(0.98)',
            opacity: persistentVisible ? Math.max(0, 1 + dragY / 100) : 0,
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
              {persistentQueueCount > 1
                ? `SMS (1/${persistentQueueCount}) \u2022 ${timeLabel}`
                : `SMS \u2022 ${timeLabel}`}
            </span>
            <button
              type="button"
              aria-label="Close Truecaller popup"
              onClick={(e) => {
                e.stopPropagation();
                dismissPersistentPopup(renderedPersistent.id);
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
              {renderedPersistent.amountText && (
                <p className={`text-[23px] leading-[1.15] font-extrabold tracking-[-0.4px] tabular-nums ${amountTextClass}`}>
                  {renderedPersistent.amountText}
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
                  dismissPersistentPopup(renderedPersistent.id);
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

            {showCountdownBar && (
              <div className="h-[2px] w-full bg-[#e8f3ff]">
                <div
                  className={`h-full transition-[width] duration-200 ease-linear ${progressBarClass}`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderMicroToast = () => {
    if (!renderedMicro) return null;
    const isError = renderedMicro.type === 'error';
    const isSuccess = renderedMicro.type === 'success';

    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed bottom-16 sm:bottom-5 left-1/2 -translate-x-1/2 z-[980] max-w-[90vw] pointer-events-none"
      >
        <div
          style={{
            transform: microVisible ? 'translate3d(0, 0, 0)' : 'translate3d(0, 12px, 0)',
            opacity: microVisible ? 1 : 0,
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
          <span className="truncate max-w-[260px]">{renderedMicro.message}</span>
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

  return (
    <>
      {renderPersistentPopup()}
      {renderMicroToast()}
    </>
  );
};
