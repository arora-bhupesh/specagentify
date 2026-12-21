import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
      '@specagentify/shared': path.resolve(
        import.meta.dirname,
        '../../packages/shared/src/index.ts',
      ),
    },
  },
  test: {
    environment: 'jsdom',
    // Form tests type a lot, which takes over 5 s on a busy CI machine.
    testTimeout: 15_000,
    setupFiles: ['./src/test/setup.ts'],
    env: {
      VITE_API_BASE_URL: '/api',
      VITE_DISABLE_AUTH: 'true',
    },
  },
});
