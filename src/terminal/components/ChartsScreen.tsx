import React, { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import {
  Menu,
  Crosshair,
  SlidersHorizontal,
  Clock,
  ChevronDown,
  X,
  Plus,
  Trash2,
  Ruler,
  ShoppingCart,
  Settings,
  Maximize2,
  MoreHorizontal,
  ArrowLeft,
  ArrowRight,
} from 'lucide-react';
import type { IndicatorConfig, TerminalCandle, TerminalInstrument, TerminalOrder, TerminalPosition, TerminalQuote } from '../types';
import type { Mt5OrderType } from '../utils/mt5Math';
import { computeBollingerBands, computeEMA, computeMACD, computeRSI, computeSMA, getCandleCloses } from '../indicators';

import { splitPipettePrice } from '../utils/mt5Math';

interface Props {
  symbol: string;
  timeframe: string;
  instruments: TerminalInstrument[];
  watchlist: string[];
  quotes: Record<string, TerminalQuote>;
  candles: TerminalCandle[];
  candlesLoading?: boolean;
  positions: TerminalPosition[];
  pendingOrders: TerminalOrder[];
  indicators: IndicatorConfig[];
  defaultLot: number;
  consentAcceptedAt?: string | null;
  onAcceptConsent?: () => void;
  onOpenMenu: () => void;
  onChangeSymbol: (symbol: string) => void;
  onChangeTimeframe: (tf: string) => void;
  onUpdateIndicators: (indicators: IndicatorConfig[]) => void;
  onLoadMoreCandles?: () => void;
  onRetryCandles?: () => void;
  onOpenSettings?: () => void;
  onQuickOrder: (params: {
    symbol: string;
    side: 'buy' | 'sell';
    type: Mt5OrderType;
    volume: number;
    price?: number | null;
    limitPrice?: number | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
  }) => Promise<void>;
  onOpenOrderModal: (symbol: string) => void;
}

const TIMEFRAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN'];

function tfToSec(tf: string): number {
  const map: Record<string, number> = { M1: 60, M5: 300, M15: 900, M30: 1800, H1: 3600, H4: 14400, D1: 86400, W1: 604800, MN: 2592000 };
  return map[tf] || 300;
}

function formatCountdown(tf: string): string {
  const sec = tfToSec(tf);
  const nowSec = Math.floor(Date.now() / 1000);
  const rem = sec - (nowSec % sec);
  const h = Math.floor(rem / 3600);
  const m = Math.floor((rem % 3600) / 60);
  const s = rem % 60;
  if (h > 0) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const ChartsScreen: React.FC<Props> = ({
  symbol,
  timeframe,
  instruments,
  watchlist,
  quotes,
  candles,
  candlesLoading = false,
  positions,
  pendingOrders,
  indicators,
  defaultLot,
  consentAcceptedAt,
  onAcceptConsent,
  onOpenMenu,
  onChangeSymbol,
  onChangeTimeframe,
  onUpdateIndicators,
  onLoadMoreCandles,
  onRetryCandles,
  onOpenSettings,
  onQuickOrder,
  onOpenOrderModal,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [symDropOpen, setSymDropOpen] = useState(false);
  const [tfOpen, setTfOpen] = useState(false);
  const [lotDropOpen, setLotDropOpen] = useState(false);
  const [indOpen, setIndOpen] = useState(false);
  const [dockOpen, setDockOpen] = useState(false);
  const [crosshairMode, setCrosshairMode] = useState(false);
  const [rulerMode, setRulerMode] = useState(false);
  const [radialMenu, setRadialMenu] = useState<{ x: number; y: number } | null>(null);
  const [isPriceScaled, setIsPriceScaled] = useState(false);
  const [lot, setLot] = useState<string>(String(defaultLot));
  const [flashSide, setFlashSide] = useState<'buy' | 'sell' | null>(null);
  const [countdown, setCountdown] = useState(formatCountdown(timeframe));
  const [chartMenuOpen, setChartMenuOpen] = useState(false);
  const [freeChartMove, setFreeChartMove] = useState(false);
  const [consentPendingSide, setConsentPendingSide] = useState<'buy' | 'sell' | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);

  // Order-on-chart dock state (all 7 types)
  const [dockType, setDockType] = useState<Mt5OrderType>('buy_limit');
  const [dockPrice, setDockPrice] = useState('');
  const [dockLimitPrice, setDockLimitPrice] = useState('');
  const [dockSL, setDockSL] = useState('');
  const [dockTP, setDockTP] = useState('');
  const [dockError, setDockError] = useState<string | null>(null);

  // Viewport pan/zoom, vertical price scale & pointer gesture refs
  const viewRef = useRef({ visibleCount: 80, offset: 0, priceScale: 1, priceShift: 0 });
  const inertiaRafRef = useRef<number | null>(null);
  const loadMoreCooldownRef = useRef(0);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{
    startDist: number;
    startVisibleCount: number;
    startOffset: number;
    anchorFraction: number;
  } | null>(null);
  const axisTapRef = useRef(0);
  const pointerRef = useRef<{
    active: boolean;
    dragging: boolean;
    dragMode: 'pan' | 'scale' | 'none';
    x: number;
    y: number;
    downX: number;
    downY: number;
    downAt: number;
    lastX: number;
    lastAt: number;
    velocityBarsPerMs: number;
    dragStartX: number;
    dragStartY: number;
    dragStartOffset: number;
    dragStartScale: number;
    rulerStart: { idx: number; price: number } | null;
    rulerEnd: { idx: number; price: number } | null;
  }>({
    active: false,
    dragging: false,
    dragMode: 'none',
    x: 0,
    y: 0,
    downX: 0,
    downY: 0,
    downAt: 0,
    lastX: 0,
    lastAt: 0,
    velocityBarsPerMs: 0,
    dragStartX: 0,
    dragStartY: 0,
    dragStartOffset: 0,
    dragStartScale: 1,
    rulerStart: null,
    rulerEnd: null,
  });

  const inst = useMemo(() => instruments.find((i) => i.symbol === symbol), [instruments, symbol]);
  const quote = quotes[symbol];
  const digits = quote?.digits ?? inst?.digits ?? 2;
  const step = inst?.volumeStep ?? 0.01;
  const minVol = inst?.minVolume ?? 0.01;

  useEffect(() => {
    setLot(String(Math.max(minVol, defaultLot)));
  }, [symbol, defaultLot, minVol]);

  useEffect(() => {
    const id = setInterval(() => setCountdown(formatCountdown(timeframe)), 1000);
    return () => clearInterval(id);
  }, [timeframe]);

  // Keep candle preview price populated when dock opens
  useEffect(() => {
    if (dockOpen && quote && !dockPrice) {
      const offset = (inst?.tickSize || 0.01) * 50;
      const suggested = dockType.startsWith('buy') ? quote.ask - offset : quote.bid + offset;
      setDockPrice(suggested.toFixed(digits));
      if (dockType.includes('stop_limit')) {
        setDockLimitPrice((suggested + (dockType.startsWith('buy') ? -offset * 0.5 : offset * 0.5)).toFixed(digits));
      }
    }
  }, [dockOpen, dockType, quote, inst, digits, dockPrice]);

  // Live candle overlay combining historical candles + live tick
  const displayCandles = useMemo(() => {
    if (candles.length === 0 && !quote) return [];
    const list = candles.map((c) => ({ ...c }));
    if (quote) {
      const bucketSec = tfToSec(timeframe);
      const qBucket = Math.floor(quote.timestamp / 1000 / bucketSec) * bucketSec;
      const last = list[list.length - 1];
      if (!last || qBucket > last.time) {
        list.push({
          time: qBucket,
          open: quote.bid,
          high: quote.bid,
          low: quote.bid,
          close: quote.bid,
          volume: 1,
        });
      } else {
        last.close = quote.bid;
        if (quote.bid > last.high) last.high = quote.bid;
        if (quote.bid < last.low) last.low = quote.bid;
      }
    }
    return list;
  }, [candles, quote, timeframe]);

  const symbolPositions = useMemo(
    () => positions.filter((p) => p.symbol === symbol),
    [positions, symbol]
  );
  const symbolPending = useMemo(
    () => pendingOrders.filter((o) => o.symbol === symbol),
    [pendingOrders, symbol]
  );

  // Canvas 2D DPR-aware render loop
  const drawChart = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const rect = container.getBoundingClientRect();
    const w = Math.max(100, Math.floor(rect.width));
    const h = Math.max(120, Math.floor(rect.height));
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // Background AMOLED black
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);

    const hasSubPane = indicators.some((ind) => ind.type === 'RSI' || ind.type === 'MACD');
    const axisW = 68;
    const timeAxisH = 24;
    const subPaneH = hasSubPane ? Math.min(110, Math.floor(h * 0.24)) : 0;
    const plotW = Math.max(40, w - axisW);
    const plotH = Math.max(60, h - timeAxisH - subPaneH);
    const subTop = plotH;

    // Empty state
    if (displayCandles.length === 0) {
      ctx.fillStyle = '#64748B';
      ctx.font = '12px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Waiting for live market candles...', plotW / 2, plotH / 2);
      ctx.restore();
      return;
    }

    const total = displayCandles.length;
    const visCount = Math.max(15, Math.min(250, viewRef.current.visibleCount));
    const maxOffset = Math.max(0, total - Math.min(visCount, total));
    const offset = Math.max(0, Math.min(maxOffset, viewRef.current.offset));
    viewRef.current.offset = offset;

    const endIdx = total - offset;
    const startIdx = Math.max(0, endIdx - visCount);
    const slice = displayCandles.slice(startIdx, endIdx);

    // Compute min/max price
    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of slice) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }
    if (quote) {
      minP = Math.min(minP, quote.bid);
      maxP = Math.max(maxP, quote.ask);
    }
    if (dockOpen && dockPrice && Number(dockPrice) > 0) {
      const dp = Number(dockPrice);
      minP = Math.min(minP, dp);
      maxP = Math.max(maxP, dp);
    }
    for (const p of symbolPositions) {
      minP = Math.min(minP, p.openPrice);
      maxP = Math.max(maxP, p.openPrice);
      if (p.stopLoss) { minP = Math.min(minP, p.stopLoss); maxP = Math.max(maxP, p.stopLoss); }
      if (p.takeProfit) { minP = Math.min(minP, p.takeProfit); maxP = Math.max(maxP, p.takeProfit); }
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxP <= minP) {
      const base = minP && Number.isFinite(minP) ? minP : 100;
      minP = base - 1;
      maxP = base + 1;
    }
    const baseSpan = maxP - minP;
    const pad = baseSpan * 0.1;
    minP -= pad;
    maxP += pad;

    // Apply user vertical price-axis drag zoom
    const scale = Math.max(0.25, Math.min(5, viewRef.current.priceScale));
    if (Math.abs(scale - 1) > 0.001) {
      const midP = (minP + maxP) / 2;
      const halfSpan = ((maxP - minP) / 2) * scale;
      minP = midP - halfSpan;
      maxP = midP + halfSpan;
    }

    const priceToY = (p: number) => plotH - ((p - minP) / (maxP - minP)) * plotH;
    const yToPrice = (y: number) => maxP - (y / plotH) * (maxP - minP);
    const candleSlot = plotW / Math.max(1, slice.length + 4);
    const idxToX = (localIdx: number) => (localIdx + 0.5) * candleSlot;

    // Dotted Grid lines (exact official Deriv MT5 style)
    ctx.save();
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = '#2A2E37';
    ctx.lineWidth = 1;
    const gridRows = 12;
    ctx.font = '10.5px "JetBrains Mono", monospace';
    ctx.fillStyle = '#9BA3B0';
    ctx.textAlign = 'left';
    for (let i = 1; i < gridRows; i++) {
      const y = Math.round((plotH / gridRows) * i) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      const priceVal = yToPrice(y);
      ctx.fillText(priceVal.toFixed(digits), plotW + 6, y + 3.5);
    }

    // Time grid
    const timeStep = Math.max(1, Math.floor(slice.length / 4));
    ctx.textAlign = 'center';
    for (let i = 0; i < slice.length; i += timeStep) {
      const x = Math.round(idxToX(i)) + 0.5;
      ctx.strokeStyle = '#20242C';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, plotH + subPaneH);
      ctx.stroke();
      const d = new Date(slice[i].time * 1000);
      const label =
        timeframe === 'D1' || timeframe === 'W1' || timeframe === 'MN'
          ? d.toLocaleDateString([], { month: 'short', day: 'numeric' })
          : `${d.getDate()} ${d.toLocaleString([], { month: 'short' })} ${d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' })}`;
      ctx.fillStyle = '#9BA3B0';
      ctx.fillText(label, x, h - 7);
    }
    ctx.restore();

    // Candlesticks
    const bodyW = Math.max(2, Math.min(12, candleSlot * 0.66));
    slice.forEach((c, i) => {
      const x = idxToX(i);
      const yOpen = priceToY(c.open);
      const yClose = priceToY(c.close);
      const yHigh = priceToY(c.high);
      const yLow = priceToY(c.low);
      const bullish = c.close >= c.open;
      const color = bullish ? '#26A69A' : '#EF5350';
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, yHigh);
      ctx.lineTo(Math.round(x) + 0.5, yLow);
      ctx.stroke();

      ctx.fillStyle = color;
      const top = Math.min(yOpen, yClose);
      const bh = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillRect(x - bodyW / 2, top, bodyW, bh);
    });

    // Overlay Indicators (SMA, EMA, BB)
    const allCloses = getCandleCloses(displayCandles);
    for (const ind of indicators) {
      if (ind.type === 'SMA' || ind.type === 'EMA') {
        const series = ind.type === 'SMA' ? computeSMA(allCloses, ind.period) : computeEMA(allCloses, ind.period);
        ctx.strokeStyle = ind.color || '#2196F3';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < slice.length; i++) {
          const val = series[startIdx + i];
          if (val === null || val === undefined) continue;
          const x = idxToX(i);
          const y = priceToY(val);
          if (!started) { ctx.moveTo(x, y); started = true; }
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      } else if (ind.type === 'BB') {
        const bb = computeBollingerBands(allCloses, ind.period, ind.stdDev || 2);
        const drawLine = (arr: Array<number | null>, color: string) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.beginPath();
          let started = false;
          for (let i = 0; i < slice.length; i++) {
            const val = arr[startIdx + i];
            if (val === null || val === undefined) continue;
            const x = idxToX(i);
            const y = priceToY(val);
            if (!started) { ctx.moveTo(x, y); started = true; }
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        };
        drawLine(bb.upper, '#7E57C2');
        drawLine(bb.middle, '#9575CD');
        drawLine(bb.lower, '#7E57C2');
      }
    }

    // Open Positions horizontal lines
    for (const pos of symbolPositions) {
      const y = priceToY(pos.openPrice);
      const color = pos.side === 'buy' ? '#2196F3' : '#EF5350';
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.restore();

      const label = `${pos.side.toUpperCase()} ${pos.volume}  ${pos.profit >= 0 ? '+' : ''}${pos.profit.toFixed(2)}`;
      ctx.fillStyle = color;
      ctx.fillRect(6, y - 9, Math.min(148, label.length * 6.5 + 12), 16);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(label, 12, y + 2);

      if (pos.stopLoss) {
        const sly = priceToY(pos.stopLoss);
        ctx.save(); ctx.setLineDash([2, 3]); ctx.strokeStyle = '#EF5350';
        ctx.beginPath(); ctx.moveTo(0, sly); ctx.lineTo(plotW, sly); ctx.stroke(); ctx.restore();
        ctx.fillStyle = '#EF5350'; ctx.font = 'bold 9px "JetBrains Mono", monospace';
        ctx.fillText('SL', 6, sly - 3);
      }
      if (pos.takeProfit) {
        const tpy = priceToY(pos.takeProfit);
        ctx.save(); ctx.setLineDash([2, 3]); ctx.strokeStyle = '#26A69A';
        ctx.beginPath(); ctx.moveTo(0, tpy); ctx.lineTo(plotW, tpy); ctx.stroke(); ctx.restore();
        ctx.fillStyle = '#26A69A'; ctx.font = 'bold 9px "JetBrains Mono", monospace';
        ctx.fillText('TP', 6, tpy - 3);
      }
    }

    // Existing pending orders lines
    for (const ord of symbolPending) {
      if (!ord.requestedPrice) continue;
      const y = priceToY(ord.requestedPrice);
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = '#FFB74D';
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke(); ctx.restore();
      ctx.fillStyle = '#FFB74D';
      ctx.font = 'bold 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`${ord.type.replace(/_/g, ' ').toUpperCase()} ${ord.volume}`, 6, y - 3);
    }

    // Order-on-chart preview dashed lines
    if (dockOpen) {
      const drawPreview = (priceStr: string, label: string, color: string) => {
        const p = Number(priceStr);
        if (!Number.isFinite(p) || p <= 0) return;
        const y = priceToY(p);
        ctx.save();
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = color;
        ctx.fillRect(plotW, y - 9, axisW, 18);
        ctx.fillStyle = '#000000';
        ctx.font = 'bold 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(p.toFixed(digits), plotW + 4, y + 3);
        ctx.fillStyle = color;
        ctx.fillText(label, 8, y - 4);
      };
      drawPreview(dockPrice, dockType.replace(/_/g, ' ').toUpperCase(), dockType.startsWith('buy') ? '#2196F3' : '#EF5350');
      if (dockType.includes('stop_limit')) drawPreview(dockLimitPrice, 'LIMIT', '#FFA726');
      drawPreview(dockSL, 'SL', '#EF5350');
      drawPreview(dockTP, 'TP', '#26A69A');
    }

    // Live Ask & Bid lines + Red Ask tag & Teal Bid tag + Countdown
    if (quote) {
      const askY = priceToY(quote.ask);
      const bidY = priceToY(quote.bid);
      ctx.strokeStyle = '#EF5350';
      ctx.lineWidth = 0.9;
      ctx.beginPath(); ctx.moveTo(0, askY); ctx.lineTo(plotW, askY); ctx.stroke();

      ctx.strokeStyle = '#26A69A';
      ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.moveTo(0, bidY); ctx.lineTo(plotW, bidY); ctx.stroke();

      // Right axis Ask pill (red, above Bid)
      const askTagY = Math.min(askY, bidY - 14);
      ctx.fillStyle = '#E0605B';
      ctx.fillRect(plotW, askTagY - 10, axisW, 14);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(quote.ask.toFixed(digits), plotW + 4, askTagY + 1);

      // Right axis Bid pill + candle countdown (exact MT5 teal #268C7F)
      ctx.fillStyle = '#268C7F';
      ctx.fillRect(plotW, bidY - 2, axisW, 28);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 10.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(quote.bid.toFixed(digits), plotW + 4, bidY + 10);
      ctx.font = '9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = '#E0F2F1';
      ctx.fillText(countdown, plotW + 4, bidY + 22);
    }

    // Sub-pane (RSI or MACD)
    if (hasSubPane) {
      ctx.fillStyle = '#05070B';
      ctx.fillRect(0, subTop, plotW, subPaneH);
      ctx.strokeStyle = '#1E2433';
      ctx.beginPath(); ctx.moveTo(0, subTop + 0.5); ctx.lineTo(w, subTop + 0.5); ctx.stroke();

      const rsiInd = indicators.find((i) => i.type === 'RSI');
      const macdInd = indicators.find((i) => i.type === 'MACD');
      if (rsiInd) {
        const rsi = computeRSI(allCloses, rsiInd.period || 14);
        const rY = (v: number) => subTop + 14 + (1 - v / 100) * (subPaneH - 22);
        [30, 70].forEach((lvl) => {
          ctx.save(); ctx.setLineDash([3, 3]); ctx.strokeStyle = '#283142';
          ctx.beginPath(); ctx.moveTo(0, rY(lvl)); ctx.lineTo(plotW, rY(lvl)); ctx.stroke(); ctx.restore();
          ctx.fillStyle = '#6B7280'; ctx.font = '9px "JetBrains Mono", monospace'; ctx.textAlign = 'left';
          ctx.fillText(String(lvl), plotW + 6, rY(lvl) + 3);
        });
        ctx.strokeStyle = rsiInd.color || '#29B6F6';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        let s = false;
        for (let i = 0; i < slice.length; i++) {
          const val = rsi[startIdx + i];
          if (val === null) continue;
          const x = idxToX(i);
          const y = rY(val);
          if (!s) { ctx.moveTo(x, y); s = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
        const latest = rsi[endIdx - 1];
        ctx.fillStyle = '#94A3B8'; ctx.font = '9.5px "JetBrains Mono", monospace'; ctx.textAlign = 'left';
        ctx.fillText(`RSI(${rsiInd.period || 14}) ${latest !== null && latest !== undefined ? latest.toFixed(2) : '—'}`, 6, subTop + 12);
      } else if (macdInd) {
        const macd = computeMACD(allCloses, macdInd.fast || 12, macdInd.slow || 26, macdInd.signal || 9);
        let maxAbs = 0.0001;
        for (let i = 0; i < slice.length; i++) {
          const m = Math.abs(macd.macd[startIdx + i] || 0);
          const hVal = Math.abs(macd.histogram[startIdx + i] || 0);
          if (m > maxAbs) maxAbs = m;
          if (hVal > maxAbs) maxAbs = hVal;
        }
        const mY = (v: number) => subTop + subPaneH / 2 - (v / (maxAbs * 1.15)) * (subPaneH * 0.42);
        for (let i = 0; i < slice.length; i++) {
          const hv = macd.histogram[startIdx + i];
          if (hv === null) continue;
          const x = idxToX(i);
          const y = mY(hv);
          const zeroY = mY(0);
          ctx.fillStyle = hv >= 0 ? '#26A69A66' : '#EF535066';
          ctx.fillRect(x - bodyW / 3, Math.min(y, zeroY), Math.max(1.5, bodyW * 0.66), Math.abs(y - zeroY));
        }
        const drawM = (arr: Array<number | null>, color: string) => {
          ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.beginPath(); let s = false;
          for (let i = 0; i < slice.length; i++) {
            const v = arr[startIdx + i]; if (v === null) continue;
            const x = idxToX(i), y = mY(v);
            if (!s) { ctx.moveTo(x, y); s = true; } else ctx.lineTo(x, y);
          }
          ctx.stroke();
        };
        drawM(macd.macd, '#2196F3');
        drawM(macd.signal, '#EF5350');
        ctx.fillStyle = '#94A3B8'; ctx.font = '9.5px "JetBrains Mono", monospace'; ctx.textAlign = 'left';
        ctx.fillText(`MACD(${macdInd.fast || 12},${macdInd.slow || 26},${macdInd.signal || 9})`, 6, subTop + 12);
      }
    }

    // Borders
    ctx.strokeStyle = '#1A1F2B';
    ctx.beginPath(); ctx.moveTo(plotW + 0.5, 0); ctx.lineTo(plotW + 0.5, h - timeAxisH); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, h - timeAxisH + 0.5); ctx.lineTo(w, h - timeAxisH + 0.5); ctx.stroke();

    // Crosshair + A->B Ruler
    if (crosshairMode && pointerRef.current.active) {
      const cx = Math.max(0, Math.min(plotW, pointerRef.current.x));
      const cy = Math.max(0, Math.min(plotH, pointerRef.current.y));
      // Crosshair white dashed lines with blue center dot (Screenshot 222941)
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 0.9;
      ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, plotH + subPaneH); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, cy); ctx.lineTo(plotW, cy); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#2997FF';
      ctx.beginPath(); ctx.arc(cx, cy, 3, 0, Math.PI * 2); ctx.fill();

      const priceAtY = yToPrice(cy);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(plotW, cy - 9, axisW, 18);
      ctx.fillStyle = '#000000';
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(priceAtY.toFixed(digits), plotW + 4, cy + 3.5);

      const barIdx = Math.max(0, Math.min(slice.length - 1, Math.floor(cx / candleSlot)));
      const bar = slice[barIdx];
      if (bar) {
        const d = new Date(bar.time * 1000);
        const dayStr = d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
        const yr = `'${String(d.getFullYear()).slice(-2)}`;
        const tm = d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' });
        const ts = `${dayStr} ${yr} ${tm}`;
        const pillW = Math.max(106, ts.length * 6 + 12);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(Math.max(2, Math.min(plotW - pillW, cx - pillW / 2)), h - timeAxisH + 2, pillW, 18);
        ctx.fillStyle = '#000000';
        ctx.textAlign = 'center';
        ctx.fillText(ts, Math.max(pillW / 2 + 2, Math.min(plotW - pillW / 2, cx)), h - 9);
      }

      // Ruler A->B
      if (rulerMode && pointerRef.current.rulerStart && pointerRef.current.rulerEnd) {
        const a = pointerRef.current.rulerStart;
        const b = pointerRef.current.rulerEnd;
        const ax = idxToX(a.idx - startIdx);
        const ay = priceToY(a.price);
        const bx = idxToX(b.idx - startIdx);
        const by = priceToY(b.price);
        ctx.strokeStyle = '#FACC15';
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
        const bars = Math.abs(b.idx - a.idx);
        const diff = b.price - a.price;
        const pts = Math.round(diff * Math.pow(10, digits));
        const label = `${bars} bars / ${pts >= 0 ? '+' : ''}${pts} pts (${diff >= 0 ? '+' : ''}${diff.toFixed(digits)})`;
        ctx.fillStyle = '#111827';
        ctx.fillRect(Math.min(plotW - 190, Math.max(8, bx + 8)), Math.max(8, by - 22), 185, 18);
        ctx.fillStyle = '#FACC15';
        ctx.textAlign = 'left';
        ctx.fillText(label, Math.min(plotW - 184, Math.max(14, bx + 14)), Math.max(20, by - 10));
      }
    }

    ctx.restore();
  }, [displayCandles, quote, digits, indicators, symbolPositions, symbolPending, crosshairMode, rulerMode, dockOpen, dockPrice, dockLimitPrice, dockSL, dockTP, dockType, timeframe, countdown]);

  useEffect(() => {
    let raf = 0;
    const render = () => {
      drawChart();
    };
    raf = requestAnimationFrame(render);
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(render);
    };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
    };
  }, [drawChart]);

  const stopInertia = useCallback(() => {
    if (inertiaRafRef.current !== null) {
      cancelAnimationFrame(inertiaRafRef.current);
      inertiaRafRef.current = null;
    }
  }, []);

  useEffect(() => () => stopInertia(), [stopInertia]);

  const maybeLoadOlderCandles = useCallback(() => {
    if (!onLoadMoreCandles) return;
    const now = Date.now();
    if (now - loadMoreCooldownRef.current < 1500) return;
    const vis = Math.min(viewRef.current.visibleCount, displayCandles.length);
    const startIdx = displayCandles.length - viewRef.current.offset - vis;
    if (startIdx <= 12) {
      loadMoreCooldownRef.current = now;
      onLoadMoreCandles();
    }
  }, [onLoadMoreCandles, displayCandles.length]);

  const resetAutoScale = useCallback(() => {
    viewRef.current.priceScale = 1;
    viewRef.current.priceShift = 0;
    setIsPriceScaled(false);
    drawChart();
  }, [drawChart]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    stopInertia();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const now = performance.now();
    const plotW = Math.max(40, rect.width - 68);

    activePointersRef.current.set(e.pointerId, { x, y });

    // Two-finger pinch start
    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      pinchRef.current = {
        startDist: Math.max(12, dist),
        startVisibleCount: viewRef.current.visibleCount,
        startOffset: viewRef.current.offset,
        anchorFraction: Math.max(0, Math.min(1, midX / plotW)),
      };
      pointerRef.current.dragging = false;
      pointerRef.current.dragMode = 'none';
      return;
    }

    // Double-tap on right price axis resets auto-scale
    if (x >= plotW) {
      if (now - axisTapRef.current < 320) {
        resetAutoScale();
        axisTapRef.current = 0;
        return;
      }
      axisTapRef.current = now;
    }

    pointerRef.current.active = true;
    pointerRef.current.dragging = true;
    pointerRef.current.dragMode = x >= plotW ? 'scale' : 'pan';
    pointerRef.current.x = x;
    pointerRef.current.y = y;
    pointerRef.current.downX = x;
    pointerRef.current.downY = y;
    pointerRef.current.downAt = now;
    pointerRef.current.lastX = x;
    pointerRef.current.lastAt = now;
    pointerRef.current.velocityBarsPerMs = 0;
    pointerRef.current.dragStartX = x;
    pointerRef.current.dragStartY = y;
    pointerRef.current.dragStartOffset = viewRef.current.offset;
    pointerRef.current.dragStartScale = viewRef.current.priceScale;

    if (crosshairMode && rulerMode && displayCandles.length > 0 && x < plotW) {
      const visCount = Math.min(viewRef.current.visibleCount, displayCandles.length);
      const slot = plotW / Math.max(1, visCount + 4);
      const startIdx = Math.max(0, displayCandles.length - viewRef.current.offset - visCount);
      const idx = startIdx + Math.max(0, Math.floor(x / slot));
      pointerRef.current.rulerStart = { idx, price: quote?.bid || displayCandles[displayCandles.length - 1].close };
      pointerRef.current.rulerEnd = pointerRef.current.rulerStart;
    }
    drawChart();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const plotW = Math.max(40, rect.width - 68);
    const now = performance.now();

    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x, y });
    }

    // Two-finger pinch zoom anchored to midpoint
    if (activePointersRef.current.size === 2 && pinchRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const ratio = pinchRef.current.startDist / Math.max(12, dist);
      const nextVis = Math.max(15, Math.min(250, Math.round(pinchRef.current.startVisibleCount * ratio)));
      const deltaBars = nextVis - pinchRef.current.startVisibleCount;
      const offsetAdjust = Math.round(deltaBars * (1 - pinchRef.current.anchorFraction));
      viewRef.current.visibleCount = nextVis;
      viewRef.current.offset = Math.max(0, pinchRef.current.startOffset - offsetAdjust);
      maybeLoadOlderCandles();
      drawChart();
      return;
    }

    pointerRef.current.x = x;
    pointerRef.current.y = y;

    if (crosshairMode) {
      pointerRef.current.active = true;
      if (rulerMode && pointerRef.current.dragging && pointerRef.current.rulerStart) {
        const visCount = Math.min(viewRef.current.visibleCount, displayCandles.length);
        const slot = plotW / Math.max(1, visCount + 4);
        const startIdx = Math.max(0, displayCandles.length - viewRef.current.offset - visCount);
        const idx = startIdx + Math.max(0, Math.floor(x / slot));
        pointerRef.current.rulerEnd = { idx, price: displayCandles[Math.min(displayCandles.length - 1, idx)]?.close ?? quote?.bid ?? 0 };
      }
      drawChart();
      return;
    }

    if (!pointerRef.current.dragging) return;

    if (pointerRef.current.dragMode === 'scale') {
      const dy = y - pointerRef.current.dragStartY;
      const nextScale = Math.max(0.25, Math.min(5, pointerRef.current.dragStartScale * Math.exp(dy * 0.006)));
      viewRef.current.priceScale = nextScale;
      setIsPriceScaled(Math.abs(nextScale - 1) > 0.02);
      drawChart();
    } else if (pointerRef.current.dragMode === 'pan') {
      const slot = plotW / Math.max(1, Math.min(viewRef.current.visibleCount, displayCandles.length || 80) + 4);
      const dx = x - pointerRef.current.dragStartX;
      const barsShift = Math.round(dx / Math.max(4, slot));
      viewRef.current.offset = Math.max(0, pointerRef.current.dragStartOffset + barsShift);

      const dt = Math.max(8, now - pointerRef.current.lastAt);
      const dxStep = x - pointerRef.current.lastX;
      pointerRef.current.velocityBarsPerMs = (dxStep / Math.max(4, slot)) / dt;
      pointerRef.current.lastX = x;
      pointerRef.current.lastAt = now;

      maybeLoadOlderCandles();
      drawChart();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const plotW = Math.max(40, rect.width - 68);
    const wasTwoTouch = activePointersRef.current.size >= 2;
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) pinchRef.current = null;

    if (!pointerRef.current.dragging) return;
    pointerRef.current.dragging = false;

    const moveDist = Math.hypot(x - pointerRef.current.downX, y - pointerRef.current.downY);
    const elapsed = performance.now() - pointerRef.current.downAt;

    // Short clean tap on empty canvas opens MT5 round radial navigation ring
    if (!wasTwoTouch && !crosshairMode && moveDist < 6 && elapsed < 300 && x < plotW) {
      setSymDropOpen(false);
      setTfOpen(false);
      setLotDropOpen(false);
      setChartMenuOpen(false);
      setRadialMenu((cur) => {
        if (cur) return null;
        const pad = 108;
        const cx = Math.max(pad, Math.min(rect.width - pad, x));
        const cy = Math.max(pad, Math.min(rect.height - pad, y));
        return { x: cx, y: cy };
      });
      return;
    }

    // Horizontal pan inertia deceleration
    if (pointerRef.current.dragMode === 'pan' && Math.abs(pointerRef.current.velocityBarsPerMs) > 0.015) {
      let vel = pointerRef.current.velocityBarsPerMs * 16; // bars per frame
      let accum = viewRef.current.offset;
      const stepInertia = () => {
        if (Math.abs(vel) < 0.08) {
          inertiaRafRef.current = null;
          return;
        }
        accum = Math.max(0, accum + vel);
        const total = displayCandles.length;
        const vis = Math.min(viewRef.current.visibleCount, total);
        const maxOff = Math.max(0, total - vis);
        if (accum >= maxOff) {
          viewRef.current.offset = maxOff;
          maybeLoadOlderCandles();
          drawChart();
          inertiaRafRef.current = null;
          return;
        }
        viewRef.current.offset = Math.round(accum);
        vel *= 0.92;
        maybeLoadOlderCandles();
        drawChart();
        inertiaRafRef.current = requestAnimationFrame(stepInertia);
      };
      inertiaRafRef.current = requestAnimationFrame(stepInertia);
    }
    pointerRef.current.dragMode = 'none';
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    stopInertia();
    const rect = e.currentTarget.getBoundingClientRect();
    const plotW = Math.max(40, rect.width - 68);
    const anchorFraction = Math.max(0, Math.min(1, (e.clientX - rect.left) / plotW));
    const oldVis = viewRef.current.visibleCount;
    const factor = e.deltaY > 0 ? 1.12 : 0.89;
    const nextVis = Math.max(15, Math.min(250, Math.round(oldVis * factor)));
    if (nextVis !== oldVis) {
      const deltaBars = nextVis - oldVis;
      const offsetAdjust = Math.round(deltaBars * (1 - anchorFraction));
      viewRef.current.visibleCount = nextVis;
      viewRef.current.offset = Math.max(0, viewRef.current.offset - offsetAdjust);
      maybeLoadOlderCandles();
      drawChart();
    }
  };

  const adjustLot = (delta: number) => {
    const cur = Number(lot) || minVol;
    const next = Math.max(minVol, Number((cur + delta).toFixed(6)));
    setLot(String(next));
  };

  const executeOneClickOrder = async (side: 'buy' | 'sell') => {
    setFlashSide(side);
    setTimeout(() => setFlashSide(null), 220);
    try {
      await onQuickOrder({ symbol, side, type: 'market', volume: Number(lot) || minVol });
    } catch {
      // toast handled upstream
    }
  };

  const handleInstantClick = async (side: 'buy' | 'sell') => {
    if (!consentAcceptedAt && onAcceptConsent) {
      setConsentChecked(false);
      setConsentPendingSide(side);
      return;
    }
    await executeOneClickOrder(side);
  };

  const submitDockOrder = async () => {
    setDockError(null);
    const side: 'buy' | 'sell' = dockType.startsWith('sell') ? 'sell' : 'buy';
    try {
      await onQuickOrder({
        symbol,
        side,
        type: dockType,
        volume: Number(lot) || minVol,
        price: dockType === 'market' ? null : Number(dockPrice),
        limitPrice: dockType.includes('stop_limit') ? Number(dockLimitPrice) : null,
        stopLoss: dockSL ? Number(dockSL) : null,
        takeProfit: dockTP ? Number(dockTP) : null,
      });
      setDockOpen(false);
    } catch (err: any) {
      setDockError(err?.message || 'Failed to place order');
    }
  };

  const addIndicator = (type: IndicatorConfig['type']) => {
    const colors: Record<IndicatorConfig['type'], string> = {
      SMA: '#FACC15',
      EMA: '#2196F3',
      BB: '#9575CD',
      RSI: '#29B6F6',
      MACD: '#26A69A',
    };
    const next: IndicatorConfig = {
      id: `${type}-${Date.now()}`,
      type,
      period: type === 'RSI' ? 14 : type === 'BB' ? 20 : 14,
      color: colors[type],
      stdDev: 2,
      fast: 12,
      slow: 26,
      signal: 9,
    };
    onUpdateIndicators([...indicators, next]);
  };

  return (
    <div className="h-full bg-[#000000] text-white flex flex-col">
      {/* Top Toolbar — toggles to horizontal TF strip (Screenshot 222932 / 222947) */}
      {tfOpen ? (
        <header className="h-12 bg-[#000000] px-2 flex items-center justify-between gap-1 shrink-0 border-b border-[#161922] overflow-x-auto">
          <div className="flex items-center gap-0.5 flex-1">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => {
                  onChangeTimeframe(tf);
                  setTfOpen(false);
                }}
                className={`px-2 py-1 rounded text-[12.5px] font-bold cursor-pointer shrink-0 ${
                  tf === timeframe ? 'bg-[#2979FF] text-white' : 'text-[#D1D5DB] hover:bg-[#161C28]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setTfOpen(false)}
            className="p-2 text-[#9BA3B0] hover:text-white cursor-pointer shrink-0"
            aria-label="Close timeframe bar"
          >
            <X className="w-4 h-4" />
          </button>
        </header>
      ) : (
        <header className="h-12 bg-[#000000] px-2 flex items-center justify-between shrink-0">
          <div className="flex items-center">
            <button type="button" onClick={onOpenMenu} className="p-2 text-white hover:text-slate-200 cursor-pointer">
              <Menu className="w-5 h-5" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setCrosshairMode((v) => !v);
                if (crosshairMode) setRulerMode(false);
              }}
              className={`p-2 rounded cursor-pointer ${crosshairMode ? 'text-[#2997FF]' : 'text-white hover:text-slate-200'}`}
              title="Crosshair"
            >
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                <line x1="12" y1="3" x2="12" y2="9" />
                <line x1="12" y1="15" x2="12" y2="21" />
                <line x1="3" y1="12" x2="9" y2="12" />
                <line x1="15" y1="12" x2="21" y2="12" />
                <circle cx="12" cy="12" r="1.2" fill="currentColor" />
              </svg>
            </button>
            {crosshairMode && (
              <button
                type="button"
                onClick={() => setRulerMode((v) => !v)}
                className={`p-2 rounded cursor-pointer ${rulerMode ? 'text-[#FACC15]' : 'text-white hover:text-slate-200'}`}
                title="A→B Ruler"
              >
                <Ruler className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setIndOpen(true)}
              className="p-2 text-white hover:text-slate-200 cursor-pointer"
              title="Indicators"
            >
              <span className="font-serif italic text-[20px] font-bold leading-none block">ƒ</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setLotDropOpen(false);
                setSymDropOpen(false);
                setTfOpen(true);
              }}
              className="px-2 py-1 text-[15px] font-bold text-white hover:text-[#2997FF] cursor-pointer tracking-tight"
              title="Timeframe"
            >
              {timeframe}
            </button>
            <button
              type="button"
              onClick={() => setDockOpen((v) => !v)}
              className={`p-2 rounded cursor-pointer ${dockOpen ? 'opacity-100' : 'opacity-95 hover:opacity-100'}`}
              title="Order on Chart"
            >
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
                <path d="M12 3a9 9 0 0 0 0 18" stroke="#EF5350" strokeWidth="2.4" strokeLinecap="round" />
                <path d="M12 3a9 9 0 0 1 0 18" stroke="#2997FF" strokeWidth="2.4" strokeLinecap="round" />
                <path d="M12 7v5l3 2" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => onOpenOrderModal(symbol)}
              className="p-2 text-white hover:text-slate-200 cursor-pointer"
              title="New Order"
            >
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
                <rect x="2.5" y="6.5" width="19" height="11" rx="2" stroke="#EF5350" strokeWidth="1.8" />
                <rect x="12" y="6.5" width="9.5" height="11" rx="2" stroke="#2997FF" strokeWidth="1.8" />
                <line x1="12" y1="6.5" x2="12" y2="17.5" stroke="#2997FF" strokeWidth="1.4" />
                <path d="M12 10.5l2 1.5-2 1.5v-3z" fill="#EF5350" />
              </svg>
            </button>
          </div>
        </header>
      )}

      {/* One-Click Execution Bar — Red SELL | Dark Lot Selector w/ Preset Dropdown | Blue BUY (Screenshot 222932) */}
      <div className="relative h-[44px] bg-[#000000] border-b border-[#161922] flex items-stretch gap-[2px] shrink-0">
        {(() => {
          const bidParts = splitPipettePrice(quote?.bid, digits);
          const askParts = splitPipettePrice(quote?.ask, digits);
          return (
            <>
              <button
                type="button"
                onClick={() => handleInstantClick('sell')}
                className={`flex-1 relative flex items-center justify-center text-white transition-colors cursor-pointer ${
                  flashSide === 'sell' ? 'bg-[#C62828]' : 'bg-[#D9434E] hover:bg-[#E54E59]'
                }`}
              >
                <span className="absolute top-1 left-2 text-[9px] font-bold uppercase tracking-wide text-white/90 leading-none">
                  SELL
                </span>
                <span className="terminal-mono inline-flex items-baseline leading-none pt-1">
                  <span className="text-[12.5px] font-semibold">{bidParts.prefix}</span>
                  <span className="text-[17px] font-bold">{bidParts.main}</span>
                  {bidParts.sup && <span className="text-[10px] font-semibold -translate-y-1.5 ml-[0.5px]">{bidParts.sup}</span>}
                </span>
              </button>

              <div className="w-[126px] bg-[#14161B] flex items-center justify-between px-1 shrink-0 relative">
                <button
                  type="button"
                  onClick={() => adjustLot(-step)}
                  className="p-1.5 text-white hover:text-[#2997FF] cursor-pointer"
                  aria-label="Decrease lot"
                >
                  <ChevronDown className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setLotDropOpen((v) => !v)}
                  className="px-2 py-1 text-[13.5px] font-semibold terminal-mono text-white cursor-pointer hover:text-[#2997FF]"
                  title="Select volume preset"
                >
                  {lot}
                </button>
                <button
                  type="button"
                  onClick={() => adjustLot(step)}
                  className="p-1.5 text-white hover:text-[#2997FF] cursor-pointer rotate-180"
                  aria-label="Increase lot"
                >
                  <ChevronDown className="w-4 h-4" />
                </button>

                {lotDropOpen && (
                  <div className="absolute top-full left-1/2 -translate-x-1/2 mt-1 z-40 w-[184px] rounded-xl bg-[#181B22] border border-[#2B303C] shadow-2xl p-2 space-y-2">
                    <div className="grid grid-cols-3 gap-1">
                      {[0.01, 0.1, 0.5].map((inc) => (
                        <button
                          key={inc}
                          type="button"
                          onClick={() => adjustLot(inc)}
                          className="py-1.5 rounded bg-[#232732] hover:bg-[#2E3442] text-[11px] font-bold terminal-mono text-[#2997FF] cursor-pointer"
                        >
                          +{inc}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {[0.3, 0.4, 0.5, 0.6, 0.8, 1.0, 1.2, Math.max(minVol, 0.01)].slice(0, 8).map((val, i) => (
                        <button
                          key={`${val}-${i}`}
                          type="button"
                          onClick={() => {
                            setLot(String(Math.max(minVol, val)));
                            setLotDropOpen(false);
                          }}
                          className="py-1.5 rounded bg-[#101217] hover:bg-[#232732] text-[12px] terminal-mono text-white cursor-pointer"
                        >
                          {Math.max(minVol, val)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => handleInstantClick('buy')}
                className={`flex-1 relative flex items-center justify-center text-white transition-colors cursor-pointer ${
                  flashSide === 'buy' ? 'bg-[#1D5ED7]' : 'bg-[#2979FF] hover:bg-[#3B86FF]'
                }`}
              >
                <span className="absolute top-1 right-2 text-[9px] font-bold uppercase tracking-wide text-white/90 leading-none">
                  BUY
                </span>
                <span className="terminal-mono inline-flex items-baseline leading-none pt-1">
                  <span className="text-[12.5px] font-semibold">{askParts.prefix}</span>
                  <span className="text-[17px] font-bold">{askParts.main}</span>
                  {askParts.sup && <span className="text-[10px] font-semibold -translate-y-1.5 ml-[0.5px]">{askParts.sup}</span>}
                </span>
              </button>
            </>
          );
        })()}
      </div>

      {/* Main Canvas Chart Area */}
      <div ref={containerRef} className="relative flex-1 min-h-0 overflow-hidden bg-[#000000]">
        {/* Top-left Symbol + Timeframe + Description overlay (exact Screenshot 8) */}
        <button
          type="button"
          onClick={() => {
            setLotDropOpen(false);
            setSymDropOpen((v) => !v);
          }}
          className="absolute top-1.5 left-2 z-20 text-left cursor-pointer group max-w-[78%]"
        >
          <div className="flex items-center gap-1 leading-tight">
            <span className="text-[13px] font-bold text-[#4C9AFF] group-hover:underline">{symbol}</span>
            <ChevronDown className="w-3 h-3 text-[#4C9AFF]" />
            <span className="text-[13px] font-medium text-slate-200">{timeframe}</span>
          </div>
          <div className="text-[11px] text-white/90 truncate leading-snug">
            {inst?.description || symbol}
          </div>
        </button>

        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={handleWheel}
          className="w-full h-full block touch-none select-none cursor-crosshair"
        />

        {/* Auto-scale reset pill when right price axis has been manually dragged */}
        {isPriceScaled && (
          <button
            type="button"
            onClick={resetAutoScale}
            className="absolute bottom-8 right-20 z-20 px-2.5 py-1 rounded-full bg-[#151A24]/95 border border-[#2A3244] text-[10px] font-bold text-[#2196F3] flex items-center gap-1 shadow-lg cursor-pointer"
          >
            <Maximize2 className="w-3 h-3" /> Auto
          </button>
        )}

        {/* Tap-Anywhere Circular MT5 Radial Navigation Ring */}
        {radialMenu && (
          <div
            className="absolute inset-0 z-40"
            onClick={() => setRadialMenu(null)}
          >
            <div
              className="absolute w-[204px] h-[204px] -translate-x-1/2 -translate-y-1/2"
              style={{ left: radialMenu.x, top: radialMenu.y }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Outer ring backdrop */}
              <div className="absolute inset-0 rounded-full bg-[#0D1017]/90 border border-[#262E3F] shadow-2xl backdrop-blur-sm" />
              {/* Center hub: active timeframe / close */}
              <button
                type="button"
                onClick={() => setRadialMenu(null)}
                className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-[#1A202D] border border-[#2D374A] text-[11px] font-bold text-white flex items-center justify-center cursor-pointer"
                title="Close radial menu"
              >
                {timeframe}
              </button>
              {/* 9 Timeframes around the ring */}
              {TIMEFRAMES.map((tf, i) => {
                const angle = (i / TIMEFRAMES.length) * Math.PI * 2 - Math.PI / 2;
                const radius = 78;
                const lx = 102 + Math.cos(angle) * radius;
                const ly = 102 + Math.sin(angle) * radius;
                const active = tf === timeframe;
                return (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => {
                      onChangeTimeframe(tf);
                      setRadialMenu(null);
                    }}
                    className={`absolute w-9 h-9 -translate-x-1/2 -translate-y-1/2 rounded-full text-[11px] font-bold flex items-center justify-center transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#2196F3] text-white shadow'
                        : 'text-slate-200 hover:bg-[#1E2636]'
                    }`}
                    style={{ left: lx, top: ly }}
                  >
                    {tf}
                  </button>
                );
              })}
              {/* Quick inner ring action icons */}
              <button
                type="button"
                title="Crosshair"
                onClick={() => {
                  setCrosshairMode((v) => !v);
                  setRadialMenu(null);
                }}
                className={`absolute w-7 h-7 -translate-x-1/2 -translate-y-1/2 rounded-full flex items-center justify-center cursor-pointer ${
                  crosshairMode ? 'bg-[#2196F3] text-white' : 'bg-[#151A25] text-slate-300 hover:text-white'
                }`}
                style={{ left: 102, top: 62 }}
              >
                <Crosshair className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Indicators"
                onClick={() => {
                  setIndOpen(true);
                  setRadialMenu(null);
                }}
                className="absolute w-7 h-7 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#151A25] text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
                style={{ left: 142, top: 102 }}
              >
                <span className="font-serif italic text-sm font-bold leading-none">f</span>
              </button>
              <button
                type="button"
                title="Order Dock"
                onClick={() => {
                  setDockOpen(true);
                  setRadialMenu(null);
                }}
                className="absolute w-7 h-7 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#151A25] text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
                style={{ left: 102, top: 142 }}
              >
                <Clock className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Settings"
                onClick={() => {
                  onOpenSettings?.();
                  setRadialMenu(null);
                }}
                className="absolute w-7 h-7 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#151A25] text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
                style={{ left: 62, top: 102 }}
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Quick Symbol Dropdown (matches screenshot 222932) */}
        {symDropOpen && (
          <div className="absolute top-10 left-2 z-30 w-52 max-h-72 overflow-y-auto bg-[#1B1E24] border border-[#2C313C] rounded-xl shadow-2xl divide-y divide-[#252933]">
            {(instruments.length ? instruments.map((i) => i.symbol) : watchlist).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => {
                  onChangeSymbol(s);
                  setSymDropOpen(false);
                }}
                className={`w-full px-3.5 py-2.5 text-left text-[13px] flex items-center justify-between cursor-pointer hover:bg-white/[0.06] ${
                  s === symbol ? 'text-[#4C9AFF] font-semibold bg-[#4C9AFF]/10' : 'text-[#4C9AFF]'
                }`}
              >
                <span className="truncate">{s}</span>
              </button>
            ))}
          </div>
        )}

        {/* Loading or retry overlay when no candles available */}
        {candles.length === 0 && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#000000]/85 gap-3 px-6 text-center">
            {candlesLoading ? (
              <>
                <div className="flex items-end gap-1.5 h-8">
                  <span className="w-1.5 h-4 bg-slate-400/70 rounded-xs animate-pulse" />
                  <span className="w-1.5 h-7 bg-slate-300/80 rounded-xs animate-pulse [animation-delay:120ms]" />
                  <span className="w-1.5 h-5 bg-slate-400/70 rounded-xs animate-pulse [animation-delay:240ms]" />
                </div>
                <span className="text-xs text-slate-300 font-medium">Loading chart data...</span>
              </>
            ) : (
              <>
                <span className="text-xs text-slate-300 font-medium">Unable to load market candles</span>
                {onRetryCandles && (
                  <button
                    type="button"
                    onClick={onRetryCandles}
                    className="px-4 py-1.5 rounded-full bg-[#2979FF] hover:bg-[#3B86FF] text-white text-xs font-semibold cursor-pointer"
                  >
                    Retry
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {/* Bottom-right chart popup trigger (...) (182010) */}
        <div className="absolute bottom-3 right-3 z-20">
          {chartMenuOpen && (
            <div className="mb-2 w-48 rounded-xl bg-[#1C2029] border border-[#2C3444] shadow-2xl overflow-hidden py-1">
              <button
                type="button"
                onClick={() => {
                  viewRef.current.offset = 0;
                  setChartMenuOpen(false);
                }}
                className="w-full px-3.5 py-2.5 text-left text-xs text-slate-100 hover:bg-white/[0.06] cursor-pointer"
              >
                Scroll to last bar
              </button>
              <button
                type="button"
                onClick={() => {
                  viewRef.current.priceScale = 1;
                  viewRef.current.priceShift = 0;
                  setIsPriceScaled(false);
                  setChartMenuOpen(false);
                }}
                className="w-full px-3.5 py-2.5 text-left text-xs text-slate-100 hover:bg-white/[0.06] cursor-pointer"
              >
                Reset vertical scale
              </button>
              <button
                type="button"
                onClick={() => {
                  setFreeChartMove((v) => !v);
                  setChartMenuOpen(false);
                }}
                className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs text-slate-100 hover:bg-white/[0.06] cursor-pointer"
              >
                <span>Free chart movement</span>
                <span className={`w-2 h-2 rounded-full ${freeChartMove ? 'bg-[#2196F3]' : 'bg-slate-600'}`} />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => setChartMenuOpen((v) => !v)}
            aria-label="Chart options"
            className="ml-auto w-9 h-9 rounded-full bg-[#11151E]/90 hover:bg-[#1A202D] border border-[#283142] text-slate-200 flex items-center justify-center shadow-lg cursor-pointer"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Bottom Order-on-Chart Dock (181822) — All 7 order types */}
      {dockOpen && (
        <div className="bg-[#0B0D12] border-t border-[#1A1F2B] px-2.5 py-2 space-y-2 shrink-0">
          <div className="flex items-center gap-1 overflow-x-auto pb-1">
            {([
              ['market', 'Market Execution'],
              ['buy_limit', 'Buy Limit'],
              ['sell_limit', 'Sell Limit'],
              ['buy_stop', 'Buy Stop'],
              ['sell_stop', 'Sell Stop'],
              ['buy_stop_limit', 'Buy Stop Limit'],
              ['sell_stop_limit', 'Sell Stop Limit'],
            ] as const).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => setDockType(val)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap cursor-pointer border ${
                  dockType === val
                    ? 'bg-[#2196F3]/20 border-[#2196F3] text-[#64B5F6]'
                    : 'bg-[#080A0F] border-[#1A1F2B] text-slate-400 hover:text-slate-200'
                }`}
              >
                {lbl}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setDockOpen(false)}
              className="ml-auto p-1 text-slate-400 hover:text-white cursor-pointer shrink-0"
              aria-label="Close order dock"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center gap-2">
            {dockType !== 'market' && (
              <input
                type="number"
                step="any"
                value={dockPrice}
                onChange={(e) => setDockPrice(e.target.value)}
                placeholder="Price"
                className="flex-1 min-w-[78px] px-2 py-2 rounded-lg bg-[#080A0F] border border-[#1E2433] text-xs terminal-mono text-white outline-none"
              />
            )}
            {dockType.includes('stop_limit') && (
              <input
                type="number"
                step="any"
                value={dockLimitPrice}
                onChange={(e) => setDockLimitPrice(e.target.value)}
                placeholder="Limit"
                className="flex-1 min-w-[78px] px-2 py-2 rounded-lg bg-[#080A0F] border border-[#FFA726]/50 text-xs terminal-mono text-white outline-none"
              />
            )}
            <input
              type="number"
              step="any"
              value={dockSL}
              onChange={(e) => setDockSL(e.target.value)}
              placeholder="SL"
              className="w-20 px-2 py-2 rounded-lg bg-[#080A0F] border border-[#FFA726]/70 text-xs terminal-mono text-white text-center outline-none"
            />
            <input
              type="number"
              step="any"
              value={dockTP}
              onChange={(e) => setDockTP(e.target.value)}
              placeholder="TP"
              className="w-20 px-2 py-2 rounded-lg bg-[#080A0F] border border-[#26A69A]/70 text-xs terminal-mono text-white text-center outline-none"
            />
            <button
              type="button"
              onClick={submitDockOrder}
              aria-label={`Place ${dockType.replace(/_/g, ' ')}`}
              className="w-10 h-9 rounded-full bg-[#2196F3] hover:bg-[#1E88E5] text-white flex items-center justify-center shrink-0 cursor-pointer"
            >
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
          {dockError && <div className="text-[11px] text-[#EF5350]">{dockError}</div>}
        </div>
      )}

      {/* One Click Trading Disclaimer Modal (182310 / 182317) */}
      {consentPendingSide && (
        <div className="fixed inset-0 z-50 bg-[#000000] text-white flex flex-col">
          <header className="h-14 bg-[#0B0D12] border-b border-[#1A1F2B] px-3 flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setConsentPendingSide(null)}
              className="p-2 text-slate-300 hover:text-white cursor-pointer"
              aria-label="Cancel one click trading"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <h2 className="text-[15px] font-bold text-white">One Click Trading</h2>
          </header>
          <div className="flex-1 overflow-y-auto p-5 space-y-4 text-[13px] text-slate-300 leading-relaxed">
            <p className="font-semibold text-white">Deriv.com Limited</p>
            <p>
              You are about to activate One Click Trading. By clicking &quot;I Accept these Terms and Conditions&quot; below, you acknowledge that you have read and understood the following terms and conditions, and you agree to be bound hereby.
            </p>
            <p>
              Your order will be executed immediately at the displayed Bid or Ask market price upon a single tap, without an additional confirmation dialog. Fast market volatility may cause slippage or partial fills.
            </p>
            <p>
              You remain solely responsible for verifying your selected lot size, symbol, and account before pressing SELL or BUY.
            </p>
            <label className="pt-3 flex items-center gap-3 cursor-pointer select-none border-t border-[#1A1F2B]">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                className="w-4 h-4 accent-[#2196F3]"
              />
              <span className="text-[13px] font-medium text-white">
                I Accept these Terms and Conditions
              </span>
            </label>
          </div>
          <div className="grid grid-cols-2 border-t border-[#1A1F2B] bg-[#0B0D12] shrink-0">
            <button
              type="button"
              onClick={() => setConsentPendingSide(null)}
              className="py-4 text-xs font-bold uppercase tracking-wider text-slate-300 hover:bg-white/[0.04] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!consentChecked}
              onClick={async () => {
                const side = consentPendingSide;
                setConsentPendingSide(null);
                onAcceptConsent?.();
                await executeOneClickOrder(side);
              }}
              className={`py-4 text-xs font-bold uppercase tracking-wider border-l border-[#1A1F2B] ${
                consentChecked
                  ? 'text-[#2196F3] hover:bg-[#2196F3]/10 cursor-pointer'
                  : 'text-slate-600 cursor-not-allowed'
              }`}
            >
              OK
            </button>
          </div>
        </div>
      )}

      {/* Indicators Modal */}
      {indOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setIndOpen(false)}>
          <div className="w-full max-w-sm bg-[#0B0D12] border border-[#1A1F2B] rounded-2xl p-4 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[#1A1F2B] pb-2">
              <span className="text-sm font-bold">Indicators</span>
              <button type="button" onClick={() => setIndOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(['SMA', 'EMA', 'BB', 'RSI', 'MACD'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => addIndicator(t)}
                  className="px-3 py-1.5 rounded-lg bg-[#141925] hover:bg-[#1D2536] border border-[#263044] text-xs font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-[#2196F3]" /> {t}
                </button>
              ))}
            </div>
            <div className="space-y-2 max-h-56 overflow-y-auto">
              {indicators.map((ind) => (
                <div key={ind.id} className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#080A0F] border border-[#1A1F2B] text-xs">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: ind.color }} />
                    <span className="font-semibold">{ind.type}</span>
                    {ind.type !== 'MACD' && (
                      <input
                        type="number"
                        min={2}
                        max={200}
                        value={ind.period}
                        onChange={(e) => {
                          const p = Math.max(2, Number(e.target.value) || 14);
                          onUpdateIndicators(indicators.map((x) => (x.id === ind.id ? { ...x, period: p } : x)));
                        }}
                        className="w-12 px-1.5 py-0.5 rounded bg-[#141925] text-center terminal-mono text-white outline-none"
                      />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => onUpdateIndicators(indicators.filter((x) => x.id !== ind.id))}
                    className="text-slate-400 hover:text-[#EF5350] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {indicators.length === 0 && (
                <div className="text-xs text-slate-500 text-center py-4">No active indicators. Tap one above to add.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
