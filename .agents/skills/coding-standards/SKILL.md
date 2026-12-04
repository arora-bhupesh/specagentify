---
name: coding-standards
description: >-
  General coding discipline for specagentify: minimal diffs, match conventions,
  lint, Prettier, meaningful tests. Use for any production code change under apps/
  or packages/.
---

# Coding standards

How to change this codebase—not generic style guides for every language feature.

## When to use

**MUST** apply when editing production code under `apps/` or `packages/`.

## Scope

- `apps/**` (excluding pure config-only one-liners when unrelated)
- `packages/**`

## Minimize scope

- Solve the requested problem with the smallest correct diff.
- Do not refactor, rename, or reformat unrelated code in the same change.
- Do not add features, flags, or abstractions the task did not need.

## Match existing conventions

- Read neighboring files before writing new modules.
- Reuse existing utilities, hooks, services, and patterns.
- Match naming, folder layout, and error-handling style of the area you edit.

## Comments

- Prefer self-explanatory code.
- Comment non-obvious business rules, security constraints, or external API
  quirks—not what the code obviously does.

## Lint and format (before handoff)

1. Run **ESLint** for each workspace package you modified:
   `pnpm turbo run lint --filter=<pkg>`.
2. Run **Prettier** on the repo (or ensure CI would pass):
   `pnpm format:check`; if it fails, `pnpm format` and re-run lint only if needed.

Prettier config: root [`.prettierrc`](../../../.prettierrc). Do not hand-edit
unrelated files for style only—formatting changes should be limited to files you
touched unless the user asked for a repo-wide format.

## Tests

- Add tests when they protect real behavior the change could break.
- Skip tests that only assert mocks or restate implementation details.
- Run the test command for the package you touched before handoff (see
  `agent-quality-gate`).

## Dependencies

- Do not add npm dependencies without need; prefer workspace packages for shared
  code.
- Keep `apps/web` free of server-only dependencies (Nest, Prisma client for
  server, etc.).

## Security

- Never commit secrets, `.env` with real values, or credentials.
- Validate and sanitize at trust boundaries (API inputs, external webhooks).

## Errors

- Fail clearly at boundaries; avoid silent catches.
- User-facing errors: safe messages; log details server-side.

## Pull requests and commits

- Follow user/repo git rules: commit only when asked; do not skip hooks unless
  explicitly requested.
