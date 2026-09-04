-- AlterTable
ALTER TABLE "TranslationsApiKeys" ADD COLUMN     "running_monthly_usage" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "running_monthly_usage_euros" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "translations_llm_tokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "translations_tokens_euros" INTEGER NOT NULL DEFAULT 0;
