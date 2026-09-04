-- v3: one Translations table for all 48 languages, with the source language as data.
--
-- v2 kept one table per primary language (TranslationsPrimaryFrench / …English), each with
-- one column per language. That capped `primary_language` at the set of tables and made every
-- new language a schema change on N tables. Here the source language is a column, so any of
-- the 48 can be primary, and the two duplicated code paths collapse into one.
--
-- The v2 tables are deliberately LEFT IN PLACE: this migration is reversible by pointing the
-- app back at them. A follow-up migration drops them once v3 is verified in production.

-- CreateTable

CREATE TABLE "Translations" (
    "id" SERIAL NOT NULL,
    "api_key" TEXT NOT NULL DEFAULT '',
    "namespace" TEXT NOT NULL DEFAULT 'default',
    "context" TEXT NOT NULL DEFAULT '',
    "source_lang" TEXT NOT NULL,
    "source_text" TEXT NOT NULL,
    "source_hash" TEXT NOT NULL,
    "t_ar" TEXT,
    "t_bn" TEXT,
    "t_ca" TEXT,
    "t_zh_hans" TEXT,
    "t_zh_hant" TEXT,
    "t_hr" TEXT,
    "t_cs" TEXT,
    "t_da" TEXT,
    "t_nl" TEXT,
    "t_en" TEXT,
    "t_en_gb" TEXT,
    "t_fi" TEXT,
    "t_fr" TEXT,
    "t_fr_ca" TEXT,
    "t_de" TEXT,
    "t_el" TEXT,
    "t_gu" TEXT,
    "t_he" TEXT,
    "t_hi" TEXT,
    "t_hu" TEXT,
    "t_id" TEXT,
    "t_it" TEXT,
    "t_ja" TEXT,
    "t_kn" TEXT,
    "t_ko" TEXT,
    "t_ms" TEXT,
    "t_ml" TEXT,
    "t_mr" TEXT,
    "t_no" TEXT,
    "t_or" TEXT,
    "t_pl" TEXT,
    "t_pt" TEXT,
    "t_pt_br" TEXT,
    "t_pa" TEXT,
    "t_ro" TEXT,
    "t_ru" TEXT,
    "t_sk" TEXT,
    "t_sl" TEXT,
    "t_es" TEXT,
    "t_es_mx" TEXT,
    "t_sv" TEXT,
    "t_ta" TEXT,
    "t_te" TEXT,
    "t_th" TEXT,
    "t_tr" TEXT,
    "t_uk" TEXT,
    "t_ur" TEXT,
    "t_vi" TEXT,
    "origin_language" TEXT NOT NULL DEFAULT '',
    "llm_tokens" INTEGER NOT NULL DEFAULT 0,
    "group" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TEXT,

    CONSTRAINT "Translations_pkey" PRIMARY KEY ("id")
);

-- Backfill French-primary rows (source_lang = 'fr'). `cn` -> t_zh_Hans, `cz` -> t_cs.
-- The source text is also written to its own language column so reads are branchless:
-- every language, primary included, is read from t_<lang>.
--
-- The hash goes through convert_to(text, 'UTF8'), not text::bytea: the bytea input parser
-- reads a backslash as an escape sequence, so any source text containing one (markdown
-- escapes, mostly) aborts the whole migration with 22P02. convert_to also matches what
-- Node hashes in src/utils/translation-row.ts — the raw UTF-8 bytes, escapes untouched.

INSERT INTO "Translations" (
  "api_key", "namespace", "context", "source_lang", "source_text", "source_hash",
  "t_en",
  "t_nl",
  "t_it",
  "t_de",
  "t_es",
  "t_pl",
  "t_pt",
  "t_ro",
  "t_sv",
  "t_tr",
  "t_ja",
  "t_zh_hans",
  "t_ru",
  "t_ko",
  "t_ar",
  "t_hu",
  "t_cs",
  "t_el",
  "t_fr",
  "origin_language", "llm_tokens", "group", "created_at", "updated_at", "last_used_at"
)
SELECT
  "api_key", "namespace", "context",
  'fr',
  "fr",
  encode(sha256(convert_to("fr", 'UTF8')), 'hex'),
  "en",
  "nl",
  "it",
  "de",
  "es",
  "pl",
  "pt",
  "ro",
  "sv",
  "tr",
  "ja",
  "cn",
  "ru",
  "ko",
  "ar",
  "hu",
  "cz",
  "el",
  "fr",
  COALESCE(array_to_string(ARRAY(
      SELECT CASE btrim(x)
               WHEN 'cn' THEN 'zh-Hans'
               WHEN 'cz' THEN 'cs'
               ELSE btrim(x)
             END
      FROM unnest(string_to_array("origin_language", ',')) AS x
      WHERE btrim(x) <> ''
    ), ','), ''),
  "llm_tokens", "group", "created_at", "updated_at", "last_used_at"
FROM "TranslationsPrimaryFrench";

-- Backfill English-primary rows (source_lang = 'en').

INSERT INTO "Translations" (
  "api_key", "namespace", "context", "source_lang", "source_text", "source_hash",
  "t_en",
  "t_nl",
  "t_it",
  "t_de",
  "t_es",
  "t_pl",
  "t_pt",
  "t_ro",
  "t_sv",
  "t_tr",
  "t_ja",
  "t_zh_hans",
  "t_ru",
  "t_ko",
  "t_ar",
  "t_hu",
  "t_cs",
  "t_el",
  "t_fr",
  "origin_language", "llm_tokens", "group", "created_at", "updated_at", "last_used_at"
)
SELECT
  "api_key", "namespace", "context",
  'en',
  "en",
  encode(sha256(convert_to("en", 'UTF8')), 'hex'),
  "en",
  "nl",
  "it",
  "de",
  "es",
  "pl",
  "pt",
  "ro",
  "sv",
  "tr",
  "ja",
  "cn",
  "ru",
  "ko",
  "ar",
  "hu",
  "cz",
  "el",
  "fr",
  COALESCE(array_to_string(ARRAY(
      SELECT CASE btrim(x)
               WHEN 'cn' THEN 'zh-Hans'
               WHEN 'cz' THEN 'cs'
               ELSE btrim(x)
             END
      FROM unnest(string_to_array("origin_language", ',')) AS x
      WHERE btrim(x) <> ''
    ), ','), ''),
  "llm_tokens", "group", "created_at", "updated_at", "last_used_at"
FROM "TranslationsPrimaryEnglish";

-- Rename the two moved codes wherever they are stored as text, not as a column.
UPDATE "TranslationsApiKeys" SET "supported_languages" = COALESCE(array_to_string(ARRAY(
      SELECT CASE btrim(x)
               WHEN 'cn' THEN 'zh-Hans'
               WHEN 'cz' THEN 'cs'
               ELSE btrim(x)
             END
      FROM unnest(string_to_array("supported_languages", ',')) AS x
      WHERE btrim(x) <> ''
    ), ','), '')
WHERE "supported_languages" LIKE '%cn%' OR "supported_languages" LIKE '%cz%';

UPDATE "TranslationsApiKeys" SET "primary_language" = 'zh-Hans' WHERE "primary_language" = 'cn';
UPDATE "TranslationsApiKeys" SET "primary_language" = 'cs'      WHERE "primary_language" = 'cz';

-- CreateIndex
CREATE UNIQUE INDEX "Translations_identity_key" ON "Translations"("api_key", "source_lang", "source_hash", "context", "namespace");

-- CreateIndex
CREATE INDEX "Translations_api_key_namespace_idx" ON "Translations"("api_key", "namespace");

-- CreateIndex: serves the per-namespace max(updated_at) freshness probe run on every GET.
CREATE INDEX "Translations_freshness_idx" ON "Translations"("api_key", "namespace", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "Translations_last_used_idx" ON "Translations"("api_key", "last_used_at");

-- AddForeignKey
ALTER TABLE "Translations" ADD CONSTRAINT "Translations_api_key_fkey" FOREIGN KEY ("api_key") REFERENCES "TranslationsApiKeys"("key") ON DELETE RESTRICT ON UPDATE CASCADE;
