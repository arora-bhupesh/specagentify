# API (`apps/api`) — Lessons

Backend-specific gotchas for NestJS and HTTP/API behavior. Append on each new fix.
Newest first.

**Lifecycle:** triage storage per [`.agents/MAINTENANCE.md`](../../MAINTENANCE.md);
promote rule-shaped content into `.agents/skills/api/`.

## 2026-12-08 — Request context: AsyncLocalStorage in an interceptor, not middleware

Express body-parser resumes the request in a stream callback, which can drop an
AsyncLocalStorage scope opened in plain middleware. `RequestContextInterceptor`
opens the scope around `next.handle().subscribe()` instead (after guards and
body parsing), so `RequestContext.get()` works in services and `AuditService`.

## 2026-12-08 — Env errors must not throw at import time

`ConfigModule.forRoot({ validate })` validates while `app.module` is being
required. `main.ts` imports `AppModule` lazily inside `bootstrap()` so an
invalid production config exits 1 with the full list of problems instead of a
raw stack at require time.
