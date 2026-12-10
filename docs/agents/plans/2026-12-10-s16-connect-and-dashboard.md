# S16: Connect page, onboarding, demo API and dashboard

Story: `.claude/plans/stories/s16-connect-and-dashboard.md` (local). Depends on
S10 (keys), S11 (MCP), S12 (activity stats). Branch
`feat/s16-connect-and-dashboard`.

## Goal

A new user goes from sign-up to "my agent called my API" in minutes, using
the demo API if they have none, and copies a working config for their AI
client. A returning user lands on a dashboard that shows what agents are
doing and what needs attention.

## Decisions and deviations

1. **One dashboard endpoint.** `GET /api/dashboard` returns
   `{ onboarding, attention }` instead of a separate `GET /api/onboarding`:
   the dashboard is the only consumer, and one round trip keeps the page
   simple. Both parts are cheap `exists`/`count` queries scoped to the
   workspace.
2. **Demo upstream lives under the API prefix**: `/api/demo-upstream/*`, not
   `/demo-upstream/*`, so no proxy (Vite, nginx) or prefix-exclusion changes
   are needed.
3. **No chart library.** Calls/day is a small hand-written SVG bar chart
   (stacked ok/error per day), accessible via a visually hidden table. Recharts
   would add ~10 transitive packages for one chart.
4. **No full key on screen after the creation dialog closes.** Config blocks
   always render a placeholder (`<YOUR_API_KEY>`); when a key was just created
   on this page, its secret stays in component memory only and the copy
   buttons put the real key in the clipboard ("Copy with your new key").
   This satisfies both the scope line ("placeholder unless just created") and
   the acceptance criterion ("no full key rendered").
5. **VS Code config never contains the key**: it uses a password
   `promptString` input. Claude Desktop has no remote-server JSON config, so
   it uses the `mcp-remote` bridge, pinned (`mcp-remote@0.16.7`), with the key
   passed through an env var in the config.
6. **Build-time check without breaking local builds.** `vite.config.ts`
   fails a production build when `VITE_PUBLIC_API_URL` is set but invalid
   (not absolute http(s), or has a query/hash), and warns when it is unset.
   The web Dockerfile requires the build arg (the real production build path).
   At runtime a missing URL shows a "not configured" notice on the Connect
   page. Nothing guesses from `window.location`. Dev default:
   `http://localhost:3000`.
7. **API public URL.** `PUBLIC_API_URL` (API) **already exists** in
   `config/env.ts` with its rules (https + required in production, no
   query/hash/credentials) and `resolvePublicApiUrl(env)` (dev default
   `http://localhost:${PORT}`), covered by `env.spec.ts`. Reuse it; no env
   changes beyond `env.example` docs. Used by the MCP self-test and the demo
   environment's base URL. Both need the API to reach its own public URL
   (hairpin/egress allowed in the deployment).
8. **"Auth configured" is derived** as: an active upstream auth profile exists,
   **or** any tool call has succeeded (which proves auth works or isn't needed).
   The spec's security schemes aren't stored, so "no auth needed" can't be
   known otherwise, and the story forbids a new table.
   8a. **Completion is sticky.** Steps 4 and 6 read `ToolInvocation`, which
   activity retention deletes (default 30 days), so a finished account would
   see the checklist again. New nullable column
   `Workspace.onboardingCompletedAt` (migration, no new table): set with
   `updateMany({ where: { id, onboardingCompletedAt: null } })` the first time
   all steps are done; once set the service returns `complete: true` with all
   steps done and skips the step queries.
9. **Deferred, named in the PR:**
   - Playwright E2E harness. Journeys 2–3 need S13/S14/S20; it gets its own
     story with the compose-based CI job.
   - "Add as connector" OAuth instructions (S19).
   - Pending enrichment proposals (S15) and OAuth errors (S08/S19) in
     "Needs attention".

## API

### Config

`apps/api/src/config/env.ts`: no change (`PUBLIC_API_URL` and
`resolvePublicApiUrl` exist, see decision 7).

- `apps/api/env.example`: documented.

### Dashboard: `apps/api/src/dashboard/`

`dashboard.controller.ts`: `GET /dashboard`, `workspace:read`.

`dashboard.service.ts`:

- **Onboarding:** six steps in order, each a workspace-scoped `findFirst`
  with `select: { id: true }`:
  1. `project`: a live project.
  2. `environment`: an environment of a live project.
  3. `tools`: a tool of a live project.
  4. `auth`: an active auth profile on a live project, or an `ok: true`
     invocation.
  5. `apiKey`: a key with `revokedAt` null and `expiresAt` null or in the
     future.
  6. `mcpCall`: an `ok: true` invocation with `caller = MCP`.
- `ApiKey` is **not** in `TENANT_MODELS`, so the tenant guard won't catch a
  missing filter: every `apiKey` query here carries `workspaceId` explicitly
  (covered by the int test's two-workspace case).
- `project` is the most recently created live project (`{slug, name}`), or
  null. Step links use it.
- `complete` is true when every step is done, or when
  `Workspace.onboardingCompletedAt` is set (decision 8a; the service sets it).
- **Attention:**
  - `failedOperations`: count of `FAILED` operations finished in the last
    7 days.
  - `reviewRequiredTools`: count of tools with `reviewRequired` in live
    projects (this is the story's "critical lint findings": the flag is set by
    a critical lint finding).
  - `expiringKeys`: live keys expiring within 14 days. Scoped to all keys
    with `apikeys:manage`, own keys with `apikeys:manage:own`, otherwise
    `null`.

Shared `packages/shared/src/dashboard/dashboard.schema.ts`:

- `onboardingStepIds`
- `dashboardSchema` (`steps: {id, done}[]`, `complete`, `project`,
  `attention`)

### MCP connection test

`POST /api/projects/:slug/mcp/test`:

- **Access:** `workspace:read`, throttled to 10/min.
- **Body:** `{ apiKey }` (`z.string().min(1).max(256)`, strict). The key is
  in the body only, and the body is never logged. A unit test checks the
  logger config.

`apps/api/src/mcp/mcp-self-test.service.ts`:

1. **Project:** `ProjectAccessService.requireProject(context, slug)` → 404 as
   usual.
2. **Pre-check:** `ApiKeyAuthService.authenticate('Bearer ' + key, null)`.
   Rejections map to readable results through an exhaustive
   `Record<ApiKeyFailure, …>` (a new reason then fails typecheck):
   - `KEY_INVALID`: missing, malformed, wrong mode, unknown, pepper version,
     wrong secret.
   - `KEY_REVOKED`
   - `KEY_EXPIRED`
   - `KEY_UNUSABLE`: the creator lost access, or the key has no live
     projects.
3. **Workspace and project:** a key from another workspace, or one not
   scoped to this project → `KEY_NOT_FOR_PROJECT`. The message is the same in
   both cases, so it doesn't reveal other workspaces.
4. **Capability:** no `mcp:tools:list` → `MISSING_CAPABILITY`.
5. **Round trip:** SDK `Client` + `StreamableHTTPClientTransport` to
   `${resolvePublicApiUrl(env)}/mcp/${encodeURIComponent(project.slug)}` (the
   stored slug, not the raw param), with header `Authorization: Bearer …`,
   `redirect: 'error'` (the key is never replayed to a redirect target) and a
   10 s `AbortSignal` timeout.
   - Calls `initialize`, then `listTools`, paging up to 10 pages.
   - Returns `{ ok: true, toolCount, serverName, protocolVersion,
durationMs }`.
   - A network error or timeout → `UNREACHABLE`, with a hint naming
     `PUBLIC_API_URL`.
   - Any other MCP error → `PROTOCOL_ERROR` with the curated message.
   - The client is always closed.
6. **Response:** test outcomes are returned as `200` with
   `{ ok: false, code, message }`; only bad input is `4xx`.

The target URL comes from config only, never from the request, so there is
no SSRF surface. The self-test's own MCP calls count against the key's rate
limits, as real calls do (3+ requests: initialize, initialized, list; the
SDK's optional GET stream gets our 405 and is ignored). They arrive from the
API's own egress IP, which only meets the generous `/mcp` per-IP ceiling.

Known side effect (accepted): the pre-check's `authenticate` records
`lastUsedAt` (IP null) on the key, so "last used" in the key list also
reflects tests.

Lives in its own `McpSelfTestController` (`@Controller('projects/:slug/mcp')`,
under `/api`): `McpController` carries class-level API-key auth.

Shared `packages/shared/src/mcp/mcp-test.schema.ts`: request schema plus a
result discriminated union.

### Demo upstream: `apps/api/src/demo/`

`demo-spec.ts`: a bundled OpenAPI 3.1 "Demo bookshop" spec as a TS object.

- Operations:
  - `GET /books` (`q`, `limit`)
  - `GET /books/{bookId}`
  - `POST /orders` (`{ bookId, quantity 1–10, note? ≤ 200 }`)
  - `GET /orders/{orderId}`
- Good summaries and descriptions, so it lints cleanly.
- `servers[0].url` = `${PUBLIC_API_URL}/api/demo-upstream`, built at call
  time.
- Books are public-domain titles.

`demo-store.ts`: books fixture (read-only) plus **stateless** orders.

- No order `Map`. An in-memory store is per API instance (with replicas,
  `GET /orders/{id}` would 404 at random) and a public 500-entry cap lets one
  anonymous client evict every tenant's orders in under two minutes.
- `POST /orders` returns an id that encodes the order:
  `ord_` + base64url(JSON `{ b: bookId, q: quantity, t: createdAt }`), ≤ 128
  chars. `GET /orders/{id}` decodes it and Zod-validates the result
  (malformed → 404). Nothing to cap, reset or share; "resets daily" holds
  trivially (no stored state).
- `note` is echoed only in the `POST` response, never stored or encoded.
- No mutable stock: `inStock` is fixture data.

`demo-upstream.controller.ts`:

- Mounted at `@Controller('demo-upstream')` with `@Public()` and
  `@Throttle({ default: { limit: 300, ttl: 60_000 } })`.
- Routes: the four operations. (Nit: `GET openapi.json` is cut; the demo
  project imports the bundled object, and an import-by-URL of a local API is
  refused by the private-address rules anyway.)
- Zod-validated query and body.
- 404s use plain JSON `{ error }`, like a real third-party API.
- **Rate-limit interaction:** tool calls reach the demo upstream from the
  API's own egress IP, so for engine traffic the 300/min is one bucket shared
  by every tenant's demo calls (external callers get their own). Accepted as
  the demo's global cap; a 429 surfaces as the engine's normal
  upstream-error result. Stated in the threat model.

`POST /api/onboarding/demo-project` (`projects:write`; the service also
requires `import:run`) creates or reuses the demo project:

0. **Permissions first.** Check `import:run` (via `contextCan`) before
   creating anything, so a role without it never leaves an orphan project.
1. **Refuse unreachable hosts.** `baseUrl = ${resolvePublicApiUrl(env)}/api/demo-upstream`.
   When `OUTBOUND_ALLOW_PRIVATE` is false, refuse with `400 DEMO_UNAVAILABLE`
   (hint: "set OUTBOUND_ALLOW_PRIVATE=true for local development") if the
   host is `localhost`/`*.localhost`, a non-public IP literal, **or a name
   whose DNS answers include any address `defaultAddressPolicy(false)`
   rejects** (`dns.lookup(host, { all: true })`, same rule SafeHttpClient
   applies at connect time; lookup failure → `DEMO_UNAVAILABLE`). Otherwise a
   split-horizon name passes the check and every tool call then fails with
   `BLOCKED_DESTINATION`.
2. **Reuse.** The demo project is identified by its marker, not its slug: the
   newest live project in the workspace with an environment whose `baseUrl`
   equals `baseUrl`. (A slug lookup would adopt a user's own `demo-store`
   project and import the demo spec into it.)
   - It is re-imported only if it has no tools and no active import
     operation, which recovers a half-finished first attempt.
   - Otherwise it is returned with `created: false`.
   - If `PUBLIC_API_URL` later changes, a new demo project is created
     (accepted).
3. **Create.** Otherwise `ProjectsService.create({ name: 'Demo bookshop',
environment: { name: 'demo', baseUrl } })` **without an explicit slug**:
   the auto slug (`demo-bookshop`, then `-2`…`-5`) avoids `CONFLICT` when a
   user project or a trashed project (7-day window) holds the name.
   `LIMIT_REACHED` passes through.
   - Then `ImportsService.preview(context, slug, { kind: 'paste', text })`
     and `commit(context, slug, previewId, {})`.
   - Returns `{ project: {slug, name}, operationId, created }`.
   - Double submit: the web button is disabled while pending; a rare second
     demo project is harmless.
   - Tools appear only once the worker runs the import job (SETUP notes it).

`DEMO_UNAVAILABLE` (400) already exists in shared `api-error.ts`.

### Wiring

- `DashboardModule`, `DemoModule`, and the self-test in `McpModule`.
- `ProjectsModule` today exports only `ProjectAccessService` and
  `ImportsModule` exports nothing: add `ProjectsService` / `ImportsService`
  to their `exports` for `DemoModule`. `McpModule` imports `ProjectsModule`
  (for `ProjectAccessService`).
- `app.module.ts`.
- Route inventory: 7 new routes (`GET /dashboard`,
  `POST /projects/:slug/mcp/test`, `POST /onboarding/demo-project`, and the
  four public demo-upstream routes).
- Tenant-isolation registry: the harness requires a case for **every**
  `@RequirePermission` route, so add all three: `GET /dashboard`
  (`fromOwnWorkspace: false`), `POST /onboarding/demo-project`
  (`fromOwnWorkspace: false`), and `POST /projects/:slug/mcp/test` with the
  project fixture and a dummy `apiKey` body.
- Migration: `Workspace.onboardingCompletedAt DateTime?` (decision 8a).

## Web

### Config

`config/env.ts`:

- `VITE_PUBLIC_API_URL`: optional URL (http/https, no query or hash,
  trailing slash stripped).
- `publicApiUrl()` returns it, or `http://localhost:3000` in dev, or `null`.
  Validated with its own `safeParse` (invalid → `null` + console warning),
  not inside `envSchema.parse`, so a bad value can't crash the whole app at
  load; the build check is the hard gate.

Also:

- `vite-env.d.ts`
- `env.example`
- `env.development.example`
- `vite.config.ts` check (decision 6)
- `Dockerfile` `ARG` + required check

### Navigation

- `nav-items.ts`: Dashboard (`/`, first) and Connect (`/connect`).
- `app.tsx`:
  - the index route renders `DashboardPage` (no longer a redirect to
    `/projects`);
  - `connect`;
  - project tab `projects/:slug/connect`.
- Project layout gets a "Connect" tab.
- The project overview's stale "Spec import arrives in the next release"
  empty state is replaced by a "Connect an agent" card (MCP URL + link to the
  Connect tab) and links to Tools and Import.

### Connect: `features/connect/`

`client-configs.ts` holds pure generators:
`(input: { name, url, key: string | null }) => { id, label, language, text, hint }`.

- **Claude Code:**
  `claude mcp add --transport http <name> <url> --header "Authorization: Bearer <key>"`.
- **Claude Desktop:** `claude_desktop_config.json` with
  `npx -y mcp-remote@<pinned> <url> --header "Authorization:${AUTH_HEADER}"`
  and `env.AUTH_HEADER`. The `mcp-remote` docs' no-space form avoids
  Windows arg splitting. **Pin a version verified on npm** (`npm view
mcp-remote version`; releases are `0.1.x`, so `0.18.1` looks wrong) and
  **≥ 0.1.16** (CVE-2025-6514, command injection via a malicious auth
  endpoint). One constant, used by the generator and the snapshot.
- **Cursor:** `.cursor/mcp.json` `{ url, headers }`. The file is often
  committed: the hint says so, and the header uses Cursor's
  `${env:SPECAGENTIFY_API_KEY}` interpolation; "Copy with your new key" is
  offered for the env-var line, not the file. Same idea for Claude Code: the
  hint notes the command lands in shell history.
- **VS Code:** `.vscode/mcp.json` with `inputs` + `${input:…}`.
- **curl:** an `initialize` POST with both Accept types.

Each one:

- shell-quotes values in shell snippets (Claude Code, curl) and uses
  `JSON.stringify` for JSON configs;
- uses `<YOUR_API_KEY>` when the key is null;
- is covered by Vitest inline snapshots, with and without a key.

`connect-page.tsx` (`ConnectPage` for `/connect?project=`, and
`ProjectConnectPage`):

- **Project:** a select of live projects; fixed on the project tab.
- **MCP URL:** shown with a copy button. When `publicApiUrl()` is null, a
  "not configured" notice is shown instead.
- **Key:**
  - With `apikeys:manage:own`: a "Create a key for this project" button opens
    `ApiKeyDialog` preselected with the project (new optional
    `initialProjectIds` prop; it only seeds `useState`, so the dialog is
    mounted while open / keyed by project id).
  - After `ShowKeyDialog`'s Done, the secret is kept in page state as
    `{ projectId, name, secret }`, and dropped when the project changes or the
    page unmounts.
  - Otherwise a note: "Use a key you already have".
- **Client tabs:** a new `components/ui/tabs.tsx`, a small accessible tablist
  with arrow-key navigation. Each tab shows the rendered placeholder text
  plus copy buttons.
- **Test connection:**
  - When a key was just created: a "Test with your new key" button that sends
    the in-memory secret directly. The secret is **never** put in an input:
    React mirrors a controlled `value` into the DOM attribute, which would
    break "no full key rendered".
  - Otherwise: an empty password input for a key the user already has, plus
    "Test connection".
  - The result: tool count / protocol / duration, or the error message with
    a fix link (key page, project settings). A `toolCount` of 0 shows a hint
    (no call capability, or no enabled tools).

`ShowKeyDialog`'s curl uses `publicApiUrl()` instead of
`window.location.origin`; when it is `null` the curl block is hidden.

### Dashboard: `features/dashboard/`

`dashboard-page.tsx`:

- `PageHeader` "Dashboard".
- **Onboarding checklist card** (`onboarding-checklist.tsx`), until
  `complete`:
  - Steps as an ordered list. Done steps are checked; the first undone step
    is active (`aria-current="step"`) with its action link.
  - Step 1's actions: "Create a project" (to `/projects`, which opens the
    create dialog via `?new=1`; new handling in the projects page) and "Try
    the demo API" (`POST` demo-project, disabled while pending, then navigate
    to the project's tools; shows a toast with the import progress link;
    `DEMO_UNAVAILABLE` shows its hint).
  - Step 4 (auth) offers two actions: "Add credentials" and "No auth needed?
    Try a tool" (to the project's tools). A successful console call completes
    it, so demo users aren't sent to a credentials page they don't need.
- **"Needs attention"** (`attention-list.tsx`): failed operations →
  `/operations?status=FAILED`, tools needing review → `/projects`, expiring
  keys → `/api-keys`. Hidden when all are zero.
- **Stats:**
  - Cards from `/activity/stats?range=7d`: calls, error rate, p95.
  - `calls-chart.tsx`: an SVG stacked bar per day, with an sr-only table.
  - Top tools list, linking to the filtered activity view.
- **Recent errors:** `/activity?status=error&limit=5`, linking to the
  activity detail (`/activity?call=<id>`).
- Every card has its own skeleton, empty state ("No calls in the last
  7 days", with a link to Connect) and `ErrorState`.

`api.ts`: `useDashboard`, `useActivityStats`, `useRecentErrors` and
`useCreateDemoProject`.

Load `dataviz` guidance before building the chart.

## Tests

- **API unit:**
  - `demo-store` (order id encode/decode round trip, tampered/oversized ids
    rejected, validation)
  - self-test reason mapping
  - private-host detection for the demo (incl. DNS answers)
  - (env `PUBLIC_API_URL` rules are already covered by `env.spec.ts`)
- **API integration:**
  - `dashboard.int-spec.ts`: a new workspace has all steps false and
    `project` null; steps flip as data is added (manual tool, key,
    `ToolInvocation` row for MCP); once complete, deleting the invocations
    (retention) keeps `complete: true`; attention counts; another
    workspace's keys/rows never count; a viewer gets `expiringKeys: null`.
  - `connect.int-spec.ts`:
    - the app listens on a free port with `PUBLIC_API_URL` pointing at it;
    - a valid key returns ok and `toolCount`;
    - revoked, expired, garbage, other-project, other-workspace and
      no-list-capability keys each give their code;
    - the response never echoes the key.
  - `demo.int-spec.ts`:
    - public upstream routes and validation; an order id round-trips through
      `GET /orders/{id}`; a tampered id is a 404;
    - demo project creation (memory storage) creates the project,
      environment and a queued operation;
    - a second call reuses it;
    - an existing user project with slug `demo-bookshop` (and a trashed one)
      is left untouched and the demo gets a suffixed slug;
    - `DEMO_UNAVAILABLE`: unit-test the reachability function (localhost,
      private literal, name resolving privately via an injected lookup);
      the env is read once per app, so the file sets
      `OUTBOUND_ALLOW_PRIVATE=true` before importing the app for the
      creation cases, and the 400 path needs a second app instance or stays
      unit-level.
  - Route inventory and tenant isolation.
- **Web (Vitest + axe):**
  - `client-configs.test.ts` snapshots.
  - `connect.test.tsx`:
    - no full key is in the DOM after the dialog closes
      (`document.body.innerHTML` does not contain the secret, attributes
      included);
    - "Test with your new key" sends the secret without rendering it;
    - copy puts the key in the clipboard;
    - the test result renders;
    - the not-configured notice;
    - axe.
  - `dashboard.test.tsx`:
    - a brand-new account shows step 1 active;
    - a complete account shows stats only;
    - empty and error states;
    - the demo button;
    - axe.
  - Shell nav test updated.

## Docs

- **`.agents/repos/root/SETUP.md`:**
  - `PUBLIC_API_URL` and `VITE_PUBLIC_API_URL` (they must name the same
    API; the API must be able to reach its own public URL);
  - the demo needs `OUTBOUND_ALLOW_PRIVATE=true` locally, and the worker
    running for its tools to appear;
  - connecting Claude Code.
- **`.agents/STRUCTURE.md`:** `dashboard/`, `demo/`, `features/connect`,
  `features/dashboard`.
- **Threat model:**
  - New entry points: the public demo upstream (rate limited, stateless,
    public data only; engine traffic shares one per-IP bucket) and the
    self-test (key in body, fixed target, no redirects followed).
  - TM rows.
- **Security checklist** and `docs/dependencies.md` (no new deps).
- Story boxes ticked in the local story file.

## Verification

```bash
pnpm turbo run typecheck lint test build
pnpm --filter @specagentify/api test:integration
pnpm format:check
```

Manual check (browser preview, `web-noauth`):

- the dashboard checklist on a fresh workspace;
- the demo project;
- Try it against the demo upstream;
- creating a key on Connect;
- Test connection;
- copying the Claude Code command.

`claude mcp add` itself stays a manual check for the user.

## Rev 2 — review changes

- Onboarding completion made sticky (`Workspace.onboardingCompletedAt`): activity retention would otherwise re-open the checklist (decision 8a).
- Test connection never puts the new secret in an input (React mirrors `value` into the DOM); "Test with your new key" button instead; DOM test checks `innerHTML`.
- `PUBLIC_API_URL`/`resolvePublicApiUrl` and `DEMO_UNAVAILABLE` already exist: reuse, don't re-add.
- Demo project found by environment `baseUrl` marker, created without an explicit slug, `import:run` checked before creating (no slug hijack, no trash `CONFLICT`, no orphan).
- Demo reachability check also resolves DNS and applies the SafeHttpClient address rule.
- Demo orders made stateless (id encodes the order): works across replicas, nothing public to evict; Map/cap/daily reset cut; `openapi.json` route cut.
- Demo upstream rate limit documented as one shared bucket for engine traffic.
- Wiring: `ProjectsService`/`ImportsService` exports, `McpModule` imports `ProjectsModule`, separate self-test controller, 7 routes, isolation cases for all three permissioned routes, migration.
- Self-test: exhaustive failure map (adds `WRONG_MODE`, `PEPPER_VERSION`), stored slug, `redirect: 'error'`, `lastUsedAt` side effect noted.
- `ApiKey` is outside the tenant guard: explicit `workspaceId` on dashboard key queries, cross-workspace int test.
- Step 4 offers "Try a tool" for APIs without auth (the demo).
- `mcp-remote` pin must be a real version ≥ 0.1.16 (CVE-2025-6514); Cursor uses `${env:…}`; history/commit hints.
- Web: `VITE_PUBLIC_API_URL` safe-parsed separately; ShowKeyDialog hides curl when unset; `?new=1` and `initialProjectIds` seeding noted.
