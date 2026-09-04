/*
  Warnings:

  - You are about to drop the column `number_of_requests` on the `Usage` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "Usage" DROP COLUMN "number_of_requests",
ADD COLUMN     "translate_req" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "translations_req" INTEGER NOT NULL DEFAULT 0;
