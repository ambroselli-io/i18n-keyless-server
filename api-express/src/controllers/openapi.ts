import express from 'express';
import { SCOPES } from '~/service/oauth-provider';
import { V3_LANGS } from '~/utils/langs';
import { appUrl } from '~/service/instance-settings';

const router: express.Router = express.Router();

function buildSpec() {
  const langs = V3_LANGS as unknown as string[];
  const langEnum = { type: 'string' as const, enum: langs };

  return {
    openapi: '3.1.0',
    info: {
      title: 'i18n-keyless API',
      version: '3.0.0',
      description:
        'Keyless internationalization API — the source string is the key. ' +
        'AI-powered translations at runtime, no JSON files, no translation keys. ' +
        'SDKs for React, React Native, Node.js, Vue, Angular, Laravel, Rails, Flutter, Python, Go, Swift, Kotlin.',
      contact: { url: 'https://i18n-keyless.com', email: 'arnaud@ambroselli.io' },
      license: { name: 'Elastic License 2.0', url: 'https://www.elastic.co/licensing/elastic-license' },
    },
    servers: [
      { url: appUrl(), description: 'This instance' },
      { url: 'https://api.i18n-keyless.com', description: 'Hosted SaaS' },
    ],
    externalDocs: {
      description: 'Full documentation (LLM-readable)',
      url: 'https://docs.i18n-keyless.com/llms.txt',
    },
    security: [],
    paths: {
      '/translate': {
        get: {
          operationId: 'getAllTranslations',
          summary: 'Get all translations for a project',
          description: 'Returns every language dictionary for the bearer project, keyed by language code.',
          tags: ['Translations'],
          security: [{ bearerApiKey: [] }],
          parameters: [
            { name: 'namespace', in: 'query', schema: { type: 'string', default: 'default' } },
            {
              name: 'last_refresh',
              in: 'query',
              description: 'Epoch ms; if fresher than the latest change, the payload is empty.',
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Translations keyed by language code',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/AllTranslationsResponse' } } },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '429': { $ref: '#/components/responses/TooManyRequests' },
          },
        },
        post: {
          operationId: 'translateKey',
          summary: 'Translate one key',
          description:
            'Translate a source string into project languages via AI. Idempotent: existing rows are returned, only missing languages are generated. Billed per AI token.',
          tags: ['Translations'],
          security: [{ bearerApiKey: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['key', 'languages', 'primaryLanguage'],
                  properties: {
                    key: { type: 'string', description: 'The source text (the translation key)' },
                    context: { type: 'string' },
                    namespace: { type: 'string', default: 'default' },
                    languages: { type: 'array', items: langEnum },
                    primaryLanguage: langEnum,
                    originLanguage: { ...langEnum, description: 'For UGC written in a non-primary language' },
                    forceTemporary: {
                      type: 'object',
                      additionalProperties: { type: 'string' },
                      description: 'Override values, keyed by language code',
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Translation row',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/TranslationResponse' } } },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '429': { $ref: '#/components/responses/TooManyRequests' },
          },
        },
      },
      '/translate/{lang}': {
        get: {
          operationId: 'getTranslationsForLanguage',
          summary: 'Get translations for one language',
          tags: ['Translations'],
          security: [{ bearerApiKey: [] }],
          parameters: [
            { name: 'lang', in: 'path', required: true, schema: langEnum },
            { name: 'namespace', in: 'query', schema: { type: 'string', default: 'default' } },
            { name: 'last_refresh', in: 'query', schema: { type: 'string' } },
          ],
          responses: {
            '200': {
              description: 'Translation dictionary for the requested language',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/TranslationResponse' } } },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '429': { $ref: '#/components/responses/TooManyRequests' },
          },
        },
      },
      '/mcp': {
        post: {
          operationId: 'mcpEndpoint',
          summary: 'MCP server (Streamable HTTP)',
          description:
            'Model Context Protocol endpoint. Stateless JSON-RPC over HTTP. Requires an OAuth 2.1 bearer token. ' +
            'Tools: get_started, search_docs, list_languages, get_project, list_projects, list_translations, ' +
            'get_translation, translate, override_translation, migrate_translation, delete_translation, ' +
            'set_project_languages, create_project, invite_member, remove_member.',
          tags: ['MCP'],
          security: [{ oauth2: [...SCOPES] }],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', description: 'JSON-RPC request' } } },
          },
          responses: {
            '200': { description: 'JSON-RPC response' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '405': { description: 'Method not allowed (use POST)' },
          },
        },
      },
      '/instance': {
        get: {
          operationId: 'getInstance',
          summary: 'Instance status',
          description: 'Whether the instance needs setup, its licence and AI status, project count.',
          tags: ['Instance'],
          responses: {
            '200': {
              description: 'Instance status',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/InstanceResponse' } } },
            },
          },
        },
      },
      '/instance/settings': {
        get: {
          operationId: 'getInstanceSettings',
          summary: 'Read instance settings (admin only)',
          tags: ['Instance'],
          security: [{ jwtCookie: [] }],
          responses: {
            '200': { description: 'Current settings with source (env or file) for each' },
            '403': { description: 'Not an admin' },
          },
        },
        put: {
          operationId: 'updateInstanceSettings',
          summary: 'Save instance settings (admin only)',
          tags: ['Instance'],
          security: [{ jwtCookie: [] }],
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    license_key: { type: 'string', nullable: true },
                    ai_provider: { type: 'string', nullable: true, enum: ['mistral', 'openai', 'anthropic', 'google', 'openai-compatible'] },
                    ai_model: { type: 'string', nullable: true },
                    ai_api_key: { type: 'string', nullable: true },
                    ai_base_url: { type: 'string', nullable: true },
                    app_url: { type: 'string', nullable: true },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Updated settings' },
            '400': { $ref: '#/components/responses/BadRequest' },
            '403': { description: 'Not an admin' },
          },
        },
      },
      '/project': {
        get: {
          operationId: 'listProjects',
          summary: 'List projects of the signed-in user',
          tags: ['Project'],
          security: [{ jwtCookie: [] }],
          responses: { '200': { description: 'Array of projects with usage stats' } },
        },
        post: {
          operationId: 'createProject',
          summary: 'Create a project (admin only)',
          tags: ['Project'],
          security: [{ jwtCookie: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['app_name'],
                  properties: {
                    app_name: { type: 'string' },
                    owner_email: { type: 'string', format: 'email' },
                    billing_url: { type: 'string', format: 'uri' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Created project with invitation' },
            '400': { $ref: '#/components/responses/BadRequest' },
            '403': { description: 'Not an admin' },
          },
        },
      },
      '/project/translations': {
        get: {
          operationId: 'getProjectTranslations',
          summary: 'Get project translations (dashboard)',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          responses: {
            '200': { description: 'All translations for the project, last 30 days' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/project/languages': {
        get: {
          operationId: 'getProjectLanguages',
          summary: 'Get project languages',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          responses: { '200': { description: 'Primary and supported languages, canChangePrimary flag' } },
        },
        put: {
          operationId: 'setProjectLanguages',
          summary: 'Set project languages',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['languages'],
                  properties: {
                    primaryLanguage: langEnum,
                    languages: { type: 'array', items: langEnum },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Updated languages' },
            '400': { $ref: '#/components/responses/BadRequest' },
          },
        },
      },
      '/user/connexion': {
        post: {
          operationId: 'login',
          summary: 'Sign in',
          tags: ['Auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email', 'passwordUser'],
                  properties: {
                    email: { type: 'string', format: 'email' },
                    passwordUser: { type: 'string' },
                    newUserToken: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Signed in, JWT cookie set' },
            '400': { $ref: '#/components/responses/BadRequest' },
          },
        },
      },
      '/user/setup': {
        post: {
          operationId: 'setupInstance',
          summary: 'Create the first admin account',
          description: 'Only works on an empty instance (no existing users).',
          tags: ['Auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email', 'password'],
                  properties: {
                    email: { type: 'string', format: 'email' },
                    password: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Admin created, JWT cookie set' },
            '400': { $ref: '#/components/responses/BadRequest' },
          },
        },
      },
      '/user/me': {
        get: {
          operationId: 'getCurrentUser',
          summary: 'Current user',
          tags: ['Auth'],
          security: [{ jwtCookie: [] }],
          responses: { '200': { description: 'The signed-in user' } },
        },
      },
      '/up': {
        get: {
          operationId: 'healthCheck',
          summary: 'Health check',
          description: 'Returns 200 OK. Used by ONCE and container orchestrators.',
          tags: ['System'],
          responses: { '200': { description: 'OK' } },
        },
      },
      '/openapi.json': {
        get: {
          operationId: 'getOpenApiSpec',
          summary: 'This OpenAPI specification',
          tags: ['System'],
          responses: {
            '200': { description: 'The OpenAPI 3.1 specification', content: { 'application/json': {} } },
          },
        },
      },
      '/.well-known/oauth-authorization-server': {
        get: {
          operationId: 'oauthAuthorizationServerMetadata',
          summary: 'OAuth 2.1 authorization server metadata',
          tags: ['OAuth'],
          responses: { '200': { description: 'RFC 8414 metadata' } },
        },
      },
      '/authorize': {
        get: {
          operationId: 'oauthAuthorize',
          summary: 'OAuth 2.1 authorization endpoint',
          tags: ['OAuth'],
          responses: { '302': { description: 'Redirect to consent page' } },
        },
      },
      '/token': {
        post: {
          operationId: 'oauthToken',
          summary: 'OAuth 2.1 token endpoint',
          tags: ['OAuth'],
          requestBody: { content: { 'application/x-www-form-urlencoded': {} } },
          responses: { '200': { description: 'Access token' } },
        },
      },
      '/register': {
        post: {
          operationId: 'oauthRegister',
          summary: 'OAuth 2.1 dynamic client registration',
          tags: ['OAuth'],
          requestBody: { content: { 'application/json': {} } },
          responses: { '201': { description: 'Registered client' } },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerApiKey: {
          type: 'http',
          scheme: 'bearer',
          description:
            'Project API key. Get one at https://i18n-keyless.com/#get-api-key or from the dashboard. ' +
            'Passed as `Authorization: Bearer <api_key>`.',
        },
        jwtCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: 'i18nkeyless_express_jwt',
          description: 'Dashboard JWT session cookie, set by POST /user/connexion.',
        },
        oauth2: {
          type: 'oauth2',
          description: 'OAuth 2.1 with PKCE for MCP agents. One token = one user + one project.',
          flows: {
            authorizationCode: {
              authorizationUrl: '/authorize',
              tokenUrl: '/token',
              scopes: {
                'i18n:read': 'Read project info, translations, languages, docs',
                'i18n:write': 'Translate, override, migrate, delete translations, set languages',
                'i18n:account': 'Create projects, manage members',
              },
            },
          },
        },
      },
      schemas: {
        AllTranslationsResponse: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              properties: {
                translations: {
                  type: 'object',
                  additionalProperties: {
                    type: 'object',
                    additionalProperties: { type: 'string' },
                  },
                },
                uniqueId: { type: 'string' },
                lastRefresh: { type: 'string', nullable: true },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        TranslationResponse: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              properties: {
                translation: { type: 'object', nullable: true },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        InstanceResponse: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              properties: {
                needs_setup: { type: 'boolean' },
                version: { type: 'string' },
                licensed: { type: 'boolean' },
                ai_configured: { type: 'boolean' },
                project_count: { type: 'integer' },
                free_project_limit: { type: 'integer' },
              },
            },
          },
        },
        ErrorResponse: {
          type: 'object',
          properties: {
            ok: { const: false },
            error: { type: 'string' },
            error_code: { type: 'string' },
            data: {},
            message: { type: 'string' },
          },
        },
      },
      responses: {
        BadRequest: {
          description: 'Invalid request',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
        },
        Unauthorized: {
          description: 'Missing or invalid credentials',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
        },
        TooManyRequests: {
          description: 'Rate limit exceeded',
          content: { 'application/json': { schema: { type: 'object', properties: { message: { type: 'string' } } } } },
        },
      },
    },
    tags: [
      { name: 'Translations', description: 'SDK translation endpoints — the core API' },
      { name: 'MCP', description: 'Model Context Protocol server for AI agents' },
      { name: 'Project', description: 'Project management (dashboard)' },
      { name: 'Instance', description: 'Instance status and settings' },
      { name: 'Auth', description: 'User authentication' },
      { name: 'OAuth', description: 'OAuth 2.1 authorization server for MCP' },
      { name: 'System', description: 'Health checks and machine-readable metadata' },
    ],
  };
}

let cached: { url: string; spec: ReturnType<typeof buildSpec> } | null = null;

router.get('/', (_req, res) => {
  const url = appUrl();
  if (!cached || cached.url !== url) {
    cached = { url, spec: buildSpec() };
  }
  res.set('Cache-Control', 'public, max-age=3600');
  res.json(cached.spec);
});

export default router;
