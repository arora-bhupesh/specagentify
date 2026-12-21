<p align="center">
  <img src="docs/images/banner.svg" alt="SpecAgentify: turn any OpenAPI spec into a production MCP server" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/arora-bhupesh/specagentify/actions/workflows/ci.yml"><img src="https://github.com/arora-bhupesh/specagentify/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="https://github.com/arora-bhupesh/specagentify/actions/workflows/codeql.yml"><img src="https://github.com/arora-bhupesh/specagentify/actions/workflows/codeql.yml/badge.svg?branch=main" alt="CodeQL" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522-339933" alt="Node 22 or later" />
  <img src="https://img.shields.io/badge/pnpm-8-F69220" alt="pnpm 8" />
</p>

**SpecAgentify turns your API's OpenAPI spec into tools that AI agents can call
safely, through a hosted MCP server.**

## What it is

You import an OpenAPI 3.x or Swagger 2.0 spec, review the tools it generates and
connect an agent (Claude Code, Claude Desktop, Cursor, VS Code or any MCP
client) with an API key or an OAuth sign-in. Every call goes through your
credentials, policies and hooks, and lands in an activity log you can filter
and export. Teams get roles, MFA, an audit log and alerts; AI suggestions and
evaluations help make the tools easier for agents to use correctly.

```mermaid
flowchart LR
  user["Browser"] --> proxy["Proxy (TLS)"]
  agent["MCP client<br/>(Claude, Cursor, ...)"] --> proxy
  proxy -->|"/*"| web["Web app<br/>(React SPA)"]
  proxy -->|"/api/*, /mcp/*"| api["API<br/>(NestJS)"]
  api --> pg[("PostgreSQL")]
  api -->|"outbox rows"| pg
  worker["Worker<br/>(jobs, scheduler)"] --> pg
  worker <--> mq[["RabbitMQ"]]
  api --> s3[("S3<br/>specs")]
  worker --> s3
  api -->|"verify sign-in"| supa["Supabase Auth"]
  api -->|"tool calls"| upstream["Your APIs"]
  worker -->|"imports, AI jobs"| llm["LLM provider<br/>(optional)"]
```

## Features

| Area                | What you get                                                                                                                                                                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Import & curate** | Import from a file, URL or paste, with a preview of new, changed and removed tools before anything changes. Edit names, descriptions and schemas, add manual tools, see a quality score and exactly what agents receive.                            |
| **Call**            | A per-project MCP server (Streamable HTTP) at `/mcp/<project>`, toolsets with their own endpoints, a "Try it" console, upstream credentials (header, API key, bearer, basic, OAuth 2 client credentials and sign-in), and a demo API to start with. |
| **Control & trust** | Agent API keys that are hashed, scoped, expiring and revocable; OAuth 2.1 sign-in for MCP clients; guidance and enforced policies; request, response and error hooks; outbound calls that refuse private addresses; secrets encrypted at rest.      |
| **Team**            | Workspaces with Owner, Admin, Editor and Viewer roles, invites, MFA enforcement, an audit log, in-app and email alerts, and a dashboard of calls, errors and latency.                                                                               |
| **Quality**         | An activity log with redaction, retention and CSV/JSON export; AI suggestions for tool definitions; evaluations that score how well a model picks your tools; an operations page for background jobs.                                               |

<details>
<summary><strong>Import & curate</strong>: screenshots</summary>

Review an import before it changes anything:

![Import review with one new tool and four unchanged](docs/images/screenshots/import-review.png)

Browse and toggle tools:

![Tool list of the demo bookshop](docs/images/screenshots/tools.png)

See exactly what agents receive, with the quality score and the policies that apply:

![Tool overview showing the MCP definition agents receive](docs/images/screenshots/agent-view.png)

</details>

<details>
<summary><strong>Call</strong>: screenshots</summary>

Connect a client: endpoint, key and ready-made configs:

![Connect page with the MCP endpoint and client configs](docs/images/screenshots/connect.png)

Run a tool with the project's credentials and see the exact request:

![Try it console showing a successful call](docs/images/screenshots/try-it.png)

Give an agent only part of a project:

![Toolset builder showing what the agent sees](docs/images/screenshots/toolsets.png)

</details>

<details>
<summary><strong>Control & trust</strong>: screenshots</summary>

Guidance for agents and enforced guardrails:

![Policies page with a guidance policy and an enforced guardrail](docs/images/screenshots/policies.png)

Keys show only a public prefix after creation:

![API keys list](docs/images/screenshots/api-keys.png)

</details>

<details>
<summary><strong>Team & quality</strong>: screenshots</summary>

What your agents are doing, and what needs you:

![Dashboard with calls, error rate and latency](docs/images/screenshots/dashboard.png)

Every tool call, who made it and why it failed:

![Activity log](docs/images/screenshots/activity.png)

</details>

## Quick start

You need **Node.js 22+**, **Docker** and **pnpm 8** (`corepack enable` installs
the version pinned in `package.json`).

```bash
corepack enable
pnpm install
pnpm db:up
cp packages/database/env.example packages/database/.env
cp apps/api/env.example apps/api/.env
cp apps/web/env.development.example apps/web/.env.development
pnpm --filter @specagentify/database db:generate
pnpm --filter @specagentify/database exec prisma migrate deploy
pnpm dev
```

- Web app: <http://localhost:5173> (sign-in is off locally: you are the dev user)
- API: <http://localhost:3000/api/health/live>
- MCP: `http://localhost:3000/mcp/<project-slug>`

**Try the demo API.** The demo bookshop is served by the API itself, on a local
address that outbound calls refuse by default. Set
`OUTBOUND_ALLOW_PRIVATE=true` in `apps/api/.env`, restart `pnpm dev`, then
click **Try the demo API** on the dashboard. Its tools appear a few seconds
later (the import runs in the worker).

**Connect Claude Code.** Create a key on **API keys** (it is shown once), then:

```bash
claude mcp add --transport http demo-bookshop http://localhost:3000/mcp/demo-bookshop \
  --header "Authorization: Bearer sa_test_..."
```

The project's **Connect** page has the same command, and configs for Claude
Desktop, Cursor, VS Code and curl, with your key filled in.

<details>
<summary><strong>Local development with Docker Compose</strong></summary>

`docker-compose.yml` runs the infrastructure; the apps run on your machine with
`pnpm dev`.

| Service    | What it is for                                      | Host port                                              |
| ---------- | --------------------------------------------------- | ------------------------------------------------------ |
| PostgreSQL | All app data                                        | `55432`                                                |
| RabbitMQ   | Background jobs (imports, AI jobs, notifications)   | `55672` (AMQP), `15672` ([UI](http://localhost:15672)) |
| LocalStack | S3 for uploaded specs (bucket `specagentify-local`) | `14566`                                                |

The RabbitMQ UI login is `specagentify` / `specagentify`.

```bash
pnpm db:up            # start (docker compose up -d)
pnpm db:down          # stop, keep data
docker compose down -v  # stop and delete all local data
```

Data lives in the named volumes `postgres_data`, `rabbitmq_data` and
`localstack_data`. The ports are fixed, so run `pnpm db:up` from one checkout
only: a second clone or worktree would clash, or (with the same folder name)
take over the containers. LocalStack creates the bucket
(with CORS for `http://localhost:5173`) from `infra/localstack/init-s3.sh` when
it starts.

**Env files.** Each app has an `env.example`; copy them as in the quick start.
The ones you are most likely to change:

| File                        | Variable                                      | Why                                                    |
| --------------------------- | --------------------------------------------- | ------------------------------------------------------ |
| `apps/api/.env`             | `OUTBOUND_ALLOW_PRIVATE`                      | Allow tool calls to local APIs (refused in production) |
| `apps/api/.env`             | `DISABLE_AUTH`                                | `true` locally: every request runs as the dev user     |
| `apps/api/.env`             | `SUPABASE_URL`                                | Real sign-in (with `DISABLE_AUTH=false`)               |
| `apps/api/.env`             | `LLM_API_KEY`                                 | Turns on AI suggestions and evaluations                |
| `apps/web/.env.development` | `VITE_DISABLE_AUTH`                           | Must match the API's `DISABLE_AUTH`                    |
| `apps/web/.env.development` | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Real sign-in in the web app                            |
| `packages/database/.env`    | `DATABASE_URL`, `DIRECT_URL`                  | Prisma CLI commands                                    |

**Real sign-in.** Set `DISABLE_AUTH=false` and `SUPABASE_URL` in the API, and
`VITE_DISABLE_AUTH=false` plus the Supabase URL and anon key in the web app.
Tokens are verified with the project's JWKS.

**Running pieces alone.**

```bash
pnpm --filter @specagentify/api dev          # API on :3000
pnpm --filter @specagentify/api dev:worker   # worker, health on :3002
pnpm --filter @specagentify/web dev          # web on :5173
```

**Changing the schema.** Edit `packages/database/prisma/schema.prisma`, then:

```bash
pnpm --filter @specagentify/database db:migrate   # prisma migrate dev
```

**Troubleshooting.**

- _Port already in use_: change the host side of the port in
  `docker-compose.yml`, and the matching URL in the env files.
- _Prisma can't find its engine or OpenSSL_: run `db:generate` again after
  switching Node versions or platforms.
- _Uploads fail with a missing bucket_: LocalStack lost its init; run
  `docker compose restart localstack`.
- _The demo import fails with "outbound blocked"_: set
  `OUTBOUND_ALLOW_PRIVATE=true` in `apps/api/.env` and restart.

```mermaid
flowchart LR
  subgraph host["Your machine (pnpm dev)"]
    web["Vite :5173"] -->|"/api/*"| api["API :3000"]
    worker["Worker :3002"]
  end
  subgraph compose["docker compose (pnpm db:up)"]
    pg[("Postgres :55432")]
    mq[["RabbitMQ :55672 / UI :15672"]]
    s3[("LocalStack S3 :14566")]
  end
  api --> pg
  api --> s3
  worker --> pg
  worker --> mq
  worker --> s3
```

</details>

<details>
<summary><strong>Testing & quality</strong></summary>

```bash
pnpm test                                    # unit tests (all packages)
pnpm test:integration                        # API against real Postgres + RabbitMQ; needs pnpm db:up
pnpm format:check                            # Prettier
pnpm turbo run typecheck lint test build     # the CI gate
```

| CI job                                         | What it checks                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| `ci.yml` → Typecheck, lint, test, build, audit | Prettier, types, ESLint, unit tests, builds, `pnpm audit --prod --audit-level high` |
| `ci.yml` → API integration tests               | The API's integration suite against Postgres and RabbitMQ services                  |
| `codeql.yml`                                   | CodeQL (`security-extended`) for TypeScript and workflow files; also weekly         |

Actions and images are pinned by commit SHA or digest. GitHub secret scanning
with push protection is on for the repository.

</details>

<details>
<summary><strong>Deployment</strong></summary>

`docker-compose.prod.yml` runs the app tier on one host behind
[Caddy](https://caddyserver.com), which gets a TLS certificate automatically.
The database, broker, storage and sign-in are managed services.

| Image target | Built from            | Runs                                                      |
| ------------ | --------------------- | --------------------------------------------------------- |
| `migrate`    | `apps/api/Dockerfile` | `prisma migrate deploy`, then exits                       |
| `api`        | `apps/api/Dockerfile` | HTTP API and MCP server on `:3000` (default target)       |
| `worker`     | `apps/api/Dockerfile` | Job consumers, outbox relay, scheduler; health on `:3002` |
| web          | `apps/web/Dockerfile` | The SPA on unprivileged nginx, `:8080`                    |

**You need:** a host with Docker and ports 80/443 open, a DNS name pointing at
it, PostgreSQL 16, RabbitMQ with TLS (`amqps://`), an S3 bucket, and a Supabase
project with asymmetric JWT signing keys.

```bash
cp infra/deploy/env.example .env.deploy   # fill it in; it is gitignored
docker compose --env-file .env.deploy -f docker-compose.prod.yml up -d --build
```

- **Migrations** run in the one-shot `migrate` service on every `up`; the API
  and worker start only after it succeeds.
- **Routing**: one origin. The proxy sends `/api/*`, `/mcp/*` and
  `/.well-known/oauth-protected-resource/*` to the API and everything else to
  the web app. `PUBLIC_API_URL`, `PUBLIC_WEB_URL` and `CORS_ORIGIN` are all
  `https://<DOMAIN>`.
- **Health**: `/healthz` (web), `/api/health/live` and `/api/health/ready`
  (API, includes the database). Each image has a Docker `HEALTHCHECK`.
- **TLS**: set `DOMAIN` to a bare name and Caddy gets and renews a Let's
  Encrypt certificate; certificates persist in the `caddy_data` volume.
- **Hardening**: every container runs with a read-only root filesystem and
  `no-new-privileges`, as a non-root user (except the proxy); only the proxy
  publishes ports. The API trusts exactly one proxy hop for client IPs.
- **Scaling**: this file runs one of each. The API is stateless, so it can
  run as several replicas behind a load balancer. Several workers can share
  the queues; the scheduler takes a database lock, so maintenance runs once.
  Workers get 15 s to finish running jobs on stop.
- **Upgrading**: `git pull`, then the same `up -d --build`. Migrations apply
  first; keep a database backup before upgrades.
- **Image scanning**: scan what you ship, e.g.
  `trivy image specagentify-prod-api`.

<details>
<summary>Production environment variables</summary>

All of them, with notes, are in
[`infra/deploy/env.example`](infra/deploy/env.example). Production refuses to
start without the required ones.

| Variable                                         | Required | Notes                                            |
| ------------------------------------------------ | -------- | ------------------------------------------------ |
| `DOMAIN`                                         | yes      | Caddy site address                               |
| `PUBLIC_API_URL`, `PUBLIC_WEB_URL`               | yes      | `https://<DOMAIN>`                               |
| `CORS_ORIGIN`                                    | yes      | `https://<DOMAIN>`                               |
| `DATABASE_URL`, `DIRECT_URL`                     | yes      | PostgreSQL (pooled / direct)                     |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`              | yes      | Sign-in; the anon key is built into the web app  |
| `SECRETS_ENCRYPTION_KEYS`                        | yes      | JSON map of key id → `openssl rand -base64 32`   |
| `API_KEY_PEPPER`                                 | yes      | `openssl rand -base64 32`; never change in place |
| `RABBITMQ_URL`                                   | yes      | Must be `amqps://`                               |
| `AWS_REGION`, `S3_BUCKET`                        | yes      | Keys optional with an instance role              |
| `EMAIL_PROVIDER`, `RESEND_API_KEY`, `EMAIL_FROM` | no       | Invite emails (`none` by default)                |
| `LLM_API_KEY`, `LLM_PROVIDER`, `LLM_MODEL`       | no       | AI suggestions and evaluations; off when unset   |
| `MCP_OAUTH_ENABLED`                              | no       | OAuth 2.1 sign-in for MCP clients                |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                    | no       | OpenTelemetry traces (OTLP/HTTP)                 |

</details>

</details>

<details>
<summary><strong>How an agent's tool call flows</strong></summary>

```mermaid
sequenceDiagram
  autonumber
  participant C as MCP client
  participant M as API: /mcp/{project}
  participant P as Policies & hooks
  participant X as Executor
  participant U as Your API
  participant L as Activity log
  C->>M: tools/call (Bearer key or OAuth token)
  M->>M: Check key or token, project and scope, rate limits
  M->>P: Enforced policies (e.g. read-only)
  P-->>M: Allowed
  M->>P: Request hooks
  M->>X: Build request with the project's credentials
  X->>U: HTTPS call (private addresses refused)
  U-->>X: Response
  X->>P: Response or error hooks
  X->>L: Record call (redacted)
  M-->>C: Tool result
```

Imports run in the background:

```mermaid
flowchart LR
  spec["Spec<br/>(file, URL, paste)"] --> preview["Preview<br/>new / changed / removed"]
  preview -->|"you confirm"| job["Import job<br/>(worker)"]
  job --> tools["Tools<br/>(quality scored)"]
  tools --> mcp["MCP server"]
```

</details>

<details>
<summary><strong>Project structure</strong></summary>

```text
specagentify/
├── apps/
│   ├── api/                 # NestJS: HTTP API (main.ts) and worker (main.worker.ts)
│   └── web/                 # React + Vite SPA
├── packages/
│   ├── database/            # Prisma schema, migrations, client
│   ├── shared/              # Zod contracts and types used by web and API
│   └── tool-engine/         # OpenAPI → MCP tool definitions (pure, no I/O)
├── infra/
│   ├── caddy/               # Caddyfile for the production proxy
│   ├── deploy/              # production env example
│   └── localstack/          # local S3 bucket init
├── docs/                    # security docs, dependency notes, design specs
├── docker-compose.yml       # local Postgres, RabbitMQ, LocalStack
├── docker-compose.prod.yml  # production app tier + proxy
└── .agents/                 # instructions and skills for AI coding agents
```

<details>
<summary><code>apps/api/src</code></summary>

| Module                   | What it does                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `activity`               | Tool-call log: redaction, retention, filters, export                                  |
| `api-keys`               | Agent API keys: hashing, scopes, expiry, revocation                                   |
| `audit`                  | Audit events and the audit log                                                        |
| `auth`, `authz`          | Supabase token verification, roles and permissions                                    |
| `common`                 | Errors, validation, logging, idempotency, encryption, outbound HTTP safety, redaction |
| `config`                 | Env validation (production rules)                                                     |
| `dashboard`              | Call volume, errors and latency                                                       |
| `demo`                   | The demo bookshop API and "Try the demo API"                                          |
| `enrichment`             | AI suggestions for tool definitions; LLM client and token budget                      |
| `evals`                  | Evaluation suites, runs and comparisons                                               |
| `execution`              | Calls upstream APIs with credentials, hooks and limits                                |
| `health`                 | Liveness and readiness                                                                |
| `hooks`                  | Request, response and error transforms                                                |
| `imports`                | Spec parsing, preview and import jobs                                                 |
| `jobs`, `messaging`      | Outbox, RabbitMQ, job runner, scheduler, operations                                   |
| `mcp`, `mcp-grants`      | MCP server and OAuth grants for MCP clients                                           |
| `members`                | Invites, roles, MFA enforcement                                                       |
| `notifications`          | In-app and email alerts                                                               |
| `observability`          | OpenTelemetry                                                                         |
| `policies`               | Guidance and enforced guardrails                                                      |
| `projects`, `workspaces` | Tenancy: workspaces, projects, environments, settings                                 |
| `storage`                | S3 access                                                                             |
| `tools`, `toolsets`      | Tool management and toolsets                                                          |
| `upstream-auth`          | Encrypted upstream credentials and OAuth 2 connections                                |

</details>

<details>
<summary><code>apps/web/src/features</code></summary>

One folder per area of the app: `activity`, `api-keys`, `auth`, `connect`,
`connected-apps`, `dashboard`, `enrichment`, `evals`, `hooks`, `import`,
`members`, `notifications`, `operations`, `policies`, `projects`, `shell`
(layout, navigation, command palette), `tools`, `toolsets`, `upstream-auth`
and `workspaces`. Shared UI lives in `src/components`.

</details>

<details>
<summary><code>packages/*</code>, <code>docs/</code>, <code>infra/</code>, <code>.agents/</code></summary>

- `packages/shared`: request and response schemas (Zod), error codes,
  permissions. Both the web app and the API import it.
- `packages/database`: the Prisma schema and migrations.
- `packages/tool-engine`: turns a dereferenced OpenAPI document into MCP tool
  definitions, names and quality scores. No network, clock or database.
- `docs/security`: threat model, security checklist, secrets handling.
- `docs/agents`: design specs and implementation plans.
- `infra`: proxy config, production env example, LocalStack init.
- `.agents`: instructions, skills and lessons for AI coding agents
  (start at [`AGENTS.md`](AGENTS.md)).

</details>

**Boundaries.** The web app talks to the API over HTTP only and imports only
`packages/shared`. The API uses `shared`, `database` and `tool-engine`.
`tool-engine` is pure.

**Two processes, one codebase.** The API never connects to RabbitMQ: it writes
jobs as outbox rows in the same transaction as the change that caused them.
The worker publishes those rows, runs the jobs, and runs scheduled
maintenance under a database lock. Both are built from `apps/api`.

</details>

## Docs

- [Threat model](docs/security/threat-model.md),
  [security checklist](docs/security/security-checklist.md),
  [secrets](docs/security/secrets.md)
- [Dependencies and why each is used](docs/dependencies.md)
- [Design specs](docs/agents/specs/) and [plans](docs/agents/plans/)
- [`AGENTS.md`](AGENTS.md): how AI coding agents work in this repo

## Contributing

Changes start from a short design, then a plan, then the implementation; each
pull request passes the CI gate above and a security review of what it
changes. The workflow and conventions are in [`AGENTS.md`](AGENTS.md) and
[`.agents/`](.agents/).

## License

[MIT](LICENSE)
