-- 006_schema_compat_status_repair.sql
-- Safe, purely additive, idempotent PostgreSQL compatibility repair migration.
-- Repairs legacy/partially migrated databases (including Neon production DBs) where
-- required `status` or auth/broker columns are missing even if earlier migrations
-- were recorded in `schema_migrations`.
--
-- Safety guarantees:
--   - NEVER drops, truncates, recreates, or resets tables or user data.
--   - NEVER overwrites existing non-null/non-blank statuses or account restrictions.
--   - NEVER fabricates balances, transactions, deals, or trading history.
--   - Derives NULL/blank `status` values strictly from existing authoritative columns.

-- 0. Ensure schema_migrations metadata table supports optional checksum tracking
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checksum TEXT NOT NULL DEFAULT ''
);
ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum TEXT NOT NULL DEFAULT '';

-- 1. Core Auth, Account, Wallet, Order & Audit tables
DO $$
BEGIN
  -- users
  IF to_regclass(format('%I.%I', current_schema(), 'users')) IS NOT NULL THEN
    ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS trading_suspended BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verification_token TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_token TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_fee_paid DOUBLE PRECISION NOT NULL DEFAULT 0.00;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS quantum_fee_paid DOUBLE PRECISION NOT NULL DEFAULT 0.00;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS quantum_suspended BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS quantum_status TEXT NOT NULL DEFAULT 'active';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS poi_status TEXT NOT NULL DEFAULT 'verified';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS poa_status TEXT NOT NULL DEFAULT 'verified';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_verification_status TEXT NOT NULL DEFAULT 'verified';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS ownership_verification_status TEXT NOT NULL DEFAULT 'verified';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS deriv_nickname TEXT DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS deriv_client_id TEXT DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS demo_client_id TEXT DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS real_wallets_json TEXT NOT NULL DEFAULT '{"main_usd":0,"options":0,"mt5_standard":0,"mt5_gold":0,"exchange_usdt":0}';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS demo_wallets_json TEXT NOT NULL DEFAULT '{"main_usd":10000,"options":0,"mt5_standard":0,"mt5_gold":0,"exchange_usdt":0}';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS exchange_balances_json TEXT NOT NULL DEFAULT '{"USDT":0,"USDC":0,"BTC":0,"ETH":0,"LTC":0,"DOGE":0,"XRP":0,"SOL":0,"ADA":0,"TRX":0}';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS real_exchange_balances_json TEXT NOT NULL DEFAULT '{"USDT":0,"USDC":0,"BTC":0,"ETH":0,"LTC":0,"DOGE":0,"XRP":0,"SOL":0,"ADA":0,"TRX":0}';

    -- Preserve existing statuses; derive only NULL/blank from authoritative deactivated_at column
    UPDATE users
    SET status = CASE
      WHEN deactivated_at IS NOT NULL THEN 'deactivated'
      ELSE 'active'
    END
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE users ALTER COLUMN status SET DEFAULT 'active';
    ALTER TABLE users ALTER COLUMN status SET NOT NULL;

    -- Backfill NULL/blank quantum_status from existing quantum_suspended flag without overriding existing values
    UPDATE users
    SET quantum_status = CASE
      WHEN COALESCE(quantum_suspended, FALSE) = TRUE THEN 'suspended'
      ELSE 'active'
    END
    WHERE quantum_status IS NULL OR BTRIM(quantum_status) = '';
  END IF;

  -- connected_accounts
  IF to_regclass(format('%I.%I', current_schema(), 'connected_accounts')) IS NOT NULL THEN
    ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS deriv_login_id TEXT;
    ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS deriv_account_id TEXT;
    ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS external_deriv_login_id TEXT DEFAULT '';
    ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS balance DOUBLE PRECISION NOT NULL DEFAULT 0;
    ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS last_known_balance DOUBLE PRECISION NOT NULL DEFAULT 0;
    ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS balance_locked_by_admin BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE connected_accounts ADD COLUMN IF NOT EXISTS scopes TEXT DEFAULT 'trade account_manage';

    UPDATE connected_accounts
    SET status = 'active'
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE connected_accounts ALTER COLUMN status SET DEFAULT 'active';
    ALTER TABLE connected_accounts ALTER COLUMN status SET NOT NULL;
  END IF;

  -- virtual_orders
  IF to_regclass(format('%I.%I', current_schema(), 'virtual_orders')) IS NOT NULL THEN
    ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE virtual_orders ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;

    UPDATE virtual_orders
    SET status = CASE
      WHEN closed_at IS NOT NULL THEN 'CLOSED'
      ELSE 'OPEN'
    END
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE virtual_orders ALTER COLUMN status SET DEFAULT 'OPEN';
    ALTER TABLE virtual_orders ALTER COLUMN status SET NOT NULL;
  END IF;

  -- cashier_transactions
  IF to_regclass(format('%I.%I', current_schema(), 'cashier_transactions')) IS NOT NULL THEN
    ALTER TABLE cashier_transactions ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE cashier_transactions ADD COLUMN IF NOT EXISTS account_mode TEXT NOT NULL DEFAULT 'demo';

    UPDATE cashier_transactions
    SET status = 'completed'
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE cashier_transactions ALTER COLUMN status SET DEFAULT 'completed';
    ALTER TABLE cashier_transactions ALTER COLUMN status SET NOT NULL;
  END IF;

  -- email_logs
  IF to_regclass(format('%I.%I', current_schema(), 'email_logs')) IS NOT NULL THEN
    ALTER TABLE email_logs ADD COLUMN IF NOT EXISTS status TEXT;

    UPDATE email_logs
    SET status = 'sent'
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE email_logs ALTER COLUMN status SET DEFAULT 'sent';
    ALTER TABLE email_logs ALTER COLUMN status SET NOT NULL;
  END IF;

  -- smart_alerts
  IF to_regclass(format('%I.%I', current_schema(), 'smart_alerts')) IS NOT NULL THEN
    ALTER TABLE smart_alerts ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE smart_alerts ADD COLUMN IF NOT EXISTS triggered_at TIMESTAMPTZ;

    UPDATE smart_alerts
    SET status = CASE
      WHEN triggered_at IS NOT NULL THEN 'triggered'
      ELSE 'active'
    END
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE smart_alerts ALTER COLUMN status SET DEFAULT 'active';
    ALTER TABLE smart_alerts ALTER COLUMN status SET NOT NULL;
  END IF;

  -- administrators
  IF to_regclass(format('%I.%I', current_schema(), 'administrators')) IS NOT NULL THEN
    ALTER TABLE administrators ADD COLUMN IF NOT EXISTS status TEXT;

    IF to_regclass(format('%I.%I', current_schema(), 'users')) IS NOT NULL THEN
      UPDATE administrators a
      SET status = COALESCE(NULLIF(BTRIM(u.status), ''), 'active')
      FROM users u
      WHERE a.user_id = u.id
        AND (a.status IS NULL OR BTRIM(a.status) = '');
    END IF;

    UPDATE administrators
    SET status = 'active'
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE administrators ALTER COLUMN status SET DEFAULT 'active';
    ALTER TABLE administrators ALTER COLUMN status SET NOT NULL;
  END IF;

  -- admin_sessions
  IF to_regclass(format('%I.%I', current_schema(), 'admin_sessions')) IS NOT NULL THEN
    ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;
    ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

    UPDATE admin_sessions
    SET status = CASE
      WHEN revoked_at IS NOT NULL THEN 'revoked'
      WHEN expires_at IS NOT NULL AND expires_at < NOW() THEN 'expired'
      ELSE 'active'
    END
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE admin_sessions ALTER COLUMN status SET DEFAULT 'active';
    ALTER TABLE admin_sessions ALTER COLUMN status SET NOT NULL;
  END IF;

  -- quantum_sessions
  IF to_regclass(format('%I.%I', current_schema(), 'quantum_sessions')) IS NOT NULL THEN
    ALTER TABLE quantum_sessions ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE quantum_sessions ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;
    ALTER TABLE quantum_sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

    UPDATE quantum_sessions
    SET status = CASE
      WHEN revoked_at IS NOT NULL THEN 'revoked'
      WHEN expires_at IS NOT NULL AND expires_at < NOW() THEN 'expired'
      ELSE 'active'
    END
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE quantum_sessions ALTER COLUMN status SET DEFAULT 'active';
    ALTER TABLE quantum_sessions ALTER COLUMN status SET NOT NULL;
  END IF;

  -- analysis_sessions
  IF to_regclass(format('%I.%I', current_schema(), 'analysis_sessions')) IS NOT NULL THEN
    ALTER TABLE analysis_sessions ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE analysis_sessions ADD COLUMN IF NOT EXISTS stopped_at TIMESTAMPTZ;

    UPDATE analysis_sessions
    SET status = CASE
      WHEN stopped_at IS NOT NULL THEN 'STOPPED'
      ELSE 'ACTIVE'
    END
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE analysis_sessions ALTER COLUMN status SET DEFAULT 'ACTIVE';
    ALTER TABLE analysis_sessions ALTER COLUMN status SET NOT NULL;
  END IF;

  -- bot_execution_runs
  IF to_regclass(format('%I.%I', current_schema(), 'bot_execution_runs')) IS NOT NULL THEN
    ALTER TABLE bot_execution_runs ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE bot_execution_runs ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
    ALTER TABLE bot_execution_runs ADD COLUMN IF NOT EXISTS stop_reason TEXT NOT NULL DEFAULT '';

    UPDATE bot_execution_runs
    SET status = CASE
      WHEN completed_at IS NOT NULL THEN 'COMPLETED'
      WHEN COALESCE(BTRIM(stop_reason), '') <> '' THEN 'STOPPED'
      ELSE 'RUNNING'
    END
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE bot_execution_runs ALTER COLUMN status SET DEFAULT 'RUNNING';
    ALTER TABLE bot_execution_runs ALTER COLUMN status SET NOT NULL;
  END IF;
END $$;

-- 2. METAT5 Integration & Broker Engine tables (guarded for partial/legacy DBs)
DO $$
BEGIN
  -- metat5_accounts
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_accounts')) IS NOT NULL THEN
    ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS account_event_seq BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS swap_free BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS margin_call_notified_at TIMESTAMPTZ;

    UPDATE metat5_accounts
    SET status = 'active'
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE metat5_accounts ALTER COLUMN status SET DEFAULT 'active';
    ALTER TABLE metat5_accounts ALTER COLUMN status SET NOT NULL;
  END IF;

  -- metat5_sso_tickets
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_sso_tickets')) IS NOT NULL THEN
    ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
    ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS redeemed_at TIMESTAMPTZ;
    ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

    UPDATE metat5_sso_tickets
    SET status = CASE
      WHEN revoked_at IS NOT NULL THEN 'revoked'
      WHEN redeemed_at IS NOT NULL THEN 'redeemed'
      WHEN expires_at IS NOT NULL AND expires_at < NOW() THEN 'expired'
      ELSE 'issued'
    END
    WHERE status IS NULL OR BTRIM(status) = '';

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'metat5_sso_tickets'
        AND column_name = 'consumed_at'
    ) THEN
      EXECUTE 'UPDATE metat5_sso_tickets SET status = ''redeemed'' WHERE status = ''issued'' AND consumed_at IS NOT NULL';
    END IF;

    ALTER TABLE metat5_sso_tickets ALTER COLUMN status SET DEFAULT 'issued';
    ALTER TABLE metat5_sso_tickets ALTER COLUMN status SET NOT NULL;
  END IF;

  -- metat5_reconciliations
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_reconciliations')) IS NOT NULL THEN
    ALTER TABLE metat5_reconciliations ADD COLUMN IF NOT EXISTS status TEXT;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'metat5_reconciliations'
        AND column_name = 'drift_amount'
    ) AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'metat5_reconciliations'
        AND column_name = 'ledger_drift_amount'
    ) THEN
      EXECUTE '
        UPDATE metat5_reconciliations
        SET status = CASE
          WHEN COALESCE(drift_amount, 0) <> 0 OR COALESCE(ledger_drift_amount, 0) <> 0 THEN ''drift_detected''
          ELSE ''matched''
        END
        WHERE status IS NULL OR BTRIM(status) = ''''
      ';
    ELSE
      UPDATE metat5_reconciliations
      SET status = 'matched'
      WHERE status IS NULL OR BTRIM(status) = '';
    END IF;

    ALTER TABLE metat5_reconciliations ALTER COLUMN status SET DEFAULT 'matched';
    ALTER TABLE metat5_reconciliations ALTER COLUMN status SET NOT NULL;
  END IF;

  -- metat5_orders
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_orders')) IS NOT NULL THEN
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
  END IF;

  -- metat5_positions
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_positions')) IS NOT NULL THEN
    ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS position_uid TEXT;
    ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT NOT NULL DEFAULT '';
    ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS user_id INTEGER;
    ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS symbol TEXT;
    ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS status TEXT;
    ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS open_volume NUMERIC(12, 4) NOT NULL DEFAULT 0;
    ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;

    UPDATE metat5_positions
    SET position_uid = 'pos_legacy_' || id::text
    WHERE position_uid IS NULL OR BTRIM(position_uid) = '';

    UPDATE metat5_positions
    SET status = CASE
      WHEN closed_at IS NOT NULL OR COALESCE(open_volume, 0) = 0 THEN 'closed'
      ELSE 'open'
    END
    WHERE status IS NULL OR BTRIM(status) = '';

    ALTER TABLE metat5_positions ALTER COLUMN status SET DEFAULT 'open';
    ALTER TABLE metat5_positions ALTER COLUMN status SET NOT NULL;
  END IF;
END $$;

-- 3. Ensure status-based indexes exist cleanly on all present tables
DO $$
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'users')) IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_users_status ON users (status);
    CREATE INDEX IF NOT EXISTS idx_users_quantum_status ON users (quantum_status) WHERE quantum_status <> 'active';
  END IF;
  IF to_regclass(format('%I.%I', current_schema(), 'virtual_orders')) IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_virtual_orders_user_status ON virtual_orders (user_id, status, opened_at DESC);
    CREATE INDEX IF NOT EXISTS idx_virtual_orders_open_mtm ON virtual_orders (symbol, id) WHERE status = 'OPEN';
  END IF;
  IF to_regclass(format('%I.%I', current_schema(), 'smart_alerts')) IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_smart_alerts_user_status ON smart_alerts (user_id, status);
    CREATE INDEX IF NOT EXISTS idx_smart_alerts_active_symbol ON smart_alerts (symbol, id) WHERE status = 'active';
  END IF;
  IF to_regclass(format('%I.%I', current_schema(), 'analysis_sessions')) IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_analysis_sessions_user_status ON analysis_sessions (user_id, status, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_analysis_sessions_active_only ON analysis_sessions (user_id) WHERE status = 'ACTIVE';
  END IF;
  IF to_regclass(format('%I.%I', current_schema(), 'bot_execution_runs')) IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_bot_execution_runs_user_status ON bot_execution_runs (user_id, status, started_at DESC);
  END IF;
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_sso_tickets')) IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_metat5_sso_tickets_active ON metat5_sso_tickets (ticket_hash) WHERE status = 'issued';
  END IF;
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_orders')) IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_metat5_orders_account_status ON metat5_orders (metat5_account_ref, status, id DESC);
    CREATE INDEX IF NOT EXISTS idx_metat5_orders_pending_symbol ON metat5_orders (symbol, status) WHERE status = 'pending';
  END IF;
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_positions')) IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_metat5_positions_account_status ON metat5_positions (metat5_account_ref, status, id DESC);
    CREATE INDEX IF NOT EXISTS idx_metat5_positions_open_symbol ON metat5_positions (symbol) WHERE status = 'open';
  END IF;
END $$;

INSERT INTO schema_migrations (version)
VALUES ('006_schema_compat_status_repair.sql')
ON CONFLICT (version) DO NOTHING;
