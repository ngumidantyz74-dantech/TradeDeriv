import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { Menu, ArrowUpDown, Calendar, Filter, X } from 'lucide-react';
import type { TerminalAccount } from '../types';
import { terminalFetch } from '../api';

interface Props {
  account: TerminalAccount | null;
  onOpenMenu: () => void;
}

type HistoryTab = 'positions' | 'orders' | 'deals';

function DottedRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2 text-[12px]">
      <span className="text-slate-400 shrink-0">{label}</span>
      <span className="flex-1 border-b border-dotted border-[#232A38] -translate-y-0.5" />
      <span className="terminal-mono font-semibold text-white shrink-0">{value}</span>
    </div>
  );
}

export const HistoryScreen: React.FC<Props> = ({ account, onOpenMenu }) => {
  const [tab, setTab] = useState<HistoryTab>('positions');
  const [period, setPeriod] = useState<'today' | 'week' | 'month' | '3months' | 'all'>('month');
  const [symbolFilter, setSymbolFilter] = useState('ALL');
  const [sortAsc, setSortAsc] = useState(false);
  const [loading, setLoading] = useState(false);
  const [positions, setPositions] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [deals, setDeals] = useState<any[]>([]);
  const [summary, setSummary] = useState({ profit: 0, swap: 0, commission: 0, deposits: 0, balance: 0 });
  const [selectedDeal, setSelectedDeal] = useState<any | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);

  const loadHistory = useCallback(async () => {
    if (!account) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        accountId: String(account.id),
        period,
        ...(symbolFilter !== 'ALL' ? { symbol: symbolFilter } : {}),
      });
      const res = await terminalFetch(`/api/terminal/history?${qs.toString()}`);
      setPositions(Array.isArray(res.positions) ? res.positions : []);
      setOrders(Array.isArray(res.orders) ? res.orders : []);
      setDeals(Array.isArray(res.deals) ? res.deals : []);
      if (res.summary) setSummary(res.summary);
    } catch {
      // ignore transient errors
    } finally {
      setLoading(false);
    }
  }, [account, period, symbolFilter]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const symbolChoices = useMemo(() => {
    const s = new Set<string>();
    deals.forEach((d) => { if (d.symbol && d.symbol !== 'BALANCE' && d.symbol !== 'CREDIT') s.add(String(d.symbol)); });
    orders.forEach((o) => { if (o.symbol) s.add(String(o.symbol)); });
    return ['ALL', ...Array.from(s).sort()];
  }, [deals, orders]);

  const activeList = useMemo(() => {
    const src = tab === 'positions' ? positions : tab === 'orders' ? orders : deals;
    const copy = [...src];
    if (sortAsc) copy.reverse();
    return copy;
  }, [tab, positions, orders, deals, sortAsc]);

  return (
    <div className="h-full bg-[#000000] text-white flex flex-col">
      <header className="h-14 bg-[#0B0D12] border-b border-[#1A1F2B] px-3 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <button type="button" onClick={onOpenMenu} className="p-2 text-slate-300 hover:text-white cursor-pointer">
            <Menu className="w-5 h-5" />
          </button>
          <div>
            <div className="text-[11px] text-slate-400 leading-none">History</div>
            <div className="text-[14px] font-semibold leading-tight">
              {symbolFilter === 'ALL' ? 'All symbols' : symbolFilter}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setFilterOpen((v) => !v)}
            className={`p-2 cursor-pointer ${filterOpen ? 'text-[#2196F3]' : 'text-slate-300 hover:text-white'}`}
            title="Filter"
          >
            <Filter className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setSortAsc((v) => !v)}
            className={`p-2 cursor-pointer ${sortAsc ? 'text-[#2196F3]' : 'text-slate-300 hover:text-white'}`}
            title="Sort order"
          >
            <ArrowUpDown className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              const order: Array<typeof period> = ['today', 'week', 'month', '3months', 'all'];
              const idx = (order.indexOf(period) + 1) % order.length;
              setPeriod(order[idx]);
            }}
            className="p-2 text-slate-300 hover:text-white cursor-pointer flex items-center gap-1"
            title="Cycle period"
          >
            <Calendar className="w-4 h-4" />
            <span className="text-[10px] uppercase font-bold text-[#2196F3]">{period}</span>
          </button>
        </div>
      </header>

      {/* Filter bar */}
      {filterOpen && (
        <div className="px-4 py-2.5 bg-[#080A0F] border-b border-[#1A1F2B] flex items-center gap-2 flex-wrap">
          <select
            value={symbolFilter}
            onChange={(e) => setSymbolFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded bg-[#12161F] border border-[#1E2433] text-xs text-white outline-none"
          >
            {symbolChoices.map((s) => (
              <option key={s} value={s} className="bg-[#0B0D12]">
                {s === 'ALL' ? 'All symbols' : s}
              </option>
            ))}
          </select>
          <select
            value={period}
            onChange={(e) => setPeriod(e.target.value as any)}
            className="px-2.5 py-1.5 rounded bg-[#12161F] border border-[#1E2433] text-xs text-white outline-none"
          >
            <option value="today">Today</option>
            <option value="week">Last Week</option>
            <option value="month">Last Month</option>
            <option value="3months">Last 3 Months</option>
            <option value="all">All Time</option>
          </select>
        </div>
      )}

      {/* 3 Sub-tabs */}
      <div className="grid grid-cols-3 bg-[#0B0D12] border-b border-[#1A1F2B] shrink-0">
        {(['positions', 'orders', 'deals'] as HistoryTab[]).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`py-2.5 text-[11px] font-bold uppercase tracking-wider border-b-2 transition-colors cursor-pointer ${
              tab === t
                ? 'text-[#2196F3] border-[#2196F3]'
                : 'text-slate-400 border-transparent hover:text-slate-200'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {/* Totals */}
      <div className="px-4 py-3 bg-[#080A0F] border-b border-[#1A1F2B] space-y-1 shrink-0">
        <DottedRow label="Profit:" value={summary.profit.toFixed(2)} />
        <DottedRow label="Deposit:" value={summary.deposits.toFixed(2)} />
        <DottedRow label="Swap:" value={summary.swap.toFixed(2)} />
        <DottedRow label="Commission:" value={summary.commission.toFixed(2)} />
        <DottedRow label="Balance:" value={summary.balance.toFixed(2)} />
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[#141821]">
        {loading && <div className="py-8 text-center text-xs text-slate-500">Loading history...</div>}
        {!loading && activeList.length === 0 && (
          <div className="py-20 flex flex-col items-center justify-center gap-3 text-slate-500">
            <div className="w-12 h-12 rounded-2xl bg-[#11151D] border border-[#1E2533] flex items-center justify-center">
              <span className="text-xl leading-none opacity-60">□</span>
            </div>
            <p className="text-xs font-medium text-slate-400">Empty history</p>
          </div>
        )}
        {!loading &&
          activeList.map((row: any) => {
            if (tab === 'orders') {
              const isBuy = row.side === 'buy';
              const dt = new Date(row.created_at).toLocaleString([], {
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              });
              return (
                <div key={row.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[13px] font-bold text-white">{row.symbol},</span>
                      <span className={`text-[11px] font-semibold uppercase ${isBuy ? 'text-[#2196F3]' : 'text-[#EF5350]'}`}>
                        {String(row.type || '').replace(/_/g, ' ')} {Number(row.volume)}
                      </span>
                    </div>
                    <div className="text-[11px] terminal-mono text-slate-400">
                      #{row.ticket_number} · @ {row.filled_price ? Number(row.filled_price) : row.requested_price ? Number(row.requested_price) : 'Market'}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[11px] font-bold uppercase text-slate-200">{row.status}</div>
                    <div className="text-[10px] terminal-mono text-slate-500">{dt}</div>
                  </div>
                </div>
              );
            }

            const isBalance = row.entry_type === 'balance' || row.entry_type === 'credit';
            const pnl = Number(row.profit || 0);
            const dt = new Date(row.closed_at || row.opened_at).toLocaleString([], {
              month: '2-digit',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            });
            return (
              <button
                key={row.id}
                type="button"
                onClick={() => setSelectedDeal(row)}
                className="w-full px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-[#0D1017] text-left cursor-pointer"
              >
                <div className="min-w-0">
                  {isBalance ? (
                    <div className="text-[13px] font-bold text-white">{row.entry_type === 'credit' ? 'Credit' : 'Balance'}</div>
                  ) : (
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[13px] font-bold text-white">{row.symbol},</span>
                      <span className={`text-[12px] font-semibold ${row.side === 'buy' ? 'text-[#2196F3]' : 'text-[#EF5350]'}`}>
                        {row.side} {Number(row.volume)} {tab === 'deals' ? `(${row.entry_type})` : ''}
                      </span>
                    </div>
                  )}
                  <div className="text-[11px] terminal-mono text-slate-400 truncate">
                    {isBalance ? row.comment || 'Account adjustment' : `${Number(row.open_price)} → ${Number(row.close_price)}`}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className={`text-[13px] font-bold terminal-mono ${pnl >= 0 ? 'text-[#2196F3]' : 'text-[#EF5350]'}`}>
                    {pnl.toFixed(2)}
                  </div>
                  <div className="text-[10px] terminal-mono text-slate-500">{dt}</div>
                </div>
              </button>
            );
          })}
      </div>

      {selectedDeal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setSelectedDeal(null)}>
          <div className="w-full max-w-xs bg-[#0B0D12] border border-[#1A1F2B] rounded-2xl p-4 space-y-2.5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[#1A1F2B] pb-2">
              <span className="text-sm font-bold">Deal #{selectedDeal.deal_ticket}</span>
              <button type="button" onClick={() => setSelectedDeal(null)} className="text-slate-400 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            {[
              ['Symbol', selectedDeal.symbol],
              ['Type', `${selectedDeal.side} (${selectedDeal.entry_type})`],
              ['Volume', Number(selectedDeal.volume)],
              ['Open Price', Number(selectedDeal.open_price)],
              ['Close Price', Number(selectedDeal.close_price)],
              ['S/L', selectedDeal.stop_loss ?? '—'],
              ['T/P', selectedDeal.take_profit ?? '—'],
              ['Swap', Number(selectedDeal.swap || 0).toFixed(2)],
              ['Commission', Number(selectedDeal.commission || 0).toFixed(2)],
              ['Profit', Number(selectedDeal.profit || 0).toFixed(2)],
              ['Comment', selectedDeal.comment || '—'],
            ].map(([k, v]) => (
              <div key={String(k)} className="flex items-center justify-between text-xs border-b border-[#141821] pb-1">
                <span className="text-slate-400">{k}</span>
                <span className="terminal-mono text-white">{v}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
