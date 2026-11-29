-- 003_quantum_dbot_multiuser.sql
-- Multi-user isolated Quantum Analyser sessions, user DBOT settings, atomic execution runs,
-- profit-based stake progression logs, and order lifecycle audit columns.

CREATE TABLE IF NOT EXISTS analysis_sessions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  contract_type TEXT NOT NULL DEFAULT 'DIGITMATCH',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  source_tick_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  active_prediction_id TEXT DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  stopped_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_analysis_sessions_user_status
  ON analysis_sessions (user_id, status, started_at DESC);

ALTER TABLE quantum_predictions ADD COLUMN IF NOT EXISTS predicted_digit TEXT NOT NULL DEFAULT '';
ALTER TABLE quantum_predictions ADD COLUMN IF NOT EXISTS target_digit TEXT NOT NULL DEFAULT '';
ALTER TABLE quantum_predictions ADD COLUMN IF NOT EXISTS source_tick_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE quantum_predictions ADD COLUMN IF NOT EXISTS stopped_at TIMESTAMPTZ;
ALTER TABLE quantum_predictions ADD COLUMN IF NOT EXISTS session_id INTEGER;

UPDATE quantum_predictions
SET predicted_digit = COALESCE(NULLIF(predicted_digit, ''), barrier, ''),
    source_tick_timestamp = COALESCE(source_tick_timestamp, generated_at, NOW())
WHERE predicted_digit = '' OR source_tick_timestamp IS NULL;

CREATE TABLE IF NOT EXISTS quantum_prediction_events (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  prediction_id TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_quantum_prediction_events_user_time
  ON quantum_prediction_events (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_dbot_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  instrument TEXT NOT NULL DEFAULT '1HZ100V',
  contract_type TEXT NOT NULL DEFAULT 'DIGITMATCH',
  target_digit TEXT NOT NULL DEFAULT '0',
  stake_amount DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  duration INTEGER NOT NULL DEFAULT 1,
  duration_unit TEXT NOT NULL DEFAULT 't',
  take_profit DOUBLE PRECISION NOT NULL DEFAULT 10.0,
  stop_loss DOUBLE PRECISION NOT NULL DEFAULT 5.0,
  max_stake DOUBLE PRECISION NOT NULL DEFAULT 5.0,
  max_trades INTEGER NOT NULL DEFAULT 4 CHECK (max_trades >= 1 AND max_trades <= 4),
  auto_trade BOOLEAN NOT NULL DEFAULT FALSE,
  demo_net_profit_pct DOUBLE PRECISION NOT NULL DEFAULT 90.0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bot_execution_runs (
  run_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_mode TEXT NOT NULL DEFAULT 'demo',
  execution_mode TEXT NOT NULL DEFAULT 'virtual',
  symbol TEXT NOT NULL,
  contract_type TEXT NOT NULL DEFAULT 'DIGITMATCH',
  target_digit TEXT NOT NULL DEFAULT '',
  prediction_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'RUNNING',
  completed_trade_count INTEGER NOT NULL DEFAULT 0,
  failed_trade_count INTEGER NOT NULL DEFAULT 0,
  max_trades INTEGER NOT NULL DEFAULT 4 CHECK (max_trades >= 1 AND max_trades <= 4),
  pending_order_id INTEGER,
  initial_stake DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  current_stake DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  max_stake DOUBLE PRECISION NOT NULL DEFAULT 5.0,
  progression_active BOOLEAN NOT NULL DEFAULT FALSE,
  progression_trades_remaining INTEGER NOT NULL DEFAULT 0,
  last_outcome TEXT NOT NULL DEFAULT '',
  stop_reason TEXT NOT NULL DEFAULT '',
  last_settled_at TIMESTAMPTZ,
  next_trade_eligible_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bot_execution_runs_user_status
  ON bot_execution_runs (user_id, status, started_at DESC);

CREATE TABLE IF NOT EXISTS stake_progression_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  order_id INTEGER,
  previous_stake DOUBLE PRECISION NOT NULL,
  next_stake DOUBLE PRECISION NOT NULL,
  delta DOUBLE PRECISION NOT NULL,
  reason TEXT NOT NULL,
  trades_remaining INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stake_progression_logs_user_run
  ON stake_progression_logs (user_id, run_id, created_at DESC);

ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS target_digit TEXT DEFAULT '';
ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS run_id TEXT DEFAULT '';
ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT DEFAULT '';
ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS net_profit DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS gross_payout DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS is_demo_simulated BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS result_visible_until TIMESTAMPTZ;
ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS execution_error TEXT DEFAULT '';
ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS demo_force_outcome TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_virtual_orders_idempotency
  ON virtual_orders (user_id, idempotency_key)
  WHERE idempotency_key <> '';

CREATE INDEX IF NOT EXISTS idx_virtual_orders_run_id
  ON virtual_orders (user_id, run_id, id DESC)
  WHERE run_id <> '';
