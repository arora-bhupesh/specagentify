# Shared packages (`packages/**`) — Lessons

Gotchas for shared types, Zod schemas, and package boundaries. Append on each
new fix. Newest first.

**Lifecycle:** triage storage per [`.agents/MAINTENANCE.md`](../../MAINTENANCE.md);
promote rule-shaped content into `.agents/skills/` or `packages`-scoped
`references/`.

## 2026-12-08 — tool-engine: dereferenced specs are cyclic, and hashes must ignore property order

A dereferenced OpenAPI document is an object graph with real cycles, so
`JSON.stringify` on raw input throws. `packages/tool-engine` walks schemas with
an ancestor stack (`schema/clone.ts`), never hashes raw input, and builds every
output fresh. The determinism test also showed that `contentHash` changed when
a spec only reordered properties (`argMap` and `required` follow declaration
order); `generate.ts` sorts both before hashing so re-imports don't report
unchanged operations as changed.

## 2026-12-08 — Escapes for invisible characters can be rewritten into raw characters

When writing code or tests that mention zero-width, bidi or tag characters,
the editor may turn `​` escapes into the literal invisible characters
(which `no-irregular-whitespace` flags and which look like a hidden-Unicode
attack in review). After writing such code, scan with
`grep -rnP '[\x{200B}-\x{200F}\x{202A}-\x{202E}\x{2060}-\x{2064}\x{2066}-\x{2069}\x{FEFF}]' src test`
and build the pattern with `new RegExp('[\\u200B-…]')` instead of a regex
literal.

## 2026-12-10 — `prisma migrate diff` drops hand-written constraints

Constraints Prisma can't model (S10's `ApiKeyProject` FK with
`ON DELETE SET NULL ("environmentId")`) live only in raw SQL. The next
`migrate diff --from-schema-datasource` emits a `DROP CONSTRAINT` for them.
Always read the generated SQL and delete those lines before `migrate deploy`.

## 2026-12-10 — `.partial()` of a schema with defaults resets fields

`updateProjectSchema.settings` was `projectSettingsSchema.partial()`. In Zod 4
a partial field that has `.default()` still gets its default, so a PATCH of
one setting (the timeout) silently reset every other one (`logPayloads`).
For PATCH bodies, build the partial from the rules **without** defaults
(`projectSettingsPatchSchema`) and test that only the sent keys come back.
