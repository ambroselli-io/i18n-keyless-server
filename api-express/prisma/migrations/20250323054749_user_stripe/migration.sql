/*
  Warnings:

  - You are about to drop the column `company_address` on the `TranslationsApiKeys` table. All the data in the column will be lost.
  - You are about to drop the column `company_name` on the `TranslationsApiKeys` table. All the data in the column will be lost.
  - You are about to drop the column `first_name` on the `TranslationsApiKeys` table. All the data in the column will be lost.
  - You are about to drop the column `last_name` on the `TranslationsApiKeys` table. All the data in the column will be lost.
  - You are about to drop the column `phone` on the `TranslationsApiKeys` table. All the data in the column will be lost.
  - You are about to drop the column `referral_code` on the `TranslationsApiKeys` table. All the data in the column will be lost.
  - You are about to drop the column `referred_by_code` on the `TranslationsApiKeys` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "TranslationsApiKeys" DROP COLUMN "company_address",
DROP COLUMN "company_name",
DROP COLUMN "first_name",
DROP COLUMN "last_name",
DROP COLUMN "phone",
DROP COLUMN "referral_code",
DROP COLUMN "referred_by_code";

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "activated_at" TIMESTAMP(3),
ADD COLUMN     "company_address" TEXT,
ADD COLUMN     "company_name" TEXT,
ADD COLUMN     "deactivated_at" TIMESTAMP(3),
ADD COLUMN     "first_name" TEXT,
ADD COLUMN     "last_name" TEXT,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "referral_code" TEXT,
ADD COLUMN     "referred_by_code" TEXT,
ADD COLUMN     "stripe_customer_id" TEXT DEFAULT '',
ADD COLUMN     "stripe_sub_data" JSONB;
