/*
  Warnings:

  - Made the column `context` on table `TranslationsPrimaryEnglish` required. This step will fail if there are existing NULL values in that column.
  - Made the column `context` on table `TranslationsPrimaryFrench` required. This step will fail if there are existing NULL values in that column.

*/
-- AlterTable
ALTER TABLE "TranslationsPrimaryEnglish" ALTER COLUMN "context" SET NOT NULL,
ALTER COLUMN "context" SET DEFAULT '';

-- AlterTable
ALTER TABLE "TranslationsPrimaryFrench" ALTER COLUMN "context" SET NOT NULL,
ALTER COLUMN "context" SET DEFAULT '';
