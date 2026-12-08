# Web (`apps/web`) — setup

Package: `@specagentify/web` — React 19 + Vite SPA.

## Env

Copy `apps/web/env.development.example` → `apps/web/.env.development` for local dev without Supabase (`VITE_DISABLE_AUTH=true`). Production `vite build` intentionally rejects that flag if present in production env files.

When using real auth, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env.development` or `.env.production` as appropriate.

## Scripts

```bash
pnpm --filter @specagentify/web dev
pnpm --filter @specagentify/web test
pnpm --filter @specagentify/web build
```

Dev server: **5173** (`--port` to change). Proxy `/api` → `http://localhost:3000`.

## App structure (S02)

- **Router:** `createBrowserRouter` in `src/app.tsx` (a data router is required
  for `useBlocker`). Sections without a story yet render `ComingSoonPage`.
- **Session and workspace:** `WorkspaceProvider` loads `GET /auth/me` (user +
  workspaces), picks the active workspace (this browser's choice →
  server default → personal) and exposes `useWorkspace()` /
  `usePermission(permission)`.
- **API calls:** `apiFetch(path, { method, body, workspaceId })`. Pass
  `workspaceId` per call (never global state); query keys start with
  `['ws', workspaceId, …]` so switching workspace never shows stale data.
  Errors are `ApiClientError` (`code`, `status`, `requestId`, `fieldErrors`).
- **Forms:** react-hook-form + shared Zod schemas; map server errors with
  `applyServerFieldErrors(error, setError, { serverPath: 'formField' })`;
  guard unsaved edits with `useUnsavedChangesGuard(isDirty)`; on
  `VERSION_CONFLICT` show `VersionConflictDialog` (merge prompt).

## Design system — use these, don't re-invent them

| Component         | Use for                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `PageHeader`      | Title, description and actions of every page                                             |
| `EmptyState`      | What it is + the primary action (first run, no results)                                  |
| `ErrorState`      | Failed queries; picks the next step from the error `code` (`describeError`)              |
| `DataTable`       | Lists: semantic table, skeleton rows, empty slot, footer ("Load more")                   |
| `ConfirmDialog`   | Irreversible actions; `confirmText` for type-to-confirm                                  |
| `showUndoToast`   | Reversible actions (soft delete): 10 s Undo instead of a dialog                          |
| `CopyButton`      | Copy to clipboard with announcement                                                      |
| `Can`             | Wrap a control needing a permission: disabled + tooltip explaining who can, never hidden |
| `components/ui/*` | shadcn-style primitives (Radix): dialog, dropdown, tooltip, switch, command              |

Theme: `ThemeProvider` (light/dark/system); `public/theme-init.js` applies it
before paint (external file because the CSP forbids inline scripts).

## Tests

Vitest + Testing Library + `vitest-axe`. `renderWithProviders(ui, { role })`
(`src/test/render.tsx`) mounts under a memory data router, React Query and a
fixed workspace; `mockApi({ 'GET /projects': () => ({ body }) })` stubs fetch
and records headers. Add `expect(await axe(container)).toHaveNoViolations()`
for new shell-level components.

## Content Security Policy

`apps/web/security-headers.conf` (included in every nginx location):
`script-src 'self'`, no inline scripts, `frame-ancestors 'none'`,
`connect-src 'self' https://*.supabase.co wss://*.supabase.co` — edit for a
custom Supabase domain. Never add inline `<script>` to `index.html`.

Skills: `react-standards`, `vite-spa`. Learnings: [`.agents/repos/web/LESSONS.md`](./LESSONS.md).
