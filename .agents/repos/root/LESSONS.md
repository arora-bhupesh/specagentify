# Root / monorepo — Lessons

Repo-specific gotchas for Turborepo, workspace config, CI, and cross-app concerns.
Append on each new fix. Newest first.

**Lifecycle:** triage storage per [`.agents/MAINTENANCE.md`](../../MAINTENANCE.md);
promote rule-shaped content into skills under `.agents/skills/`.

## 2026-12-04 — Docker Compose host ports

Local machines often already bind Postgres (`5432`) and LocalStack (`4566`). The repo
defaults to **Postgres `55432`** and **LocalStack `14566`** on the host; update
`docker-compose.yml` and env `DATABASE_URL` / `S3_ENDPOINT` together if you change them.
