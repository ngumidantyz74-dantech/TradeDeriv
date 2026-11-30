import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronsDown,
  ChevronUp,
  CreditCard,
  Info,
  MoreVertical,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiFetch } from '../lib/api';

export interface MpesaLedgerMessage {
  id: number;
  userId: number | null;
  userPhone: string;
  mpesaCode: string;
  direction: 'in' | 'out' | 'failed';
  counterpartyName: string;
  counterpartyPhone: string;
  accountRef: string;
  amountKsh: number;
  feeKsh: number;
  newBalanceKsh: number | null;
  dailyLimitRemaining: number | null;
  smsBody: string;
  source: string;
  referenceId: string;
  txTimestamp: string;
}

function formatKshCompactUi(amount: number): string {
  const num = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  const rounded = Math.round(num * 100) / 100;
  const isWhole = Math.abs(rounded - Math.round(rounded)) < 1e-6;
  return rounded.toLocaleString('en-US', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function formatDayPillLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Today';
  const now = new Date();
  const key = (dt: Date) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(dt);
  const todayKey = key(now);
  const yest = new Date(now.getTime() - 86_400_000);
  const msgKey = key(d);
  if (msgKey === todayKey) return 'Today';
  if (msgKey === key(yest)) return 'Yesterday';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

function formatMsgClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

function maskPhoneSubtitle(msg: MpesaLedgerMessage): string {
  if (msg.accountRef && !/^0\d{9}$/.test(msg.accountRef)) {
    return `Account ${msg.accountRef}`;
  }
  const phone = msg.counterpartyPhone || msg.accountRef || '';
  if (!phone) return '';
  if (phone.length >= 9) {
    return `Account xxx${phone.slice(-3)}`;
  }
  return phone;
}

function renderSmsBodyNodes(text: string): React.ReactNode[] {
  const pattern = /(https:\/\/saf\.cx\/[A-Za-z0-9._-]+|\b0[17]\d{2}(?:\*{3}\d{3}|\d{6})\b)/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<span key={`t-${idx++}`}>{text.slice(lastIndex, match.index)}</span>);
    }
    const token = match[0];
    parts.push(
      <span
        key={`h-${idx++}`}
        className="text-[#2B8CFF] underline underline-offset-2 font-normal"
      >
        {token}
      </span>
    );
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(<span key={`t-${idx++}`}>{text.slice(lastIndex)}</span>);
  }
  return parts;
}

export const MpesaLogoBadge: React.FC<{ size?: 'sm' | 'md' }> = ({ size = 'md' }) => {
  const dims = size === 'sm' ? 'w-6 h-6' : 'w-9 h-9';
  return (
    <span
      className={`${dims} rounded-full bg-white border border-slate-200/80 shadow-xs flex items-center justify-center shrink-0 overflow-hidden select-none`}
      aria-hidden="true"
    >
      <span className="flex items-center font-extrabold tracking-[-0.04em] leading-none text-[#1f9d55]" style={{ fontSize: size === 'sm' ? '6px' : '7.5px' }}>
        <span>M</span>
        <span className="inline-block w-[3px] h-[5px] rounded-[1px] bg-[#ef4444] mx-[0.5px] -rotate-12" />
        <span>PESA</span>
      </span>
    </span>
  );
};

export const MpesaMessagesModal: React.FC = () => {
  const { mpesaChatOpen, setMpesaChatOpen, setActiveTab, user, toast } = useApp();
  const [messages, setMessages] = useState<MpesaLedgerMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    bottomAnchorRef.current?.scrollIntoView({ behavior, block: 'end' });
  }, []);

  const loadMessages = useCallback(async (isRefresh = false) => {
    if (!user) return;
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await apiFetch<{ messages: MpesaLedgerMessage[] }>('/api/cashier/mpesa/messages');
      const list = Array.isArray(res?.messages) ? res.messages : [];
      setMessages(list);
      requestAnimationFrame(() => {
        setTimeout(() => scrollToBottom(isRefresh ? 'smooth' : 'auto'), 40);
      });
    } catch {
      // Fallback: if toast carried an SMS and API failed, keep existing messages visible
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user, scrollToBottom]);

  useEffect(() => {
    if (!mpesaChatOpen) return;
    loadMessages(false);
  }, [mpesaChatOpen, loadMessages]);

  useEffect(() => {
    if (!mpesaChatOpen) return;
    const handler = () => {
      loadMessages(true);
    };
    window.addEventListener('td:mpesa_ledger_updated', handler);
    return () => window.removeEventListener('td:mpesa_ledger_updated', handler);
  }, [mpesaChatOpen, loadMessages]);

  // Also refresh cleanly when an M-Pesa Truecaller notification arrives while chat is open
  useEffect(() => {
    if (mpesaChatOpen && toast?.variant === 'truecaller') {
      loadMessages(true);
    }
  }, [mpesaChatOpen, toast?.id, toast?.variant, loadMessages]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(distFromBottom > 140);
  };

  const groupedByDay = useMemo(() => {
    const groups: { dayLabel: string; items: MpesaLedgerMessage[] }[] = [];
    for (const m of messages) {
      const label = formatDayPillLabel(m.txTimestamp);
      const last = groups[groups.length - 1];
      if (last && last.dayLabel === label) {
        last.items.push(m);
      } else {
        groups.push({ dayLabel: label, items: [m] });
      }
    }
    return groups;
  }, [messages]);

  if (!mpesaChatOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="MPESA Messages"
      className="fixed inset-0 z-[960] bg-[#F7F8FA] dark:bg-[#0B0C0F] text-[#1D2228] dark:text-[#ECEFF4] flex flex-col"
    >
      {/* Truecaller SMS Header */}
      <header
        className="h-14 px-3 sm:px-5 flex items-center justify-between border-b border-slate-200/80 dark:border-white/[0.06] bg-white dark:bg-[#0B0C0F] shrink-0"
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setMpesaChatOpen(false)}
            aria-label="Close MPESA messages"
            className="w-9 h-9 -ml-1 rounded-full flex items-center justify-center text-[#1D2228] dark:text-[#E5E7EB] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <MpesaLogoBadge size="md" />
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold leading-tight truncate">MPESA</h2>
          </div>
        </div>

        <button
          type="button"
          onClick={() => loadMessages(true)}
          aria-label="Sync MPESA messages"
          className="relative w-9 h-9 rounded-full flex items-center justify-center text-[#525866] dark:text-[#C5CAD3] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
        >
          {refreshing ? (
            <RefreshCw className="w-4 h-4 animate-spin text-[#2B8CFF]" />
          ) : (
            <MoreVertical className="w-5 h-5" />
          )}
          {!refreshing && (
            <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[#2B8CFF]" />
          )}
        </button>
      </header>

      {/* Scrollable Chronological Smart SMS Thread (oldest -> newest at bottom) */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="relative flex-1 overflow-y-auto px-3 sm:px-6 pt-3 pb-4"
      >
        <div className="max-w-[540px] mx-auto space-y-3">
          {loading && messages.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-500 dark:text-[#8C939E]">
              Loading MPESA messages...
            </div>
          ) : messages.length === 0 ? (
            <div className="py-16 text-center space-y-2">
              <p className="text-sm font-medium text-slate-600 dark:text-[#9CA3AF]">No MPESA messages yet</p>
              <p className="text-xs text-slate-500 dark:text-[#6B7280]">
                Deposits, withdrawals, and synced ZuriApp transfers appear here in real time.
              </p>
            </div>
          ) : (
            groupedByDay.map((group) => (
              <div key={group.dayLabel} className="space-y-3">
                {/* Centered Day Pill */}
                <div className="flex justify-center py-1">
                  <span className="px-3 py-1 rounded-full text-[11px] font-medium bg-[#585E67] text-white dark:bg-[#23262C] dark:text-[#D1D5DB]">
                    {group.dayLabel}
                  </span>
                </div>

                {group.items.map((msg, idx) => {
                  const key = `${msg.id}-${msg.referenceId || idx}`;
                  const isCollapsed = collapsedMap[key] === true;
                  const isIncoming = msg.direction === 'in';
                  const isFailed = msg.direction === 'failed';
                  const subtitle = maskPhoneSubtitle(msg);
                  const clock = formatMsgClock(msg.txTimestamp);

                  return (
                    <div key={key} className="flex flex-col items-start">
                      <div className="w-[90%] sm:w-[84%] rounded-[18px] px-3.5 py-3 bg-[#EDEFF3] dark:bg-[#1D1F24] border border-slate-200/80 dark:border-white/[0.06] text-[#1D2228] dark:text-[#ECEFF4]">
                        {/* Full M-Pesa SMS Body (collapsible like Truecaller Smart SMS) */}
                        <div
                          onClick={() =>
                            setCollapsedMap((prev) => ({ ...prev, [key]: !prev[key] }))
                          }
                          className="cursor-pointer"
                        >
                          {isCollapsed ? (
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-[12.5px] text-slate-600 dark:text-[#A3AAB5] truncate">
                                {msg.smsBody}
                              </p>
                              <ChevronDown className="w-4 h-4 shrink-0 text-slate-500 dark:text-[#8E959E]" />
                            </div>
                          ) : (
                            <div className="relative">
                              <p className="text-[13.5px] leading-[1.42] whitespace-pre-wrap break-words pr-5">
                                {renderSmsBodyNodes(msg.smsBody)}
                              </p>
                              {!isFailed && (
                                <ChevronUp className="w-4 h-4 text-slate-500 dark:text-[#8E959E] absolute right-0 bottom-0.5" />
                              )}
                            </div>
                          )}
                        </div>

                        {/* Embedded Smart SMS Transaction Card (omitted on failed messages just like screenshot) */}
                        {!isFailed && (
                          <div className="mt-2.5 rounded-[14px] px-3.5 py-3 bg-white dark:bg-[#0B0C0F] border border-slate-200 dark:border-white/[0.12]">
                            <div className="flex items-center gap-2 text-[12px] text-slate-500 dark:text-[#9AA0A6]">
                              <CreditCard className="w-3.5 h-3.5 text-[#2B8CFF] shrink-0" />
                              <span>Transaction</span>
                            </div>

                            <div className="mt-2.5 flex items-end justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-[14.5px] font-semibold text-[#111319] dark:text-white truncate">
                                  {msg.counterpartyName}
                                </p>
                                {subtitle && (
                                  <p className="text-[12px] text-slate-500 dark:text-[#8E959E] truncate mt-0.5">
                                    {subtitle}
                                  </p>
                                )}
                              </div>
                              <span
                                className={`text-[14px] font-bold tabular-nums whitespace-nowrap shrink-0 ${
                                  isIncoming
                                    ? 'text-[#15965b] dark:text-[#22C55E]'
                                    : 'text-[#C25E00] dark:text-[#E67E22]'
                                }`}
                              >
                                {isIncoming ? '+' : '-'} KSH {formatKshCompactUi(msg.amountKsh)}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Metadata Caption matching screenshot: ! Spam · SMS [1] · 19:41 */}
                      <div className="mt-1.5 ml-1 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-[#7D838C]">
                        <ShieldAlert className="w-3 h-3 opacity-80" />
                        <span>
                          Spam &middot; SMS <span className="inline-block px-1 py-0 rounded bg-slate-200 dark:bg-[#2A2D33] text-[9.5px] font-bold">1</span> &middot; {clock}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))
          )}
          <div ref={bottomAnchorRef} className="h-1" />
        </div>

        {/* Floating Scroll-To-Bottom Button */}
        {showScrollBottom && (
          <button
            type="button"
            onClick={() => scrollToBottom('smooth')}
            aria-label="Jump to latest MPESA message"
            className="fixed bottom-24 right-4 sm:right-8 w-10 h-10 rounded-full bg-[#1C2B3A] text-[#4EA1FF] shadow-lg flex items-center justify-center hover:bg-[#23374B] cursor-pointer"
          >
            <ChevronsDown className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Truecaller Bottom Actions & Read-Only Footer */}
      <footer
        className="px-4 pt-2 pb-4 bg-[#F7F8FA] dark:bg-[#0B0C0F] shrink-0"
        style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}
      >
        <div className="flex items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => loadMessages(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-slate-300 dark:border-white/20 bg-white dark:bg-[#14161A] text-[13px] font-medium hover:bg-slate-50 dark:hover:bg-white/5 cursor-pointer"
          >
            <ShieldAlert className="w-4 h-4 text-[#EF4444]" />
            <span>Report</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMpesaChatOpen(false);
              setActiveTab('portfolio');
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-slate-300 dark:border-white/20 bg-white dark:bg-[#14161A] text-[13px] font-medium hover:bg-slate-50 dark:hover:bg-white/5 cursor-pointer"
          >
            <Info className="w-4 h-4 text-[#2B8CFF]" />
            <span>View profile</span>
          </button>
        </div>

        <p className="text-[11.5px] text-center text-slate-500 dark:text-[#787E85] mt-3">
          Replying is not supported by this sender
        </p>
      </footer>
    </div>
  );
};
