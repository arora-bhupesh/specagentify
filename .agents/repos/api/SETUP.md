# API (`apps/api`) — setup

**Status:** `apps/api` is **not in the repository yet**. Use this checklist when
the NestJS app is scaffolded.

## Planned package

`@specagentify/api` — NestJS HTTP API, global prefix `/api`.

## When the directory exists

- Env: `DATABASE_URL`, `PORT`, `CORS_ORIGIN` (document in `.env.example`).
- Run alongside web for end-to-end dev.
- Use `PrismaModule` from workspace `packages/database`.

See skills: `nestjs-standards`, `prisma-postgres`. Learnings:
[`.agents/repos/api/LESSONS.md`](./LESSONS.md).