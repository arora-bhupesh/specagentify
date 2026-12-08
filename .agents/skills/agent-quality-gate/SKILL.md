---
name: agent-quality-gate
description: >-
  Pre-handoff checklist for specagentify: lint, Prettier format:check, and test
  touched packages when they exist, contract consistency, LESSONS updates. Use
  before claiming work is complete.
---

# Agent quality gate

Lightweight checklist—not a duplicate of stack-specific standards.

## When to use

**MUST** run before stating that implementation is complete, fixed, or passing.
Run **after** fresh command evidence from
`.agents/skills/verification-before-completion/SKILL.md`.

## Scope

Any change under the repository, including `.agents/` and `docs/agents/`.

## Checklist

### 1. Scope sanity

- Diff matches the task; no unrelated edits.
- When `apps/` and `packages/` exist: shared type changes have matching API and
  web updates (or documented deferral).

### 2. Static checks

**Agent / docs-only repo** (no workspace packages):

- Grep for broken relative links in files you edited (skills → `AGENTS.md`,
  `STRUCTURE.md`, other skills).
- If you added paths that imply scaffolded code, confirm they match
  `STRUCTURE.md` “planned” status or exist on disk.

**When monorepo packages exist:** for each workspace package you modified:

- Run that package’s lint script (`pnpm turbo run lint --filter=...`).
- Run **Prettier check** after lint: `pnpm format:check` (fix with `pnpm format`
  if it fails, then re-run lint on touched packages if unsure).
- Run unit tests for that package if present.

### 3. Contract grep (when applicable)

If you changed a field name, error code, route path, or env var:

- Search the repo for the old and new symbol.
- Update or intentionally defer parallel call sites.

### 4. Learnings

If the work surfaced a non-obvious gotcha or new convention, append
`.agents/repos/<area>/LESSONS.md` or follow `record-learning`.

### 5. Secrets and generated files

- No secrets in diff (the security gate below covers secrets in depth).
- Generated artifacts updated via codegen, not hand-edited, when applicable.

### 6. Security gate

Run [`.agents/skills/security-gate/SKILL.md`](../security-gate/SKILL.md) and
include its report. `BLOCKED` means the work is not complete.

## Reporting

State what you ran (commands + outcome). Include the security gate report. If
the monorepo is not scaffolded, state what was verified for docs/skills and
what remains for the user when code lands.
