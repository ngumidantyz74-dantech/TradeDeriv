import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Mt5Deal, Mt5Order, Mt5Position } from './mt5-types';
import { formatMoney, mt5ApiFetch } from './mt5-utils';

type HistorySubTab = 'positions' | 'orders' | 'deals';

interface Mt5HistoryViewProps {
  accountRef: string;
  currency: string;
  refreshSignal: number;
}

export const Mt5HistoryView: React.FC<Mt5HistoryViewProps> = ({ accountRef, currency, refreshSignal }) => {
  const [subTab, setSubTab] = useState<HistorySubTab>('positions');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [loading, setLoading] = useState(false);
  const [positions, setPositions] = useState<Mt5Position[]>([]);
  const [orders, setOrders] = useState<Mt5Order[]>([]);
  const [deals, setDeals] = useState<Mt5Deal[]>([]);
  const [summary, setSummary] = useState({ grossPnl: 0, commission: 0, swap: 0, netPnl: 0, dealsCount: 0, closedPositionsCount: 0 });
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (from) qs.set('from', from);
      if (to) qs.set('to', to);
      const res = await mt5ApiFetch<{
        ok: boolean;
        positions: Mt5Position[];
        orders: Mt5Order[];
        deals: Mt5Deal[];
        summary: typeof summary;
      }>(`/api/mt5/history${qs.toString() ? `?${qs.toString()}` : ''}`);
      setPositions(res.positions || []);
      setOrders(res.orders || []);
      setDeals(res.deals || []);
      if (res.summary) setSummary(res.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load history');
    } finally {
      setLoading(false);
    }
  }, [from, to, accountRef]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory, refreshSignal]);

  const fmtDate = (iso?: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toISOString().replace('T', ' ').slice(0, 19);
  };

  return (
    <div className="flex flex-col h-full bg-[#0B0E11] text-[#E6E9EF]">
      {/* Tabs */}
      <div className="px-3 border-b border-[#1E242E] bg-[#131722] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1">
          {([
            ['positions', 'Positions'],
            ['orders', 'Orders'],
            ['deals', 'Deals'],
          ] as Array<[HistorySubTab, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3 py-2.5 text-xs font-bold border-b-2 transition-colors cursor-pointer ${
                subTab === id
                  ? 'border-[#2962FF] text-white'
                  : 'border-transparent text-[#7F8A9C] hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void loadHistory()}
          className="p-1.5 text-[#9AA4B2] hover:text-white cursor-pointer"
          aria-label="Refresh history"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Date Range Filters */}
      <div className="px-3 py-2 border-b border-[#1E242E] bg-[#0F1319] flex flex-wrap items-center gap-2 text-xs shrink-0">
        <input
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          className="px-2 py-1 rounded bg-[#0B0E11] border border-[#242C38] text-[11px] text-white outline-none focus:border-[#2962FF]"
          aria-label="From date"
        />
        <span className="text-[#6B778C]">to</span>
        <input
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          className="px-2 py-1 rounded bg-[#0B0E11] border border-[#242C38] text-[11px] text-white outline-none focus:border-[#2962FF]"
          aria-label="To date"
        />
        {(from || to) && (
          <button
            type="button"
            onClick={() => {
              setFrom('');
              setTo('');
            }}
            className="text-[11px] text-[#60A5FA] hover:underline cursor-pointer"
          >
            Clear
          </button>
        )}
      </div>

      {/* Summary Totals */}
      <div className="px-4 py-2 border-b border-[#1E242E] bg-[#0F1319] grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] tabular-nums shrink-0">
        <div>
          <span className="text-[#7F8A9C]">Profit</span>
          <p className={`font-bold ${summary.grossPnl >= 0 ? 'text-[#2962FF]' : 'text-[#EF4444]'}`}>
            {summary.grossPnl >= 0 ? '+' : ''}
            {formatMoney(summary.grossPnl)}
          </p>
        </div>
        <div>
          <span className="text-[#7F8A9C]">Swap</span>
          <p className="font-bold text-white">{formatMoney(summary.swap)}</p>
        </div>
        <div>
          <span className="text-[#7F8A9C]">Commission</span>
          <p className="font-bold text-white">{formatMoney(summary.commission)}</p>
        </div>
        <div>
          <span className="text-[#7F8A9C]">Net ({currency})</span>
          <p className={`font-bold ${summary.netPnl >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}`}>
            {summary.netPnl >= 0 ? '+' : ''}
            {formatMoney(summary.netPnl)}
          </p>
        </div>
      </div>

      {error && (
        <div className="px-4 py-2 bg-[#EF4444]/10 border-b border-[#EF4444]/30 text-xs text-[#FCA5A5]">{error}</div>
      )}

      {/* List Body */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#171C24]">
        {subTab === 'positions' &&
          (positions.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#6B778C]">No position history in range.</div>
          ) : (
            positions.map((p) => {
              const pnl = p.status === 'closed' ? Number(p.realizedPnl ?? p.floatingPnl ?? 0) : Number(p.floatingPnl || 0);
              return (
                <div key={p.positionUid} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-bold">
                      <span className="text-white">{p.symbol}</span>{' '}
                      <span className={p.side === 'BUY' ? 'text-[#2962FF]' : 'text-[#EF4444]'}>
                        {p.side.toLowerCase()} {p.volume}
                      </span>
                    </p>
                    <p className="text-[11px] text-[#7F8A9C] tabular-nums">
                      {p.entryPrice} → {p.closePrice ?? p.currentPrice} · {p.status}
                    </p>
                    <p className="text-[10px] text-[#6B778C] tabular-nums">{fmtDate(p.closedAt || p.openedAt)}</p>
                  </div>
                  <span className={`font-bold tabular-nums shrink-0 ${pnl >= 0 ? 'text-[#2962FF]' : 'text-[#EF4444]'}`}>
                    {pnl >= 0 ? '+' : ''}
                    {formatMoney(pnl)}
                  </span>
                </div>
              );
            })
          ))}

        {subTab === 'orders' &&
          (orders.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#6B778C]">No order history in range.</div>
          ) : (
            orders.map((o) => (
              <div key={o.orderUid} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <p className="font-bold">
                    <span className="text-white">{o.symbol}</span>{' '}
                    <span className={o.side === 'BUY' ? 'text-[#2962FF]' : 'text-[#EF4444]'}>
                      {String(o.orderType).replace(/_/g, ' ').toLowerCase()} {o.volume}
                    </span>
                  </p>
                  <p className="text-[11px] text-[#7F8A9C] tabular-nums">
                    @ {o.fillPrice ?? o.triggerPrice ?? o.requestedPrice ?? 'Market'} · {fmtDate(o.filledAt || o.createdAt)}
                  </p>
                </div>
                <span className="text-[11px] font-semibold uppercase text-[#9AA4B2] shrink-0">{o.status}</span>
              </div>
            ))
          ))}

        {subTab === 'deals' &&
          (deals.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#6B778C]">No deal executions in range.</div>
          ) : (
            deals.map((d) => (
              <div key={d.dealUid} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <p className="font-bold">
                    <span className="text-white">{d.symbol}</span>{' '}
                    <span className={d.side === 'BUY' ? 'text-[#2962FF]' : 'text-[#EF4444]'}>
                      {d.side.toLowerCase()} {d.volume}
                    </span>
                  </p>
                  <p className="text-[11px] text-[#7F8A9C] tabular-nums">
                    @ {d.price} · {fmtDate(d.createdAt)}
                  </p>
                </div>
                <div className="text-right tabular-nums shrink-0">
                  <p className={`font-bold ${d.netPnl >= 0 ? 'text-[#2962FF]' : 'text-[#EF4444]'}`}>
                    {d.netPnl >= 0 ? '+' : ''}
                    {formatMoney(d.netPnl)}
                  </p>
                  <p className="text-[10px] text-[#6B778C]">
                    fee {formatMoney(d.commission)} · sw {formatMoney(d.swap)}
                  </p>
                </div>
              </div>
            ))
          ))}
      </div>
    </div>
  );
};
