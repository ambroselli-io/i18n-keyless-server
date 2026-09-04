/**
 * The snippets the onboarding screen and the AI prompt show.
 *
 * Every `init()` names the server: this dashboard is served by the API it talks to, so the
 * page's own origin IS the API, on i18n-keyless.com and on a self-hosted instance alike.
 * The languages fall back to a generic example; the onboarding screen passes what the
 * project actually chose, so a snippet never contradicts the project.
 */
export interface SampleLanguages {
  primary?: string | null;
  supported?: string[];
}

const supportedList = ({ primary, supported }: SampleLanguages, fallback: string) => {
  const languages = [primary, ...(supported ?? [])].filter(Boolean) as string[];
  const unique = Array.from(new Set(languages));
  return unique.length > 1 ? JSON.stringify(unique) : fallback;
};

const primaryOf = ({ primary }: SampleLanguages) => primary || 'en';

/** The API this page was served by. Empty only outside a browser, which no snippet is. */
export const apiOrigin = () => (typeof window === 'undefined' ? '' : window.location.origin);

const apiUrlLine = (indent = '  ') => `\n${indent}API_URL: "${apiOrigin()}",`;

export const basicSetup = (
  key: string,
  primary?: string | null,
  supported?: string[],
) => `import * as I18nKeyless from "i18n-keyless-react";

I18nKeyless.init({
  API_KEY: "${key}",${apiUrlLine()}
  storage: window.localStorage,
  languages: {
    primary: "${primaryOf({ primary, supported })}",
    supported: ${supportedList({ primary, supported }, '["en", "fr"]')},
  },
});`;

export const LLMS_TXT_URL = 'https://docs.i18n-keyless.com/llms.txt';

/**
 * The MCP server of this instance. There is no key in any of these: the agent gets its own
 * login through OAuth when it first calls the server.
 */
export const mcpUrl = () => `${apiOrigin()}/mcp`;
export const mcpAddCommand = () => `claude mcp add --transport http i18n-keyless ${mcpUrl()}`;
export const mcpJsonConfig = () =>
  JSON.stringify({ mcpServers: { 'i18n-keyless': { type: 'http', url: mcpUrl() } } }, null, 2);

const mcpStep =
  () => `0. If you can use MCP servers, add the i18n-keyless one first and call its \`get_started\` tool — it holds this project's key and languages:
   ${mcpAddCommand()}
   (other clients: HTTP MCP server at ${mcpUrl()})`;

export type AiTarget = 'react' | 'react-native' | 'vue' | 'angular' | 'browser' | 'node' | 'laravel' | 'rails' | 'flutter';

export const aiTargets: Array<{ value: AiTarget; label: string }> = [
  { value: 'react', label: 'React' },
  { value: 'react-native', label: 'React Native' },
  { value: 'vue', label: 'Vue' },
  { value: 'angular', label: 'Angular' },
  { value: 'browser', label: 'HTML / JS' },
  { value: 'node', label: 'Node.js' },
  { value: 'laravel', label: 'Laravel' },
  { value: 'rails', label: 'Rails' },
  { value: 'flutter', label: 'Flutter' },
];

const sharedRules = `Rules you must follow:
- Never create translation keys, JSON locale files or a "locales" folder. The source string IS the key.
- Keep every source string written in the primary language. Do not translate anything yourself: the server translates at runtime.
- Do not wrap technical strings (route names, ids, enum values, console logs). Only user facing text.
- The API key and the API_URL above are the real ones. Do not replace them with placeholders.`;

const reactPrompt = (key: string, languages: SampleLanguages) => `Set up i18n-keyless in this React project.

Documentation, read it first: ${LLMS_TXT_URL}
It is the whole i18n-keyless documentation in one Markdown file. Fetch it and follow it.

My i18n-keyless API key: ${key}
My i18n-keyless server: ${apiOrigin()}

${mcpStep()}
1. Install the SDK:
   npm install i18n-keyless-react
2. Call init once in the entry file (main.tsx / index.tsx), before the app renders:

import * as I18nKeyless from "i18n-keyless-react";

I18nKeyless.init({
  API_KEY: "${key}",${apiUrlLine()}
  storage: window.localStorage,
  languages: {
    primary: "${primaryOf(languages)}", // the language my source strings are written in
    supported: ${supportedList(languages, '["en", "fr", "es"]')}, // the languages I want to ship
  },
});

3. Replace every hardcoded user facing string with <I18nKeylessText>My text</I18nKeylessText> (the alias <T> also works).
   For text inside props (placeholder, aria-label, title), use getTranslation("My text").
4. Add a language selector with getSupportedLanguages(), setCurrentLanguage(lang) and useCurrentLanguage().
5. getTranslation is a plain function, not a hook. A component that only calls it must subscribe with useCurrentLanguage() to re-render when the language changes.

${sharedRules}`;

const reactNativePrompt = (
  key: string,
  languages: SampleLanguages,
) => `Set up i18n-keyless in this React Native / Expo project.

Documentation, read it first: ${LLMS_TXT_URL}
It is the whole i18n-keyless documentation in one Markdown file. Fetch it and follow it.

My i18n-keyless API key: ${key}
My i18n-keyless server: ${apiOrigin()}

${mcpStep()}
1. Install the SDK and a storage:
   npx expo install i18n-keyless-react react-native-mmkv
   npx expo prebuild
   (@react-native-async-storage/async-storage works too.)
2. Call init once in the entry file, before the app renders:

import * as I18nKeyless from "i18n-keyless-react";
import { MMKV } from "react-native-mmkv";

I18nKeyless.init({
  API_KEY: "${key}",${apiUrlLine()}
  storage: new MMKV(),
  languages: {
    primary: "${primaryOf(languages)}", // the language my source strings are written in
    supported: ${supportedList(languages, '["en", "fr", "es"]')}, // the languages I want to ship
  },
});

3. Replace every hardcoded user facing string with <I18nKeylessText>My text</I18nKeylessText> (the alias <T> also works).
   For text inside props (placeholder, tab label, accessibilityLabel), use getTranslation("My text").
4. Add a language selector with getSupportedLanguages(), setCurrentLanguage(lang) and useCurrentLanguage().
5. getTranslation is a plain function, not a hook. A component that only calls it must subscribe with useCurrentLanguage() to re-render when the language changes.

${sharedRules}`;

const vuePrompt = (key: string, languages: SampleLanguages) => `Set up i18n-keyless in this Vue 3 project.

Documentation, read it first: ${LLMS_TXT_URL}
It is the whole i18n-keyless documentation in one Markdown file. Fetch it and follow it.

My i18n-keyless API key: ${key}
My i18n-keyless server: ${apiOrigin()}

${mcpStep()}
1. Install the SDK:
   npm install i18n-keyless-vue
2. Call init once and install the plugin in the entry file (main.ts), before the app mounts:

import { init, I18nKeyless } from "i18n-keyless-vue";

init({
  API_KEY: "${key}",${apiUrlLine()}
  storage: window.localStorage,
  languages: {
    primary: "${primaryOf(languages)}",
    supported: ${supportedList(languages, '["en", "fr", "es"]')},
  },
});

createApp(App).use(I18nKeyless).mount("#app");

3. Replace every hardcoded user facing string with <T>My text</T> (alias <I18nKeylessText>).
   For text inside attributes (placeholder, title), use the t() composable from useI18nKeyless():

const { t } = useI18nKeyless();
// in template: <input :placeholder="t('Your email')" />

4. Add a language selector with getSupportedLanguages(), setCurrentLanguage(lang) and useCurrentLanguage().

${sharedRules}`;

const angularPrompt = (key: string, languages: SampleLanguages) => `Set up i18n-keyless in this Angular project.

Documentation, read it first: ${LLMS_TXT_URL}
It is the whole i18n-keyless documentation in one Markdown file. Fetch it and follow it.

My i18n-keyless API key: ${key}
My i18n-keyless server: ${apiOrigin()}

${mcpStep()}
1. Install the SDK:
   npm install i18n-keyless-angular
2. Add the provider in app.config.ts (or bootstrapApplication):

import { provideI18nKeyless } from "i18n-keyless-angular";

export const appConfig = {
  providers: [
    provideI18nKeyless({
      API_KEY: "${key}",${apiUrlLine()}
      languages: {
        primary: "${primaryOf(languages)}",
        supported: ${supportedList(languages, '["en", "fr", "es"]')},
      },
    }),
  ],
};

3. Import I18nKeylessTextComponent and I18nKeylessTranslatePipe in your components.
   Replace every hardcoded user facing string with <i18n-t>My text</i18n-t>.
   For text inside attributes (placeholder, title), use the translate pipe: [placeholder]="'Your email' | t".
4. Add a language selector: inject(I18nKeylessService), call setCurrentLanguage(lang), read currentLanguage().

${sharedRules}`;

const browserPrompt = (key: string, languages: SampleLanguages) => `Set up i18n-keyless on this HTML / vanilla JS page.

Documentation, read it first: ${LLMS_TXT_URL}
It is the whole i18n-keyless documentation in one Markdown file. Fetch it and follow it.

My i18n-keyless API key: ${key}
My i18n-keyless server: ${apiOrigin()}

Option A — one script tag, zero build step:

<script async type="module" src="https://esm.sh/i18n-keyless-browser/auto"
        data-api-key="${key}" data-api-url="${apiOrigin()}"
        data-primary="${primaryOf(languages)}" data-supported="${supportedList(languages, '"en,fr,es"').replace(/[[\]"]/g, '')}"></script>

Then mark every user facing string with data-i18n or wrap it in <i18n-t>:

<h1 data-i18n>My heading</h1>
<p><i18n-t>Welcome to the site</i18n-t></p>

The script exposes window.i18nKeyless for the JS API (setCurrentLanguage, getTranslation, etc.).

Option B — npm install + bundler:

npm install i18n-keyless-browser

import { init, translateDom, defineI18nT, setCurrentLanguage, getTranslation } from "i18n-keyless-browser";

init({
  API_KEY: "${key}",${apiUrlLine()}
  storage: window.localStorage,
  languages: {
    primary: "${primaryOf(languages)}",
    supported: ${supportedList(languages, '["en", "fr", "es"]')},
  },
});

defineI18nT();    // registers the <i18n-t> web component
translateDom();   // translates every [data-i18n] element

Language switching: setCurrentLanguage("fr").

${sharedRules}`;

const nodePrompt = (key: string, languages: SampleLanguages) => `Set up i18n-keyless in this Node.js project.

Documentation, read it first: ${LLMS_TXT_URL}
It is the whole i18n-keyless documentation in one Markdown file. Fetch it and follow it.

My i18n-keyless API key: ${key}
My i18n-keyless server: ${apiOrigin()}

${mcpStep()}
1. Install the SDK:
   npm install i18n-keyless-node
2. Call init once at boot:

import * as I18nKeyless from "i18n-keyless-node";

I18nKeyless.init({
  API_KEY: "${key}",${apiUrlLine()}
  languages: {
    primary: "${primaryOf(languages)}", // the language my source strings are written in
    supported: ${supportedList(languages, '["en", "fr", "es"]')}, // the languages I want to ship
  },
});

3. Translate every user facing string (emails, push notifications, API messages) with awaitForTranslationOrFallbackToOriginal:

import { awaitForTranslationOrFallbackToOriginal } from "i18n-keyless-node";

const title = await awaitForTranslationOrFallbackToOriginal("Hello {name}", user.lang, { replace: { "{name}": user.name } });

4. Always await it. A call without await triggers rate limit errors. Use awaitForTranslationOrThrow in scripts and build steps when a failed translation must stop the run.

${sharedRules}`;

const laravelSharedRules = `Rules you must follow:
- Do not create JSON locale files or a "locales" directory. The source string IS the key (Laravel JSON translation mode).
- Keep every source string written in the primary language. Do not translate anything yourself: the server translates at runtime.
- Do not wrap technical strings (route names, config keys, enum values, log messages). Only user facing text.
- The API key above is the real one. Do not replace it with a placeholder.`;

const laravelPrompt = (key: string, languages: SampleLanguages) => `Set up i18n-keyless in this Laravel project.

Documentation, read it first: ${LLMS_TXT_URL}
It is the whole i18n-keyless documentation in one Markdown file. Fetch it and follow it.

My i18n-keyless API key: ${key}
My i18n-keyless server: ${apiOrigin()}

1. Install the SDK:
   composer require i18n-keyless/laravel
2. Add the configuration to .env:

I18N_KEYLESS_API_KEY=${key}
I18N_KEYLESS_API_URL=${apiOrigin()}
I18N_KEYLESS_LANGUAGES=${supportedList(languages, '"en,fr,es"').replace(/[[\]"]/g, '')}

3. Your existing __() calls (Laravel JSON keyless mode) resolve through the i18n-keyless API with no code changes:

__('Welcome to our app');
__('Welcome :name', ['name' => $user->name]);

4. For strings that need context (one string, two meanings), use the i18nk helper:

i18nk('8 heures', context: 'duration');

5. In Blade templates:

<h1>{{ __('Welcome to our app') }}</h1>
<p>{{ __('Welcome :name', ['name' => $user->name]) }}</p>

${laravelSharedRules}`;

const railsSharedRules = `Rules you must follow:
- Do not create YAML locale files or translation keys for user facing text. The source string IS the key: t('Welcome to our app').
- Keep the existing Rails keys as they are (t('users.index.title'), t(:hello), a lowercase identifier): they stay in config/locales and are never sent.
- Keep every source string written in the primary language. Do not translate anything yourself: the server translates at runtime.
- Do not wrap technical strings (route names, config keys, enum values, log messages). Only user facing text.
- The API key above is the real one. Do not replace it with a placeholder.`;

const railsPrompt = (key: string, languages: SampleLanguages) => `Set up i18n-keyless in this Ruby on Rails project.

Documentation, read it first: ${LLMS_TXT_URL}
It is the whole i18n-keyless documentation in one Markdown file. Fetch it and follow it.

My i18n-keyless API key: ${key}
My i18n-keyless server: ${apiOrigin()}

1. Install the gem:
   bundle add i18n-keyless-rails
2. Add the configuration to the environment (.env, credentials, or the host):

I18N_KEYLESS_API_KEY=${key}
I18N_KEYLESS_API_URL=${apiOrigin()}
I18N_KEYLESS_LANGUAGES=${supportedList(languages, '"en,fr,es"').replace(/[[\]"]/g, '')}

3. Write the source string where a key would go. The gem chains an I18n backend after the app's own, so these calls resolve through the i18n-keyless API with no other code change:

t('Welcome to our app')
t('Welcome %{name}', name: user.name)

4. For strings that need context (one string, two meanings), pass a context, or use the i18nk helper (views, controllers, mailers, jobs):

t('8 heures', context: 'duration')
i18nk('8 heures', context: 'clock time')
i18nk('close')   # a lowercase one-word source string: the helper never reads it as a key

5. In ERB views:

<h1><%= t('Welcome to our app') %></h1>
<p><%= t('Welcome %{name}', name: current_user.name) %></p>

6. List every served locale in config.i18n.available_locales when it has no YAML file.

${railsSharedRules}`;

const flutterPrompt = (key: string, languages: SampleLanguages) => `Set up i18n-keyless in this Flutter project.

Documentation, read it first: ${LLMS_TXT_URL}
It is the whole i18n-keyless documentation in one Markdown file. Fetch it and follow it.

My i18n-keyless API key: ${key}
My i18n-keyless server: ${apiOrigin()}

1. Install the SDK:
   flutter pub add i18n_keyless
2. Initialize in main.dart and wrap the app:

final i18n = I18nKeylessClient();
await i18n.init(I18nKeylessConfig(
  apiKey: '${key}',
  apiUrl: '${apiOrigin()}',
  languages: LanguagesConfig(
    primary: Lang.${primaryOf(languages)},
    supported: [${(languages.supported?.length ? languages.supported : ['en', 'fr', 'es']).map((l) => `Lang.${l}`).join(', ')}],
  ),
  storage: SharedPreferencesStorage(),
));
runApp(I18nKeylessScope(client: i18n, child: const MyApp()));

3. Replace every hardcoded user facing string with the T widget or context.t():

T('Welcome to our app!');
TextField(decoration: InputDecoration(hintText: context.t('Your email')));

4. Switch language:

I18nKeyless.of(context).setCurrentLanguage(Lang.fr);

${sharedRules}`;

export const aiPrompt = (key: string, target: AiTarget = 'react', languages: SampleLanguages = {}) => {
  if (target === 'react-native') return reactNativePrompt(key, languages);
  if (target === 'vue') return vuePrompt(key, languages);
  if (target === 'angular') return angularPrompt(key, languages);
  if (target === 'browser') return browserPrompt(key, languages);
  if (target === 'node') return nodePrompt(key, languages);
  if (target === 'laravel') return laravelPrompt(key, languages);
  if (target === 'rails') return railsPrompt(key, languages);
  if (target === 'flutter') return flutterPrompt(key, languages);
  return reactPrompt(key, languages);
};
