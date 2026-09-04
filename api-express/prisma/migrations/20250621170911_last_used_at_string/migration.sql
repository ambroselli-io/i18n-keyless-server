-- AlterTable
ALTER TABLE "TranslationsPrimaryFrench" ALTER COLUMN "last_used_at" DROP DEFAULT,
ALTER COLUMN "last_used_at" SET DATA TYPE TEXT;
