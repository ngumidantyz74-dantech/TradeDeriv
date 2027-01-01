import React, { useMemo, useState } from 'react';
import { X, SlidersHorizontal, Trash2, Plus } from 'lucide-react';
import type { Mt5Account, Mt5Instrument, Mt5Order, Mt5Position, Mt5Quote } from './mt5-types';
import { calculatePositionFloatingPnl, formatMoney } from './mt5-utils';

interface Mt5TradeViewProps {
  account: Mt5Account;
  positions: Mt5Position[];
  orders: Mt5Order[];
  instruments: Mt5Instrument[];
  quotes: Record<string, Mt5Quote>;
  onClosePosition: (positionUid: string) => Promise<void>;
  onModifyPosition: (positionUid: string, sl: number | null, tp: number | null) => Promise<void>;
  onCancelOrder: (orderUid: string) => Promise<void>;
  onOpenOrderModal: (symbol?: string) => void;
  onOpenChart: (symbol: string) => void;
}

export const Mt5TradeView: React.FC<Mt5TradeViewProps> = ({
  account,
  positions,
  orders,
  instruments,
  quotes,
  onClosePosition,
  onModifyPosition,
  onCancelOrder,
  onOpenOrderModal,
  onOpenChart,
}) => {
  const [editingPos, setEditingPos] = useState<Mt5Position | null>(null);
  const [slInput, setSlInput] = useState('');
  const [tpInput, setTpInput] = useState('');
  const [busyUid, setBusyUid] = useState<string | null>(null);

  const instMap = useMemo(() => {
    const map = new Map<string, Mt5Instrument>();
    for (const i of instruments) map.set(i.symbol, i);
    return map;
  }, [instruments]);

  const enrichedPositions = useMemo(() => {
    return positions.map((pos) => {
      const spec = instMap.get(pos.symbol);
      const q = quotes[pos.symbol];
      const live = calculatePositionFloatingPnl(pos, q, spec);
      return { ...pos, markPrice: live.markPrice, livePnl: live.pnl, digits: spec?.digits ?? 2, displayName: spec?.displayName || pos.symbol };
    });
  }, [positions, instMap, quotes]);

  const liveFloatingPnl = useMemo(
    () => enrichedPositions.reduce((sum, p) => sum + p.livePnl, 0),
    [enrichedPositions]
  );

  const balance = Number(account.balance || 0);
  const margin = Number(account.reservedMargin || 0);
  const equity = balance + liveFloatingPnl;
  const freeMargin = equity - margin;
  const marginLevelPct = margin > 0 ? (equity / margin) * 100 : null;

  const pendingOrders = orders.filter((o) => String(o.status).toLowerCase() === 'pending');

  const handleOpenModify = (pos: Mt5Position) => {
    setEditingPos(pos);
    setSlInput(pos.sl && pos.sl > 0 ? String(pos.sl) : '');
    setTpInput(pos.tp && pos.tp > 0 ? String(pos.tp) : '');
  };

  const handleSaveModify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPos) return;
    setBusyUid(editingPos.positionUid);
    try {
      const sl = slInput.trim() ? Number(slInput) : null;
      const tp = tpInput.trim() ? Number(tpInput) : null;
      await onModifyPosition(editingPos.positionUid, sl, tp);
      setEditingPos(null);
    } finally {
      setBusyUid(null);
    }
  };

  const handleClose = async (uid: string) => {
    setBusyUid(uid);
    try {
      await onClosePosition(uid);
    } finally {
      setBusyUid(null);
    }
  };

  const handleCancel = async (uid: string) => {
    setBusyUid(uid);
    try {
      await onCancelOrder(uid);
    } finally {
      setBusyUid(null);
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#0B0E11] text-[#E6E9EF]">
      {/* Live Floating PnL Header */}
      <div className="px-4 py-3 border-b border-[#1E242E] bg-[#131722] flex items-center justify-between gap-3 shrink-0">
        <div>
          <p className="text-[11px] text-[#7F8A9C] uppercase tracking-wider">Floating P/L</p>
          <p
            className={`text-xl font-bold tabular-nums leading-tight ${
              liveFloatingPnl > 0 ? 'text-[#2962FF]' : liveFloatingPnl < 0 ? 'text-[#EF4444]' : 'text-white'
            }`}
          >
            {liveFloatingPnl >= 0 ? '+' : ''}
            {formatMoney(liveFloatingPnl)} {account.currency || 'USD'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenOrderModal()}
          className="px-3 py-2 rounded bg-[#2962FF] hover:bg-[#1E53E5] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          New Order
        </button>
      </div>

      {/* MT5 Summary Readout */}
      <div className="px-4 py-2.5 border-b border-[#1E242E] bg-[#0F1319] divide-y divide-[#1A2029] text-xs tabular-nums shrink-0">
        {[
          ['Balance', formatMoney(balance)],
          ['Equity', formatMoney(equity)],
          ['Margin', formatMoney(margin)],
          ['Free margin', formatMoney(freeMargin)],
          ['Margin level (%)', marginLevelPct !== null ? `${formatMoney(marginLevelPct)}%` : '—'],
        ].map(([label, val]) => (
          <div key={String(label)} className="py-1 flex items-center justify-between">
            <span className="text-[#7F8A9C] font-medium">{label}:</span>
            <span className="text-white font-semibold">{val}</span>
          </div>
        ))}
      </div>

      {/* Positions & Pending Orders */}
      <div className="flex-1 overflow-y-auto">
        <div className="px-4 py-1.5 bg-[#131722] border-b border-[#1E242E] flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#7F8A9C]">
          <span>Positions</span>
          <span className="tabular-nums">{enrichedPositions.length}</span>
        </div>

        {enrichedPositions.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-[#6B778C]">
            No open positions on {account.mt5Server}.
          </div>
        ) : (
          <div className="divide-y divide-[#171C24]">
            {enrichedPositions.map((pos) => {
              const isBuy = pos.side === 'BUY';
              const busy = busyUid === pos.positionUid;
              return (
                <div key={pos.positionUid} className="px-4 py-2.5 hover:bg-[#131822] transition-colors space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenChart(pos.symbol)}
                      className="text-left min-w-0 cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5 text-xs font-bold leading-tight">
                        <span className="text-white truncate">{pos.displayName}</span>
                        <span className={isBuy ? 'text-[#2962FF]' : 'text-[#EF4444]'}>
                          {isBuy ? 'buy' : 'sell'} {pos.volume}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#7F8A9C] tabular-nums mt-0.5">
                        {pos.entryPrice.toFixed(pos.digits)} → {pos.markPrice.toFixed(pos.digits)}
                      </p>
                      {(pos.sl || pos.tp) && (
                        <p className="text-[10px] text-[#6B778C] tabular-nums mt-0.5">
                          S/L: {pos.sl ? pos.sl.toFixed(pos.digits) : '—'} · T/P: {pos.tp ? pos.tp.toFixed(pos.digits) : '—'}
                        </p>
                      )}
                    </button>

                    <span
                      className={`text-sm font-bold tabular-nums shrink-0 ${
                        pos.livePnl > 0 ? 'text-[#2962FF]' : pos.livePnl < 0 ? 'text-[#EF4444]' : 'text-white'
                      }`}
                    >
                      {pos.livePnl >= 0 ? '+' : ''}
                      {formatMoney(pos.livePnl)}
                    </span>
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleOpenModify(pos)}
                      className="px-2.5 py-1 rounded bg-[#1B2230] hover:bg-[#242E42] text-[11px] font-semibold text-[#CBD5E1] flex items-center gap-1 cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                      Modify SL/TP
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleClose(pos.positionUid)}
                      className="px-2.5 py-1 rounded bg-[#EF4444]/15 hover:bg-[#EF4444]/25 border border-[#EF4444]/35 text-[11px] font-semibold text-[#F87171] cursor-pointer disabled:opacity-50"
                    >
                      {busy ? 'Closing…' : 'Close'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="px-4 py-1.5 bg-[#131722] border-y border-[#1E242E] flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#7F8A9C]">
          <span>Orders</span>
          <span className="tabular-nums">{pendingOrders.length}</span>
        </div>

        {pendingOrders.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-[#6B778C]">No pending orders.</div>
        ) : (
          <div className="divide-y divide-[#171C24]">
            {pendingOrders.map((ord) => {
              const spec = instMap.get(ord.symbol);
              const digits = spec?.digits ?? 2;
              const isBuy = ord.side === 'BUY';
              const busy = busyUid === ord.orderUid;
              return (
                <div key={ord.orderUid} className="px-4 py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-bold leading-tight">
                      <span className="text-white">{spec?.displayName || ord.symbol}</span>{' '}
                      <span className={isBuy ? 'text-[#2962FF]' : 'text-[#EF4444]'}>
                        {String(ord.orderType).replace(/_/g, ' ').toLowerCase()} {ord.volume}
                      </span>
                    </p>
                    <p className="text-[11px] text-[#7F8A9C] tabular-nums mt-0.5">
                      @ {ord.triggerPrice ? Number(ord.triggerPrice).toFixed(digits) : '—'}
                      {ord.limitPrice ? ` · limit ${Number(ord.limitPrice).toFixed(digits)}` : ''}
                      {ord.sl ? ` · SL ${Number(ord.sl).toFixed(digits)}` : ''}
                      {ord.tp ? ` · TP ${Number(ord.tp).toFixed(digits)}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCancel(ord.orderUid)}
                    className="px-2.5 py-1 rounded bg-[#1B2230] hover:bg-[#EF4444]/20 text-[11px] font-semibold text-[#F87171] flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                    Cancel
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Modify SL/TP Modal */}
      {editingPos && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setEditingPos(null)}
        >
          <form
            onSubmit={handleSaveModify}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-[#131722] border border-[#242C38] rounded-lg p-4 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[#1E242E] pb-2">
              <div>
                <h3 className="text-sm font-bold text-white">Modify Position</h3>
                <p className="text-[11px] text-[#7F8A9C]">
                  {editingPos.symbol} · {editingPos.side} {editingPos.volume}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingPos(null)}
                className="p-1 text-[#7F8A9C] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-[#EF4444] mb-1">Stop Loss</label>
                <input
                  type="number"
                  step="any"
                  value={slInput}
                  onChange={(e) => setSlInput(e.target.value)}
                  placeholder="Not set"
                  className="w-full px-3 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-sm text-white tabular-nums outline-none focus:border-[#EF4444]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#10B981] mb-1">Take Profit</label>
                <input
                  type="number"
                  step="any"
                  value={tpInput}
                  onChange={(e) => setTpInput(e.target.value)}
                  placeholder="Not set"
                  className="w-full px-3 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-sm text-white tabular-nums outline-none focus:border-[#10B981]"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busyUid === editingPos.positionUid}
              className="w-full py-2.5 rounded bg-[#2962FF] hover:bg-[#1E53E5] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
            >
              {busyUid === editingPos.positionUid ? 'Saving…' : 'Modify SL / TP'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
