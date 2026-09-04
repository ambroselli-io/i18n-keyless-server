-- A per-project link to wherever its subscription is managed. Set by the admin that
-- creates the project (the shop, for i18n-keyless.com customers); the product only shows it.
ALTER TABLE "TranslationsApiKeys" ADD COLUMN "billing_url" TEXT;
