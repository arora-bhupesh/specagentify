---
name: typescript-standards
description: >-
  TypeScript conventions for specagentify: strict mode, import type, avoiding
  careless any, shared package imports. Use when editing any .ts or .tsx under
  apps/ or packages/.
---

# TypeScript standards

Project-specific type-safety rules for the monorepo. For language basics, see
[TypeScript handbook](https://www.typescriptlang.org/docs/handbook/).

## When to use

**MUST** apply when creating or modifying any `.ts` or `.tsx` file under
`apps/` or `packages/`.

## Scope

- `apps/**/*.{ts,tsx}`
- `packages/**/*.{ts,tsx}`

Excludes build output (`dist/`, `build/`) and generated Prisma client paths.

## Strict mode

- Prefer `strict: true` in every package `tsconfig`.
- Do not disable strict checks locally without a tracked reason in
  `LESSONS.md` or a skill reference.

## Types and `any`

- Avoid `any`. Use `unknown` and narrow, or proper generics.
- Use `import type` for type-only imports.
- Prefer explicit return types on exported functions and public class methods.

## Equality and nullability

- Use `===` / `!==`.
- Prefer optional chaining and nullish coalescing where they clarify intent.
- Do not use non-null assertion (`!`) unless the invariant is documented in
  code or a nearby comment.

## Shared packages

- Import shared contracts from workspace packages (e.g. `@specagentify/shared`
  once named in `package.json`)—not by deep relative paths into another app.
- Types consumed by both web and API belong in `packages/shared/`, not
  duplicated in `apps/web` and `apps/api`.

## Naming (lightweight)

- Booleans: `is…`, `has…`, `should…` prefixes where it helps call sites.
- Async functions: names should reflect async work (`fetch…`, `load…`, `create…`).
- Avoid abbreviations that are not domain-standard in this repo.

## Discriminated unions

- Prefer tagged unions for result/error states instead of optional fields on a
  single object when branches are mutually exclusive.

## Generated code

- Do not hand-edit generated Prisma client or other codegen output.
- Regenerate via the package script after schema changes.

## When unsure

- Match the nearest existing module in the same app or package.
- If a pattern repeats three times, promote it via `record-learning` into this
  skill or `references/`.
