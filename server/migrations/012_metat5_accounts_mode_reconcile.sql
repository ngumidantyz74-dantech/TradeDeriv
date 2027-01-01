-- 012_metat5_accounts_mode_reconcile.sql
-- Safe, additive, idempotent reconciliation for legacy metat5_accounts metadata:
--   1. Reconciles stale non-null metat5_accounts.account_mode values that contradict
--      authoritative metat5_accounts.is_virtual (e.g., rows created with DEFAULT 'real'
--      when is_virtual = TRUE, or stale 'demo' when is_virtual = FALSE — which migration 011
--      skipped because it only backfilled NULL/blank values).
--      - STRICT SAFETY GUARD: skips any row whose linked connected_accounts row has a
--        conflicting is_virtual flag (ca.is_virtual <> m.is_virtual) so genuine
--        cross-environment corruption remains visible for explicit manual audit.
--      - STRICT SAFETY GUARD: skips unrecognized/custom mode strings.
--      - Leaves canonical schemas (without account_mode) completely untouched.
--      - Never modifies metat5_account_ref, user_id, connected_account_id, is_virtual,
--        or any balance/margin column, and never deletes rows.
--   2. Safely ensures metat5_accounts.account_event_seq defaults to 0 and backfills NULLs
--      when that column exists.
--   3. Adds a single-column UNIQUE index on metat5_accounts.metat5_account_ref ONLY if
--      missing AND zero duplicate values exist (never deletes duplicate rows).

DO $$
DECLARE
  col_type TEXT;
  col_udt_schema TEXT;
  col_udt_name TEXT;
  has_is_virtual BOOLEAN := FALSE;
  has_conn_id BOOLEAN := FALSE;
  has_connected_accounts BOOLEAN := FALSE;
  demo_val TEXT := 'demo';
  real_val TEXT := 'real';
  enum_labels TEXT[];
  check_defs TEXT := '';
  safe_link_clause TEXT := '';
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_accounts')) IS NULL THEN
    RETURN;
  END IF;

  -- 1. Reconcile stale non-null account_mode values ONLY when safe
  SELECT c.data_type, c.udt_schema, c.udt_name
    INTO col_type, col_udt_schema, col_udt_name
    FROM information_schema.columns c
   WHERE c.table_schema = current_schema()
     AND c.table_name = 'metat5_accounts'
     AND c.column_name = 'account_mode'
   LIMIT 1;

  IF col_type IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'metat5_accounts'
         AND column_name = 'is_virtual'
    ) INTO has_is_virtual;

    IF has_is_virtual THEN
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

      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name = 'metat5_accounts'
           AND column_name = 'connected_account_id'
      ) INTO has_conn_id;

      has_connected_accounts := to_regclass(format('%I.%I', current_schema(), 'connected_accounts')) IS NOT NULL;

      IF has_conn_id AND has_connected_accounts THEN
        safe_link_clause := format(
          ' AND (m.connected_account_id IS NULL OR NOT EXISTS (SELECT 1 FROM %I.connected_accounts ca WHERE ca.id = m.connected_account_id AND COALESCE(ca.is_virtual, FALSE) <> COALESCE(m.is_virtual, FALSE)))',
          current_schema()
        );
      ELSE
        safe_link_clause := '';
      END IF;

      IF col_type = 'USER-DEFINED' THEN
        -- Reconcile demo rows carrying stale real/live mode
        EXECUTE format(
          'UPDATE %I.metat5_accounts m
              SET account_mode = %L::%I.%I
            WHERE COALESCE(m.is_virtual, FALSE) = TRUE
              AND LOWER(BTRIM(m.account_mode::text)) IN (''real'', ''live'')%s',
          current_schema(), demo_val, col_udt_schema, col_udt_name, safe_link_clause
        );
        -- Reconcile real rows carrying stale demo/virtual/paper mode
        EXECUTE format(
          'UPDATE %I.metat5_accounts m
              SET account_mode = %L::%I.%I
            WHERE COALESCE(m.is_virtual, FALSE) = FALSE
              AND LOWER(BTRIM(m.account_mode::text)) IN (''demo'', ''virtual'', ''paper'')%s',
          current_schema(), real_val, col_udt_schema, col_udt_name, safe_link_clause
        );
      ELSE
        EXECUTE format(
          'UPDATE %I.metat5_accounts m
              SET account_mode = %L
            WHERE COALESCE(m.is_virtual, FALSE) = TRUE
              AND LOWER(BTRIM(m.account_mode::text)) IN (''real'', ''live'')%s',
          current_schema(), demo_val, safe_link_clause
        );
        EXECUTE format(
          'UPDATE %I.metat5_accounts m
              SET account_mode = %L
            WHERE COALESCE(m.is_virtual, FALSE) = FALSE
              AND LOWER(BTRIM(m.account_mode::text)) IN (''demo'', ''virtual'', ''paper'')%s',
          current_schema(), real_val, safe_link_clause
        );
      END IF;
    END IF;
  END IF;

  -- 2. Safely backfill NULL account_event_seq and ensure DEFAULT 0 when column exists
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'metat5_accounts'
       AND column_name = 'account_event_seq'
  ) THEN
    EXECUTE format('UPDATE %I.metat5_accounts SET account_event_seq = 0 WHERE account_event_seq IS NULL', current_schema());
    EXECUTE format('ALTER TABLE %I.metat5_accounts ALTER COLUMN account_event_seq SET DEFAULT 0', current_schema());
  END IF;

  -- 3. Ensure unique index on metat5_account_ref only when missing AND zero duplicates exist
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'metat5_accounts'
       AND column_name = 'metat5_account_ref'
  ) THEN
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
      IF NOT EXISTS (
        SELECT 1
          FROM metat5_accounts
         WHERE metat5_account_ref IS NOT NULL AND BTRIM(metat5_account_ref) <> ''
         GROUP BY metat5_account_ref
        HAVING COUNT(*) > 1
      ) THEN
        CREATE UNIQUE INDEX IF NOT EXISTS idx_metat5_accounts_ref_uq ON metat5_accounts (metat5_account_ref);
      END IF;
    END IF;
  END IF;
END $$;

INSERT INTO schema_migrations (version)
VALUES ('012_metat5_accounts_mode_reconcile.sql')
ON CONFLICT (version) DO NOTHING;
