# API (`apps/api`) — Lessons

Backend-specific gotchas for NestJS and HTTP/API behavior. Append on each new fix.
Newest first.

**Lifecycle:** triage storage per [`.agents/MAINTENANCE.md`](../../MAINTENANCE.md);
promote rule-shaped content into `.agents/skills/api/`.

## 2026-12-21 — `ConfigService.get` read raw `process.env` for blank values

`@nestjs/config` falls back to `process.env` when a validated value is
`undefined`. `blankToUndefined` turned `PUBLIC_API_URL=` (as copied from
`env.example`) into `undefined`, so `get` returned the raw `''` and skipped the
`?? default`: "Try the demo API" failed with a 500 on every fresh setup.
`AppConfigModule` now sets `skipProcessEnv: true`; every key read through
`ConfigService` must be in `envSchema` (`config.module.spec.ts`).

## 2026-12-09 — CodeQL: never write user-chosen keys into plain objects

`js/remote-property-injection` (high) flags `obj[key] = …`,
`Object.defineProperty(obj, key, …)` and computed literal keys
(`{ [key]: … }`) whenever `key` can come from a request (spec keys, argument
names, paths). Guards like "skip `__proto__`" don't clear it. Build such
objects from a `Map` and return `Object.fromEntries(map)`, or rebuild with
`Object.fromEntries(entries.map(…))`; keep fixed keys in a literal list.

## 2026-12-09 — ESM-only dependencies break Jest (CommonJS)

Node 22 can `require()` an ESM package, so the app runs, but Jest's CommonJS
loader can't ("Unexpected token 'export'"). `amqp-connection-manager` 5.x
(via `promise-breaker` 7) and `@nestjs/schedule` 12.x (the Nest 12 line) are
ESM-only. Pin the CommonJS lines (4.x and 6.x) until the API moves to ESM;
check `"type"` / `exports` of a new dependency before adding it.

## 2026-12-09 — Raw SQL time comparisons: use `timezone('UTC', now())`

Prisma stores `DateTime` as UTC in `timestamp(3) without time zone`.
Comparing those columns with `now()` (a `timestamptz`) converts using the
session time zone, so results depend on the server setting. In `$queryRaw` /
`$executeRaw` compare with `timezone('UTC', now()) - <n>::int * interval '…'`.

## 2026-12-09 — amqp-connection-manager: always listen for channel `error`

`ChannelWrapper` is an EventEmitter; an `error` without a listener (e.g. a
setup interrupted by shutdown) crashes the process. `BrokerConnection`
attaches a logging listener to every channel it creates — create channels
only through it.

## 2026-12-08 — Prisma extensions on a Nest-injected client

Prisma 6 removed `$use` middleware; query hooks need `$extends`, which returns
a new client. `PrismaService` returns `this.$extends(...)` from its
constructor: the result is a proxy over the instance, so Nest still injects
`PrismaService`, lifecycle hooks still run, and interactive transactions go
through the extension. Gotcha: `instanceof PrismaService` is false on it —
don't rely on it.

## 2026-12-08 — Global guard order and AuthzGuard dependencies

`APP_GUARD` providers run in registration order, so `ThrottlerGuard`,
`SupabaseAuthGuard` and `AuthzGuard` are all registered in `AppModule`
(`WorkspacesModule` exports `WorkspaceResolver` for it). Registering a guard
inside a feature module makes its position depend on module init order.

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

## 2026-12-09 — Settle AMQP messages on the channel that delivered them

`ChannelWrapper.ack/nack` (amqp-connection-manager) forward to the CURRENT
channel. A job that started before a reconnect acked its old delivery tag on
the new channel → `PRECONDITION_FAILED: unknown delivery tag` → connection
torn down, everything in flight redelivered; in CI the extra reconnect at
shutdown left an open handle and Jest hung until the job timeout (main had
two such cancelled runs). `MessageConsumer` now remembers the raw channel per
delivery and drops the settle when it's gone (the broker already requeued
it). CI streams integration logs (`--log-order=stream`) so a hang shows which
suite stalled.
