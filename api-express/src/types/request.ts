import type express from 'express';
import type { User } from '@prisma/client';
import type { TranslationsApiKeys } from '@prisma/client';
export interface RequestWithTranslationApiKey extends express.Request {
  apiKeyInfos: TranslationsApiKeys;
}

export interface RequestWithTranslationApiKeyAndUniqueId extends RequestWithTranslationApiKey {
  unique_id: string;
}

export interface RequestWithUser extends express.Request {
  user?: User;
  isAdmin?: boolean;
}

export interface RequestWithUserAndApiKey extends RequestWithUser {
  apiKeyInfos: TranslationsApiKeys;
}
