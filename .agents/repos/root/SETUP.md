# Root — setup

## This repository today

The repo is **agent-infrastructure first**: `AGENTS.md`, `.agents/`, and
`docs/agents/`. There is no root `package.json` or Turborepo workspace until the
product monorepo is scaffolded.

For agents: read [`AGENTS.md`](../../../AGENTS.md) and work from
[`docs/agents/`](../../../docs/agents/) when planning features.

## When the monorepo is added

Document here:

- Prerequisites (Node, pnpm, Docker if used)
- `pnpm install` and env file copies
- `pnpm dev`, `pnpm build`, `pnpm lint`, `pnpm test`
- Database (`db:up`, migrations) if applicable
- Default local URLs for web and API

Until then, stack skills (`turborepo-monorepo`, `vite-spa`, etc.) describe
**planned** conventions in [`.agents/STRUCTURE.md`](../../STRUCTURE.md).