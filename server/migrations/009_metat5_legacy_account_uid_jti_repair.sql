-- 009_metat5_legacy_account_uid_jti_repair.sql
-- Safe, additive, idempotent repair for legacy NOT NULL columns:
--   1. metat5_accounts.account_uid
--      - Ensures column exists (adds as TEXT if missing)
--      - Backfills NULL/blank rows deterministically from metat5_account_ref (or UUID when column type is uuid)
--      - Attaches a non-null DEFAULT so future inserts omitting account_uid never hit 23502
--      - Enforces NOT NULL once no NULL rows remain (preserves existing values & constraints)
--   2. metat5_sso_tickets.jti
--      - Ensures column exists (adds as TEXT if missing)
--      - Backfills NULL/blank rows with unique UUID values (compatible with both uuid and text/varchar columns)
--      - Attaches a gen_random_uuid() DEFAULT so future inserts omitting jti never hit 23502
--      - Enforces NOT NULL once no NULL rows remain (preserves existing values & constraints)
--
-- Never drops, recreates, truncates, or overwrites valid existing data.

-- 1. Repair metat5_accounts.account_uid
DO $$
DECLARE
  col_type TEXT;
  has_ref BOOLEAN := FALSE;
  rec RECORD;
  new_uid TEXT;
  candidate_hash TEXT;
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_accounts')) IS NULL THEN
    RETURN;
  END IF;

  SELECT data_type
  INTO col_type
  FROM information_schema.columns
  WHERE table_schema = current_schema()
    AND table_name = 'metat5_accounts'
    AND column_name = 'account_uid';

  IF col_type IS NULL THEN
    ALTER TABLE metat5_accounts ADD COLUMN account_uid TEXT;
    col_type := 'text';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'metat5_accounts'
      AND column_name = 'metat5_account_ref'
  ) INTO has_ref;

  IF col_type = 'uuid' THEN
    UPDATE metat5_accounts
    SET account_uid = gen_random_uuid()
    WHERE account_uid IS NULL;

    ALTER TABLE metat5_accounts
      ALTER COLUMN account_uid SET DEFAULT gen_random_uuid();
  ELSE
    -- Backfill NULL/blank values deterministically from metat5_account_ref when available
    IF has_ref THEN
      EXECUTE $sql$
        UPDATE metat5_accounts
        SET account_uid = metat5_account_ref
        WHERE (account_uid IS NULL OR BTRIM(account_uid) = '')
          AND metat5_account_ref IS NOT NULL
          AND BTRIM(metat5_account_ref) <> ''
          AND NOT EXISTS (
            SELECT 1 FROM metat5_accounts existing
            WHERE existing.account_uid = metat5_accounts.metat5_account_ref
              AND existing.id <> metat5_accounts.id
          )
      $sql$;
    END IF;

    -- Backfill any remaining NULL/blank rows deterministically by row id + user_id
    FOR rec IN
      SELECT id, user_id
      FROM metat5_accounts
      WHERE account_uid IS NULL OR BTRIM(account_uid) = ''
      ORDER BY id ASC
    LOOP
      candidate_hash := UPPER(SUBSTRING(MD5('metat5_uid:' || rec.id::text || ':' || COALESCE(rec.user_id::text, '0')), 1, 16));
      new_uid := 'MT5A_' || candidate_hash;
      WHILE EXISTS (SELECT 1 FROM metat5_accounts WHERE account_uid = new_uid) LOOP
        candidate_hash := UPPER(SUBSTRING(MD5(new_uid || ':' || rec.id::text), 1, 16));
        new_uid := 'MT5A_' || candidate_hash;
      END LOOP;

      UPDATE metat5_accounts
      SET account_uid = new_uid
      WHERE id = rec.id AND (account_uid IS NULL OR BTRIM(account_uid) = '');
    END LOOP;

    ALTER TABLE metat5_accounts
      ALTER COLUMN account_uid SET DEFAULT ('MT5A_' || UPPER(SUBSTRING(MD5(gen_random_uuid()::text || ':' || clock_timestamp()::text), 1, 16)));
  END IF;

  -- Enforce NOT NULL once zero NULL rows remain
  IF NOT EXISTS (SELECT 1 FROM metat5_accounts WHERE account_uid IS NULL) THEN
    ALTER TABLE metat5_accounts ALTER COLUMN account_uid SET NOT NULL;
  END IF;

  -- Add non-empty CHECK only for text/varchar columns
  IF col_type <> 'uuid' AND NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = current_schema()
      AND rel.relname = 'metat5_accounts'
      AND con.conname = 'chk_metat5_accounts_uid_nonempty'
  ) THEN
    IF NOT EXISTS (SELECT 1 FROM metat5_accounts WHERE BTRIM(account_uid) = '') THEN
      ALTER TABLE metat5_accounts
        ADD CONSTRAINT chk_metat5_accounts_uid_nonempty
        CHECK (BTRIM(account_uid) <> '');
    END IF;
  END IF;

  -- Ensure unique index on account_uid only when no existing single-column unique index exists and values are distinct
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
      AND att.attname = 'account_uid'
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM metat5_accounts
      GROUP BY account_uid
      HAVING COUNT(*) > 1
    ) THEN
      CREATE UNIQUE INDEX IF NOT EXISTS idx_metat5_accounts_uid_uq ON metat5_accounts (account_uid);
    END IF;
  END IF;
END $$;

-- 2. Repair metat5_sso_tickets.jti
DO $$
DECLARE
  col_type TEXT;
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_sso_tickets')) IS NULL THEN
    RETURN;
  END IF;

  SELECT data_type
  INTO col_type
  FROM information_schema.columns
  WHERE table_schema = current_schema()
    AND table_name = 'metat5_sso_tickets'
    AND column_name = 'jti';

  IF col_type IS NULL THEN
    ALTER TABLE metat5_sso_tickets ADD COLUMN jti TEXT;
    col_type := 'text';
  END IF;

  IF col_type = 'uuid' THEN
    UPDATE metat5_sso_tickets
    SET jti = gen_random_uuid()
    WHERE jti IS NULL;

    ALTER TABLE metat5_sso_tickets
      ALTER COLUMN jti SET DEFAULT gen_random_uuid();
  ELSE
    UPDATE metat5_sso_tickets
    SET jti = gen_random_uuid()::text
    WHERE jti IS NULL OR BTRIM(jti) = '';

    ALTER TABLE metat5_sso_tickets
      ALTER COLUMN jti SET DEFAULT (gen_random_uuid()::text);
  END IF;

  -- Enforce NOT NULL once zero NULL rows remain
  IF NOT EXISTS (SELECT 1 FROM metat5_sso_tickets WHERE jti IS NULL) THEN
    ALTER TABLE metat5_sso_tickets ALTER COLUMN jti SET NOT NULL;
  END IF;

  -- Add non-empty CHECK only for text/varchar columns
  IF col_type <> 'uuid' AND NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = current_schema()
      AND rel.relname = 'metat5_sso_tickets'
      AND con.conname = 'chk_metat5_sso_tickets_jti_nonempty'
  ) THEN
    IF NOT EXISTS (SELECT 1 FROM metat5_sso_tickets WHERE BTRIM(jti) = '') THEN
      ALTER TABLE metat5_sso_tickets
        ADD CONSTRAINT chk_metat5_sso_tickets_jti_nonempty
        CHECK (BTRIM(jti) <> '');
    END IF;
  END IF;

  -- Ensure unique index on jti only when no existing single-column unique index exists and values are distinct
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index idx
    JOIN pg_class tbl ON tbl.oid = idx.indrelid
    JOIN pg_namespace nsp ON nsp.oid = tbl.relnamespace
    JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = ANY(idx.indkey)
    WHERE nsp.nspname = current_schema()
      AND tbl.relname = 'metat5_sso_tickets'
      AND idx.indisunique = TRUE
      AND idx.indnatts = 1
      AND att.attname = 'jti'
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM metat5_sso_tickets
      GROUP BY jti
      HAVING COUNT(*) > 1
    ) THEN
      CREATE UNIQUE INDEX IF NOT EXISTS idx_metat5_sso_tickets_jti_uq ON metat5_sso_tickets (jti);
    END IF;
  END IF;
END $$;

INSERT INTO schema_migrations (version)
VALUES ('009_metat5_legacy_account_uid_jti_repair.sql')
ON CONFLICT (version) DO NOTHING;
