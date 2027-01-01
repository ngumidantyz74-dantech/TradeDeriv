-- 013_mt5_terminal_consolidation.sql
-- Consolidates the MT5 web terminal (mt5.dqianalyser.site) onto TradeDeriv's shared
-- PostgreSQL database. Strictly additive and idempotent; preserves migrations 001-012.

-- 1. Extend metat5_accounts with native MT5 login/server/group/credential-hash metadata
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS mt5_login TEXT;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS mt5_server TEXT;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS mt5_broker_name TEXT NOT NULL DEFAULT 'Deriv (SVG) LLC';
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS mt5_group TEXT NOT NULL DEFAULT 'real\\SVG-Standard';
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS mt5_password_hash TEXT;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS mt5_investor_password_hash TEXT;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS mt5_access_server TEXT NOT NULL DEFAULT 'Access Server';

-- Safe idempotent backfill for mt5_login, mt5_server, and mt5_group without overwriting existing values
UPDATE metat5_accounts
SET mt5_login = COALESCE(
      NULLIF(BTRIM(mt5_login), ''),
      NULLIF(BTRIM(external_login_id), ''),
      '50' || LPAD(id::text, 7, '0')
    ),
    mt5_server = COALESCE(
      NULLIF(BTRIM(mt5_server), ''),
      CASE WHEN is_virtual THEN 'Deriv-Demo' ELSE 'Deriv-Server-02' END
    ),
    mt5_group = CASE
      WHEN NULLIF(BTRIM(mt5_group), '') IS NOT NULL AND mt5_group <> 'real\\SVG-Standard' THEN mt5_group
      WHEN is_virtual THEN 'demo\\SVG-Demo'
      ELSE 'real\\SVG-Standard'
    END
WHERE mt5_login IS NULL
   OR BTRIM(mt5_login) = ''
   OR mt5_server IS NULL
   OR BTRIM(mt5_server) = '';

CREATE INDEX IF NOT EXISTS idx_metat5_accounts_login_server
  ON metat5_accounts (LOWER(mt5_login), LOWER(mt5_server))
  WHERE mt5_login IS NOT NULL;

-- 2. Extend metat5_orders for BUY_STOP_LIMIT & limit_price (additive)
ALTER TABLE metat5_orders ADD COLUMN IF NOT EXISTS limit_price NUMERIC(18, 8);

DO $$
DECLARE
  c_rec RECORD;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'metat5_orders'
      AND column_name = 'order_type'
  ) THEN
    FOR c_rec IN
      SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE nsp.nspname = current_schema()
        AND rel.relname = 'metat5_orders'
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) LIKE '%order_type%'
    LOOP
      EXECUTE format('ALTER TABLE metat5_orders DROP CONSTRAINT %I', c_rec.conname);
    END LOOP;

    ALTER TABLE metat5_orders
      ADD CONSTRAINT metat5_orders_order_type_check
      CHECK (order_type IN ('MARKET', 'BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP', 'BUY_STOP_LIMIT', 'SELL_STOP_LIMIT'));
  END IF;
END $$;

-- 3. Brokers registry
CREATE TABLE IF NOT EXISTS mt5_brokers (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  legal_entity TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT 'SVG',
  website TEXT NOT NULL DEFAULT '',
  support_email TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO mt5_brokers (code, name, legal_entity, region, website, support_email, is_active, sort_order)
VALUES
  ('deriv_svg', 'Deriv (SVG) LLC', 'Deriv (SVG) LLC', 'SVG', 'https://app.dqianalyser.site', 'support@deriv.com', TRUE, 1),
  ('deriv_com', 'Deriv.com Limited', 'Deriv.com Limited', 'EU/Global', 'https://app.dqianalyser.site', 'support@deriv.com', TRUE, 2)
ON CONFLICT (code) DO NOTHING;

-- 4. Servers registry
CREATE TABLE IF NOT EXISTS mt5_servers (
  id SERIAL PRIMARY KEY,
  broker_id INTEGER REFERENCES mt5_brokers(id) ON DELETE SET NULL,
  server_name TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('demo', 'real')),
  region TEXT NOT NULL DEFAULT 'SVG',
  access_server TEXT NOT NULL DEFAULT 'Access Server',
  default_group TEXT NOT NULL DEFAULT 'real\\SVG-Standard',
  maintenance_mode BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO mt5_servers (broker_id, server_name, display_name, environment, region, access_server, default_group, maintenance_mode, is_active, sort_order)
SELECT b.id, v.server_name, v.display_name, v.environment, v.region, v.access_server, v.default_group, FALSE, TRUE, v.sort_order
FROM (
  VALUES
    ('deriv_svg', 'Deriv-Demo', 'Deriv-Demo (Virtual)', 'demo', 'SVG', 'Access Server', 'demo\\SVG-Demo', 1),
    ('deriv_svg', 'Deriv-Server-02', 'Deriv-Server-02 (Real)', 'real', 'SVG', 'Access Server', 'real\\SVG-Standard', 2),
    ('deriv_svg', 'DerivSVG-Server-03', 'DerivSVG-Server-03 (Real)', 'real', 'SVG', 'Access Server 03', 'real\\SVG-Standard', 3),
    ('deriv_com', 'DerivBVI-Server-02', 'DerivBVI-Server-02 (Real)', 'real', 'BVI', 'Access Server BVI', 'real\\BVI-Standard', 4)
) AS v(broker_code, server_name, display_name, environment, region, access_server, default_group, sort_order)
LEFT JOIN mt5_brokers b ON b.code = v.broker_code
ON CONFLICT (server_name) DO NOTHING;

-- 5. MT5 terminal sessions (supports both direct MT5 login & single-use CFDs SSO handoff)
CREATE TABLE IF NOT EXISTS mt5_terminal_sessions (
  id BIGSERIAL PRIMARY KEY,
  session_jti TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  metat5_account_ref TEXT NOT NULL,
  auth_method TEXT NOT NULL CHECK (auth_method IN ('mt5_direct', 'sso_handoff')),
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_mt5_terminal_sessions_user
  ON mt5_terminal_sessions (user_id, expires_at DESC)
  WHERE revoked_at IS NULL;

-- 6. Broker notices & mailbox messages
CREATE TABLE IF NOT EXISTS mt5_terminal_messages (
  id BIGSERIAL PRIMARY KEY,
  message_uid TEXT NOT NULL UNIQUE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  metat5_account_ref TEXT,
  sender TEXT NOT NULL DEFAULT 'Deriv (SVG) LLC',
  category TEXT NOT NULL DEFAULT 'broker' CHECK (category IN ('broker', 'account', 'system', 'security', 'trading')),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mt5_terminal_message_reads (
  message_id BIGINT NOT NULL REFERENCES mt5_terminal_messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_mt5_messages_user_time
  ON mt5_terminal_messages (user_id, created_at DESC);

-- Seed one idempotent welcome notice if mailbox is empty
INSERT INTO mt5_terminal_messages (message_uid, user_id, sender, category, subject, body, priority)
SELECT
  'msg_welcome_deriv_svg',
  NULL,
  'Deriv (SVG) LLC',
  'broker',
  'Welcome to the MT5 Web Terminal',
  'Your MT5 terminal is connected directly to TradeDeriv with real-time Deriv market quotes, atomic PostgreSQL order execution, and strict account ownership isolation.',
  'normal'
WHERE NOT EXISTS (
  SELECT 1 FROM mt5_terminal_messages WHERE message_uid = 'msg_welcome_deriv_svg'
);

-- 7. Secret-free terminal journal logs (connection, auth, order diagnostics)
CREATE TABLE IF NOT EXISTS mt5_journal_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  metat5_account_ref TEXT,
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  source TEXT NOT NULL DEFAULT 'Terminal',
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mt5_journal_user_time
  ON mt5_journal_logs (user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_mt5_journal_account_time
  ON mt5_journal_logs (metat5_account_ref, id DESC);

-- 8. Per-user Quotes watchlist order
CREATE TABLE IF NOT EXISTS mt5_symbol_watchlists (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  symbols_json JSONB NOT NULL DEFAULT '["stpRNG","BOOM1000","BOOM500","CRASH1000","CRASH500","R_10","R_25","R_50","R_75","R_100","1HZ100V","frxEURUSD","frxGBPUSD","frxUSDJPY","frxXAUUSD"]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
