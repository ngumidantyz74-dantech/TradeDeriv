import React, { useCallback, useEffect, useState } from 'react';
import { Bot, Play, Pause, Square, Plus, Trash2, Edit3, Users, ScrollText, Zap, X } from 'lucide-react';

interface Props {
  adminFetch: (url: string, opts?: RequestInit) => Promise<any>;
  flash: (msg: string, type?: 'ok' | 'err') => void;
  accounts: any[];
  instruments: any[];
  onRefreshParents?: () => void;
}

const DEFAULT_FORM = {
  name: '',
  description: '',
  symbol: 'Volatility 75 Index',
  timeframe: 'M1',
  lot_size: '0.001',
  sl_points: '0',
  tp_points: '0',
  max_concurrent_trades: '1',
  trade_interval_seconds: '30',
  target_win_rate_pct: '75',
  min_profit_usd: '0.50',
  max_profit_usd: '5.00',
  status: 'paused',
};

const TIMEFRAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'];

export const AdminScalperBotsTab: React.FC<Props> = ({
  adminFetch,
  flash,
  accounts,
  instruments,
  onRefreshParents,
}) => {
  const [bots, setBots] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ ...DEFAULT_FORM });

  const [selectedBot, setSelectedBot] = useState<any | null>(null);
  const [panelTab, setPanelTab] = useState<'accounts' | 'logs'>('accounts');
  const [botAccounts, setBotAccounts] = useState<any[]>([]);
  const [botLogs, setBotLogs] = useState<any[]>([]);
  const [logSummary, setLogSummary] = useState<any>(null);

  const [assignForm, setAssignForm] = useState({
    account_id: '',
    custom_lot_size: '',
    daily_profit_target: '',
  });

  const loadBots = useCallback(async () => {
    setLoading(true);
    try {
      const r = await adminFetch('/api/admin/terminal/scalper-bots');
      setBots(r.bots || []);
    } catch (err: any) {
      flash(err?.message || 'Failed to load scalper bots', 'err');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, flash]);

  const loadBotDetails = useCallback(
    async (botId: number) => {
      try {
        const [accRes, logRes] = await Promise.all([
          adminFetch(`/api/admin/terminal/scalper-bots/${botId}/accounts`),
          adminFetch(`/api/admin/terminal/scalper-bots/${botId}/logs`),
        ]);
        setBotAccounts(accRes.accounts || []);
        setBotLogs(logRes.logs || []);
        setLogSummary(logRes.summary || null);
      } catch (err: any) {
        flash(err?.message || 'Failed to load bot details', 'err');
      }
    },
    [adminFetch, flash]
  );

  useEffect(() => {
    void loadBots();
  }, [loadBots]);

  useEffect(() => {
    if (selectedBot) {
      void loadBotDetails(Number(selectedBot.id));
    }
  }, [selectedBot, loadBotDetails]);

  const openCreate = () => {
    setEditingId(null);
    setForm({ ...DEFAULT_FORM });
    setShowForm(true);
  };

  const openEdit = (bot: any) => {
    setEditingId(Number(bot.id));
    setForm({
      name: String(bot.name || ''),
      description: String(bot.description || ''),
      symbol: String(bot.symbol || 'Volatility 75 Index'),
      timeframe: String(bot.timeframe || 'M1'),
      lot_size: String(Number(bot.lot_size ?? 0.001)),
      sl_points: String(Number(bot.sl_points ?? 0)),
      tp_points: String(Number(bot.tp_points ?? 0)),
      max_concurrent_trades: String(Number(bot.max_concurrent_trades ?? 1)),
      trade_interval_seconds: String(Number(bot.trade_interval_seconds ?? 30)),
      target_win_rate_pct: String(Number(bot.target_win_rate_pct ?? 75)),
      min_profit_usd: String(Number(bot.min_profit_usd ?? 0.5)),
      max_profit_usd: String(Number(bot.max_profit_usd ?? 5)),
      status: String(bot.status || 'paused'),
    });
    setShowForm(true);
  };

  const saveBot = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingId) {
        await adminFetch(`/api/admin/terminal/scalper-bots/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(form),
        });
        flash('Scalper bot updated', 'ok');
      } else {
        await adminFetch('/api/admin/terminal/scalper-bots', {
          method: 'POST',
          body: JSON.stringify(form),
        });
        flash('Scalper bot created', 'ok');
      }
      setShowForm(false);
      setEditingId(null);
      await loadBots();
    } catch (err: any) {
      flash(err?.message || 'Failed to save scalper bot', 'err');
    }
  };

  const setBotStatus = async (botId: number, status: 'active' | 'paused' | 'stopped') => {
    try {
      await adminFetch(`/api/admin/terminal/scalper-bots/${botId}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      await loadBots();
      if (selectedBot && Number(selectedBot.id) === botId) {
        setSelectedBot({ ...selectedBot, status });
      }
      flash(`Bot ${status}`, 'ok');
    } catch (err: any) {
      flash(err?.message || 'Status update failed', 'err');
    }
  };

  const deleteBot = async (botId: number) => {
    try {
      await adminFetch(`/api/admin/terminal/scalper-bots/${botId}`, { method: 'DELETE' });
      if (selectedBot && Number(selectedBot.id) === botId) {
        setSelectedBot(null);
      }
      await loadBots();
      flash('Scalper bot deleted', 'ok');
    } catch (err: any) {
      flash(err?.message || 'Delete failed', 'err');
    }
  };

  const runTick = async (botId: number, opts: { forceOpen?: boolean; forceCloseAll?: boolean }) => {
    try {
      const r = await adminFetch(`/api/admin/terminal/scalper-bots/${botId}/run-tick`, {
        method: 'POST',
        body: JSON.stringify(opts),
      });
      flash(
        `Tick done: opened ${r.result?.opened ?? 0}, closed ${r.result?.closed ?? 0}, errors ${r.result?.errors ?? 0}`,
        'ok'
      );
      await loadBots();
      if (selectedBot && Number(selectedBot.id) === botId) {
        await loadBotDetails(botId);
      }
    } catch (err: any) {
      flash(err?.message || 'Tick execution failed', 'err');
    }
  };

  const assignAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBot || !assignForm.account_id) return;
    try {
      await adminFetch(`/api/admin/terminal/scalper-bots/${selectedBot.id}/accounts`, {
        method: 'POST',
        body: JSON.stringify({
          account_id: Number(assignForm.account_id),
          is_enabled: true,
          custom_lot_size: assignForm.custom_lot_size || null,
          daily_profit_target: assignForm.daily_profit_target || null,
        }),
      });
      setAssignForm({ account_id: '', custom_lot_size: '', daily_profit_target: '' });
      await Promise.all([loadBotDetails(Number(selectedBot.id)), loadBots()]);
      flash('Account assigned to scalper bot', 'ok');
    } catch (err: any) {
      flash(err?.message || 'Account assignment failed', 'err');
    }
  };

  const symbolOptions = instruments.length > 0
    ? instruments.map((i) => String(i.symbol))
    : [
        'Volatility 75 Index',
        'Volatility 100 Index',
        'Volatility 25 (1s) Index',
        'Volatility 50 (1s) Index',
        'Step Index',
        'Boom 1000 Index',
        'Crash 1000 Index',
        'EURUSD',
        'GBPUSD',
        'XAUUSD',
      ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="flex items-center gap-2">
            <Bot className="w-4 h-4 text-[#2196F3]" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Internal Scalper Bots ({bots.length})
            </h3>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Admin-only configuration. Target win rates and profit bands are strictly hidden from all client APIs and terminal screens.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void loadBots();
              onRefreshParents?.();
            }}
            className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-white/[0.06] text-xs font-semibold cursor-pointer"
          >
            {loading ? 'Loading...' : 'Reload'}
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="px-3 py-1.5 rounded-lg bg-[#2196F3] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> New Bot
          </button>
        </div>
      </div>

      {/* Bots Table */}
      <div className="overflow-x-auto border border-slate-200 dark:border-[#262C3A] rounded-xl">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 dark:bg-black/40 text-left">
            <tr>
              <th className="p-2.5">Bot</th>
              <th className="p-2.5">Symbol / TF</th>
              <th className="p-2.5">Lot / Cap</th>
              <th className="p-2.5">Admin Win Rate</th>
              <th className="p-2.5">Profit Band ($)</th>
              <th className="p-2.5">Accounts</th>
              <th className="p-2.5">W / L / PnL</th>
              <th className="p-2.5">Status</th>
              <th className="p-2.5 text-right">Controls</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
            {bots.map((b) => {
              const totalPnl = Number(b.total_profit ?? 0);
              return (
                <tr key={b.id} className={selectedBot?.id === b.id ? 'bg-[#2196F3]/5' : ''}>
                  <td className="p-2.5">
                    <div className="font-bold text-slate-900 dark:text-white">{b.name}</div>
                    <div className="text-[10px] text-slate-400">#{b.id} · every {b.trade_interval_seconds}s</div>
                  </td>
                  <td className="p-2.5">
                    <div className="font-medium">{b.symbol}</div>
                    <div className="text-[10px] text-slate-400">{b.timeframe}</div>
                  </td>
                  <td className="p-2.5 font-mono">
                    {Number(b.lot_size)} / {b.max_concurrent_trades}
                  </td>
                  <td className="p-2.5 font-mono font-bold text-[#2196F3]">
                    {Number(b.target_win_rate_pct).toFixed(1)}%
                  </td>
                  <td className="p-2.5 font-mono">
                    {Number(b.min_profit_usd).toFixed(2)} – {Number(b.max_profit_usd).toFixed(2)}
                  </td>
                  <td className="p-2.5 font-mono">
                    {b.active_assigned_count}/{b.assigned_count}
                  </td>
                  <td className="p-2.5 font-mono">
                    <span className="text-[#26A69A]">{b.winning_trades}W</span> /{' '}
                    <span className="text-[#EF5350]">{b.losing_trades}L</span> ·{' '}
                    <span className={totalPnl >= 0 ? 'text-[#2196F3]' : 'text-[#EF5350]'}>
                      {totalPnl >= 0 ? '+' : ''}
                      {totalPnl.toFixed(2)}
                    </span>
                  </td>
                  <td className="p-2.5">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                        b.status === 'active'
                          ? 'bg-[#26A69A]/20 text-[#26A69A]'
                          : b.status === 'paused'
                            ? 'bg-amber-500/20 text-amber-500'
                            : 'bg-[#EF5350]/20 text-[#EF5350]'
                      }`}
                    >
                      {b.status}
                    </span>
                  </td>
                  <td className="p-2.5 text-right whitespace-nowrap space-x-1.5">
                    <button
                      type="button"
                      title="Start"
                      onClick={() => setBotStatus(Number(b.id), 'active')}
                      className="p-1 rounded bg-[#26A69A]/15 text-[#26A69A] cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Pause"
                      onClick={() => setBotStatus(Number(b.id), 'paused')}
                      className="p-1 rounded bg-amber-500/15 text-amber-500 cursor-pointer"
                    >
                      <Pause className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Stop"
                      onClick={() => setBotStatus(Number(b.id), 'stopped')}
                      className="p-1 rounded bg-[#EF5350]/15 text-[#EF5350] cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Assign Accounts & Logs"
                      onClick={() => {
                        setSelectedBot(b);
                        setPanelTab('accounts');
                      }}
                      className="px-2 py-1 rounded bg-[#2196F3]/15 text-[#2196F3] font-semibold cursor-pointer"
                    >
                      Manage
                    </button>
                    <button
                      type="button"
                      title="Edit"
                      onClick={() => openEdit(b)}
                      className="p-1 rounded bg-slate-200 dark:bg-white/[0.08] cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Delete"
                      onClick={() => deleteBot(Number(b.id))}
                      className="p-1 rounded bg-[#EF5350]/15 text-[#EF5350] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              );
            })}
            {bots.length === 0 && (
              <tr>
                <td colSpan={9} className="p-6 text-center text-slate-400">
                  No scalper bots configured yet. Click "New Bot" to create one.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Selected Bot Panel (Accounts & Logs) */}
      {selectedBot && (
        <div className="p-4 rounded-xl border border-slate-200 dark:border-[#262C3A] bg-white dark:bg-[#0D1118] space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">
                {selectedBot.name} <span className="text-xs font-normal text-slate-400">({selectedBot.symbol})</span>
              </div>
              <div className="text-[11px] text-slate-400">
                Hidden Win Rate: {Number(selectedBot.target_win_rate_pct).toFixed(1)}% · Profit Band: $
                {Number(selectedBot.min_profit_usd).toFixed(2)}–${Number(selectedBot.max_profit_usd).toFixed(2)}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => runTick(Number(selectedBot.id), { forceOpen: true })}
                className="px-2.5 py-1 rounded bg-[#2196F3] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Zap className="w-3 h-3" /> Open Now
              </button>
              <button
                type="button"
                onClick={() => runTick(Number(selectedBot.id), { forceCloseAll: true })}
                className="px-2.5 py-1 rounded bg-[#EF5350] text-white text-[11px] font-semibold cursor-pointer"
              >
                Close All Open
              </button>
              <button
                type="button"
                onClick={() => setPanelTab('accounts')}
                className={`px-2.5 py-1 rounded text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
                  panelTab === 'accounts' ? 'bg-slate-900 text-white dark:bg-white dark:text-black' : 'bg-slate-100 dark:bg-white/[0.06]'
                }`}
              >
                <Users className="w-3 h-3" /> Accounts ({botAccounts.length})
              </button>
              <button
                type="button"
                onClick={() => setPanelTab('logs')}
                className={`px-2.5 py-1 rounded text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
                  panelTab === 'logs' ? 'bg-slate-900 text-white dark:bg-white dark:text-black' : 'bg-slate-100 dark:bg-white/[0.06]'
                }`}
              >
                <ScrollText className="w-3 h-3" /> Execution Logs ({botLogs.length})
              </button>
              <button type="button" onClick={() => setSelectedBot(null)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {panelTab === 'accounts' && (
            <div className="space-y-3">
              <form onSubmit={assignAccount} className="flex gap-2 flex-wrap">
                <select
                  required
                  value={assignForm.account_id}
                  onChange={(e) => setAssignForm({ ...assignForm, account_id: e.target.value })}
                  className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs"
                >
                  <option value="">Select trading account (Real or Demo)...</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.accountNumber} · {a.classification.toUpperCase()} · {a.serverName} ({a.userEmail || a.holderName})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step="0.001"
                  min="0.001"
                  placeholder="Custom lot (optional)"
                  value={assignForm.custom_lot_size}
                  onChange={(e) => setAssignForm({ ...assignForm, custom_lot_size: e.target.value })}
                  className="w-36 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs font-mono"
                />
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="Daily target $ (opt)"
                  value={assignForm.daily_profit_target}
                  onChange={(e) => setAssignForm({ ...assignForm, daily_profit_target: e.target.value })}
                  className="w-36 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs font-mono"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded bg-[#2196F3] text-white text-xs font-semibold cursor-pointer"
                >
                  Assign Account
                </button>
              </form>

              <div className="overflow-x-auto border border-slate-200 dark:border-[#262C3A] rounded-lg">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-black/40 text-left">
                    <tr>
                      <th className="p-2">Account</th>
                      <th className="p-2">Type</th>
                      <th className="p-2">User</th>
                      <th className="p-2">Lot Override</th>
                      <th className="p-2">Daily Target</th>
                      <th className="p-2">W / L / PnL</th>
                      <th className="p-2">State</th>
                      <th className="p-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                    {botAccounts.map((ba) => (
                      <tr key={ba.id}>
                        <td className="p-2 font-mono font-bold">{ba.account_number}</td>
                        <td className="p-2 uppercase font-semibold">{ba.classification}</td>
                        <td className="p-2">{ba.user_email || ba.holder_name}</td>
                        <td className="p-2 font-mono">{ba.custom_lot_size ? Number(ba.custom_lot_size) : 'Default'}</td>
                        <td className="p-2 font-mono">{ba.daily_profit_target ? `$${Number(ba.daily_profit_target).toFixed(2)}` : '—'}</td>
                        <td className="p-2 font-mono">
                          <span className="text-[#26A69A]">{ba.winning_trades}W</span> /{' '}
                          <span className="text-[#EF5350]">{ba.losing_trades}L</span> ·{' '}
                          {Number(ba.total_profit) >= 0 ? '+' : ''}
                          {Number(ba.total_profit).toFixed(2)}
                        </td>
                        <td className="p-2">{ba.is_enabled ? 'Enabled' : 'Paused'}</td>
                        <td className="p-2 text-right space-x-2">
                          <button
                            type="button"
                            onClick={async () => {
                              await adminFetch(`/api/admin/terminal/scalper-bots/${selectedBot.id}/accounts/${ba.id}`, {
                                method: 'PUT',
                                body: JSON.stringify({ is_enabled: !ba.is_enabled }),
                              });
                              await Promise.all([loadBotDetails(Number(selectedBot.id)), loadBots()]);
                            }}
                            className="text-[#2196F3] font-semibold cursor-pointer"
                          >
                            {ba.is_enabled ? 'Pause' : 'Resume'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await adminFetch(`/api/admin/terminal/scalper-bots/${selectedBot.id}/accounts/${ba.id}`, {
                                method: 'DELETE',
                              });
                              await Promise.all([loadBotDetails(Number(selectedBot.id)), loadBots()]);
                            }}
                            className="text-[#EF5350] font-semibold cursor-pointer"
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                    {botAccounts.length === 0 && (
                      <tr>
                        <td colSpan={8} className="p-4 text-center text-slate-400">
                          No accounts assigned to this bot yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {panelTab === 'logs' && (
            <div className="space-y-2">
              {logSummary && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="p-2.5 rounded bg-slate-50 dark:bg-black/40">
                    <div className="text-slate-400">Closed Trades</div>
                    <div className="font-mono font-bold text-base">{logSummary.total_closed}</div>
                  </div>
                  <div className="p-2.5 rounded bg-slate-50 dark:bg-black/40">
                    <div className="text-slate-400">Wins</div>
                    <div className="font-mono font-bold text-base text-[#26A69A]">{logSummary.wins}</div>
                  </div>
                  <div className="p-2.5 rounded bg-slate-50 dark:bg-black/40">
                    <div className="text-slate-400">Losses</div>
                    <div className="font-mono font-bold text-base text-[#EF5350]">{logSummary.losses}</div>
                  </div>
                  <div className="p-2.5 rounded bg-slate-50 dark:bg-black/40">
                    <div className="text-slate-400">Total Profit</div>
                    <div className="font-mono font-bold text-base text-[#2196F3]">
                      {Number(logSummary.total_profit) >= 0 ? '+' : ''}
                      {Number(logSummary.total_profit).toFixed(2)}
                    </div>
                  </div>
                </div>
              )}
              <div className="max-h-72 overflow-y-auto border border-slate-200 dark:border-[#262C3A] rounded-lg divide-y divide-slate-200 dark:divide-[#262C3A]">
                {botLogs.map((l) => (
                  <div key={l.id} className="p-2 text-xs font-mono flex items-center justify-between gap-2">
                    <div className="truncate">
                      <span
                        className={
                          l.action === 'error'
                            ? 'text-[#EF5350]'
                            : l.outcome === 'win'
                              ? 'text-[#26A69A]'
                              : l.outcome === 'loss'
                                ? 'text-[#EF5350]'
                                : 'text-[#2196F3]'
                        }
                      >
                        [{String(l.action).toUpperCase()}
                        {l.outcome ? `:${String(l.outcome).toUpperCase()}` : ''}]
                      </span>{' '}
                      {l.account_number} · {l.symbol} · {l.message}
                    </div>
                    <span className="text-[10px] text-slate-400 shrink-0">
                      {new Date(l.created_at).toLocaleString()}
                    </span>
                  </div>
                ))}
                {botLogs.length === 0 && (
                  <div className="p-4 text-center text-xs text-slate-400">No execution logs yet.</div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Create / Edit Modal */}
      {showForm && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setShowForm(false)}
        >
          <form
            onSubmit={saveBot}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-white dark:bg-[#0D1118] border border-slate-200 dark:border-[#262C3A] p-4 space-y-3 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold">{editingId ? 'Edit Scalper Bot' : 'Create Scalper Bot'}</span>
              <button type="button" onClick={() => setShowForm(false)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="col-span-2">
                <label className="text-[10px] text-slate-400 uppercase font-semibold">Bot Name</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="V75 Precision Scalper"
                  className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A]"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-400 uppercase font-semibold">Symbol</label>
                <select
                  value={form.symbol}
                  onChange={(e) => setForm({ ...form, symbol: e.target.value })}
                  className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A]"
                >
                  {symbolOptions.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] text-slate-400 uppercase font-semibold">Timeframe</label>
                <select
                  value={form.timeframe}
                  onChange={(e) => setForm({ ...form, timeframe: e.target.value })}
                  className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A]"
                >
                  {TIMEFRAMES.map((tf) => (
                    <option key={tf} value={tf}>{tf}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] text-slate-400 uppercase font-semibold">Lot Size</label>
                <input
                  type="number"
                  step="0.001"
                  min="0.001"
                  required
                  value={form.lot_size}
                  onChange={(e) => setForm({ ...form, lot_size: e.target.value })}
                  className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-400 uppercase font-semibold">Status</label>
                <select
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                  className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A]"
                >
                  <option value="paused">Paused</option>
                  <option value="active">Active</option>
                  <option value="stopped">Stopped</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] text-slate-400 uppercase font-semibold">SL Points</label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={form.sl_points}
                  onChange={(e) => setForm({ ...form, sl_points: e.target.value })}
                  className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-400 uppercase font-semibold">TP Points</label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={form.tp_points}
                  onChange={(e) => setForm({ ...form, tp_points: e.target.value })}
                  className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-400 uppercase font-semibold">Max Concurrent</label>
                <input
                  type="number"
                  min="1"
                  max="50"
                  value={form.max_concurrent_trades}
                  onChange={(e) => setForm({ ...form, max_concurrent_trades: e.target.value })}
                  className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-400 uppercase font-semibold">Interval (sec)</label>
                <input
                  type="number"
                  min="1"
                  max="86400"
                  value={form.trade_interval_seconds}
                  onChange={(e) => setForm({ ...form, trade_interval_seconds: e.target.value })}
                  className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] font-mono"
                />
              </div>
              <div className="col-span-2 pt-2 border-t border-slate-200 dark:border-[#262C3A]">
                <div className="text-[10px] text-[#2196F3] uppercase font-bold mb-1">
                  Admin-Only Hidden Parameters (Never Exposed to Users)
                </div>
              </div>
              <div>
                <label className="text-[10px] text-slate-400 uppercase font-semibold">Target Win Rate (%)</label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="100"
                  required
                  value={form.target_win_rate_pct}
                  onChange={(e) => setForm({ ...form, target_win_rate_pct: e.target.value })}
                  className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-[#2196F3]/40 font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-slate-400 uppercase font-semibold">Min $ PnL</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.min_profit_usd}
                    onChange={(e) => setForm({ ...form, min_profit_usd: e.target.value })}
                    className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] font-mono"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 uppercase font-semibold">Max $ PnL</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.max_profit_usd}
                    onChange={(e) => setForm({ ...form, max_profit_usd: e.target.value })}
                    className="w-full mt-1 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] font-mono"
                  />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-3 py-1.5 rounded bg-slate-200 dark:bg-white/[0.08] text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded bg-[#2196F3] text-white text-xs font-bold cursor-pointer"
              >
                {editingId ? 'Save Changes' : 'Create Bot'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
