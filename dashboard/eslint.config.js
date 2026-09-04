import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'build', 'coverage', 'src/routeTree.gen.ts', 'playwright-report', 'test-results'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    // The plain-JS services under src/services carry inline `eslint-disable` comments for
    // react-hooks and typescript-eslint rules. Without .js in `files` those plugins are not
    // registered for them, and every such comment becomes a "rule not found" error.
    files: ['**/*.{js,jsx,ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'prefer-const': 'off',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // A leading underscore is how this codebase already marks a binding it must name but
      // does not use — `([_, config])`, `_calledFrom`. Honour it instead of scattering
      // eslint-disable comments.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    // Config and server files run in Node, not the browser.
    files: ['eslint.config.js', 'vite.config.ts', 'vitest.config.ts', 'server.mjs', 'scripts/generate-sitemap.ts'],
    languageOptions: { globals: globals.node },
  },
);
