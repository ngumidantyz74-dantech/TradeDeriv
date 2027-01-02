import React, { useMemo, useState } from 'react';
import {
  Menu,
  X,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Layers,
  CreditCard,
  FilePlus2,
  MoreHorizontal,
  TrendingUp,
  TrendingDown,
  Download,
  Upload,
} from 'lucide-react';
import type { TerminalAccount, TerminalMetrics, TerminalOrder, TerminalPosition } from '../types';

interface Props {
  account: TerminalAccount | null;
  metrics: TerminalMetrics;
  positions: TerminalPosition[];
  pendingOrders: TerminalOrder[];
  onOpenMenu: () => void;
  onOpenNewOrder: (symbol?: string) => void;
  onOpenChart: (symbol: string) => void;
  onClosePosition: (positionId: number, volume?: number) => Promise<void>;
  onBulkClose?: (scope: 'all' | 'profitable' | 'losing') => Promise<void>;
  onModifyPosition: (positionId: number, sl: number | null, tp: number | null) => Promise<void>;
  onCancelOrder: (orderId: number) => Promise<void>;
  onBalanceAction?: (action: 'deposit' | 'withdrawal') => void;
}

function DottedRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2 text-[14px] leading-snug">
      <span className="font-semibold text-white shrink-0">{label}</span>
      <span className="flex-1 border-b border-dotted border-[#3A3E47] -translate-y-0.5" />
      <span className="terminal-mono font-bold text-white shrink-0">{value}</span>
    </div>
  );
}

export const TradeScreen: React.FC<Props> = ({
  account,
  metrics,
  positions,
  pendingOrders,
  onOpenMenu,
  onOpenNewOrder,
  onOpenChart,
  onClosePosition,
  onBulkClose,
  onModifyPosition,
  onCancelOrder,
  onBalanceAction,
}) => {
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [modPos, setModPos] = useState<TerminalPosition | null>(null);
  const [slInput, setSlInput] = useState('');
  const [tpInput, setTpInput] = useState('');
  const [closePos, setClosePos] = useState<TerminalPosition | null>(null);
  const [closeVol, setCloseVol] = useState('');
  const [sortOpen, setSortOpen] = useState(false);
  const [sortBy, setSortBy] = useState<'order' | 'time' | 'symbol' | 'profit'>('time');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [bulkOpen, setBulkOpen] = useState(false);
  const [balanceSheetOpen, setBalanceSheetOpen] = useState(false);

  const sortedPositions = useMemo(() => {
    const arr = [...positions];
    const mult = sortDir === 'asc' ? 1 : -1;
    arr.sort((a, b) => {
      if (sortBy === 'symbol') return a.symbol.localeCompare(b.symbol) * mult;
      if (sortBy === 'profit') return (a.profit - b.profit) * mult;
      if (sortBy === 'order') return (Number(a.ticketNumber) - Number(b.ticketNumber)) * mult;
      return (new Date(a.openedAt).getTime() - new Date(b.openedAt).getTime()) * mult;
    });
    return arr;
  }, [positions, sortBy, sortDir]);

  const selectSort = (field: 'order' | 'time' | 'symbol' | 'profit') => {
    if (sortBy === field) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortBy(field);
      setSortDir(field === 'profit' ? 'desc' : 'asc');
    }
    setSortOpen(false);
  };

  const ccy = account?.currency || 'USD';
  const hasPositions = positions.length > 0;
  const pnlColor = metrics.floatingPnl >= 0 ? 'text-[#2997FF]' : 'text-[#F24957]';

  const openModify = (p: TerminalPosition) => {
    setModPos(p);
    setSlInput(p.stopLoss ? String(p.stopLoss) : '');
    setTpInput(p.takeProfit ? String(p.takeProfit) : '');
  };

  const openClose = (p: TerminalPosition) => {
    setClosePos(p);
    setCloseVol(String(p.volume));
  };

  return (
    <div className="relative h-full bg-[#000000] text-white flex flex-col">
      <header className="h-14 bg-[#000000] px-2 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button type="button" onClick={onOpenMenu} className="p-2 text-white hover:text-slate-200 cursor-pointer" aria-label="Open menu">
            <Menu className="w-5 h-5" />
          </button>
          {hasPositions ? (
            <div className="min-w-0">
              <div className="text-[11px] text-[#9BA3B0] leading-none mb-0.5">Trade</div>
              <div className={`text-[16px] font-bold terminal-mono leading-none ${pnlColor}`}>
                {metrics.floatingPnl.toFixed(2)} {ccy}
              </div>
            </div>
          ) : (
            <h1 className="text-[19px] font-semibold tracking-tight text-white">Trade</h1>
          )}
        </div>
        <div className="flex items-center gap-0.5 relative">
          {!hasPositions && (
            <button
              type="button"
              onClick={() => setBalanceSheetOpen(true)}
              className="p-2 text-white hover:text-slate-200 cursor-pointer"
              title="Balance"
              aria-label="Balance operations"
            >
              <CreditCard className="w-[20px] h-[20px]" strokeWidth={1.7} />
            </button>
          )}
          <button
            type="button"
            onClick={() => setSortOpen((v) => !v)}
            className="p-2 text-white hover:text-slate-200 cursor-pointer"
            title="Sort positions"
            aria-label="Sort positions"
          >
            <ArrowUpDown className="w-[20px] h-[20px]" strokeWidth={1.7} />
          </button>
          <button
            type="button"
            onClick={() => onOpenNewOrder()}
            className="p-2 text-white hover:text-slate-200 cursor-pointer"
            title="New order"
            aria-label="New order"
          >
            <FilePlus2 className="w-[20px] h-[20px]" strokeWidth={1.7} />
          </button>

          {sortOpen && (
            <div className="absolute right-8 top-11 z-40 w-36 rounded-xl bg-[#1C1E24] border border-[#2A3140] shadow-2xl overflow-hidden py-1">
              {([
                ['order', 'Order'],
                ['time', 'Time'],
                ['symbol', 'Symbol'],
                ['profit', 'Profit'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => selectSort(key)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs text-slate-200 hover:bg-[#252B36] cursor-pointer"
                >
                  <span>{label}</span>
                  {sortBy === key &&
                    (sortDir === 'asc' ? (
                      <ArrowUp className="w-3.5 h-3.5 text-[#2997FF]" />
                    ) : (
                      <ArrowDown className="w-3.5 h-3.5 text-[#2997FF]" />
                    ))}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        {/* Account Metrics Summary matching 223100 (flat: 3 rows) & 224224 (open: 5 rows) */}
        <div className="px-4 py-3 bg-[#000000] space-y-2">
          <DottedRow label="Balance:" value={metrics.balance.toFixed(2)} />
          <DottedRow label="Equity:" value={metrics.equity.toFixed(2)} />
          {hasPositions && (
            <DottedRow label="Margin:" value={metrics.margin.toFixed(2)} />
          )}
          <DottedRow label="Free margin:" value={metrics.freeMargin.toFixed(2)} />
          {hasPositions && (
            <DottedRow label="Margin Level (%):" value={metrics.marginLevelPct.toFixed(2)} />
          )}
          {metrics.credit > 0 && <DottedRow label="Credit:" value={metrics.credit.toFixed(2)} />}
        </div>

        {/* Open Positions */}
        {hasPositions && (
          <div>
            <div className="px-4 py-1.5 bg-[#12141A] flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[#D1D5DB] tracking-wide">
                Positions
              </span>
              {onBulkClose ? (
                <button
                  type="button"
                  onClick={() => setBulkOpen(true)}
                  className="p-1 -mr-1 text-[#D1D5DB] hover:text-white cursor-pointer"
                  title="Bulk Operations"
                  aria-label="Bulk Operations"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>
              ) : null}
            </div>
            <div className="divide-y divide-[#14171E]">
              {sortedPositions.map((pos) => {
                const isBuy = pos.side === 'buy';
                const expanded = expandedId === pos.id;
                const openTime = pos.openedAt
                  ? new Date(pos.openedAt).toLocaleString([], {
                      year: 'numeric',
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                      hour12: false,
                    })
                  : '—';
                return (
                  <div key={pos.id} className="bg-[#000000]">
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? null : pos.id)}
                      className="w-full px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-[#0D1017] text-left cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-1.5">
                          <span className="text-[14px] font-bold text-white">{pos.symbol},</span>
                          <span className={`text-[13px] font-semibold ${isBuy ? 'text-[#2997FF]' : 'text-[#F24957]'}`}>
                            {pos.side} {pos.volume.toFixed(pos.volumeStep < 0.01 ? 3 : 2)}
                          </span>
                        </div>
                        <div className="text-[12px] terminal-mono text-[#9BA3B0] mt-0.5">
                          {pos.openPrice.toFixed(pos.digits)} → {pos.currentPrice.toFixed(pos.digits)}
                        </div>
                      </div>
                      <div className={`text-[15px] font-bold terminal-mono shrink-0 ${pos.profit >= 0 ? 'text-[#2997FF]' : 'text-[#F24957]'}`}>
                        {pos.profit.toFixed(2)}
                      </div>
                    </button>

                    {expanded && (
                      <div className="px-4 pb-3 pt-1.5 bg-[#080A0F] space-y-2.5 border-t border-[#14171E]">
                        <div className="text-[11px] terminal-mono text-[#9BA3B0] space-y-1">
                          <div className="flex justify-between">
                            <span>#{pos.ticketNumber}</span>
                            <span>{openTime}</span>
                          </div>
                          <div className="grid grid-cols-2 gap-x-4 gap-y-1 pt-0.5">
                            <div>Open: <span className="text-white">{pos.openPrice.toFixed(pos.digits)}</span></div>
                            <div>S / L: <span className="text-white">{pos.stopLoss ? pos.stopLoss.toFixed(pos.digits) : '—'}</span></div>
                            <div>T / P: <span className="text-white">{pos.takeProfit ? pos.takeProfit.toFixed(pos.digits) : '—'}</span></div>
                            <div>Swap: <span className="text-white">{pos.swap.toFixed(2)}</span></div>
                          </div>
                        </div>
                        <div className="grid grid-cols-4 gap-1.5">
                          <button
                            type="button"
                            onClick={() => openClose(pos)}
                            className="py-1.5 rounded bg-[#F24957]/20 text-[#F24957] text-[11px] font-semibold cursor-pointer hover:bg-[#F24957]/30"
                          >
                            Close
                          </button>
                          <button
                            type="button"
                            onClick={() => openModify(pos)}
                            className="py-1.5 rounded bg-[#1A2233] text-slate-200 text-[11px] font-semibold cursor-pointer hover:bg-[#232D42]"
                          >
                            Modify
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenChart(pos.symbol)}
                            className="py-1.5 rounded bg-[#1A2233] text-slate-200 text-[11px] font-semibold cursor-pointer hover:bg-[#232D42]"
                          >
                            Chart
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenNewOrder(pos.symbol)}
                            className="py-1.5 rounded bg-[#2997FF]/20 text-[#2997FF] text-[11px] font-semibold cursor-pointer hover:bg-[#2997FF]/30"
                          >
                            Trade
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Pending Orders */}
        {pendingOrders.length > 0 && (
          <div>
            <div className="px-4 py-1.5 bg-[#12141A] text-[12px] font-semibold text-[#D1D5DB] tracking-wide">
              Orders
            </div>
            <div className="divide-y divide-[#14171E]">
              {pendingOrders.map((ord) => (
                <div key={ord.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[14px] font-bold text-white">{ord.symbol},</span>
                      <span className={`text-[12px] font-semibold uppercase ${ord.side === 'buy' ? 'text-[#2997FF]' : 'text-[#F24957]'}`}>
                        {ord.type.replace(/_/g, ' ')} {ord.volume}
                      </span>
                    </div>
                    <div className="text-[11px] terminal-mono text-[#9BA3B0] mt-0.5">
                      @ {ord.requestedPrice ? ord.requestedPrice.toFixed(ord.digits) : '—'}
                      {ord.limitPrice ? ` / limit ${ord.limitPrice.toFixed(ord.digits)}` : ''}
                      {ord.stopLoss ? ` · SL ${ord.stopLoss.toFixed(ord.digits)}` : ''}
                      {ord.takeProfit ? ` · TP ${ord.takeProfit.toFixed(ord.digits)}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onCancelOrder(ord.id)}
                    className="px-2.5 py-1 rounded bg-[#F24957]/15 text-[#F24957] text-[11px] font-semibold cursor-pointer hover:bg-[#F24957]/25 shrink-0"
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Modify SL/TP Modal */}
      {modPos && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setModPos(null)}>
          <div className="w-full max-w-xs bg-[#1A1C22] border border-[#2A2D36] rounded-2xl p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[#2A2D36] pb-2">
              <span className="text-sm font-bold">Modify #{modPos.ticketNumber}</span>
              <button type="button" onClick={() => setModPos(null)} className="text-slate-400 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="space-y-2.5">
              <div>
                <label className="text-[11px] text-[#F24957] font-semibold">Stop Loss</label>
                <input
                  type="number"
                  step="any"
                  value={slInput}
                  onChange={(e) => setSlInput(e.target.value)}
                  className="w-full mt-1 px-3 py-2 bg-[#0E1015] border border-[#282C38] rounded-lg text-sm terminal-mono text-white outline-none"
                />
              </div>
              <div>
                <label className="text-[11px] text-[#26A69A] font-semibold">Take Profit</label>
                <input
                  type="number"
                  step="any"
                  value={tpInput}
                  onChange={(e) => setTpInput(e.target.value)}
                  className="w-full mt-1 px-3 py-2 bg-[#0E1015] border border-[#282C38] rounded-lg text-sm terminal-mono text-white outline-none"
                />
              </div>
              <button
                type="button"
                onClick={async () => {
                  await onModifyPosition(modPos.id, slInput ? Number(slInput) : null, tpInput ? Number(tpInput) : null);
                  setModPos(null);
                }}
                className="w-full py-2.5 rounded-lg bg-[#2979FF] text-xs font-bold uppercase tracking-wider text-white cursor-pointer"
              >
                Modify
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Close (Full / Partial) Modal */}
      {closePos && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setClosePos(null)}>
          <div className="w-full max-w-xs bg-[#1A1C22] border border-[#2A2D36] rounded-2xl p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[#2A2D36] pb-2">
              <span className="text-sm font-bold">Close {closePos.symbol}</span>
              <button type="button" onClick={() => setClosePos(null)} className="text-slate-400 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="text-xs terminal-mono text-[#9BA3B0]">
              {closePos.side.toUpperCase()} {closePos.volume} @ {closePos.openPrice.toFixed(closePos.digits)} · P/L{' '}
              <span className={closePos.profit >= 0 ? 'text-[#2997FF]' : 'text-[#F24957]'}>
                {closePos.profit.toFixed(2)} {ccy}
              </span>
            </div>
            <div>
              <label className="text-[11px] text-[#9BA3B0]">Volume to close (max {closePos.volume})</label>
              <input
                type="number"
                step={closePos.volumeStep}
                min={closePos.volumeStep}
                max={closePos.volume}
                value={closeVol}
                onChange={(e) => setCloseVol(e.target.value)}
                className="w-full mt-1 px-3 py-2 bg-[#0E1015] border border-[#282C38] rounded-lg text-sm terminal-mono text-white outline-none"
              />
            </div>
            <button
              type="button"
              onClick={async () => {
                const v = Number(closeVol);
                await onClosePosition(closePos.id, v > 0 && v < closePos.volume ? v : undefined);
                setClosePos(null);
              }}
              className="w-full py-2.5 rounded-lg bg-[#D9434E] text-xs font-bold uppercase tracking-wider text-white cursor-pointer"
            >
              Close Position
            </button>
          </div>
        </div>
      )}

      {/* Balance Bottom Sheet */}
      {balanceSheetOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setBalanceSheetOpen(false)}>
          <div
            className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl bg-[#1C1F26] border border-[#2A303C] px-5 pt-3 pb-6 space-y-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-slate-500/70 mx-auto mb-2" />
            <div className="flex items-center justify-between pb-2">
              <span className="text-[15px] font-bold text-white">Balance</span>
              <button
                type="button"
                onClick={() => setBalanceSheetOpen(false)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Close balance menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setBalanceSheetOpen(false);
                onBalanceAction?.('deposit');
              }}
              className="w-full py-3.5 flex items-center gap-4 text-left text-[14px] font-medium text-white hover:bg-white/[0.05] rounded-xl px-2 cursor-pointer"
            >
              <Download className="w-5 h-5 text-slate-300" />
              <span>Deposit</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setBalanceSheetOpen(false);
                onBalanceAction?.('withdrawal');
              }}
              className="w-full py-3.5 flex items-center gap-4 text-left text-[14px] font-medium text-white hover:bg-white/[0.05] rounded-xl px-2 cursor-pointer"
            >
              <Upload className="w-5 h-5 text-slate-300" />
              <span>Withdrawal</span>
            </button>
          </div>
        </div>
      )}

      {/* Bulk Operations Bottom Sheet */}
      {bulkOpen && onBulkClose && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setBulkOpen(false)}>
          <div
            className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl bg-[#1C1F26] border border-[#2A303C] px-5 pt-3 pb-6 space-y-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-slate-500/70 mx-auto mb-2" />
            <div className="flex items-center justify-between pb-2">
              <span className="text-[15px] font-bold text-white">Bulk Operations</span>
              <button
                type="button"
                onClick={() => setBulkOpen(false)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Close bulk operations"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <button
              type="button"
              onClick={async () => {
                setBulkOpen(false);
                await onBulkClose('all');
              }}
              className="w-full py-3.5 px-2 rounded-xl flex items-center gap-4 text-left text-[14px] font-medium text-[#F24957] hover:bg-white/[0.05] cursor-pointer"
            >
              <Layers className="w-5 h-5 text-[#F24957] shrink-0" />
              <span>Close All Positions</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                setBulkOpen(false);
                await onBulkClose('profitable');
              }}
              className="w-full py-3.5 px-2 rounded-xl flex items-center gap-4 text-left text-[14px] font-medium text-white hover:bg-white/[0.05] cursor-pointer"
            >
              <TrendingUp className="w-5 h-5 text-slate-300 shrink-0" />
              <span>Close Profitable Positions</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                setBulkOpen(false);
                await onBulkClose('losing');
              }}
              className="w-full py-3.5 px-2 rounded-xl flex items-center gap-4 text-left text-[14px] font-medium text-white hover:bg-white/[0.05] cursor-pointer"
            >
              <TrendingDown className="w-5 h-5 text-slate-300 shrink-0" />
              <span>Close Losing Positions</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
