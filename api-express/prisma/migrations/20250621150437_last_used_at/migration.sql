-- AlterTable
ALTER TABLE "TranslationsPrimaryEnglish" ADD COLUMN     "last_used_at" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "TranslationsPrimaryFrench" ADD COLUMN     "last_used_at" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;
