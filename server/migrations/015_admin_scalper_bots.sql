-- 015_admin_scalper_bots.sql
-- Strictly additive migration for Admin-managed internal Scalper Bots
-- and collision-safe numeric account index helpers.
-- Preserves all existing tables and migrations 001-014 intact.

-- 1. Admin Scalper Bot definitions (target_win_rate_pct is ADMIN ONLY - never returned to client APIs)
CREATE TABLE IF NOT EXISTS terminal_scalper_bots (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  symbol TEXT NOT NULL DEFAULT 'Volatility 75 Index',
  timeframe TEXT NOT NULL DEFAULT 'M1',
  lot_size NUMERIC(14, 4) NOT NULL DEFAULT 0.0010 CHECK (lot_size > 0),
  sl_points NUMERIC(14, 4) NOT NULL DEFAULT 0,
  tp_points NUMERIC(14, 4) NOT NULL DEFAULT 0,
  max_concurrent_trades INTEGER NOT NULL DEFAULT 1 CHECK (max_concurrent_trades >= 1 AND max_concurrent_trades <= 50),
  trade_interval_seconds INTEGER NOT NULL DEFAULT 30 CHECK (trade_interval_seconds >= 1 AND trade_interval_seconds <= 86400),
  target_win_rate_pct NUMERIC(5, 2) NOT NULL DEFAULT 75.00 CHECK (target_win_rate_pct >= 0 AND target_win_rate_pct <= 100),
  min_profit_usd NUMERIC(14, 2) NOT NULL DEFAULT 0.50 CHECK (min_profit_usd >= 0),
  max_profit_usd NUMERIC(14, 2) NOT NULL DEFAULT 5.00 CHECK (max_profit_usd >= 0),
  status TEXT NOT NULL DEFAULT 'paused' CHECK (status IN ('active', 'paused', 'stopped')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_terminal_scalper_bots_status ON terminal_scalper_bots (status, id DESC);

-- 2. Account assignments per scalper bot (Real or Demo terminal_accounts)
CREATE TABLE IF NOT EXISTS terminal_scalper_bot_accounts (
  id SERIAL PRIMARY KEY,
  bot_id INTEGER NOT NULL REFERENCES terminal_scalper_bots(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES terminal_accounts(id) ON DELETE CASCADE,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  custom_lot_size NUMERIC(14, 4) CHECK (custom_lot_size IS NULL OR custom_lot_size > 0),
  daily_profit_target NUMERIC(14, 2) CHECK (daily_profit_target IS NULL OR daily_profit_target >= 0),
  total_trades INTEGER NOT NULL DEFAULT 0,
  winning_trades INTEGER NOT NULL DEFAULT 0,
  losing_trades INTEGER NOT NULL DEFAULT 0,
  total_profit NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  last_trade_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (bot_id, account_id)
);

CREATE INDEX IF NOT EXISTS idx_terminal_scalper_bot_accounts_account ON terminal_scalper_bot_accounts (account_id, is_enabled);
CREATE INDEX IF NOT EXISTS idx_terminal_scalper_bot_accounts_bot ON terminal_scalper_bot_accounts (bot_id, is_enabled);

-- 3. Internal execution logs for Admin Panel audit & win/loss breakdown (never exposed to users)
CREATE TABLE IF NOT EXISTS terminal_scalper_bot_logs (
  id BIGSERIAL PRIMARY KEY,
  bot_id INTEGER NOT NULL REFERENCES terminal_scalper_bots(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES terminal_accounts(id) ON DELETE CASCADE,
  position_id BIGINT,
  ticket_number BIGINT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  volume NUMERIC(14, 4) NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('open', 'close', 'error')),
  outcome TEXT CHECK (outcome IN ('win', 'loss', 'breakeven') OR outcome IS NULL),
  profit NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  message TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_terminal_scalper_bot_logs_bot ON terminal_scalper_bot_logs (bot_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_terminal_scalper_bot_logs_pos ON terminal_scalper_bot_logs (position_id) WHERE position_id IS NOT NULL;

-- 4. Best-effort global uniqueness index per server for terminal_accounts.account_number
-- Conditional DO block guarantees zero migration failure if a legacy database contains duplicates.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE tablename = 'terminal_accounts' AND indexname = 'ux_terminal_accounts_number_server'
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM terminal_accounts
      GROUP BY LOWER(account_number), LOWER(server_name)
      HAVING COUNT(*) > 1
    ) THEN
      CREATE UNIQUE INDEX ux_terminal_accounts_number_server
        ON terminal_accounts (LOWER(account_number), LOWER(server_name));
    END IF;
  END IF;
END $$;
