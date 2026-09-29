-- AlterTable
ALTER TABLE "SelfHostedPing" ADD COLUMN     "ai_provider" TEXT,
ADD COLUMN     "arch" TEXT,
ADD COLUMN     "country" TEXT,
ADD COLUMN     "database" TEXT,
ADD COLUMN     "email" TEXT,
ADD COLUMN     "email_confirmed_at" TIMESTAMP(3),
ADD COLUMN     "install_method" TEXT,
ADD COLUMN     "node_version" TEXT;
