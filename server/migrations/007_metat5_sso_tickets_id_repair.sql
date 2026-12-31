-- 007_metat5_sso_tickets_id_repair.sql
-- Safe, additive, idempotent repair for pre-existing metat5_sso_tickets tables missing the `id` column.
-- Preserves all existing ticket rows, hashes, statuses, timestamps, and existing primary key constraints.
-- Never drops, recreates, truncates, or resets any table or data.

DO $$
DECLARE
  seq_name TEXT;
  seq_fqn TEXT;
  has_id BOOLEAN;
  has_pk BOOLEAN;
  has_issued_at BOOLEAN;
  has_expires_at BOOLEAN;
  max_id BIGINT;
  next_val BIGINT;
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_sso_tickets')) IS NULL THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'metat5_sso_tickets'
      AND column_name = 'id'
  ) INTO has_id;

  SELECT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = current_schema()
      AND rel.relname = 'metat5_sso_tickets'
      AND con.contype = 'p'
  ) INTO has_pk;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'metat5_sso_tickets'
      AND column_name = 'issued_at'
  ) INTO has_issued_at;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'metat5_sso_tickets'
      AND column_name = 'expires_at'
  ) INTO has_expires_at;

  -- Reuse any existing serial/identity sequence attached to metat5_sso_tickets.id (only when `id` exists)
  IF has_id THEN
    seq_name := pg_get_serial_sequence(format('%I.%I', current_schema(), 'metat5_sso_tickets'), 'id');
  END IF;

  IF seq_name IS NULL OR seq_name = '' THEN
    seq_fqn := format('%I.%I', current_schema(), 'metat5_sso_tickets_id_seq');
    IF to_regclass(seq_fqn) IS NULL THEN
      EXECUTE format('CREATE SEQUENCE %I.%I AS integer', current_schema(), 'metat5_sso_tickets_id_seq');
    END IF;
    seq_name := seq_fqn;
  END IF;

  IF NOT has_id THEN
    ALTER TABLE metat5_sso_tickets ADD COLUMN id INTEGER;

    -- Backfill deterministic sequential IDs preserving every existing ticket row
    IF has_issued_at AND has_expires_at THEN
      EXECUTE format(
        'WITH ordered AS (
           SELECT ctid, ROW_NUMBER() OVER (ORDER BY issued_at ASC NULLS FIRST, expires_at ASC NULLS FIRST, ctid ASC)::integer AS rn
           FROM %I.%I
         )
         UPDATE %I.%I t
         SET id = o.rn
         FROM ordered o
         WHERE t.ctid = o.ctid AND t.id IS NULL',
        current_schema(), 'metat5_sso_tickets',
        current_schema(), 'metat5_sso_tickets'
      );
    ELSE
      EXECUTE format(
        'WITH ordered AS (
           SELECT ctid, ROW_NUMBER() OVER (ORDER BY ctid ASC)::integer AS rn
           FROM %I.%I
         )
         UPDATE %I.%I t
         SET id = o.rn
         FROM ordered o
         WHERE t.ctid = o.ctid AND t.id IS NULL',
        current_schema(), 'metat5_sso_tickets',
        current_schema(), 'metat5_sso_tickets'
      );
    END IF;
  ELSE
    -- Column already exists: never overwrite existing non-NULL IDs; only fill NULLs if any exist
    EXECUTE format('SELECT COALESCE(MAX(id), 0) FROM %I.%I', current_schema(), 'metat5_sso_tickets') INTO max_id;
    IF max_id > 0 THEN
      EXECUTE format('SELECT setval(%L, $1, true)', seq_name) USING max_id;
    ELSE
      EXECUTE format('SELECT setval(%L, 1, false)', seq_name);
    END IF;

    EXECUTE format(
      'UPDATE %I.%I SET id = nextval(%L) WHERE id IS NULL',
      current_schema(), 'metat5_sso_tickets', seq_name
    );
  END IF;

  -- Synchronize sequence past current MAX(id) so future INSERTs never collide
  EXECUTE format('SELECT COALESCE(MAX(id), 0) FROM %I.%I', current_schema(), 'metat5_sso_tickets') INTO max_id;
  IF max_id > 0 THEN
    next_val := max_id;
    EXECUTE format('SELECT setval(%L, $1, true)', seq_name) USING next_val;
  ELSE
    EXECUTE format('SELECT setval(%L, 1, false)', seq_name);
  END IF;

  -- Attach sequence default, ownership, and NOT NULL constraint (skip SET DEFAULT for identity columns)
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'metat5_sso_tickets'
      AND column_name = 'id'
      AND is_identity = 'YES'
  ) THEN
    EXECUTE format(
      'ALTER TABLE %I.%I ALTER COLUMN id SET DEFAULT nextval(%L)',
      current_schema(), 'metat5_sso_tickets', seq_name
    );
    EXECUTE format(
      'ALTER SEQUENCE %s OWNED BY %I.%I.id',
      seq_name, current_schema(), 'metat5_sso_tickets'
    );
  END IF;
  EXECUTE format(
    'ALTER TABLE %I.%I ALTER COLUMN id SET NOT NULL',
    current_schema(), 'metat5_sso_tickets'
  );

  -- Enforce uniqueness: add PRIMARY KEY (id) if table lacks any PK, else ensure unique index on (id)
  IF NOT has_pk THEN
    ALTER TABLE metat5_sso_tickets ADD CONSTRAINT metat5_sso_tickets_pkey PRIMARY KEY (id);
  ELSIF NOT EXISTS (
    SELECT 1
    FROM pg_index idx
    JOIN pg_class tbl ON tbl.oid = idx.indrelid
    JOIN pg_namespace nsp ON nsp.oid = tbl.relnamespace
    JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = ANY(idx.indkey)
    WHERE nsp.nspname = current_schema()
      AND tbl.relname = 'metat5_sso_tickets'
      AND idx.indisunique = TRUE
      AND idx.indnatts = 1
      AND att.attname = 'id'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_metat5_sso_tickets_id_uq ON metat5_sso_tickets (id);
  END IF;
END $$;

INSERT INTO schema_migrations (version)
VALUES ('007_metat5_sso_tickets_id_repair.sql')
ON CONFLICT (version) DO NOTHING;
