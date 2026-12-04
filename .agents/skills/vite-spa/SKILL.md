---
name: vite-spa
description: >-
  Vite SPA setup for specagentify: import.meta.env, API base URL, dev proxy.
  Use when editing apps/web config, env, or build behavior.
---

# Vite SPA

Environment and build conventions for `apps/web`. Update this skill when the
Turborepo scaffold lands.

## When to use

**MUST** apply when changing Vite config, env handling, dev server proxy, or
how the SPA reaches `apps/api`.

## Scope

- `apps/web/**` (especially `vite.config.*`, `.env*`, entry HTML/TS)

## Environment variables

- Only variables exposed to the client use the `VITE_` prefix.
- Access via `import.meta.env.VITE_*` (not `process.env` in browser code).
- Never put database URLs, API keys for third-party backends, or JWT secrets in
  `VITE_*`.
- Ship `.env.example` with placeholder values when the app exists.

## API base URL

- Single config source, e.g. `import.meta.env.VITE_API_BASE_URL`.
- Default for local dev: point at `http://localhost:<api-port>` or use proxy
  (below).

## Dev proxy (recommended pattern)

In `vite.config.ts` during local development:

```ts
server: {
  proxy: {
    '/api': {
      target: 'http://localhost:3000',
      changeOrigin: true,
    },
  },
},
```

Adjust path and port to match `apps/api` when scaffolded. Prefer relative
`/api/...` calls from the SPA in dev to avoid CORS friction.

## Build

- Production build must not rely on undeclared env vars; fail CI if required
  `VITE_*` are missing.
- Static assets live under `public/` or imported modules per Vite rules.

## TypeScript

- Use `vite/client` types in `tsconfig` for `import.meta.env` (standard Vite
  template).

## Turborepo

- Web package builds with `vite build`; outputs to `dist/` (configure turbo
  `outputs` when pipeline exists).

## Learnings

Env or proxy quirks → `repos/web/LESSONS.md`.
