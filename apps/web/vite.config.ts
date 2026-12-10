import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';

/**
 * `VITE_PUBLIC_API_URL` is baked into MCP configs users copy, so a bad value
 * fails the build. Unset only warns here (CI and local builds have none); the
 * Docker image build requires it.
 */
function checkPublicApiUrl(mode: string, value: string | undefined): void {
  if (!value?.trim()) {
    if (mode === 'production') {
      console.warn(
        'VITE_PUBLIC_API_URL is unset: the Connect page will say the MCP URL is not configured.',
      );
    }
    return;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('VITE_PUBLIC_API_URL must be an absolute URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('VITE_PUBLIC_API_URL must use http:// or https://');
  }
  if (mode === 'production' && url.protocol !== 'https:') {
    throw new Error('VITE_PUBLIC_API_URL must use https:// in production builds');
  }
  if (url.search || url.hash || url.username || url.password) {
    throw new Error(
      'VITE_PUBLIC_API_URL must not contain credentials, a query or a fragment',
    );
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  if (mode === 'production' && env.VITE_DISABLE_AUTH === 'true') {
    throw new Error('VITE_DISABLE_AUTH cannot be true in production builds');
  }
  checkPublicApiUrl(mode, env.VITE_PUBLIC_API_URL);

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
