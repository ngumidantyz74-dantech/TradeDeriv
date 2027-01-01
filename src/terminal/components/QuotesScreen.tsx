import React, { useMemo, useState, useRef, useEffect } from 'react';
import { Menu, Plus, Pencil, Search, ArrowUp, ArrowDown, Trash2, Check, X, BarChart2, Info, Layers, ShoppingCart } from 'lucide-react';
import type { TerminalInstrument, TerminalQuote } from '../types';
import { splitPipettePrice } from '../utils/mt5Math';

interface Props {
  instruments: TerminalInstrument[];
  watchlist: string[];
  quotes: Record<string, TerminalQuote>;
  quoteMode: 'simple' | 'advanced';
  onOpenMenu: () => void;
  onUpdateWatchlist: (next: string[]) => void;
  onToggleQuoteMode: (mode: 'simple' | 'advanced') => void;
  onOpenChart: (symbol: string) => void;
  onOpenOrder: (symbol: string) => void;
}

function getSymbolBadge(symbol: string): { letter: string; bg: string; fg: string } {
  if (symbol.startsWith('Step')) return { letter: 'S', bg: '#7B3F46', fg: '#FFFFFF' };
  if (symbol === 'Boom 1000 Index') return { letter: 'B', bg: '#4A4331', fg: '#FFFFFF' };
  if (symbol === 'Crash 1000 Index') return { letter: 'C', bg: '#5B4469', fg: '#FFFFFF' };
  if (symbol.startsWith('Boom')) return { letter: 'B', bg: '#4A3F31', fg: '#FFFFFF' };
  if (symbol.startsWith('Crash')) return { letter: 'C', bg: '#534157', fg: '#FFFFFF' };
  if (symbol === 'Volatility 10 Index' || symbol === 'Volatility 25 Index' || symbol === 'Volatility 50 Index') {
    return { letter: 'V', bg: '#2E6A66', fg: '#FFFFFF' };
  }
  if (symbol.startsWith('Volatility')) return { letter: 'V', bg: '#5E406B', fg: '#FFFFFF' };
  if (symbol.startsWith('Jump')) return { letter: 'J', bg: '#5C4B30', fg: '#FFFFFF' };
  if (symbol.startsWith('XAU') || symbol.startsWith('XAG')) return { letter: 'M', bg: '#5E532C', fg: '#FFFFFF' };
  if (symbol.startsWith('BTC') || symbol.startsWith('ETH') || symbol.startsWith('SOL') || symbol.startsWith('XRP')) {
    return { letter: '₿', bg: '#5D3C30', fg: '#FFFFFF' };
  }
  if (/^(US|SPX|GER|UK)/.test(symbol)) return { letter: 'I', bg: '#3B4268', fg: '#FFFFFF' };
  return { letter: symbol.slice(0, 1) || 'F', bg: '#2B5368', fg: '#FFFFFF' };
}

function formatSpaceNumber(val: number | undefined, digits: number): string {
  if (val === undefined || !Number.isFinite(val)) return '—';
  const fixed = val.toFixed(Math.max(0, digits));
  const [intPart, fracPart] = fixed.split('.');
  const spaced = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return fracPart !== undefined ? `${spaced}.${fracPart}` : spaced;
}

function PipettePrice({ value, digits, direction }: { value?: number; digits: number; direction: 'up' | 'down' | 'flat' }) {
  const { prefix, main, sup } = splitPipettePrice(value, digits);
  const colorClass = direction === 'up' ? 'text-[#2997FF]' : direction === 'down' ? 'text-[#F24957]' : 'text-[#2997FF]';
  return (
    <span className={`terminal-mono inline-flex items-baseline leading-none ${colorClass}`}>
      <span className="text-[15px] font-medium">{prefix}</span>
      <span className="text-[20px] font-bold tracking-tight">{main}</span>
      {sup && <span className="text-[11px] font-semibold -translate-y-2 ml-[1px]">{sup}</span>}
    </span>
  );
}

export const QuotesScreen: React.FC<Props> = ({
  instruments,
  watchlist,
  quotes,
  quoteMode,
  onOpenMenu,
  onUpdateWatchlist,
  onToggleQuoteMode,
  onOpenChart,
  onOpenOrder,
}) => {
  const [editMode, setEditMode] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [propsSymbol, setPropsSymbol] = useState<string | null>(null);
  const [domSymbol, setDomSymbol] = useState<string | null>(null);
  const prevBidsRef = useRef<Record<string, number>>({});
  const [dirs, setDirs] = useState<Record<string, 'up' | 'down' | 'flat'>>({});

  useEffect(() => {
    const nextDirs: Record<string, 'up' | 'down' | 'flat'> = {};
    let changed = false;
    for (const sym of watchlist) {
      const q = quotes[sym];
      if (!q) continue;
      const prev = prevBidsRef.current[sym];
      if (prev !== undefined && prev !== q.bid) {
        nextDirs[sym] = q.bid > prev ? 'up' : 'down';
        changed = true;
      }
      prevBidsRef.current[sym] = q.bid;
    }
    if (changed) {
      setDirs((cur) => ({ ...cur, ...nextDirs }));
    }
  }, [quotes, watchlist]);

  const instMap = useMemo(() => {
    const m = new Map<string, TerminalInstrument>();
    for (const i of instruments) m.set(i.symbol, i);
    return m;
  }, [instruments]);

  const availableToAdd = useMemo(() => {
    const q = search.trim().toLowerCase();
    const inList = new Set(watchlist);
    return instruments.filter((i) => {
      if (inList.has(i.symbol)) return false;
      if (!q) return true;
      return (
        i.symbol.toLowerCase().includes(q) ||
        i.description.toLowerCase().includes(q) ||
        i.category.toLowerCase().includes(q)
      );
    });
  }, [instruments, watchlist, search]);

  const moveItem = (idx: number, delta: number) => {
    const target = idx + delta;
    if (target < 0 || target >= watchlist.length) return;
    const copy = [...watchlist];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    onUpdateWatchlist(copy);
  };

  const removeItem = (sym: string) => {
    onUpdateWatchlist(watchlist.filter((s) => s !== sym));
  };

  const propsInst = propsSymbol ? instMap.get(propsSymbol) : null;
  const domInst = domSymbol ? instMap.get(domSymbol) : null;
  const domQuote = domSymbol ? quotes[domSymbol] : null;

  return (
    <div className="h-full bg-[#000000] text-white flex flex-col">
      <header className="h-14 bg-[#000000] px-2 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenMenu}
            className="p-2 text-white hover:text-slate-200 cursor-pointer"
            aria-label="Open menu"
          >
            <Menu className="w-5 h-5" />
          </button>
          <h1 className="text-[19px] font-semibold tracking-tight select-none text-white">Quotes</h1>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="p-2 text-white hover:text-slate-200 cursor-pointer"
            title="Add symbol"
          >
            <Plus className="w-6 h-6" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            onClick={() => setEditMode((v) => !v)}
            className={`p-2 cursor-pointer ${editMode ? 'text-[#2997FF]' : 'text-white hover:text-slate-200'}`}
            title={editMode ? 'Done editing' : 'Edit quotes'}
          >
            {editMode ? <Check className="w-5 h-5" /> : <Pencil className="w-5 h-5" strokeWidth={1.8} />}
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        {watchlist.map((sym, idx) => {
          const inst = instMap.get(sym);
          const q = quotes[sym];
          const digits = q?.digits ?? inst?.digits ?? 2;
          const badge = getSymbolBadge(sym);
          const dir = dirs[sym] || (q && q.changePts > 0 ? 'up' : q && q.changePts < 0 ? 'down' : 'flat');
          const timeStr = q
            ? new Date(q.timestamp).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
            : '--:--:--';
          const deltaPositive = (q?.changePts ?? 0) >= 0;
          const pointDiff = q ? Math.round(q.changePts * Math.pow(10, Math.max(0, digits))) : 0;

          return (
            <div
              key={sym}
              onClick={() => {
                if (!editMode) setSelectedSymbol(sym);
              }}
              className={`px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                editMode ? 'bg-[#080A0F]' : 'hover:bg-[#0D1017] cursor-pointer'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div
                  className="w-[38px] h-[38px] rounded-full flex items-center justify-center text-[15px] font-bold shrink-0"
                  style={{ backgroundColor: badge.bg, color: badge.fg }}
                >
                  {badge.letter}
                </div>
                <div className="min-w-0 flex-1">
                  {quoteMode === 'advanced' && (
                    <div className="flex items-center gap-1.5 text-[11px] terminal-mono leading-tight mb-0.5">
                      <span className={deltaPositive ? 'text-[#2997FF]' : 'text-[#F24957]'}>
                        {q ? `${deltaPositive ? '' : ''}${q.changePct.toFixed(2)}%` : '0.00%'}
                      </span>
                      <span className="text-[#8E95A2]">
                        {pointDiff >= 0 ? `+${pointDiff}` : String(pointDiff)}
                      </span>
                    </div>
                  )}
                  <div className="text-[15.5px] font-bold text-white truncate leading-tight">
                    {sym}
                  </div>
                  {quoteMode === 'advanced' && (
                    <div className="flex items-center gap-2 text-[11px] terminal-mono text-[#8E95A2] leading-tight mt-0.5">
                      <span>{timeStr}</span>
                      <span className="inline-flex items-center gap-1">
                        <svg viewBox="0 0 14 10" className="w-3 h-2.5 text-[#8E95A2]" fill="none" stroke="currentColor" strokeWidth="1.2">
                          <line x1="1" y1="2" x2="13" y2="2" />
                          <line x1="1" y1="8" x2="13" y2="8" />
                          <path d="M5 2v6M9 2v6" />
                        </svg>
                        {q?.spreadPoints ?? inst?.spreadPoints ?? 0}
                      </span>
                      {q?.closed && <span className="text-[#F24957] font-semibold">CLOSED</span>}
                    </div>
                  )}
                </div>
              </div>

              {editMode ? (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => moveItem(idx, -1)}
                    disabled={idx === 0}
                    className="p-1.5 rounded bg-[#151A24] text-slate-300 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowUp className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveItem(idx, 1)}
                    disabled={idx === watchlist.length - 1}
                    className="p-1.5 rounded bg-[#151A24] text-slate-300 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowDown className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeItem(sym)}
                    className="p-1.5 rounded bg-[#EF5350]/15 text-[#EF5350] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-3 shrink-0">
                  <div className="text-right min-w-[78px]">
                    <PipettePrice value={q?.bid} digits={digits} direction={dir} />
                    {quoteMode === 'advanced' && (
                      <div className="text-[11px] terminal-mono text-[#8E95A2] mt-0.5">
                        L: {formatSpaceNumber(q?.low, digits)}
                      </div>
                    )}
                  </div>
                  <div className="text-right min-w-[78px]">
                    <PipettePrice value={q?.ask} digits={digits} direction={dir} />
                    {quoteMode === 'advanced' && (
                      <div className="text-[11px] terminal-mono text-[#8E95A2] mt-0.5">
                        H: {formatSpaceNumber(q?.high, digits)}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {watchlist.length === 0 && (
          <div className="py-12 text-center text-sm text-slate-500">
            No symbols in watchlist. Tap + to add instruments.
          </div>
        )}
      </div>

      {/* Tap Bottom Sheet */}
      {selectedSymbol && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-end justify-center"
          onClick={() => setSelectedSymbol(null)}
        >
          <div
            className="w-full max-w-lg bg-[#0B0D12] border-t border-[#1F2636] rounded-t-2xl p-4 pb-7 space-y-1"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 mb-1 border-b border-[#1A1F2B]">
              <div>
                <div className="text-sm font-bold text-white">{selectedSymbol}</div>
                <div className="text-xs text-slate-400">
                  {instMap.get(selectedSymbol)?.description || selectedSymbol}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSymbol(null)}
                className="p-1.5 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {[
              {
                label: 'New Order',
                icon: ShoppingCart,
                action: () => {
                  const s = selectedSymbol;
                  setSelectedSymbol(null);
                  onOpenOrder(s);
                },
              },
              {
                label: 'Chart',
                icon: BarChart2,
                action: () => {
                  const s = selectedSymbol;
                  setSelectedSymbol(null);
                  onOpenChart(s);
                },
              },
              {
                label: 'Properties',
                icon: Info,
                action: () => {
                  setPropsSymbol(selectedSymbol);
                  setSelectedSymbol(null);
                },
              },
              {
                label: 'Depth of Market',
                icon: Layers,
                action: () => {
                  setDomSymbol(selectedSymbol);
                  setSelectedSymbol(null);
                },
              },
              {
                label: quoteMode === 'advanced' ? 'Simple View Mode' : 'Advanced View Mode',
                icon: Check,
                action: () => {
                  onToggleQuoteMode(quoteMode === 'advanced' ? 'simple' : 'advanced');
                  setSelectedSymbol(null);
                },
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.label}
                  type="button"
                  onClick={item.action}
                  className="w-full px-3 py-3 rounded-lg flex items-center gap-3 text-sm text-slate-100 hover:bg-[#141925] transition-colors cursor-pointer"
                >
                  <Icon className="w-4 h-4 text-[#2196F3]" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Add Symbol Modal */}
      {addOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setAddOpen(false)}
        >
          <div
            className="w-full max-w-md max-h-[80vh] bg-[#0B0D12] border border-[#1A1F2B] rounded-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-3.5 border-b border-[#1A1F2B] flex items-center justify-between">
              <span className="text-sm font-semibold">Add Symbol</span>
              <button type="button" onClick={() => setAddOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 border-b border-[#1A1F2B]">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search Volatility, Step, Boom, EURUSD..."
                  className="w-full pl-9 pr-3 py-2 bg-[#080A0F] border border-[#1E2433] rounded-lg text-xs text-white outline-none focus:border-[#2196F3]"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#151A24]">
              {availableToAdd.map((inst) => (
                <button
                  key={inst.symbol}
                  type="button"
                  onClick={() => {
                    onUpdateWatchlist([...watchlist, inst.symbol]);
                  }}
                  className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[#141925] cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white truncate">{inst.symbol}</div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {inst.category} · Min {inst.minVolume} · Step {inst.volumeStep}
                    </div>
                  </div>
                  <Plus className="w-4 h-4 text-[#26A69A] shrink-0" />
                </button>
              ))}
              {availableToAdd.length === 0 && (
                <div className="py-8 text-center text-xs text-slate-500">All matching symbols are already added.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Properties Modal */}
      {propsInst && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setPropsSymbol(null)}>
          <div className="w-full max-w-sm bg-[#0B0D12] border border-[#1A1F2B] rounded-2xl p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[#1A1F2B] pb-2">
              <span className="text-sm font-bold">{propsInst.symbol} Properties</span>
              <button type="button" onClick={() => setPropsSymbol(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1.5 text-xs">
              {[
                ['Description', propsInst.description],
                ['Category', propsInst.category],
                ['Digits', propsInst.digits],
                ['Contract Size', propsInst.contractSize],
                ['Min Volume', propsInst.minVolume],
                ['Max Volume', propsInst.maxVolume],
                ['Volume Step', propsInst.volumeStep],
                ['Spread (pts)', propsInst.spreadPoints],
                ['Trade Mode', propsInst.tradeMode.toUpperCase()],
              ].map(([k, v]) => (
                <div key={String(k)} className="flex items-center justify-between gap-2 py-1 border-b border-[#131823]">
                  <span className="text-slate-400">{k}</span>
                  <span className="terminal-mono text-white font-medium text-right">{v}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Depth of Market Modal */}
      {domInst && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setDomSymbol(null)}>
          <div className="w-full max-w-xs bg-[#0B0D12] border border-[#1A1F2B] rounded-2xl p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[#1A1F2B] pb-2">
              <span className="text-sm font-bold">{domInst.symbol} DOM</span>
              <button type="button" onClick={() => setDomSymbol(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1 terminal-mono text-xs">
              {[3, 2, 1].map((lvl) => {
                const base = domQuote?.ask ?? 0;
                const price = base + lvl * domInst.tickSize * 2;
                return (
                  <div key={`a-${lvl}`} className="flex items-center justify-between px-2 py-1 rounded bg-[#EF5350]/10 text-[#EF5350]">
                    <span>{base > 0 ? price.toFixed(domInst.digits) : '—'}</span>
                    <span>{(domInst.minVolume * lvl * 5).toFixed(2)}</span>
                  </div>
                );
              })}
              <div className="text-center text-[10px] text-slate-500 py-1">
                Spread {domQuote?.spreadPoints ?? domInst.spreadPoints} pts
              </div>
              {[1, 2, 3].map((lvl) => {
                const base = domQuote?.bid ?? 0;
                const price = base - lvl * domInst.tickSize * 2;
                return (
                  <div key={`b-${lvl}`} className="flex items-center justify-between px-2 py-1 rounded bg-[#2196F3]/10 text-[#2196F3]">
                    <span>{base > 0 ? price.toFixed(domInst.digits) : '—'}</span>
                    <span>{(domInst.minVolume * lvl * 5).toFixed(2)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
