import React, { useEffect, useState, useCallback } from 'react';
import {
  Menu,
  Trash2,
  CheckCircle2,
  Newspaper,
  Calendar,
  BookOpen,
  Award,
  Info,
  HelpCircle,
  Send,
  Search,
  ArrowLeft,
  Play,
  Square,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { terminalFetch } from '../api';
import type { TerminalAccount, TerminalPreferences, TerminalView } from '../types';

interface HeaderProps {
  title: string;
  onOpenMenu: () => void;
  right?: React.ReactNode;
}

const ScreenHeader: React.FC<HeaderProps> = ({ title, onOpenMenu, right }) => (
  <header className="h-14 bg-[#000000] border-b border-[#181B22] px-2 flex items-center justify-between gap-2 shrink-0">
    <div className="flex items-center gap-2">
      <button type="button" onClick={onOpenMenu} className="p-2 text-white hover:text-slate-200 cursor-pointer" aria-label="Open menu">
        <Menu className="w-5 h-5" />
      </button>
      <h1 className="text-[19px] font-semibold tracking-tight text-white">{title}</h1>
    </div>
    {right}
  </header>
);

export const UtilityScreen: React.FC<{
  view: TerminalView;
  account?: TerminalAccount | null;
  preferences: TerminalPreferences;
  onOpenMenu: () => void;
  onUpdatePreferences: (patch: Partial<TerminalPreferences>) => void;
  onUnreadChange: (count: number) => void;
  onSyncAccount?: () => void;
  onToast?: (msg: string, kind?: 'ok' | 'err') => void;
}> = ({ view, account = null, preferences, onOpenMenu, onUpdatePreferences, onUnreadChange, onSyncAccount, onToast }) => {
  const [mailbox, setMailbox] = useState<any[]>([]);
  const [selectedMail, setSelectedMail] = useState<any | null>(null);
  const [mailSearchOpen, setMailSearchOpen] = useState(false);
  const [mailSearch, setMailSearch] = useState('');
  const [news, setNews] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [algoBots, setAlgoBots] = useState<any[]>([]);
  const [algoLoading, setAlgoLoading] = useState(false);
  const [algoError, setAlgoError] = useState<string | null>(null);
  const [togglingBotId, setTogglingBotId] = useState<number | null>(null);
  const [lotInput, setLotInput] = useState(String(preferences.defaultLot));

  useEffect(() => {
    setLotInput(String(preferences.defaultLot));
  }, [preferences.defaultLot]);

  const fetchAlgoBots = useCallback(async (silent = false) => {
    if (!account?.id) return;
    if (!silent) setAlgoLoading(true);
    setAlgoError(null);
    try {
      const r = await terminalFetch(`/api/terminal/algo-bots?accountId=${account.id}`);
      setAlgoBots(Array.isArray(r.bots) ? r.bots : []);
    } catch (err: any) {
      if (!silent) setAlgoError(err?.message || 'Unable to load trading algorithms');
    } finally {
      if (!silent) setAlgoLoading(false);
    }
  }, [account?.id]);

  useEffect(() => {
    if (view === 'mailbox' || view === 'messages') {
      terminalFetch('/api/terminal/mailbox')
        .then((res) => {
          const list = Array.isArray(res.messages) ? res.messages : [];
          setMailbox(list);
          onUnreadChange(list.filter((m: any) => !m.is_read).length);
        })
        .catch(() => {});
    } else if (view === 'news') {
      terminalFetch('/api/terminal/news').then((r) => setNews(r.news || [])).catch(() => {});
    } else if (view === 'calendar') {
      terminalFetch('/api/terminal/calendar').then((r) => setEvents(r.events || [])).catch(() => {});
    } else if (view === 'journal') {
      terminalFetch('/api/terminal/journal').then((r) => setLogs(r.logs || [])).catch(() => {});
    } else if (view === 'algo' && account?.id) {
      void fetchAlgoBots(false);
    }
  }, [view, account?.id, onUnreadChange, fetchAlgoBots]);

  // Keep MQL5 trade count & profit refreshed while any algorithm is running
  useEffect(() => {
    if (view !== 'algo' || !account?.id) return;
    const anyRunning = algoBots.some((b) => b.status === 'Running');
    if (!anyRunning) return;
    const timer = setInterval(() => {
      void fetchAlgoBots(true);
    }, 3000);
    return () => clearInterval(timer);
  }, [view, account?.id, algoBots, fetchAlgoBots]);

  const handleToggleBot = async (bot: any) => {
    if (!account?.id || togglingBotId === bot.id) return;
    const nextEnabled = bot.status !== 'Running';
    setTogglingBotId(bot.id);
    setAlgoError(null);
    try {
      const res = await terminalFetch(`/api/terminal/algo-bots/${bot.id}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ accountId: account.id, enabled: nextEnabled }),
      });
      if (Array.isArray(res.bots)) {
        setAlgoBots(res.bots);
      } else {
        await fetchAlgoBots(true);
      }
      onToast?.(
        nextEnabled ? `${bot.botName} started` : `${bot.botName} stopped`,
        'ok'
      );
      if (nextEnabled) {
        setTimeout(() => {
          onSyncAccount?.();
          void fetchAlgoBots(true);
        }, 1200);
      }
    } catch (err: any) {
      const msg = err?.message || 'Unable to change algorithm state';
      setAlgoError(msg);
      onToast?.(msg, 'err');
    } finally {
      setTogglingBotId(null);
    }
  };

  // Messages & Detail Thread matching Screenshots 223135 & 223138
  if (view === 'mailbox' || view === 'messages') {
    const filteredMailbox = mailSearch.trim()
      ? mailbox.filter(
          (m) =>
            String(m.subject || '').toLowerCase().includes(mailSearch.toLowerCase()) ||
            String(m.body || '').toLowerCase().includes(mailSearch.toLowerCase()) ||
            String(m.sender || '').toLowerCase().includes(mailSearch.toLowerCase())
        )
      : mailbox;

    if (selectedMail) {
      const dtLabel = selectedMail.created_at
        ? new Date(selectedMail.created_at).toLocaleDateString([], {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          })
        : 'Today';
      return (
        <div className="h-full bg-[#000000] text-white flex flex-col">
          <header className="h-14 bg-[#000000] border-b border-[#181B22] px-2 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setSelectedMail(null)}
                className="p-2 text-white hover:text-slate-200 cursor-pointer"
                aria-label="Back to messages"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div className="min-w-0">
                <div className="text-[16px] font-semibold text-white truncate">
                  {selectedMail.sender || 'Deriv (SVG) LLC'}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <span className="text-[11px] font-bold text-[#9BA3B0] tracking-wider px-2">MQID</span>
              {selectedMail.user_id && (
                <button
                  type="button"
                  onClick={async () => {
                    await terminalFetch(`/api/terminal/mailbox/${selectedMail.id}`, { method: 'DELETE' }).catch(() => {});
                    setMailbox((cur) => cur.filter((x) => x.id !== selectedMail.id));
                    setSelectedMail(null);
                  }}
                  className="p-2 text-white hover:text-[#F24957] cursor-pointer"
                  aria-label="Delete message"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </header>

          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
            <div className="text-center">
              <span className="px-3 py-1 rounded-full bg-[#1C1E24] text-[11px] font-medium text-[#9BA3B0]">
                {dtLabel}
              </span>
            </div>
            <div className="rounded-2xl bg-[#1A1C22] border border-[#282B33] p-4 space-y-2 max-w-[92%]">
              <div className="text-[14px] font-bold text-white">{selectedMail.subject}</div>
              <p className="text-[13.5px] text-[#D1D5DB] leading-relaxed whitespace-pre-wrap">
                {selectedMail.body}
              </p>
              <div className="text-right text-[11px] terminal-mono text-[#8E95A2]">
                {selectedMail.created_at
                  ? new Date(selectedMail.created_at).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' })
                  : ''}
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader
          title={view === 'messages' ? 'Messages' : 'Mailbox'}
          onOpenMenu={onOpenMenu}
          right={
            <div className="flex items-center gap-1">
              <span className="text-[12px] font-bold text-[#9BA3B0] tracking-wider px-1.5">MQID</span>
              <button
                type="button"
                onClick={() => setMailSearchOpen((v) => !v)}
                className="p-2 text-white hover:text-slate-200 cursor-pointer"
                aria-label="Search messages"
              >
                <Search className="w-5 h-5" />
              </button>
            </div>
          }
        />

        {mailSearchOpen && (
          <div className="px-3 py-2 border-b border-[#181B22]">
            <input
              type="text"
              value={mailSearch}
              onChange={(e) => setMailSearch(e.target.value)}
              placeholder="Search messages"
              className="w-full px-3.5 py-2 bg-[#15171C] rounded-full text-[13px] text-white placeholder:text-[#8E95A2] outline-none"
            />
          </div>
        )}

        <div className="flex-1 overflow-y-auto divide-y divide-[#14171E]">
          {filteredMailbox.map((m) => (
            <div
              key={m.id}
              onClick={async () => {
                setSelectedMail(m);
                if (!m.is_read) {
                  await terminalFetch(`/api/terminal/mailbox/${m.id}/read`, { method: 'POST' }).catch(() => {});
                  const next = mailbox.map((x) => (x.id === m.id ? { ...x, is_read: true } : x));
                  setMailbox(next);
                  onUnreadChange(next.filter((x) => !x.is_read).length);
                }
              }}
              className="px-4 py-3.5 hover:bg-[#0D1017] cursor-pointer flex items-center gap-3.5"
            >
              <div className="w-11 h-11 rounded-full bg-[#1C2A3D] flex items-center justify-center shrink-0">
                <span className="text-[16px] font-bold text-[#2997FF]">
                  {String(m.sender || 'D').slice(0, 1).toUpperCase()}
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-[15px] truncate ${m.is_read ? 'text-slate-200 font-medium' : 'text-white font-bold'}`}>
                    {m.sender || 'Deriv (SVG) LLC'}
                  </span>
                  <span className="text-[11px] terminal-mono text-[#8E95A2] shrink-0">
                    {m.created_at
                      ? new Date(m.created_at).toLocaleDateString([], { day: '2-digit', month: 'short' })
                      : ''}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 mt-0.5">
                  <span className="text-[13px] text-[#9BA3B0] truncate">{m.subject}</span>
                  {!m.is_read && <span className="w-2.5 h-2.5 rounded-full bg-[#2997FF] shrink-0" />}
                </div>
              </div>
            </div>
          ))}
          {filteredMailbox.length === 0 && (
            <div className="py-12 text-center text-sm text-[#8E95A2]">No messages.</div>
          )}
        </div>
      </div>
    );
  }

  if (view === 'news') {
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader title="News" onOpenMenu={onOpenMenu} />
        <div className="flex-1 overflow-y-auto divide-y divide-[#14171E]">
          {news.map((n) => (
            <article key={n.id} className="p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-[10.5px] text-[#2997FF] uppercase font-bold">
                <Newspaper className="w-3.5 h-3.5" /> {n.category} · {n.source}
              </div>
              <h2 className="text-[15px] font-bold text-white">{n.title}</h2>
              <p className="text-[13px] text-[#9BA3B0] leading-relaxed">{n.summary}</p>
              {n.body && <p className="text-[12.5px] text-slate-500 leading-relaxed pt-1">{n.body}</p>}
            </article>
          ))}
          {news.length === 0 && <div className="py-12 text-center text-sm text-[#8E95A2]">No news items.</div>}
        </div>
      </div>
    );
  }

  if (view === 'calendar') {
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader title="Economic calendar" onOpenMenu={onOpenMenu} />
        <div className="flex-1 overflow-y-auto divide-y divide-[#14171E]">
          {events.map((ev) => (
            <div key={ev.id} className="px-4 py-3 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                  <span className="text-xs font-bold text-[#2997FF]">{ev.currency}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                      ev.impact === 'high'
                        ? 'bg-[#F24957]/20 text-[#F24957]'
                        : ev.impact === 'medium'
                          ? 'bg-[#FFA726]/20 text-[#FFA726]'
                          : 'bg-slate-700/40 text-slate-300'
                    }`}
                  >
                    {ev.impact}
                  </span>
                </div>
                <div className="text-sm font-semibold text-white mt-0.5">{ev.title}</div>
                <div className="text-[11px] terminal-mono text-slate-500 mt-0.5">
                  {new Date(ev.event_time).toLocaleString()}
                </div>
              </div>
              <div className="text-right text-[11px] terminal-mono text-slate-400 shrink-0 space-y-0.5">
                <div>F: <span className="text-white">{ev.forecast || '—'}</span></div>
                <div>P: <span className="text-slate-300">{ev.previous || '—'}</span></div>
                {ev.actual && <div>A: <span className="text-[#26A69A]">{ev.actual}</span></div>}
              </div>
            </div>
          ))}
          {events.length === 0 && <div className="py-12 text-center text-sm text-[#8E95A2]">No upcoming events.</div>}
        </div>
      </div>
    );
  }

  if (view === 'journal') {
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader title="Journal" onOpenMenu={onOpenMenu} />
        <div className="flex-1 overflow-y-auto divide-y divide-[#14171E] p-2">
          {logs.map((l) => (
            <div key={l.id} className="px-2 py-2 text-[11.5px] terminal-mono space-y-0.5">
              <div className="flex items-center justify-between text-slate-500">
                <span className="flex items-center gap-1.5">
                  <BookOpen className="w-3 h-3" /> {l.source}
                </span>
                <span>{new Date(l.created_at).toLocaleTimeString([], { hour12: false })}</span>
              </div>
              <div
                className={
                  l.level === 'error'
                    ? 'text-[#F24957]'
                    : l.level === 'warn'
                      ? 'text-[#FFA726]'
                      : 'text-slate-200'
                }
              >
                {l.message}
              </div>
            </div>
          ))}
          {logs.length === 0 && <div className="py-12 text-center text-sm text-[#8E95A2]">No journal logs recorded yet.</div>}
        </div>
      </div>
    );
  }

  if (view === 'settings') {
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader title="Settings" onOpenMenu={onOpenMenu} />
        <div className="p-4 space-y-5 max-w-md">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-300">Default Lot Size (One-Click &amp; New Order)</label>
            <div className="flex gap-2">
              <input
                type="number"
                step="0.001"
                min="0.001"
                value={lotInput}
                onChange={(e) => setLotInput(e.target.value)}
                className="flex-1 px-3 py-2 rounded-lg bg-[#0B0D12] border border-[#1E2433] text-sm terminal-mono text-white outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  const v = Number(lotInput);
                  if (Number.isFinite(v) && v >= 0.001) onUpdatePreferences({ defaultLot: v });
                }}
                className="px-4 py-2 rounded-lg bg-[#2979FF] text-xs font-bold uppercase text-white cursor-pointer"
              >
                Save
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-300">Quotes Display Mode</label>
            <div className="grid grid-cols-2 gap-2">
              {(['advanced', 'simple'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => onUpdatePreferences({ quoteMode: m })}
                  className={`py-2.5 rounded-lg border text-xs font-semibold uppercase cursor-pointer ${
                    preferences.quoteMode === m
                      ? 'bg-[#2997FF]/15 border-[#2997FF] text-[#2997FF]'
                      : 'bg-[#0B0D12] border-[#1A1F2B] text-slate-400'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl bg-[#0B0D12] border border-[#1A1F2B] divide-y divide-[#161B26] text-xs">
            {[
              ['GENERAL', 'Interface Language · System'],
              ['QUOTES', 'Order sounds · Enabled'],
              ['TRADE', 'One-click execution · Synced'],
              ['MESSAGES', 'Push notifications · Managed per account'],
              ['SECURITY', 'Session encryption · TLS 1.3 / Argon2id'],
            ].map(([group, detail]) => (
              <div key={group} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold tracking-wider text-[#2997FF]">{group}</span>
                <span className="text-slate-400">{detail}</span>
              </div>
            ))}
          </div>

          <div className="p-3 rounded-xl bg-[#0B0D12] border border-[#1A1F2B] flex items-center gap-2.5 text-xs text-slate-400">
            <CheckCircle2 className="w-4 h-4 text-[#26A69A] shrink-0" />
            All chart timeframes, indicators, watchlists, and defaults sync to your account.
          </div>
        </div>
      </div>
    );
  }

  // MQL5 Algo Trading — native execution with working Start / Stop control
  if (view === 'algo') {
    const ccy = account?.currency || 'USD';
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader
          title="MQL5 Algo Trading"
          onOpenMenu={onOpenMenu}
          right={
            <button
              type="button"
              onClick={() => void fetchAlgoBots(false)}
              className="p-2 text-[#9BA3B0] hover:text-white cursor-pointer"
              title="Refresh"
              aria-label="Refresh algorithms"
            >
              <RefreshCw className={`w-4 h-4 ${algoLoading ? 'animate-spin' : ''}`} />
            </button>
          }
        />

        <div className="flex-1 overflow-y-auto">
          {account && (
            <div className="px-4 py-2.5 bg-[#0C0E13] border-b border-[#181B22] flex items-center justify-between text-[12px]">
              <span className="text-[#9BA3B0] truncate">
                Account <span className="terminal-mono text-white font-semibold">{account.accountNumber}</span>
              </span>
              <span className="terminal-mono font-bold text-white shrink-0">
                {Number(account.balance || 0).toFixed(2)} {ccy}
              </span>
            </div>
          )}

          {algoError && (
            <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl bg-[#F24957]/15 border border-[#F24957]/40 text-xs text-[#FF8A80]">
              {algoError}
            </div>
          )}

          {algoLoading && algoBots.length === 0 && (
            <div className="py-12 text-center text-sm text-[#8E95A2]">Loading algorithms...</div>
          )}

          <div className="divide-y divide-[#161922]">
            {algoBots.map((bot) => {
              const running = bot.status === 'Running';
              const pnl = Number(bot.totalProfit ?? 0);
              const busy = togglingBotId === bot.id;
              const lastTime = bot.lastTradeAt
                ? new Date(bot.lastTradeAt).toLocaleString([], {
                    month: 'short',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                    hour12: false,
                  })
                : '—';
              return (
                <div key={bot.id} className="px-4 py-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex items-start gap-3">
                      <div
                        className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                          running ? 'bg-[#26A69A]/15 text-[#26A69A]' : 'bg-[#1A1C22] text-[#9BA3B0]'
                        }`}
                      >
                        <Send className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[15px] font-bold text-white truncate">{bot.botName}</div>
                        <div className="text-[12px] text-[#9BA3B0] truncate mt-0.5">
                          {bot.symbol} · {bot.timeframe} · {Number(bot.lotSize)} lot
                        </div>
                      </div>
                    </div>

                    <span
                      className={`px-2.5 py-1 rounded-full text-[10.5px] font-bold uppercase tracking-wide shrink-0 ${
                        running
                          ? 'bg-[#26A69A]/20 text-[#26A69A]'
                          : 'bg-[#1C1E24] text-[#9BA3B0]'
                      }`}
                    >
                      {running ? 'Running' : 'Stopped'}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#0D0F14] border border-[#191C24] px-3 py-2.5 text-[11.5px]">
                    <div>
                      <div className="text-[#8E95A2]">Trades</div>
                      <div className="terminal-mono font-bold text-white mt-0.5">
                        {Number(bot.totalTrades || 0)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#8E95A2]">Net Profit</div>
                      <div className={`terminal-mono font-bold mt-0.5 ${pnl >= 0 ? 'text-[#2997FF]' : 'text-[#F24957]'}`}>
                        {pnl >= 0 ? '+' : ''}
                        {pnl.toFixed(2)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[#8E95A2]">Last Execution</div>
                      <div className="terminal-mono font-medium text-[#D1D5DB] mt-0.5 truncate">
                        {lastTime}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggleBot(bot)}
                    className={`w-full h-11 rounded-xl flex items-center justify-center gap-2 text-[13.5px] font-bold uppercase tracking-wide transition-colors cursor-pointer disabled:opacity-60 ${
                      running
                        ? 'bg-[#D9434E] hover:bg-[#E54E59] text-white'
                        : 'bg-[#2979FF] hover:bg-[#3B86FF] text-white'
                    }`}
                  >
                    {busy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : running ? (
                      <Square className="w-3.5 h-3.5 fill-current" />
                    ) : (
                      <Play className="w-3.5 h-3.5 fill-current" />
                    )}
                    <span>{busy ? 'Updating...' : running ? 'Stop' : 'Start'}</span>
                  </button>
                </div>
              );
            })}
          </div>

          {!algoLoading && algoBots.length === 0 && (
            <div className="py-16 px-6 text-center space-y-2">
              <Send className="w-8 h-8 text-slate-600 mx-auto" />
              <div className="text-[15px] font-semibold text-white">No active algorithms</div>
              <p className="text-[13px] text-[#8E95A2] max-w-xs mx-auto">
                No automated trading algorithms are currently assigned to this account.
              </p>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (view === 'certificates') {
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader title="Certificates" onOpenMenu={onOpenMenu} />
        <div className="p-4 space-y-3 text-xs text-slate-300">
          <div className="p-4 rounded-xl bg-[#0B0D12] border border-[#1A1F2B] flex items-start gap-3">
            <Award className="w-5 h-5 text-[#26A69A] shrink-0" />
            <div className="space-y-1">
              <div className="text-sm font-bold text-white">TLS 1.3 Session Security</div>
              <p className="text-slate-400">All market ticks, account commands, and credentials are protected with encrypted transport and Argon2id hashing.</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (view === 'guide') {
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader title="User guide" onOpenMenu={onOpenMenu} />
        <div className="p-4 space-y-3 text-xs text-slate-300 leading-relaxed">
          <div className="p-4 rounded-xl bg-[#0B0D12] border border-[#1A1F2B] space-y-2">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <HelpCircle className="w-4 h-4 text-[#2997FF]" /> Quick Trading Tips
            </div>
            <p>• Tap any Volatility index in Quotes for New Order, Chart, Overview, Market Statistics, or Properties.</p>
            <p>• Use the one-click SELL/BUY bar at the top of Charts for instant market execution.</p>
            <p>• Tap the clock icon on Charts to open the Order-on-Chart dock with dashed preview lines.</p>
            <p>• Open MQL5 Algo Trading from the menu to Start or Stop your account&apos;s assigned algorithm.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full bg-[#000000] text-white flex flex-col">
      <ScreenHeader title="About" onOpenMenu={onOpenMenu} />
      <div className="p-6 text-center space-y-3">
        <div className="w-16 h-16 rounded-full bg-[#FF444F] flex items-center justify-center mx-auto shadow-lg shadow-[#FF444F]/20">
          <span className="text-4xl font-black italic text-white leading-none -mt-1">d</span>
        </div>
        <h2 className="text-lg font-bold text-white">Deriv (SVG) LLC</h2>
        <div className="text-xs text-slate-300 font-semibold">MetaTrader 5 Build 6380</div>
        <div className="flex items-center justify-center gap-1 text-[#FACC15] text-sm" aria-label="5 out of 5 stars">
          <span>★</span><span>★</span><span>★</span><span>★</span><span>★</span>
        </div>
        <p className="text-xs text-slate-400 max-w-xs mx-auto leading-relaxed">
          Deriv (SVG) LLC mobile trading terminal for Volatility indices and real-time market execution.
        </p>
        <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 pt-2">
          <Info className="w-3.5 h-3.5" /> Version 5.0
        </div>
      </div>
    </div>
  );
};
