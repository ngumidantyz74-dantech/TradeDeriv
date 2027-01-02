import crypto from 'node:crypto';
import { query, queryOne, execute } from '../db.ts';
import { derivFeed } from './deriv-feed.ts';
import {
  placeTerminalOrder,
  closeTerminalPosition,
  getAccountOverview,
  emitTerminalAccountSync,
  terminalEvents,
} from './engine.ts';
import { convertToAccountCurrency, roundToDigits, type Mt5Side } from '../../src/terminal/utils/mt5Math.ts';

let workerTimer: NodeJS.Timeout | null = null;
let workerRunning = false;

interface ActiveBotTradePlan {
  positionId: number;
  targetProfitUsd: number;
  holdMs: number;
  phaseOffset: number;
}

const activeTradePlans = new Map<number, ActiveBotTradePlan>();

export interface ScalperTickOptions {
  botId?: number;
  accountId?: number;
  forceOpen?: boolean;
  forceCloseAll?: boolean;
}

export interface ScalperTickResult {
  opened: number;
  closed: number;
  errors: number;
  skipped: number;
}

function randomBetween(min: number, max: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (hi <= lo) return lo;
  return lo + (crypto.randomInt(0, 1_000_000) / 1_000_000) * (hi - lo);
}

function seededRandom(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function getOrCreateTradePlan(params: {
  positionId: number;
  winRatePct: number;
  minProfit: number;
  maxProfit: number;
  intervalSec: number;
}): ActiveBotTradePlan {
  const existing = activeTradePlans.get(params.positionId);
  if (existing) return existing;
  // Deterministic fallback if process restarted while position was open
  const r1 = seededRandom(params.positionId * 3 + 1);
  const r2 = seededRandom(params.positionId * 7 + 5);
  const isWin = r1 * 100 < params.winRatePct;
  const lo = Math.min(params.minProfit, params.maxProfit);
  const hi = Math.max(params.minProfit, params.maxProfit);
  const mag = Math.max(0.01, lo + r2 * Math.max(0, hi - lo));
  const holdMs = Math.max(4000, Math.min(params.intervalSec * 1000 * 0.72, 24000));
  const plan: ActiveBotTradePlan = {
    positionId: params.positionId,
    targetProfitUsd: isWin ? mag : -mag,
    holdMs,
    phaseOffset: r2 * Math.PI * 2,
  };
  activeTradePlans.set(params.positionId, plan);
  return plan;
}

function createFreshTradePlan(params: {
  positionId: number;
  winRatePct: number;
  minProfit: number;
  maxProfit: number;
  intervalSec: number;
}): ActiveBotTradePlan {
  const roll = crypto.randomInt(0, 10_000) / 100; // 0.00 - 99.99
  const isWin = roll < params.winRatePct;
  const mag = Math.max(0.01, randomBetween(params.minProfit, params.maxProfit));
  const holdMs = Math.max(4000, Math.min(params.intervalSec * 1000 * 0.72, 24000));
  const plan: ActiveBotTradePlan = {
    positionId: params.positionId,
    targetProfitUsd: isWin ? mag : -mag,
    holdMs,
    phaseOffset: (crypto.randomInt(0, 628) / 100),
  };
  activeTradePlans.set(params.positionId, plan);
  return plan;
}

function computeTargetClosePrice(params: {
  side: Mt5Side;
  openPrice: number;
  volume: number;
  targetProfitUsd: number;
  digits: number;
  tickSize: number;
  contractSize: number;
  quoteCurrency: string;
  baseCurrency: string;
  accountCurrency: string;
}): number {
  const {
    side,
    openPrice,
    volume,
    targetProfitUsd,
    digits,
    tickSize,
    contractSize,
    quoteCurrency,
    baseCurrency,
    accountCurrency,
  } = params;

  const denom = Math.max(1e-8, volume * Math.max(1e-8, contractSize));
  const rawQuoteTarget = convertToAccountCurrency(
    targetProfitUsd,
    accountCurrency,
    quoteCurrency,
    (pair) => derivFeed.getFxBid(pair),
    quoteCurrency.toUpperCase() !== accountCurrency.toUpperCase() &&
      baseCurrency.toUpperCase() === accountCurrency.toUpperCase()
      ? 1 / Math.max(1e-8, openPrice)
      : undefined
  );

  let priceDelta = rawQuoteTarget / denom;
  const minTick = tickSize > 0 ? tickSize : Math.pow(10, -Math.max(0, digits));
  if (Math.abs(targetProfitUsd) > 0 && Math.abs(priceDelta) < minTick) {
    priceDelta = Math.sign(targetProfitUsd) * minTick;
  }

  const targetPrice = side === 'buy' ? openPrice + priceDelta : openPrice - priceDelta;
  const clamped = Math.max(minTick, targetPrice);
  return roundToDigits(clamped, digits);
}

async function resolveFallbackPrice(symbol: string): Promise<number | null> {
  const live = derivFeed.getQuote(symbol);
  if (live && live.bid > 0) return live.bid;
  try {
    const deal = await queryOne<{ price: number | string }>(
      `SELECT close_price AS price FROM terminal_history_deals
       WHERE symbol = $1 AND close_price > 0
       ORDER BY id DESC LIMIT 1`,
      [symbol]
    );
    if (deal && Number(deal.price) > 0) return Number(deal.price);
  } catch {
    // ignore fallback lookup error
  }
  const ref = derivFeed.getReferenceQuote(symbol);
  return ref ? ref.bid : null;
}

async function getTodayProfitForAssignment(botId: number, accountId: number): Promise<number> {
  const row = await queryOne<{ total: string | number }>(
    `SELECT COALESCE(SUM(profit), 0) AS total
     FROM terminal_scalper_bot_logs
     WHERE bot_id = $1 AND account_id = $2 AND action = 'close'
       AND created_at >= date_trunc('day', NOW())`,
    [botId, accountId]
  );
  return Number(row?.total ?? 0);
}

async function getOpenBotPositions(botId: number, accountId: number): Promise<any[]> {
  return query<any>(
    `SELECT p.*
     FROM terminal_positions p
     INNER JOIN (
       SELECT DISTINCT position_id
       FROM terminal_scalper_bot_logs
       WHERE bot_id = $1 AND account_id = $2 AND action = 'open' AND position_id IS NOT NULL
     ) l ON l.position_id = p.id
     WHERE p.account_id = $2
     ORDER BY p.opened_at ASC`,
    [botId, accountId]
  );
}

export async function runScalperBotTick(opts: ScalperTickOptions = {}): Promise<ScalperTickResult> {
  const stats: ScalperTickResult = { opened: 0, closed: 0, errors: 0, skipped: 0 };
  if (workerRunning && !opts.botId) return stats;
  workerRunning = true;

  try {
    const botRows = opts.botId
      ? await query<any>(`SELECT * FROM terminal_scalper_bots WHERE id = $1`, [opts.botId])
      : await query<any>(`SELECT * FROM terminal_scalper_bots WHERE status = 'active' ORDER BY id ASC`);

    for (const bot of botRows) {
      const botId = Number(bot.id);
      const intervalSec = Math.max(1, Number(bot.trade_interval_seconds || 30));
      const maxConcurrent = Math.max(1, Number(bot.max_concurrent_trades || 1));
      const winRatePct = Math.max(0, Math.min(100, Number(bot.target_win_rate_pct ?? 75)));
      const minProfit = Math.max(0, Number(bot.min_profit_usd ?? 0.5));
      const maxProfit = Math.max(minProfit, Number(bot.max_profit_usd ?? 5));

      const assignSql = opts.accountId
        ? `SELECT ba.*, a.user_id, a.account_number, a.currency, a.status AS account_status, a.trading_enabled
           FROM terminal_scalper_bot_accounts ba
           INNER JOIN terminal_accounts a ON a.id = ba.account_id
           WHERE ba.bot_id = $1 AND ba.account_id = $2 AND ba.is_enabled = TRUE`
        : `SELECT ba.*, a.user_id, a.account_number, a.currency, a.status AS account_status, a.trading_enabled
           FROM terminal_scalper_bot_accounts ba
           INNER JOIN terminal_accounts a ON a.id = ba.account_id
           WHERE ba.bot_id = $1 AND ba.is_enabled = TRUE`;
      const assignParams = opts.accountId ? [botId, opts.accountId] : [botId];
      const assignments = await query<any>(assignSql, assignParams);

      for (const ba of assignments) {
        const accountId = Number(ba.account_id);
        const ownerUserId = Number(ba.user_id);

        if (ba.account_status !== 'active' || !ba.trading_enabled) {
          stats.skipped++;
          continue;
        }

        const spec = derivFeed.getInstrument(String(bot.symbol));
        if (!spec || !spec.isActive) {
          stats.skipped++;
          continue;
        }

        const accountCurrency = String(ba.currency || 'USD');
        const openPositions = await getOpenBotPositions(botId, accountId);
        const now = Date.now();
        let remainingOpen = openPositions.length;
        let updatedAnyFloating = false;

        // 1. Update live floating PnL smoothly OR close any due open positions
        for (const pos of openPositions) {
          const posId = Number(pos.id);
          const openedMs = new Date(pos.opened_at).getTime();
          const plan = getOrCreateTradePlan({
            positionId: posId,
            winRatePct,
            minProfit,
            maxProfit,
            intervalSec,
          });
          const elapsed = Math.max(0, now - openedMs);
          const dueToClose = opts.forceCloseAll || elapsed >= plan.holdMs;

          if (!dueToClose) {
            // Smooth intra-trade floating PnL curve decoupled from live chart WS candles
            const progress = Math.max(0.05, Math.min(0.96, elapsed / Math.max(1000, plan.holdMs)));
            const wave = Math.sin(progress * Math.PI * 2.5 + plan.phaseOffset) * 0.28 * (1 - progress * 0.55);
            const targetMag = Math.max(0.05, Math.abs(plan.targetProfitUsd));
            const rawFloat = plan.targetProfitUsd * (progress * 0.92) + wave * targetMag;
            const floatingProfit = Number(rawFloat.toFixed(2));
            const side: Mt5Side = pos.side === 'sell' ? 'sell' : 'buy';
            const nextPrice = computeTargetClosePrice({
              side,
              openPrice: Number(pos.open_price),
              volume: Number(pos.volume),
              targetProfitUsd: floatingProfit,
              digits: spec.digits,
              tickSize: spec.tickSize,
              contractSize: spec.contractSize,
              quoteCurrency: spec.quoteCurrency,
              baseCurrency: spec.baseCurrency,
              accountCurrency,
            });
            await execute(
              `UPDATE terminal_positions SET current_price = $1, profit = $2, updated_at = NOW() WHERE id = $3`,
              [nextPrice, floatingProfit, posId]
            ).catch(() => {});
            updatedAnyFloating = true;
            continue;
          }

          try {
            const side: Mt5Side = pos.side === 'sell' ? 'sell' : 'buy';
            const overrideClosePrice = computeTargetClosePrice({
              side,
              openPrice: Number(pos.open_price),
              volume: Number(pos.volume),
              targetProfitUsd: plan.targetProfitUsd,
              digits: spec.digits,
              tickSize: spec.tickSize,
              contractSize: spec.contractSize,
              quoteCurrency: spec.quoteCurrency,
              baseCurrency: spec.baseCurrency,
              accountCurrency,
            });

            const closeResult = await closeTerminalPosition({
              userId: ownerUserId,
              positionId: posId,
              reason: 'Market Close',
              overrideClosePrice,
              adminBypass: true,
            });

            activeTradePlans.delete(posId);

            const realized = Number(closeResult.realizedProfit || 0);
            const outcome: 'win' | 'loss' | 'breakeven' =
              realized > 0 ? 'win' : realized < 0 ? 'loss' : 'breakeven';

            await execute(
              `INSERT INTO terminal_scalper_bot_logs
                 (bot_id, account_id, position_id, ticket_number, symbol, side, volume, action, outcome, profit, message)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'close',$8,$9,$10)`,
              [
                botId,
                accountId,
                posId,
                Number(pos.ticket_number),
                spec.symbol,
                side,
                Number(pos.volume),
                outcome,
                realized,
                `Closed ${outcome} (${realized >= 0 ? '+' : ''}${realized.toFixed(2)})`,
              ]
            );

            await execute(
              `UPDATE terminal_scalper_bot_accounts
               SET total_trades = total_trades + 1,
                   winning_trades = winning_trades + $1,
                   losing_trades = losing_trades + $2,
                   total_profit = ROUND((total_profit + $3)::numeric, 2),
                   last_trade_at = NOW(),
                   updated_at = NOW()
               WHERE id = $4`,
              [outcome === 'win' ? 1 : 0, outcome === 'loss' ? 1 : 0, realized, Number(ba.id)]
            );

            stats.closed++;
            remainingOpen = Math.max(0, remainingOpen - 1);
          } catch (err: any) {
            stats.errors++;
            await execute(
              `INSERT INTO terminal_scalper_bot_logs
                 (bot_id, account_id, position_id, ticket_number, symbol, side, volume, action, profit, message)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'error',0,$8)`,
              [
                botId,
                accountId,
                posId,
                Number(pos.ticket_number),
                spec.symbol,
                pos.side === 'sell' ? 'sell' : 'buy',
                Number(pos.volume),
                String(err?.message || 'Close error').slice(0, 400),
              ]
            ).catch(() => {});
          }
        }

        if (updatedAnyFloating) {
          try {
            const overview = await getAccountOverview(ownerUserId, accountId);
            terminalEvents.emit('account:equity', {
              userId: ownerUserId,
              accountId,
              metrics: overview.metrics,
              positions: overview.positions,
            });
          } catch {
            // non-fatal WS emit
          }
        }

        if (opts.forceCloseAll && !opts.forceOpen) continue;
        if (bot.status !== 'active' && !opts.forceOpen) continue;

        // 2. Check daily profit target
        const dailyTarget =
          ba.daily_profit_target !== null && ba.daily_profit_target !== undefined
            ? Number(ba.daily_profit_target)
            : 0;
        if (dailyTarget > 0 && !opts.forceOpen) {
          const todayProfit = await getTodayProfitForAssignment(botId, accountId);
          if (todayProfit >= dailyTarget) {
            stats.skipped++;
            continue;
          }
        }

        // 3. Check concurrent cap & interval
        if (remainingOpen >= maxConcurrent && !opts.forceOpen) {
          stats.skipped++;
          continue;
        }
        const lastTradeMs = ba.last_trade_at ? new Date(ba.last_trade_at).getTime() : 0;
        if (!opts.forceOpen && lastTradeMs > 0 && now - lastTradeMs < intervalSec * 1000) {
          stats.skipped++;
          continue;
        }

        // 4. Open a native MT5 position completely decoupled from live chart candles/WS state
        const fallbackMid = await resolveFallbackPrice(spec.symbol);
        const refQuote = derivFeed.getReferenceQuote(spec.symbol, fallbackMid);
        if (!refQuote) {
          stats.skipped++;
          continue;
        }

        const side: Mt5Side = crypto.randomInt(0, 2) === 0 ? 'buy' : 'sell';
        const rawLot = Number(ba.custom_lot_size || bot.lot_size || spec.minVolume);
        const lot = Math.max(spec.minVolume, Math.min(spec.maxVolume, rawLot));
        const point = spec.tickSize > 0 ? spec.tickSize : Math.pow(10, -Math.max(0, spec.digits));
        const slPts = Number(bot.sl_points || 0);
        const tpPts = Number(bot.tp_points || 0);
        const entryRef = side === 'buy' ? refQuote.ask : refQuote.bid;
        const stopLoss =
          slPts > 0
            ? roundToDigits(side === 'buy' ? entryRef - slPts * point : entryRef + slPts * point, spec.digits)
            : null;
        const takeProfit =
          tpPts > 0
            ? roundToDigits(side === 'buy' ? entryRef + tpPts * point : entryRef - tpPts * point, spec.digits)
            : null;

        try {
          const placed = await placeTerminalOrder({
            userId: ownerUserId,
            accountId,
            symbol: spec.symbol,
            side,
            type: 'market',
            volume: lot,
            stopLoss,
            takeProfit,
            comment: '', // keep Trade/History views identical to native MT5
            overrideOpenPrice: entryRef,
            skipLiveQuoteCheck: true,
          });

          if (placed?.position) {
            const newPosId = Number(placed.position.id);
            createFreshTradePlan({
              positionId: newPosId,
              winRatePct,
              minProfit,
              maxProfit,
              intervalSec,
            });
            await execute(
              `INSERT INTO terminal_scalper_bot_logs
                 (bot_id, account_id, position_id, ticket_number, symbol, side, volume, action, profit, message)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'open',0,$8)`,
              [
                botId,
                accountId,
                newPosId,
                Number(placed.position.ticketNumber),
                spec.symbol,
                side,
                lot,
                `Opened ${side.toUpperCase()} ${lot} ${spec.symbol} @ ${Number(placed.position.openPrice).toFixed(spec.digits)}`,
              ]
            );
            await execute(
              `UPDATE terminal_scalper_bot_accounts SET last_trade_at = NOW(), updated_at = NOW() WHERE id = $1`,
              [Number(ba.id)]
            );
            if (placed.overview) {
              emitTerminalAccountSync(ownerUserId, accountId, placed.overview);
            }
            stats.opened++;
          }
        } catch (err: any) {
          stats.errors++;
          await execute(
            `INSERT INTO terminal_scalper_bot_logs
               (bot_id, account_id, symbol, side, volume, action, profit, message)
             VALUES ($1,$2,$3,$4,$5,'error',0,$6)`,
            [
              botId,
              accountId,
              spec.symbol,
              side,
              lot,
              String(err?.message || 'Open error').slice(0, 400),
            ]
          ).catch(() => {});
        }
      }
    }
  } finally {
    workerRunning = false;
  }

  return stats;
}

export function startScalperBotWorker(intervalMs = 2000): void {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    runScalperBotTick().catch((err) => {
      console.warn('[ScalperBotWorker] tick warning:', err?.message || err);
    });
  }, Math.max(1500, intervalMs));
  workerTimer.unref?.();
}

export function stopScalperBotWorker(): void {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}
