# specagentify

pnpm + Turborepo monorepo: **React/Vite** web, **NestJS** API, **Prisma/PostgreSQL**, shared **Zod** contracts, **Supabase** JWT auth (optional local auth bypass), **S3** storage via LocalStack/AWS.

## Quick start

```bash
pnpm install
pnpm db:up
cp packages/database/env.example packages/database/.env
cp apps/api/env.example apps/api/.env
cp apps/web/env.development.example apps/web/.env.development
pnpm --filter @specagentify/database db:generate
pnpm --filter @specagentify/database exec prisma migrate deploy
pnpm dev
```

- Web: http://localhost:5173
- API: http://localhost:3000/api/health

See [`.agents/repos/root/SETUP.md`](./.agents/repos/root/SETUP.md) for ports, env, and CI commands.

## Dependencies

What each package is for and where it is used: [`docs/dependencies.md`](./docs/dependencies.md).

## For AI agents

Start with [`AGENTS.md`](./AGENTS.md). Design: [`docs/agents/specs/2026-12-04-monorepo-foundation-design.md`](./docs/agents/specs/2026-12-04-monorepo-foundation-design.md).

## License

[MIT](./LICENSE)
