# API (`apps/api`) — setup

Package: `@specagentify/api` — NestJS HTTP API, global prefix `/api`.

## Env

Copy `apps/api/env.example` → `apps/api/.env`. Required keys:

- `DATABASE_URL`, `DIRECT_URL`, `CORS_ORIGIN`
- `DISABLE_AUTH=true` for local dev without Supabase (forbidden when `NODE_ENV=production`)
- `SUPABASE_URL` when `DISABLE_AUTH` is false
- S3: `AWS_REGION`, `S3_BUCKET`, optional `S3_ENDPOINT` for LocalStack (`http://localhost:14566`)

## Scripts

```bash
pnpm --filter @specagentify/api dev
pnpm --filter @specagentify/api test
pnpm --filter @specagentify/api build
```

Skills: `nestjs-standards`, `prisma-postgres`. Learnings: [`.agents/repos/api/LESSONS.md`](./LESSONS.md).
