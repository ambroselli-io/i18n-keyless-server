/*
  Warnings:

  - Made the column `scopes` on table `OAuthAuthorizationCode` required. This step will fail if there are existing NULL values in that column.
  - Made the column `scopes` on table `OAuthAuthorizationRequest` required. This step will fail if there are existing NULL values in that column.
  - Made the column `redirect_uris` on table `OAuthClient` required. This step will fail if there are existing NULL values in that column.
  - Made the column `grant_types` on table `OAuthClient` required. This step will fail if there are existing NULL values in that column.
  - Made the column `response_types` on table `OAuthClient` required. This step will fail if there are existing NULL values in that column.
  - Made the column `scopes` on table `OAuthToken` required. This step will fail if there are existing NULL values in that column.

*/
-- AlterTable
ALTER TABLE "OAuthAuthorizationCode" ALTER COLUMN "scopes" SET NOT NULL;

-- AlterTable
ALTER TABLE "OAuthAuthorizationRequest" ALTER COLUMN "scopes" SET NOT NULL;

-- AlterTable
ALTER TABLE "OAuthClient" ALTER COLUMN "redirect_uris" SET NOT NULL,
ALTER COLUMN "grant_types" SET NOT NULL,
ALTER COLUMN "response_types" SET NOT NULL;

-- AlterTable
ALTER TABLE "OAuthToken" ALTER COLUMN "scopes" SET NOT NULL;

-- CreateTable
CREATE TABLE "SelfHostedPing" (
    "id" TEXT NOT NULL,
    "install_id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SelfHostedPing_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SelfHostedPing_install_id_idx" ON "SelfHostedPing"("install_id");
