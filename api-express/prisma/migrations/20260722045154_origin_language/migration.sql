-- AlterTable
ALTER TABLE "TranslationsPrimaryEnglish" ADD COLUMN     "origin_language" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "TranslationsPrimaryFrench" ADD COLUMN     "origin_language" TEXT NOT NULL DEFAULT '';
