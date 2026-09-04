import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react-swc';

export default defineConfig({
  plugins: [react()],
  // A directory with no `.env` files, so the suite never reads the developer's own.
  envDir: resolve(import.meta.dirname, 'src/__tests__'),
  resolve: {
    alias: {
      '@app': resolve(import.meta.dirname, 'src'),
      '@api': resolve(import.meta.dirname, '../api-express'),
      '~': resolve(import.meta.dirname, '../api-express/src'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/__tests__/helpers/setup.ts'],
    testTimeout: 20_000,
    include: ['src/**/*.test.{ts,tsx}'],
    env: { VITE_EMAIL: '', VITE_PASSWORD: '', VITE_APP_NAME: '' },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**'],
      exclude: [
        'src/__tests__/**',
        // Vendored shadcn, and the two hooks that ship with it.
        'src/components/ui/**',
        'src/hooks/use-toast.ts',
        'src/hooks/use-mobile.tsx',
        'src/vite-env.d.ts',
        // The router wiring: route → page. The pages themselves are covered.
        'src/router.tsx',
        'src/main.tsx',
      ],
    },
  },
});
