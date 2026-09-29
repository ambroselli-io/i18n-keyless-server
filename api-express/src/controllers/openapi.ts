import express from 'express';
import { SCOPES } from '~/service/oauth-provider';
import { V3_LANGS } from '~/utils/langs';
import { appUrl } from '~/service/instance-settings';

const router: express.Router = express.Router();

function buildSpec() {
  const langs = V3_LANGS as unknown as string[];
  const langEnum = { type: 'string' as const, enum: langs };

  const jsonContent = (schema: Record<string, unknown>) => ({
    content: { 'application/json': { schema } },
  });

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
      'x-api-versioning': {
        strategy: 'header',
        header: 'API-Version',
        current: '3',
        policy:
          'The API-Version response header declares the current version. ' +
          'SDK clients send their own version in the Version request header; the API answers in the matching wire dialect (v2 or v3 language codes). ' +
          'Breaking changes increment the major version. Deprecated features are announced in the changelog and removed no earlier than 6 months after the announcement.',
      },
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
              ...jsonContent({ $ref: '#/components/schemas/AllTranslationsResponse' }),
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
                    plural: {
                      type: 'string',
                      enum: ['cardinal', 'ordinal'],
                      description:
                        'The key is rendered with a count: every cell (the primary language included) becomes an ICU plural (cardinal) or selectordinal (ordinal) message on the variable `count`, with exactly the CLDR categories of its language. The client picks a branch with Intl.PluralRules.',
                    },
                    select: {
                      type: 'object',
                      additionalProperties: { type: 'string' },
                      description:
                        'The current value of each select variable the key is rendered with, e.g. { "gender": "female" }. Every cell becomes an ICU select message naming every value seen so far plus `other`; a new value extends the row. At most 2 variables, 10 values each; names and values are identifiers.',
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Translation row',
              ...jsonContent({ $ref: '#/components/schemas/TranslationResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '429': { $ref: '#/components/responses/TooManyRequests' },
          },
        },
      },
      '/translate/bundle': {
        get: {
          operationId: 'exportTranslationBundle',
          summary: 'Export the precompiled translation bundle',
          description:
            'Every namespace and every enabled language of the bearer project in one answer, with the per-namespace cursor a client passes back as last_refresh. For a build step, not for an app at runtime: commit the result as manifest.json plus one <namespace>/<lang>.json per dictionary and hand them to the SDK `bundle` option.',
          tags: ['Translations'],
          security: [{ bearerApiKey: [] }],
          parameters: [
            {
              name: 'namespace',
              in: 'query',
              description:
                'Comma-separated list of namespaces to export. Default: every namespace of the project.',
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'The bundle',
              ...jsonContent({ $ref: '#/components/schemas/BundleResponse' }),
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
              ...jsonContent({ $ref: '#/components/schemas/TranslationResponse' }),
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '429': { $ref: '#/components/responses/TooManyRequests' },
          },
        },
      },
      '/translate/last-used-translations': {
        post: {
          operationId: 'reportTranslationsUsage',
          summary: 'Report which translations a client rendered (usage analytics)',
          description:
            'Sent by every SDK once per init (devices) or on a 10 s debounce (servers). Stamps last_used_at on ' +
            'the named rows so the dashboard can show what is still in use. Unknown keys are ignored.',
          tags: ['Translations'],
          security: [{ bearerApiKey: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['primaryLanguage'],
                  properties: {
                    primaryLanguage: {
                      type: 'string',
                      description: 'Must equal the project primary language',
                    },
                    translationsUsageByNamespace: {
                      type: 'object',
                      description: 'namespace → { "key__context": "YYYY-MM-DD" } (clients >= 2.4.1)',
                      additionalProperties: { type: 'object', additionalProperties: { type: 'string' } },
                    },
                    translationsUsage: {
                      type: 'object',
                      description: 'Legacy flat map for the default namespace (clients < 2.4.1)',
                      additionalProperties: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Recorded', ...jsonContent({ $ref: '#/components/schemas/OkResponse' }) },
            '400': { $ref: '#/components/responses/BadRequest' },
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
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/JsonRpcRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'JSON-RPC response',
              ...jsonContent({ $ref: '#/components/schemas/JsonRpcResponse' }),
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '405': {
              description: 'Method not allowed (use POST)',
              ...jsonContent({ $ref: '#/components/schemas/ErrorResponse' }),
            },
            '429': { $ref: '#/components/responses/TooManyRequests' },
          },
        },
      },
      '/mcp/tools': {
        get: {
          operationId: 'listMcpTools',
          summary: 'Public MCP tool listing (no auth)',
          description:
            'What the MCP server offers, so an agent can decide before it authenticates. Cached one hour.',
          tags: ['MCP'],
          responses: {
            '200': {
              description: 'Server name, auth hint and the tools with their scope',
              ...jsonContent({
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  version: { type: 'string' },
                  description: { type: 'string' },
                  auth: {
                    type: 'object',
                    properties: { type: { type: 'string' }, authorization_server: { type: 'string' } },
                  },
                  tools: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        name: { type: 'string' },
                        scope: { type: 'string', enum: [...SCOPES] },
                        description: { type: 'string' },
                      },
                    },
                  },
                },
              }),
            },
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
              ...jsonContent({ $ref: '#/components/schemas/InstanceResponse' }),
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
            '200': {
              description: 'Current settings with source (env or file) for each',
              ...jsonContent({ $ref: '#/components/schemas/InstanceSettingsResponse' }),
            },
            '403': { $ref: '#/components/responses/Forbidden' },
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
                    ai_provider: {
                      type: 'string',
                      nullable: true,
                      enum: ['mistral', 'openai', 'anthropic', 'google', 'openai-compatible'],
                    },
                    ai_model: { type: 'string', nullable: true },
                    ai_api_key: { type: 'string', nullable: true },
                    ai_base_url: { type: 'string', nullable: true },
                    app_url: { type: 'string', nullable: true },
                    alert_webhook_url: { type: 'string', nullable: true },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Updated settings',
              ...jsonContent({ $ref: '#/components/schemas/InstanceSettingsResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '403': { $ref: '#/components/responses/Forbidden' },
          },
        },
      },
      '/instance/settings/ai-check': {
        post: {
          operationId: 'checkAiProvider',
          summary: 'Test an AI provider configuration (admin only)',
          description: 'Makes one call with the supplied (or saved) AI settings and returns the result.',
          tags: ['Instance'],
          security: [{ jwtCookie: [] }],
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    ai_provider: { type: 'string', nullable: true },
                    ai_model: { type: 'string', nullable: true },
                    ai_api_key: { type: 'string', nullable: true },
                    ai_base_url: { type: 'string', nullable: true },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'AI check result',
              ...jsonContent({
                type: 'object',
                properties: {
                  ok: { type: 'boolean' },
                  data: {
                    type: 'object',
                    properties: {
                      model_id: { type: 'string' },
                      reply: { type: 'string' },
                    },
                  },
                  error: { type: 'string' },
                  message: { type: 'string' },
                },
              }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '403': { $ref: '#/components/responses/Forbidden' },
          },
        },
      },
      '/instance/updates': {
        post: {
          operationId: 'subscribeToUpdates',
          summary: 'Subscribe an email to product-update emails (admin only)',
          description:
            'Asks the maintainer to send a confirmation link to the address (double opt-in), then keeps it in the instance settings. Returns the settings.',
          tags: ['Instance'],
          security: [{ jwtCookie: [] }],
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', required: ['email'], properties: { email: { type: 'string' } } },
              },
            },
          },
          responses: {
            '200': { description: 'The settings, with `updates.status` = pending' },
            '400': { $ref: '#/components/responses/BadRequest' },
            '403': { $ref: '#/components/responses/Forbidden' },
            '502': { description: 'The confirmation email could not be sent' },
          },
        },
        delete: {
          operationId: 'unsubscribeFromUpdates',
          summary: 'Stop the product-update emails (admin only)',
          tags: ['Instance'],
          security: [{ jwtCookie: [] }],
          responses: {
            '200': { description: 'The settings, with `updates.status` = none' },
            '403': { $ref: '#/components/responses/Forbidden' },
          },
        },
      },
      '/instance/settings/alert-check': {
        post: {
          operationId: 'checkAlertWebhook',
          summary: 'Send a test alert to a webhook (admin only)',
          description:
            'POSTs one test message to the supplied (or saved) alert webhook: Slack, Discord, ntfy, or any URL taking a JSON body.',
          tags: ['Instance'],
          security: [{ jwtCookie: [] }],
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { alert_webhook_url: { type: 'string', nullable: true } },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'The test alert was accepted by the webhook',
              ...jsonContent({
                type: 'object',
                properties: {
                  ok: { type: 'boolean' },
                  data: { type: 'object', properties: { sent: { type: 'boolean' } } },
                  error: { type: 'string' },
                  message: { type: 'string' },
                },
              }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '403': { $ref: '#/components/responses/Forbidden' },
          },
        },
      },
      '/project': {
        get: {
          operationId: 'listProjects',
          summary: 'List projects of the signed-in user',
          tags: ['Project'],
          security: [{ jwtCookie: [] }],
          responses: {
            '200': {
              description: 'Array of projects with usage stats',
              ...jsonContent({ $ref: '#/components/schemas/ProjectsResponse' }),
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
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
            '200': {
              description: 'Created project with invitation',
              ...jsonContent({ $ref: '#/components/schemas/CreateProjectResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '403': { $ref: '#/components/responses/Forbidden' },
          },
        },
      },
      '/project/status': {
        put: {
          operationId: 'setProjectStatus',
          summary: 'Pause or resume a project (admin only)',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['active'],
                  properties: {
                    active: { type: 'boolean' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Updated project',
              ...jsonContent({
                type: 'object',
                properties: {
                  ok: { const: true },
                  data: {
                    type: 'object',
                    properties: { project: { $ref: '#/components/schemas/Project' } },
                  },
                  error: { type: 'string' },
                  message: { type: 'string' },
                },
              }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '403': { $ref: '#/components/responses/Forbidden' },
            '404': { $ref: '#/components/responses/NotFound' },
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
            '200': {
              description: 'All translations for the project, last 30 days',
              ...jsonContent({ $ref: '#/components/schemas/ProjectTranslationsResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/project/translations/export': {
        get: {
          operationId: 'exportProjectTranslations',
          summary: 'Export all project translations as a JSON file',
          description: 'Downloads every row as a JSON file (no 30-day window). Use ?namespace= to narrow.',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          parameters: [
            {
              name: 'namespace',
              in: 'query',
              schema: { type: 'string' },
              description: 'Limit to one namespace',
            },
          ],
          responses: {
            '200': {
              description: 'JSON export file',
              ...jsonContent({
                type: 'object',
                properties: {
                  exported_at: { type: 'string', format: 'date-time' },
                  primary_language: { type: 'string' },
                  languages: { type: 'array', items: { type: 'string' } },
                  translations: { type: 'array', items: { $ref: '#/components/schemas/TranslationRow' } },
                },
              }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/project/translations/{id}': {
        put: {
          operationId: 'updateTranslation',
          summary: 'Override one language of a translation',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['language', 'value'],
                  properties: {
                    language: langEnum,
                    value: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Updated',
              ...jsonContent({ $ref: '#/components/schemas/OkResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
        delete: {
          operationId: 'deleteTranslation',
          summary: 'Delete a translation row',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
          responses: {
            '200': {
              description: 'Deleted',
              ...jsonContent({ $ref: '#/components/schemas/OkResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/project/translations/{id}/review': {
        put: {
          operationId: 'reviewTranslation',
          summary: 'Mark languages of a translation as reviewed by a human (or not)',
          description:
            'Human review flow of the dashboard. `reviewed_languages` on the row lists the languages a person checked; the AI clears a language from it whenever it rewrites that cell, and an override from the dashboard sets it.',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['languages', 'reviewed'],
                  properties: {
                    languages: { type: 'array', items: langEnum, minItems: 1 },
                    reviewed: { type: 'boolean' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'The row after the change',
              ...jsonContent({
                type: 'object',
                properties: {
                  ok: { type: 'boolean' },
                  data: {
                    type: 'object',
                    properties: { translation: { $ref: '#/components/schemas/TranslationRow' } },
                  },
                },
              }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/project/languages': {
        get: {
          operationId: 'getProjectLanguages',
          summary: 'Get project languages',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          responses: {
            '200': {
              description: 'Primary and supported languages, canChangePrimary flag',
              ...jsonContent({ $ref: '#/components/schemas/ProjectLanguagesResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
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
            '200': {
              description: 'Updated languages',
              ...jsonContent({ $ref: '#/components/schemas/ProjectLanguagesResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/project/users': {
        get: {
          operationId: 'getProjectUsers',
          summary: 'List project members',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          responses: {
            '200': {
              description: 'List of project members',
              ...jsonContent({
                type: 'object',
                properties: {
                  ok: { const: true },
                  data: {
                    type: 'object',
                    properties: {
                      users: { type: 'array', items: { $ref: '#/components/schemas/ProjectMembership' } },
                    },
                  },
                  error: { type: 'string' },
                  message: { type: 'string' },
                },
              }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/project/add-user-to-project': {
        post: {
          operationId: 'addUserToProject',
          summary: 'Invite a member to the project',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email'],
                  properties: { email: { type: 'string', format: 'email' } },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Invitation returned (the instance sends no email)',
              ...jsonContent({ $ref: '#/components/schemas/InvitationResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/project/remove-user-from-project': {
        post: {
          operationId: 'removeUserFromProject',
          summary: 'Remove a member from the project',
          tags: ['Project'],
          security: [{ jwtCookie: [], bearerApiKey: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email'],
                  properties: { email: { type: 'string', format: 'email' } },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Member removed',
              ...jsonContent({ $ref: '#/components/schemas/OkResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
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
            '200': {
              description: 'Signed in, JWT cookie set',
              ...jsonContent({ $ref: '#/components/schemas/UserResponse' }),
            },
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
            '200': {
              description: 'Admin created, JWT cookie set',
              ...jsonContent({ $ref: '#/components/schemas/UserResponse' }),
            },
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
          responses: {
            '200': {
              description: 'The signed-in user',
              ...jsonContent({ $ref: '#/components/schemas/UserResponse' }),
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/user/admin': {
        put: {
          operationId: 'setUserAdmin',
          summary: 'Promote or demote a user (admin only)',
          tags: ['Auth'],
          security: [{ jwtCookie: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email', 'is_admin'],
                  properties: {
                    email: { type: 'string', format: 'email' },
                    is_admin: { type: 'boolean' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Updated user',
              ...jsonContent({ $ref: '#/components/schemas/UserResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '403': { $ref: '#/components/responses/Forbidden' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/user/logout': {
        post: {
          operationId: 'logout',
          summary: 'Sign out',
          tags: ['Auth'],
          security: [{ jwtCookie: [] }],
          responses: {
            '200': {
              description: 'Logged out, cookie cleared',
              ...jsonContent({ $ref: '#/components/schemas/OkResponse' }),
            },
          },
        },
      },
      '/users/count': {
        get: {
          operationId: 'countProjects',
          summary: 'Number of projects on this instance',
          tags: ['System'],
          responses: {
            '200': {
              description: 'The count',
              ...jsonContent({
                type: 'object',
                properties: {
                  ok: { const: true },
                  data: { type: 'object', properties: { count: { type: 'integer' } } },
                },
              }),
            },
          },
        },
      },
      '/up': {
        get: {
          operationId: 'healthCheck',
          summary: 'Health check',
          description: 'Returns 200 OK. Used by ONCE and container orchestrators.',
          tags: ['System'],
          responses: {
            '200': {
              description: 'OK',
              content: { 'text/plain': { schema: { type: 'string', example: 'OK' } } },
            },
          },
        },
      },
      '/openapi.json': {
        get: {
          operationId: 'getOpenApiSpec',
          summary: 'This OpenAPI specification',
          tags: ['System'],
          responses: {
            '200': {
              description: 'The OpenAPI 3.1 specification',
              content: {
                'application/json': { schema: { type: 'object', description: 'OpenAPI 3.1 document' } },
              },
            },
          },
        },
      },
      '/.well-known/oauth-authorization-server': {
        get: {
          operationId: 'oauthAuthorizationServerMetadata',
          summary: 'OAuth 2.1 authorization server metadata',
          tags: ['OAuth'],
          responses: {
            '200': {
              description: 'RFC 8414 metadata',
              ...jsonContent({ $ref: '#/components/schemas/OAuthServerMetadata' }),
            },
          },
        },
      },
      '/.well-known/oauth-protected-resource/mcp': {
        get: {
          operationId: 'oauthProtectedResourceMetadata',
          summary: 'OAuth 2.1 protected resource metadata (RFC 9728) for /mcp',
          tags: ['OAuth'],
          responses: {
            '200': {
              description: 'Resource metadata: the resource URL, its authorization server and the scopes',
              ...jsonContent({
                type: 'object',
                properties: {
                  resource: { type: 'string', format: 'uri' },
                  authorization_servers: { type: 'array', items: { type: 'string', format: 'uri' } },
                  scopes_supported: { type: 'array', items: { type: 'string' } },
                  resource_name: { type: 'string' },
                },
              }),
            },
          },
        },
      },
      '/authorize': {
        get: {
          operationId: 'oauthAuthorize',
          summary: 'OAuth 2.1 authorization endpoint',
          tags: ['OAuth'],
          parameters: [
            {
              name: 'response_type',
              in: 'query',
              required: true,
              schema: { type: 'string', enum: ['code'] },
            },
            { name: 'client_id', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'redirect_uri', in: 'query', required: true, schema: { type: 'string', format: 'uri' } },
            { name: 'scope', in: 'query', schema: { type: 'string' } },
            { name: 'state', in: 'query', schema: { type: 'string' } },
            { name: 'code_challenge', in: 'query', required: true, schema: { type: 'string' } },
            {
              name: 'code_challenge_method',
              in: 'query',
              required: true,
              schema: { type: 'string', enum: ['S256'] },
            },
          ],
          responses: {
            '302': { description: 'Redirect to consent page' },
          },
        },
        post: {
          operationId: 'oauthAuthorizePost',
          summary: 'OAuth 2.1 authorization endpoint (form-encoded variant)',
          description: 'The same parameters as GET, sent as a form body.',
          tags: ['OAuth'],
          requestBody: {
            required: true,
            content: {
              'application/x-www-form-urlencoded': {
                schema: {
                  type: 'object',
                  required: [
                    'response_type',
                    'client_id',
                    'redirect_uri',
                    'code_challenge',
                    'code_challenge_method',
                  ],
                  properties: {
                    response_type: { type: 'string', enum: ['code'] },
                    client_id: { type: 'string' },
                    redirect_uri: { type: 'string', format: 'uri' },
                    scope: { type: 'string' },
                    state: { type: 'string' },
                    code_challenge: { type: 'string' },
                    code_challenge_method: { type: 'string', enum: ['S256'] },
                  },
                },
              },
            },
          },
          responses: {
            '302': { description: 'Redirect to consent page' },
          },
        },
      },
      '/revoke': {
        post: {
          operationId: 'oauthRevoke',
          summary: 'OAuth 2.1 token revocation (RFC 7009)',
          tags: ['OAuth'],
          requestBody: {
            required: true,
            content: {
              'application/x-www-form-urlencoded': {
                schema: {
                  type: 'object',
                  required: ['token'],
                  properties: {
                    token: { type: 'string' },
                    token_type_hint: { type: 'string', enum: ['access_token', 'refresh_token'] },
                    client_id: { type: 'string' },
                    client_secret: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Revoked (also when the token was already unknown)' },
            '400': { $ref: '#/components/responses/BadRequest' },
          },
        },
      },
      '/token': {
        post: {
          operationId: 'oauthToken',
          summary: 'OAuth 2.1 token endpoint',
          tags: ['OAuth'],
          requestBody: {
            required: true,
            content: {
              'application/x-www-form-urlencoded': {
                schema: {
                  type: 'object',
                  properties: {
                    grant_type: { type: 'string', enum: ['authorization_code', 'refresh_token'] },
                    code: { type: 'string' },
                    redirect_uri: { type: 'string', format: 'uri' },
                    client_id: { type: 'string' },
                    code_verifier: { type: 'string' },
                    refresh_token: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Access token',
              ...jsonContent({ $ref: '#/components/schemas/OAuthTokenResponse' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
          },
        },
      },
      '/register': {
        post: {
          operationId: 'oauthRegister',
          summary: 'OAuth 2.1 dynamic client registration',
          tags: ['OAuth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['redirect_uris'],
                  properties: {
                    client_name: { type: 'string' },
                    redirect_uris: { type: 'array', items: { type: 'string', format: 'uri' } },
                    grant_types: { type: 'array', items: { type: 'string' } },
                    response_types: { type: 'array', items: { type: 'string' } },
                    token_endpoint_auth_method: { type: 'string' },
                    scope: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'Registered client',
              ...jsonContent({ $ref: '#/components/schemas/OAuthClientRegistration' }),
            },
            '400': { $ref: '#/components/responses/BadRequest' },
          },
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
        OkResponse: {
          type: 'object',
          required: ['ok'],
          properties: {
            ok: { const: true },
          },
        },
        ErrorResponse: {
          type: 'object',
          required: ['ok', 'error', 'error_code'],
          properties: {
            ok: { const: false },
            error: { type: 'string', description: 'Human-readable error message' },
            error_code: {
              type: 'string',
              description: 'Machine-readable error code (e.g. BAD_REQUEST, NOT_FOUND, RATE_LIMITED)',
            },
            data: { description: 'Null or partial data for the client to recover' },
            message: { type: 'string' },
          },
        },
        AllTranslationsResponse: {
          type: 'object',
          required: ['ok', 'data'],
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              required: ['translations', 'uniqueId', 'lastRefresh'],
              properties: {
                translations: {
                  type: 'object',
                  description:
                    'Keyed by language code; each value is a dictionary of source_text → translated_text',
                  additionalProperties: {
                    type: 'object',
                    additionalProperties: { type: 'string' },
                  },
                },
                uniqueId: { type: 'string', description: 'Device/session unique id for analytics' },
                lastRefresh: {
                  type: 'string',
                  nullable: true,
                  description: 'Epoch ms of this payload, to pass as last_refresh next time',
                },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        BundleResponse: {
          type: 'object',
          required: ['ok', 'data'],
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              nullable: true,
              required: ['primaryLanguage', 'languages', 'exportedAt', 'namespaces'],
              properties: {
                primaryLanguage: langEnum,
                languages: { type: 'array', items: langEnum },
                exportedAt: { type: 'string', description: 'Epoch ms of the export' },
                namespaces: {
                  type: 'object',
                  description: 'Keyed by namespace',
                  additionalProperties: {
                    type: 'object',
                    required: ['lastRefresh', 'translations'],
                    properties: {
                      lastRefresh: {
                        type: 'string',
                        description: 'The cursor to seed the SDK with: its first fetch is then a delta',
                      },
                      translations: {
                        type: 'object',
                        description:
                          'Keyed by language code; each value is a dictionary of source_text → translated_text',
                        additionalProperties: { type: 'object', additionalProperties: { type: 'string' } },
                      },
                    },
                  },
                },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        TranslationResponse: {
          type: 'object',
          required: ['ok', 'data'],
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              required: ['translation'],
              properties: {
                translation: {
                  nullable: true,
                  description: 'The translation row, keyed by language code, plus id/context/namespace',
                  $ref: '#/components/schemas/TranslationRow',
                },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        TranslationRow: {
          type: 'object',
          description: 'One translation row: the source text plus one value per language',
          properties: {
            id: { type: 'integer' },
            source_text: { type: 'string' },
            source_lang: { type: 'string' },
            context: { type: 'string' },
            namespace: { type: 'string' },
            origin_language: { type: 'string' },
            reviewed_languages: {
              type: 'string',
              description: 'Comma-separated languages a human reviewed on the dashboard',
            },
          },
          additionalProperties: {
            type: 'string',
            nullable: true,
            description: 'Language code → translated text',
          },
        },
        InstanceResponse: {
          type: 'object',
          required: ['ok', 'data'],
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              required: [
                'needs_setup',
                'version',
                'licensed',
                'ai_configured',
                'project_count',
                'free_project_limit',
              ],
              properties: {
                needs_setup: {
                  type: 'boolean',
                  description: 'True when the first account still has to be created',
                },
                version: { type: 'string' },
                sentry_dsn: { type: 'string', nullable: true },
                licensed: {
                  type: 'boolean',
                  description: 'Whether a valid licence key (from a donation) is present',
                },
                ai_configured: { type: 'boolean', description: 'Whether the AI provider has a key' },
                project_count: { type: 'integer' },
                free_project_limit: {
                  type: 'integer',
                  description: 'No project limit: the product is fully free',
                },
              },
            },
          },
        },
        InstanceSettingsResponse: {
          type: 'object',
          required: ['ok', 'data'],
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              description: 'Each setting has a value and a source (env or file)',
              additionalProperties: {
                type: 'object',
                properties: {
                  value: { type: 'string', nullable: true },
                  source: { type: 'string', enum: ['env', 'file', 'default'] },
                  locked: { type: 'boolean', description: 'True when the environment owns this value' },
                },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        Project: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'Public API key (bearer token)' },
            private_key: { type: 'string', description: 'Admin/management key' },
            app_name: { type: 'string' },
            primary_language: { type: 'string', nullable: true },
            supported_languages: { type: 'string', description: 'Comma-separated language codes' },
            activated_at: { type: 'string', format: 'date-time', nullable: true },
            deactivated_at: { type: 'string', format: 'date-time', nullable: true },
            number_of_translations: { type: 'integer' },
            translations_llm_tokens: { type: 'integer' },
            translations_tokens_euros: { type: 'number' },
            running_monthly_usage: { type: 'integer' },
            running_monthly_usage_euros: { type: 'number' },
            billing_url: { type: 'string', nullable: true },
          },
        },
        ProjectsResponse: {
          type: 'object',
          required: ['ok', 'data'],
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              required: ['projects'],
              properties: {
                projects: { type: 'array', items: { $ref: '#/components/schemas/Project' } },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        CreateProjectResponse: {
          type: 'object',
          required: ['ok', 'data'],
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              required: ['project'],
              properties: {
                project: { $ref: '#/components/schemas/Project' },
                invitation: { $ref: '#/components/schemas/Invitation' },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        ProjectTranslationsResponse: {
          type: 'object',
          required: ['ok', 'data'],
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              required: ['primaryLanguage', 'translations', 'supportedLanguages'],
              properties: {
                primaryLanguage: { type: 'string' },
                translations: { type: 'array', items: { $ref: '#/components/schemas/TranslationRow' } },
                supportedLanguages: { type: 'array', items: { type: 'string' } },
                apiKeyInfos: { $ref: '#/components/schemas/Project' },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        ProjectLanguagesResponse: {
          type: 'object',
          required: ['ok', 'data'],
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              required: ['primaryLanguage', 'supportedLanguages', 'canChangePrimary'],
              properties: {
                primaryLanguage: { type: 'string', nullable: true },
                supportedLanguages: { type: 'array', items: { type: 'string' } },
                canChangePrimary: {
                  type: 'boolean',
                  description: 'True while the project has no translation rows',
                },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        ProjectMembership: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
            translations_api_key: { type: 'string' },
            User: { $ref: '#/components/schemas/User' },
          },
        },
        User: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
            is_admin: { type: 'boolean' },
            new_user_token: { type: 'string', nullable: true },
            created_at: { type: 'string', format: 'date-time' },
          },
        },
        UserResponse: {
          type: 'object',
          required: ['ok', 'data'],
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              required: ['user'],
              properties: {
                user: { $ref: '#/components/schemas/User' },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        Invitation: {
          type: 'object',
          nullable: true,
          description: 'Null when the user already has an account',
          properties: {
            email: { type: 'string', format: 'email' },
            url: { type: 'string', format: 'uri', description: 'Set-password link' },
            message: { type: 'string', description: 'Copy-pasteable invitation text' },
          },
        },
        InvitationResponse: {
          type: 'object',
          required: ['ok', 'data'],
          properties: {
            ok: { type: 'boolean' },
            data: {
              type: 'object',
              properties: {
                invitation: { $ref: '#/components/schemas/Invitation' },
              },
            },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        JsonRpcRequest: {
          type: 'object',
          required: ['jsonrpc', 'method'],
          properties: {
            jsonrpc: { const: '2.0' },
            id: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
            method: {
              type: 'string',
              description: 'MCP method (initialize, tools/list, tools/call, resources/read, …)',
            },
            params: { type: 'object', description: 'Method-specific parameters' },
          },
        },
        JsonRpcResponse: {
          type: 'object',
          required: ['jsonrpc'],
          properties: {
            jsonrpc: { const: '2.0' },
            id: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
            result: { description: 'Method-specific result' },
            error: {
              type: 'object',
              properties: {
                code: { type: 'integer' },
                message: { type: 'string' },
                data: {},
              },
            },
          },
        },
        OAuthServerMetadata: {
          type: 'object',
          description: 'RFC 8414 OAuth Authorization Server Metadata',
          properties: {
            issuer: { type: 'string', format: 'uri' },
            authorization_endpoint: { type: 'string', format: 'uri' },
            token_endpoint: { type: 'string', format: 'uri' },
            registration_endpoint: { type: 'string', format: 'uri' },
            revocation_endpoint: { type: 'string', format: 'uri' },
            scopes_supported: { type: 'array', items: { type: 'string' } },
            response_types_supported: { type: 'array', items: { type: 'string' } },
            code_challenge_methods_supported: { type: 'array', items: { type: 'string' } },
            token_endpoint_auth_methods_supported: { type: 'array', items: { type: 'string' } },
            service_documentation: { type: 'string', format: 'uri' },
          },
        },
        OAuthTokenResponse: {
          type: 'object',
          required: ['access_token', 'token_type'],
          properties: {
            access_token: { type: 'string' },
            token_type: { type: 'string', enum: ['bearer'] },
            expires_in: { type: 'integer', description: 'Lifetime in seconds' },
            refresh_token: { type: 'string' },
            scope: { type: 'string' },
          },
        },
        OAuthClientRegistration: {
          type: 'object',
          required: ['client_id'],
          properties: {
            client_id: { type: 'string' },
            client_secret: { type: 'string', description: 'Only for confidential clients' },
            client_name: { type: 'string' },
            redirect_uris: { type: 'array', items: { type: 'string', format: 'uri' } },
            grant_types: { type: 'array', items: { type: 'string' } },
            response_types: { type: 'array', items: { type: 'string' } },
            token_endpoint_auth_method: { type: 'string' },
            scope: { type: 'string' },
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
        Forbidden: {
          description: 'Insufficient permissions (e.g. not an admin)',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
        },
        NotFound: {
          description: 'Resource not found',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
        },
        TooManyRequests: {
          description: 'Rate limit exceeded. Check the RateLimit-* response headers and Retry-After.',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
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
