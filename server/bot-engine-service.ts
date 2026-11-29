import { query, queryOne, execute, addNotification } from './db.ts';
import { derivWs, type TickData } from './deriv-client.ts';
import {
  placeUnifiedOrder,
  closeOrderById,
  bulkCloseOrders,
  settleVirtualDigitalOrder,
  recoverAndSettleDerivOrder,
  registerBotOrderSettledListener,
} from './trade-execution.ts';
import {
  getActivePredictionForUserEmail,
  getPredictionByIdForUser,
  verifyAndConsumeQuantumPrediction,
} from './routes/quantum.ts';

export interface BotSessionConfig {
  userId: number;
  strategyName: string;
  strategyType?: string;
  symbol: string;
  contractType: string;
  contractSideMode?: 'both' | 'single';
  tradeSide?: string;
  baseStake: number;
  winStep?: number;
  maxWinSteps?: number;
  maxStake?: number;
  sellTickCount?: number;
  sellByCountdown?: boolean;
  maxLosses?: number;
  barrier?: string;
  duration?: number;
  durationUnit?: string;
  candleInterval?: string;
  multiplier?: number;
  growthRate?: number;
  martingale?: number;
  takeProfit?: number;
  stopLoss?: number;
  maxTrades?: number;
  executionMode?: 'virtual' | 'deriv';
  connectedAccountId?: number | null;
  accountMode?: 'real' | 'demo';
  executionSpeed?: 'fast' | 'normal';
  analyserSync?: boolean;
  conditionType?: 'any_tick' | 'last_digit_gte' | 'last_digit_lte' | 'rsi_signal';
  conditionDigit?: number;
  beforeHasIf?: boolean;
  ifLeftVar?: string;
  ifOperator?: 'EQ' | 'NEQ' | 'GT' | 'LT' | 'GTE' | 'LTE';
  ifCompareValue?: string;
  thenPurchase?: string;
  elseEnabled?: boolean;
  elsePurchase?: string;
  restartBuySellOnError?: boolean;
  restartLastTradeOnError?: boolean;
  hasRestartRules?: boolean;
  quantumPredictionId?: string | null;
}

export interface BotJournalEntry {
  id: string;
  time: string;
  type: 'info' | 'stake' | 'bought' | 'profit' | 'loss' | 'warning' | 'session_profit' | 'error';
  text: string;
  symbol?: string;
  contractType?: string;
  side?: string;
  barrier?: string;
}

export interface BotTelemetry {
  running: boolean;
  runId?: string;
  runState?: 'idle' | 'buying' | 'bought' | 'won' | 'lost';
  strategyName: string;
  strategyType: string;
  symbol: string;
  contractType: string;
  baseStake: number;
  currentStake: number;
  martingaleStep: number;
  martingaleFactor: number;
  takeProfit: number;
  stopLoss: number;
  maxTrades: number;
  tickCount: number;
  tradesPlaced: number;
  wins: number;
  losses: number;
  realizedPnl: number;
  startedAt: string;
  lastSignal: string;
  recentPrices: number[];
  accountMode: 'real' | 'demo';
  executionSpeed: 'fast' | 'normal';
  analyserSync: boolean;
  growthRate: number;
  quantumPredictionId?: string | null;
  quantumExpiresAt?: string | null;
  lockedPredictionId?: string | null;
  lockedPredictedDigit?: string | null;
  lockedContractType?: string | null;
  predictionEligibility?: 'VALID' | 'EXPIRED' | 'UNSCANNED';
  journal?: BotJournalEntry[];
}

interface InternalBotSession extends BotTelemetry {
  userId: number;
  userEmail: string;
  runId: string;
  barrier: string;
  duration: number;
  durationUnit: string;
  multiplier: number;
  executionMode: 'virtual' | 'deriv';
  connectedAccountId: number | null;
  unsubscribeTick: (() => void) | null;
  isExecutingTrade: boolean;
  executingStartedAt: number;
  lastTradeAt: number;
  winStreak: number;
  lossStreak: number;
  winStep: number;
  maxWinSteps: number;
  maxStake: number;
  sellTickCount: number;
  sellByCountdown: boolean;
  maxLosses: number;
  consecutiveErrors: number;
  contractSideMode: 'both' | 'single';
  currentTradeSide: string;
  conditionType: 'any_tick' | 'last_digit_gte' | 'last_digit_lte' | 'rsi_signal';
  conditionDigit: number;
  beforeHasIf: boolean;
  ifLeftVar: string;
  ifOperator: 'EQ' | 'NEQ' | 'GT' | 'LT' | 'GTE' | 'LTE';
  ifCompareValue: string;
  thenPurchase: string;
  elseEnabled: boolean;
  elsePurchase: string;
  restartBuySellOnError: boolean;
  restartLastTradeOnError: boolean;
  hasRestartRules: boolean;
  lastProfit: number;
  openOrderId: number | null;
  openOrderMode: 'virtual' | 'deriv' | null;
  openOrderContractType: string | null;
  openOrderOpenedAt: number;
  lastOrphanCheckAt: number;
  openOrderPollTimer: ReturnType<typeof setTimeout> | null;
  settledOrderIds: Set<number>;
  openOrderTickCounts: Map<number, number>;
  quantumPredictionId: string | null;
  quantumExpiresAt: string | null;
  lockedPredictionId: string | null;
  lockedPredictedDigit: string | null;
  lockedContractType: string | null;
  predictionEligibility: 'VALID' | 'EXPIRED' | 'UNSCANNED';
  runState: 'idle' | 'buying' | 'bought' | 'won' | 'lost';
  lastTradeContractType?: string;
  lastTradeSide?: string;
  lastTradeBarrier?: string;
  journal: BotJournalEntry[];
}

function appendJournal(
  session: InternalBotSession,
  type: BotJournalEntry['type'],
  text: string,
  meta?: { symbol?: string; contractType?: string; side?: string; barrier?: string }
): void {
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const hh = String(now.getUTCHours()).padStart(2, '0');
  const mi = String(now.getUTCMinutes()).padStart(2, '0');
  const ss = String(now.getUTCSeconds()).padStart(2, '0');
  session.journal.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    time: `${yyyy}-${mm}-${dd} | ${hh}:${mi}:${ss} GMT`,
    type,
    text,
    ...(meta || {}),
  });
  if (session.journal.length > 80) session.journal.length = 80;
}

const activeSessions = new Map<string, InternalBotSession>();
const closingOrderLocks = new Set<number>();
const botLastPersistAt = new Map<number, number>();

function sessionKey(userId: number, accountMode: 'real' | 'demo' = 'demo'): string {
  return `${userId}:${accountMode === 'real' ? 'real' : 'demo'}`;
}

// Immediately react to any closed bot order without waiting for polling intervals
registerBotOrderSettledListener((closedOrder) => {
  const uid = Number(closedOrder?.user_id || 0);
  const oid = Number(closedOrder?.id || 0);
  if (!uid || !oid) return;
  const mode: 'real' | 'demo' = closedOrder.account_mode === 'real' ? 'real' : 'demo';
  const session = activeSessions.get(sessionKey(uid, mode));
  if (!session || !session.running) return;
  const notes = String(closedOrder.notes || '');
  const belongsToRun =
    session.openOrderId === oid || notes.includes(`run:${session.runId}`);
  if (!belongsToRun) return;
  if (session.settledOrderIds.has(oid)) return;
  session.settledOrderIds.add(oid);
  if (session.openOrderPollTimer) {
    clearTimeout(session.openOrderPollTimer);
    session.openOrderPollTimer = null;
  }
  handleBotTradeSettled(session, Number(closedOrder.pnl || 0));
});

function getLastDigit(price: number, pipSize = 0.01): number {
  const decimals = pipSize < 0.0001 ? 5 : pipSize < 0.001 ? 4 : pipSize < 0.01 ? 3 : 2;
  const s = price.toFixed(decimals);
  return Number(s[s.length - 1] || 0);
}

function flipBotTradeSide(side: string): string {
  const s = String(side || '').toUpperCase();
  if (s === 'CALL' || s === 'RISE' || s === 'CALLE') return 'PUT';
  if (s === 'PUT' || s === 'FALL' || s === 'PUTE') return 'CALL';
  if (s === 'HIGHER') return 'LOWER';
  if (s === 'LOWER') return 'HIGHER';
  if (s === 'DIGITOVER' || s === 'OVER') return 'DIGITUNDER';
  if (s === 'DIGITUNDER' || s === 'UNDER') return 'DIGITOVER';
  if (s === 'DIGITEVEN' || s === 'EVEN') return 'DIGITODD';
  if (s === 'DIGITODD' || s === 'ODD') return 'DIGITEVEN';
  if (s === 'DIGITMATCH' || s === 'MATCH') return 'DIGITDIFF';
  if (s === 'DIGITDIFF' || s === 'DIFF') return 'DIGITMATCH';
  if (s === 'ONETOUCH' || s === 'TOUCH') return 'NOTOUCH';
  if (s === 'NOTOUCH') return 'ONETOUCH';
  if (s === 'EXPIRYRANGE') return 'EXPIRYMISS';
  if (s === 'EXPIRYMISS') return 'EXPIRYRANGE';
  if (s === 'ENDSIN') return 'ENDSOUT';
  if (s === 'ENDSOUT') return 'ENDSIN';
  if (s === 'ASIANU') return 'ASIAND';
  if (s === 'ASIAND') return 'ASIANU';
  if (s === 'RESETCALL') return 'RESETPUT';
  if (s === 'RESETPUT') return 'RESETCALL';
  if (s === 'TICKHIGH') return 'TICKLOW';
  if (s === 'TICKLOW') return 'TICKHIGH';
  if (s === 'RUNHIGH') return 'RUNLOW';
  if (s === 'RUNLOW') return 'RUNHIGH';
  if (s === 'MULTUP' || s === 'BUY') return 'MULTDOWN';
  if (s === 'MULTDOWN' || s === 'SELL') return 'MULTUP';
  return s;
}

function handleBotTradeSettled(session: InternalBotSession, pnl: number): void {
  session.lastProfit = pnl;
  session.openOrderId = null;
  session.openOrderMode = null;
  session.openOrderContractType = null;
  session.openOrderOpenedAt = 0;
  session.openOrderTickCounts.clear();
  session.realizedPnl = Number((session.realizedPnl + pnl).toFixed(2));
  session.runState = pnl >= 0 ? 'won' : 'lost';
  appendJournal(
    session,
    pnl >= 0 ? 'profit' : 'loss',
    pnl >= 0 ? `Profit amount: +${pnl.toFixed(2)} USD` : `Loss amount: ${pnl.toFixed(2)} USD`,
    {
      symbol: session.symbol,
      contractType: session.lastTradeContractType || session.contractType,
      side: session.lastTradeSide || session.currentTradeSide,
      barrier: session.lastTradeBarrier || session.barrier,
    }
  );
  const switched = applyProgressionStake(session, pnl >= 0);
  if (switched) {
    appendJournal(session, 'warning', '3 consecutive losses: switching Buy/Sell side');
  }
  const spStr = Number.isInteger(session.realizedPnl)
    ? String(session.realizedPnl)
    : session.realizedPnl.toFixed(2);
  appendJournal(session, 'session_profit', `Session profit: ${spStr}`);
  derivWs.emitUserEvent(session.userId, 'bot_status', serializeTelemetry(session));

  // Stop immediately when session risk targets are met without waiting on another tick
  let stopReason: string | null = null;
  if (session.takeProfit > 0 && session.realizedPnl >= session.takeProfit) {
    stopReason = `Take Profit target ($${session.takeProfit.toFixed(2)}) reached`;
  } else if (session.stopLoss > 0 && session.realizedPnl <= -session.stopLoss) {
    stopReason = `Stop Loss limit (-$${session.stopLoss.toFixed(2)}) reached`;
  } else if (session.maxLosses > 0 && session.losses >= session.maxLosses) {
    stopReason = `Reached max ${session.maxLosses} losses cap`;
  } else if (session.maxTrades > 0 && session.tradesPlaced >= session.maxTrades) {
    stopReason = `Completed max ${session.maxTrades} bot trades`;
  }
  if (stopReason) {
    const finalReason = stopReason;
    queueMicrotask(() => {
      stopBotSession(session.userId, finalReason, session.accountMode).catch(() => {});
    });
  } else if (session.running) {
    const attemptNext = (retriesLeft = 12) => {
      if (!session.running) return;
      if (session.isExecutingTrade) {
        if (retriesLeft > 0) setTimeout(() => attemptNext(retriesLeft - 1), 60);
        return;
      }
      const latest = derivWs.getLiveTickFast(session.symbol, 5000) || derivWs.getLatestTick(session.symbol);
      if (latest) {
        evaluateAndExecuteBotTick(session, latest).catch(() => {});
        return;
      }
      derivWs
        .getLiveQuote(session.symbol)
        .then((quote) => {
          if (quote && session.running && !session.isExecutingTrade) {
            evaluateAndExecuteBotTick(session, quote).catch(() => {});
          }
        })
        .catch(() => {});
    };
    if (session.executionSpeed === 'fast') {
      setTimeout(() => attemptNext(12), 10);
    } else {
      setTimeout(() => attemptNext(12), 1200);
    }
  }
}

function applyProgressionStake(session: InternalBotSession, won: boolean): boolean {
  const style = session.strategyType.toLowerCase();
  const base = session.baseStake;
  const factor = Math.max(1.0, session.martingaleFactor || 2.0);
  const winStep = Math.max(0, Number(session.winStep || 0));
  const maxWinSteps = Math.max(1, Number(session.maxWinSteps || 3));
  let switchedSide = false;

  if (won) {
    session.wins += 1;
    session.winStreak += 1;
    session.lossStreak = 0;

    if (style.includes('reverse_martingale') || style.includes('reverse martingale')) {
      session.martingaleStep = session.winStreak >= maxWinSteps ? 0 : session.martingaleStep + 1;
      session.currentStake =
        session.martingaleStep === 0
          ? base
          : Number((session.currentStake * (factor > 1 ? factor : 2.0)).toFixed(2));
    } else if (style.includes('reverse_dalembert') || style.includes("reverse d'alembert")) {
      if (style.includes('stat_reset') || style.includes('stat reset')) {
        session.martingaleStep = session.winStreak >= maxWinSteps ? 0 : session.martingaleStep + 1;
        session.currentStake =
          session.martingaleStep === 0 ? base : Number((session.currentStake + (winStep > 0 ? winStep : base)).toFixed(2));
      } else {
        session.martingaleStep += 1;
        session.currentStake = Number((session.currentStake + (winStep > 0 ? winStep : base)).toFixed(2));
      }
    } else if (style.includes('dalembert_stat_reset') || style.includes("d'alembert on stat reset")) {
      if (session.winStreak >= 2) {
        session.martingaleStep = 0;
        session.currentStake = base;
      } else {
        session.martingaleStep = Math.max(0, session.martingaleStep - 1);
        session.currentStake = Number(Math.max(base, session.currentStake - (winStep > 0 ? winStep : base)).toFixed(2));
      }
    } else if (style.includes('dalembert') || style.includes("d'alembert")) {
      session.martingaleStep = Math.max(0, session.martingaleStep - 1);
      session.currentStake = Number(Math.max(base, session.currentStake - (winStep > 0 ? winStep : base)).toFixed(2));
    } else if (style.includes('oscar')) {
      if (session.realizedPnl >= 0) {
        session.martingaleStep = 0;
        session.currentStake = base;
      } else {
        session.martingaleStep += 1;
        session.currentStake = Number((session.currentStake + base).toFixed(2));
      }
    } else if (style.includes('1_3_2_6') || style.includes('1-3-2-6')) {
      const seq = [1, 3, 2, 6];
      const mult = seq[session.winStreak % seq.length];
      session.martingaleStep = session.winStreak % seq.length;
      session.currentStake = Number((base * mult).toFixed(2));
    } else if (winStep > 0 && style === 'xml_block_flow') {
      if (session.winStreak <= maxWinSteps) {
        session.martingaleStep = session.winStreak;
        session.currentStake = Number((base + session.winStreak * winStep).toFixed(2));
      } else {
        session.martingaleStep = 0;
        session.winStreak = 0;
        session.currentStake = base;
      }
    } else {
      session.martingaleStep = 0;
      session.currentStake = base;
    }
  } else {
    session.losses += 1;
    session.winStreak = 0;
    session.lossStreak += 1;

    if (
      !session.lockedPredictionId &&
      !session.analyserSync &&
      session.lossStreak >= 3 &&
      session.contractSideMode === 'both'
    ) {
      session.currentTradeSide = flipBotTradeSide(session.currentTradeSide);
      session.lossStreak = 0;
      switchedSide = true;
    }

    if (style.includes('reverse') || style.includes('1_3_2_6') || style.includes('1-3-2-6')) {
      session.martingaleStep = 0;
      session.currentStake = base;
    } else if (style.includes('oscar')) {
      session.currentStake = Number(Math.max(base, session.currentStake).toFixed(2));
    } else if (style.includes('dalembert') || style.includes("d'alembert")) {
      session.martingaleStep += 1;
      session.currentStake = Number((session.currentStake + (winStep > 0 ? winStep : base)).toFixed(2));
    } else if (style.includes('stat_reset') || style.includes('stat reset')) {
      if (session.martingaleStep >= 4) {
        session.martingaleStep = 0;
        session.currentStake = base;
      } else {
        session.martingaleStep += 1;
        session.currentStake = Number(Math.min(base * 16, session.currentStake * factor).toFixed(2));
      }
    } else if (style === 'xml_block_flow') {
      if (session.hasRestartRules && factor > 1.01) {
        session.martingaleStep += 1;
        session.currentStake = Number(Math.min(base * 16, session.currentStake * factor).toFixed(2));
      } else {
        session.martingaleStep = 0;
        session.currentStake = base;
      }
    } else {
      session.martingaleStep += 1;
      session.currentStake = Number(Math.min(base * 16, session.currentStake * factor).toFixed(2));
    }
  }
  if (session.maxStake > 0 && session.currentStake > session.maxStake) {
    session.currentStake = Number(Math.max(base, session.maxStake).toFixed(2));
  }
  return switchedSide;
}

function evaluateBeforePurchaseRule(session: InternalBotSession, tick: TickData): string | null {
  if (session.lockedPredictionId && session.lockedContractType) {
    return session.lockedContractType;
  }
  if (!session.beforeHasIf) {
    return session.thenPurchase || session.currentTradeSide || session.contractType;
  }
  const key = String(session.ifLeftVar || 'tradeSide').trim().toLowerCase();
  const lastDigit = getLastDigit(tick.quote, tick.pipSize);
  let leftVal: string | number = session.currentTradeSide;
  if (key === 'winstreak') leftVal = session.winStreak;
  else if (key === 'lossstreak') leftVal = session.lossStreak;
  else if (key === 'totalprofit') leftVal = session.realizedPnl;
  else if (key === 'lastprofit') leftVal = session.lastProfit;
  else if (key === 'tick count' || key === 'tick_count' || key === 'tickcount') leftVal = session.tickCount;
  else if (key === 'initialstake' || key === 'initial_stake') leftVal = session.baseStake;
  else if (key === 'nextstake' || key === 'current_stake') leftVal = session.currentStake;
  else if (key === 'profitthreshold' || key === 'take_profit') leftVal = session.takeProfit;
  else if (key === 'lossthreshold' || key === 'stop_loss') leftVal = session.stopLoss;
  else if (key === 'resultiswin') leftVal = session.lastProfit >= 0 ? 'win' : 'loss';
  else if (key === 'lastdigit' || key === 'last_digit') leftVal = lastDigit;
  else if (key === 'tradeside' || key === 'trade_side') leftVal = session.currentTradeSide;

  const rightRaw = String(session.ifCompareValue ?? '').trim();
  const lNum = Number(leftVal);
  const rNum = Number(rightRaw);
  const bothNumeric = rightRaw !== '' && Number.isFinite(lNum) && Number.isFinite(rNum);
  const lStr = String(leftVal).trim().toLowerCase();
  const rStr = rightRaw.toLowerCase();

  let matched = false;
  switch (session.ifOperator) {
    case 'EQ':
      matched = bothNumeric ? lNum === rNum : lStr === rStr;
      break;
    case 'NEQ':
      matched = bothNumeric ? lNum !== rNum : lStr !== rStr;
      break;
    case 'GT':
      matched = bothNumeric ? lNum > rNum : lStr > rStr;
      break;
    case 'LT':
      matched = bothNumeric ? lNum < rNum : lStr < rStr;
      break;
    case 'GTE':
      matched = bothNumeric ? lNum >= rNum : lStr >= rStr;
      break;
    case 'LTE':
      matched = bothNumeric ? lNum <= rNum : lStr <= rStr;
      break;
    default:
      matched = true;
  }

  if (matched) return session.thenPurchase || session.currentTradeSide || session.contractType;
  if (session.elseEnabled) return session.elsePurchase || session.currentTradeSide || session.contractType;
  return null;
}

export function decideBotSide(session: InternalBotSession, latestPrice: number, pipSize: number, explicitLeg?: string) {
  const lockedCt = session.lockedPredictionId && session.lockedContractType ? session.lockedContractType : null;
  const ct = String(lockedCt || explicitLeg || session.currentTradeSide || session.contractType || '').toUpperCase();
  const digit = getLastDigit(latestPrice, pipSize);
  const prices = session.recentPrices;
  const avg5 = prices.length >= 5 ? prices.slice(-5).reduce((a, b) => a + b, 0) / 5 : latestPrice;
  const fixedBarrier =
    session.lockedPredictedDigit !== null && session.lockedPredictedDigit !== undefined && session.lockedPredictedDigit !== ''
      ? String(session.lockedPredictedDigit).trim()
      : String(session.barrier ?? '').trim();

  if (ct === 'ACCU') {
    return {
      contractType: 'ACCU',
      side: 'ACCU',
      barrier: String(session.growthRate || 0.02),
      reason: `Accumulator ${(session.growthRate * 100).toFixed(0)}% growth range @ ${latestPrice.toFixed(2)}`,
    };
  }
  if (ct === 'DIGITOVER') {
    const b = /^\d$/.test(fixedBarrier) ? fixedBarrier : '2';
    return { contractType: 'DIGITOVER', side: 'OVER', barrier: b, reason: `Locked digit -> OVER ${b}` };
  }
  if (ct === 'DIGITUNDER') {
    const b = /^\d$/.test(fixedBarrier) ? fixedBarrier : '7';
    return { contractType: 'DIGITUNDER', side: 'UNDER', barrier: b, reason: `Locked digit -> UNDER ${b}` };
  }
  if (ct === 'DIGITEVEN') {
    return { contractType: 'DIGITEVEN', side: 'EVEN', barrier: fixedBarrier, reason: `Parity scan -> EVEN (last digit ${digit})` };
  }
  if (ct === 'DIGITODD') {
    return { contractType: 'DIGITODD', side: 'ODD', barrier: fixedBarrier, reason: `Parity scan -> ODD (last digit ${digit})` };
  }
  if (ct === 'DIGITDIFF') {
    const b = /^\d$/.test(fixedBarrier) ? fixedBarrier : '0';
    return { contractType: 'DIGITDIFF', side: 'DIFF', barrier: b, reason: `Prediction-locked DIFFERS digit ${b}` };
  }
  if (ct === 'DIGITMATCH') {
    const b = /^\d$/.test(fixedBarrier) ? fixedBarrier : '0';
    return { contractType: 'DIGITMATCH', side: 'MATCH', barrier: b, reason: `Prediction-locked MATCHES digit ${b}` };
  }
  if (ct === 'CALL' || ct === 'PUT') {
    return { contractType: ct, side: ct, barrier: fixedBarrier, reason: `Block tradeSide ${ct} @ ${latestPrice.toFixed(2)}` };
  }
  if (ct === 'HIGHER' || ct === 'LOWER') {
    return {
      contractType: ct,
      side: ct,
      barrier: fixedBarrier || (ct === 'HIGHER' ? '+0.50' : '-0.50'),
      reason: `Block barrier ${ct} @ ${latestPrice.toFixed(2)}`,
    };
  }
  if (ct === 'ONETOUCH' || ct === 'NOTOUCH') {
    return {
      contractType: ct,
      side: ct,
      barrier: fixedBarrier || '+0.50',
      reason: `Touch barrier ${ct} @ ${latestPrice.toFixed(2)}`,
    };
  }
  if (ct === 'EXPIRYRANGE' || ct === 'EXPIRYMISS' || ct === 'ENDSIN' || ct === 'ENDSOUT') {
    return {
      contractType: ct,
      side: ct,
      barrier: fixedBarrier || '+0.50',
      reason: `Range ${ct} @ ${latestPrice.toFixed(2)}`,
    };
  }
  if (ct === 'ASIANU' || ct === 'ASIAND' || ct === 'RESETCALL' || ct === 'RESETPUT' || ct === 'TICKHIGH' || ct === 'TICKLOW' || ct === 'RUNHIGH' || ct === 'RUNLOW') {
    return {
      contractType: ct,
      side: ct,
      barrier: fixedBarrier,
      reason: `Block strategy ${ct} @ ${latestPrice.toFixed(2)}`,
    };
  }
  if (ct === 'MULTUP' || ct === 'MULTDOWN') {
    const bullish = ct === 'MULTUP' ? true : latestPrice >= avg5;
    const chosen = ct === 'MULTUP' || ct === 'MULTDOWN' ? ct : bullish ? 'MULTUP' : 'MULTDOWN';
    return { contractType: chosen, side: chosen === 'MULTUP' ? 'BUY' : 'SELL', barrier: fixedBarrier, reason: `Trend ${latestPrice.toFixed(2)} vs SMA5 ${avg5.toFixed(2)} -> ${chosen}` };
  }
  const fallbackDigit = /^\d$/.test(fixedBarrier) ? fixedBarrier : '0';
  return { contractType: 'DIGITMATCH', side: 'MATCH', barrier: fallbackDigit, reason: `Default MATCH ${fallbackDigit}` };
}

async function evaluateAndExecuteBotTick(session: InternalBotSession, tick: TickData): Promise<void> {
  if (!session.running) return;
  session.tickCount += 1;
  session.recentPrices.push(tick.quote);
  if (session.recentPrices.length > 20) session.recentPrices.shift();

  // Fast in-memory open order tracking eliminates redundant per-tick DB queries
  if (session.openOrderId !== null) {
    const oid = session.openOrderId;
    if (session.settledOrderIds.has(oid)) {
      session.openOrderId = null;
      session.openOrderMode = null;
      session.openOrderContractType = null;
      session.openOrderOpenedAt = 0;
    } else {
      const orderTickAge = (session.openOrderTickCounts.get(oid) || 0) + 1;
      session.openOrderTickCounts.set(oid, orderTickAge);
      const oct = String(session.openOrderContractType || session.contractType || '').toUpperCase();

      if (session.openOrderMode === 'deriv') {
        if (session.sellByCountdown && session.sellTickCount > 0 && orderTickAge >= session.sellTickCount && !closingOrderLocks.has(oid)) {
          closingOrderLocks.add(oid);
          closeOrderById(oid, session.userId)
            .finally(() => closingOrderLocks.delete(oid))
            .catch(() => {});
        }
        return;
      }

      if (!['MULTUP', 'MULTDOWN', 'ACCU'].includes(oct)) {
        // Virtual digital contracts settle cleanly on exact Deriv tick count arrival
        if (
          session.durationUnit.toLowerCase() === 't' &&
          orderTickAge >= session.duration &&
          !closingOrderLocks.has(oid)
        ) {
          closingOrderLocks.add(oid);
          settleVirtualDigitalOrder(oid)
            .finally(() => closingOrderLocks.delete(oid))
            .catch(() => {});
        }
        return;
      }

      const openBotOrders = await query<any>(
        `SELECT id, user_id, symbol, contract_type, execution_mode, deriv_contract_id, stake, multiplier, entry_price, barrier, sl_usd, tp_usd, opened_at
         FROM virtual_orders
         WHERE id = $1 AND status = 'OPEN'`,
        [oid]
      );
      if (openBotOrders.length === 0) {
        session.openOrderId = null;
        session.openOrderMode = null;
        session.openOrderContractType = null;
        session.openOrderOpenedAt = 0;
      } else {
        for (const order of openBotOrders) {
          if (closingOrderLocks.has(oid) || session.settledOrderIds.has(oid)) continue;
          const nowMs = Date.now();
          const shouldPersist = nowMs - (botLastPersistAt.get(oid) || 0) >= 3000;

          if (oct === 'ACCU') {
            const growthRate = Math.min(0.05, Math.max(0.01, Number(order.barrier || session.growthRate || 0.02)));
            const elapsedTicks = Math.max(
              orderTickAge,
              Math.floor((Date.now() - new Date(order.opened_at).getTime()) / 1000)
            );
            const knockoutChance = Math.min(0.12, growthRate * 1.4);
            if (elapsedTicks >= 2 && Math.random() < knockoutChance) {
              closingOrderLocks.add(oid);
              botLastPersistAt.delete(oid);
              await execute('UPDATE virtual_orders SET current_price = $1, pnl = $2 WHERE id = $3', [
                tick.quote,
                -Number(order.stake),
                oid,
              ]).catch(() => {});
              closeOrderById(oid, session.userId)
                .finally(() => closingOrderLocks.delete(oid))
                .catch(() => {});
              continue;
            }

            const accruedPnl = Number((order.stake * (Math.pow(1 + growthRate, elapsedTicks) - 1)).toFixed(2));
            if (shouldPersist) {
              botLastPersistAt.set(oid, nowMs);
              execute('UPDATE virtual_orders SET current_price = $1, pnl = $2 WHERE id = $3', [
                tick.quote,
                accruedPnl,
                oid,
              ]).catch(() => {});
            }
            derivWs.emitUserEvent(session.userId, 'order_updated', {
              id: oid,
              current_price: tick.quote,
              pnl: accruedPnl,
            });

            const countdownReached =
              session.sellByCountdown && session.sellTickCount > 0 && elapsedTicks >= session.sellTickCount;
            const defaultTargetReached =
              !(session.sellByCountdown && session.sellTickCount > 0) && elapsedTicks >= 3;
            if (
              countdownReached ||
              defaultTargetReached ||
              accruedPnl >= Number(order.tp_usd || order.stake * 0.15)
            ) {
              closingOrderLocks.add(oid);
              botLastPersistAt.delete(oid);
              closeOrderById(oid, session.userId)
                .finally(() => closingOrderLocks.delete(oid))
                .catch(() => {});
            }
            continue;
          }

          if (!['MULTUP', 'MULTDOWN'].includes(oct)) continue;

          const isUp = oct === 'MULTUP';
          const pctDiff = (tick.quote - order.entry_price) / (order.entry_price || 1);
          const directional = isUp ? pctDiff : -pctDiff;
          const livePnl = Number(Math.max(-order.stake, directional * order.stake * order.multiplier).toFixed(2));
          if (shouldPersist) {
            botLastPersistAt.set(oid, nowMs);
            execute('UPDATE virtual_orders SET current_price = $1, pnl = $2 WHERE id = $3', [tick.quote, livePnl, oid]).catch(() => {});
          }
          derivWs.emitUserEvent(session.userId, 'order_updated', {
            id: oid,
            current_price: tick.quote,
            pnl: livePnl,
          });

          const hitTp = order.tp_usd && livePnl >= Number(order.tp_usd);
          const hitSl = order.sl_usd && livePnl <= -Number(order.sl_usd);
          const hitCountdown = session.sellByCountdown && session.sellTickCount > 0 && orderTickAge >= session.sellTickCount;
          if (hitTp || hitSl || hitCountdown) {
            closingOrderLocks.add(oid);
            botLastPersistAt.delete(oid);
            closeOrderById(oid, session.userId)
              .finally(() => closingOrderLocks.delete(oid))
              .catch(() => {});
          }
        }
        return;
      }
    }
  }

  if (session.takeProfit > 0 && session.realizedPnl >= session.takeProfit) {
    await stopBotSession(session.userId, `Take Profit target ($${session.takeProfit.toFixed(2)}) reached`, session.accountMode);
    return;
  }
  if (session.stopLoss > 0 && session.realizedPnl <= -session.stopLoss) {
    await stopBotSession(session.userId, `Stop Loss limit (-$${session.stopLoss.toFixed(2)}) reached`, session.accountMode);
    return;
  }
  if (session.maxLosses > 0 && session.losses >= session.maxLosses) {
    await stopBotSession(session.userId, `Reached max ${session.maxLosses} losses cap`, session.accountMode);
    return;
  }
  if (session.maxTrades > 0 && session.tradesPlaced >= session.maxTrades) {
    await stopBotSession(session.userId, `Completed max ${session.maxTrades} bot trades`, session.accountMode);
    return;
  }

  if (session.isExecutingTrade) {
    if (Date.now() - session.executingStartedAt < 18000) return;
    session.isExecutingTrade = false;
  }
  if (session.executionSpeed === 'normal' && Date.now() - session.lastTradeAt < 1200) {
    return;
  }

  // Lightweight periodic orphan DB safety check (every 12s) instead of querying on every tick
  if (Date.now() - session.lastOrphanCheckAt >= 12000) {
    session.lastOrphanCheckAt = Date.now();
    const stillOpen = await queryOne<{ id: number; execution_mode: string; contract_type: string; opened_at: string }>(
      "SELECT id, execution_mode, contract_type, opened_at FROM virtual_orders WHERE user_id = $1 AND account_mode = $2 AND status = 'OPEN' AND source = 'bot' ORDER BY id ASC LIMIT 1",
      [session.userId, session.accountMode]
    );
    if (stillOpen) {
      session.openOrderId = Number(stillOpen.id);
      session.openOrderMode = stillOpen.execution_mode === 'deriv' ? 'deriv' : 'virtual';
      session.openOrderContractType = String(stillOpen.contract_type || '');
      session.openOrderOpenedAt = new Date(stillOpen.opened_at).getTime();
      const ageMs = Date.now() - session.openOrderOpenedAt;
      const unitSec = session.durationUnit === 'm' ? 60 : session.durationUnit === 'h' ? 3600 : 1;
      const expectedMs =
        session.durationUnit.toLowerCase() === 't'
          ? Math.max(3000, session.duration * 1500)
          : Math.max(5000, session.duration * unitSec * 1000);
      if (ageMs >= expectedMs + 6000) {
        if (stillOpen.execution_mode === 'deriv') {
          recoverAndSettleDerivOrder(Number(stillOpen.id)).catch(() => {});
        } else {
          settleVirtualDigitalOrder(Number(stillOpen.id)).catch(() => {});
        }
      }
      return;
    }
  }

  if (!session.analyserSync) {
    const ld = getLastDigit(tick.quote, tick.pipSize);
    if (session.conditionType === 'last_digit_gte' && ld < session.conditionDigit) return;
    if (session.conditionType === 'last_digit_lte' && ld > session.conditionDigit) return;
  }

  const explicitPurchaseLeg = evaluateBeforePurchaseRule(session, tick);
  if (!explicitPurchaseLeg) {
    return;
  }

  session.isExecutingTrade = true;
  session.executingStartedAt = Date.now();
  session.runState = 'buying';
  try {
    const targetSymbol = session.symbol;
    let decision = decideBotSide(session, tick.quote, tick.pipSize, explicitPurchaseLeg);
    const duration = session.duration;
    const durationUnit = session.durationUnit;

    // Strictly enforce locked Quantum Analyser prediction with ZERO digit substitution or contract flipping
    let linkedPredictionId: string | null = null;
    let hasFreshAnalyserPrediction = false;
    let resolvedOriginalDigit: string | null = session.lockedPredictedDigit ?? null;
    let resolvedOriginalContract: string | null = session.lockedContractType ?? decision.contractType;

    if (session.lockedPredictionId) {
      const exactPred = await getPredictionByIdForUser({
        userId: session.userId,
        userEmail: session.userEmail,
        predictionId: session.lockedPredictionId,
      });

      if (!exactPred || exactPred.execution_eligibility === 'EXPIRED') {
        session.predictionEligibility = 'EXPIRED';
        const preservedDigit = exactPred?.barrier ?? session.lockedPredictedDigit ?? session.barrier;
        const preservedCt = exactPred?.contract_type ?? session.lockedContractType ?? session.contractType;
        appendJournal(
          session,
          'error',
          `Prediction ${session.lockedPredictionId} (${preservedCt} ${preservedDigit}) EXPIRED after 5 minutes. Halting execution without substituting digit.`
        );
        await stopBotSession(
          session.userId,
          `Quantum prediction ${session.lockedPredictionId} EXPIRED (> 5 minutes)`,
          session.accountMode
        );
        return;
      }

      linkedPredictionId = exactPred.prediction_id;
      hasFreshAnalyserPrediction = true;
      session.predictionEligibility = 'VALID';
      session.quantumPredictionId = exactPred.prediction_id;
      session.quantumExpiresAt = exactPred.expires_at;

      const exactCt = String(exactPred.contract_type || decision.contractType).toUpperCase().trim();
      const exactDigit =
        exactPred.barrier !== null && exactPred.barrier !== undefined && String(exactPred.barrier).trim() !== ''
          ? String(exactPred.barrier).trim()
          : String(session.lockedPredictedDigit ?? session.barrier ?? '').trim();

      resolvedOriginalDigit = exactDigit;
      resolvedOriginalContract = exactCt;
      session.lockedPredictedDigit = exactDigit;
      session.lockedContractType = exactCt;

      decision = {
        ...decision,
        contractType: exactCt,
        side:
          exactCt === 'DIGITMATCH'
            ? 'MATCH'
            : exactCt === 'DIGITDIFF'
              ? 'DIFF'
              : exactCt === 'DIGITOVER'
                ? 'OVER'
                : exactCt === 'DIGITUNDER'
                  ? 'UNDER'
                  : exactCt === 'DIGITEVEN'
                    ? 'EVEN'
                    : exactCt === 'DIGITODD'
                      ? 'ODD'
                      : exactCt === 'MULTUP'
                        ? 'BUY'
                        : exactCt === 'MULTDOWN'
                          ? 'SELL'
                          : exactCt,
        barrier: exactDigit,
      };

      verifyAndConsumeQuantumPrediction(
        session.userId,
        exactPred.prediction_id,
        true,
        session.userEmail
      ).catch(() => {});
    } else if (session.analyserSync) {
      // Check if an active <5m scan exists right now for this email without replacing any previously locked ID
      const activeQp = await getActivePredictionForUserEmail({
        userId: session.userId,
        userEmail: session.userEmail,
        symbol: session.symbol,
      }).catch(() => null);
      if (activeQp) {
        const exactCt = String(activeQp.contract_type || decision.contractType).toUpperCase().trim();
        const exactDigit =
          activeQp.barrier !== null && activeQp.barrier !== undefined && String(activeQp.barrier).trim() !== ''
            ? String(activeQp.barrier).trim()
            : String(session.barrier ?? '').trim();

        linkedPredictionId = activeQp.prediction_id;
        hasFreshAnalyserPrediction = true;
        session.lockedPredictionId = activeQp.prediction_id;
        session.lockedPredictedDigit = exactDigit;
        session.lockedContractType = exactCt;
        session.predictionEligibility = 'VALID';
        session.quantumPredictionId = activeQp.prediction_id;
        session.quantumExpiresAt = activeQp.expires_at;
        session.contractSideMode = 'single';
        session.contractType = exactCt;
        session.currentTradeSide = exactCt;
        session.barrier = exactDigit;

        resolvedOriginalDigit = exactDigit;
        resolvedOriginalContract = exactCt;
        decision = {
          ...decision,
          contractType: exactCt,
          side:
            exactCt === 'DIGITMATCH'
              ? 'MATCH'
              : exactCt === 'DIGITDIFF'
                ? 'DIFF'
                : exactCt === 'DIGITOVER'
                  ? 'OVER'
                  : exactCt === 'DIGITUNDER'
                    ? 'UNDER'
                    : exactCt === 'DIGITEVEN'
                      ? 'EVEN'
                      : exactCt === 'DIGITODD'
                        ? 'ODD'
                        : exactCt === 'MULTUP'
                          ? 'BUY'
                          : exactCt === 'MULTDOWN'
                            ? 'SELL'
                            : exactCt,
          barrier: exactDigit,
        };
        verifyAndConsumeQuantumPrediction(
          session.userId,
          activeQp.prediction_id,
          true,
          session.userEmail
        ).catch(() => {});
      } else {
        session.predictionEligibility = 'UNSCANNED';
      }
    }

    const effectiveBarrier =
      decision.barrier ||
      (decision.contractType !== 'ACCU' && resolvedOriginalDigit ? resolvedOriginalDigit : '');

    session.lastTradeContractType = decision.contractType;
    session.lastTradeSide = decision.side;
    session.lastTradeBarrier = effectiveBarrier;
    session.lastSignal = `${decision.contractType}${effectiveBarrier ? ` ${effectiveBarrier}` : ''} @ ${tick.quote.toFixed(2)}`;
    appendJournal(session, 'stake', 'Trade info', {
      symbol: targetSymbol,
      contractType: decision.contractType,
      side: decision.side,
      barrier: effectiveBarrier,
    });
    derivWs.emitUserEvent(session.userId, 'bot_status', serializeTelemetry(session));

    const order = await placeUnifiedOrder({
      userId: session.userId,
      symbol: targetSymbol,
      side: decision.side,
      contractType: decision.contractType,
      stake: session.currentStake,
      lots: Number((session.currentStake / 100).toFixed(2)),
      multiplier: session.multiplier,
      growthRate: session.growthRate,
      slUsd: decision.contractType.startsWith('MULT') ? Number((session.currentStake * 0.5).toFixed(2)) : null,
      tpUsd:
        decision.contractType === 'ACCU'
          ? Number((session.currentStake * 0.16).toFixed(2))
          : decision.contractType.startsWith('MULT')
            ? Number((session.currentStake * 1.0).toFixed(2))
            : null,
      barrier: effectiveBarrier,
      originalPredictedDigit:
        resolvedOriginalDigit ??
        (/^\d$/.test(String(effectiveBarrier || '').trim()) ? String(effectiveBarrier).trim() : null),
      originalContractType: resolvedOriginalContract || decision.contractType,
      duration,
      durationUnit,
      executionMode: session.executionMode,
      connectedAccountId: session.connectedAccountId,
      accountMode: session.accountMode,
      strategyKey: session.strategyType,
      isAnalyserSynced: hasFreshAnalyserPrediction,
      quantumPredictionId: linkedPredictionId,
      notes: hasFreshAnalyserPrediction ? `run:${session.runId}` : `run:${session.runId} | no_fresh_analyser`,
      source: 'bot',
    });

    session.lastTradeAt = Date.now();
    session.tradesPlaced += 1;
    session.consecutiveErrors = 0;
    session.openOrderId = Number(order.id);
    session.openOrderMode = order.execution_mode === 'deriv' ? 'deriv' : 'virtual';
    session.openOrderContractType = decision.contractType;
    session.openOrderOpenedAt = Date.now();
    session.runState = 'bought';
    appendJournal(
      session,
      'bought',
      `Bought: Contract purchased (ID: ${order.deriv_contract_id || order.id})`,
      {
        symbol: targetSymbol,
        contractType: decision.contractType,
        side: decision.side,
        barrier: effectiveBarrier,
      }
    );
    derivWs.emitUserEvent(session.userId, 'bot_order_opened', {
      order,
      telemetry: serializeTelemetry(session),
    });

    if (order.execution_mode === 'deriv' || !['MULTUP', 'MULTDOWN', 'ACCU'].includes(decision.contractType)) {
      const orderIdNum = Number(order.id);
      const isVirtualOrder = order.execution_mode === 'virtual';
      const unitSec = durationUnit === 'm' ? 60 : durationUnit === 'h' ? 3600 : 1;
      const watchdogMs = isVirtualOrder
        ? durationUnit.toLowerCase() === 't'
          ? Math.max(2500, duration * 1500 + 1500)
          : Math.max(3000, duration * unitSec * 1000 + 2500)
        : durationUnit.toLowerCase() === 't'
          ? Math.max(5500, duration * 2500 + 3000)
          : Math.max(7000, duration * unitSec * 1000 + 4000);
      if (session.openOrderPollTimer) {
        clearTimeout(session.openOrderPollTimer);
        session.openOrderPollTimer = null;
      }
      session.openOrderPollTimer = setTimeout(async () => {
        session.openOrderPollTimer = null;
        if (!session.running || session.settledOrderIds.has(orderIdNum)) return;
        try {
          const row = await queryOne<{ status: string; pnl: number; execution_mode: string }>(
            'SELECT status, pnl, execution_mode FROM virtual_orders WHERE id = $1',
            [orderIdNum]
          );
          if (!row || row.status === 'CLOSED') {
            if (row && session.running && !session.settledOrderIds.has(orderIdNum)) {
              session.settledOrderIds.add(orderIdNum);
              handleBotTradeSettled(session, Number(row.pnl || 0));
            }
            return;
          }
          if (row.execution_mode === 'deriv') {
            await recoverAndSettleDerivOrder(orderIdNum).catch(() => {});
          } else {
            await settleVirtualDigitalOrder(orderIdNum).catch(() => {});
          }
        } catch {
          // ignore transient watchdog failure
        }
      }, watchdogMs);
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Execution paused';
    const low = rawMsg.toLowerCase();
    const isInsuff = low.includes('insufficient');
    const isFatalAuth =
      low.includes('token') ||
      low.includes('reconnect') ||
      low.includes('suspended') ||
      low.includes('otp') ||
      low.includes('unauthorized') ||
      low.includes('authorization') ||
      low.includes('invalid') ||
      low.includes('rejected') ||
      low.includes('expired') ||
      low.includes('no active connected') ||
      low.includes('market is closed') ||
      low.includes('cannot be purchased');
    session.consecutiveErrors += 1;
    if (session.running) {
      session.runState = 'idle';
    }
    session.lastSignal = isInsuff
      ? 'Your account balance is insufficient to buy this contract.'
      : rawMsg;
    appendJournal(session, 'error', session.lastSignal);
    derivWs.emitUserEvent(session.userId, 'bot_status', serializeTelemetry(session));
    if (!session.restartLastTradeOnError || isInsuff || isFatalAuth || session.consecutiveErrors >= 3) {
      await stopBotSession(session.userId, session.lastSignal, session.accountMode);
    }
  } finally {
    session.isExecutingTrade = false;
    session.executingStartedAt = 0;
  }
}

function serializeTelemetry(s: InternalBotSession): BotTelemetry {
  return {
    running: s.running,
    runId: s.runId,
    runState: s.runState,
    strategyName: s.strategyName,
    strategyType: s.strategyType,
    symbol: s.symbol,
    contractType: s.contractType,
    baseStake: s.baseStake,
    currentStake: s.currentStake,
    martingaleStep: s.martingaleStep,
    martingaleFactor: s.martingaleFactor,
    takeProfit: s.takeProfit,
    stopLoss: s.stopLoss,
    maxTrades: s.maxTrades,
    tickCount: s.tickCount,
    tradesPlaced: s.tradesPlaced,
    wins: s.wins,
    losses: s.losses,
    realizedPnl: s.realizedPnl,
    startedAt: s.startedAt,
    lastSignal: s.lastSignal,
    recentPrices: s.recentPrices,
    accountMode: s.accountMode,
    executionSpeed: s.executionSpeed,
    analyserSync: s.analyserSync,
    growthRate: s.growthRate,
    quantumPredictionId: s.quantumPredictionId,
    quantumExpiresAt: s.quantumExpiresAt,
    lockedPredictionId: s.lockedPredictionId,
    lockedPredictedDigit: s.lockedPredictedDigit,
    lockedContractType: s.lockedContractType,
    predictionEligibility: s.predictionEligibility,
    journal: s.journal,
  };
}

export async function startBotSession(cfg: BotSessionConfig): Promise<BotTelemetry> {
  const userRow = await queryOne<{
    email: string;
    status: string;
    trading_suspended: boolean;
    role: string;
    real_wallets_json: string | null;
    demo_wallets_json: string | null;
  }>(
    'SELECT email, role, status, COALESCE(trading_suspended, FALSE) as trading_suspended, real_wallets_json, demo_wallets_json FROM users WHERE id = $1',
    [cfg.userId]
  );
  if (!userRow || userRow.status !== 'active') {
    throw new Error('Account is inactive or suspended.');
  }
  if (userRow.role === 'owner' || userRow.role === 'admin') {
    throw new Error('Administrator accounts cannot run trading bots.');
  }
  if (userRow.trading_suspended) {
    throw new Error('Trading is currently frozen on your account by Administrator controls.');
  }

  const targetMode: 'real' | 'demo' = cfg.accountMode === 'real' ? 'real' : 'demo';
  const sKey = sessionKey(cfg.userId, targetMode);
  if (activeSessions.has(sKey)) {
    await stopBotSession(cfg.userId, 'Replaced by new bot run', targetMode);
  }
  // Settle any orphaned OPEN bot orders in this specific mode from an interrupted run
  const orphanBotOrder = await queryOne<{ id: number }>(
    "SELECT id FROM virtual_orders WHERE user_id = $1 AND account_mode = $2 AND status = 'OPEN' AND source = 'bot' LIMIT 1",
    [cfg.userId, targetMode]
  );
  if (orphanBotOrder) {
    await bulkCloseOrders(cfg.userId, 'bot', targetMode).catch(() => {});
  }

  derivWs.ensureSymbolSubscribed(cfg.symbol).catch(() => {});
  const bufferedPrices = derivWs.getSparkline(cfg.symbol, 25);
  const immediateQuote = derivWs.getLiveTickFast(cfg.symbol, 5000) || derivWs.getLatestTick(cfg.symbol);
  const seedPrices =
    bufferedPrices.length >= 10
      ? bufferedPrices
      : immediateQuote
        ? (derivWs.fetchTickHistory(cfg.symbol, 25).catch(() => []), bufferedPrices)
        : await Promise.race([
            derivWs.fetchTickHistory(cfg.symbol, 25).catch(() => bufferedPrices),
            new Promise<number[]>((resolve) => setTimeout(() => resolve(bufferedPrices), 250)),
          ]);
  const latestTick = immediateQuote || derivWs.getLatestTick(cfg.symbol) || {
    symbol: cfg.symbol,
    quote: seedPrices[seedPrices.length - 1] || 1000,
    bid: seedPrices[seedPrices.length - 1] || 1000,
    ask: seedPrices[seedPrices.length - 1] || 1000,
    epoch: Math.floor(Date.now() / 1000),
    pipSize: 0.01,
  };

  const targetIsVirtual = targetMode === 'demo';
  let modeDbLocked = false;
  try {
    const parsedWallet = JSON.parse(
      (targetMode === 'real' ? userRow.real_wallets_json : userRow.demo_wallets_json) || '{}'
    );
    modeDbLocked = Boolean(parsedWallet?.db_locked);
  } catch {
    modeDbLocked = false;
  }

  let resolvedConnectedAccountId: number | null = cfg.connectedAccountId || null;
  let resolvedDerivLoginId: string | null = null;
  let resolvedIsDbLocked = modeDbLocked;

  const matchingAcc = resolvedConnectedAccountId
    ? await queryOne<{ id: number; deriv_login_id: string; balance_locked_by_admin: boolean }>(
        `SELECT id, deriv_login_id, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin
         FROM connected_accounts
         WHERE id = $1 AND user_id = $2 AND is_virtual = $3 AND (platform = 'deriv' OR platform IS NULL) AND status = 'active'`,
        [resolvedConnectedAccountId, cfg.userId, targetIsVirtual]
      )
    : await queryOne<{ id: number; deriv_login_id: string; balance_locked_by_admin: boolean }>(
        `SELECT id, deriv_login_id, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin
         FROM connected_accounts
         WHERE user_id = $1 AND is_virtual = $2 AND (platform = 'deriv' OR platform IS NULL) AND status = 'active'
         ORDER BY COALESCE(balance_locked_by_admin, FALSE) ASC, id ASC
         LIMIT 1`,
        [cfg.userId, targetIsVirtual]
      );

  if (matchingAcc) {
    resolvedConnectedAccountId = matchingAcc.id;
    resolvedDerivLoginId = matchingAcc.deriv_login_id;
    resolvedIsDbLocked = modeDbLocked || Boolean(matchingAcc.balance_locked_by_admin);
  }

  const resolvedExecutionMode: 'virtual' | 'deriv' =
    matchingAcc && !resolvedIsDbLocked ? 'deriv' : 'virtual';

  const normalizedEmail = String(userRow.email || '').trim().toLowerCase();
  const requestedPredId = cfg.quantumPredictionId ? String(cfg.quantumPredictionId).trim() : null;
  let initialLockedPred: Awaited<ReturnType<typeof getActivePredictionForUserEmail>> | null = null;
  let initialEligibility: 'VALID' | 'EXPIRED' | 'UNSCANNED' = 'UNSCANNED';

  if (requestedPredId) {
    const exactPred = await getPredictionByIdForUser({
      userId: cfg.userId,
      userEmail: normalizedEmail,
      predictionId: requestedPredId,
    });
    if (!exactPred) {
      throw new Error('Quantum prediction record not found for your account.');
    }
    if (exactPred.execution_eligibility === 'EXPIRED') {
      throw new Error(
        `Prediction ${exactPred.prediction_id} (${exactPred.contract_type} ${exactPred.barrier}) has EXPIRED after 5 minutes. Run a new Quantum scan.`
      );
    }
    initialLockedPred = exactPred;
    initialEligibility = 'VALID';
  } else if (cfg.analyserSync) {
    initialLockedPred = await getActivePredictionForUserEmail({
      userId: cfg.userId,
      userEmail: normalizedEmail,
      symbol: cfg.symbol,
    }).catch(() => null);
    initialEligibility = initialLockedPred ? 'VALID' : 'UNSCANNED';
  }

  const rawCt = String(
    initialLockedPred?.contract_type || cfg.contractType || ''
  )
    .toUpperCase()
    .trim();
  const normalizedCt = !rawCt || rawCt === 'BOTH' ? 'DIGITMATCH' : rawCt;
  const rawSide = String(
    initialLockedPred?.contract_type || cfg.tradeSide || cfg.thenPurchase || normalizedCt
  )
    .toUpperCase()
    .trim();
  const initialTradeSide = !rawSide || rawSide === 'BOTH' ? normalizedCt : rawSide;
  const normalizedSideMode: 'both' | 'single' = initialLockedPred
    ? 'single'
    : String(cfg.contractSideMode || '').trim().toLowerCase() === 'single'
      ? 'single'
      : 'both';
  const lockedBarrier =
    initialLockedPred?.barrier !== undefined &&
    initialLockedPred?.barrier !== null &&
    String(initialLockedPred.barrier).trim() !== ''
      ? String(initialLockedPred.barrier).trim()
      : null;
  const effectiveSymbol = requestedPredId && initialLockedPred?.instrument ? initialLockedPred.instrument : cfg.symbol;
  const effectiveBarrier = lockedBarrier ?? (cfg.barrier ?? '0');

  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const rawStake = Number(cfg.baseStake);
  const clampedStake = Number(Math.max(0.35, Number.isFinite(rawStake) && rawStake > 0 ? rawStake : 1).toFixed(2));
  const safeMartingale = Number.isFinite(Number(cfg.martingale)) && Number(cfg.martingale) > 0 ? Number(cfg.martingale) : 2.0;
  const safeTakeProfit = Number.isFinite(Number(cfg.takeProfit)) && Number(cfg.takeProfit) >= 0 ? Number(cfg.takeProfit) : 0;
  const safeStopLoss = Number.isFinite(Number(cfg.stopLoss)) && Number(cfg.stopLoss) >= 0 ? Number(cfg.stopLoss) : 0;
  const safeMaxTrades = Number.isFinite(Number(cfg.maxTrades)) && Number(cfg.maxTrades) > 0 ? Number(cfg.maxTrades) : 50;

  const session: InternalBotSession = {
    userId: cfg.userId,
    userEmail: normalizedEmail,
    runId,
    running: true,
    strategyName: cfg.strategyName || 'Deriv Bot',
    strategyType: cfg.strategyType || 'Martingale',
    symbol: effectiveSymbol,
    contractType: normalizedCt,
    baseStake: clampedStake,
    currentStake: clampedStake,
    martingaleStep: 0,
    martingaleFactor: safeMartingale,
    takeProfit: safeTakeProfit,
    stopLoss: safeStopLoss,
    maxTrades: safeMaxTrades,
    tickCount: 0,
    tradesPlaced: 0,
    wins: 0,
    losses: 0,
    realizedPnl: 0,
    startedAt: new Date().toISOString(),
    lastSignal: initialLockedPred
      ? `Locked ${initialLockedPred.contract_type} ${effectiveBarrier} (${initialLockedPred.prediction_id})`
      : 'Evaluating entry signal',
    recentPrices: seedPrices.slice(-20),
    barrier: effectiveBarrier,
    duration: Number.isFinite(Number(cfg.duration)) && Number(cfg.duration) > 0 ? Number(cfg.duration) : 1,
    durationUnit: cfg.durationUnit || 't',
    multiplier: Number.isFinite(Number(cfg.multiplier)) && Number(cfg.multiplier) > 0 ? Number(cfg.multiplier) : 100,
    growthRate: Number.isFinite(Number(cfg.growthRate)) && Number(cfg.growthRate) > 0 ? Number(cfg.growthRate) : 0.02,
    executionMode: resolvedExecutionMode,
    connectedAccountId: resolvedConnectedAccountId,
    accountMode: targetMode,
    executionSpeed: cfg.executionSpeed === 'normal' ? 'normal' : 'fast',
    analyserSync: Boolean(cfg.analyserSync ?? initialLockedPred?.prediction_id),
    unsubscribeTick: null,
    isExecutingTrade: false,
    executingStartedAt: 0,
    lastTradeAt: 0,
    winStreak: 0,
    lossStreak: 0,
    winStep: Number(cfg.winStep || 0),
    maxWinSteps: Number(cfg.maxWinSteps || 3),
    maxStake: Number(cfg.maxStake || 0),
    sellTickCount: Number(cfg.sellTickCount || 0),
    sellByCountdown: Boolean(cfg.sellByCountdown),
    maxLosses: Number(cfg.maxLosses || 0),
    consecutiveErrors: 0,
    contractSideMode: normalizedSideMode,
    currentTradeSide: initialTradeSide,
    conditionType: cfg.conditionType || 'any_tick',
    conditionDigit: Number(cfg.conditionDigit ?? 2),
    beforeHasIf: initialLockedPred ? false : Boolean(cfg.beforeHasIf),
    ifLeftVar: String(cfg.ifLeftVar || 'tradeSide'),
    ifOperator: cfg.ifOperator || 'EQ',
    ifCompareValue: String(cfg.ifCompareValue ?? 'CALL'),
    thenPurchase: initialLockedPred ? normalizedCt : String(cfg.thenPurchase || initialTradeSide).toUpperCase(),
    elseEnabled: initialLockedPred ? false : Boolean(cfg.elseEnabled),
    elsePurchase: initialLockedPred
      ? normalizedCt
      : String(cfg.elsePurchase || flipBotTradeSide(initialTradeSide)).toUpperCase(),
    restartBuySellOnError: Boolean(cfg.restartBuySellOnError),
    restartLastTradeOnError: cfg.restartLastTradeOnError !== false,
    hasRestartRules: Boolean(cfg.hasRestartRules),
    lastProfit: 0,
    openOrderId: null,
    openOrderMode: null,
    openOrderContractType: null,
    openOrderOpenedAt: 0,
    lastOrphanCheckAt: Date.now(),
    openOrderPollTimer: null,
    settledOrderIds: new Set<number>(),
    openOrderTickCounts: new Map<number, number>(),
    quantumPredictionId: initialLockedPred?.prediction_id || requestedPredId || null,
    quantumExpiresAt: initialLockedPred?.expires_at || null,
    lockedPredictionId: initialLockedPred?.prediction_id || null,
    lockedPredictedDigit: lockedBarrier,
    lockedContractType: initialLockedPred ? normalizedCt : null,
    predictionEligibility: initialEligibility,
    runState: 'idle',
    journal: [],
  };

  appendJournal(
    session,
    'info',
    matchingAcc && !resolvedIsDbLocked && resolvedDerivLoginId
      ? targetMode === 'real'
        ? `You are using your live Real Deriv account (${resolvedDerivLoginId}).`
        : `You are using your live Demo Deriv account (${resolvedDerivLoginId}).`
      : `You are using your ${targetMode === 'real' ? 'Real' : 'Demo'} USD account.`
  );
  if (initialLockedPred) {
    appendJournal(
      session,
      'info',
      `Prediction-locked execution active: ${initialLockedPred.prediction_id} · ${normalizedCt} digit ${effectiveBarrier} (no digit/contract substitution).`,
      {
        symbol: effectiveSymbol,
        contractType: normalizedCt,
        side: normalizedCt,
        barrier: effectiveBarrier,
      }
    );
  }

  session.unsubscribeTick = derivWs.onTick((tick) => {
    if (tick.symbol === session.symbol && session.running) {
      evaluateAndExecuteBotTick(session, tick).catch(() => {});
    }
  });

  activeSessions.set(sKey, session);
  addNotification(
    cfg.userId,
    'Bot Started',
    `[${session.accountMode.toUpperCase()}] ${session.strategyName} active on ${session.symbol} (${session.contractType}, $${session.baseStake}).`,
    'bot'
  ).catch(() => {});

  await Promise.race([
    evaluateAndExecuteBotTick(session, latestTick),
    new Promise<void>((resolve) => setTimeout(resolve, 2500)),
  ]);
  derivWs.emitUserEvent(cfg.userId, 'bot_status', serializeTelemetry(session));
  return serializeTelemetry(session);
}

export async function stopBotSession(
  userId: number,
  reason = 'Stopped by trader',
  accountMode?: 'real' | 'demo'
): Promise<BotTelemetry | null> {
  const keysToStop: string[] = accountMode
    ? [sessionKey(userId, accountMode)]
    : [sessionKey(userId, 'demo'), sessionKey(userId, 'real')];

  let lastSnap: BotTelemetry | null = null;
  for (const key of keysToStop) {
    const session = activeSessions.get(key);
    if (!session) continue;
    session.running = false;
    const isManualOrReplace =
      reason.toLowerCase().includes('stopped by trader') ||
      reason.toLowerCase().includes('replaced by');
    if (isManualOrReplace || (session.runState !== 'won' && session.runState !== 'lost')) {
      session.runState = 'idle';
    }
    session.lastSignal = reason;
    if (session.unsubscribeTick) {
      session.unsubscribeTick();
      session.unsubscribeTick = null;
    }
    if (session.openOrderPollTimer) {
      clearTimeout(session.openOrderPollTimer);
      session.openOrderPollTimer = null;
    }
    const snap = serializeTelemetry(session);
    activeSessions.delete(key);
    derivWs.emitUserEvent(userId, 'bot_status', snap);
    await addNotification(
      userId,
      'Bot Stopped',
      `[${session.accountMode.toUpperCase()}] ${session.strategyName}: ${reason}. Net P/L: $${session.realizedPnl.toFixed(2)}`,
      'bot'
    );
    lastSnap = snap;
  }
  if (botLastPersistAt.size > 500) botLastPersistAt.clear();
  return lastSnap;
}

export async function closeAllBotOrders(userId: number, accountMode?: 'real' | 'demo') {
  return bulkCloseOrders(userId, 'bot', accountMode);
}

export function getBotStatus(userId: number, accountMode?: 'real' | 'demo'): BotTelemetry {
  if (accountMode) {
    const session = activeSessions.get(sessionKey(userId, accountMode));
    if (session) return serializeTelemetry(session);
  } else {
    const activeReal = activeSessions.get(sessionKey(userId, 'real'));
    if (activeReal) return serializeTelemetry(activeReal);
    const activeDemo = activeSessions.get(sessionKey(userId, 'demo'));
    if (activeDemo) return serializeTelemetry(activeDemo);
  }
  return {
    running: false,
    runId: '',
    runState: 'idle',
    strategyName: '',
    strategyType: 'Martingale',
    symbol: '1HZ100V',
    contractType: 'DIGITMATCH',
    baseStake: 1,
    currentStake: 1,
    martingaleStep: 0,
    martingaleFactor: 2.0,
    takeProfit: 25,
    stopLoss: 50,
    maxTrades: 50,
    tickCount: 0,
    tradesPlaced: 0,
    wins: 0,
    losses: 0,
    realizedPnl: 0,
    startedAt: '',
    lastSignal: 'Idle',
    recentPrices: [],
    accountMode: accountMode === 'real' ? 'real' : 'demo',
    executionSpeed: 'fast',
    analyserSync: false,
    growthRate: 0.02,
    journal: [],
  };
}
