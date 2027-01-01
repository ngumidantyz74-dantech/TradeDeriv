-- 017_tool_access_and_quantum_users.sql
-- Additive per-tool access flags (Main TradeDeriv, Quantum Analyser, METAT5)
-- and user_origin so Quantum Analyser users can be managed separately in the Admin Panel
-- without cluttering the main TradeDeriv Users CRUD directory.
-- All existing users default to TRUE access across all three tools and origin 'tradederiv'.

ALTER TABLE users ADD COLUMN IF NOT EXISTS access_tradederiv BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS access_quantum BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS access_metat5 BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS user_origin TEXT NOT NULL DEFAULT 'tradederiv';

UPDATE users SET access_tradederiv = TRUE WHERE access_tradederiv IS NULL;
UPDATE users SET access_quantum = TRUE WHERE access_quantum IS NULL;
UPDATE users SET access_metat5 = TRUE WHERE access_metat5 IS NULL;
UPDATE users SET user_origin = 'tradederiv' WHERE user_origin IS NULL OR TRIM(user_origin) = '';

CREATE INDEX IF NOT EXISTS idx_users_user_origin ON users (user_origin);
