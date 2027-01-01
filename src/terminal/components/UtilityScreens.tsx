import React, { useEffect, useState } from 'react';
import { Menu, Trash2, CheckCircle2, Mail, Newspaper, Calendar, BookOpen, Award, Info, HelpCircle, Send } from 'lucide-react';
import { terminalFetch } from '../api';
import type { TerminalAccount, TerminalPreferences, TerminalView } from '../types';

interface HeaderProps {
  title: string;
  onOpenMenu: () => void;
}

const ScreenHeader: React.FC<HeaderProps> = ({ title, onOpenMenu }) => (
  <header className="h-14 bg-[#0B0D12] border-b border-[#1A1F2B] px-3 flex items-center gap-3 shrink-0">
    <button type="button" onClick={onOpenMenu} className="p-2 text-slate-300 hover:text-white cursor-pointer">
      <Menu className="w-5 h-5" />
    </button>
    <h1 className="text-base font-semibold tracking-tight text-white">{title}</h1>
  </header>
);

export const UtilityScreen: React.FC<{
  view: TerminalView;
  account?: TerminalAccount | null;
  preferences: TerminalPreferences;
  onOpenMenu: () => void;
  onUpdatePreferences: (patch: Partial<TerminalPreferences>) => void;
  onUnreadChange: (count: number) => void;
}> = ({ view, account = null, preferences, onOpenMenu, onUpdatePreferences, onUnreadChange }) => {
  const [mailbox, setMailbox] = useState<any[]>([]);
  const [selectedMail, setSelectedMail] = useState<any | null>(null);
  const [news, setNews] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [algoBots, setAlgoBots] = useState<any[]>([]);
  const [algoLoading, setAlgoLoading] = useState(false);
  const [lotInput, setLotInput] = useState(String(preferences.defaultLot));

  useEffect(() => {
    setLotInput(String(preferences.defaultLot));
  }, [preferences.defaultLot]);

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
      setAlgoLoading(true);
      terminalFetch(`/api/terminal/algo-bots?accountId=${account.id}`)
        .then((r) => setAlgoBots(Array.isArray(r.bots) ? r.bots : []))
        .catch(() => setAlgoBots([]))
        .finally(() => setAlgoLoading(false));
    }
  }, [view, account?.id, onUnreadChange]);

  if (view === 'mailbox' || view === 'messages') {
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader title={view === 'messages' ? 'Messages' : 'Mailbox'} onOpenMenu={onOpenMenu} />
        <div className="flex-1 overflow-y-auto divide-y divide-[#141821]">
          {mailbox.map((m) => (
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
              className="px-4 py-3 hover:bg-[#0D1017] cursor-pointer flex items-start justify-between gap-2"
            >
              <div className="min-w-0 flex items-start gap-2.5">
                <Mail className={`w-4 h-4 mt-0.5 shrink-0 ${m.is_read ? 'text-slate-500' : 'text-[#2196F3]'}`} />
                <div className="min-w-0">
                  <div className={`text-sm truncate ${m.is_read ? 'text-slate-300' : 'text-white font-bold'}`}>
                    {m.subject}
                  </div>
                  <div className="text-[11px] text-slate-500">{m.sender}</div>
                  {selectedMail?.id === m.id && (
                    <p className="text-xs text-slate-300 mt-2 leading-relaxed">{m.body}</p>
                  )}
                </div>
              </div>
              {m.user_id && (
                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation();
                    await terminalFetch(`/api/terminal/mailbox/${m.id}`, { method: 'DELETE' }).catch(() => {});
                    setMailbox((cur) => cur.filter((x) => x.id !== m.id));
                  }}
                  className="p-1 text-slate-500 hover:text-[#EF5350] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
          {mailbox.length === 0 && (
            <div className="py-12 text-center text-xs text-slate-500">No messages.</div>
          )}
        </div>
      </div>
    );
  }

  if (view === 'news') {
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader title="News" onOpenMenu={onOpenMenu} />
        <div className="flex-1 overflow-y-auto divide-y divide-[#141821]">
          {news.map((n) => (
            <article key={n.id} className="p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-[10px] text-[#2196F3] uppercase font-bold">
                <Newspaper className="w-3.5 h-3.5" /> {n.category} · {n.source}
              </div>
              <h2 className="text-sm font-bold text-white">{n.title}</h2>
              <p className="text-xs text-slate-400 leading-relaxed">{n.summary}</p>
              {n.body && <p className="text-xs text-slate-500 leading-relaxed pt-1">{n.body}</p>}
            </article>
          ))}
          {news.length === 0 && <div className="py-12 text-center text-xs text-slate-500">No news items.</div>}
        </div>
      </div>
    );
  }

  if (view === 'calendar') {
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader title="Economic Calendar" onOpenMenu={onOpenMenu} />
        <div className="flex-1 overflow-y-auto divide-y divide-[#141821]">
          {events.map((ev) => (
            <div key={ev.id} className="px-4 py-3 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                  <span className="text-xs font-bold text-[#2196F3]">{ev.currency}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                      ev.impact === 'high'
                        ? 'bg-[#EF5350]/20 text-[#EF5350]'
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
          {events.length === 0 && <div className="py-12 text-center text-xs text-slate-500">No upcoming events.</div>}
        </div>
      </div>
    );
  }

  if (view === 'journal') {
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader title="Journal" onOpenMenu={onOpenMenu} />
        <div className="flex-1 overflow-y-auto divide-y divide-[#141821] p-2">
          {logs.map((l) => (
            <div key={l.id} className="px-2 py-2 text-[11px] terminal-mono space-y-0.5">
              <div className="flex items-center justify-between text-slate-500">
                <span className="flex items-center gap-1.5">
                  <BookOpen className="w-3 h-3" /> {l.source}
                </span>
                <span>{new Date(l.created_at).toLocaleTimeString([], { hour12: false })}</span>
              </div>
              <div
                className={
                  l.level === 'error'
                    ? 'text-[#EF5350]'
                    : l.level === 'warn'
                      ? 'text-[#FFA726]'
                      : 'text-slate-200'
                }
              >
                {l.message}
              </div>
            </div>
          ))}
          {logs.length === 0 && <div className="py-12 text-center text-xs text-slate-500">No journal logs recorded yet.</div>}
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
                className="px-4 py-2 rounded-lg bg-[#2196F3] text-xs font-bold uppercase text-white cursor-pointer"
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
                      ? 'bg-[#2196F3]/15 border-[#2196F3] text-[#2196F3]'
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
                <span className="text-[10px] font-bold tracking-wider text-[#2196F3]">{group}</span>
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

  if (view === 'algo') {
    const ccy = account?.currency || 'USD';
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <ScreenHeader title="MQL5 Algo Trading" onOpenMenu={onOpenMenu} />
        <div className="flex-1 overflow-y-auto divide-y divide-[#141821]">
          {algoLoading && (
            <div className="py-10 text-center text-xs text-slate-500">Loading algorithms...</div>
          )}
          {!algoLoading && algoBots.map((bot) => {
            const running = bot.status === 'Running';
            const pnl = Number(bot.totalProfit ?? 0);
            return (
              <div key={bot.id} className="px-4 py-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0 flex items-start gap-3">
                  <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${running ? 'bg-[#26A69A]/15 text-[#26A69A]' : 'bg-[#1A1F2B] text-slate-400'}`}>
                    <Send className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-white truncate">{bot.botName}</div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {bot.symbol} · {bot.timeframe} · {Number(bot.lotSize)} lot
                    </div>
                    <div className="text-[11px] terminal-mono text-slate-500 mt-0.5">
                      {Number(bot.totalTrades || 0)} trades
                    </div>
                  </div>
                </div>
                <div className="text-right shrink-0 space-y-1">
                  <span
                    className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                      running ? 'bg-[#26A69A]/20 text-[#26A69A]' : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {running ? 'Running' : 'Paused'}
                  </span>
                  <div className={`text-xs font-bold terminal-mono ${pnl >= 0 ? 'text-[#2196F3]' : 'text-[#EF5350]'}`}>
                    {pnl >= 0 ? '+' : ''}
                    {pnl.toFixed(2)} {ccy}
                  </div>
                </div>
              </div>
            );
          })}
          {!algoLoading && algoBots.length === 0 && (
            <div className="py-16 px-6 text-center space-y-2">
              <Send className="w-8 h-8 text-slate-600 mx-auto" />
              <div className="text-sm font-semibold text-slate-300">No active algorithms</div>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">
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
        <ScreenHeader title="User Guide" onOpenMenu={onOpenMenu} />
        <div className="p-4 space-y-3 text-xs text-slate-300 leading-relaxed">
          <div className="p-4 rounded-xl bg-[#0B0D12] border border-[#1A1F2B] space-y-2">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <HelpCircle className="w-4 h-4 text-[#2196F3]" /> Quick Trading Tips
            </div>
            <p>• Tap any symbol in Quotes for New Order, Chart, Properties, Depth of Market, or Simple/Advanced view.</p>
            <p>• Use the one-click SELL/BUY bar at the top of Charts for instant market execution.</p>
            <p>• Tap the clock icon on Charts to open the Order-on-Chart dock with dashed preview lines for all 7 order types.</p>
            <p>• Fractional lots down to 0.001 (Volatility 75 Index) and 0.005 (Volatility 25/50 1s Index) are supported.</p>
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
          Unified real-time multi-asset trading terminal for Synthetic Indices, Forex, Metals, Indices, and Crypto.
        </p>
        <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 pt-2">
          <Info className="w-3.5 h-3.5" /> Version 5.0
        </div>
      </div>
    </div>
  );
};
