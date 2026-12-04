---
name: record-learning
description: >-
  Capture and promote repo lessons in LESSONS.md for specagentify. Use after
  non-obvious fixes or new conventions.
---

# Record learning

Workflow for `.agents/repos/**/LESSONS.md`. Maintenance rules:
[MAINTENANCE.md](../../MAINTENANCE.md).

## When to use

**MUST** when:

- You fixed a bug that would fool the next agent (wrong assumption, order
  dependency, env quirk).
- The team (or user) chose a convention that is not obvious from code alone.
- You promoted knowledge out of a PR review into durable guidance.

**SHOULD NOT** for:

- Typos, one-off mistakes with no pattern.
- Facts already fully covered in a skill you just updated in the same change.

## Scope

- `.agents/repos/root/LESSONS.md` — turbo, CI, cross-cutting
- `.agents/repos/web/LESSONS.md` — `apps/web`
- `.agents/repos/api/LESSONS.md` — `apps/api`
- `.agents/repos/shared/LESSONS.md` — `packages/**`

## Breadcrumb format

Insert at the top under the latest month heading:

```markdown
## YYYY-MM

- **Short title** — One sentence: what happened and what to do instead.
```

If promoted:

```markdown
- **Short title** — `skills/api/prisma-postgres/references/foo.md`
```

## Promotion checklist

Promote when the same lesson appears twice or fits a stable rule:

1. Write or extend `skills/**/SKILL.md` or `references/<topic>.md`.
2. Replace long LESSONS text with a pointer to canonical home.
3. Mark superseded entries rather than deleting history.

## Command alias

Users may invoke
`.agents/skills/record-learning-command/SKILL.md` for the same
steps with `[INPUT]:` area + summary.
