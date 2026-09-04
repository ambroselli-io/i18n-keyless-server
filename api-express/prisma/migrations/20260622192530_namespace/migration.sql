/*
  Warnings:

  - A unique constraint covering the columns `[api_key,en,context,namespace]` on the table `TranslationsPrimaryEnglish` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[api_key,fr,context,namespace]` on the table `TranslationsPrimaryFrench` will be added. If there are existing duplicate values, this will fail.

*/
-- DropIndex
DROP INDEX "TranslationsPrimaryEnglish_api_key_en_context_key";

-- DropIndex
DROP INDEX "TranslationsPrimaryFrench_api_key_fr_context_key";

-- AlterTable
ALTER TABLE "TranslationsPrimaryEnglish" ADD COLUMN     "namespace" TEXT NOT NULL DEFAULT 'default';

-- AlterTable
ALTER TABLE "TranslationsPrimaryFrench" ADD COLUMN     "namespace" TEXT NOT NULL DEFAULT 'default';

-- CreateIndex
CREATE INDEX "TranslationsPrimaryEnglish_api_key_namespace_idx" ON "TranslationsPrimaryEnglish"("api_key", "namespace");

-- CreateIndex
CREATE UNIQUE INDEX "TranslationsPrimaryEnglish_api_key_en_context_namespace_key" ON "TranslationsPrimaryEnglish"("api_key", "en", "context", "namespace");

-- CreateIndex
CREATE INDEX "TranslationsPrimaryFrench_api_key_namespace_idx" ON "TranslationsPrimaryFrench"("api_key", "namespace");

-- CreateIndex
CREATE UNIQUE INDEX "TranslationsPrimaryFrench_api_key_fr_context_namespace_key" ON "TranslationsPrimaryFrench"("api_key", "fr", "context", "namespace");
