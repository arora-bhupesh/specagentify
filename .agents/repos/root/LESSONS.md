# Root / monorepo — Lessons

Repo-specific gotchas for Turborepo, workspace config, CI, and cross-app concerns.
Append on each new fix. Newest first.

**Lifecycle:** triage storage per [`.agents/MAINTENANCE.md`](../../MAINTENANCE.md);
promote rule-shaped content into skills under `.agents/skills/`.

## 2026-12-21 — `turbo dev` must build workspace packages first

`packages/*` export `dist/`, and `packages/database` has no watcher, so on a
fresh clone `pnpm dev` started the API before any `dist/` existed and it never
compiled (`$transaction` missing on `PrismaService`). Existing checkouts hid it
with old `dist/` folders. `dev` and `dev:worker` now depend on `^build`. Test
setup docs in a fresh `git worktree`, not in your own checkout.

## 2026-12-21 — Don't run `pnpm db:up` from a worktree

LocalStack's init script is a relative bind mount. A worktree whose compose
project resolves to the same name recreates LocalStack with the worktree's
path: in-memory S3 objects are lost and the mount dangles once the worktree is
deleted. Run `db:up` from the main checkout only (README, `repos/root/SETUP.md`).

## 2026-12-08 — `.tsbuildinfo` must never outlive `dist`

`tsconfig.tsbuildinfo` files were committed and lived next to (not inside)
`dist`. On a fresh checkout or a Docker build, `tsc` read them, decided
everything was already emitted and skipped writing `dist` — the API then
failed with `Cannot find module`. Fix: `*.tsbuildinfo` is gitignored and
dockerignored, `composite` packages set `tsBuildInfoFile: ./dist/…`, and the
API build config sets `incremental: false` (`nest build` wipes `dist`).

## 2026-12-08 — Workspace packages are CommonJS: export `default`, not `import`

`packages/shared` and `packages/database` compile to CommonJS but only
declared an `import` export condition, so every `require()` (the built API,
Jest global setup) failed with `No "exports" main defined`. Their `exports`
now use `types` + `default`. The web app is unaffected (Vite aliases shared to
source).

## 2026-12-04 — Docker Compose host ports

Local machines often already bind Postgres (`5432`) and LocalStack (`4566`). The repo
defaults to **Postgres `55432`** and **LocalStack `14566`** on the host; update
`docker-compose.yml` and env `DATABASE_URL` / `S3_ENDPOINT` together if you change them.
