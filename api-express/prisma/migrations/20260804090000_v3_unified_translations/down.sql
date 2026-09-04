-- Rollback for 20260804_v3_unified_translations.
--
-- The v2 tables were never dropped, so rolling back is just removing the new table and
-- restoring the two language codes in TranslationsApiKeys. No translation data is lost:
-- every row in "Translations" was copied FROM the v2 tables, which still hold it.

DROP TABLE IF EXISTS "Translations";

UPDATE "TranslationsApiKeys" SET "supported_languages" = COALESCE(array_to_string(ARRAY(
  SELECT CASE btrim(x) WHEN 'zh-Hans' THEN 'cn' WHEN 'cs' THEN 'cz' ELSE btrim(x) END
  FROM unnest(string_to_array("supported_languages", ',')) AS x
  WHERE btrim(x) <> ''
), ','), '')
WHERE "supported_languages" LIKE '%zh-Hans%' OR "supported_languages" LIKE '%cs%';

UPDATE "TranslationsApiKeys" SET "primary_language" = 'cn' WHERE "primary_language" = 'zh-Hans';
UPDATE "TranslationsApiKeys" SET "primary_language" = 'cz' WHERE "primary_language" = 'cs';
