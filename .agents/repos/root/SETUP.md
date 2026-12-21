# Root — setup

## Prerequisites

- Node.js 22+
- pnpm 8 (`corepack enable`)
- Docker (Postgres + LocalStack)

## Install

```bash
pnpm install
```

## Environment

Copy examples (gitignored `.env` files):

```bash
cp packages/database/env.example packages/database/.env
cp apps/api/env.example apps/api/.env
cp apps/web/env.development.example apps/web/.env.development
```

Default local auth bypass: `DISABLE_AUTH=true` in `apps/api/.env` and `VITE_DISABLE_AUTH=true` in `apps/web/.env.development` (dev server only). Set Supabase vars when testing real auth.

## Local infrastructure

```bash
pnpm db:up    # docker compose up -d
pnpm db:down  # docker compose down
```

Run `pnpm db:up` from the main checkout only. In a git worktree it starts a
second project on the same ports, or, when the folder name matches, recreates
LocalStack with that worktree's `init-s3.sh` bind mount (S3 objects are in
memory and are lost; the mount breaks once the worktree is deleted).

Default host ports (override in `docker-compose.yml` if busy):

| Service       | Host port |
| ------------- | --------- |
| Postgres      | `55432`   |
| LocalStack S3 | `14566`   |
| RabbitMQ AMQP | `55672`   |
| RabbitMQ UI   | `15672`   |

RabbitMQ management UI: <http://localhost:15672> (`specagentify` / `specagentify`).

## Database

```bash
pnpm --filter @specagentify/database db:generate
pnpm --filter @specagentify/database exec prisma migrate deploy
```

## Dev

```bash
pnpm dev
```

- Web: http://localhost:5173 (Vite proxies `/api` → API)
- API: http://localhost:3000/api
- MCP: http://localhost:3000/mcp/<project-slug>

### Connecting an agent locally

The Connect page (`/connect`) builds MCP URLs from `VITE_PUBLIC_API_URL`
(web) and the API calls itself at `PUBLIC_API_URL`; both default to
`http://localhost:3000` in dev. Production builds must set both (https).

The **demo API** ("Try the demo API" on the dashboard) imports the API's own
`/api/demo-upstream` bookshop. Locally that address is private, so set
`OUTBOUND_ALLOW_PRIVATE=true` in `apps/api/.env` and restart, and keep the
worker running (`pnpm dev` starts it): the import is a queued job.

```bash
claude mcp add --transport http demo-bookshop http://localhost:3000/mcp/demo-bookshop \
  --header 'Authorization: Bearer <YOUR_API_KEY>'
```

## Quality

Lint first, then format before you hand off or open a PR:

```bash
pnpm turbo run lint --filter=<package-you-touched>
pnpm format          # or format:check in CI
pnpm turbo run typecheck test build
```

Full monorepo gate (matches CI):

```bash
pnpm format:check
pnpm turbo run typecheck lint test build
pnpm test:integration   # needs `pnpm db:up`
```

## CI (`.github/workflows/`)

| Workflow / job           | What it enforces                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `ci.yml` → `verify`      | format, typecheck, lint, unit tests, build, `pnpm audit --prod --audit-level high` |
| `ci.yml` → `integration` | API integration tests against a Postgres service                                   |
| `codeql.yml`             | CodeQL (`security-extended`) for TypeScript and workflow files; weekly too         |
| GitHub repo settings     | secret scanning + push protection (blocks pushes that contain secrets)             |

All actions and images are pinned by commit SHA / digest; workflows default to
`permissions: contents: read`. Pins are bumped by hand; no update bot is
configured. Intentional fake
secrets in tests carry an inline `gitleaks:allow` comment for local gitleaks runs.

Container image scanning (Trivy) and SBOMs are not part of PR CI: no workflow
ships the images yet. Until a release workflow does, scan the images you are
about to deploy by hand (`trivy image specagentify-prod-api`, and the `worker`,
`migrate` and `web` images).

## Deploy

Production runs with `docker-compose.prod.yml` behind Caddy; see README →
Deployment and [`STRUCTURE.md`](../../STRUCTURE.md#deployment-s22).

```bash
cp infra/deploy/env.example .env.deploy   # gitignored; fill in
docker compose --env-file .env.deploy -f docker-compose.prod.yml up -d --build
```

Smoke-test locally with `DOMAIN=localhost`, `HTTPS_PORT=8443` and
`https://localhost:8443` as the public URLs (Caddy's local certificate; use
`curl -k`). Production builds of the web app refuse non-https
`VITE_PUBLIC_API_URL`, and production env validation needs `amqps://`, so a
local run points `RABBITMQ_URL` at `amqps://` and the worker logs broker
errors while the API stays healthy. Use a scratch database: `migrate deploy`
refuses a database created without migration history.

Dependency overrides in the root `package.json` (`pnpm.overrides`) pin patched
transitive versions flagged by `pnpm audit`; remove an entry once the parent
package ships the fix.

## Design reference

[`docs/agents/specs/2026-12-04-monorepo-foundation-design.md`](../../../docs/agents/specs/2026-12-04-monorepo-foundation-design.md)
