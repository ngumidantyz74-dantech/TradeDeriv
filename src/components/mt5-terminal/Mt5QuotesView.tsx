import React, { useMemo, useState } from 'react';
import { Plus, Search, ArrowUp, ArrowDown, Trash2, X, CandlestickChart, TrendingUp, Info } from 'lucide-react';
import type { Mt5Instrument, Mt5Quote } from './mt5-types';
import { calculateSpreadPoints, formatTimeHms, getSymbolBadge, splitMt5Price } from './mt5-utils';

interface Mt5QuotesViewProps {
  instruments: Mt5Instrument[];
  watchlist: string[];
  quotes: Record<string, Mt5Quote>;
  selectedSymbol: string;
  onUpdateWatchlist: (nextSymbols: string[]) => void;
  onOpenChart: (symbol: string) => void;
  onOpenOrder: (symbol: string) => void;
}

const Mt5PriceCell: React.FC<{ price: number | undefined; digits: number; side: 'bid' | 'ask'; flashDir?: 'up' | 'down' | null }> = ({
  price,
  digits,
  side,
  flashDir,
}) => {
  const parts = splitMt5Price(price, digits);
  const colorClass =
    flashDir === 'up'
      ? 'text-[#3B82F6]'
      : flashDir === 'down'
        ? 'text-[#EF4444]'
        : side === 'bid'
          ? 'text-[#E6E9EF]'
          : 'text-[#E6E9EF]';
  return (
    <span className={`inline-flex items-baseline justify-end tabular-nums font-semibold leading-none ${colorClass}`}>
      <span className="text-[13px] opacity-85">{parts.prefix}</span>
      <span className="text-[17px] font-bold">{parts.highlight}</span>
      {parts.fractional ? (
        <sup className="text-[10px] font-bold -top-1.5 ml-0.5">{parts.fractional}</sup>
      ) : null}
    </span>
  );
};

export const Mt5QuotesView: React.FC<Mt5QuotesViewProps> = ({
  instruments,
  watchlist,
  quotes,
  selectedSymbol,
  onUpdateWatchlist,
  onOpenChart,
  onOpenOrder,
}) => {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [sheetSymbol, setSheetSymbol] = useState<string | null>(null);
  const [detailsSymbol, setDetailsSymbol] = useState<string | null>(null);

  const instMap = useMemo(() => {
    const map = new Map<string, Mt5Instrument>();
    for (const inst of instruments) map.set(inst.symbol, inst);
    return map;
  }, [instruments]);

  const activeSymbols = useMemo(() => {
    if (watchlist.length > 0) return watchlist;
    return instruments.slice(0, 14).map((i) => i.symbol);
  }, [watchlist, instruments]);

  const catalogMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return instruments.filter((inst) => {
      if (!q) return true;
      return (
        inst.symbol.toLowerCase().includes(q) ||
        inst.displayName.toLowerCase().includes(q) ||
        inst.category.toLowerCase().includes(q)
      );
    });
  }, [instruments, searchQuery]);

  const addSymbol = (sym: string) => {
    if (activeSymbols.includes(sym)) return;
    onUpdateWatchlist([...activeSymbols, sym]);
  };

  const removeSymbol = (sym: string) => {
    if (activeSymbols.length <= 1) return;
    onUpdateWatchlist(activeSymbols.filter((s) => s !== sym));
  };

  const moveSymbol = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= activeSymbols.length) return;
    const copy = [...activeSymbols];
    const tmp = copy[idx];
    copy[idx] = copy[nextIdx];
    copy[nextIdx] = tmp;
    onUpdateWatchlist(copy);
  };

  const sheetInst = sheetSymbol ? instMap.get(sheetSymbol) : null;
  const detailsInst = detailsSymbol ? instMap.get(detailsSymbol) : null;

  return (
    <div className="flex flex-col h-full bg-[#0B0E11] text-[#E6E9EF]">
      {/* Sub-header toolbar */}
      <div className="h-11 px-3 border-b border-[#1E242E] bg-[#131722] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-white truncate">Quotes</span>
          <span className="text-[11px] text-[#7F8A9C] tabular-nums">· {activeSymbols.length} symbols</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setEditMode((v) => !v)}
            className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
              editMode ? 'bg-[#2962FF] text-white' : 'text-[#9AA4B2] hover:text-white hover:bg-[#1E242E]'
            }`}
          >
            {editMode ? 'Done' : 'Reorder'}
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            className="p-1.5 rounded text-[#9AA4B2] hover:text-white hover:bg-[#1E242E] cursor-pointer"
            aria-label="Add symbol"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Add Symbol Panel */}
      {searchOpen && (
        <div className="border-b border-[#1E242E] bg-[#11151E] p-3 space-y-2.5 max-h-64 flex flex-col shrink-0">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#6B778C] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Step Index, Boom, Crash, Volatility, Forex..."
                className="w-full pl-8 pr-3 py-1.5 rounded bg-[#0B0E11] border border-[#242C38] text-xs text-white placeholder-[#596475] outline-none focus:border-[#2962FF]"
              />
            </div>
            <button
              type="button"
              onClick={() => setSearchOpen(false)}
              className="p-1.5 text-[#7F8A9C] hover:text-white cursor-pointer"
              aria-label="Close symbol search"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="overflow-y-auto divide-y divide-[#1C222D]">
            {catalogMatches.map((inst) => {
              const added = activeSymbols.includes(inst.symbol);
              const badge = getSymbolBadge(inst.symbol, inst.assetClass);
              return (
                <button
                  key={inst.symbol}
                  type="button"
                  onClick={() => (added ? removeSymbol(inst.symbol) : addSymbol(inst.symbol))}
                  className="w-full py-2 px-1 flex items-center justify-between gap-2 text-left hover:bg-[#171C27] cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-6 h-6 rounded border text-[11px] font-bold flex items-center justify-center shrink-0 ${badge.bgClass} ${badge.textClass}`}
                    >
                      {badge.letter}
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">{inst.displayName}</p>
                      <p className="text-[10px] text-[#7F8A9C] truncate">{inst.symbol} · {inst.category}</p>
                    </div>
                  </div>
                  <span className={`text-[11px] font-semibold shrink-0 ${added ? 'text-[#EF4444]' : 'text-[#10B981]'}`}>
                    {added ? 'Remove' : 'Add'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Column Headers */}
      <div className="px-3 py-1.5 border-b border-[#1A2029] bg-[#0F1319] grid grid-cols-12 text-[10px] font-semibold uppercase tracking-wider text-[#6B778C] shrink-0">
        <span className="col-span-5">Symbol</span>
        <span className="col-span-3 text-right">Bid</span>
        <span className="col-span-4 text-right">Ask</span>
      </div>

      {/* Quotes Rows */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#171C24]">
        {activeSymbols.map((sym, idx) => {
          const inst = instMap.get(sym);
          const q = quotes[sym];
          const digits = inst?.digits ?? 2;
          const badge = getSymbolBadge(sym, inst?.assetClass);
          const spreadPts = calculateSpreadPoints(q, inst);
          const lowStr = q?.low ? q.low.toFixed(digits) : q?.bid ? q.bid.toFixed(digits) : '—';
          const highStr = q?.high ? q.high.toFixed(digits) : q?.ask ? q.ask.toFixed(digits) : '—';
          const isSelected = sym === selectedSymbol;

          return (
            <div
              key={sym}
              onClick={() => {
                if (!editMode) setSheetSymbol(sym);
              }}
              className={`px-3 py-2.5 grid grid-cols-12 items-center gap-1 transition-colors ${
                editMode ? '' : 'cursor-pointer hover:bg-[#131822]'
              } ${isSelected ? 'bg-[#131926]' : ''}`}
            >
              <div className="col-span-5 flex items-center gap-2.5 min-w-0">
                <span
                  className={`w-7 h-7 rounded border text-xs font-bold flex items-center justify-center shrink-0 ${badge.bgClass} ${badge.textClass}`}
                >
                  {badge.letter}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[10px] text-[#7F8A9C] tabular-nums leading-none mb-0.5">
                    <span>{formatTimeHms(q?.epoch)}</span>
                    <span>·</span>
                    <span>sp {spreadPts}</span>
                  </div>
                  <p className="text-[13px] font-bold text-white truncate leading-tight">
                    {inst?.displayName || sym}
                  </p>
                  <p className="text-[10px] text-[#6B778C] truncate tabular-nums">
                    L: {lowStr} · H: {highStr}
                  </p>
                </div>
              </div>

              {editMode ? (
                <div className="col-span-7 flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveSymbol(idx, -1)}
                    className="p-1.5 rounded bg-[#1B2230] text-[#CBD5E1] disabled:opacity-30 cursor-pointer"
                    aria-label="Move up"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === activeSymbols.length - 1}
                    onClick={() => moveSymbol(idx, 1)}
                    className="p-1.5 rounded bg-[#1B2230] text-[#CBD5E1] disabled:opacity-30 cursor-pointer"
                    aria-label="Move down"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={activeSymbols.length <= 1}
                    onClick={() => removeSymbol(sym)}
                    className="p-1.5 rounded bg-[#EF4444]/15 text-[#F87171] disabled:opacity-30 cursor-pointer"
                    aria-label="Remove symbol"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <>
                  <div className="col-span-3 text-right">
                    <Mt5PriceCell price={q?.bid} digits={digits} side="bid" />
                  </div>
                  <div className="col-span-4 text-right">
                    <Mt5PriceCell price={q?.ask} digits={digits} side="ask" />
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      {/* Tap Action Sheet */}
      {sheetSymbol && (
        <div
          className="fixed inset-0 z-40 bg-black/60 flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={() => setSheetSymbol(null)}
        >
          <div
            className="w-full md:max-w-sm bg-[#131722] border-t md:border border-[#242C38] md:rounded-lg p-3 space-y-1"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-2 py-2 border-b border-[#1E242E] flex items-center justify-between">
              <div className="min-w-0">
                <p className="text-sm font-bold text-white truncate">{sheetInst?.displayName || sheetSymbol}</p>
                <p className="text-[11px] text-[#7F8A9C]">{sheetSymbol} · {sheetInst?.category || 'Market'}</p>
              </div>
              <button
                type="button"
                onClick={() => setSheetSymbol(null)}
                className="p-1 text-[#7F8A9C] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                const s = sheetSymbol;
                setSheetSymbol(null);
                onOpenOrder(s);
              }}
              className="w-full px-3 py-2.5 rounded text-left text-xs font-semibold text-white hover:bg-[#1E2636] flex items-center gap-3 cursor-pointer"
            >
              <TrendingUp className="w-4 h-4 text-[#2962FF]" />
              New Order
            </button>
            <button
              type="button"
              onClick={() => {
                const s = sheetSymbol;
                setSheetSymbol(null);
                onOpenChart(s);
              }}
              className="w-full px-3 py-2.5 rounded text-left text-xs font-semibold text-white hover:bg-[#1E2636] flex items-center gap-3 cursor-pointer"
            >
              <CandlestickChart className="w-4 h-4 text-[#10B981]" />
              Open Chart
            </button>
            <button
              type="button"
              onClick={() => {
                setDetailsSymbol(sheetSymbol);
                setSheetSymbol(null);
              }}
              className="w-full px-3 py-2.5 rounded text-left text-xs font-semibold text-white hover:bg-[#1E2636] flex items-center gap-3 cursor-pointer"
            >
              <Info className="w-4 h-4 text-[#9AA4B2]" />
              Symbol Properties
            </button>
          </div>
        </div>
      )}

      {/* Symbol Details Modal */}
      {detailsInst && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setDetailsSymbol(null)}
        >
          <div
            className="w-full max-w-sm bg-[#131722] border border-[#242C38] rounded-lg p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#1E242E] pb-2">
              <div>
                <h3 className="text-sm font-bold text-white">{detailsInst.displayName}</h3>
                <p className="text-[11px] text-[#7F8A9C]">{detailsInst.symbol}</p>
              </div>
              <button
                type="button"
                onClick={() => setDetailsSymbol(null)}
                className="p-1 text-[#7F8A9C] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="divide-y divide-[#1C222D] text-xs tabular-nums">
              {[
                ['Asset Class', detailsInst.assetClass],
                ['Category', detailsInst.category],
                ['Digits', detailsInst.digits],
                ['Contract Size', detailsInst.contractSize],
                ['Tick Size', detailsInst.tickSize],
                ['Tick Value', `${detailsInst.tickValue} ${detailsInst.quoteCurrency}`],
                ['Min / Max Volume', `${detailsInst.minVolume} / ${detailsInst.maxVolume}`],
                ['Volume Step', detailsInst.volumeStep],
                ['Max Leverage', `1:${detailsInst.leverageMax}`],
                ['Default Spread', `${detailsInst.defaultSpreadPoints} pts`],
              ].map(([k, v]) => (
                <div key={String(k)} className="py-1.5 flex items-center justify-between">
                  <span className="text-[#7F8A9C]">{k}</span>
                  <span className="text-white font-semibold">{String(v)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
