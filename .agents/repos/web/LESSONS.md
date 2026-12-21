# Web (`apps/web`) — Lessons

Frontend-specific gotchas for the React/Vite SPA. Append on each new fix. Newest
first.

**Lifecycle:** triage storage per [`.agents/MAINTENANCE.md`](../../MAINTENANCE.md);
promote rule-shaped content into `.agents/skills/web/`.

## 2026-12-08 — Vite 8 config files: ESM only, no `__dirname`

Vite 8 / Vitest 5 warn about configs the native config loader (a future
default) can't load. Use `import.meta.dirname` instead of `__dirname`, and give
a config in a non-`"type": "module"` package an `.mts` extension
(`packages/shared/vitest.config.mts`). Don't silence it with
`VITE_CONFIG_NATIVE_IGNORE_WARNING`.

## 2026-12-08 — cmdk's default filter is fuzzy

cmdk ranks by subsequence, so "pet" matched "Projects" and "Operations" above
the "Petstore API" project. The palette uses `paletteFilter` (word-prefix,
then substring). Don't prefix item values with a category word ("page …") —
it fuzzy-matches everything.

## 2026-12-08 — nginx `add_header` is not inherited

Any `add_header` in a `location` drops every server-level `add_header`. Security
headers (CSP etc.) live in `security-headers.conf` and are `include`d in each
location that sets its own headers.

## 2026-12-08 — jsdom gaps for Radix/cmdk/axe

`src/test/setup.ts` stubs `ResizeObserver`, `scrollIntoView`, pointer capture,
`matchMedia` and `HTMLCanvasElement.getContext` (axe colour checks). Without
them Radix menus/dialogs and cmdk throw or axe logs noise.

## 2026-12-09 — Dev proxy must match `/api/`, not `/api`

Vite proxy keys are prefix matches: `'/api'` also forwarded the SPA route
`/api-keys` to the backend on a full page load (404 JSON). The key is the
regex `'^/api/'`. Name new SPA routes freely, but keep the proxy anchored.

## 2026-12-17 — Never put `role="alert"` on a list

The role replaces the list's own, so screen readers (and axe) no longer see a
list. Wrap it: `<div role="alert"><ul>…</ul></div>`. Run axe while the error is
showing; a check of the clean form doesn't find this.
