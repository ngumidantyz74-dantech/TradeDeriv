import React, { useMemo, useState, useRef, useEffect } from 'react';
import {
  Menu,
  Plus,
  Pencil,
  Search,
  Trash2,
  Check,
  X,
  ArrowLeft,
  Home,
  Folder,
  GripHorizontal,
} from 'lucide-react';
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

function isVolatilitySymbol(symbol: string): boolean {
  return /^Volatility\s/i.test(String(symbol || '').trim());
}

function getSymbolBadge(symbol: string): { letter: string; bg: string; fg: string } {
  if (/10|25\sIndex|50\sIndex/.test(symbol) && !symbol.includes('(1s)')) {
    return { letter: 'V', bg: '#2E6A66', fg: '#FFFFFF' };
  }
  if (symbol.includes('(1s)')) {
    return { letter: 'V', bg: '#5E406B', fg: '#FFFFFF' };
  }
  return { letter: 'V', bg: '#3B5875', fg: '#FFFFFF' };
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
  const colorClass = direction === 'down' ? 'text-[#F24957]' : 'text-[#2997FF]';
  return (
    <span className={`terminal-mono inline-flex items-baseline leading-none ${colorClass}`}>
      <span className="text-[14.5px] font-medium">{prefix}</span>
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
  const [selectedForDelete, setSelectedForDelete] = useState<Set<string>>(new Set());
  const [addOpen, setAddOpen] = useState(false);
  const [addFolder, setAddFolder] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [propsSymbol, setPropsSymbol] = useState<string | null>(null);
  const [statsSymbol, setStatsSymbol] = useState<string | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const prevBidsRef = useRef<Record<string, number>>({});
  const [dirs, setDirs] = useState<Record<string, 'up' | 'down' | 'flat'>>({});

  // Strictly enforce Volatility indices only across Quotes
  const volInstruments = useMemo(
    () => instruments.filter((i) => isVolatilitySymbol(i.symbol)),
    [instruments]
  );
  const volWatchlist = useMemo(
    () => watchlist.filter((s) => isVolatilitySymbol(s)),
    [watchlist]
  );

  useEffect(() => {
    const nextDirs: Record<string, 'up' | 'down' | 'flat'> = {};
    let changed = false;
    for (const sym of volWatchlist) {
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
  }, [quotes, volWatchlist]);

  const instMap = useMemo(() => {
    const m = new Map<string, TerminalInstrument>();
    for (const i of volInstruments) m.set(i.symbol, i);
    return m;
  }, [volInstruments]);

  const folders = useMemo(() => {
    const standard = volInstruments.filter((i) => !i.symbol.includes('(1s)'));
    const oneSec = volInstruments.filter((i) => i.symbol.includes('(1s)'));
    return [
      { key: 'Volatility Indices', label: 'Volatility Indices', count: standard.length, items: standard },
      { key: 'Volatility (1s) Indices', label: 'Volatility (1s) Indices', count: oneSec.length, items: oneSec },
    ].filter((f) => f.count > 0);
  }, [volInstruments]);

  const availableToAdd = useMemo(() => {
    const q = search.trim().toLowerCase();
    const inList = new Set(volWatchlist);
    let source = volInstruments;
    if (addFolder === 'Volatility Indices') {
      source = volInstruments.filter((i) => !i.symbol.includes('(1s)'));
    } else if (addFolder === 'Volatility (1s) Indices') {
      source = volInstruments.filter((i) => i.symbol.includes('(1s)'));
    }
    return source.filter((i) => {
      if (inList.has(i.symbol)) return false;
      if (!q) return true;
      return (
        i.symbol.toLowerCase().includes(q) ||
        i.description.toLowerCase().includes(q)
      );
    });
  }, [volInstruments, volWatchlist, search, addFolder]);

  const toggleSelectDelete = (sym: string) => {
    setSelectedForDelete((prev) => {
      const next = new Set(prev);
      if (next.has(sym)) next.delete(sym);
      else next.add(sym);
      return next;
    });
  };

  const handleBulkDelete = () => {
    if (selectedForDelete.size === 0) return;
    onUpdateWatchlist(volWatchlist.filter((s) => !selectedForDelete.has(s)));
    setSelectedForDelete(new Set());
  };

  const moveItem = (from: number, to: number) => {
    if (from === to || to < 0 || to >= volWatchlist.length) return;
    const copy = [...volWatchlist];
    const [item] = copy.splice(from, 1);
    copy.splice(to, 0, item);
    onUpdateWatchlist(copy);
  };

  const propsInst = propsSymbol ? instMap.get(propsSymbol) : null;
  const statsInst = statsSymbol ? instMap.get(statsSymbol) : null;
  const statsQuote = statsSymbol ? quotes[statsSymbol] : null;
  const sheetQuote = selectedSymbol ? quotes[selectedSymbol] : null;
  const sheetInst = selectedSymbol ? instMap.get(selectedSymbol) : null;

  // Full-screen Add Symbol browser matching Screenshot 223111 (Volatility folders only)
  if (addOpen) {
    const showFolders = !search.trim() && !addFolder;
    return (
      <div className="h-full bg-[#000000] text-white flex flex-col">
        <header className="h-14 bg-[#000000] px-2 flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (addFolder) setAddFolder(null);
              else {
                setSearch('');
                setAddOpen(false);
              }
            }}
            className="p-2 text-white hover:text-slate-200 cursor-pointer"
            aria-label="Back"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <h1 className="text-[19px] font-semibold tracking-tight text-white">Add symbol</h1>
        </header>

        <div className="px-3 pb-2 shrink-0">
          <div className="relative">
            <Search className="w-4 h-4 text-[#8E95A2] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Find symbols"
              className="w-full pl-10 pr-4 py-2.5 bg-[#15171C] rounded-full text-[14px] text-white placeholder:text-[#8E95A2] outline-none"
            />
          </div>
        </div>

        {/* Breadcrumb */}
        <div className="px-4 py-2 flex items-center gap-2 text-[13px] text-[#9BA3B0] border-b border-[#161922] shrink-0">
          <button
            type="button"
            onClick={() => {
              setAddFolder(null);
              setSearch('');
            }}
            className="flex items-center gap-1 hover:text-white cursor-pointer"
          >
            <Home className="w-4 h-4" />
          </button>
          {addFolder && (
            <>
              <span>/</span>
              <span className="text-white font-medium">{addFolder}</span>
            </>
          )}
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#14171E]">
          {showFolders
            ? folders.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setAddFolder(f.key)}
                  className="w-full px-4 py-3.5 flex items-center justify-between text-left hover:bg-[#0D1017] cursor-pointer"
                >
                  <div className="flex items-center gap-3.5">
                    <Folder className="w-6 h-6 text-[#9BA3B0]" fill="currentColor" fillOpacity={0.18} />
                    <div>
                      <div className="text-[15px] font-medium text-white">{f.label}</div>
                      <div className="text-[12px] text-[#8E95A2]">{f.count} instruments</div>
                    </div>
                  </div>
                </button>
              ))
            : availableToAdd.map((inst) => (
                <button
                  key={inst.symbol}
                  type="button"
                  onClick={() => onUpdateWatchlist([...volWatchlist, inst.symbol])}
                  className="w-full px-4 py-3.5 flex items-center justify-between text-left hover:bg-[#0D1017] cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold text-white truncate">{inst.symbol}</div>
                    <div className="text-[12px] text-[#8E95A2] truncate">{inst.description}</div>
                  </div>
                  <Plus className="w-5 h-5 text-[#2997FF] shrink-0" />
                </button>
              ))}
          {!showFolders && availableToAdd.length === 0 && (
            <div className="py-12 text-center text-[13px] text-[#8E95A2]">
              All matching Volatility indices are already in Quotes.
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="h-full bg-[#000000] text-white flex flex-col">
      {/* Header — normal vs Edit mode matching 223104 / 223121 */}
      {editMode ? (
        <header className="h-14 bg-[#000000] px-2 flex items-center justify-between shrink-0 border-b border-[#161922]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setEditMode(false);
                setSelectedForDelete(new Set());
              }}
              className="p-2 text-white hover:text-slate-200 cursor-pointer"
              aria-label="Back from edit"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <h1 className="text-[18px] font-semibold text-white">Selected symbols</h1>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleBulkDelete}
              disabled={selectedForDelete.size === 0}
              className="p-2 text-white disabled:opacity-35 hover:text-[#F24957] cursor-pointer"
              title="Delete selected"
            >
              <Trash2 className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (selectedForDelete.size === volWatchlist.length) {
                  setSelectedForDelete(new Set());
                } else {
                  setSelectedForDelete(new Set(volWatchlist));
                }
              }}
              className="px-2 py-1 text-[12px] font-semibold text-[#9BA3B0] hover:text-white cursor-pointer"
            >
              All
            </button>
            <button
              type="button"
              onClick={() => {
                setEditMode(false);
                setSelectedForDelete(new Set());
              }}
              className="p-2 text-[#2997FF] cursor-pointer"
              title="Done"
            >
              <Check className="w-5 h-5" />
            </button>
          </div>
        </header>
      ) : (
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
              onClick={() => {
                setAddFolder(null);
                setSearch('');
                setAddOpen(true);
              }}
              className="p-2 text-white hover:text-slate-200 cursor-pointer"
              title="Add symbol"
            >
              <Plus className="w-6 h-6" strokeWidth={1.8} />
            </button>
            <button
              type="button"
              onClick={() => setEditMode(true)}
              className="p-2 text-white hover:text-slate-200 cursor-pointer"
              title="Edit quotes"
            >
              <Pencil className="w-5 h-5" strokeWidth={1.8} />
            </button>
          </div>
        </header>
      )}

      <div className="flex-1 overflow-y-auto">
        {volWatchlist.map((sym, idx) => {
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
          const checked = selectedForDelete.has(sym);

          return (
            <div
              key={sym}
              draggable={editMode}
              onDragStart={() => setDragIdx(idx)}
              onDragOver={(e) => {
                if (editMode) e.preventDefault();
              }}
              onDrop={() => {
                if (editMode && dragIdx !== null) {
                  moveItem(dragIdx, idx);
                  setDragIdx(null);
                }
              }}
              onClick={() => {
                if (editMode) toggleSelectDelete(sym);
                else setSelectedSymbol(sym);
              }}
              className={`px-3 py-[9px] flex items-center justify-between gap-2 transition-colors ${
                editMode ? 'border-b border-[#14171E] cursor-pointer' : 'hover:bg-[#0D1017] cursor-pointer'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                {editMode ? (
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSelectDelete(sym)}
                    onClick={(e) => e.stopPropagation()}
                    className="w-[18px] h-[18px] accent-[#2997FF] rounded-sm shrink-0"
                  />
                ) : (
                  <div
                    className="w-[38px] h-[38px] rounded-full flex items-center justify-center text-[15px] font-bold shrink-0"
                    style={{ backgroundColor: badge.bg, color: badge.fg }}
                  >
                    {badge.letter}
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  {!editMode && quoteMode === 'advanced' && (
                    <div className="flex items-center gap-1.5 text-[11px] terminal-mono leading-tight mb-0.5">
                      <span className={deltaPositive ? 'text-[#2997FF]' : 'text-[#F24957]'}>
                        {q ? `${q.changePct.toFixed(2)}%` : '0.00%'}
                      </span>
                      <span className="text-[#8E95A2]">
                        {pointDiff >= 0 ? `+${pointDiff}` : String(pointDiff)}
                      </span>
                    </div>
                  )}
                  <div className="text-[15.5px] font-bold text-white truncate leading-tight">
                    {sym}
                  </div>
                  {!editMode && quoteMode === 'advanced' && (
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
                    </div>
                  )}
                </div>
              </div>

              {editMode ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    moveItem(idx, idx > 0 ? idx - 1 : 0);
                  }}
                  className="p-2 text-[#8E95A2] hover:text-white cursor-grab shrink-0"
                  aria-label="Reorder symbol"
                >
                  <GripHorizontal className="w-5 h-5" />
                </button>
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

        {volWatchlist.length === 0 && (
          <div className="py-12 text-center text-sm text-[#8E95A2]">
            No Volatility indices in watchlist. Tap + to add.
          </div>
        )}
      </div>

      {/* Action Sheet matching Screenshot 223740 */}
      {selectedSymbol && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-end justify-center"
          onClick={() => setSelectedSymbol(null)}
        >
          <div
            className="w-full max-w-lg bg-[#1A1C22] rounded-t-2xl px-4 pt-3 pb-7"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-[#3A3E48] mx-auto mb-3" />
            <div className="pb-3 mb-1 border-b border-[#282B33] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[15.5px] font-bold text-white truncate">{selectedSymbol}</div>
                <div className="text-[12px] text-[#9BA3B0] truncate">
                  {sheetInst?.description || selectedSymbol}
                </div>
              </div>
              {sheetQuote && (
                <div className="text-right terminal-mono text-[12px] shrink-0">
                  <div className="text-[#2997FF] font-semibold">
                    {sheetQuote.bid.toFixed(sheetQuote.digits)} / {sheetQuote.ask.toFixed(sheetQuote.digits)}
                  </div>
                  <div className="text-[11px] text-[#8E95A2]">Spread {sheetQuote.spreadPoints}</div>
                </div>
              )}
            </div>
            {[
              {
                label: 'New Order',
                action: () => {
                  const s = selectedSymbol;
                  setSelectedSymbol(null);
                  onOpenOrder(s);
                },
              },
              {
                label: 'Chart',
                action: () => {
                  const s = selectedSymbol;
                  setSelectedSymbol(null);
                  onOpenChart(s);
                },
              },
              {
                label: 'Overview',
                action: () => {
                  setStatsSymbol(selectedSymbol);
                  setSelectedSymbol(null);
                },
              },
              {
                label: 'Market Statistics',
                action: () => {
                  setStatsSymbol(selectedSymbol);
                  setSelectedSymbol(null);
                },
              },
              {
                label: 'Properties',
                action: () => {
                  setPropsSymbol(selectedSymbol);
                  setSelectedSymbol(null);
                },
              },
              {
                label: quoteMode === 'advanced' ? 'Simple View Mode' : 'Advanced View Mode',
                action: () => {
                  onToggleQuoteMode(quoteMode === 'advanced' ? 'simple' : 'advanced');
                  setSelectedSymbol(null);
                },
              },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={item.action}
                className="w-full px-1 py-3.5 text-left text-[15px] text-white hover:bg-white/[0.05] rounded-lg transition-colors cursor-pointer"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Properties Modal */}
      {propsInst && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setPropsSymbol(null)}>
          <div className="w-full max-w-sm bg-[#1A1C22] border border-[#2A2D36] rounded-2xl p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[#2A2D36] pb-2.5">
              <span className="text-[15px] font-bold text-white">{propsInst.symbol} Properties</span>
              <button type="button" onClick={() => setPropsSymbol(null)} className="text-[#9BA3B0] hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1.5 text-[13px]">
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
                <div key={String(k)} className="flex items-center justify-between gap-2 py-1 border-b border-[#23262F] last:border-0">
                  <span className="text-[#9BA3B0]">{k}</span>
                  <span className="terminal-mono text-white font-medium text-right">{v}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Market Statistics / Overview Modal */}
      {statsInst && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setStatsSymbol(null)}>
          <div className="w-full max-w-sm bg-[#1A1C22] border border-[#2A2D36] rounded-2xl p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[#2A2D36] pb-2.5">
              <span className="text-[15px] font-bold text-white">{statsInst.symbol} Statistics</span>
              <button type="button" onClick={() => setStatsSymbol(null)} className="text-[#9BA3B0] hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1.5 text-[13px]">
              {[
                ['Bid', statsQuote ? statsQuote.bid.toFixed(statsInst.digits) : '—'],
                ['Ask', statsQuote ? statsQuote.ask.toFixed(statsInst.digits) : '—'],
                ['Daily Low', statsQuote ? statsQuote.low.toFixed(statsInst.digits) : '—'],
                ['Daily High', statsQuote ? statsQuote.high.toFixed(statsInst.digits) : '—'],
                ['Change (%)', statsQuote ? `${statsQuote.changePct.toFixed(2)}%` : '—'],
                ['Spread (pts)', statsQuote?.spreadPoints ?? statsInst.spreadPoints],
              ].map(([k, v]) => (
                <div key={String(k)} className="flex items-center justify-between gap-2 py-1 border-b border-[#23262F] last:border-0">
                  <span className="text-[#9BA3B0]">{k}</span>
                  <span className="terminal-mono text-white font-medium text-right">{v}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
