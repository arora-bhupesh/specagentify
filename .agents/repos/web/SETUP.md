# Web (`apps/web`) — setup

Package: `@specagentify/web` — React 19 + Vite SPA.

## Env

Copy `apps/web/env.development.example` → `apps/web/.env.development` for local dev without Supabase (`VITE_DISABLE_AUTH=true`). Production `vite build` intentionally rejects that flag if present in production env files.

When using real auth, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env.development` or `.env.production` as appropriate.

## Scripts

```bash
pnpm --filter @specagentify/web dev
pnpm --filter @specagentify/web test
pnpm --filter @specagentify/web build
```

Dev server: **5173**. Proxy `/api` → `http://localhost:3000`.

Skills: `react-standards`, `vite-spa`. Learnings: [`.agents/repos/web/LESSONS.md`](./LESSONS.md).
