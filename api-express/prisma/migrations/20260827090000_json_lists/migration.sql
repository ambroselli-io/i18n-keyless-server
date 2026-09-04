-- The product now runs on Postgres or SQLite from one schema, and SQLite has no list
-- columns: the OAuth arrays become JSON-encoded strings. `USING array_to_json(...)::text`
-- keeps every live client, request, code and token — Prisma's own diff would have dropped
-- and recreated the columns. `NOT NULL DEFAULT '[]'` matches the schema's `String @default("[]")`.
ALTER TABLE "OAuthClient"
  ALTER COLUMN "redirect_uris" TYPE TEXT USING array_to_json("redirect_uris")::text,
  ALTER COLUMN "redirect_uris" SET DEFAULT '[]',
  ALTER COLUMN "grant_types" TYPE TEXT USING array_to_json("grant_types")::text,
  ALTER COLUMN "grant_types" SET DEFAULT '[]',
  ALTER COLUMN "response_types" TYPE TEXT USING array_to_json("response_types")::text,
  ALTER COLUMN "response_types" SET DEFAULT '[]';

ALTER TABLE "OAuthAuthorizationRequest"
  ALTER COLUMN "scopes" TYPE TEXT USING array_to_json("scopes")::text,
  ALTER COLUMN "scopes" SET DEFAULT '[]';

ALTER TABLE "OAuthAuthorizationCode"
  ALTER COLUMN "scopes" TYPE TEXT USING array_to_json("scopes")::text,
  ALTER COLUMN "scopes" SET DEFAULT '[]';

ALTER TABLE "OAuthToken"
  ALTER COLUMN "scopes" TYPE TEXT USING array_to_json("scopes")::text,
  ALTER COLUMN "scopes" SET DEFAULT '[]';
