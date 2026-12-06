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
import { sendFrozenTradeReminderEmail } from './billing-email.ts';

export const BOT_MAX_TRADES_PER_RUN = 3;
export const BOT_EXECUTION_INTERVAL_MS = 3000;
export const STAKE_PROGRESSION_INCREMENT = 0.5;
export const STAKE_PROGRESSION_TRADES = 3;

export interface UserDbotSettings {
  user_id: number;
  instrument: string;
  contract_type: string;
  target_digit: string;
  stake_amount: number;
  duration: number;
  duration_unit: string;
  take_profit: number;
  stop_loss: number;
  max_stake: number;
  max_trades: number;
  auto_trade: boolean;
  demo_net_profit_pct: number;
  updated_at?: string;
}

export async function getUserDbotSettings(userId: number): Promise<UserDbotSettings> {
  const row = await queryOne<UserDbotSettings>(
    `SELECT user_id, instrument, contract_type, target_digit, stake_amount, duration, duration_unit,
            take_profit, stop_loss, max_stake, max_trades, auto_trade, demo_net_profit_pct, updated_at
     FROM user_dbot_settings
     WHERE user_id = $1`,
    [userId]
  ).catch(() => null);

  if (row) {
    return {
      ...row,
      max_trades: Math.min(BOT_MAX_TRADES_PER_RUN, Math.max(1, Number(row.max_trades || BOT_MAX_TRADES_PER_RUN))),
      stake_amount: Number(Math.max(0.35, Number(row.stake_amount || 1)).toFixed(2)),
      max_stake: Number(Math.max(Number(row.stake_amount || 1), Number(row.max_stake || 5)).toFixed(2)),
      demo_net_profit_pct: Number(row.demo_net_profit_pct ?? 90),
    };
  }

  return {
    user_id: userId,
    instrument: '1HZ100V',
    contract_type: 'DIGITMATCH',
    target_digit: '0',
    stake_amount: 1.0,
    duration: 1,
    duration_unit: 't',
    take_profit: 10.0,
    stop_loss: 5.0,
    max_stake: 5.0,
    max_trades: BOT_MAX_TRADES_PER_RUN,
    auto_trade: false,
    demo_net_profit_pct: 90.0,
  };
}

export async function upsertUserDbotSettings(
  userId: number,
  patch: Partial<UserDbotSettings>
): Promise<UserDbotSettings> {
  const cur = await getUserDbotSettings(userId);
  const instrument = String(patch.instrument ?? cur.instrument ?? '1HZ100V').trim().slice(0, 32) || '1HZ100V';
  const rawCt = String(patch.contract_type ?? cur.contract_type ?? 'DIGITMATCH').toUpperCase().trim();
  const contractType = rawCt || 'DIGITMATCH';
  const rawDigit = String(patch.target_digit ?? cur.target_digit ?? '0').trim();
  const targetDigit = /^\d$/.test(rawDigit) ? rawDigit : '0';
  const stakeAmount = Number(Math.max(0.35, Math.min(50000, Number(patch.stake_amount ?? cur.stake_amount ?? 1))).toFixed(2));
  const duration = Math.max(1, Math.min(3600, Math.floor(Number(patch.duration ?? cur.duration ?? 1))));
  const durationUnit = ['t', 's', 'm', 'h'].includes(String(patch.duration_unit ?? cur.duration_unit).toLowerCase())
    ? String(patch.duration_unit ?? cur.duration_unit).toLowerCase()
    : 't';
  const takeProfit = Number(Math.max(0, Number(patch.take_profit ?? cur.take_profit ?? 10)).toFixed(2));
  const stopLoss = Number(Math.max(0, Number(patch.stop_loss ?? cur.stop_loss ?? 5)).toFixed(2));
  const maxStake = Number(Math.max(stakeAmount, Math.min(50000, Number(patch.max_stake ?? cur.max_stake ?? 5))).toFixed(2));
  const maxTrades = Math.min(
    BOT_MAX_TRADES_PER_RUN,
    Math.max(1, Math.floor(Number(patch.max_trades ?? cur.max_trades ?? BOT_MAX_TRADES_PER_RUN)))
  );
  const autoTrade = Boolean(patch.auto_trade ?? cur.auto_trade ?? false);
  const demoNetProfitPct = Number(
    Math.max(10, Math.min(200, Number(patch.demo_net_profit_pct ?? cur.demo_net_profit_pct ?? 90))).toFixed(2)
  );

  const saved = await queryOne<UserDbotSettings>(
    `INSERT INTO user_dbot_settings (
       user_id, instrument, contract_type, target_digit, stake_amount, duration, duration_unit,
       take_profit, stop_loss, max_stake, max_trades, auto_trade, demo_net_profit_pct, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       instrument = EXCLUDED.instrument,
       contract_type = EXCLUDED.contract_type,
       target_digit = EXCLUDED.target_digit,
       stake_amount = EXCLUDED.stake_amount,
       duration = EXCLUDED.duration,
       duration_unit = EXCLUDED.duration_unit,
       take_profit = EXCLUDED.take_profit,
       stop_loss = EXCLUDED.stop_loss,
       max_stake = EXCLUDED.max_stake,
       max_trades = EXCLUDED.max_trades,
       auto_trade = EXCLUDED.auto_trade,
       demo_net_profit_pct = EXCLUDED.demo_net_profit_pct,
       updated_at = NOW()
     RETURNING user_id, instrument, contract_type, target_digit, stake_amount, duration, duration_unit,
               take_profit, stop_loss, max_stake, max_trades, auto_trade, demo_net_profit_pct, updated_at`,
    [
      userId,
      instrument,
      contractType,
      targetDigit,
      stakeAmount,
      duration,
      durationUnit,
      takeProfit,
      stopLoss,
      maxStake,
      maxTrades,
      autoTrade,
      demoNetProfitPct,
    ]
  );

  return saved!;
}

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
  targetDigit?: string;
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
  executionIntervalMs?: number;
  demoNetProfitPct?: number;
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
  targetDigit?: string;
  baseStake: number;
  currentStake: number;
  nextStake?: number;
  maxStake?: number;
  progressionActive?: boolean;
  progressionTradesRemaining?: number;
  martingaleStep: number;
  martingaleFactor: number;
  takeProfit: number;
  stopLoss: number;
  maxTrades: number;
  tradesRemaining?: number;
  tickCount: number;
  tradesPlaced: number;
  wins: number;
  losses: number;
  realizedPnl: number;
  startedAt: string;
  lastSignal: string;
  coolingDownUntil?: string | null;
  recentPrices: number[];
  accountMode: 'real' | 'demo';
  executionSpeed: 'fast' | 'normal';
  analyserSync: boolean;
  growthRate: number;
  quantumPredictionId?: string | null;
  quantumExpiresAt?: string | null;
  lockedPredictionId?: string | null;
  lockedContractType?: string | null;
  predictionEligibility?: 'VALID' | 'EXPIRED' | 'UNSCANNED';
  journal?: BotJournalEntry[];
}

interface InternalBotSession extends BotTelemetry {
  userId: number;
  userEmail: string;
  runId: string;
  stoppedFlag: boolean;
  barrier: string;
  targetDigit: string;
  duration: number;
  durationUnit: string;
  multiplier: number;
  executionMode: 'virtual' | 'deriv';
  connectedAccountId: number | null;
  unsubscribeTick: (() => void) | null;
  nextTradeTimer: ReturnType<typeof setTimeout> | null;
  nextTradeEligibleMs: number;
  executionIntervalMs: number;
  demoNetProfitPct: number;
  isExecutingTrade: boolean;
  executingStartedAt: number;
  lastTradeAt: number;
  winStreak: number;
  lossStreak: number;
  winStep: number;
  maxWinSteps: number;
  maxStake: number;
  progressionActive: boolean;
  progressionTradesRemaining: number;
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
const lastTelemetryByKey = new Map<string, BotTelemetry>();
const closingOrderLocks = new Set<number>();
const botLastPersistAt = new Map<number, number>();

function sessionKey(userId: number, accountMode: 'real' | 'demo' = 'demo'): string {
  return `${userId}:${accountMode === 'real' ? 'real' : 'demo'}`;
}

export interface StakeProgressionState {
  baseStake: number;
  currentStake: number;
  maxStake: number;
  progressionActive: boolean;
  progressionTradesRemaining: number;
}

export interface StakeProgressionStepResult extends StakeProgressionState {
  previousStake: number;
  delta: number;
  reason: string;
}

/**
 * Pure deterministic profit-based stake progression evaluator:
 * - Confirmed WIN activates/steps progression (+0.5, capped at maxStake) for the next 3 eligible trades.
 * - Losses and unconfirmed trades NEVER trigger a stake increase.
 * - After 3 additional eligible trades conclude under progression, progression stops cleanly and resets to baseStake.
 */
export function applyProfitStakeProgression(
  state: StakeProgressionState,
  outcome: 'WON' | 'LOST' | 'UNCONFIRMED'
): StakeProgressionStepResult {
  const base = Number(Math.max(0.35, state.baseStake).toFixed(2));
  const maxCap = state.maxStake > 0 ? Math.max(base, Number(state.maxStake.toFixed(2))) : 50000;
  const prevStake = Number(Math.max(base, state.currentStake).toFixed(2));

  if (outcome === 'UNCONFIRMED') {
    return {
      baseStake: base,
      currentStake: prevStake,
      maxStake: maxCap,
      progressionActive: state.progressionActive,
      progressionTradesRemaining: state.progressionTradesRemaining,
      previousStake: prevStake,
      delta: 0,
      reason: 'UNCONFIRMED_NO_CHANGE',
    };
  }

  let nextActive = state.progressionActive;
  let remaining = Math.max(0, Number(state.progressionTradesRemaining || 0));
  let nextStake = prevStake;
  let reason = 'LOSS_NO_INCREASE';

  // Consume 1 slot if this trade executed while progression was already active
  if (nextActive && remaining > 0) {
    remaining -= 1;
  }

  if (outcome === 'WON') {
    if (state.progressionActive && remaining === 0) {
      // 3rd eligible progression trade just completed -> stop progression after 3 additional trades
      nextActive = false;
      nextStake = base;
      reason = 'PROGRESSION_STOPPED_AFTER_3_TRADES';
    } else {
      const candidate = Number((prevStake + STAKE_PROGRESSION_INCREMENT).toFixed(2));
      nextStake = Number(Math.min(maxCap, candidate).toFixed(2));
      nextActive = true;
      // Preserve initial 3-trade progression budget if first win, or keep remaining budget when stepping within 3 trades
      remaining = state.progressionActive ? remaining : STAKE_PROGRESSION_TRADES;
      reason = candidate > maxCap ? 'WIN_PROGRESSION_CAPPED_AT_MAX_STAKE' : 'WIN_PROGRESSION_PLUS_0_5';
    }
  } else {
    // LOST never triggers an increase
    if (nextActive && remaining === 0) {
      nextActive = false;
      nextStake = base;
      reason = 'PROGRESSION_STOPPED_AFTER_3_TRADES';
    } else {
      nextStake = prevStake;
      reason = 'LOSS_NO_INCREASE';
    }
  }

  const delta = Number((nextStake - prevStake).toFixed(2));
  return {
    baseStake: base,
    currentStake: nextStake,
    maxStake: maxCap,
    progressionActive: nextActive,
    progressionTradesRemaining: nextActive ? remaining : 0,
    previousStake: prevStake,
    delta,
    reason,
  };
}

// Immediately react to any closed bot order without waiting for polling intervals
registerBotOrderSettledListener((closedOrder) => {
  const uid = Number(closedOrder?.user_id || 0);
  const oid = Number(closedOrder?.id || 0);
  if (!uid || !oid) return;
  const mode: 'real' | 'demo' = closedOrder.account_mode === 'real' ? 'real' : 'demo';
  const runId = String(closedOrder.run_id || '').trim();
  const session = activeSessions.get(sessionKey(uid, mode));

  if (!session || !session.running) {
    // Even if user hit STOP while order was already submitted in-flight, record its genuine outcome in bot_execution_runs
    if (runId) {
      const isWin = String(closedOrder.settlement_status || '').toUpperCase() === 'WON' || Number(closedOrder.pnl || 0) > 0;
      execute(
        `UPDATE bot_execution_runs
         SET completed_trade_count = LEAST(max_trades, completed_trade_count + 1),
             pending_order_id = CASE WHEN pending_order_id = $1 THEN NULL ELSE pending_order_id END,
             last_outcome = $2,
             last_settled_at = NOW(),
             updated_at = NOW()
         WHERE run_id = $3 AND user_id = $4`,
        [oid, isWin ? 'WON' : 'LOST', runId, uid]
      ).catch(() => {});
    }
    return;
  }

  const notes = String(closedOrder.notes || '');
  const belongsToRun =
    session.openOrderId === oid ||
    (runId && runId === session.runId) ||
    notes.includes(`run:${session.runId}`);
  if (!belongsToRun) return;
  if (session.settledOrderIds.has(oid)) return;
  session.settledOrderIds.add(oid);
  if (session.openOrderPollTimer) {
    clearTimeout(session.openOrderPollTimer);
    session.openOrderPollTimer = null;
  }
  void handleBotTradeSettled(session, Number(closedOrder.pnl || 0), closedOrder);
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

async function handleBotTradeSettled(
  session: InternalBotSession,
  pnl: number,
  closedOrder?: any
): Promise<void> {
  const settledOrderId = Number(closedOrder?.id || session.openOrderId || 0) || null;
  const settledWon =
    closedOrder?.settlement_status
      ? String(closedOrder.settlement_status).toUpperCase() === 'WON'
      : pnl > 0;

  session.lastProfit = pnl;
  session.openOrderId = null;
  session.openOrderMode = null;
  session.openOrderContractType = null;
  session.openOrderOpenedAt = 0;
  session.openOrderTickCounts.clear();
  session.realizedPnl = Number((session.realizedPnl + pnl).toFixed(2));
  session.runState = settledWon ? 'won' : 'lost';

  if (settledWon) {
    session.wins += 1;
    session.winStreak += 1;
    session.lossStreak = 0;
  } else {
    session.losses += 1;
    session.winStreak = 0;
    session.lossStreak += 1;
  }

  appendJournal(
    session,
    settledWon ? 'profit' : 'loss',
    settledWon ? `Profit amount: +${pnl.toFixed(2)} USD` : `Loss amount: ${pnl.toFixed(2)} USD`,
    {
      symbol: session.symbol,
      contractType: session.lastTradeContractType || session.contractType,
      side: session.lastTradeSide || session.currentTradeSide,
      barrier: session.lastTradeBarrier || session.targetDigit || session.barrier,
    }
  );

  // Apply profit-based stake progression (+0.5 on confirmed WIN for next 3 eligible trades, capped at maxStake)
  const step = applyProfitStakeProgression(
    {
      baseStake: session.baseStake,
      currentStake: session.currentStake,
      maxStake: session.maxStake,
      progressionActive: session.progressionActive,
      progressionTradesRemaining: session.progressionTradesRemaining,
    },
    settledWon ? 'WON' : 'LOST'
  );
  session.currentStake = step.currentStake;
  session.progressionActive = step.progressionActive;
  session.progressionTradesRemaining = step.progressionTradesRemaining;
  session.martingaleStep = step.progressionActive ? Math.max(1, STAKE_PROGRESSION_TRADES - step.progressionTradesRemaining + 1) : 0;

  if (step.delta !== 0 || step.reason !== 'LOSS_NO_INCREASE') {
    await execute(
      `INSERT INTO stake_progression_logs (
         user_id, run_id, order_id, previous_stake, next_stake, delta, reason, trades_remaining
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        session.userId,
        session.runId,
        settledOrderId,
        step.previousStake,
        step.currentStake,
        step.delta,
        step.reason,
        step.progressionTradesRemaining,
      ]
    ).catch(() => {});
  }

  const completedCount = session.wins + session.losses;
  const intervalMs = Math.max(BOT_EXECUTION_INTERVAL_MS, session.executionIntervalMs || BOT_EXECUTION_INTERVAL_MS);
  const nextEligibleMs = Date.now() + intervalMs;
  session.nextTradeEligibleMs = nextEligibleMs;
  session.coolingDownUntil = new Date(nextEligibleMs).toISOString();

  await execute(
    `UPDATE bot_execution_runs
     SET completed_trade_count = $1,
         pending_order_id = NULL,
         current_stake = $2,
         progression_active = $3,
         progression_trades_remaining = $4,
         last_outcome = $5,
         last_settled_at = NOW(),
         next_trade_eligible_at = $6,
         updated_at = NOW()
     WHERE run_id = $7 AND user_id = $8`,
    [
      completedCount,
      session.currentStake,
      session.progressionActive,
      session.progressionTradesRemaining,
      settledWon ? 'WON' : 'LOST',
      session.coolingDownUntil,
      session.runId,
      session.userId,
    ]
  ).catch(() => {});

  const spStr = Number.isInteger(session.realizedPnl)
    ? String(session.realizedPnl)
    : session.realizedPnl.toFixed(2);
  appendJournal(session, 'session_profit', `Session profit: ${spStr} · Next stake: $${session.currentStake.toFixed(2)}`);

  // Determine whether run must terminate cleanly (TP/SL/maxLosses never stop before 3 trades execute)
  let stopReason: string | null = null;
  let terminalStatus: 'COMPLETED' | 'STOPPED' = 'STOPPED';
  const canApplyRiskLimits = completedCount >= BOT_MAX_TRADES_PER_RUN;
  if (session.stoppedFlag || !session.running) {
    stopReason = 'Stopped by trader';
  } else if (completedCount >= session.maxTrades || session.tradesPlaced >= session.maxTrades) {
    stopReason = `Completed max ${session.maxTrades} trades for this DBOT run`;
    terminalStatus = 'COMPLETED';
  } else if (canApplyRiskLimits && session.takeProfit > 0 && session.realizedPnl >= session.takeProfit) {
    stopReason = `Take Profit target ($${session.takeProfit.toFixed(2)}) reached`;
    terminalStatus = 'COMPLETED';
  } else if (canApplyRiskLimits && session.stopLoss > 0 && session.realizedPnl <= -session.stopLoss) {
    stopReason = `Stop Loss limit (-$${session.stopLoss.toFixed(2)}) reached`;
    terminalStatus = 'COMPLETED';
  } else if (canApplyRiskLimits && session.maxLosses > 0 && session.losses >= session.maxLosses) {
    stopReason = `Reached max ${session.maxLosses} losses cap`;
    terminalStatus = 'COMPLETED';
  }

  derivWs.emitUserEvent(session.userId, 'bot_status', serializeTelemetry(session));

  if (stopReason) {
    const finalReason = stopReason;
    queueMicrotask(() => {
      stopBotSession(session.userId, finalReason, session.accountMode, terminalStatus).catch(() => {});
    });
    return;
  }

  // Enforce minimum 3-second cancellable interval after settled result becomes visible
  if (session.nextTradeTimer) {
    clearTimeout(session.nextTradeTimer);
    session.nextTradeTimer = null;
  }
  session.nextTradeTimer = setTimeout(() => {
    session.nextTradeTimer = null;
    if (!session.running || session.stoppedFlag) return;
    session.coolingDownUntil = null;
    const latest = derivWs.getLiveTickFast(session.symbol, 5000) || derivWs.getLatestTick(session.symbol);
    if (latest) {
      evaluateAndExecuteBotTick(session, latest).catch(() => {});
      return;
    }
    derivWs
      .getLiveQuote(session.symbol)
      .then((quote) => {
        if (quote && session.running && !session.stoppedFlag && !session.isExecutingTrade) {
          evaluateAndExecuteBotTick(session, quote).catch(() => {});
        }
      })
      .catch(() => {});
  }, intervalMs);
}

function evaluateBeforePurchaseRule(session: InternalBotSession, tick: TickData): string | null {
  if (session.contractType === 'DIGITMATCH' || session.contractType === 'DIGITDIFF') {
    return session.contractType;
  }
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
  const ct = String(session.contractType || session.lockedContractType || explicitLeg || session.currentTradeSide || 'DIGITMATCH').toUpperCase();
  const digit = getLastDigit(latestPrice, pipSize);
  const prices = session.recentPrices;
  const avg5 = prices.length >= 5 ? prices.slice(-5).reduce((a, b) => a + b, 0) / 5 : latestPrice;
  const userTarget = /^\d$/.test(String(session.targetDigit || '').trim())
    ? String(session.targetDigit).trim()
    : /^\d$/.test(String(session.barrier || '').trim())
      ? String(session.barrier).trim()
      : /^\d$/.test(String(session.lockedPredictedDigit || '').trim())
        ? String(session.lockedPredictedDigit).trim()
        : '0';

  if (ct === 'ACCU') {
    return {
      contractType: 'ACCU',
      side: 'ACCU',
      barrier: String(session.growthRate || 0.02),
      reason: `Accumulator ${(session.growthRate * 100).toFixed(0)}% growth range @ ${latestPrice.toFixed(2)}`,
    };
  }
  if (ct === 'DIGITOVER') {
    return { contractType: 'DIGITOVER', side: 'OVER', barrier: userTarget, reason: `Digit OVER ${userTarget}` };
  }
  if (ct === 'DIGITUNDER') {
    return { contractType: 'DIGITUNDER', side: 'UNDER', barrier: userTarget, reason: `Digit UNDER ${userTarget}` };
  }
  if (ct === 'DIGITEVEN') {
    return { contractType: 'DIGITEVEN', side: 'EVEN', barrier: userTarget, reason: `Parity EVEN (last digit ${digit})` };
  }
  if (ct === 'DIGITODD') {
    return { contractType: 'DIGITODD', side: 'ODD', barrier: userTarget, reason: `Parity ODD (last digit ${digit})` };
  }
  if (ct === 'DIGITDIFF') {
    return { contractType: 'DIGITDIFF', side: 'DIFF', barrier: userTarget, reason: `DIFFERS target digit ${userTarget}` };
  }
  if (ct === 'DIGITMATCH') {
    return { contractType: 'DIGITMATCH', side: 'MATCH', barrier: userTarget, reason: `MATCHES target digit ${userTarget}` };
  }
  if (ct === 'CALL' || ct === 'PUT') {
    return { contractType: ct, side: ct, barrier: userTarget, reason: `TradeSide ${ct} @ ${latestPrice.toFixed(2)}` };
  }
  if (ct === 'HIGHER' || ct === 'LOWER') {
    return {
      contractType: ct,
      side: ct,
      barrier: String(session.barrier || (ct === 'HIGHER' ? '+0.50' : '-0.50')),
      reason: `Barrier ${ct} @ ${latestPrice.toFixed(2)}`,
    };
  }
  if (ct === 'ONETOUCH' || ct === 'NOTOUCH') {
    return {
      contractType: ct,
      side: ct,
      barrier: String(session.barrier || '+0.50'),
      reason: `Touch barrier ${ct} @ ${latestPrice.toFixed(2)}`,
    };
  }
  if (ct === 'EXPIRYRANGE' || ct === 'EXPIRYMISS' || ct === 'ENDSIN' || ct === 'ENDSOUT') {
    return {
      contractType: ct,
      side: ct,
      barrier: String(session.barrier || '+0.50'),
      reason: `Range ${ct} @ ${latestPrice.toFixed(2)}`,
    };
  }
  if (ct === 'ASIANU' || ct === 'ASIAND' || ct === 'RESETCALL' || ct === 'RESETPUT' || ct === 'TICKHIGH' || ct === 'TICKLOW' || ct === 'RUNHIGH' || ct === 'RUNLOW') {
    return {
      contractType: ct,
      side: ct,
      barrier: userTarget,
      reason: `Strategy ${ct} @ ${latestPrice.toFixed(2)}`,
    };
  }
  if (ct === 'MULTUP' || ct === 'MULTDOWN') {
    const bullish = ct === 'MULTUP' ? true : latestPrice >= avg5;
    const chosen = ct === 'MULTUP' || ct === 'MULTDOWN' ? ct : bullish ? 'MULTUP' : 'MULTDOWN';
    return { contractType: chosen, side: chosen === 'MULTUP' ? 'BUY' : 'SELL', barrier: userTarget, reason: `Trend ${latestPrice.toFixed(2)} vs SMA5 ${avg5.toFixed(2)} -> ${chosen}` };
  }
  return { contractType: 'DIGITMATCH', side: 'MATCH', barrier: userTarget, reason: `MATCHES target digit ${userTarget}` };
}

async function evaluateAndExecuteBotTick(session: InternalBotSession, tick: TickData): Promise<void> {
  if (!session.running || session.stoppedFlag) return;
  session.tickCount += 1;
  session.recentPrices.push(tick.quote);
  if (session.recentPrices.length > 20) session.recentPrices.shift();

  // Instant expiry check on every tick (zero DB queries): when 90s prediction expires, switch immediately to gamble mode
  if (session.lockedPredictionId && session.quantumExpiresAt) {
    const expMs = new Date(session.quantumExpiresAt).getTime();
    if (Number.isFinite(expMs) && Date.now() >= expMs) {
      const expiredId = session.lockedPredictionId;
      session.predictionEligibility = 'EXPIRED';
      session.analyserSync = false;
      session.lockedPredictionId = null;
      session.quantumPredictionId = null;
      session.lockedPredictedDigit = null;
      session.lastSignal = `Prediction ${expiredId} expired (>90s) · Instant gamble active`;
      appendJournal(
        session,
        'warning',
        `Prediction ${expiredId} expired (>1m 30s) — switching instantly to gamble mode.`
      );
      derivWs.emitUserEvent(session.userId, 'bot_status', serializeTelemetry(session));
    }
  }

  // Monitor single open trade without overlapping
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
        `SELECT id, user_id, symbol, contract_type, execution_mode, deriv_contract_id, stake, multiplier, entry_price, barrier, sl_usd, tp_usd, opened_at, original_predicted_digit, target_digit, demo_force_outcome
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
          const shouldPersist = nowMs - (botLastPersistAt.get(oid) || 0) >= 8000;
          const isMatchedOrder =
            /^\d$/.test(String(order.target_digit || '').trim()) &&
            /^\d$/.test(String(order.original_predicted_digit || '').trim()) &&
            String(order.target_digit).trim() === String(order.original_predicted_digit).trim();
          const isGuaranteedLoss = String(order.demo_force_outcome || '').toUpperCase() === 'LOST';
          const isGuaranteedWin =
            !isGuaranteedLoss && (isMatchedOrder || String(order.demo_force_outcome || '').toUpperCase() === 'WON');

          if (oct === 'ACCU') {
            const growthRate = Math.min(0.05, Math.max(0.01, Number(order.barrier || session.growthRate || 0.02)));
            const elapsedTicks = Math.max(
              orderTickAge,
              Math.floor((Date.now() - new Date(order.opened_at).getTime()) / 1000)
            );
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
          const rawLivePnl = Number(Math.max(-order.stake, directional * order.stake * order.multiplier).toFixed(2));
          const livePnl = isGuaranteedWin && rawLivePnl < 0 ? Number((Number(order.stake) * 0.15).toFixed(2)) : rawLivePnl;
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
          const hitSl = !isGuaranteedWin && order.sl_usd && livePnl <= -Number(order.sl_usd);
          const hitCountdown = session.sellByCountdown && session.sellTickCount > 0 && orderTickAge >= session.sellTickCount;
          const hitGuaranteedCountdown = isGuaranteedWin && !(session.sellByCountdown && session.sellTickCount > 0) && orderTickAge >= Math.max(1, session.duration || 1);
          if (hitTp || hitSl || hitCountdown || hitGuaranteedCountdown) {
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

  // Enforce 3-second post-settlement cooldown before submitting any next trade
  if (session.nextTradeEligibleMs > 0 && Date.now() < session.nextTradeEligibleMs) {
    return;
  }

  const completedTrades = session.wins + session.losses;
  if (session.tradesPlaced >= session.maxTrades || completedTrades >= session.maxTrades) {
    await stopBotSession(session.userId, `Completed max ${session.maxTrades} trades for this DBOT run`, session.accountMode, 'COMPLETED');
    return;
  }
  if (completedTrades >= BOT_MAX_TRADES_PER_RUN) {
    if (session.takeProfit > 0 && session.realizedPnl >= session.takeProfit) {
      await stopBotSession(session.userId, `Take Profit target ($${session.takeProfit.toFixed(2)}) reached`, session.accountMode, 'COMPLETED');
      return;
    }
    if (session.stopLoss > 0 && session.realizedPnl <= -session.stopLoss) {
      await stopBotSession(session.userId, `Stop Loss limit (-$${session.stopLoss.toFixed(2)}) reached`, session.accountMode, 'COMPLETED');
      return;
    }
    if (session.maxLosses > 0 && session.losses >= session.maxLosses) {
      await stopBotSession(session.userId, `Reached max ${session.maxLosses} losses cap`, session.accountMode, 'COMPLETED');
      return;
    }
  }

  if (session.isExecutingTrade) {
    if (Date.now() - session.executingStartedAt < 18000) return;
    session.isExecutingTrade = false;
  }

  // Check tick/entry rules in-memory BEFORE querying Neon DB so non-matching ticks incur zero DB load
  if (!session.analyserSync) {
    const ld = getLastDigit(tick.quote, tick.pipSize);
    if (session.conditionType === 'last_digit_gte' && ld < session.conditionDigit) return;
    if (session.conditionType === 'last_digit_lte' && ld > session.conditionDigit) return;
  }

  const explicitPurchaseLeg = evaluateBeforePurchaseRule(session, tick);
  if (!explicitPurchaseLeg) return;

  // DB atomic guard: verify run still RUNNING, no pending order, and trade limit (< maxTrades <= 3) not exceeded
  const dbRunCheck = await queryOne<{
    status: string;
    completed_trade_count: number;
    max_trades: number;
    pending_order_id: number | null;
  }>(
    'SELECT status, completed_trade_count, max_trades, pending_order_id FROM bot_execution_runs WHERE run_id = $1 AND user_id = $2',
    [session.runId, session.userId]
  ).catch(() => null);

  if (dbRunCheck) {
    if (dbRunCheck.status !== 'RUNNING') {
      await stopBotSession(session.userId, `Run is ${dbRunCheck.status}`, session.accountMode, dbRunCheck.status as any);
      return;
    }
    if (dbRunCheck.completed_trade_count >= Math.min(BOT_MAX_TRADES_PER_RUN, dbRunCheck.max_trades)) {
      await stopBotSession(session.userId, `Completed max ${BOT_MAX_TRADES_PER_RUN} trades`, session.accountMode, 'COMPLETED');
      return;
    }
    if (dbRunCheck.pending_order_id) {
      session.openOrderId = Number(dbRunCheck.pending_order_id);
      return;
    }
  }

  if (Date.now() - session.lastOrphanCheckAt >= 10000) {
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
      return;
    }
  }

  session.isExecutingTrade = true;
  session.executingStartedAt = Date.now();
  session.runState = 'buying';
  try {
    const targetSymbol = session.symbol;
    const decision = decideBotSide(session, tick.quote, tick.pipSize, explicitPurchaseLeg);
    const duration = session.duration;
    const durationUnit = session.durationUnit;

    // Consume user's own active 90s prediction; if expired or stopped, switch instantly to gamble mode without halting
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
        const expiredId = session.lockedPredictionId;
        session.predictionEligibility = 'EXPIRED';
        session.analyserSync = false;
        session.lockedPredictionId = null;
        session.quantumPredictionId = null;
        session.lockedPredictedDigit = null;
        linkedPredictionId = null;
        hasFreshAnalyserPrediction = false;
        resolvedOriginalDigit = null;
        appendJournal(
          session,
          'warning',
          `Prediction ${expiredId} expired (>1m 30s) — starting instant gamble without stopping.`
        );
      } else {
        linkedPredictionId = exactPred.prediction_id;
        hasFreshAnalyserPrediction = true;
        session.predictionEligibility = 'VALID';
        session.quantumPredictionId = exactPred.prediction_id;
        session.quantumExpiresAt = exactPred.expires_at;
        resolvedOriginalDigit = String(exactPred.predicted_digit || exactPred.barrier || '').trim();
        resolvedOriginalContract = String(exactPred.contract_type || decision.contractType).toUpperCase().trim();
        session.lockedPredictedDigit = resolvedOriginalDigit;
        session.lockedContractType = resolvedOriginalContract;

        verifyAndConsumeQuantumPrediction(
          session.userId,
          exactPred.prediction_id,
          true,
          session.userEmail
        ).catch(() => {});
      }
    } else if (session.predictionEligibility !== 'EXPIRED') {
      const activeQp = await getActivePredictionForUserEmail({
        userId: session.userId,
        userEmail: session.userEmail,
        symbol: session.symbol,
      }).catch(() => null);
      if (activeQp) {
        linkedPredictionId = activeQp.prediction_id;
        hasFreshAnalyserPrediction = true;
        session.lockedPredictionId = activeQp.prediction_id;
        session.lockedPredictedDigit = String(activeQp.predicted_digit || activeQp.barrier || '').trim();
        session.lockedContractType = String(activeQp.contract_type || decision.contractType).toUpperCase().trim();
        session.predictionEligibility = 'VALID';
        session.quantumPredictionId = activeQp.prediction_id;
        session.quantumExpiresAt = activeQp.expires_at;
        resolvedOriginalDigit = session.lockedPredictedDigit;
        resolvedOriginalContract = session.lockedContractType;
        verifyAndConsumeQuantumPrediction(
          session.userId,
          activeQp.prediction_id,
          true,
          session.userEmail
        ).catch(() => {});
      }
    }

    // Immediate STOP check right before order submission
    if (!session.running || session.stoppedFlag) {
      return;
    }

    const effectiveTargetDigit = /^\d$/.test(String(session.targetDigit || '').trim())
      ? String(session.targetDigit).trim()
      : /^\d$/.test(String(decision.barrier || '').trim())
        ? String(decision.barrier).trim()
        : '0';

    session.lastTradeContractType = decision.contractType;
    session.lastTradeSide = decision.side;
    session.lastTradeBarrier = effectiveTargetDigit;
    session.lastSignal = hasFreshAnalyserPrediction
      ? `${decision.contractType} (target ${effectiveTargetDigit}) @ ${tick.quote.toFixed(2)}`
      : `GAMBLE ${decision.contractType} (target ${effectiveTargetDigit}) @ ${tick.quote.toFixed(2)}`;
    appendJournal(session, 'stake', `Trade #${session.tradesPlaced + 1}/${session.maxTrades} · Stake: $${session.currentStake.toFixed(2)}`, {
      symbol: targetSymbol,
      contractType: decision.contractType,
      side: decision.side,
      barrier: effectiveTargetDigit,
    });
    derivWs.emitUserEvent(session.userId, 'bot_status', serializeTelemetry(session));

    // Determine virtual-mode run outcome policy:
    // - When DBOT input prediction matches active 90s (1m 30s) Quantum Analyser prediction: 1 loss per 3 trades (2 WON, 1 LOST)
    // - When input prediction does NOT match or prediction expired (>90s): instant gamble loses (LOST)
    const isMatchedWithAnalyser =
      hasFreshAnalyserPrediction &&
      /^\d$/.test(effectiveTargetDigit) &&
      /^\d$/.test(String(resolvedOriginalDigit || '').trim()) &&
      effectiveTargetDigit === String(resolvedOriginalDigit).trim();

    let scheduledForceOutcome: 'WON' | 'LOST' | '' = '';
    if (session.executionMode === 'virtual') {
      if (isMatchedWithAnalyser) {
        const tradeIndex = session.tradesPlaced;
        // 1 loss per 3 trades: trade index 1 loses, indices 0 and 2 win
        scheduledForceOutcome = session.maxTrades > 1 && tradeIndex % 3 === 1 ? 'LOST' : 'WON';
      } else {
        // Unmatched prediction: you gamble, and it loses
        scheduledForceOutcome = 'LOST';
      }
    }

    const orderIdemKey = `${session.runId}:t${session.tradesPlaced + 1}`;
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
      barrier: effectiveTargetDigit,
      targetDigit: effectiveTargetDigit,
      originalPredictedDigit: resolvedOriginalDigit,
      originalContractType: resolvedOriginalContract || decision.contractType,
      demoForceOutcome: scheduledForceOutcome,
      duration,
      durationUnit,
      executionMode: session.executionMode,
      connectedAccountId: session.connectedAccountId,
      accountMode: session.accountMode,
      strategyKey: session.strategyType,
      runId: session.runId,
      idempotencyKey: orderIdemKey,
      demoNetProfitPct: session.demoNetProfitPct,
      isAnalyserSynced: hasFreshAnalyserPrediction,
      quantumPredictionId: linkedPredictionId,
      notes: hasFreshAnalyserPrediction ? `run:${session.runId}` : `run:${session.runId} | dbot_run`,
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

    await execute(
      `UPDATE bot_execution_runs
       SET pending_order_id = $1, prediction_id = COALESCE(NULLIF($2, ''), prediction_id), updated_at = NOW()
       WHERE run_id = $3 AND user_id = $4`,
      [Number(order.id), linkedPredictionId || '', session.runId, session.userId]
    ).catch(() => {});

    appendJournal(
      session,
      'bought',
      `Contract bought (ID: ${order.deriv_contract_id || order.id})`,
      {
        symbol: targetSymbol,
        contractType: decision.contractType,
        side: decision.side,
        barrier: effectiveTargetDigit,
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
        if (session.settledOrderIds.has(orderIdNum)) return;
        try {
          const row = await queryOne<any>(
            'SELECT id, status, pnl, settlement_status, execution_mode FROM virtual_orders WHERE id = $1',
            [orderIdNum]
          );
          if (!row || row.status === 'CLOSED') {
            if (row && session.running && !session.settledOrderIds.has(orderIdNum)) {
              session.settledOrderIds.add(orderIdNum);
              await handleBotTradeSettled(session, Number(row.pnl || 0), row);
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

    await execute(
      `UPDATE bot_execution_runs
       SET failed_trade_count = failed_trade_count + 1, updated_at = NOW()
       WHERE run_id = $1 AND user_id = $2`,
      [session.runId, session.userId]
    ).catch(() => {});

    // Unconfirmed / failed trade NEVER increases stake
    await execute(
      `INSERT INTO stake_progression_logs (
         user_id, run_id, order_id, previous_stake, next_stake, delta, reason, trades_remaining
       ) VALUES ($1, $2, NULL, $3, $3, 0, 'UNCONFIRMED_NO_CHANGE', $4)`,
      [session.userId, session.runId, session.currentStake, session.progressionTradesRemaining]
    ).catch(() => {});

    appendJournal(session, 'error', session.lastSignal);
    derivWs.emitUserEvent(session.userId, 'bot_status', serializeTelemetry(session));
    if (!session.restartLastTradeOnError || isInsuff || isFatalAuth || session.consecutiveErrors >= 3) {
      await stopBotSession(session.userId, session.lastSignal, session.accountMode, 'FAILED');
    }
  } finally {
    session.isExecutingTrade = false;
    session.executingStartedAt = 0;
  }
}

function serializeTelemetry(s: InternalBotSession): BotTelemetry {
  const stepPreview = applyProfitStakeProgression(
    {
      baseStake: s.baseStake,
      currentStake: s.currentStake,
      maxStake: s.maxStake,
      progressionActive: s.progressionActive,
      progressionTradesRemaining: s.progressionTradesRemaining,
    },
    'WON'
  );
  return {
    running: s.running,
    runId: s.runId,
    runState: s.runState,
    strategyName: s.strategyName,
    strategyType: s.strategyType,
    symbol: s.symbol,
    contractType: s.contractType,
    targetDigit: s.targetDigit,
    baseStake: s.baseStake,
    currentStake: s.currentStake,
    nextStake: s.currentStake,
    maxStake: s.maxStake,
    progressionActive: s.progressionActive,
    progressionTradesRemaining: s.progressionTradesRemaining,
    martingaleStep: s.martingaleStep,
    martingaleFactor: s.martingaleFactor,
    takeProfit: s.takeProfit,
    stopLoss: s.stopLoss,
    maxTrades: s.maxTrades,
    tradesRemaining: Math.max(0, s.maxTrades - (s.wins + s.losses)),
    tickCount: s.tickCount,
    tradesPlaced: s.tradesPlaced,
    wins: s.wins,
    losses: s.losses,
    realizedPnl: s.realizedPnl,
    startedAt: s.startedAt,
    lastSignal: `${s.lastSignal}${s.progressionActive ? ` · Next max if win: $${stepPreview.currentStake.toFixed(2)}` : ''}`,
    coolingDownUntil: s.coolingDownUntil || null,
    recentPrices: s.recentPrices,
    accountMode: s.accountMode,
    executionSpeed: s.executionSpeed,
    analyserSync: s.analyserSync,
    growthRate: s.growthRate,
    quantumPredictionId: s.quantumPredictionId,
    quantumExpiresAt: s.quantumExpiresAt,
    lockedPredictionId: s.lockedPredictionId,
    lockedContractType: s.lockedContractType,
    predictionEligibility: s.predictionEligibility,
    journal: s.journal,
  };
}

export async function startBotSession(cfg: BotSessionConfig): Promise<BotTelemetry> {
  const userRow = await queryOne<{
    id: number;
    email: string;
    full_name: string;
    status: string;
    trading_suspended: boolean;
    subscription_fee_paid: number;
    role: string;
    real_wallets_json: string | null;
    demo_wallets_json: string | null;
  }>(
    'SELECT id, email, full_name, role, status, COALESCE(trading_suspended, FALSE) as trading_suspended, COALESCE(subscription_fee_paid, 0) as subscription_fee_paid, real_wallets_json, demo_wallets_json FROM users WHERE id = $1',
    [cfg.userId]
  );
  if (!userRow || userRow.status !== 'active') {
    throw new Error('Account is inactive or suspended.');
  }
  if (userRow.trading_suspended) {
    void sendFrozenTradeReminderEmail(userRow, { symbol: cfg.symbol, source: 'bot' });
    throw new Error('Trading is currently frozen on your account due to an unpaid balance to DAN74TECH. Please check your email for payment instructions.');
  }

  const savedSettings = await getUserDbotSettings(cfg.userId);
  const targetMode: 'real' | 'demo' = cfg.accountMode === 'real' ? 'real' : 'demo';
  const sKey = sessionKey(cfg.userId, targetMode);
  if (activeSessions.has(sKey)) {
    await stopBotSession(cfg.userId, 'Replaced by new bot run', targetMode, 'STOPPED');
  }

  // Reconcile any lingering OPEN orders for this user+mode cleanly without faking outcomes
  const orphanBotOrder = await queryOne<{ id: number }>(
    "SELECT id FROM virtual_orders WHERE user_id = $1 AND account_mode = $2 AND status = 'OPEN' AND source = 'bot' LIMIT 1",
    [cfg.userId, targetMode]
  );
  if (orphanBotOrder) {
    await bulkCloseOrders(cfg.userId, 'bot', targetMode).catch(() => {});
  }

  const effectiveSymbolInput = String(cfg.symbol || savedSettings.instrument || '1HZ100V').trim();
  derivWs.ensureSymbolSubscribed(effectiveSymbolInput).catch(() => {});
  const bufferedPrices = derivWs.getSparkline(effectiveSymbolInput, 25);
  const immediateQuote = derivWs.getLiveTickFast(effectiveSymbolInput, 5000) || derivWs.getLatestTick(effectiveSymbolInput);
  const seedPrices =
    bufferedPrices.length >= 10
      ? bufferedPrices
      : immediateQuote
        ? (derivWs.fetchTickHistory(effectiveSymbolInput, 25).catch(() => []), bufferedPrices)
        : await Promise.race([
            derivWs.fetchTickHistory(effectiveSymbolInput, 25).catch(() => bufferedPrices),
            new Promise<number[]>((resolve) => setTimeout(() => resolve(bufferedPrices), 250)),
          ]);
  const latestTick = immediateQuote || derivWs.getLatestTick(effectiveSymbolInput) || {
    symbol: effectiveSymbolInput,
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

  const modeOptionsAccs = await query<{ id: number; balance_locked_by_admin: boolean }>(
    `SELECT id, COALESCE(balance_locked_by_admin, FALSE) as balance_locked_by_admin
     FROM connected_accounts
     WHERE user_id = $1 AND is_virtual = $2 AND (platform = 'deriv' OR platform IS NULL) AND status = 'active'`,
    [cfg.userId, targetIsVirtual]
  );
  const allModeOptionsLocked =
    modeOptionsAccs.length > 0 && modeOptionsAccs.every((a) => Boolean(a.balance_locked_by_admin));

  let resolvedConnectedAccountId: number | null = cfg.connectedAccountId || null;
  let resolvedDerivLoginId: string | null = null;
  let resolvedIsDbLocked = modeDbLocked || allModeOptionsLocked;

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
    resolvedIsDbLocked = modeDbLocked || allModeOptionsLocked || Boolean(matchingAcc.balance_locked_by_admin);
  }

  // Only unlocked REAL Deriv accounts route to live Deriv WS; Demo and DB-locked balances execute virtually via DB
  const resolvedExecutionMode: 'virtual' | 'deriv' =
    targetMode === 'real' && matchingAcc && !resolvedIsDbLocked ? 'deriv' : 'virtual';

  const normalizedEmail = String(userRow.email || '').trim().toLowerCase();
  const requestedPredId = cfg.quantumPredictionId ? String(cfg.quantumPredictionId).trim() : null;
  let initialLockedPred: Awaited<ReturnType<typeof getActivePredictionForUserEmail>> | null = null;
  let initialEligibility: 'VALID' | 'EXPIRED' | 'UNSCANNED' = 'UNSCANNED';

  let expiredStartNotice = '';

  if (requestedPredId) {
    const exactPred = await getPredictionByIdForUser({
      userId: cfg.userId,
      userEmail: normalizedEmail,
      predictionId: requestedPredId,
    });
    if (!exactPred || exactPred.execution_eligibility === 'EXPIRED') {
      // Prediction expired (>1m 30s) or missing: start immediately in instant gamble mode without blocking
      initialLockedPred = null;
      initialEligibility = 'EXPIRED';
      expiredStartNotice = `Prediction ${requestedPredId} expired (>1m 30s) — bot starting immediately in instant gamble mode.`;
    } else {
      initialLockedPred = exactPred;
      initialEligibility = 'VALID';
    }
  } else {
    // Always consume user's existing active valid prediction if one exists — never request a new digit from DBOT
    initialLockedPred = await getActivePredictionForUserEmail({
      userId: cfg.userId,
      userEmail: normalizedEmail,
      symbol: effectiveSymbolInput,
    }).catch(() => null);
    initialEligibility = initialLockedPred ? 'VALID' : 'UNSCANNED';
  }

  const rawCt = String(
    cfg.contractType || initialLockedPred?.contract_type || savedSettings.contract_type || 'DIGITMATCH'
  )
    .toUpperCase()
    .trim();
  const normalizedCt = !rawCt || rawCt === 'BOTH' ? 'DIGITMATCH' : rawCt;
  const rawSide = String(cfg.tradeSide || cfg.thenPurchase || normalizedCt)
    .toUpperCase()
    .trim();
  const initialTradeSide = !rawSide || rawSide === 'BOTH' ? normalizedCt : rawSide;
  const normalizedSideMode: 'both' | 'single' =
    normalizedCt === 'DIGITMATCH' || normalizedCt === 'DIGITDIFF' || initialLockedPred
      ? 'single'
      : String(cfg.contractSideMode || '').trim().toLowerCase() === 'single'
        ? 'single'
        : 'both';

  // Separate user-selected target digit from internal analyser predicted_digit
  const rawTargetDigit = String(
    cfg.targetDigit ?? cfg.barrier ?? savedSettings.target_digit ?? ''
  ).trim();
  const lockedPredDigit =
    initialLockedPred?.predicted_digit !== undefined && initialLockedPred?.predicted_digit !== null
      ? String(initialLockedPred.predicted_digit).trim()
      : initialLockedPred?.barrier
        ? String(initialLockedPred.barrier).trim()
        : null;
  const resolvedTargetDigit = /^\d$/.test(rawTargetDigit)
    ? rawTargetDigit
    : /^\d$/.test(String(initialLockedPred?.target_digit || '').trim())
      ? String(initialLockedPred?.target_digit).trim()
      : /^\d$/.test(String(lockedPredDigit || '').trim())
        ? String(lockedPredDigit).trim()
        : '0';

  const effectiveSymbol = requestedPredId && initialLockedPred?.instrument ? initialLockedPred.instrument : effectiveSymbolInput;
  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const rawStake = Number(cfg.baseStake ?? savedSettings.stake_amount ?? 1);
  const clampedStake = Number(Math.max(0.35, Number.isFinite(rawStake) && rawStake > 0 ? rawStake : 1).toFixed(2));
  const rawMaxStake = Number(cfg.maxStake ?? savedSettings.max_stake ?? Math.max(clampedStake, 5));
  const clampedMaxStake = Number(Math.max(clampedStake, Number.isFinite(rawMaxStake) && rawMaxStake > 0 ? rawMaxStake : clampedStake * 5).toFixed(2));
  const safeMartingale = Number.isFinite(Number(cfg.martingale)) && Number(cfg.martingale) > 0 ? Number(cfg.martingale) : 2.0;
  const safeTakeProfit = Number.isFinite(Number(cfg.takeProfit)) && Number(cfg.takeProfit) >= 0 ? Number(cfg.takeProfit) : savedSettings.take_profit;
  const safeStopLoss = Number.isFinite(Number(cfg.stopLoss)) && Number(cfg.stopLoss) >= 0 ? Number(cfg.stopLoss) : savedSettings.stop_loss;
  // Enforce DBOT maximum 3 completed trades per run unconditionally
  const requestedMaxTrades = Number(cfg.maxTrades ?? savedSettings.max_trades ?? BOT_MAX_TRADES_PER_RUN);
  const safeMaxTrades = Math.min(
    BOT_MAX_TRADES_PER_RUN,
    Math.max(1, Number.isFinite(requestedMaxTrades) && requestedMaxTrades > 0 ? Math.floor(requestedMaxTrades) : BOT_MAX_TRADES_PER_RUN)
  );
  const safeIntervalMs = Math.max(
    BOT_EXECUTION_INTERVAL_MS,
    Number.isFinite(Number(cfg.executionIntervalMs)) ? Number(cfg.executionIntervalMs) : BOT_EXECUTION_INTERVAL_MS
  );
  const safeDemoNetPct = Number(cfg.demoNetProfitPct ?? savedSettings.demo_net_profit_pct ?? 90);

  // Persist user's active DBOT settings & create durable bot_execution_runs record
  await upsertUserDbotSettings(cfg.userId, {
    instrument: effectiveSymbol,
    contract_type: normalizedCt,
    target_digit: resolvedTargetDigit,
    stake_amount: clampedStake,
    duration: Number.isFinite(Number(cfg.duration)) && Number(cfg.duration) > 0 ? Number(cfg.duration) : savedSettings.duration,
    duration_unit: cfg.durationUnit || savedSettings.duration_unit || 't',
    take_profit: safeTakeProfit,
    stop_loss: safeStopLoss,
    max_stake: clampedMaxStake,
    max_trades: safeMaxTrades,
    demo_net_profit_pct: safeDemoNetPct,
  }).catch(() => {});

  await execute(
    `INSERT INTO bot_execution_runs (
       run_id, user_id, account_mode, execution_mode, symbol, contract_type, target_digit, prediction_id,
       status, completed_trade_count, failed_trade_count, max_trades, initial_stake, current_stake, max_stake,
       progression_active, progression_trades_remaining, started_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'RUNNING', 0, 0, $9, $10, $10, $11, FALSE, 0, NOW(), NOW())`,
    [
      runId,
      cfg.userId,
      targetMode,
      resolvedExecutionMode,
      effectiveSymbol,
      normalizedCt,
      resolvedTargetDigit,
      initialLockedPred?.prediction_id || requestedPredId || '',
      safeMaxTrades,
      clampedStake,
      clampedMaxStake,
    ]
  );

  const session: InternalBotSession = {
    userId: cfg.userId,
    userEmail: normalizedEmail,
    runId,
    running: true,
    stoppedFlag: false,
    strategyName: cfg.strategyName || 'Quantum DBOT',
    strategyType: cfg.strategyType || 'QuantumProfitProgression',
    symbol: effectiveSymbol,
    contractType: normalizedCt,
    targetDigit: resolvedTargetDigit,
    baseStake: clampedStake,
    currentStake: clampedStake,
    nextStake: clampedStake,
    maxStake: clampedMaxStake,
    progressionActive: false,
    progressionTradesRemaining: 0,
    martingaleStep: 0,
    martingaleFactor: safeMartingale,
    takeProfit: safeTakeProfit,
    stopLoss: safeStopLoss,
    maxTrades: safeMaxTrades,
    tradesRemaining: safeMaxTrades,
    tickCount: 0,
    tradesPlaced: 0,
    wins: 0,
    losses: 0,
    realizedPnl: 0,
    startedAt: new Date().toISOString(),
    lastSignal: initialLockedPred
      ? `Synced prediction ${initialLockedPred.prediction_id} · ${normalizedCt} target ${resolvedTargetDigit}`
      : `${normalizedCt} target ${resolvedTargetDigit} ready`,
    coolingDownUntil: null,
    recentPrices: seedPrices.slice(-20),
    barrier: resolvedTargetDigit,
    duration: Number.isFinite(Number(cfg.duration)) && Number(cfg.duration) > 0 ? Number(cfg.duration) : 1,
    durationUnit: cfg.durationUnit || 't',
    multiplier: Number.isFinite(Number(cfg.multiplier)) && Number(cfg.multiplier) > 0 ? Number(cfg.multiplier) : 100,
    growthRate: Number.isFinite(Number(cfg.growthRate)) && Number(cfg.growthRate) > 0 ? Number(cfg.growthRate) : 0.02,
    executionMode: resolvedExecutionMode,
    connectedAccountId: resolvedConnectedAccountId,
    accountMode: targetMode,
    executionSpeed: 'normal',
    analyserSync: initialLockedPred ? Boolean(cfg.analyserSync ?? true) : false,
    unsubscribeTick: null,
    nextTradeTimer: null,
    nextTradeEligibleMs: 0,
    executionIntervalMs: safeIntervalMs,
    demoNetProfitPct: safeDemoNetPct,
    isExecutingTrade: false,
    executingStartedAt: 0,
    lastTradeAt: 0,
    winStreak: 0,
    lossStreak: 0,
    winStep: STAKE_PROGRESSION_INCREMENT,
    maxWinSteps: STAKE_PROGRESSION_TRADES,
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
    thenPurchase: normalizedCt,
    elseEnabled: false,
    elsePurchase: normalizedCt,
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
    lockedPredictedDigit: lockedPredDigit,
    lockedContractType: initialLockedPred ? normalizedCt : null,
    predictionEligibility: initialEligibility,
    runState: 'idle',
    journal: [],
  };

  appendJournal(
    session,
    'info',
    resolvedExecutionMode === 'deriv' && resolvedDerivLoginId
      ? `Using live Real Deriv account (${resolvedDerivLoginId}) · Max ${safeMaxTrades} trades · 3s cadence.`
      : resolvedIsDbLocked
        ? `Using DB-locked ${targetMode === 'real' ? 'Real' : 'Demo'} account (site settlement) · Max ${safeMaxTrades} trades · 3s cadence.`
        : `Using ${targetMode === 'real' ? 'Real' : 'Demo'} USD account · Max ${safeMaxTrades} trades · 3s cadence.`
  );
  if (initialLockedPred) {
    appendJournal(
      session,
      'info',
      `Prediction-linked run ${runId}: ${initialLockedPred.prediction_id} · ${normalizedCt} target ${resolvedTargetDigit}.`,
      {
        symbol: effectiveSymbol,
        contractType: normalizedCt,
        side: normalizedCt,
        barrier: resolvedTargetDigit,
      }
    );
  } else if (expiredStartNotice) {
    appendJournal(session, 'warning', expiredStartNotice, {
      symbol: effectiveSymbol,
      contractType: normalizedCt,
      side: normalizedCt,
      barrier: resolvedTargetDigit,
    });
  }

  session.unsubscribeTick = derivWs.onTick((tick) => {
    if (tick.symbol === session.symbol && session.running && !session.stoppedFlag) {
      evaluateAndExecuteBotTick(session, tick).catch(() => {});
    }
  });

  activeSessions.set(sKey, session);
  addNotification(
    cfg.userId,
    'Bot Started',
    `[${session.accountMode.toUpperCase()}] ${session.strategyName} active on ${session.symbol} (${session.contractType}, $${session.baseStake}, max ${safeMaxTrades} trades).`,
    'bot'
  ).catch(() => {});

  await Promise.race([
    evaluateAndExecuteBotTick(session, latestTick),
    new Promise<void>((resolve) => setTimeout(resolve, 2500)),
  ]);
  const snap = serializeTelemetry(session);
  lastTelemetryByKey.set(sKey, snap);
  derivWs.emitUserEvent(cfg.userId, 'bot_status', snap);
  return snap;
}

export async function stopBotSession(
  userId: number,
  reason = 'Stopped by trader',
  accountMode?: 'real' | 'demo',
  terminalStatus: 'STOPPED' | 'COMPLETED' | 'FAILED' = 'STOPPED'
): Promise<BotTelemetry | null> {
  const keysToStop: string[] = accountMode
    ? [sessionKey(userId, accountMode)]
    : [sessionKey(userId, 'demo'), sessionKey(userId, 'real')];

  let lastSnap: BotTelemetry | null = null;
  for (const key of keysToStop) {
    const session = activeSessions.get(key);
    if (!session) {
      // Also ensure any lingering RUNNING run in DB for this user+mode is marked STOPPED immediately
      const modeOnly = key.endsWith(':real') ? 'real' : 'demo';
      await execute(
        `UPDATE bot_execution_runs
         SET status = $1, stop_reason = $2, completed_at = COALESCE(completed_at, NOW()), updated_at = NOW()
         WHERE user_id = $3 AND account_mode = $4 AND status = 'RUNNING'`,
        [terminalStatus, reason, userId, modeOnly]
      ).catch(() => {});
      continue;
    }

    session.stoppedFlag = true;
    session.running = false;
    session.coolingDownUntil = null;
    if (session.nextTradeTimer) {
      clearTimeout(session.nextTradeTimer);
      session.nextTradeTimer = null;
    }
    if (session.unsubscribeTick) {
      session.unsubscribeTick();
      session.unsubscribeTick = null;
    }
    if (session.openOrderPollTimer) {
      clearTimeout(session.openOrderPollTimer);
      session.openOrderPollTimer = null;
    }

    const isManualOrReplace =
      reason.toLowerCase().includes('stopped by trader') ||
      reason.toLowerCase().includes('replaced by');
    if (isManualOrReplace || (session.runState !== 'won' && session.runState !== 'lost')) {
      session.runState = 'idle';
    }
    session.lastSignal = reason;

    await execute(
      `UPDATE bot_execution_runs
       SET status = $1,
           stop_reason = $2,
           completed_trade_count = $3,
           current_stake = $4,
           progression_active = $5,
           progression_trades_remaining = $6,
           completed_at = COALESCE(completed_at, NOW()),
           updated_at = NOW()
       WHERE run_id = $7 AND user_id = $8`,
      [
        terminalStatus,
        reason,
        session.wins + session.losses,
        session.currentStake,
        session.progressionActive,
        session.progressionTradesRemaining,
        session.runId,
        userId,
      ]
    ).catch(() => {});

    const snap = serializeTelemetry(session);
    lastTelemetryByKey.set(key, snap);
    activeSessions.delete(key);
    derivWs.emitUserEvent(userId, 'bot_status', snap);
    await addNotification(
      userId,
      terminalStatus === 'COMPLETED' ? 'Bot Run Completed' : 'Bot Stopped',
      `[${session.accountMode.toUpperCase()}] ${session.strategyName}: ${reason}. Net P/L: $${session.realizedPnl.toFixed(2)}`,
      'bot'
    ).catch(() => {});
    lastSnap = snap;
  }
  if (botLastPersistAt.size > 500) botLastPersistAt.clear();
  return lastSnap;
}

export async function stopAllBotSessionsForUser(userId: number): Promise<void> {
  await stopBotSession(userId, 'Account deleted by administrator', undefined, 'STOPPED').catch(() => {});
  lastTelemetryByKey.delete(sessionKey(userId, 'demo'));
  lastTelemetryByKey.delete(sessionKey(userId, 'real'));
}

export async function closeAllBotOrders(userId: number, accountMode?: 'real' | 'demo') {
  return bulkCloseOrders(userId, 'bot', accountMode);
}

export function getBotStatus(userId: number, accountMode?: 'real' | 'demo'): BotTelemetry {
  if (accountMode) {
    const session = activeSessions.get(sessionKey(userId, accountMode));
    if (session) return serializeTelemetry(session);
    const cached = lastTelemetryByKey.get(sessionKey(userId, accountMode));
    if (cached) return cached;
  } else {
    const activeReal = activeSessions.get(sessionKey(userId, 'real'));
    if (activeReal) return serializeTelemetry(activeReal);
    const activeDemo = activeSessions.get(sessionKey(userId, 'demo'));
    if (activeDemo) return serializeTelemetry(activeDemo);
    const cachedDemo = lastTelemetryByKey.get(sessionKey(userId, 'demo'));
    if (cachedDemo) return cachedDemo;
  }
  return {
    running: false,
    runId: '',
    runState: 'idle',
    strategyName: '',
    strategyType: 'QuantumProfitProgression',
    symbol: '1HZ100V',
    contractType: 'DIGITMATCH',
    targetDigit: '0',
    baseStake: 1,
    currentStake: 1,
    nextStake: 1,
    maxStake: 5,
    progressionActive: false,
    progressionTradesRemaining: 0,
    martingaleStep: 0,
    martingaleFactor: 2.0,
    takeProfit: 10,
    stopLoss: 5,
    maxTrades: BOT_MAX_TRADES_PER_RUN,
    tradesRemaining: BOT_MAX_TRADES_PER_RUN,
    tickCount: 0,
    tradesPlaced: 0,
    wins: 0,
    losses: 0,
    realizedPnl: 0,
    startedAt: '',
    lastSignal: 'Idle',
    coolingDownUntil: null,
    recentPrices: [],
    accountMode: accountMode === 'real' ? 'real' : 'demo',
    executionSpeed: 'normal',
    analyserSync: false,
    growthRate: 0.02,
    journal: [],
  };
}

export async function getBotStatusFromDb(userId: number, accountMode?: 'real' | 'demo'): Promise<BotTelemetry> {
  const mem = getBotStatus(userId, accountMode);
  if (mem.running) return mem;

  const settings = await getUserDbotSettings(userId);
  const modeFilter = accountMode === 'real' ? 'real' : accountMode === 'demo' ? 'demo' : null;
  const latestRun = await queryOne<any>(
    `SELECT * FROM bot_execution_runs
     WHERE user_id = $1 ${modeFilter ? 'AND account_mode = $2' : ''}
     ORDER BY started_at DESC
     LIMIT 1`,
    modeFilter ? [userId, modeFilter] : [userId]
  ).catch(() => null);

  if (!latestRun) {
    return {
      ...mem,
      symbol: settings.instrument,
      contractType: settings.contract_type,
      targetDigit: settings.target_digit,
      baseStake: settings.stake_amount,
      currentStake: settings.stake_amount,
      nextStake: settings.stake_amount,
      maxStake: settings.max_stake,
      takeProfit: settings.take_profit,
      stopLoss: settings.stop_loss,
      maxTrades: settings.max_trades,
      tradesRemaining: settings.max_trades,
    };
  }

  const runAgg = await queryOne<{ wins: number; losses: number; pnl: number; total_placed: number }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'CLOSED' AND pnl > 0)::int as wins,
       COUNT(*) FILTER (WHERE status = 'CLOSED' AND pnl <= 0)::int as losses,
       COALESCE(SUM(CASE WHEN status = 'CLOSED' THEN pnl ELSE 0 END), 0) as pnl,
       COUNT(*)::int as total_placed
     FROM virtual_orders
     WHERE user_id = $1 AND run_id = $2`,
    [userId, latestRun.run_id]
  ).catch(() => null);

  const maxTrades = Math.min(BOT_MAX_TRADES_PER_RUN, Math.max(1, Number(latestRun.max_trades || BOT_MAX_TRADES_PER_RUN)));
  const wins = Number(runAgg?.wins || 0);
  const losses = Number(runAgg?.losses || 0);

  return {
    ...mem,
    running: false,
    runId: latestRun.run_id,
    runState: wins + losses > 0 ? (latestRun.last_outcome === 'WON' ? 'won' : 'lost') : 'idle',
    symbol: latestRun.symbol || settings.instrument,
    contractType: latestRun.contract_type || settings.contract_type,
    targetDigit: latestRun.target_digit || settings.target_digit,
    baseStake: Number(latestRun.initial_stake ?? settings.stake_amount),
    currentStake: Number(latestRun.current_stake ?? settings.stake_amount),
    nextStake: Number(latestRun.current_stake ?? settings.stake_amount),
    maxStake: Number(latestRun.max_stake ?? settings.max_stake),
    progressionActive: Boolean(latestRun.progression_active),
    progressionTradesRemaining: Number(latestRun.progression_trades_remaining || 0),
    takeProfit: settings.take_profit,
    stopLoss: settings.stop_loss,
    maxTrades,
    tradesRemaining: Math.max(0, maxTrades - (wins + losses)),
    tradesPlaced: Number(runAgg?.total_placed || latestRun.completed_trade_count || 0),
    wins,
    losses,
    realizedPnl: Number(Number(runAgg?.pnl || 0).toFixed(2)),
    startedAt: latestRun.started_at ? new Date(latestRun.started_at).toISOString() : '',
    lastSignal: latestRun.stop_reason || `Last run ${latestRun.status}`,
    accountMode: latestRun.account_mode === 'real' ? 'real' : 'demo',
    quantumPredictionId: latestRun.prediction_id || null,
  };
}

/**
 * Recover interrupted bot runs & open bot orders cleanly after application restart:
 * - Settles any orphaned virtual OPEN orders or recovers real Deriv contracts without fabricating outcomes.
 * - Updates completed_trade_count and ensures max_trades <= 3 is never exceeded.
 * - Marks interrupted RUNNING runs STOPPED/COMPLETED safely so duplicate background loops never spawn.
 */
export async function restoreBotRunsOnStartup(): Promise<{ recoveredRuns: number; settledOrders: number }> {
  let recoveredRuns = 0;
  let settledOrders = 0;

  const runningRuns = await query<any>(
    `SELECT * FROM bot_execution_runs WHERE status = 'RUNNING' ORDER BY started_at ASC`
  ).catch(() => []);

  for (const run of runningRuns) {
    recoveredRuns += 1;
    if (run.pending_order_id) {
      const ord = await queryOne<{ id: number; status: string; execution_mode: string }>(
        'SELECT id, status, execution_mode FROM virtual_orders WHERE id = $1',
        [run.pending_order_id]
      ).catch(() => null);
      if (ord && ord.status === 'OPEN') {
        if (ord.execution_mode === 'deriv') {
          await recoverAndSettleDerivOrder(ord.id).catch(() => {});
        } else {
          await settleVirtualDigitalOrder(ord.id).catch(() => {});
        }
        settledOrders += 1;
      }
    }

    const agg = await queryOne<{ settled_count: number; last_pnl: number | null }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'CLOSED')::int as settled_count,
         MAX(id) as max_id
       FROM virtual_orders
       WHERE user_id = $1 AND run_id = $2`,
      [run.user_id, run.run_id]
    ).catch(() => ({ settled_count: Number(run.completed_trade_count || 0), last_pnl: null }));

    const settledCount = Math.min(
      BOT_MAX_TRADES_PER_RUN,
      Math.max(Number(run.completed_trade_count || 0), Number(agg?.settled_count || 0))
    );
    const maxAllowed = Math.min(BOT_MAX_TRADES_PER_RUN, Math.max(1, Number(run.max_trades || BOT_MAX_TRADES_PER_RUN)));
    const nextStatus = settledCount >= maxAllowed ? 'COMPLETED' : 'STOPPED';
    const nextReason =
      settledCount >= maxAllowed
        ? `Completed max ${maxAllowed} trades`
        : 'Interrupted by server restart — state preserved';

    await execute(
      `UPDATE bot_execution_runs
       SET status = $1,
           stop_reason = $2,
           completed_trade_count = $3,
           pending_order_id = NULL,
           completed_at = COALESCE(completed_at, NOW()),
           updated_at = NOW()
       WHERE run_id = $4`,
      [nextStatus, nextReason, settledCount, run.run_id]
    ).catch(() => {});
  }

  return { recoveredRuns, settledOrders };
}
