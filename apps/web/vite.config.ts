import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  if (mode === 'production' && env.VITE_DISABLE_AUTH === 'true') {
    throw new Error('VITE_DISABLE_AUTH cannot be true in production builds');
  }

  return {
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
    server: {
      port: 5173,
      proxy: {
        // `^/api/`, not `/api`: a prefix match would also proxy the SPA's
        // own `/api-keys` page to the backend on a full page load.
        '^/api/': {
          target: 'http://localhost:3000',
          changeOrigin: true,
        },
      },
    },
  };
});
