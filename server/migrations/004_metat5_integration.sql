-- 004_metat5_integration.sql
-- Authoritative TRADE DERIV <-> METAT5 integration schema:
--   - CFD account identity mappings & balance/margin state (exact NUMERIC(18,2))
--   - Single-use hashed SSO launch tickets
--   - Append-only immutable financial ledger (UPDATE/DELETE blocked by trigger)
--   - Persistent idempotency store & HMAC nonce replay store
--   - Reconciliation reports & immutable security audit logs

CREATE TABLE IF NOT EXISTS metat5_accounts (
  id SERIAL PRIMARY KEY,
  metat5_account_ref TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  connected_account_id INTEGER UNIQUE REFERENCES connected_accounts(id) ON DELETE RESTRICT,
  external_login_id TEXT NOT NULL,
  account_type TEXT NOT NULL DEFAULT 'CFDs | Standard',
  wallet_bucket TEXT NOT NULL DEFAULT 'mt5_standard',
  currency TEXT NOT NULL DEFAULT 'USD',
  is_virtual BOOLEAN NOT NULL DEFAULT FALSE,
  leverage INTEGER NOT NULL DEFAULT 1000,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'suspended', 'closed')),
  allocated_balance NUMERIC(18, 2) NOT NULL DEFAULT 0.00 CHECK (allocated_balance >= 0),
  reserved_margin NUMERIC(18, 2) NOT NULL DEFAULT 0.00 CHECK (reserved_margin >= 0),
  unrealized_pnl NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  equity NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  sync_sequence BIGINT NOT NULL DEFAULT 0 CHECK (sync_sequence >= 0),
  last_synced_at TIMESTAMPTZ,
  last_reconciled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS metat5_sso_tickets (
  id SERIAL PRIMARY KEY,
  ticket_id TEXT NOT NULL UNIQUE,
  ticket_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE CASCADE,
  metat5_account_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'redeemed', 'revoked', 'expired')),
  origin_ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  redeemed_at TIMESTAMPTZ,
  redeemed_by_key_id TEXT,
  revoked_at TIMESTAMPTZ,
  revoke_reason TEXT
);

CREATE TABLE IF NOT EXISTS metat5_ledger_entries (
  id BIGSERIAL PRIMARY KEY,
  entry_uid TEXT NOT NULL UNIQUE,
  metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE RESTRICT,
  metat5_account_ref TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('allocation', 'withdrawal', 'reconciliation_note', 'status_change', 'margin_sync')),
  direction TEXT NOT NULL CHECK (direction IN ('credit', 'debit', 'neutral')),
  amount NUMERIC(18, 2) NOT NULL CHECK (amount >= 0),
  signed_amount NUMERIC(18, 2) NOT NULL,
  balance_before NUMERIC(18, 2) NOT NULL,
  balance_after NUMERIC(18, 2) NOT NULL,
  reserved_margin_before NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  reserved_margin_after NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  currency TEXT NOT NULL DEFAULT 'USD',
  source_bucket TEXT NOT NULL DEFAULT 'main_usd',
  idempotency_key TEXT,
  request_fingerprint TEXT,
  reference_id TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'service', 'admin', 'system')),
  actor_id TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS metat5_idempotency_keys (
  scope TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_body_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (scope, idempotency_key)
);

CREATE TABLE IF NOT EXISTS metat5_request_nonces (
  key_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (key_id, nonce)
);

CREATE TABLE IF NOT EXISTS metat5_reconciliations (
  id BIGSERIAL PRIMARY KEY,
  reconciliation_uid TEXT NOT NULL UNIQUE,
  metat5_account_id INTEGER NOT NULL REFERENCES metat5_accounts(id) ON DELETE RESTRICT,
  metat5_account_ref TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  ledger_balance NUMERIC(18, 2) NOT NULL,
  account_balance NUMERIC(18, 2) NOT NULL,
  reported_balance NUMERIC(18, 2) NOT NULL,
  reported_reserved_margin NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  reported_equity NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
  drift_amount NUMERIC(18, 2) NOT NULL,
  ledger_drift_amount NUMERIC(18, 2) NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('matched', 'drift_detected')),
  reference_id TEXT NOT NULL DEFAULT '',
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS metat5_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  event_uid TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'service', 'admin', 'system')),
  actor_id TEXT NOT NULL,
  user_id INTEGER,
  metat5_account_ref TEXT,
  ip_address TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'rejected', 'error')),
  reason TEXT NOT NULL DEFAULT '',
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Safe additive compatibility guards for pre-existing tables created by earlier deployments.
-- CREATE TABLE IF NOT EXISTS does not add missing columns on existing tables; ensure every
-- column referenced by indexes or queries exists without dropping or wiping existing data.
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS connected_account_id INTEGER;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS external_login_id TEXT;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS account_type TEXT NOT NULL DEFAULT 'CFDs | Standard';
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS wallet_bucket TEXT NOT NULL DEFAULT 'mt5_standard';
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS is_virtual BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS leverage INTEGER NOT NULL DEFAULT 1000;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS allocated_balance NUMERIC(18, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS reserved_margin NUMERIC(18, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS unrealized_pnl NUMERIC(18, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS equity NUMERIC(18, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS sync_sequence BIGINT NOT NULL DEFAULT 0;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS last_reconciled_at TIMESTAMPTZ;
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  seq_name TEXT;
  has_id BOOLEAN;
  has_pk BOOLEAN;
  max_id BIGINT;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'metat5_sso_tickets' AND column_name = 'id'
  ) INTO has_id;
  SELECT EXISTS (
    SELECT 1 FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = current_schema() AND rel.relname = 'metat5_sso_tickets' AND con.contype = 'p'
  ) INTO has_pk;

  IF has_id THEN
    seq_name := pg_get_serial_sequence(format('%I.%I', current_schema(), 'metat5_sso_tickets'), 'id');
  END IF;
  IF seq_name IS NULL OR seq_name = '' THEN
    IF to_regclass(format('%I.%I', current_schema(), 'metat5_sso_tickets_id_seq')) IS NULL THEN
      EXECUTE format('CREATE SEQUENCE %I.%I AS integer', current_schema(), 'metat5_sso_tickets_id_seq');
    END IF;
    seq_name := format('%I.%I', current_schema(), 'metat5_sso_tickets_id_seq');
  END IF;

  IF NOT has_id THEN
    ALTER TABLE metat5_sso_tickets ADD COLUMN id INTEGER;
    EXECUTE format(
      'WITH ordered AS (
         SELECT ctid, ROW_NUMBER() OVER (ORDER BY ctid ASC)::integer AS rn
         FROM %I.%I
       )
       UPDATE %I.%I t SET id = o.rn FROM ordered o WHERE t.ctid = o.ctid AND t.id IS NULL',
      current_schema(), 'metat5_sso_tickets',
      current_schema(), 'metat5_sso_tickets'
    );
  ELSE
    EXECUTE format('SELECT COALESCE(MAX(id), 0) FROM %I.%I', current_schema(), 'metat5_sso_tickets') INTO max_id;
    IF max_id > 0 THEN
      EXECUTE format('SELECT setval(%L, $1, true)', seq_name) USING max_id;
    ELSE
      EXECUTE format('SELECT setval(%L, 1, false)', seq_name);
    END IF;
    EXECUTE format('UPDATE %I.%I SET id = nextval(%L) WHERE id IS NULL', current_schema(), 'metat5_sso_tickets', seq_name);
  END IF;

  EXECUTE format('SELECT COALESCE(MAX(id), 0) FROM %I.%I', current_schema(), 'metat5_sso_tickets') INTO max_id;
  IF max_id > 0 THEN
    EXECUTE format('SELECT setval(%L, $1, true)', seq_name) USING max_id;
  ELSE
    EXECUTE format('SELECT setval(%L, 1, false)', seq_name);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'metat5_sso_tickets' AND column_name = 'id' AND is_identity = 'YES'
  ) THEN
    EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN id SET DEFAULT nextval(%L)', current_schema(), 'metat5_sso_tickets', seq_name);
    EXECUTE format('ALTER SEQUENCE %s OWNED BY %I.%I.id', seq_name, current_schema(), 'metat5_sso_tickets');
  END IF;
  EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN id SET NOT NULL', current_schema(), 'metat5_sso_tickets');

  IF NOT has_pk THEN
    ALTER TABLE metat5_sso_tickets ADD CONSTRAINT metat5_sso_tickets_pkey PRIMARY KEY (id);
  ELSIF NOT EXISTS (
    SELECT 1 FROM pg_index idx
    JOIN pg_class tbl ON tbl.oid = idx.indrelid
    JOIN pg_namespace nsp ON nsp.oid = tbl.relnamespace
    JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = ANY(idx.indkey)
    WHERE nsp.nspname = current_schema() AND tbl.relname = 'metat5_sso_tickets' AND idx.indisunique = TRUE AND idx.indnatts = 1 AND att.attname = 'id'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_metat5_sso_tickets_id_uq ON metat5_sso_tickets (id);
  END IF;
END $$;

ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS ticket_id TEXT;
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS ticket_hash TEXT;
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS metat5_account_id INTEGER;
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'issued';
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS origin_ip TEXT NOT NULL DEFAULT '';
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS user_agent TEXT NOT NULL DEFAULT '';
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS redeemed_at TIMESTAMPTZ;
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS redeemed_by_key_id TEXT;
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;
ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS revoke_reason TEXT;

-- Safely backfill NULL/blank metat5_accounts.status without overriding existing values
UPDATE metat5_accounts
SET status = 'active'
WHERE status IS NULL OR BTRIM(status) = '';

-- Safely backfill metat5_sso_tickets.status from legacy timestamp columns when present
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'metat5_sso_tickets' AND column_name = 'revoked_at'
  ) THEN
    EXECUTE 'UPDATE metat5_sso_tickets SET status = ''revoked'' WHERE (status IS NULL OR BTRIM(status) = '''' OR status = ''issued'') AND revoked_at IS NOT NULL';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'metat5_sso_tickets' AND column_name = 'redeemed_at'
  ) THEN
    EXECUTE 'UPDATE metat5_sso_tickets SET status = ''redeemed'' WHERE (status IS NULL OR BTRIM(status) = '''' OR status = ''issued'') AND redeemed_at IS NOT NULL';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'metat5_sso_tickets' AND column_name = 'consumed_at'
  ) THEN
    EXECUTE 'UPDATE metat5_sso_tickets SET status = ''redeemed'' WHERE (status IS NULL OR BTRIM(status) = '''' OR status = ''issued'') AND consumed_at IS NOT NULL';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'metat5_sso_tickets' AND column_name = 'expires_at'
  ) THEN
    EXECUTE 'UPDATE metat5_sso_tickets SET status = ''expired'' WHERE (status IS NULL OR BTRIM(status) = '''' OR status = ''issued'') AND expires_at IS NOT NULL AND expires_at < NOW()';
  END IF;
  UPDATE metat5_sso_tickets
  SET status = 'issued'
  WHERE status IS NULL OR BTRIM(status) = '';
END $$;

ALTER TABLE metat5_ledger_entries ADD COLUMN IF NOT EXISTS metat5_account_id INTEGER;
ALTER TABLE metat5_ledger_entries ADD COLUMN IF NOT EXISTS user_id INTEGER;
ALTER TABLE metat5_ledger_entries ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE metat5_ledger_entries ADD COLUMN IF NOT EXISTS request_fingerprint TEXT;
ALTER TABLE metat5_reconciliations ADD COLUMN IF NOT EXISTS metat5_account_id INTEGER;
ALTER TABLE metat5_reconciliations ADD COLUMN IF NOT EXISTS status TEXT;
ALTER TABLE metat5_reconciliations ADD COLUMN IF NOT EXISTS reference_id TEXT NOT NULL DEFAULT '';
ALTER TABLE metat5_reconciliations ADD COLUMN IF NOT EXISTS details_json JSONB NOT NULL DEFAULT '{}'::jsonb;
UPDATE metat5_reconciliations
SET status = CASE
  WHEN COALESCE(drift_amount, 0) <> 0 OR COALESCE(ledger_drift_amount, 0) <> 0 THEN 'drift_detected'
  ELSE 'matched'
END
WHERE status IS NULL OR BTRIM(status) = '';
ALTER TABLE metat5_reconciliations ALTER COLUMN status SET DEFAULT 'matched';
ALTER TABLE metat5_reconciliations ALTER COLUMN status SET NOT NULL;
ALTER TABLE metat5_audit_logs ADD COLUMN IF NOT EXISTS event_type TEXT NOT NULL DEFAULT 'legacy_event';
ALTER TABLE metat5_audit_logs ADD COLUMN IF NOT EXISTS user_id INTEGER;
ALTER TABLE metat5_audit_logs ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT;
ALTER TABLE metat5_audit_logs ADD COLUMN IF NOT EXISTS ip_address TEXT NOT NULL DEFAULT '';
ALTER TABLE metat5_audit_logs ADD COLUMN IF NOT EXISTS outcome TEXT NOT NULL DEFAULT 'success';
ALTER TABLE metat5_audit_logs ADD COLUMN IF NOT EXISTS reason TEXT NOT NULL DEFAULT '';
ALTER TABLE metat5_audit_logs ADD COLUMN IF NOT EXISTS details_json JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_metat5_accounts_user ON metat5_accounts (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_sso_tickets_user ON metat5_sso_tickets (user_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_sso_tickets_active ON metat5_sso_tickets (ticket_hash) WHERE status = 'issued';
CREATE INDEX IF NOT EXISTS idx_metat5_ledger_account_time ON metat5_ledger_entries (metat5_account_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_ledger_user_time ON metat5_ledger_entries (user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_ledger_idem ON metat5_ledger_entries (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_metat5_nonces_expires ON metat5_request_nonces (expires_at);
CREATE INDEX IF NOT EXISTS idx_metat5_reconciliations_account ON metat5_reconciliations (metat5_account_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_audit_user_time ON metat5_audit_logs (user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_metat5_audit_event_time ON metat5_audit_logs (event_type, id DESC);

CREATE OR REPLACE FUNCTION metat5_prevent_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'METAT5 table % is append-only; % operations are forbidden', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_metat5_ledger_no_update ON metat5_ledger_entries;
CREATE TRIGGER trg_metat5_ledger_no_update
  BEFORE UPDATE OR DELETE ON metat5_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION metat5_prevent_ledger_mutation();

DROP TRIGGER IF EXISTS trg_metat5_audit_no_update ON metat5_audit_logs;
CREATE TRIGGER trg_metat5_audit_no_update
  BEFORE UPDATE OR DELETE ON metat5_audit_logs
  FOR EACH ROW EXECUTE FUNCTION metat5_prevent_ledger_mutation();
