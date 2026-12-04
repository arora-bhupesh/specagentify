---
name: writing-plans
description: >-
  Use after an approved spec to write a bite-sized implementation plan for
  specagentify, with exact paths under apps/ and packages/.
---

# Writing plans

Produce an implementation plan engineers (or agents) can execute without
guessing file paths.

## When to use

**MUST** use when:

- A design spec exists in `docs/agents/specs/`, and
- Implementation spans more than a single trivial edit.

## Output path

Save to:

`docs/agents/plans/YYYY-MM-DD-<feature-name>.md`

## Plan header (required)

```markdown
# <Feature> Implementation Plan

> **For agents:** Execute with `executing-plans`. Load stack skills per task.

**Goal:** [one sentence]

**Architecture:** [2–3 sentences]

**Tech stack:** React/Vite, NestJS, Prisma, `packages/shared` — as applicable

**Spec:** [link to docs/agents/specs/...]

## Cross-package map

| Layer    | Paths                                 | Responsibility                |
| -------- | ------------------------------------- | ----------------------------- |
| shared   | packages/shared/...                   | types, Zod, shared enums      |
| api      | apps/api/...                          | modules, guards, Prisma usage |
| web      | apps/web/...                          | UI, client auth state         |
| database | packages/database/ or apps/api prisma | schema, migrations            |

## Global constraints

[Copy verbatim from spec: security, roles, env, naming]
```

## Task rules

- **Exact paths** — `apps/api/src/auth/...`, not “auth module somewhere”.
- **Checkboxes** — `- [ ]` steps agents can mark done.
- **Per task:** Files (create/modify/test), interfaces consumed/produced.
- **No placeholders** — no “TBD”, “add error handling”, “write tests” without
  concrete commands and expectations.
- **Verification per task** — which lint/test command (see `AGENTS.md` commands
  table; use placeholders until turbo scaffold exists).

## Example task shape (monorepo)

```markdown
### Task 2: Shared auth contracts

**Files:**

- Create: `packages/shared/src/auth/roles.ts`
- Modify: `packages/shared/src/index.ts`

**Verification:**

- Run: `pnpm turbo run lint test --filter=@specagentify/shared` (when available)
```

## After writing

1. Self-review for contradictions and missing cross-package steps.
2. Ask user to approve the plan file before `executing-plans`.
3. Do not implement until plan is approved.

## Remember

- DRY across shared/api/web — one source of truth for wire formats.
- Auth-style features need tasks in **all** layers in the cross-package map.
