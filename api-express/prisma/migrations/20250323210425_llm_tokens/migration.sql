-- AlterTable
ALTER TABLE "TranslationsPrimaryEnglish" ADD COLUMN     "llm_tokens" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "TranslationsPrimaryFrench" ADD COLUMN     "llm_tokens" INTEGER NOT NULL DEFAULT 0;
