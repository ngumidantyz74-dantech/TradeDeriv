-- 005_metat5_broker_engine.sql
-- Authoritative TRADE DERIV CFD Brokerage Engine schema (additive & idempotent):
--   - Extends metat5_ledger_entries.entry_type CHECK constraint for broker settlements
--   - Authoritative instrument specifications (metat5_instruments)
--   - Market & pending orders (metat5_orders)
--   - Open & closed CFD positions (metat5_positions)
--   - Immutable append-only executions/deals (metat5_deals)
--   - Persisted real-time broker event outbox for WebSocket sequencing & resync (metat5_broker_events)
--   - Idempotent daily swap rollover tracking (metat5_swap_rollovers)

-- 1. Safely extend metat5_accounts with event sequencing & risk state columns
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS account_event_seq BIGINT NOT NULL DEFAULT 0;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS swap_free BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS margin_call_notified_at TIMESTAMPTZ;

-- 2. Safely expand metat5_ledger_entries.entry_type CHECK constraint to cover full brokerage settlements
DO $$
DECLARE
  c_rec RECORD;
BEGIN
  FOR c_rec IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = current_schema()
      AND rel.relname = 'metat5_ledger_entries'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%entry_type%'
  LOOP
    EXECUTE format('ALTER TABLE metat5_ledger_entries DROP CONSTRAINT %I', c_rec.conname);
  END LOOP;

  ALTER TABLE metat5_ledger_entries
    ADD CONSTRAINT metat5_ledger_entries_entry_type_check
    CHECK (entry_type IN (
      'allocation',
      'withdrawal',
      'realized_pnl',
      'commission',
      'swap',
      'stop_out',
      'margin_lock',
      'margin_release',
      'reconciliation_note',
      'status_change',
      'margin_sync'
    ));
END $$;

-- 3. Authoritative broker CFD instrument specifications
CREATE TABLE IF NOT EXISTS metat5_instruments (
  symbol TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  category TEXT NOT NULL,
  market TEXT NOT NULL,
  submarket TEXT NOT NULL DEFAULT '',
  base_currency TEXT NOT NULL DEFAULT '',
  quote_currency TEXT NOT NULL DEFAULT 'USD',
  digits INTEGER NOT NULL DEFAULT 5 CHECK (digits >= 0 AND digits <= 8),
  pip_size NUMERIC(18, 8) NOT NULL CHECK (pip_size > 0),
  tick_size NUMERIC(18, 8) NOT NULL CHECK (tick_size > 0),
  tick_value NUMERIC(18, 8) NOT NULL CHECK (tick_value > 0),
  contract_size NUMERIC(18, 4) NOT NULL CHECK (contract_size > 0),
  default_spread NUMERIC(18, 8) NOT NULL DEFAULT 0 CHECK (default_spread >= 0),
  spread_points NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (spread_points >= 0),
  min_volume NUMERIC(12, 4) NOT NULL DEFAULT 0.01 CHECK (min_volume > 0),
  max_volume NUMERIC(12, 4) NOT NULL DEFAULT 100.00 CHECK (max_volume > 0),
  volume_step NUMERIC(12, 4) NOT NULL DEFAULT 0.01 CHECK (volume_step > 0),
  max_leverage INTEGER NOT NULL DEFAULT 1000 CHECK (max_leverage >= 1),
  margin_rate NUMERIC(12, 6) NOT NULL DEFAULT 0.001 CHECK (margin_rate > 0),
  commission_per_lot NUMERIC(12, 4) NOT NULL DEFAULT 3.50 CHECK (commission_per_lot >= 0),
  swap_long NUMERIC(12, 4) NOT NULL DEFAULT -2.50,
  swap_short NUMERIC(12, 4) NOT NULL DEFAULT -1.50,
  slippage_max_points NUMERIC(12, 2) NOT NULL DEFAULT 30 CHECK (slippage_max_points >= 0),
  stops_level_points NUMERIC(12, 2) NOT NULL DEFAULT 5 CHECK (stops_level_points >= 0),
  execution_policy TEXT NOT NULL DEFAULT 'market' CHECK (execution_policy IN ('market', 'instant')),
  is_tradable BOOLEAN NOT NULL DEFAULT TRUE,
  trading_hours_json JSONB NOT NULL DEFAULT '{"alwaysOpen": true}'::jsonb,
  pricing_source TEXT NOT NULL DEFAULT 'deriv_public_feed',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Market & pending orders
CREATE TABLE IF NOT EXISTS metat5_orders (
  id BIGSERIAL PRIMARY KEY,
  order_uid TEXT NOT NULL UNIQUE,
  metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE RESTRICT,
  metat5_account_ref TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  symbol TEXT NOT NULL REFERENCES metat5_instruments(symbol) ON DELETE RESTRICT,
  order_type TEXT NOT NULL CHECK (order_type IN ('MARKET', 'BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP')),
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  volume NUMERIC(12, 4) NOT NULL CHECK (volume > 0),
  requested_price NUMERIC(18, 8),
  trigger_price NUMERIC(18, 8),
  executed_price NUMERIC(18, 8),
  sl NUMERIC(18, 8),
  tp NUMERIC(18, 8),
  slippage_max_points NUMERIC(12, 2) NOT NULL DEFAULT 20,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'filled', 'rejected', 'cancelled', 'expired')),
  rejection_reason TEXT NOT NULL DEFAULT '',
  position_uid TEXT,
  idempotency_key TEXT,
  request_fingerprint TEXT,
  comment TEXT NOT NULL DEFAULT '',
  quote_epoch BIGINT,
  quote_source TEXT NOT NULL DEFAULT '',
  actor_type TEXT NOT NULL DEFAULT 'service' CHECK (actor_type IN ('user', 'service', 'admin', 'system')),
  actor_id TEXT NOT NULL DEFAULT 'metat5',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  filled_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ
);

-- 5. Open & closed CFD positions
CREATE TABLE IF NOT EXISTS metat5_positions (
  id BIGSERIAL PRIMARY KEY,
  position_uid TEXT NOT NULL UNIQUE,
  metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE RESTRICT,
  metat5_account_ref TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  symbol TEXT NOT NULL REFERENCES metat5_instruments(symbol) ON DELETE RESTRICT,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  initial_volume NUMERIC(12, 4) NOT NULL CHECK (initial_volume > 0),
  open_volume NUMERIC(12, 4) NOT NULL CHECK (open_volume >= 0),
  contract_size NUMERIC(18, 4) NOT NULL CHECK (contract_size > 0),
  open_price NUMERIC(18, 8) NOT NULL CHECK (open_price > 0),
  current_price NUMERIC(18, 8) NOT NULL DEFAULT 0,
  close_price NUMERIC(18, 8),
  sl NUMERIC(18, 8),
  tp NUMERIC(18, 8),
  margin_required NUMERIC(18, 2) NOT NULL DEFAULT 0.00 CHECK (margin_required >= 0),
  commission_paid NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  swap_accrued NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  realized_pnl NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  unrealized_pnl NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  leverage_used INTEGER NOT NULL DEFAULT 1000 CHECK (leverage_used >= 1),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  close_reason TEXT NOT NULL DEFAULT '' CHECK (close_reason IN ('', 'manual', 'partial_close', 'sl', 'tp', 'stop_out', 'admin')),
  open_order_uid TEXT NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

-- 6. Immutable append-only executions/deals ledger
CREATE TABLE IF NOT EXISTS metat5_deals (
  id BIGSERIAL PRIMARY KEY,
  deal_uid TEXT NOT NULL UNIQUE,
  position_uid TEXT,
  order_uid TEXT,
  metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE RESTRICT,
  metat5_account_ref TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  symbol TEXT NOT NULL,
  deal_type TEXT NOT NULL CHECK (deal_type IN ('open', 'partial_close', 'close', 'sl', 'tp', 'stop_out', 'commission', 'swap')),
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  volume NUMERIC(12, 4) NOT NULL CHECK (volume >= 0),
  price NUMERIC(18, 8) NOT NULL CHECK (price >= 0),
  bid NUMERIC(18, 8) NOT NULL DEFAULT 0,
  ask NUMERIC(18, 8) NOT NULL DEFAULT 0,
  spread NUMERIC(18, 8) NOT NULL DEFAULT 0,
  quote_epoch BIGINT,
  quote_source TEXT NOT NULL DEFAULT '',
  gross_pnl NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  commission NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  swap NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  net_pnl NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  balance_after NUMERIC(18, 2) NOT NULL,
  ledger_entry_uid TEXT,
  idempotency_key TEXT,
  actor_type TEXT NOT NULL DEFAULT 'service' CHECK (actor_type IN ('user', 'service', 'admin', 'system')),
  actor_id TEXT NOT NULL DEFAULT 'metat5',
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Persisted real-time broker events outbox for WebSocket delivery & gapless resync
CREATE TABLE IF NOT EXISTS metat5_broker_events (
  event_seq BIGSERIAL PRIMARY KEY,
  event_uid TEXT NOT NULL UNIQUE,
  metat5_account_ref TEXT NOT NULL,
  account_seq BIGINT NOT NULL CHECK (account_seq >= 1),
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Additive compatibility guards for pre-existing broker tables created by earlier deployments
ALTER TABLE metat5_orders ADD COLUMN IF NOT EXISTS order_uid TEXT;
ALTER TABLE metat5_orders ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE metat5_orders ADD COLUMN IF NOT EXISTS symbol TEXT;
ALTER TABLE metat5_orders ADD COLUMN IF NOT EXISTS status TEXT;
ALTER TABLE metat5_orders ADD COLUMN IF NOT EXISTS rejection_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE metat5_orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE metat5_orders ADD COLUMN IF NOT EXISTS filled_at TIMESTAMPTZ;
ALTER TABLE metat5_orders ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

UPDATE metat5_orders
SET order_uid = 'ord_legacy_' || id::text
WHERE order_uid IS NULL OR BTRIM(order_uid) = '';

UPDATE metat5_orders
SET status = CASE
  WHEN filled_at IS NOT NULL THEN 'filled'
  WHEN cancelled_at IS NOT NULL THEN 'cancelled'
  WHEN COALESCE(BTRIM(rejection_reason), '') <> '' THEN 'rejected'
  ELSE 'pending'
END
WHERE status IS NULL OR BTRIM(status) = '';

ALTER TABLE metat5_orders ALTER COLUMN status SET DEFAULT 'pending';
ALTER TABLE metat5_orders ALTER COLUMN status SET NOT NULL;

ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS position_uid TEXT;
ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS user_id INTEGER;
ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS symbol TEXT;
ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS open_volume NUMERIC(12, 4) NOT NULL DEFAULT 0;
ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS status TEXT;
ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;

UPDATE metat5_positions
SET position_uid = 'pos_legacy_' || id::text
WHERE position_uid IS NULL OR BTRIM(position_uid) = '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY(con.conkey)
    WHERE nsp.nspname = current_schema()
      AND rel.relname = 'metat5_positions'
      AND con.contype IN ('u', 'p')
      AND array_length(con.conkey, 1) = 1
      AND att.attname = 'position_uid'
  ) THEN
    ALTER TABLE metat5_positions
      ADD CONSTRAINT uq_metat5_positions_position_uid UNIQUE (position_uid);
  END IF;
END $$;

UPDATE metat5_positions
SET status = CASE
  WHEN closed_at IS NOT NULL OR COALESCE(open_volume, 0) = 0 THEN 'closed'
  ELSE 'open'
END
WHERE status IS NULL OR BTRIM(status) = '';

ALTER TABLE metat5_positions ALTER COLUMN status SET DEFAULT 'open';
ALTER TABLE metat5_positions ALTER COLUMN status SET NOT NULL;

-- 8. Daily swap rollover idempotency ledger
CREATE TABLE IF NOT EXISTS metat5_swap_rollovers (
  position_uid TEXT NOT NULL REFERENCES metat5_positions(position_uid) ON DELETE CASCADE,
  rollover_date TEXT NOT NULL,
  swap_amount NUMERIC(18, 2) NOT NULL,
  deal_uid TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (position_uid, rollover_date)
);

ALTER TABLE metat5_deals ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE metat5_deals ADD COLUMN IF NOT EXISTS position_uid TEXT;
ALTER TABLE metat5_deals ADD COLUMN IF NOT EXISTS user_id INTEGER;

ALTER TABLE metat5_broker_events ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE metat5_broker_events ADD COLUMN IF NOT EXISTS account_seq BIGINT NOT NULL DEFAULT 1;

-- Indexes for high-throughput order matching, risk monitoring, history & event catch-up
CREATE INDEX IF NOT EXISTS idx_metat5_orders_account_status ON metat5_orders (metat5_account_ref, status, id DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_orders_pending_symbol ON metat5_orders (symbol, status) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_metat5_orders_idem ON metat5_orders (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_metat5_positions_account_status ON metat5_positions (metat5_account_ref, status, id DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_positions_open_symbol ON metat5_positions (symbol) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_metat5_positions_user ON metat5_positions (user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_deals_account_time ON metat5_deals (metat5_account_ref, id DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_deals_position ON metat5_deals (position_uid, id ASC) WHERE position_uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_metat5_deals_user_time ON metat5_deals (user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_broker_events_account_seq ON metat5_broker_events (metat5_account_ref, account_seq ASC);
CREATE INDEX IF NOT EXISTS idx_metat5_broker_events_global_seq ON metat5_broker_events (metat5_account_ref, event_seq ASC);
CREATE INDEX IF NOT EXISTS idx_metat5_instruments_category ON metat5_instruments (category, is_tradable);

-- Enforce immutability of metat5_deals via the existing append-only trigger function
DROP TRIGGER IF EXISTS trg_metat5_deals_no_update ON metat5_deals;
CREATE TRIGGER trg_metat5_deals_no_update
  BEFORE UPDATE OR DELETE ON metat5_deals
  FOR EACH ROW EXECUTE FUNCTION metat5_prevent_ledger_mutation();
