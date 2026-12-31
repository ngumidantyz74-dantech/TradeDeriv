-- 010_metat5_sso_tickets_code_hash_repair.sql
-- Safe, additive, idempotent repair for legacy NOT NULL columns on metat5_sso_tickets:
--   1. code_hash (legacy column present on older Neon deployments, absent from 004 canonical schema)
--      - If present: backfills NULL/blank rows from ticket_hash (when non-empty and non-colliding),
--        or with a unique SHA-256 hex digest otherwise, then relaxes NOT NULL so no future insert
--        omitting code_hash can fail with 23502 (application inserts also populate code_hash = ticketHash).
--   2. jti
--      - If present and lacking a DEFAULT, attaches a gen_random_uuid() DEFAULT compatible with
--        both uuid and text/varchar columns.
--   3. Any other unexpected legacy NOT NULL column on metat5_sso_tickets not in the canonical
--      insert set (and not part of the primary key, identity, or generated column, and lacking a DEFAULT):
--      - Safely relaxes NOT NULL so unused legacy columns never trigger 23502 during SSO ticket creation.
--
-- Never assumes token_hash exists, and never drops, recreates, truncates, or overwrites valid data.

DO $$
DECLARE
  has_code_hash BOOLEAN := FALSE;
  has_ticket_hash BOOLEAN := FALSE;
  code_hash_type TEXT;
  jti_type TEXT;
  jti_default TEXT;
  legacy_col RECORD;
  rec RECORD;
  fallback_hash TEXT;
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'metat5_sso_tickets')) IS NULL THEN
    RETURN;
  END IF;

  -- 1. Repair legacy code_hash column when present
  SELECT data_type
    INTO code_hash_type
    FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND table_name = 'metat5_sso_tickets'
     AND column_name = 'code_hash';

  has_code_hash := (code_hash_type IS NOT NULL);

  IF has_code_hash THEN
    SELECT EXISTS (
      SELECT 1
        FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'metat5_sso_tickets'
         AND column_name = 'ticket_hash'
    ) INTO has_ticket_hash;

    IF has_ticket_hash AND code_hash_type IN ('text', 'character varying', 'character') THEN
      -- Backfill NULL/blank code_hash from ticket_hash when unique / non-colliding
      EXECUTE $sql$
        UPDATE metat5_sso_tickets t
           SET code_hash = t.ticket_hash
         WHERE (t.code_hash IS NULL OR BTRIM(t.code_hash) = '')
           AND t.ticket_hash IS NOT NULL
           AND BTRIM(t.ticket_hash) <> ''
           AND NOT EXISTS (
             SELECT 1
               FROM metat5_sso_tickets existing
              WHERE existing.code_hash = t.ticket_hash
                AND existing.ctid <> t.ctid
           )
      $sql$;
    END IF;

    -- Backfill any remaining NULL/blank code_hash rows with unique deterministic hex values
    IF code_hash_type IN ('text', 'character varying', 'character') THEN
      FOR rec IN
        SELECT ctid
          FROM metat5_sso_tickets
         WHERE code_hash IS NULL OR BTRIM(code_hash) = ''
      LOOP
        fallback_hash := MD5(gen_random_uuid()::text || ':' || rec.ctid::text)
                      || MD5(clock_timestamp()::text || ':' || rec.ctid::text);
        UPDATE metat5_sso_tickets
           SET code_hash = fallback_hash
         WHERE ctid = rec.ctid
           AND (code_hash IS NULL OR BTRIM(code_hash) = '');
      END LOOP;
    END IF;

    -- Relax NOT NULL so any caller/version omitting code_hash never hits 23502
    -- (application INSERT explicitly populates code_hash with the SHA-256 ticket_hash)
    ALTER TABLE metat5_sso_tickets
      ALTER COLUMN code_hash DROP NOT NULL;
  END IF;

  -- 2. Ensure legacy jti column (if present) always has a safe DEFAULT
  SELECT data_type, column_default
    INTO jti_type, jti_default
    FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND table_name = 'metat5_sso_tickets'
     AND column_name = 'jti';

  IF jti_type IS NOT NULL AND (jti_default IS NULL OR BTRIM(jti_default) = '') THEN
    IF jti_type = 'uuid' THEN
      ALTER TABLE metat5_sso_tickets
        ALTER COLUMN jti SET DEFAULT gen_random_uuid();
    ELSE
      ALTER TABLE metat5_sso_tickets
        ALTER COLUMN jti SET DEFAULT (gen_random_uuid()::text);
    END IF;
  END IF;

  -- 3. Safely relax NOT NULL on any other unused legacy column lacking a DEFAULT
  --    (skips canonical columns, primary key columns, identity columns, and generated columns)
  FOR legacy_col IN
    SELECT c.column_name
      FROM information_schema.columns c
     WHERE c.table_schema = current_schema()
       AND c.table_name = 'metat5_sso_tickets'
       AND c.is_nullable = 'NO'
       AND (c.column_default IS NULL OR BTRIM(c.column_default) = '')
       AND COALESCE(c.is_identity, 'NO') <> 'YES'
       AND COALESCE(c.is_generated, 'NEVER') = 'NEVER'
       AND c.column_name NOT IN (
         'id',
         'jti',
         'code_hash',
         'ticket_id',
         'ticket_hash',
         'user_id',
         'metat5_account_id',
         'metat5_account_ref',
         'status',
         'origin_ip',
         'user_agent',
         'issued_at',
         'expires_at',
         'redeemed_at',
         'redeemed_by_key_id',
         'revoked_at',
         'revoke_reason'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM pg_constraint con
           JOIN pg_class rel ON rel.oid = con.conrelid
           JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
           JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY(con.conkey)
          WHERE nsp.nspname = current_schema()
            AND rel.relname = 'metat5_sso_tickets'
            AND con.contype = 'p'
            AND att.attname = c.column_name
       )
  LOOP
    EXECUTE format(
      'ALTER TABLE %I.%I ALTER COLUMN %I DROP NOT NULL',
      current_schema(),
      'metat5_sso_tickets',
      legacy_col.column_name
    );
  END LOOP;
END $$;

INSERT INTO schema_migrations (version)
VALUES ('010_metat5_sso_tickets_code_hash_repair.sql')
ON CONFLICT (version) DO NOTHING;
