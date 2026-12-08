# AI Agents Instructions — specagentify

This repository holds **agent infrastructure** and guidance for **specagentify**,
a planned **pnpm + Turborepo** product (React/Vite web, NestJS API, shared
packages, PostgreSQL via Prisma). Application code under `apps/` and
`packages/` is **not in the repo yet** unless those directories exist—see
[`.agents/STRUCTURE.md`](.agents/STRUCTURE.md) for the target layout.

Instructions are shared across **Cursor**, **Claude Code**, and **Gemini CLI**.

Delivery workflows are vendored under [`.agents/skills/`](.agents/skills/).
External plugins (e.g. Superpowers) are **optional**.

## Always-load context (every task)

Paths are from the **repository root**.

1. `AGENTS.md` (this file)
2. [`.agents/STRUCTURE.md`](.agents/STRUCTURE.md) — planned layout and boundaries
3. [`.agents/skills/README.md`](.agents/skills/README.md) — skill catalog (names only; open `SKILL.md` on demand)

For **new features or multi-step implementation**, also load:

4. [`.agents/skills/using-agent-skills/SKILL.md`](.agents/skills/using-agent-skills/SKILL.md)

Do **not** bulk-read every file under `.agents/skills/**`.

## Start here by task

| Task                            | Open first                                                                                                      | Area notes                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| New product behavior            | `brainstorming` → `writing-plans` → `executing-plans`                                                           | [`docs/agents/`](docs/agents/)                     |
| Implement from approved plan    | `executing-plans`                                                                                               | Plan under `docs/agents/plans/`                    |
| Bug or test failure             | `systematic-debugging`                                                                                          | [`repos/<area>/LESSONS.md`](.agents/repos/)        |
| Edit `apps/web/**`              | `react-standards`, `vite-spa`                                                                                   | [`.agents/repos/web/`](.agents/repos/web/)         |
| Edit `apps/api/**`              | `nestjs-standards`                                                                                              | [`.agents/repos/api/`](.agents/repos/api/)         |
| Edit `packages/**` or DB        | `prisma-postgres`, `typescript-standards`                                                                       | [`.agents/repos/shared/`](.agents/repos/shared/)   |
| Workspace / turbo / root config | `turborepo-monorepo`                                                                                            | [`.agents/repos/root/`](.agents/repos/root/)       |
| Any TypeScript                  | `typescript-standards`, `coding-standards`, `ponytail`                                                          | —                                                  |
| Claim done / open PR            | `verification-before-completion` → `agent-quality-gate` (runs `security-gate`) → `finishing-development-branch` | [`docs/security/`](docs/security/)                 |
| Capture a lesson                | `record-learning`                                                                                               | [`.agents/MAINTENANCE.md`](.agents/MAINTENANCE.md) |
| Maintain `.agents/` or skills   | [`.agents/MAINTENANCE.md`](.agents/MAINTENANCE.md), [`.agents/SKILL-CREATION.md`](.agents/SKILL-CREATION.md)    | —                                                  |

### Cross-package tasks (when monorepo exists)

When a change spans `packages/shared` plus `apps/web` or `apps/api`, load stack
skills for each area and [`.agents/repos/shared/LESSONS.md`](.agents/repos/shared/LESSONS.md).
Keep API contracts and shared types in sync.

## Standard feature workflow

1. **`brainstorming`** — design → `docs/agents/specs/`, user approval
2. **`writing-plans`** — plan → `docs/agents/plans/`, user approval
3. **`executing-plans`** — implement; load stack skills for paths you touch
4. **`verification-before-completion`** + **`agent-quality-gate`**
5. **`finishing-development-branch`** — when user wants merge/PR

On bugs during execution: **`systematic-debugging`** before further fixes.

Artifact guide: [`docs/agents/README.md`](docs/agents/README.md).

## Dev commands

| Command                                                           | Purpose                                                                                                  |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `pnpm install`                                                    | Install workspace dependencies                                                                           |
| `pnpm db:up` / `pnpm db:down`                                     | Local Postgres + LocalStack (see [`.agents/repos/root/SETUP.md`](.agents/repos/root/SETUP.md) for ports) |
| `pnpm dev`                                                        | Run web + API via Turbo                                                                                  |
| `pnpm format` / `pnpm format:check`                               | Prettier write / check (run after lint when finishing edits)                                             |
| `pnpm turbo run typecheck lint test build`                        | Full CI-equivalent check                                                                                 |
| `pnpm --filter @specagentify/database db:generate`                | Prisma client                                                                                            |
| `pnpm --filter @specagentify/database exec prisma migrate deploy` | Apply migrations                                                                                         |

Copy `env.example` files under `packages/database`, `apps/api`, and `apps/web` to `.env` before dev.

## GitHub CLI (`gh`)

This repo uses a project-local git credential store (`.git/.git-credentials`). When running `gh` commands (PRs, checks, reviews), pass `GH_TOKEN` from `git credential fill` so `gh` authenticates as the repo's account without changing the global `gh` login (never print or log the token):

```bash
GH_TOKEN="$(printf 'protocol=https\nhost=github.com\n' | git credential fill | awk -F= '/^password=/{print $2}')" gh <command>
```

## Handoff

Before claiming work is complete:

1. [`.agents/skills/verification-before-completion/SKILL.md`](.agents/skills/verification-before-completion/SKILL.md)
2. [`.agents/skills/agent-quality-gate/SKILL.md`](.agents/skills/agent-quality-gate/SKILL.md)
3. [`.agents/skills/security-gate/SKILL.md`](.agents/skills/security-gate/SKILL.md) (run by the quality gate)

## Maintaining agents infra

When editing `.agents/`, this file, or any skill or `LESSONS.md`, read
[`.agents/MAINTENANCE.md`](.agents/MAINTENANCE.md) and
[`.agents/SKILL-CREATION.md`](.agents/SKILL-CREATION.md) as needed.

Workflow adaptations credit Superpowers (MIT): see
[`.agents/THIRD-PARTY-NOTICES.md`](.agents/THIRD-PARTY-NOTICES.md).
