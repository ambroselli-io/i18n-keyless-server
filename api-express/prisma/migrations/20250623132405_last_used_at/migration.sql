-- AlterTable
ALTER TABLE "TranslationsPrimaryEnglish" ALTER COLUMN "last_used_at" DROP DEFAULT,
ALTER COLUMN "last_used_at" SET DATA TYPE TEXT;

-- CreateIndex
CREATE INDEX "TranslationsPrimaryEnglish_api_key_last_used_at_idx" ON "TranslationsPrimaryEnglish"("api_key", "last_used_at");

-- CreateIndex
CREATE INDEX "TranslationsPrimaryFrench_api_key_last_used_at_idx" ON "TranslationsPrimaryFrench"("api_key", "last_used_at");
