import React, { useMemo, useState, useEffect } from 'react';
import { X } from 'lucide-react';
import type { TerminalAccount, TerminalInstrument, TerminalQuote } from '../types';
import { calculateRequiredMargin, type Mt5OrderType } from '../utils/mt5Math';

interface Props {
  open: boolean;
  initialSymbol: string;
  account: TerminalAccount | null;
  instruments: TerminalInstrument[];
  quotes: Record<string, TerminalQuote>;
  defaultLot: number;
  onClose: () => void;
  onSubmit: (payload: {
    symbol: string;
    side: 'buy' | 'sell';
    type: Mt5OrderType;
    volume: number;
    price?: number | null;
    limitPrice?: number | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
    deviation?: number;
    comment?: string;
  }) => Promise<void>;
}

const ORDER_TYPES: Array<{ value: Mt5OrderType; label: string }> = [
  { value: 'market', label: 'Market Execution' },
  { value: 'buy_limit', label: 'Buy Limit' },
  { value: 'sell_limit', label: 'Sell Limit' },
  { value: 'buy_stop', label: 'Buy Stop' },
  { value: 'sell_stop', label: 'Sell Stop' },
  { value: 'buy_stop_limit', label: 'Buy Stop Limit' },
  { value: 'sell_stop_limit', label: 'Sell Stop Limit' },
];

export const NewOrderModal: React.FC<Props> = ({
  open,
  initialSymbol,
  account,
  instruments,
  quotes,
  defaultLot,
  onClose,
  onSubmit,
}) => {
  const [symbol, setSymbol] = useState(initialSymbol);
  const [orderType, setOrderType] = useState<Mt5OrderType>('market');
  const [volume, setVolume] = useState(String(defaultLot));
  const [price, setPrice] = useState('');
  const [limitPrice, setLimitPrice] = useState('');
  const [sl, setSl] = useState('');
  const [tp, setTp] = useState('');
  const [deviation, setDeviation] = useState('20');
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSymbol(initialSymbol);
      setOrderType('market');
      setError(null);
      setSl('');
      setTp('');
      setComment('');
      const instMatch = instruments.find((i) => i.symbol === initialSymbol);
      const minV = instMatch?.minVolume ?? 0.01;
      setVolume(String(Math.max(minV, defaultLot)));
    }
  }, [open, initialSymbol, instruments, defaultLot]);

  const inst = useMemo(() => instruments.find((i) => i.symbol === symbol), [instruments, symbol]);
  const quote = quotes[symbol];
  const digits = quote?.digits ?? inst?.digits ?? 2;
  const step = inst?.volumeStep ?? 0.01;
  const minVol = inst?.minVolume ?? 0.01;

  useEffect(() => {
    if (open && orderType !== 'market' && quote && !price) {
      const off = (inst?.tickSize || 0.01) * 50;
      const suggested = orderType.startsWith('buy') ? quote.ask - off : quote.bid + off;
      setPrice(suggested.toFixed(digits));
      if (orderType.includes('stop_limit')) {
        setLimitPrice((suggested + (orderType.startsWith('buy') ? -off * 0.5 : off * 0.5)).toFixed(digits));
      }
    }
  }, [open, orderType, quote, inst, digits, price]);

  if (!open) return null;

  const estMargin =
    inst && quote
      ? calculateRequiredMargin({
          spec: inst,
          volume: Number(volume) || 0,
          price: quote.ask,
          leverage: account?.leverage || 1000,
          accountCurrency: account?.currency || 'USD',
        })
      : 0;

  const submitSide = async (side: 'buy' | 'sell') => {
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit({
        symbol,
        side,
        type: orderType,
        volume: Number(volume),
        price: orderType === 'market' ? null : Number(price),
        limitPrice: orderType.includes('stop_limit') ? Number(limitPrice) : null,
        stopLoss: sl ? Number(sl) : null,
        takeProfit: tp ? Number(tp) : null,
        deviation: Number(deviation) || 20,
        comment,
      });
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Order rejected');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-3" onClick={onClose}>
      <div
        className="w-full max-w-md bg-[#0B0D12] border border-[#1A1F2B] rounded-2xl overflow-hidden flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[#1A1F2B] flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-white">New Order</h2>
            <p className="text-[11px] text-slate-400">
              {symbol} · {inst?.description || ''}
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 text-slate-400 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-3.5">
          {/* Symbol & Order Type */}
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-[10px] uppercase tracking-wider text-slate-400">Symbol</label>
              <select
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                className="w-full mt-1 px-2.5 py-2 rounded-lg bg-[#080A0F] border border-[#1E2433] text-xs text-white outline-none"
              >
                {instruments.map((i) => (
                  <option key={i.symbol} value={i.symbol} className="bg-[#0B0D12]">
                    {i.symbol}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[10px] uppercase tracking-wider text-slate-400">Execution Type</label>
              <select
                value={orderType}
                onChange={(e) => setOrderType(e.target.value as Mt5OrderType)}
                className="w-full mt-1 px-2.5 py-2 rounded-lg bg-[#080A0F] border border-[#1E2433] text-xs text-white outline-none"
              >
                {ORDER_TYPES.map((t) => (
                  <option key={t.value} value={t.value} className="bg-[#0B0D12]">
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Live Bid/Ask Banner */}
          <div className="grid grid-cols-2 gap-2 p-2.5 rounded-xl bg-[#080A0F] border border-[#1A1F2B] text-center">
            <div>
              <div className="text-[10px] uppercase text-[#EF5350] font-semibold">Bid (Sell)</div>
              <div className="text-lg font-bold terminal-mono text-[#EF5350]">
                {quote ? quote.bid.toFixed(digits) : '—'}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[#2196F3] font-semibold">Ask (Buy)</div>
              <div className="text-lg font-bold terminal-mono text-[#2196F3]">
                {quote ? quote.ask.toFixed(digits) : '—'}
              </div>
            </div>
          </div>

          {/* Volume stepper */}
          <div>
            <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1">
              <span className="uppercase tracking-wider">Volume (lots)</span>
              <span className="terminal-mono">Min {minVol} · Step {step}</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setVolume(String(Math.max(minVol, Number(((Number(volume) || minVol) - step * 10).toFixed(6)))))}
                className="px-2.5 py-2 rounded bg-[#141925] text-xs terminal-mono text-slate-300 cursor-pointer"
              >
                -{step * 10}
              </button>
              <button
                type="button"
                onClick={() => setVolume(String(Math.max(minVol, Number(((Number(volume) || minVol) - step).toFixed(6)))))}
                className="px-2.5 py-2 rounded bg-[#141925] text-xs terminal-mono text-slate-300 cursor-pointer"
              >
                -{step}
              </button>
              <input
                type="number"
                step={step}
                min={minVol}
                value={volume}
                onChange={(e) => setVolume(e.target.value)}
                className="flex-1 px-2 py-2 rounded bg-[#080A0F] border border-[#1E2433] text-center text-sm font-bold terminal-mono text-white outline-none"
              />
              <button
                type="button"
                onClick={() => setVolume(String(Number(((Number(volume) || minVol) + step).toFixed(6))))}
                className="px-2.5 py-2 rounded bg-[#141925] text-xs terminal-mono text-slate-300 cursor-pointer"
              >
                +{step}
              </button>
              <button
                type="button"
                onClick={() => setVolume(String(Number(((Number(volume) || minVol) + step * 10).toFixed(6))))}
                className="px-2.5 py-2 rounded bg-[#141925] text-xs terminal-mono text-slate-300 cursor-pointer"
              >
                +{step * 10}
              </button>
            </div>
          </div>

          {orderType !== 'market' && (
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-[10px] uppercase tracking-wider text-slate-400">
                  {orderType.includes('stop_limit') ? 'Stop Price' : 'Trigger Price'}
                </label>
                <input
                  type="number"
                  step="any"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  className="w-full mt-1 px-3 py-2 rounded-lg bg-[#080A0F] border border-[#1E2433] text-sm terminal-mono text-white outline-none"
                />
              </div>
              {orderType.includes('stop_limit') && (
                <div>
                  <label className="text-[10px] uppercase tracking-wider text-[#FFA726]">Stop Limit Price</label>
                  <input
                    type="number"
                    step="any"
                    value={limitPrice}
                    onChange={(e) => setLimitPrice(e.target.value)}
                    className="w-full mt-1 px-3 py-2 rounded-lg bg-[#080A0F] border border-[#FFA726]/40 text-sm terminal-mono text-white outline-none"
                  />
                </div>
              )}
            </div>
          )}

          {/* SL / TP */}
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-[10px] uppercase tracking-wider text-[#EF5350]">Stop Loss</label>
              <input
                type="number"
                step="any"
                value={sl}
                onChange={(e) => setSl(e.target.value)}
                placeholder="Optional"
                className="w-full mt-1 px-3 py-2 rounded-lg bg-[#080A0F] border border-[#EF5350]/40 text-sm terminal-mono text-white outline-none"
              />
            </div>
            <div>
              <label className="text-[10px] uppercase tracking-wider text-[#26A69A]">Take Profit</label>
              <input
                type="number"
                step="any"
                value={tp}
                onChange={(e) => setTp(e.target.value)}
                placeholder="Optional"
                className="w-full mt-1 px-3 py-2 rounded-lg bg-[#080A0F] border border-[#26A69A]/40 text-sm terminal-mono text-white outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-[10px] uppercase tracking-wider text-slate-400">Deviation (pts)</label>
              <input
                type="number"
                value={deviation}
                onChange={(e) => setDeviation(e.target.value)}
                className="w-full mt-1 px-3 py-2 rounded-lg bg-[#080A0F] border border-[#1E2433] text-xs terminal-mono text-white outline-none"
              />
            </div>
            <div>
              <label className="text-[10px] uppercase tracking-wider text-slate-400">Comment</label>
              <input
                type="text"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Optional"
                className="w-full mt-1 px-3 py-2 rounded-lg bg-[#080A0F] border border-[#1E2433] text-xs text-white outline-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-between text-xs px-1">
            <span className="text-slate-400">Est. Margin</span>
            <span className="terminal-mono font-semibold text-white">
              {estMargin.toFixed(2)} {account?.currency || 'USD'}
            </span>
          </div>

          {error && (
            <div className="px-3 py-2 rounded-lg bg-[#EF5350]/15 border border-[#EF5350]/40 text-xs text-[#FF8A80]">
              {error}
            </div>
          )}

          {orderType === 'market' ? (
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitSide('sell')}
                className="py-3 rounded-lg bg-[#EF5350] hover:bg-[#E53935] text-white text-xs font-bold uppercase tracking-wider disabled:opacity-60 cursor-pointer"
              >
                Sell by Market
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitSide('buy')}
                className="py-3 rounded-lg bg-[#2196F3] hover:bg-[#1E88E5] text-white text-xs font-bold uppercase tracking-wider disabled:opacity-60 cursor-pointer"
              >
                Buy by Market
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={submitting}
              onClick={() => submitSide(orderType.startsWith('sell') ? 'sell' : 'buy')}
              className="w-full py-3 rounded-lg bg-[#2196F3] hover:bg-[#1E88E5] text-white text-xs font-bold uppercase tracking-wider disabled:opacity-60 cursor-pointer"
            >
              Place Order
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
