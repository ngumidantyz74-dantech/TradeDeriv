import crypto from 'node:crypto';
import { query, queryOne, execute } from '../db.ts';
import { derivFeed } from './deriv-feed.ts';
import { placeTerminalOrder, closeTerminalPosition } from './engine.ts';
import { convertToAccountCurrency, roundToDigits, type Mt5Side } from '../../src/terminal/utils/mt5Math.ts';

let workerTimer: NodeJS.Timeout | null = null;
let workerRunning = false;

export interface ScalperTickOptions {
  botId?: number;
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
      ? await query<any>(
          `SELECT * FROM terminal_scalper_bots WHERE id = $1`,
          [opts.botId]
        )
      : await query<any>(
          `SELECT * FROM terminal_scalper_bots WHERE status = 'active' ORDER BY id ASC`
        );

    for (const bot of botRows) {
      const botId = Number(bot.id);
      const intervalSec = Math.max(1, Number(bot.trade_interval_seconds || 30));
      const maxConcurrent = Math.max(1, Number(bot.max_concurrent_trades || 1));
      const winRatePct = Math.max(0, Math.min(100, Number(bot.target_win_rate_pct ?? 75)));
      const minProfit = Math.max(0, Number(bot.min_profit_usd ?? 0.5));
      const maxProfit = Math.max(minProfit, Number(bot.max_profit_usd ?? 5));

      const assignments = await query<any>(
        `SELECT ba.*, a.user_id, a.account_number, a.currency, a.status AS account_status, a.trading_enabled
         FROM terminal_scalper_bot_accounts ba
         INNER JOIN terminal_accounts a ON a.id = ba.account_id
         WHERE ba.bot_id = $1 AND ba.is_enabled = TRUE`,
        [botId]
      );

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

        // 1. Check open positions tracked for this bot + account and close any due ones
        const openPositions = await getOpenBotPositions(botId, accountId);
        const holdMs = Math.max(1500, Math.min(intervalSec * 1000 * 0.7, 25000));
        const now = Date.now();
        let remainingOpen = openPositions.length;

        for (const pos of openPositions) {
          const openedMs = new Date(pos.opened_at).getTime();
          const dueToClose = opts.forceCloseAll || now - openedMs >= holdMs;
          if (!dueToClose) continue;

          try {
            const roll = crypto.randomInt(0, 10_000) / 100; // 0.00 - 99.99
            const isWin = roll < winRatePct;
            const magnitude = Math.max(0.01, randomBetween(minProfit, maxProfit));
            const signedTarget = isWin ? magnitude : -magnitude;

            const side: Mt5Side = pos.side === 'sell' ? 'sell' : 'buy';
            const overrideClosePrice = computeTargetClosePrice({
              side,
              openPrice: Number(pos.open_price),
              volume: Number(pos.volume),
              targetProfitUsd: signedTarget,
              digits: spec.digits,
              tickSize: spec.tickSize,
              contractSize: spec.contractSize,
              quoteCurrency: spec.quoteCurrency,
              baseCurrency: spec.baseCurrency,
              accountCurrency: String(ba.currency || 'USD'),
            });

            const closeResult = await closeTerminalPosition({
              userId: ownerUserId,
              positionId: Number(pos.id),
              reason: 'Market Close',
              overrideClosePrice,
              adminBypass: true,
            });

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
                Number(pos.id),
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
                Number(pos.id),
                Number(pos.ticket_number),
                spec.symbol,
                pos.side === 'sell' ? 'sell' : 'buy',
                Number(pos.volume),
                String(err?.message || 'Close error').slice(0, 400),
              ]
            ).catch(() => {});
          }
        }

        // If forceCloseAll was requested without forceOpen, don't open new trades
        if (opts.forceCloseAll && !opts.forceOpen) continue;

        // Only auto-open when bot is active or explicitly forced via admin tick
        if (bot.status !== 'active' && !opts.forceOpen) continue;

        // 2. Check daily profit target
        const dailyTarget = ba.daily_profit_target !== null && ba.daily_profit_target !== undefined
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

        // 4. Open a real atomic position with clean empty comment (zero bot leakage to user UI)
        const quote = derivFeed.getQuote(spec.symbol);
        if (!quote) {
          stats.skipped++;
          continue;
        }
        const side: Mt5Side = crypto.randomInt(0, 2) === 0 ? 'buy' : 'sell';
        const rawLot = Number(ba.custom_lot_size || bot.lot_size || spec.minVolume);
        const lot = Math.max(spec.minVolume, Math.min(spec.maxVolume, rawLot));
        const point = spec.tickSize > 0 ? spec.tickSize : Math.pow(10, -Math.max(0, spec.digits));
        const slPts = Number(bot.sl_points || 0);
        const tpPts = Number(bot.tp_points || 0);
        const entryRef = side === 'buy' ? quote.ask : quote.bid;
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
          });

          if (placed?.position) {
            await execute(
              `INSERT INTO terminal_scalper_bot_logs
                 (bot_id, account_id, position_id, ticket_number, symbol, side, volume, action, profit, message)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'open',0,$8)`,
              [
                botId,
                accountId,
                Number(placed.position.id),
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

export function startScalperBotWorker(intervalMs = 4000): void {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    runScalperBotTick().catch((err) => {
      console.warn('[ScalperBotWorker] tick warning:', err?.message || err);
    });
  }, Math.max(2000, intervalMs));
  workerTimer.unref?.();
}

export function stopScalperBotWorker(): void {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}
