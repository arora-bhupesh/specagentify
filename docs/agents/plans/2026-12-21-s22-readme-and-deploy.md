# S22 — README overhaul and Docker Compose deploy — Implementation Plan

> **Status:** implemented 2026-12-21.

> **For agents:** Execute with `executing-plans`. Load `turborepo-monorepo`
> and `security-gate`.

**Goal:** a README a new developer or operator can skim in a minute, and a
tested one-command deploy of the app tier with Docker Compose.

**Architecture:** the production compose file runs the app tier only (`migrate`
one-shot, `api`, `worker`, `web`, and a Caddy `proxy` that is the only service
with published ports). Postgres, RabbitMQ, S3 and Supabase are managed services
reached through `.env.deploy`. One origin serves everything: Caddy sends
`/api/*`, `/mcp/*` and the OAuth resource metadata to the API and the rest to
the web container.

**Tech stack:** Docker / Compose, Caddy 2, Dockerfiles in `apps/api` and
`apps/web`, Markdown + Mermaid.

**Spec:** the S22 story (local plan). This file is the tracked copy.

## Precondition gate — passed 2026-12-21

S12–S21 exist in code: `apps/api/src/{activity,policies,hooks,enrichment,dashboard,evals,members,audit,mcp-grants,toolsets,notifications,upstream-auth}`
and the matching `apps/web/src/features/*` folders. Every README claim is taken
from the code at execution time, not from story files.

## Global constraints

- Never weaken production env validation (`apps/api/src/config/env.ts`):
  production requires `amqps://`, https `PUBLIC_API_URL` / `PUBLIC_WEB_URL`,
  `SUPABASE_URL`, `SECRETS_ENCRYPTION_KEYS`, `API_KEY_PEPPER`, and refuses
  `DISABLE_AUTH` / `OUTBOUND_ALLOW_PRIVATE`.
- No secrets in the repo: `.env.deploy` is gitignored; examples hold blanks
  and `openssl rand -base64 32` hints only.
- Images and actions stay pinned by digest.
- README: no `.claude/plans` links, story IDs, W/D codes, local absolute paths
  or legacy references. `<details>` blocks get a blank line after `<summary>`.
- Don't change the user's `.env` files or local data.

## Decisions (deviations from the story)

1. **One env file feeds both build args and runtime.** Compose interpolation
   needs the variables at build time (web `VITE_*` args), so the command is
   `docker compose --env-file .env.deploy -f docker-compose.prod.yml up -d --build`.
   The web build args reuse the API's names (`PUBLIC_API_URL`, `SUPABASE_URL`)
   plus one new `SUPABASE_ANON_KEY`, so nothing is set twice.
2. **Single origin.** `PUBLIC_API_URL`, `PUBLIC_WEB_URL` and `CORS_ORIGIN` are
   the same `https://<domain>`. MCP URLs become `https://<domain>/mcp/<slug>`.
3. **`DOMAIN` drives Caddy's site address.** A bare domain gets automatic
   HTTPS; `http://localhost` serves plain HTTP for local smoke tests. Host
   ports default to 80/443 and can be overridden (`HTTP_PORT`, `HTTPS_PORT`).
4. ~~`docker-compose.yml` gets `name: specagentify`~~ — **dropped during
   verification.** With a fixed name, `pnpm db:up` from a worktree took over
   the main project and recreated LocalStack with the worktree's relative
   `init-s3.sh` bind mount (in-memory S3 objects lost, mount dangling after
   the worktree is removed). The README says to run `db:up` from one checkout.
5. **Screenshots** are scripted with `puppeteer-core` driving the installed
   Chrome (installed in the scratchpad, never added to the repo), and
   compressed with `pngquant`. Mermaid blocks are parsed the same way with the
   `mermaid` package in that browser.

## Plan review (2026-12-21)

- MCP Streamable HTTP can answer with `text/event-stream`: no compression on
  API routes (fixed in Task 2).
- The proxy needs `DOMAIN` in its own environment, not only for compose
  interpolation (fixed in Task 2).
- `read_only` needs a writable `/tmp` for nginx (pid, temp files): `tmpfs`
  on every service, verified in the smoke run.
- The smoke run uses a scratch database because the dev database has no
  migration history; `migrate deploy` would refuse it.

## Cross-package map

| Layer    | Paths                                                                             | Responsibility               |
| -------- | --------------------------------------------------------------------------------- | ---------------------------- |
| deploy   | `apps/api/Dockerfile`, `docker-compose.prod.yml`, `infra/caddy/`, `infra/deploy/` | images, compose, proxy, env  |
| local    | `docker-compose.yml`, `.gitignore`                                                | project name, `.env.deploy`  |
| docs     | `README.md`, `docs/images/`                                                       | product + operator docs      |
| agents   | `.agents/STRUCTURE.md`, `.agents/repos/root/SETUP.md`                             | tree, deploy pointer         |
| security | `docs/security/threat-model.md`, `security-checklist.md`, `secrets.md`            | proxy entry point, TLS, hops |

## Task 1: `migrate` image target

**Files:** modify `apps/api/Dockerfile`.

- [x] Add `FROM builder AS migrate` before `worker`: `USER node`,
      `WORKDIR /app/packages/database`,
      `CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]`
      (no pnpm at runtime needed; the builder has the Prisma CLI). `api` stays
      the last (default) stage.
- [x] Builder files are root-owned and read-only to `node`: confirm
      `migrate deploy` needs no writes (run with `read_only: true` + `/tmp`
      tmpfs).

**Verify:** `docker build --target migrate -f apps/api/Dockerfile .`, and
`--target api`, `--target worker`, web image all build.

## Task 2: production compose, proxy and env example

**Files:** create `docker-compose.prod.yml`, `infra/caddy/Caddyfile`,
`infra/deploy/env.example`; modify `.gitignore`, `docker-compose.yml`.

- [x] `docker-compose.prod.yml` (`name: specagentify-prod`):
  - `migrate`: target `migrate`, `env_file: .env.deploy`, `restart: "no"`.
  - `api`, `worker`: targets `api` / `worker`, `env_file`, `TRUST_PROXY=1` on
    the API, `depends_on: migrate: service_completed_successfully`; worker
    `stop_grace_period: 15s`; image `HEALTHCHECK`s reused.
  - `web`: build args `VITE_PUBLIC_API_URL: ${PUBLIC_API_URL:?}`,
    `VITE_SUPABASE_URL: ${SUPABASE_URL:-}`,
    `VITE_SUPABASE_ANON_KEY: ${SUPABASE_ANON_KEY:-}`.
  - `proxy`: `caddy:2-alpine` pinned by digest, ports
    `${HTTP_PORT:-80}:80`, `${HTTPS_PORT:-443}:443`, `443/udp`, volumes
    `caddy_data`, `caddy_config`, `depends_on` api + web healthy.
  - All services: `read_only: true`, `tmpfs: [/tmp]`,
    `security_opt: [no-new-privileges:true]`, `restart: unless-stopped`
    (migrate excepted). No service but `proxy` publishes ports.
- [x] `infra/caddy/Caddyfile`: site `{$DOMAIN}` (passed to the proxy as
      `DOMAIN: ${DOMAIN:?}`);
      `handle @api` (`path /api/* /mcp/* /.well-known/oauth-protected-resource/*`)
      → `reverse_proxy api:3000` with **no** `encode` (MCP answers can be an
      event stream; compression would buffer it); `handle` everything else →
      `encode zstd gzip` + `reverse_proxy web:8080`. Caddy replaces any
      client-sent `X-Forwarded-For` with the real peer, which is what makes
      `TRUST_PROXY=1` safe.
      Matchers end in `/*`, so `/api-keys` stays with the SPA. Comment points
      at `apps/api/src/configure-app.ts` for the prefix exclusions. No
      `Server` header leak (`-Server` header).
- [x] `infra/deploy/env.example`: every production variable grouped like
      `apps/api/env.example` (Deploy, Public URLs, Database, Auth, Secrets,
      Jobs, Storage, Email, AI, Observability, Limits), one-line note each,
      `openssl rand -base64 32` for generated secrets, `NODE_ENV=production`.
- [x] `.gitignore`: add `.env.deploy`.
- [x] ~~`docker-compose.yml`: add `name: specagentify`~~ (dropped, see Decisions 4).

**Verify:** `docker compose --env-file infra/deploy/env.example -f docker-compose.prod.yml config`
fails on the missing required values, and passes with a filled smoke file.

## Task 3: smoke run of the stack

In the scratchpad, a `.env.smoke` with `NODE_ENV=development`, `DOMAIN=http://localhost`,
`HTTP_PORT=8088`, URLs `http://localhost:8088`, DB / RabbitMQ / S3 via
`host.docker.internal` on the local dev infra, a scratch database
`specagentify_smoke` (created and dropped by me; the dev DB is untouched).

- [x] `up -d --build`: `migrate` exits 0, then api / worker / web healthy.
- [x] Through the proxy: `/healthz` (web), `/api/health/live` and
      `/api/health/ready`, `/api-keys` returns the SPA's `index.html`,
      `/mcp/x` without a key → 401, `/.well-known/oauth-protected-resource/mcp/x` → API.
- [x] Production-mode check: run the API image with the example's required
      values filled with fakes and confirm env validation accepts it (boot
      gets past config).
- [x] Tear down with `down -v`, drop the scratch database, remove images I
      built only for the smoke run.

## Task 4: images

**Files:** create `docs/images/banner.svg`, `docs/images/screenshots/*.png`.

- [x] Banner: text wordmark + tagline "Turn any OpenAPI spec into a production
      MCP server", light/dark via `@media (prefers-color-scheme: dark)`,
      system font stack only.
- [x] Screenshots, 1440×900, light, < 300 KB each: dashboard, connect, import
      review, tool list, tool agent view, try it, activity, toolsets, policies,
      API keys. Seeded through the demo API with the dev servers
      (`api`, `worker`, `web-noauth` from `.claude/launch.json`; the API
      started with `OUTBOUND_ALLOW_PRIVATE=true` through a temporary launch
      entry, restored afterwards). Never the show-once key dialog; check each
      image for keys, emails and personal data. Delete the demo data after.

## Task 5: README

**Files:** rewrite `README.md`.

Always visible: banner, pitch, badges (CI, CodeQL, license, Node, pnpm); What
it is + architecture flowchart; Features table (Import & curate / Call /
Control & trust / Team / Quality) with a `<details>` of screenshots per group;
Quick start (prereqs, commands to a running app, try the demo API, connect
Claude Code with `sa_live_…`).

Collapsible: Local development (services, ports, RabbitMQ UI login, reset,
volumes, LocalStack bucket, env files, auth bypass vs Supabase, running
pieces alone, `prisma migrate dev`, troubleshooting); Testing & quality (CI
jobs table); Deployment (targets, managed services, commands, migrations,
health, TLS, scaling, upgrading, env table); Project structure (tree, one
`<details>` per area, package boundaries, API/worker model); Docs index;
Contributing; License.

Mermaid: architecture flowchart, agent tool-call sequence, import flow, local
dev topology.

## Task 6: agent and security docs

- [x] `.agents/STRUCTURE.md`: tree adds `docker-compose.prod.yml`,
      `infra/caddy/`, `infra/deploy/`, `docs/images/`; a short Deploy section.
- [x] `.agents/repos/root/SETUP.md`: deploy pointer, compose project name,
      image-scan note (Trivy against the built images before shipping).
- [x] `docs/security/threat-model.md`: entry point "reverse proxy (Caddy)";
      TLS termination at the proxy; `TRUST_PROXY=1` only valid when the API is
      reachable solely through the proxy (no published API port) — TM row for
      spoofed `X-Forwarded-For`.
- [x] `docs/security/security-checklist.md`: SEC-SUPPLY-08 → done
      (`read_only` in `docker-compose.prod.yml`); new row for proxy-only
      exposure + TLS; SEC-SUPPLY-04 stays planned with the manual Trivy
      command.
- [x] `docs/security/secrets.md`: `.env.deploy` handling.

## Verification

```bash
docker build --target api     -f apps/api/Dockerfile .
docker build --target worker  -f apps/api/Dockerfile .
docker build --target migrate -f apps/api/Dockerfile .
docker build --build-arg VITE_PUBLIC_API_URL=https://example.com -f apps/web/Dockerfile .
docker compose --env-file <smoke env> -f docker-compose.prod.yml config
# Task 3 smoke run
# README quick start in a temporary worktree (against a scratch database)
# Mermaid parse + link/image check script (scratchpad)
pnpm format:check
pnpm turbo run typecheck lint test build
```

Then `verification-before-completion` → `agent-quality-gate` (runs
`security-gate`) → PR.

## Verification results (2026-12-21)

- Production stack built and run in **production mode** (scratch database,
  placeholder Supabase / amqps values): `migrate` applied all migrations and
  exited 0; api, worker and web healthy; through the proxy `/healthz`,
  `/api/health/live|ready` 200, `/api-keys` and other SPA routes served
  `index.html`, `/mcp/x` without a key 401, the OAuth resource path reached the
  API; HSTS on, `Server` header removed, zstd on static files only; HTTP
  redirects to HTTPS; worker stops in < 1 s. Torn down with images and data.
- Production web builds refuse a non-https `VITE_PUBLIC_API_URL`, so the
  smoke run used `DOMAIN=localhost` (Caddy local CA) on `:8443`.
- README quick start run in a fresh worktree against a scratch database
  surfaced two existing bugs, both fixed here:
  - `turbo dev` didn't build workspace packages (`dist/` missing on a fresh
    clone, API never compiled) → `dev` / `dev:worker` depend on `^build`.
  - `ConfigService.get` returned the raw `''` for a blank `PUBLIC_API_URL=`
    from `env.example`, so "Try the demo API" failed with a 500 →
    `skipProcessEnv: true` + `config.module.spec.ts`.
    After both fixes: web, `/api` through the Vite proxy, demo import (4 tools),
    a `sa_test_` key and MCP `tools/list` all work.
- Screenshots exposed the tool list overflowing at 1440 px (summary column had
  no width cap, so `truncate` never applied) → `max-w-xl` + `title`.
- All five Mermaid blocks (README + threat model) parse and render; relative
  links and images resolve; README has no story ids, W/D codes, local paths
  or `.claude/plans` links.
- `pnpm format:check`; `pnpm turbo run typecheck lint test build` (19/19);
  API integration suite 32 suites / 475 tests.
