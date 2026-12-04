# Web (`apps/web`) — setup

**Status:** `apps/web` is **not in the repository yet**. Use this checklist when
the Vite + React app is scaffolded.

## Planned package

`@specagentify/web` — React/Vite SPA.

## When the directory exists

- Dev: package `dev` script (expected port **5173**).
- Proxy `/api` to the Nest API in development (`vite-spa` skill).
- Import `@specagentify/shared` only; no database or Nest imports.

See skills: `react-standards`, `vite-spa`. Learnings:
[`.agents/repos/web/LESSONS.md`](./LESSONS.md).