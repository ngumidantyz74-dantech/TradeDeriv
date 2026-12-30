-- 004_metat5_integration.sql
-- Non-destructive additive schema for TRADE DERIV <-> METAT5 SSO, broker-authoritative
-- CFD fund allocations, internal CFD trading execution, and append-only financial ledger.

CREATE TABLE IF NOT EXISTS metat5_sso_tickets (
  jti TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  state_hash TEXT NOT NULL,
  browser_bind_hash TEXT NOT NULL,
  account_mode TEXT NOT NULL CHECK (account_mode IN ('real', 'demo')),
  bucket TEXT NOT NULL CHECK (bucket IN ('mt5_standard', 'mt5_gold')),
  issuer TEXT NOT NULL,
  audience TEXT NOT NULL,
  target_url TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  consumed_ip TEXT,
  consumed_user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_metat5_sso_tickets_user_exp
  ON metat5_sso_tickets (user_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS metat5_accounts (
  id SERIAL PRIMARY KEY,
  account_uid TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_mode TEXT NOT NULL CHECK (account_mode IN ('real', 'demo')),
  bucket TEXT NOT NULL CHECK (bucket IN ('mt5_standard', 'mt5_gold')),
  currency TEXT NOT NULL DEFAULT 'USD',
  leverage INTEGER NOT NULL DEFAULT 100 CHECK (leverage >= 1 AND leverage <= 2000),
  allocated_balance NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (allocated_balance >= 0),
  reserved_margin NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (reserved_margin >= 0),
  realized_pnl NUMERIC(18,2) NOT NULL DEFAULT 0,
  total_fees NUMERIC(18,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, account_mode, bucket)
);
CREATE INDEX IF NOT EXISTS idx_metat5_accounts_user
  ON metat5_accounts (user_id, account_mode, bucket);

CREATE TABLE IF NOT EXISTS metat5_positions (
  id SERIAL PRIMARY KEY,
  position_uid TEXT NOT NULL UNIQUE,
  account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_mode TEXT NOT NULL CHECK (account_mode IN ('real', 'demo')),
  bucket TEXT NOT NULL CHECK (bucket IN ('mt5_standard', 'mt5_gold')),
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  volume_initial NUMERIC(18,4) NOT NULL CHECK (volume_initial > 0),
  volume_open NUMERIC(18,4) NOT NULL CHECK (volume_open >= 0),
  contract_size NUMERIC(18,4) NOT NULL DEFAULT 100 CHECK (contract_size > 0),
  leverage INTEGER NOT NULL DEFAULT 100 CHECK (leverage >= 1 AND leverage <= 2000),
  entry_price NUMERIC(18,6) NOT NULL CHECK (entry_price > 0),
  current_price NUMERIC(18,6) NOT NULL CHECK (current_price > 0),
  exit_price NUMERIC(18,6),
  margin_reserved NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (margin_reserved >= 0),
  sl_price NUMERIC(18,6),
  tp_price NUMERIC(18,6),
  floating_pnl NUMERIC(18,2) NOT NULL DEFAULT 0,
  realized_pnl NUMERIC(18,2) NOT NULL DEFAULT 0,
  fees_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  swap_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  external_ref TEXT UNIQUE,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_metat5_positions_user_status
  ON metat5_positions (user_id, status, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_positions_account_status
  ON metat5_positions (account_id, status);

CREATE TABLE IF NOT EXISTS metat5_orders (
  id SERIAL PRIMARY KEY,
  order_uid TEXT NOT NULL UNIQUE,
  account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_mode TEXT NOT NULL CHECK (account_mode IN ('real', 'demo')),
  bucket TEXT NOT NULL CHECK (bucket IN ('mt5_standard', 'mt5_gold')),
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  order_type TEXT NOT NULL CHECK (order_type IN ('BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP')),
  volume NUMERIC(18,4) NOT NULL CHECK (volume > 0),
  contract_size NUMERIC(18,4) NOT NULL DEFAULT 100 CHECK (contract_size > 0),
  leverage INTEGER NOT NULL DEFAULT 100 CHECK (leverage >= 1 AND leverage <= 2000),
  trigger_price NUMERIC(18,6) NOT NULL CHECK (trigger_price > 0),
  sl_price NUMERIC(18,6),
  tp_price NUMERIC(18,6),
  margin_reserved NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (margin_reserved >= 0),
  filled_position_uid TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'FILLED', 'CANCELLED', 'EXPIRED')),
  external_ref TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_metat5_orders_user_status
  ON metat5_orders (user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_orders_account_status
  ON metat5_orders (account_id, status);

CREATE TABLE IF NOT EXISTS metat5_financial_ledger (
  id BIGSERIAL PRIMARY KEY,
  entry_uid TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE CASCADE,
  account_mode TEXT NOT NULL CHECK (account_mode IN ('real', 'demo')),
  bucket TEXT NOT NULL CHECK (bucket IN ('mt5_standard', 'mt5_gold')),
  entry_type TEXT NOT NULL CHECK (entry_type IN (
    'ALLOCATION_IN',
    'ALLOCATION_OUT',
    'MARGIN_RESERVE',
    'MARGIN_RELEASE',
    'TRADE_FEE',
    'REALIZED_PNL',
    'SWAP',
    'RECONCILIATION'
  )),
  direction TEXT NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
  amount NUMERIC(18,2) NOT NULL CHECK (amount >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  balance_before NUMERIC(18,2) NOT NULL,
  balance_after NUMERIC(18,2) NOT NULL,
  reserved_before NUMERIC(18,2) NOT NULL,
  reserved_after NUMERIC(18,2) NOT NULL,
  reference_id TEXT NOT NULL,
  position_uid TEXT,
  order_uid TEXT,
  actor TEXT NOT NULL DEFAULT 'metat5',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_metat5_ledger_user_time
  ON metat5_financial_ledger (user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_ledger_account_time
  ON metat5_financial_ledger (account_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_ledger_ref
  ON metat5_financial_ledger (reference_id);

CREATE TABLE IF NOT EXISTS metat5_audit_events (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'denied', 'error')),
  ip_address TEXT,
  user_agent TEXT,
  reference_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_metat5_audit_events_user_time
  ON metat5_audit_events (user_id, id DESC);

-- Append-only immutability enforcement on financial ledger and audit log
CREATE OR REPLACE FUNCTION prevent_metat5_append_only_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'METAT5 table % is append-only; % is not permitted', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_metat5_ledger_no_update_delete ON metat5_financial_ledger;
CREATE TRIGGER trg_metat5_ledger_no_update_delete
BEFORE UPDATE OR DELETE ON metat5_financial_ledger
FOR EACH ROW EXECUTE FUNCTION prevent_metat5_append_only_mutation();

DROP TRIGGER IF EXISTS trg_metat5_audit_no_update_delete ON metat5_audit_events;
CREATE TRIGGER trg_metat5_audit_no_update_delete
BEFORE UPDATE OR DELETE ON metat5_audit_events
FOR EACH ROW EXECUTE FUNCTION prevent_metat5_append_only_mutation();
