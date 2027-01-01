-- 014_embedded_terminal.sql
-- Additive schema for the embedded unified MT5 trading terminal (mt5.dqianalyser.site)
-- sharing TradeDeriv's Express backend, PostgreSQL database, and auth sessions.
-- Keeps migrations 001-013 and all existing tables completely intact.

-- 1. Brokers & Servers
CREATE TABLE IF NOT EXISTS terminal_brokers (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  company TEXT NOT NULL,
  website TEXT NOT NULL DEFAULT 'https://mt5.dqianalyser.site',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO terminal_brokers (code, name, company, website, is_active, sort_order)
VALUES
  ('DerivSVG', 'Deriv (SVG) LLC', 'Deriv (SVG) LLC', 'https://mt5.dqianalyser.site', TRUE, 1),
  ('Deriv', 'Deriv.com Limited', 'Deriv.com Limited', 'https://mt5.dqianalyser.site', TRUE, 2)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS terminal_servers (
  id SERIAL PRIMARY KEY,
  broker_id INTEGER REFERENCES terminal_brokers(id) ON DELETE SET NULL,
  server_name TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  classification TEXT NOT NULL CHECK (classification IN ('real', 'demo')),
  region TEXT NOT NULL DEFAULT 'SVG',
  margin_mode TEXT NOT NULL DEFAULT 'Hedging',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO terminal_servers (broker_id, server_name, display_name, classification, region, margin_mode, is_active, sort_order)
SELECT b.id, v.server_name, v.display_name, v.classification, v.region, v.margin_mode, TRUE, v.sort_order
FROM (
  VALUES
    ('DerivSVG', 'Deriv-Demo', 'Deriv-Demo', 'demo', 'SVG', 'Hedging', 1),
    ('DerivSVG', 'Deriv-Server-02', 'Deriv-Server-02', 'real', 'SVG', 'Hedging', 2),
    ('DerivSVG', 'DerivSVG-Server', 'DerivSVG-Server', 'real', 'SVG', 'Hedging', 3),
    ('DerivSVG', 'DerivSVG-Server-03', 'DerivSVG-Server-03', 'real', 'SVG', 'Hedging', 4)
) AS v(broker_code, server_name, display_name, classification, region, margin_mode, sort_order)
LEFT JOIN terminal_brokers b ON b.code = v.broker_code
ON CONFLICT (server_name) DO NOTHING;

-- 2. Terminal Accounts (supports multiple Real + Demo accounts per user; uniqueness scoped to (user_id, account_number, server_name))
CREATE TABLE IF NOT EXISTS terminal_accounts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_number TEXT NOT NULL,
  server_name TEXT NOT NULL DEFAULT 'Deriv-Demo',
  broker_code TEXT NOT NULL DEFAULT 'DerivSVG',
  broker_name TEXT NOT NULL DEFAULT 'Deriv (SVG) LLC',
  holder_name TEXT NOT NULL DEFAULT 'DERIV TRADER',
  classification TEXT NOT NULL DEFAULT 'demo' CHECK (classification IN ('real', 'demo')),
  region TEXT NOT NULL DEFAULT 'SVG',
  margin_mode TEXT NOT NULL DEFAULT 'Hedging',
  currency TEXT NOT NULL DEFAULT 'USD',
  leverage INTEGER NOT NULL DEFAULT 1000,
  balance NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  credit NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  password_hash TEXT,
  trading_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  linked_metat5_ref TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, account_number, server_name)
);

CREATE INDEX IF NOT EXISTS idx_terminal_accounts_user ON terminal_accounts (user_id, classification, id);
CREATE INDEX IF NOT EXISTS idx_terminal_accounts_login ON terminal_accounts (LOWER(account_number), LOWER(server_name));

-- 3. User Terminal Preferences (watchlist, timeframe, indicators, default lot, quote mode)
CREATE TABLE IF NOT EXISTS terminal_user_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  watchlist_json JSONB NOT NULL DEFAULT '["Step Index","Boom 1000 Index","Crash 1000 Index","Boom 500 Index","Crash 500 Index","Volatility 10 Index","Volatility 25 Index","Volatility 50 Index","Volatility 75 Index","Volatility 100 Index","Volatility 25 (1s) Index","Volatility 50 (1s) Index","Volatility 100 (1s) Index","EURUSD","GBPUSD","XAUUSD"]'::jsonb,
  default_lot NUMERIC(18, 6) NOT NULL DEFAULT 0.01,
  quote_mode TEXT NOT NULL DEFAULT 'advanced' CHECK (quote_mode IN ('simple', 'advanced')),
  timeframe TEXT NOT NULL DEFAULT 'M5',
  indicators_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  consent_accepted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Database-backed Instrument Catalog (with exact Deriv MT5 specs & NUMERIC(18,6) volume steps)
CREATE TABLE IF NOT EXISTS terminal_instruments (
  id SERIAL PRIMARY KEY,
  symbol TEXT NOT NULL UNIQUE,
  deriv_code TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  digits INTEGER NOT NULL DEFAULT 2,
  contract_size NUMERIC(18, 4) NOT NULL DEFAULT 1,
  tick_size NUMERIC(18, 8) NOT NULL DEFAULT 0.01,
  pip_size NUMERIC(18, 8) NOT NULL DEFAULT 0.01,
  spread_points INTEGER NOT NULL DEFAULT 10,
  min_volume NUMERIC(18, 6) NOT NULL DEFAULT 0.01,
  max_volume NUMERIC(18, 6) NOT NULL DEFAULT 100,
  volume_step NUMERIC(18, 6) NOT NULL DEFAULT 0.01,
  margin_rate NUMERIC(12, 6),
  base_currency TEXT NOT NULL DEFAULT 'USD',
  quote_currency TEXT NOT NULL DEFAULT 'USD',
  trade_mode TEXT NOT NULL DEFAULT 'full' CHECK (trade_mode IN ('full', 'close_only', 'disabled')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed ALL official Deriv MT5 instruments idempotently
INSERT INTO terminal_instruments (
  symbol, deriv_code, category, description, digits, contract_size, tick_size, pip_size,
  spread_points, min_volume, max_volume, volume_step, margin_rate, base_currency, quote_currency, trade_mode, is_active, sort_order
)
VALUES
  -- 2s Synthetics
  ('Step Index', 'stpRNG', 'Synthetics', 'Step Index (equal 0.1 steps)', 1, 10, 0.1, 0.1, 1, 0.1, 50, 0.1, 0.002, 'STP', 'USD', 'full', TRUE, 1),
  ('Boom 300 Index', 'BOOM300N', 'Synthetics', 'Boom 300 Index', 3, 1, 0.001, 0.01, 350, 0.1, 50, 0.01, 0.002, 'BOOM300', 'USD', 'full', TRUE, 2),
  ('Crash 300 Index', 'CRASH300N', 'Synthetics', 'Crash 300 Index', 3, 1, 0.001, 0.01, 350, 0.1, 50, 0.01, 0.002, 'CRASH300', 'USD', 'full', TRUE, 3),
  ('Boom 500 Index', 'BOOM500', 'Synthetics', 'Boom 500 Index', 4, 1, 0.0001, 0.01, 220, 0.2, 50, 0.01, 0.002, 'BOOM500', 'USD', 'full', TRUE, 4),
  ('Crash 500 Index', 'CRASH500', 'Synthetics', 'Crash 500 Index', 4, 1, 0.0001, 0.01, 220, 0.2, 50, 0.01, 0.002, 'CRASH500', 'USD', 'full', TRUE, 5),
  ('Boom 1000 Index', 'BOOM1000', 'Synthetics', 'Boom 1000 Index', 4, 1, 0.0001, 0.01, 250, 0.2, 50, 0.01, 0.002, 'BOOM1000', 'USD', 'full', TRUE, 6),
  ('Crash 1000 Index', 'CRASH1000', 'Synthetics', 'Crash 1000 Index', 4, 1, 0.0001, 0.01, 250, 0.2, 50, 0.01, 0.002, 'CRASH1000', 'USD', 'full', TRUE, 7),
  ('Volatility 10 Index', 'R_10', 'Synthetics', 'Volatility 10 Index', 3, 1, 0.001, 0.01, 180, 0.5, 400, 0.01, 0.001, 'V10', 'USD', 'full', TRUE, 8),
  ('Volatility 25 Index', 'R_25', 'Synthetics', 'Volatility 25 Index', 3, 1, 0.001, 0.01, 240, 0.5, 400, 0.01, 0.001, 'V25', 'USD', 'full', TRUE, 9),
  ('Volatility 50 Index', 'R_50', 'Synthetics', 'Volatility 50 Index', 4, 1, 0.0001, 0.001, 120, 4.0, 2000, 0.01, 0.001, 'V50', 'USD', 'full', TRUE, 10),
  ('Volatility 75 Index', 'R_75', 'Synthetics', 'Volatility 75 Index', 2, 1, 0.01, 0.1, 450, 0.001, 20, 0.001, 0.002, 'V75', 'USD', 'full', TRUE, 11),
  ('Volatility 100 Index', 'R_100', 'Synthetics', 'Volatility 100 Index', 2, 1, 0.01, 0.1, 120, 0.5, 200, 0.01, 0.002, 'V100', 'USD', 'full', TRUE, 12),

  -- 1s Synthetics
  ('Volatility 10 (1s) Index', '1HZ10V', 'Synthetics 1s', 'Volatility 10 (1s) Index', 2, 1, 0.01, 0.1, 45, 0.5, 250, 0.01, 0.001, 'V10_1S', 'USD', 'full', TRUE, 20),
  ('Volatility 15 (1s) Index', '1HZ15V', 'Synthetics 1s', 'Volatility 15 (1s) Index', 2, 1, 0.01, 0.1, 60, 0.2, 200, 0.01, 0.001, 'V15_1S', 'USD', 'full', TRUE, 21),
  ('Volatility 25 (1s) Index', '1HZ25V', 'Synthetics 1s', 'Volatility 25 (1s) Index', 2, 1, 0.01, 0.1, 250, 0.005, 10, 0.005, 0.002, 'V25_1S', 'USD', 'full', TRUE, 22),
  ('Volatility 30 (1s) Index', '1HZ30V', 'Synthetics 1s', 'Volatility 30 (1s) Index', 2, 1, 0.01, 0.1, 180, 0.1, 100, 0.01, 0.002, 'V30_1S', 'USD', 'full', TRUE, 23),
  ('Volatility 50 (1s) Index', '1HZ50V', 'Synthetics 1s', 'Volatility 50 (1s) Index', 2, 1, 0.01, 0.1, 260, 0.005, 10, 0.005, 0.002, 'V50_1S', 'USD', 'full', TRUE, 24),
  ('Volatility 75 (1s) Index', '1HZ75V', 'Synthetics 1s', 'Volatility 75 (1s) Index', 2, 1, 0.01, 0.1, 150, 0.05, 100, 0.01, 0.002, 'V75_1S', 'USD', 'full', TRUE, 25),
  ('Volatility 90 (1s) Index', '1HZ90V', 'Synthetics 1s', 'Volatility 90 (1s) Index', 2, 1, 0.01, 0.1, 180, 0.05, 100, 0.01, 0.002, 'V90_1S', 'USD', 'full', TRUE, 26),
  ('Volatility 100 (1s) Index', '1HZ100V', 'Synthetics 1s', 'Volatility 100 (1s) Index', 2, 1, 0.01, 0.1, 110, 0.5, 200, 0.01, 0.002, 'V100_1S', 'USD', 'full', TRUE, 27),
  ('Volatility 150 (1s) Index', '1HZ150V', 'Synthetics 1s', 'Volatility 150 (1s) Index', 2, 1, 0.01, 0.1, 120, 0.5, 150, 0.01, 0.002, 'V150_1S', 'USD', 'full', TRUE, 28),
  ('Volatility 200 (1s) Index', '1HZ200V', 'Synthetics 1s', 'Volatility 200 (1s) Index', 2, 1, 0.01, 0.1, 140, 0.1, 100, 0.01, 0.002, 'V200_1S', 'USD', 'full', TRUE, 29),
  ('Volatility 250 (1s) Index', '1HZ250V', 'Synthetics 1s', 'Volatility 250 (1s) Index', 2, 1, 0.01, 0.1, 160, 0.05, 50, 0.01, 0.002, 'V250_1S', 'USD', 'full', TRUE, 30),
  ('Volatility 300 (1s) Index', '1HZ300V', 'Synthetics 1s', 'Volatility 300 (1s) Index', 2, 1, 0.01, 0.1, 200, 0.05, 50, 0.01, 0.002, 'V300_1S', 'USD', 'full', TRUE, 31),

  -- Jump Indices
  ('Jump 10 Index', 'JD10', 'Jump Indices', 'Jump 10 Index', 2, 1, 0.01, 0.1, 120, 0.01, 100, 0.01, 0.002, 'JD10', 'USD', 'full', TRUE, 40),
  ('Jump 25 Index', 'JD25', 'Jump Indices', 'Jump 25 Index', 2, 1, 0.01, 0.1, 160, 0.01, 100, 0.01, 0.002, 'JD25', 'USD', 'full', TRUE, 41),
  ('Jump 50 Index', 'JD50', 'Jump Indices', 'Jump 50 Index', 2, 1, 0.01, 0.1, 200, 0.01, 100, 0.01, 0.002, 'JD50', 'USD', 'full', TRUE, 42),
  ('Jump 75 Index', 'JD75', 'Jump Indices', 'Jump 75 Index', 2, 1, 0.01, 0.1, 240, 0.01, 100, 0.01, 0.002, 'JD75', 'USD', 'full', TRUE, 43),
  ('Jump 100 Index', 'JD100', 'Jump Indices', 'Jump 100 Index', 2, 1, 0.01, 0.1, 280, 0.01, 100, 0.01, 0.002, 'JD100', 'USD', 'full', TRUE, 44),

  -- Forex & Metals
  ('EURUSD', 'frxEURUSD', 'Forex', 'Euro vs US Dollar', 5, 100000, 0.00001, 0.0001, 12, 0.01, 100, 0.01, 0.001, 'EUR', 'USD', 'full', TRUE, 50),
  ('GBPUSD', 'frxGBPUSD', 'Forex', 'British Pound vs US Dollar', 5, 100000, 0.00001, 0.0001, 16, 0.01, 100, 0.01, 0.001, 'GBP', 'USD', 'full', TRUE, 51),
  ('AUDUSD', 'frxAUDUSD', 'Forex', 'Australian Dollar vs US Dollar', 5, 100000, 0.00001, 0.0001, 14, 0.01, 100, 0.01, 0.001, 'AUD', 'USD', 'full', TRUE, 52),
  ('NZDUSD', 'frxNZDUSD', 'Forex', 'New Zealand Dollar vs US Dollar', 5, 100000, 0.00001, 0.0001, 18, 0.01, 100, 0.01, 0.001, 'NZD', 'USD', 'full', TRUE, 53),
  ('USDCAD', 'frxUSDCAD', 'Forex', 'US Dollar vs Canadian Dollar', 5, 100000, 0.00001, 0.0001, 15, 0.01, 100, 0.01, 0.001, 'USD', 'CAD', 'full', TRUE, 54),
  ('USDCHF', 'frxUSDCHF', 'Forex', 'US Dollar vs Swiss Franc', 5, 100000, 0.00001, 0.0001, 15, 0.01, 100, 0.01, 0.001, 'USD', 'CHF', 'full', TRUE, 55),
  ('EURGBP', 'frxEURGBP', 'Forex', 'Euro vs British Pound', 5, 100000, 0.00001, 0.0001, 16, 0.01, 100, 0.01, 0.001, 'EUR', 'GBP', 'full', TRUE, 56),
  ('USDJPY', 'frxUSDJPY', 'Forex', 'US Dollar vs Japanese Yen', 3, 100000, 0.001, 0.01, 14, 0.01, 100, 0.01, 0.001, 'USD', 'JPY', 'full', TRUE, 57),
  ('EURJPY', 'frxEURJPY', 'Forex', 'Euro vs Japanese Yen', 3, 100000, 0.001, 0.01, 18, 0.01, 100, 0.01, 0.001, 'EUR', 'JPY', 'full', TRUE, 58),
  ('GBPJPY', 'frxGBPJPY', 'Forex', 'British Pound vs Japanese Yen', 3, 100000, 0.001, 0.01, 22, 0.01, 100, 0.01, 0.001, 'GBP', 'JPY', 'full', TRUE, 59),
  ('XAUUSD', 'frxXAUUSD', 'Metals', 'Gold vs US Dollar', 2, 100, 0.01, 0.1, 25, 0.01, 50, 0.01, 0.002, 'XAU', 'USD', 'full', TRUE, 60),
  ('XAGUSD', 'frxXAGUSD', 'Metals', 'Silver vs US Dollar', 3, 5000, 0.001, 0.01, 28, 0.01, 50, 0.01, 0.002, 'XAG', 'USD', 'full', TRUE, 61),

  -- Indices & Crypto
  ('US30', 'OTC_DJI', 'Indices', 'Wall Street 30 Index', 2, 1, 0.01, 1, 300, 0.1, 100, 0.01, 0.005, 'US30', 'USD', 'full', TRUE, 70),
  ('US100', 'OTC_NDX', 'Indices', 'US Tech 100 Index', 2, 1, 0.01, 1, 200, 0.1, 100, 0.01, 0.005, 'US100', 'USD', 'full', TRUE, 71),
  ('SPX500', 'OTC_SPC', 'Indices', 'US 500 Index', 2, 1, 0.01, 1, 60, 0.1, 100, 0.01, 0.005, 'SPX500', 'USD', 'full', TRUE, 72),
  ('GER40', 'OTC_GDAXI', 'Indices', 'Germany 40 Index', 2, 1, 0.01, 1, 200, 0.1, 100, 0.01, 0.005, 'GER40', 'USD', 'full', TRUE, 73),
  ('UK100', 'OTC_FTSE', 'Indices', 'UK 100 Index', 2, 1, 0.01, 1, 150, 0.1, 100, 0.01, 0.005, 'UK100', 'USD', 'full', TRUE, 74),
  ('BTCUSD', 'cryBTCUSD', 'Crypto', 'Bitcoin vs US Dollar', 2, 1, 0.01, 1, 1800, 0.01, 20, 0.01, 0.02, 'BTC', 'USD', 'full', TRUE, 80),
  ('ETHUSD', 'cryETHUSD', 'Crypto', 'Ethereum vs US Dollar', 2, 1, 0.01, 1, 250, 0.01, 50, 0.01, 0.02, 'ETH', 'USD', 'full', TRUE, 81),
  ('SOLUSD', 'crySOLUSD', 'Crypto', 'Solana vs US Dollar', 2, 1, 0.01, 0.1, 120, 0.1, 100, 0.1, 0.02, 'SOL', 'USD', 'full', TRUE, 82),
  ('XRPUSD', 'cryXRPUSD', 'Crypto', 'Ripple vs US Dollar', 4, 1, 0.0001, 0.001, 45, 1, 1000, 1, 0.02, 'XRP', 'USD', 'full', TRUE, 83)
ON CONFLICT (symbol) DO NOTHING;

-- 5. Orders (NUMERIC(18,6) volume so 0.001 and 0.005 never round to 0.00)
CREATE TABLE IF NOT EXISTS terminal_orders (
  id BIGSERIAL PRIMARY KEY,
  ticket_number BIGINT NOT NULL UNIQUE,
  account_id INTEGER NOT NULL REFERENCES terminal_accounts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  type TEXT NOT NULL CHECK (type IN ('market', 'buy_limit', 'sell_limit', 'buy_stop', 'sell_stop', 'buy_stop_limit', 'sell_stop_limit')),
  volume NUMERIC(18, 6) NOT NULL CHECK (volume > 0),
  requested_price NUMERIC(18, 8),
  limit_price NUMERIC(18, 8),
  stop_triggered_at TIMESTAMPTZ,
  stop_loss NUMERIC(18, 8),
  take_profit NUMERIC(18, 8),
  deviation INTEGER NOT NULL DEFAULT 20,
  comment TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'filled', 'cancelled', 'rejected', 'expired')),
  filled_price NUMERIC(18, 8),
  filled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_terminal_orders_account_status ON terminal_orders (account_id, status, id DESC);
CREATE INDEX IF NOT EXISTS idx_terminal_orders_user ON terminal_orders (user_id, id DESC);

-- 6. Open Positions (NUMERIC(18,6) volume precision)
CREATE TABLE IF NOT EXISTS terminal_positions (
  id BIGSERIAL PRIMARY KEY,
  ticket_number BIGINT NOT NULL UNIQUE,
  account_id INTEGER NOT NULL REFERENCES terminal_accounts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id BIGINT REFERENCES terminal_orders(id) ON DELETE SET NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  volume NUMERIC(18, 6) NOT NULL CHECK (volume > 0),
  open_price NUMERIC(18, 8) NOT NULL,
  current_price NUMERIC(18, 8) NOT NULL,
  stop_loss NUMERIC(18, 8),
  take_profit NUMERIC(18, 8),
  swap NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  commission NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  profit NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  comment TEXT NOT NULL DEFAULT '',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_terminal_positions_account ON terminal_positions (account_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_terminal_positions_user ON terminal_positions (user_id, id DESC);

-- 7. Append-only History Deals
CREATE TABLE IF NOT EXISTS terminal_history_deals (
  id BIGSERIAL PRIMARY KEY,
  deal_ticket BIGINT NOT NULL UNIQUE,
  order_ticket BIGINT,
  position_ticket BIGINT,
  account_id INTEGER NOT NULL REFERENCES terminal_accounts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('in', 'out', 'inout', 'balance', 'credit')),
  volume NUMERIC(18, 6) NOT NULL DEFAULT 0,
  open_price NUMERIC(18, 8) NOT NULL DEFAULT 0,
  close_price NUMERIC(18, 8) NOT NULL DEFAULT 0,
  stop_loss NUMERIC(18, 8),
  take_profit NUMERIC(18, 8),
  swap NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  commission NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  profit NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  comment TEXT NOT NULL DEFAULT '',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_terminal_history_account_time ON terminal_history_deals (account_id, closed_at DESC);
CREATE INDEX IF NOT EXISTS idx_terminal_history_user_time ON terminal_history_deals (user_id, closed_at DESC);

-- 8. Journal, Notifications, News, Economic Calendar & Mailbox
CREATE TABLE IF NOT EXISTS terminal_journal_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  account_id INTEGER REFERENCES terminal_accounts(id) ON DELETE SET NULL,
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  source TEXT NOT NULL DEFAULT 'Terminal',
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_terminal_journal_user ON terminal_journal_logs (user_id, id DESC);

CREATE TABLE IF NOT EXISTS terminal_notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  account_id INTEGER REFERENCES terminal_accounts(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'trade',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS terminal_news (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'Deriv (SVG) LLC',
  category TEXT NOT NULL DEFAULT 'Markets',
  summary TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS terminal_calendar_events (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  country TEXT NOT NULL DEFAULT 'US',
  impact TEXT NOT NULL DEFAULT 'medium' CHECK (impact IN ('low', 'medium', 'high')),
  forecast TEXT NOT NULL DEFAULT '',
  previous TEXT NOT NULL DEFAULT '',
  actual TEXT NOT NULL DEFAULT '',
  event_time TIMESTAMPTZ NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS terminal_mailbox_messages (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  account_id INTEGER REFERENCES terminal_accounts(id) ON DELETE CASCADE,
  sender TEXT NOT NULL DEFAULT 'Deriv (SVG) LLC',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_terminal_mailbox_user ON terminal_mailbox_messages (user_id, created_at DESC);

-- Idempotent starter records for News, Calendar, and Mailbox
INSERT INTO terminal_news (title, source, category, summary, body)
SELECT 'Deriv Synthetic Indices Liquidity Update', 'Deriv (SVG) LLC', 'Synthetics',
       'Full 24/7 execution across Step, Boom/Crash, Volatility (1s), and Jump indices with fractional lot precision down to 0.001.',
       'Deriv (SVG) LLC confirms uninterrupted 24/7 liquidity across synthetic markets including Volatility 75 Index (min 0.001 lot), Volatility 25/50 (1s) Index (min 0.005 lot), and Step Index.'
WHERE NOT EXISTS (SELECT 1 FROM terminal_news);

INSERT INTO terminal_calendar_events (title, currency, country, impact, forecast, previous, event_time)
SELECT 'US Non-Farm Payrolls', 'USD', 'US', 'high', '185K', '172K', NOW() + INTERVAL '2 days'
WHERE NOT EXISTS (SELECT 1 FROM terminal_calendar_events);

INSERT INTO terminal_calendar_events (title, currency, country, impact, forecast, previous, event_time)
SELECT 'ECB Main Refinancing Rate', 'EUR', 'EU', 'high', '3.00%', '3.00%', NOW() + INTERVAL '4 days'
WHERE NOT EXISTS (SELECT 1 FROM terminal_calendar_events WHERE title = 'ECB Main Refinancing Rate');

INSERT INTO terminal_calendar_events (title, currency, country, impact, forecast, previous, event_time)
SELECT 'UK Consumer Price Index (YoY)', 'GBP', 'GB', 'medium', '2.5%', '2.6%', NOW() + INTERVAL '5 days'
WHERE NOT EXISTS (SELECT 1 FROM terminal_calendar_events WHERE title = 'UK Consumer Price Index (YoY)');

INSERT INTO terminal_mailbox_messages (user_id, sender, subject, body)
SELECT NULL, 'Deriv (SVG) LLC', 'Welcome to Deriv MT5',
       'Your trading workspace is active on Deriv (SVG) LLC with real-time market quotes, Hedging margin mode, and instant execution across Synthetics, Forex, Metals, Indices, and Crypto.'
WHERE NOT EXISTS (SELECT 1 FROM terminal_mailbox_messages WHERE subject = 'Welcome to Deriv MT5');
