-- 016_quantum_account_themes.sql
-- Additive per-account Quantum Analyser theme & layout alignment columns.
-- Only Super Admin (requireSuperAdmin) may modify these values via /api/admin/quantum/appearance/:userId.

ALTER TABLE users ADD COLUMN IF NOT EXISTS quantum_ui_theme TEXT NOT NULL DEFAULT 'obsidian';
ALTER TABLE users ADD COLUMN IF NOT EXISTS quantum_ui_alignment TEXT NOT NULL DEFAULT 'left';
ALTER TABLE users ADD COLUMN IF NOT EXISTS quantum_ui_accent TEXT NOT NULL DEFAULT '#10B981';
ALTER TABLE users ADD COLUMN IF NOT EXISTS quantum_ui_density TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE users ADD COLUMN IF NOT EXISTS quantum_ui_panel_order TEXT NOT NULL DEFAULT 'scanner-first';
