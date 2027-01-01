import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Plus, Trash2, Radio, ShieldCheck, X } from 'lucide-react';
import { AdminScalperBotsTab } from './AdminScalperBotsTab';

interface Props {
  adminFetch: (url: string, opts?: RequestInit) => Promise<any>;
  flash: (msg: string, type?: 'ok' | 'err') => void;
}

type SubTab = 'feed' | 'brokers' | 'instruments' | 'accounts' | 'positions' | 'deals' | 'content' | 'journal' | 'scalper';

export const AdminTerminalTab: React.FC<Props> = ({ adminFetch, flash }) => {
  const [sub, setSub] = useState<SubTab>('accounts');
  const [loading, setLoading] = useState(false);

  const [feedStatus, setFeedStatus] = useState<any>(null);
  const [brokers, setBrokers] = useState<any[]>([]);
  const [servers, setServers] = useState<any[]>([]);
  const [instruments, setInstruments] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [positions, setPositions] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [deals, setDeals] = useState<any[]>([]);
  const [mailbox, setMailbox] = useState<any[]>([]);
  const [news, setNews] = useState<any[]>([]);
  const [calendar, setCalendar] = useState<any[]>([]);
  const [journal, setJournal] = useState<any[]>([]);

  const [newBroker, setNewBroker] = useState({ code: '', name: '', company: '' });
  const [newServer, setNewServer] = useState({ broker_id: '', server_name: '', classification: 'real', region: 'SVG' });
  const [newInst, setNewInst] = useState({ symbol: '', deriv_code: '', category: 'Synthetics', digits: '2', min_volume: '0.01', volume_step: '0.01', spread_points: '10' });
  const [newNews, setNewNews] = useState({ title: '', category: 'Markets', summary: '' });
  const [newMail, setNewMail] = useState({ subject: '', body: '', user_id: '' });
  const [newEvent, setNewEvent] = useState({ title: '', currency: 'USD', impact: 'high', forecast: '', event_time: '' });
  const [adjustTarget, setAdjustTarget] = useState<any | null>(null);
  const [adjustForm, setAdjustForm] = useState({ balanceDelta: '0', creditDelta: '0', leverage: '', comment: 'Admin adjustment' });

  const loadTab = useCallback(async (tab: SubTab) => {
    setLoading(true);
    try {
      if (tab === 'feed') {
        const r = await adminFetch('/api/admin/terminal/feed/status');
        setFeedStatus(r.feedStatus || null);
      } else if (tab === 'brokers') {
        const r = await adminFetch('/api/admin/terminal/brokers');
        setBrokers(r.brokers || []);
        setServers(r.servers || []);
      } else if (tab === 'instruments') {
        const r = await adminFetch('/api/admin/terminal/instruments');
        setInstruments(r.instruments || []);
      } else if (tab === 'accounts') {
        const r = await adminFetch('/api/admin/terminal/accounts');
        setAccounts(r.accounts || []);
      } else if (tab === 'positions') {
        const [p, o] = await Promise.all([
          adminFetch('/api/admin/terminal/positions'),
          adminFetch('/api/admin/terminal/orders'),
        ]);
        setPositions(p.positions || []);
        setOrders(o.orders || []);
      } else if (tab === 'deals') {
        const r = await adminFetch('/api/admin/terminal/deals');
        setDeals(r.deals || []);
      } else if (tab === 'content') {
        const [m, n, c] = await Promise.all([
          adminFetch('/api/admin/terminal/mailbox'),
          adminFetch('/api/admin/terminal/news'),
          adminFetch('/api/admin/terminal/calendar'),
        ]);
        setMailbox(m.messages || []);
        setNews(n.news || []);
        setCalendar(c.events || []);
      } else if (tab === 'journal') {
        const r = await adminFetch('/api/admin/terminal/journal');
        setJournal(r.logs || []);
        setFeedStatus(r.feedStatus || null);
      } else if (tab === 'scalper') {
        const [a, i] = await Promise.all([
          adminFetch('/api/admin/terminal/accounts'),
          adminFetch('/api/admin/terminal/instruments'),
        ]);
        setAccounts(a.accounts || []);
        setInstruments(i.instruments || []);
      }
    } catch (err: any) {
      flash(err?.message || 'Failed to load terminal admin data', 'err');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, flash]);

  useEffect(() => {
    void loadTab(sub);
  }, [sub, loadTab]);

  const tabs: Array<{ id: SubTab; label: string }> = [
    { id: 'accounts', label: 'Accounts' },
    { id: 'brokers', label: 'Brokers & Servers' },
    { id: 'instruments', label: 'Instruments' },
    { id: 'positions', label: 'Orders & Positions' },
    { id: 'deals', label: 'Deals' },
    { id: 'content', label: 'Mailbox / News / Cal' },
    { id: 'journal', label: 'Journal' },
    { id: 'feed', label: 'Live Feed' },
    { id: 'scalper', label: 'Scalper Bots' },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#26A69A]" />
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            Embedded Terminal (mt5.dqianalyser.site) Full CRUD Console
          </h2>
        </div>
        <button
          type="button"
          onClick={() => loadTab(sub)}
          disabled={loading}
          className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-white/[0.06] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="flex gap-1.5 flex-wrap border-b border-slate-200 dark:border-[#262C3A] pb-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSub(t.id)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
              sub === t.id
                ? 'bg-[#2196F3] text-white'
                : 'bg-slate-100 dark:bg-white/[0.04] text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-white/[0.08]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Live Feed */}
      {sub === 'feed' && (
        <div className="p-4 rounded-xl border border-slate-200 dark:border-[#262C3A] bg-white dark:bg-[#0D1118] space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Radio className={`w-4 h-4 ${feedStatus?.connected ? 'text-[#26A69A]' : 'text-[#EF5350]'}`} />
              <span className="text-sm font-bold">{feedStatus?.connected ? 'Connected' : 'Disconnected'}</span>
            </div>
            <button
              type="button"
              onClick={async () => {
                const r = await adminFetch('/api/admin/terminal/feed/reconnect', { method: 'POST' });
                setFeedStatus(r.feedStatus || null);
                flash('Feed reconnect triggered', 'ok');
              }}
              className="px-3 py-1.5 rounded-lg bg-[#2196F3] text-white text-xs font-semibold cursor-pointer"
            >
              Force Reconnect
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-black/40">
              <div className="text-slate-400">Instruments</div>
              <div className="text-lg font-bold font-mono">{feedStatus?.instrumentCount ?? 0}</div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-black/40">
              <div className="text-slate-400">Subscribed</div>
              <div className="text-lg font-bold font-mono">{feedStatus?.subscribedCount ?? 0}</div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-black/40">
              <div className="text-slate-400">Live Quotes</div>
              <div className="text-lg font-bold font-mono">{feedStatus?.activeQuoteCount ?? 0}</div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-black/40">
              <div className="text-slate-400">Reconnects</div>
              <div className="text-lg font-bold font-mono">{feedStatus?.reconnectAttempts ?? 0}</div>
            </div>
          </div>
          {feedStatus?.lastError && (
            <div className="text-xs text-[#EF5350]">Last error: {feedStatus.lastError}</div>
          )}
        </div>
      )}

      {/* Brokers & Servers */}
      {sub === 'brokers' && (
        <div className="grid md:grid-cols-2 gap-4">
          <div className="p-4 rounded-xl border border-slate-200 dark:border-[#262C3A] space-y-3">
            <h3 className="text-xs font-bold uppercase">Brokers ({brokers.length})</h3>
            <div className="flex gap-2">
              <input placeholder="Code" value={newBroker.code} onChange={(e) => setNewBroker({ ...newBroker, code: e.target.value })} className="w-24 px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
              <input placeholder="Name" value={newBroker.name} onChange={(e) => setNewBroker({ ...newBroker, name: e.target.value, company: e.target.value })} className="flex-1 px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
              <button
                type="button"
                onClick={async () => {
                  await adminFetch('/api/admin/terminal/brokers', { method: 'POST', body: JSON.stringify(newBroker) });
                  setNewBroker({ code: '', name: '', company: '' });
                  await loadTab('brokers');
                  flash('Broker added', 'ok');
                }}
                className="px-3 py-1.5 rounded bg-[#2196F3] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3 h-3" /> Add
              </button>
            </div>
            <div className="divide-y divide-slate-200 dark:divide-[#262C3A] text-xs">
              {brokers.map((b) => (
                <div key={b.id} className="py-2 flex items-center justify-between">
                  <div><span className="font-bold">{b.name}</span> <span className="text-slate-400">({b.code})</span></div>
                  <button type="button" onClick={async () => { await adminFetch(`/api/admin/terminal/brokers/${b.id}`, { method: 'DELETE' }); await loadTab('brokers'); }} className="text-[#EF5350] cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              ))}
            </div>
          </div>

          <div className="p-4 rounded-xl border border-slate-200 dark:border-[#262C3A] space-y-3">
            <h3 className="text-xs font-bold uppercase">Servers ({servers.length})</h3>
            <div className="flex gap-2 flex-wrap">
              <input placeholder="Server name" value={newServer.server_name} onChange={(e) => setNewServer({ ...newServer, server_name: e.target.value })} className="flex-1 min-w-[120px] px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
              <select value={newServer.classification} onChange={(e) => setNewServer({ ...newServer, classification: e.target.value })} className="px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs">
                <option value="real">Real</option>
                <option value="demo">Demo</option>
              </select>
              <button
                type="button"
                onClick={async () => {
                  await adminFetch('/api/admin/terminal/servers', { method: 'POST', body: JSON.stringify(newServer) });
                  setNewServer({ broker_id: '', server_name: '', classification: 'real', region: 'SVG' });
                  await loadTab('brokers');
                  flash('Server added', 'ok');
                }}
                className="px-3 py-1.5 rounded bg-[#2196F3] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3 h-3" /> Add
              </button>
            </div>
            <div className="divide-y divide-slate-200 dark:divide-[#262C3A] text-xs">
              {servers.map((s) => (
                <div key={s.id} className="py-2 flex items-center justify-between">
                  <div>
                    <span className="font-bold">{s.server_name}</span>{' '}
                    <span className={s.classification === 'demo' ? 'text-[#26A69A]' : 'text-[#2196F3]'}>{s.classification}</span>
                  </div>
                  <button type="button" onClick={async () => { await adminFetch(`/api/admin/terminal/servers/${s.id}`, { method: 'DELETE' }); await loadTab('brokers'); }} className="text-[#EF5350] cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Instruments */}
      {sub === 'instruments' && (
        <div className="space-y-3">
          <div className="p-3 rounded-xl border border-slate-200 dark:border-[#262C3A] grid grid-cols-2 sm:grid-cols-7 gap-2">
            <input placeholder="Symbol" value={newInst.symbol} onChange={(e) => setNewInst({ ...newInst, symbol: e.target.value })} className="px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
            <input placeholder="Deriv code" value={newInst.deriv_code} onChange={(e) => setNewInst({ ...newInst, deriv_code: e.target.value })} className="px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
            <input placeholder="Digits" value={newInst.digits} onChange={(e) => setNewInst({ ...newInst, digits: e.target.value })} className="px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
            <input placeholder="Min lot" value={newInst.min_volume} onChange={(e) => setNewInst({ ...newInst, min_volume: e.target.value })} className="px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
            <input placeholder="Step" value={newInst.volume_step} onChange={(e) => setNewInst({ ...newInst, volume_step: e.target.value })} className="px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
            <input placeholder="Spread" value={newInst.spread_points} onChange={(e) => setNewInst({ ...newInst, spread_points: e.target.value })} className="px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
            <button
              type="button"
              onClick={async () => {
                await adminFetch('/api/admin/terminal/instruments', { method: 'POST', body: JSON.stringify(newInst) });
                setNewInst({ symbol: '', deriv_code: '', category: 'Synthetics', digits: '2', min_volume: '0.01', volume_step: '0.01', spread_points: '10' });
                await loadTab('instruments');
                flash('Instrument added & WS reloaded', 'ok');
              }}
              className="px-3 py-1.5 rounded bg-[#2196F3] text-white text-xs font-semibold cursor-pointer"
            >
              Add Symbol
            </button>
          </div>

          <div className="overflow-x-auto border border-slate-200 dark:border-[#262C3A] rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-black/40 text-left">
                <tr>
                  <th className="p-2.5">Symbol</th>
                  <th className="p-2.5">Deriv Code</th>
                  <th className="p-2.5">Category</th>
                  <th className="p-2.5">Digits</th>
                  <th className="p-2.5">Min/Step</th>
                  <th className="p-2.5">Spread</th>
                  <th className="p-2.5">Mode</th>
                  <th className="p-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                {instruments.map((i) => (
                  <tr key={i.id}>
                    <td className="p-2.5 font-semibold">{i.symbol}</td>
                    <td className="p-2.5 font-mono text-slate-400">{i.deriv_code}</td>
                    <td className="p-2.5">{i.category}</td>
                    <td className="p-2.5 font-mono">{i.digits}</td>
                    <td className="p-2.5 font-mono">{Number(i.min_volume)} / {Number(i.volume_step)}</td>
                    <td className="p-2.5 font-mono">{i.spread_points}</td>
                    <td className="p-2.5">{i.trade_mode}</td>
                    <td className="p-2.5 text-right">
                      <button type="button" onClick={async () => { await adminFetch(`/api/admin/terminal/instruments/${i.id}`, { method: 'DELETE' }); await loadTab('instruments'); }} className="text-[#EF5350] cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Accounts */}
      {sub === 'accounts' && (
        <div className="overflow-x-auto border border-slate-200 dark:border-[#262C3A] rounded-xl">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-black/40 text-left">
              <tr>
                <th className="p-2.5">Account</th>
                <th className="p-2.5">User</th>
                <th className="p-2.5">Server</th>
                <th className="p-2.5">Type</th>
                <th className="p-2.5">Balance</th>
                <th className="p-2.5">Leverage</th>
                <th className="p-2.5">Status</th>
                <th className="p-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
              {accounts.map((a) => (
                <tr key={a.id}>
                  <td className="p-2.5 font-mono font-bold">{a.accountNumber}</td>
                  <td className="p-2.5">{a.userEmail || a.holderName}</td>
                  <td className="p-2.5">{a.serverName}</td>
                  <td className="p-2.5 uppercase font-bold">{a.classification}</td>
                  <td className="p-2.5 font-mono">{Number(a.balance).toFixed(2)} {a.currency}</td>
                  <td className="p-2.5 font-mono">1:{a.leverage}</td>
                  <td className="p-2.5">{a.status}</td>
                  <td className="p-2.5 text-right space-x-2">
                    <button
                      type="button"
                      onClick={() => {
                        setAdjustTarget(a);
                        setAdjustForm({ balanceDelta: '0', creditDelta: '0', leverage: String(a.leverage), comment: 'Admin adjustment' });
                      }}
                      className="text-[#2196F3] font-semibold cursor-pointer"
                    >
                      Adjust
                    </button>
                    {a.classification === 'demo' && (
                      <button
                        type="button"
                        onClick={async () => {
                          await adminFetch(`/api/admin/terminal/accounts/${a.id}/reset-demo`, { method: 'POST', body: JSON.stringify({ balance: 10000 }) });
                          await loadTab('accounts');
                          flash('Demo account reset to 10,000.00', 'ok');
                        }}
                        className="text-[#26A69A] font-semibold cursor-pointer"
                      >
                        Reset
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {accounts.length === 0 && (
                <tr><td colSpan={8} className="p-6 text-center text-slate-400">No terminal accounts yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Orders & Positions */}
      {sub === 'positions' && (
        <div className="space-y-4">
          <div className="border border-slate-200 dark:border-[#262C3A] rounded-xl overflow-x-auto">
            <div className="p-2.5 bg-slate-50 dark:bg-black/40 text-xs font-bold">Open Positions ({positions.length})</div>
            <table className="w-full text-xs">
              <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                {positions.map((p) => (
                  <tr key={p.id}>
                    <td className="p-2.5 font-mono">#{p.ticket_number}</td>
                    <td className="p-2.5">{p.account_number} ({p.user_email})</td>
                    <td className="p-2.5 font-bold">{p.symbol} {p.side} {Number(p.volume)}</td>
                    <td className="p-2.5 font-mono">@ {Number(p.open_price)}</td>
                    <td className="p-2.5 text-right">
                      <button
                        type="button"
                        onClick={async () => {
                          await adminFetch(`/api/admin/terminal/positions/${p.id}/force-close`, { method: 'POST' });
                          await loadTab('positions');
                          flash('Position force-closed', 'ok');
                        }}
                        className="px-2 py-1 rounded bg-[#EF5350]/20 text-[#EF5350] font-semibold cursor-pointer"
                      >
                        Force Close
                      </button>
                    </td>
                  </tr>
                ))}
                {positions.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-slate-400">No open positions.</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="border border-slate-200 dark:border-[#262C3A] rounded-xl overflow-x-auto">
            <div className="p-2.5 bg-slate-50 dark:bg-black/40 text-xs font-bold">Orders ({orders.length})</div>
            <table className="w-full text-xs">
              <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td className="p-2.5 font-mono">#{o.ticket_number}</td>
                    <td className="p-2.5">{o.symbol} {o.type} {Number(o.volume)}</td>
                    <td className="p-2.5 uppercase">{o.status}</td>
                    <td className="p-2.5 text-right">
                      {o.status === 'pending' && (
                        <button
                          type="button"
                          onClick={async () => {
                            await adminFetch(`/api/admin/terminal/orders/${o.id}`, { method: 'DELETE' });
                            await loadTab('positions');
                          }}
                          className="text-[#EF5350] font-semibold cursor-pointer"
                        >
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Deals */}
      {sub === 'deals' && (
        <div className="overflow-x-auto border border-slate-200 dark:border-[#262C3A] rounded-xl">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-black/40 text-left">
              <tr>
                <th className="p-2.5">Deal</th>
                <th className="p-2.5">Account</th>
                <th className="p-2.5">Symbol</th>
                <th className="p-2.5">Entry</th>
                <th className="p-2.5">Volume</th>
                <th className="p-2.5">Profit</th>
                <th className="p-2.5">Comment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
              {deals.map((d) => (
                <tr key={d.id}>
                  <td className="p-2.5 font-mono">#{d.deal_ticket}</td>
                  <td className="p-2.5 font-mono">{d.account_number}</td>
                  <td className="p-2.5">{d.symbol}</td>
                  <td className="p-2.5 uppercase">{d.entry_type}</td>
                  <td className="p-2.5 font-mono">{Number(d.volume)}</td>
                  <td className={`p-2.5 font-mono font-bold ${Number(d.profit) >= 0 ? 'text-[#2196F3]' : 'text-[#EF5350]'}`}>{Number(d.profit).toFixed(2)}</td>
                  <td className="p-2.5 text-slate-400">{d.comment}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Mailbox / News / Calendar */}
      {sub === 'content' && (
        <div className="grid md:grid-cols-3 gap-4">
          <div className="p-3 rounded-xl border border-slate-200 dark:border-[#262C3A] space-y-2">
            <h3 className="text-xs font-bold uppercase">Mailbox ({mailbox.length})</h3>
            <input placeholder="Subject" value={newMail.subject} onChange={(e) => setNewMail({ ...newMail, subject: e.target.value })} className="w-full px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
            <textarea placeholder="Body" value={newMail.body} onChange={(e) => setNewMail({ ...newMail, body: e.target.value })} className="w-full px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" rows={2} />
            <button type="button" onClick={async () => { await adminFetch('/api/admin/terminal/mailbox', { method: 'POST', body: JSON.stringify(newMail) }); setNewMail({ subject: '', body: '', user_id: '' }); await loadTab('content'); flash('Broadcast sent', 'ok'); }} className="w-full py-1.5 rounded bg-[#2196F3] text-white text-xs font-semibold cursor-pointer">Send Broadcast</button>
            <div className="divide-y divide-slate-200 dark:divide-[#262C3A] text-xs max-h-48 overflow-y-auto">
              {mailbox.map((m) => (
                <div key={m.id} className="py-1.5 flex justify-between gap-2">
                  <span className="truncate">{m.subject}</span>
                  <button type="button" onClick={async () => { await adminFetch(`/api/admin/terminal/mailbox/${m.id}`, { method: 'DELETE' }); await loadTab('content'); }} className="text-[#EF5350] cursor-pointer"><Trash2 className="w-3 h-3" /></button>
                </div>
              ))}
            </div>
          </div>

          <div className="p-3 rounded-xl border border-slate-200 dark:border-[#262C3A] space-y-2">
            <h3 className="text-xs font-bold uppercase">News ({news.length})</h3>
            <input placeholder="Title" value={newNews.title} onChange={(e) => setNewNews({ ...newNews, title: e.target.value })} className="w-full px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
            <textarea placeholder="Summary" value={newNews.summary} onChange={(e) => setNewNews({ ...newNews, summary: e.target.value })} className="w-full px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" rows={2} />
            <button type="button" onClick={async () => { await adminFetch('/api/admin/terminal/news', { method: 'POST', body: JSON.stringify(newNews) }); setNewNews({ title: '', category: 'Markets', summary: '' }); await loadTab('content'); flash('News published', 'ok'); }} className="w-full py-1.5 rounded bg-[#2196F3] text-white text-xs font-semibold cursor-pointer">Publish News</button>
            <div className="divide-y divide-slate-200 dark:divide-[#262C3A] text-xs max-h-48 overflow-y-auto">
              {news.map((n) => (
                <div key={n.id} className="py-1.5 flex justify-between gap-2">
                  <span className="truncate">{n.title}</span>
                  <button type="button" onClick={async () => { await adminFetch(`/api/admin/terminal/news/${n.id}`, { method: 'DELETE' }); await loadTab('content'); }} className="text-[#EF5350] cursor-pointer"><Trash2 className="w-3 h-3" /></button>
                </div>
              ))}
            </div>
          </div>

          <div className="p-3 rounded-xl border border-slate-200 dark:border-[#262C3A] space-y-2">
            <h3 className="text-xs font-bold uppercase">Calendar ({calendar.length})</h3>
            <input placeholder="Event title" value={newEvent.title} onChange={(e) => setNewEvent({ ...newEvent, title: e.target.value })} className="w-full px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
            <div className="flex gap-2">
              <input placeholder="CCY" value={newEvent.currency} onChange={(e) => setNewEvent({ ...newEvent, currency: e.target.value })} className="w-16 px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
              <input type="datetime-local" value={newEvent.event_time} onChange={(e) => setNewEvent({ ...newEvent, event_time: e.target.value })} className="flex-1 px-2 py-1.5 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
            </div>
            <button type="button" onClick={async () => { await adminFetch('/api/admin/terminal/calendar', { method: 'POST', body: JSON.stringify(newEvent) }); setNewEvent({ title: '', currency: 'USD', impact: 'high', forecast: '', event_time: '' }); await loadTab('content'); flash('Event created', 'ok'); }} className="w-full py-1.5 rounded bg-[#2196F3] text-white text-xs font-semibold cursor-pointer">Add Event</button>
            <div className="divide-y divide-slate-200 dark:divide-[#262C3A] text-xs max-h-48 overflow-y-auto">
              {calendar.map((c) => (
                <div key={c.id} className="py-1.5 flex justify-between gap-2">
                  <span className="truncate">{c.currency}: {c.title}</span>
                  <button type="button" onClick={async () => { await adminFetch(`/api/admin/terminal/calendar/${c.id}`, { method: 'DELETE' }); await loadTab('content'); }} className="text-[#EF5350] cursor-pointer"><Trash2 className="w-3 h-3" /></button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Journal */}
      {sub === 'journal' && (
        <div className="border border-slate-200 dark:border-[#262C3A] rounded-xl divide-y divide-slate-200 dark:divide-[#262C3A] max-h-96 overflow-y-auto">
          {journal.map((j) => (
            <div key={j.id} className="p-2.5 text-xs font-mono flex items-center justify-between gap-3">
              <div><span className="text-slate-400">[{j.source}]</span> {j.message}</div>
              <span className="text-[10px] text-slate-400 shrink-0">{new Date(j.created_at).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}

      {/* Internal Scalper Bots */}
      {sub === 'scalper' && (
        <AdminScalperBotsTab
          adminFetch={adminFetch}
          flash={flash}
          accounts={accounts}
          instruments={instruments}
          onRefreshParents={() => void loadTab('scalper')}
        />
      )}

      {/* Adjust Account Modal */}
      {adjustTarget && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setAdjustTarget(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#0D1118] border border-slate-200 dark:border-[#262C3A] p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold">Adjust {adjustTarget.accountNumber}</span>
              <button type="button" onClick={() => setAdjustTarget(null)} className="cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <input type="number" step="0.01" placeholder="Balance Delta (+/-)" value={adjustForm.balanceDelta} onChange={(e) => setAdjustForm({ ...adjustForm, balanceDelta: e.target.value })} className="w-full px-3 py-2 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs font-mono" />
            <input type="number" step="0.01" placeholder="Credit Delta (+/-)" value={adjustForm.creditDelta} onChange={(e) => setAdjustForm({ ...adjustForm, creditDelta: e.target.value })} className="w-full px-3 py-2 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs font-mono" />
            <input type="number" placeholder="Leverage" value={adjustForm.leverage} onChange={(e) => setAdjustForm({ ...adjustForm, leverage: e.target.value })} className="w-full px-3 py-2 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs font-mono" />
            <input placeholder="Comment" value={adjustForm.comment} onChange={(e) => setAdjustForm({ ...adjustForm, comment: e.target.value })} className="w-full px-3 py-2 rounded bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-[#262C3A] text-xs" />
            <button
              type="button"
              onClick={async () => {
                await adminFetch(`/api/admin/terminal/accounts/${adjustTarget.id}/adjust`, {
                  method: 'POST',
                  body: JSON.stringify(adjustForm),
                });
                setAdjustTarget(null);
                await loadTab('accounts');
                flash('Account adjusted atomically', 'ok');
              }}
              className="w-full py-2 rounded bg-[#2196F3] text-white text-xs font-bold cursor-pointer"
            >
              Apply Adjustment
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
