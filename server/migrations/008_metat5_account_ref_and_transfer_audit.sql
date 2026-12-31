-- 008_metat5_account_ref_and_transfer_audit.sql
-- Safe, additive, idempotent repair & enhancement for:
--   1. Ensuring metat5_accounts.metat5_account_ref is always non-NULL, unique, and deterministic
--      (backfills only NULL/blank legacy rows without overwriting existing valid references)
--   2. Repairing any NULL/blank metat5_account_ref in child tables strictly from their owning metat5_account_id
--   3. Adding auditable transfer columns (source_account, destination_account, transfer_status, completed_at)
--      on metat5_ledger_entries and expanding entry_type CHECK for transfer_in / transfer_out
--   4. Adding idempotency_key & completed_at on cashier_transactions for atomic duplicate protection

-- 1. Backfill missing/blank metat5_accounts.metat5_account_ref deterministically & enforce NOT NULL + UNIQUE
DO $$
DECLARE
  rec RECORD;
  new_ref TEXT;
  candidate_hash TEXT;
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_accounts')) IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE metat5_accounts ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT;

  -- Backfill only rows with NULL or blank metat5_account_ref using deterministic unique MT5A_<16-HEX>
  FOR rec IN
    SELECT id, user_id, connected_account_id
    FROM metat5_accounts
    WHERE metat5_account_ref IS NULL OR BTRIM(metat5_account_ref) = ''
    ORDER BY id ASC
  LOOP
    candidate_hash := UPPER(SUBSTRING(MD5('metat5_ref:' || rec.id::text || ':' || rec.user_id::text || ':' || COALESCE(rec.connected_account_id::text, '0')), 1, 16));
    new_ref := 'MT5A_' || candidate_hash;
    -- Resolve any theoretical hash collision deterministically
    WHILE EXISTS (SELECT 1 FROM metat5_accounts WHERE metat5_account_ref = new_ref) LOOP
      candidate_hash := UPPER(SUBSTRING(MD5(new_ref || ':' || rec.id::text), 1, 16));
      new_ref := 'MT5A_' || candidate_hash;
    END LOOP;

    UPDATE metat5_accounts
    SET metat5_account_ref = new_ref
    WHERE id = rec.id AND (metat5_account_ref IS NULL OR BTRIM(metat5_account_ref) = '');
  END LOOP;

  -- Enforce NOT NULL once no NULL rows remain
  IF NOT EXISTS (
    SELECT 1 FROM metat5_accounts WHERE metat5_account_ref IS NULL OR BTRIM(metat5_account_ref) = ''
  ) THEN
    ALTER TABLE metat5_accounts ALTER COLUMN metat5_account_ref SET NOT NULL;
  END IF;

  -- Ensure unique index on metat5_account_ref if no single-column UNIQUE/PK constraint already exists
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index idx
    JOIN pg_class tbl ON tbl.oid = idx.indrelid
    JOIN pg_namespace nsp ON nsp.oid = tbl.relnamespace
    JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = ANY(idx.indkey)
    WHERE nsp.nspname = current_schema()
      AND tbl.relname = 'metat5_accounts'
      AND idx.indisunique = TRUE
      AND idx.indnatts = 1
      AND att.attname = 'metat5_account_ref'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_metat5_accounts_ref_uq ON metat5_accounts (metat5_account_ref);
  END IF;

  -- Add format check ensuring future empty/whitespace references are blocked at DB level
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = current_schema()
      AND rel.relname = 'metat5_accounts'
      AND con.conname = 'chk_metat5_accounts_ref_nonempty'
  ) THEN
    ALTER TABLE metat5_accounts
      ADD CONSTRAINT chk_metat5_accounts_ref_nonempty
      CHECK (BTRIM(metat5_account_ref) <> '');
  END IF;
END $$;

-- 2. Backfill any NULL/blank metat5_account_ref in child tables strictly from metat5_account_id
--    (Never guesses or associates with another customer's account.)
DO $$
DECLARE
  has_ledger_null BOOLEAN := FALSE;
  has_ledger_trg BOOLEAN := FALSE;
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_sso_tickets')) IS NOT NULL THEN
    ALTER TABLE metat5_sso_tickets ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT;
    UPDATE metat5_sso_tickets t
    SET metat5_account_ref = a.metat5_account_ref
    FROM metat5_accounts a
    WHERE t.metat5_account_id = a.id
      AND (t.metat5_account_ref IS NULL OR BTRIM(t.metat5_account_ref) = '');
  END IF;

  IF to_regclass(format('%I.%I', current_schema(), 'metat5_reconciliations')) IS NOT NULL THEN
    ALTER TABLE metat5_reconciliations ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT;
    UPDATE metat5_reconciliations r
    SET metat5_account_ref = a.metat5_account_ref
    FROM metat5_accounts a
    WHERE r.metat5_account_id = a.id
      AND (r.metat5_account_ref IS NULL OR BTRIM(r.metat5_account_ref) = '');
  END IF;

  IF to_regclass(format('%I.%I', current_schema(), 'metat5_orders')) IS NOT NULL THEN
    ALTER TABLE metat5_orders ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT;
    UPDATE metat5_orders o
    SET metat5_account_ref = a.metat5_account_ref
    FROM metat5_accounts a
    WHERE o.metat5_account_id = a.id
      AND (o.metat5_account_ref IS NULL OR BTRIM(o.metat5_account_ref) = '');
  END IF;

  IF to_regclass(format('%I.%I', current_schema(), 'metat5_positions')) IS NOT NULL THEN
    ALTER TABLE metat5_positions ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT;
    UPDATE metat5_positions p
    SET metat5_account_ref = a.metat5_account_ref
    FROM metat5_accounts a
    WHERE p.metat5_account_id = a.id
      AND (p.metat5_account_ref IS NULL OR BTRIM(p.metat5_account_ref) = '');
  END IF;

  IF to_regclass(format('%I.%I', current_schema(), 'metat5_ledger_entries')) IS NOT NULL THEN
    ALTER TABLE metat5_ledger_entries ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT;
    SELECT EXISTS (
      SELECT 1 FROM metat5_ledger_entries
      WHERE metat5_account_ref IS NULL OR BTRIM(metat5_account_ref) = ''
    ) INTO has_ledger_null;

    IF has_ledger_null THEN
      SELECT EXISTS (
        SELECT 1 FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname = 'metat5_ledger_entries'
          AND t.tgname = 'trg_metat5_ledger_no_update'
      ) INTO has_ledger_trg;

      IF has_ledger_trg THEN
        ALTER TABLE metat5_ledger_entries DISABLE TRIGGER trg_metat5_ledger_no_update;
      END IF;

      UPDATE metat5_ledger_entries l
      SET metat5_account_ref = a.metat5_account_ref
      FROM metat5_accounts a
      WHERE l.metat5_account_id = a.id
        AND (l.metat5_account_ref IS NULL OR BTRIM(l.metat5_account_ref) = '');

      IF has_ledger_trg THEN
        ALTER TABLE metat5_ledger_entries ENABLE TRIGGER trg_metat5_ledger_no_update;
      END IF;
    END IF;
  END IF;
END $$;

-- 3. Add auditable transfer columns to metat5_ledger_entries and expand entry_type CHECK constraint
DO $$
DECLARE
  c_rec RECORD;
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_ledger_entries')) IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE metat5_ledger_entries ADD COLUMN IF NOT EXISTS source_account TEXT NOT NULL DEFAULT '';
  ALTER TABLE metat5_ledger_entries ADD COLUMN IF NOT EXISTS destination_account TEXT NOT NULL DEFAULT '';
  ALTER TABLE metat5_ledger_entries ADD COLUMN IF NOT EXISTS transfer_status TEXT NOT NULL DEFAULT 'completed';
  ALTER TABLE metat5_ledger_entries ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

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
      'transfer_in',
      'transfer_out',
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

-- 4. Add idempotency_key, metat5_account_ref & completed_at to cashier_transactions safely
DO $$
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'cashier_transactions')) IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE cashier_transactions ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
  ALTER TABLE cashier_transactions ADD COLUMN IF NOT EXISTS metat5_account_ref TEXT;
  ALTER TABLE cashier_transactions ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_cashier_tx_user_idem_uq
    ON cashier_transactions (user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL AND BTRIM(idempotency_key) <> '';

  CREATE INDEX IF NOT EXISTS idx_cashier_tx_metat5_ref
    ON cashier_transactions (metat5_account_ref, id DESC)
    WHERE metat5_account_ref IS NOT NULL AND BTRIM(metat5_account_ref) <> '';
END $$;

INSERT INTO schema_migrations (version)
VALUES ('008_metat5_account_ref_and_transfer_audit.sql')
ON CONFLICT (version) DO NOTHING;
