-- Human review of translations. Comma-separated v3 language codes whose cell a person
-- checked on the dashboard, stored like `origin_language` (no list column: SQLite twin).
-- A language leaves the list whenever the AI rewrites its cell.
ALTER TABLE "Translations" ADD COLUMN "reviewed_languages" TEXT NOT NULL DEFAULT '';
