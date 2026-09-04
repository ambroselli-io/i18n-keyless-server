-- CreateTable
CREATE TABLE "Invoice" (
    "api_key" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "translations_llm_tokens" INTEGER NOT NULL DEFAULT 0,
    "usage" INTEGER NOT NULL DEFAULT 0,
    "translations_tokens_euros" INTEGER NOT NULL DEFAULT 0,
    "usage_euros" INTEGER NOT NULL DEFAULT 0,
    "total_invoiced_euros" INTEGER NOT NULL DEFAULT 0,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("api_key")
);

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_api_key_fkey" FOREIGN KEY ("api_key") REFERENCES "TranslationsApiKeys"("key") ON DELETE RESTRICT ON UPDATE CASCADE;
