-- 011_metat5_accounts_account_mode_repair.sql
-- Safe, additive, idempotent repair for legacy NOT NULL column metat5_accounts.account_mode:
--   - Inspects information_schema.columns for metat5_accounts.account_mode.
--   - Leaves clean canonical schemas untouched (no column added when absent).
--   - When present (as text/varchar or PostgreSQL enum):
--       1. Detects accepted mode labels from pg_enum (for USER-DEFINED enums) or CHECK constraints
--          (supports 'demo'/'real', 'DEMO'/'REAL', and legacy 'virtual'/'live').
--       2. Backfills only NULL/blank rows deterministically from is_virtual (or external_login_id
--          when is_virtual is absent) without deleting or altering any valid existing row.
--       3. Sets a safe DEFAULT matching the column type/constraints if missing, and relaxes
--          NOT NULL only if setting a safe default is not possible or NULL rows remain
--          (never relaxing primary keys, identity columns, or generated columns).
--   - Records itself idempotently in schema_migrations.

DO $$
DECLARE
  col_type TEXT;
  col_udt_schema TEXT;
  col_udt_name TEXT;
  col_default TEXT;
  col_is_identity TEXT;
  col_is_generated TEXT;
  is_pk BOOLEAN := FALSE;
  has_is_virtual BOOLEAN := FALSE;
  has_ext_login BOOLEAN := FALSE;
  has_account_type BOOLEAN := FALSE;
  demo_val TEXT := 'demo';
  real_val TEXT := 'real';
  enum_labels TEXT[];
  check_defs TEXT := '';
  backfill_expr TEXT;
  default_applied BOOLEAN := FALSE;
  has_nulls BOOLEAN := FALSE;
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_accounts')) IS NULL THEN
    RETURN;
  END IF;

  SELECT c.data_type, c.udt_schema, c.udt_name, c.column_default,
         COALESCE(c.is_identity, 'NO'), COALESCE(c.is_generated, 'NEVER')
    INTO col_type, col_udt_schema, col_udt_name, col_default, col_is_identity, col_is_generated
    FROM information_schema.columns c
   WHERE c.table_schema = current_schema()
     AND c.table_name = 'metat5_accounts'
     AND c.column_name = 'account_mode'
   LIMIT 1;

  -- Column absent on canonical schema: nothing to alter
  IF col_type IS NULL THEN
    RETURN;
  END IF;

  -- Detect accepted mode literals for enum or CHECK-constrained columns
  IF col_type = 'USER-DEFINED' THEN
    SELECT ARRAY_AGG(e.enumlabel ORDER BY e.enumsortorder)
      INTO enum_labels
      FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
      JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = col_udt_schema
       AND t.typname = col_udt_name;

    IF enum_labels IS NOT NULL THEN
      IF 'demo' = ANY(enum_labels) THEN
        demo_val := 'demo';
      ELSIF 'DEMO' = ANY(enum_labels) THEN
        demo_val := 'DEMO';
      ELSIF 'virtual' = ANY(enum_labels) THEN
        demo_val := 'virtual';
      ELSIF 'VIRTUAL' = ANY(enum_labels) THEN
        demo_val := 'VIRTUAL';
      ELSE
        demo_val := enum_labels[1];
      END IF;

      IF 'real' = ANY(enum_labels) THEN
        real_val := 'real';
      ELSIF 'REAL' = ANY(enum_labels) THEN
        real_val := 'REAL';
      ELSIF 'live' = ANY(enum_labels) THEN
        real_val := 'live';
      ELSIF 'LIVE' = ANY(enum_labels) THEN
        real_val := 'LIVE';
      ELSE
        real_val := enum_labels[1];
      END IF;
    END IF;
  ELSE
    SELECT COALESCE(STRING_AGG(pg_get_constraintdef(con.oid), ' '), '')
      INTO check_defs
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = current_schema()
       AND rel.relname = 'metat5_accounts'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%account_mode%';

    IF check_defs <> '' THEN
      IF check_defs ~ '''DEMO''' AND check_defs !~ '''demo''' THEN
        demo_val := 'DEMO';
      ELSIF check_defs ~ '''virtual''' AND check_defs !~ '''demo''' THEN
        demo_val := 'virtual';
      ELSIF check_defs ~ '''VIRTUAL''' AND check_defs !~ '''demo''' THEN
        demo_val := 'VIRTUAL';
      END IF;

      IF check_defs ~ '''REAL''' AND check_defs !~ '''real''' THEN
        real_val := 'REAL';
      ELSIF check_defs ~ '''live''' AND check_defs !~ '''real''' THEN
        real_val := 'live';
      ELSIF check_defs ~ '''LIVE''' AND check_defs !~ '''real''' THEN
        real_val := 'LIVE';
      END IF;
    END IF;
  END IF;

  -- Check helper columns available for safe deterministic backfill
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'metat5_accounts' AND column_name = 'is_virtual'
  ) INTO has_is_virtual;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'metat5_accounts' AND column_name = 'external_login_id'
  ) INTO has_ext_login;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'metat5_accounts' AND column_name = 'account_type'
  ) INTO has_account_type;

  IF has_is_virtual THEN
    backfill_expr := format(
      'CASE WHEN COALESCE(is_virtual, FALSE) THEN %L ELSE %L END',
      demo_val,
      real_val
    );
  ELSIF has_ext_login THEN
    backfill_expr := format(
      'CASE WHEN COALESCE(external_login_id, '''') ~* ''^(DOT|VRTC|VRT)'' OR COALESCE(external_login_id, '''') ILIKE ''%%demo%%'' THEN %L ELSE %L END',
      demo_val,
      real_val
    );
  ELSIF has_account_type THEN
    backfill_expr := format(
      'CASE WHEN COALESCE(account_type, '''') ILIKE ''%%demo%%'' OR COALESCE(account_type, '''') ILIKE ''%%virtual%%'' THEN %L ELSE %L END',
      demo_val,
      real_val
    );
  ELSE
    backfill_expr := format('%L', real_val);
  END IF;

  -- Backfill NULL (and blank strings for non-enum text columns) without altering valid rows
  IF col_type = 'USER-DEFINED' THEN
    EXECUTE format(
      'UPDATE %I.%I SET account_mode = (%s)::%I.%I WHERE account_mode IS NULL',
      current_schema(), 'metat5_accounts', backfill_expr, col_udt_schema, col_udt_name
    );
  ELSE
    EXECUTE format(
      'UPDATE %I.%I SET account_mode = %s WHERE account_mode IS NULL OR BTRIM(account_mode::text) = ''''',
      current_schema(), 'metat5_accounts', backfill_expr
    );
  END IF;

  -- Check if column is part of primary key
  SELECT EXISTS (
    SELECT 1
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY(con.conkey)
     WHERE nsp.nspname = current_schema()
       AND rel.relname = 'metat5_accounts'
       AND con.contype = 'p'
       AND att.attname = 'account_mode'
  ) INTO is_pk;

  -- Set a safe DEFAULT if missing (preserving any existing valid default)
  IF (col_default IS NULL OR BTRIM(col_default) = '')
     AND col_is_identity <> 'YES'
     AND col_is_generated = 'NEVER'
  THEN
    BEGIN
      IF col_type = 'USER-DEFINED' THEN
        EXECUTE format(
          'ALTER TABLE %I.%I ALTER COLUMN account_mode SET DEFAULT %L::%I.%I',
          current_schema(), 'metat5_accounts', real_val, col_udt_schema, col_udt_name
        );
      ELSE
        EXECUTE format(
          'ALTER TABLE %I.%I ALTER COLUMN account_mode SET DEFAULT %L',
          current_schema(), 'metat5_accounts', real_val
        );
      END IF;
      default_applied := TRUE;
    EXCEPTION WHEN OTHERS THEN
      default_applied := FALSE;
    END;
  ELSE
    default_applied := TRUE;
  END IF;

  -- Relax NOT NULL only if a safe default could not be applied or NULL rows still remain
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE account_mode IS NULL)', current_schema(), 'metat5_accounts')
    INTO has_nulls;

  IF (NOT default_applied OR has_nulls)
     AND NOT is_pk
     AND col_is_identity <> 'YES'
     AND col_is_generated = 'NEVER'
  THEN
    EXECUTE format(
      'ALTER TABLE %I.%I ALTER COLUMN account_mode DROP NOT NULL',
      current_schema(), 'metat5_accounts'
    );
  END IF;
END $$;

INSERT INTO schema_migrations (version)
VALUES ('011_metat5_accounts_account_mode_repair.sql')
ON CONFLICT (version) DO NOTHING;
