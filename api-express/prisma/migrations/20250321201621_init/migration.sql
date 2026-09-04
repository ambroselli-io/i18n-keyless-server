-- CreateTable
CREATE TABLE "TranslationsPrimaryFrench" (
    "id" SERIAL NOT NULL,
    "fr" TEXT NOT NULL,
    "context" TEXT,
    "en" TEXT,
    "nl" TEXT,
    "it" TEXT,
    "de" TEXT,
    "es" TEXT,
    "pl" TEXT,
    "pt" TEXT,
    "ro" TEXT,
    "sv" TEXT,
    "tr" TEXT,
    "ja" TEXT,
    "cn" TEXT,
    "ru" TEXT,
    "ko" TEXT,
    "ar" TEXT,
    "api_key" TEXT NOT NULL DEFAULT '',
    "group" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TranslationsPrimaryFrench_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TranslationsPrimaryEnglish" (
    "id" SERIAL NOT NULL,
    "en" TEXT NOT NULL,
    "context" TEXT,
    "fr" TEXT,
    "nl" TEXT,
    "it" TEXT,
    "de" TEXT,
    "es" TEXT,
    "pl" TEXT,
    "pt" TEXT,
    "ro" TEXT,
    "sv" TEXT,
    "tr" TEXT,
    "ja" TEXT,
    "cn" TEXT,
    "ru" TEXT,
    "ko" TEXT,
    "ar" TEXT,
    "api_key" TEXT NOT NULL DEFAULT '',
    "group" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TranslationsPrimaryEnglish_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TranslationsApiKeys" (
    "key" TEXT NOT NULL,
    "private_key" TEXT NOT NULL,
    "stripe_customer_id" TEXT DEFAULT '',
    "stripe_sub_data" JSONB,
    "activated_at" TIMESTAMP(3),
    "deactivated_at" TIMESTAMP(3),
    "app_name" TEXT,
    "primary_language" TEXT,
    "supported_languages" TEXT,
    "first_name" TEXT,
    "last_name" TEXT,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "company_name" TEXT,
    "company_address" TEXT,
    "referred_by_code" TEXT,
    "referral_code" TEXT,
    "total_consumed_tokens" INTEGER NOT NULL DEFAULT 0,
    "current_month_consumed_tokens" INTEGER NOT NULL DEFAULT 0,
    "total_consumed_euros" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "current_month_consumed_euros" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "number_of_translations" INTEGER NOT NULL DEFAULT 0,
    "number_of_requests" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_translation_updated_at" TEXT,

    CONSTRAINT "TranslationsApiKeys_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "CronJob" (
    "id" TEXT NOT NULL,
    "unique_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CronJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LLMRequest" (
    "id" TEXT NOT NULL,
    "apiKey" TEXT NOT NULL,
    "user_request_primary_language" TEXT NOT NULL,
    "user_request_target_languages" TEXT NOT NULL,
    "user_response_object" JSONB NOT NULL,
    "request_timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "modelId" TEXT,
    "finishReason" TEXT,
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "totalTokens" INTEGER,
    "totalEuros" DOUBLE PRECISION,
    "warnings" JSONB,
    "response_id" TEXT,
    "response_timestamp" TIMESTAMP(3),
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LLMRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Usage" (
    "unique_id" TEXT NOT NULL,
    "translations_api_key" TEXT NOT NULL,
    "number_of_requests" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Usage_pkey" PRIMARY KEY ("unique_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TranslationsPrimaryFrench_api_key_fr_context_key" ON "TranslationsPrimaryFrench"("api_key", "fr", "context");

-- CreateIndex
CREATE UNIQUE INDEX "TranslationsPrimaryEnglish_api_key_en_context_key" ON "TranslationsPrimaryEnglish"("api_key", "en", "context");

-- CreateIndex
CREATE UNIQUE INDEX "TranslationsApiKeys_private_key_key" ON "TranslationsApiKeys"("private_key");

-- CreateIndex
CREATE UNIQUE INDEX "CronJob_unique_key_key" ON "CronJob"("unique_key");

-- CreateIndex
CREATE INDEX "LLMRequest_apiKey_idx" ON "LLMRequest"("apiKey");

-- AddForeignKey
ALTER TABLE "TranslationsPrimaryFrench" ADD CONSTRAINT "TranslationsPrimaryFrench_api_key_fkey" FOREIGN KEY ("api_key") REFERENCES "TranslationsApiKeys"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TranslationsPrimaryEnglish" ADD CONSTRAINT "TranslationsPrimaryEnglish_api_key_fkey" FOREIGN KEY ("api_key") REFERENCES "TranslationsApiKeys"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LLMRequest" ADD CONSTRAINT "LLMRequest_apiKey_fkey" FOREIGN KEY ("apiKey") REFERENCES "TranslationsApiKeys"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Usage" ADD CONSTRAINT "Usage_translations_api_key_fkey" FOREIGN KEY ("translations_api_key") REFERENCES "TranslationsApiKeys"("key") ON DELETE RESTRICT ON UPDATE CASCADE;
