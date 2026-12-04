# specagentify

Agent infrastructure and guidance for a planned **pnpm + Turborepo** product
(React/Vite web, NestJS API, shared packages, PostgreSQL via Prisma). The
application monorepo is **not scaffolded in this repository yet**; layout and
boundaries are documented in [`.agents/STRUCTURE.md`](./.agents/STRUCTURE.md).

## For AI agents

Start with [`AGENTS.md`](./AGENTS.md). Shared skills live under
[`.agents/skills/`](./.agents/skills/) (see
[`.agents/skills/README.md`](./.agents/skills/README.md)). Design and
implementation artifacts: [`docs/agents/`](./docs/agents/).

Learnings: `.agents/repos/**/LESSONS.md` —
see [`.agents/MAINTENANCE.md`](./.agents/MAINTENANCE.md).

Supported agents: **Cursor**, **Claude Code**, **Gemini CLI** (see
[`GEMINI.md`](./GEMINI.md), [`CLAUDE.md`](./CLAUDE.md)).

## License

This project is licensed under the [MIT License](./LICENSE).