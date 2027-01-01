import React, { useMemo, useState, useEffect } from 'react';
import { X, Minus, Plus } from 'lucide-react';
import type { Mt5Account, Mt5Instrument, Mt5OrderType, Mt5Quote } from './mt5-types';
import { formatMoney, splitMt5Price } from './mt5-utils';

interface Mt5OrderDrawerProps {
  open: boolean;
  onClose: () => void;
  account: Mt5Account;
  instruments: Mt5Instrument[];
  initialSymbol: string;
  quotes: Record<string, Mt5Quote>;
  onSubmitOrder: (payload: {
    symbol: string;
    orderType: Mt5OrderType;
    side: 'BUY' | 'SELL';
    volume: number;
    triggerPrice?: number;
    limitPrice?: number;
    sl?: number | null;
    tp?: number | null;
    comment?: string;
  }) => Promise<void>;
}

const ORDER_TYPES: Array<{ value: Mt5OrderType; label: string; fixedSide?: 'BUY' | 'SELL' }> = [
  { value: 'MARKET', label: 'Market Execution' },
  { value: 'BUY_LIMIT', label: 'Buy Limit', fixedSide: 'BUY' },
  { value: 'SELL_LIMIT', label: 'Sell Limit', fixedSide: 'SELL' },
  { value: 'BUY_STOP', label: 'Buy Stop', fixedSide: 'BUY' },
  { value: 'SELL_STOP', label: 'Sell Stop', fixedSide: 'SELL' },
  { value: 'BUY_STOP_LIMIT', label: 'Buy Stop Limit', fixedSide: 'BUY' },
  { value: 'SELL_STOP_LIMIT', label: 'Sell Stop Limit', fixedSide: 'SELL' },
];

export const Mt5OrderDrawer: React.FC<Mt5OrderDrawerProps> = ({
  open,
  onClose,
  account,
  instruments,
  initialSymbol,
  quotes,
  onSubmitOrder,
}) => {
  const [symbol, setSymbol] = useState(initialSymbol);
  const [orderType, setOrderType] = useState<Mt5OrderType>('MARKET');
  const [volume, setVolume] = useState<string>('0.10');
  const [price, setPrice] = useState<string>('');
  const [limitPrice, setLimitPrice] = useState<string>('');
  const [sl, setSl] = useState<string>('');
  const [tp, setTp] = useState<string>('');
  const [comment, setComment] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSymbol(initialSymbol);
      setOrderType('MARKET');
      setError(null);
      setSl('');
      setTp('');
      setComment('');
      const q = quotes[initialSymbol];
      if (q) {
        setPrice(String(q.ask));
        setLimitPrice(String(q.ask));
      } else {
        setPrice('');
        setLimitPrice('');
      }
    }
  }, [open, initialSymbol]);

  const spec = useMemo(
    () => instruments.find((i) => i.symbol === symbol) || instruments[0],
    [instruments, symbol]
  );
  const q = quotes[symbol];
  const digits = spec?.digits ?? 2;
  const step = spec?.volumeStep ?? 0.01;
  const minVol = spec?.minVolume ?? 0.01;
  const maxVol = spec?.maxVolume ?? 100;

  useEffect(() => {
    if (orderType !== 'MARKET' && q && !price) {
      setPrice(q.ask.toFixed(digits));
      setLimitPrice(q.ask.toFixed(digits));
    }
  }, [orderType, q, digits, price]);

  if (!open) return null;

  const orderMeta = ORDER_TYPES.find((o) => o.value === orderType)!;
  const bidParts = splitMt5Price(q?.bid, digits);
  const askParts = splitMt5Price(q?.ask, digits);

  const bumpVolume = (delta: number) => {
    const cur = Number(volume) || minVol;
    const next = Math.min(maxVol, Math.max(minVol, cur + delta));
    setVolume(next.toFixed(2));
  };

  const handlePlace = async (side: 'BUY' | 'SELL') => {
    setError(null);
    const volNum = Number(volume);
    if (!Number.isFinite(volNum) || volNum < minVol || volNum > maxVol) {
      setError(`Volume must be between ${minVol} and ${maxVol}.`);
      return;
    }
    const triggerNum = orderType === 'MARKET' ? undefined : Number(price);
    if (orderType !== 'MARKET' && (!triggerNum || !Number.isFinite(triggerNum) || triggerNum <= 0)) {
      setError('Enter a valid trigger price for pending order.');
      return;
    }
    const stopLimitNum =
      orderType === 'BUY_STOP_LIMIT' || orderType === 'SELL_STOP_LIMIT' ? Number(limitPrice) : undefined;
    if (
      (orderType === 'BUY_STOP_LIMIT' || orderType === 'SELL_STOP_LIMIT') &&
      (!stopLimitNum || !Number.isFinite(stopLimitNum) || stopLimitNum <= 0)
    ) {
      setError('Enter a valid stop limit price.');
      return;
    }

    setBusy(true);
    try {
      await onSubmitOrder({
        symbol,
        orderType,
        side,
        volume: volNum,
        triggerPrice: triggerNum,
        limitPrice: stopLimitNum,
        sl: sl.trim() ? Number(sl) : null,
        tp: tp.trim() ? Number(tp) : null,
        comment: comment.trim() || undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Order rejected by server.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-end md:items-center justify-center p-0 md:p-4" onClick={onClose}>
      <div
        className="w-full md:max-w-md bg-[#131722] border-t md:border border-[#242C38] md:rounded-lg text-[#E6E9EF] max-h-[92vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[#1E242E] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-white truncate">
              {spec?.displayName || symbol}
            </h3>
            <p className="text-[11px] text-[#7F8A9C] tabular-nums">
              {account.mt5Server} · Free margin {formatMoney(account.availableMargin)} {account.currency}
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-[#7F8A9C] hover:text-white cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {error && (
            <div className="px-3 py-2 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#FCA5A5]">
              {error}
            </div>
          )}

          {/* Symbol & Order Type */}
          <div className="grid grid-cols-1 gap-3">
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#7F8A9C] mb-1">
                Symbol
              </label>
              <select
                value={symbol}
                onChange={(e) => {
                  const next = e.target.value;
                  setSymbol(next);
                  const nq = quotes[next];
                  if (nq) {
                    setPrice(String(nq.ask));
                    setLimitPrice(String(nq.ask));
                  }
                }}
                className="w-full px-3 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-xs font-semibold text-white outline-none focus:border-[#2962FF]"
              >
                {instruments.map((inst) => (
                  <option key={inst.symbol} value={inst.symbol} className="bg-[#0B0E11]">
                    {inst.displayName} ({inst.symbol})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#7F8A9C] mb-1">
                Order Type
              </label>
              <select
                value={orderType}
                onChange={(e) => setOrderType(e.target.value as Mt5OrderType)}
                className="w-full px-3 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-xs font-semibold text-white outline-none focus:border-[#2962FF]"
              >
                {ORDER_TYPES.map((t) => (
                  <option key={t.value} value={t.value} className="bg-[#0B0E11]">
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Volume Stepper */}
          <div>
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#7F8A9C] mb-1">
              <span>Volume (lots)</span>
              <span className="tabular-nums">
                {minVol}–{maxVol}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => bumpVolume(-Math.max(0.1, step))}
                className="px-2.5 py-2 rounded bg-[#1B2230] hover:bg-[#242E42] text-[11px] font-bold text-[#CBD5E1] cursor-pointer"
              >
                -0.1
              </button>
              <button
                type="button"
                onClick={() => bumpVolume(-step)}
                className="p-2 rounded bg-[#1B2230] hover:bg-[#242E42] text-[#CBD5E1] cursor-pointer"
                aria-label="Decrease volume"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <input
                type="number"
                step="any"
                min={minVol}
                max={maxVol}
                value={volume}
                onChange={(e) => setVolume(e.target.value)}
                className="flex-1 px-2 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-center text-sm font-bold text-white tabular-nums outline-none focus:border-[#2962FF]"
              />
              <button
                type="button"
                onClick={() => bumpVolume(step)}
                className="p-2 rounded bg-[#1B2230] hover:bg-[#242E42] text-[#CBD5E1] cursor-pointer"
                aria-label="Increase volume"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => bumpVolume(Math.max(0.1, step))}
                className="px-2.5 py-2 rounded bg-[#1B2230] hover:bg-[#242E42] text-[11px] font-bold text-[#CBD5E1] cursor-pointer"
              >
                +0.1
              </button>
            </div>
          </div>

          {/* Pending Price / Stop Limit Price */}
          {orderType !== 'MARKET' && (
            <div className={orderType === 'BUY_STOP_LIMIT' || orderType === 'SELL_STOP_LIMIT' ? 'grid grid-cols-2 gap-3' : ''}>
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#7F8A9C] mb-1">
                  Price
                </label>
                <input
                  type="number"
                  step="any"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-sm text-white tabular-nums outline-none focus:border-[#2962FF]"
                />
              </div>
              {(orderType === 'BUY_STOP_LIMIT' || orderType === 'SELL_STOP_LIMIT') && (
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#7F8A9C] mb-1">
                    Stop Limit Price
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={limitPrice}
                    onChange={(e) => setLimitPrice(e.target.value)}
                    className="w-full px-3 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-sm text-white tabular-nums outline-none focus:border-[#2962FF]"
                  />
                </div>
              )}
            </div>
          )}

          {/* SL / TP */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#EF4444] mb-1">
                Stop Loss (SL)
              </label>
              <input
                type="number"
                step="any"
                value={sl}
                onChange={(e) => setSl(e.target.value)}
                placeholder="Not set"
                className="w-full px-3 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-sm text-white tabular-nums outline-none focus:border-[#EF4444]"
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#10B981] mb-1">
                Take Profit (TP)
              </label>
              <input
                type="number"
                step="any"
                value={tp}
                onChange={(e) => setTp(e.target.value)}
                placeholder="Not set"
                className="w-full px-3 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-sm text-white tabular-nums outline-none focus:border-[#10B981]"
              />
            </div>
          </div>

          {/* Live Bid / Ask Readout */}
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div className="text-center">
              <p className="text-[10px] uppercase tracking-wider text-[#EF4444] font-semibold">Bid</p>
              <p className="tabular-nums text-white font-bold">
                <span className="text-sm opacity-80">{bidParts.prefix}</span>
                <span className="text-xl">{bidParts.highlight}</span>
                {bidParts.fractional && <sup className="text-xs -top-1.5 ml-0.5">{bidParts.fractional}</sup>}
              </p>
            </div>
            <div className="text-center">
              <p className="text-[10px] uppercase tracking-wider text-[#2962FF] font-semibold">Ask</p>
              <p className="tabular-nums text-white font-bold">
                <span className="text-sm opacity-80">{askParts.prefix}</span>
                <span className="text-xl">{askParts.highlight}</span>
                {askParts.fractional && <sup className="text-xs -top-1.5 ml-0.5">{askParts.fractional}</sup>}
              </p>
            </div>
          </div>

          <div>
            <input
              type="text"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Optional order comment"
              maxLength={120}
              className="w-full px-3 py-1.5 rounded bg-[#0B0E11] border border-[#242C38] text-xs text-white placeholder-[#596475] outline-none focus:border-[#2962FF]"
            />
          </div>

          {orderType === 'MARKET' ? (
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePlace('SELL')}
                className="py-3 rounded bg-[#EF4444] hover:bg-[#DC2626] disabled:opacity-60 text-white text-xs font-bold uppercase tracking-wider cursor-pointer"
              >
                {busy ? 'Executing…' : 'Sell by Market'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePlace('BUY')}
                className="py-3 rounded bg-[#2962FF] hover:bg-[#1E53E5] disabled:opacity-60 text-white text-xs font-bold uppercase tracking-wider cursor-pointer"
              >
                {busy ? 'Executing…' : 'Buy by Market'}
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePlace(orderMeta.fixedSide || 'BUY')}
              className={`w-full py-3 rounded disabled:opacity-60 text-white text-xs font-bold uppercase tracking-wider cursor-pointer ${
                orderMeta.fixedSide === 'SELL' ? 'bg-[#EF4444] hover:bg-[#DC2626]' : 'bg-[#2962FF] hover:bg-[#1E53E5]'
              }`}
            >
              {busy ? 'Placing Order…' : `Place ${orderMeta.label}`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
