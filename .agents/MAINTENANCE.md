# Agents infra maintenance — specagentify

Load when editing `.agents/`, `AGENTS.md`, skills, or `LESSONS.md`.

## Lessons learned lifecycle

`LESSONS.md` files are **ephemeral triage**; durable rules move into skills or
`references/`.

### Capture

After a non-obvious fix, convention choice, or production-adjacent gotcha:

1. Pick the area: `root`, `web`, `api`, or `shared` under `.agents/repos/`.
2. Append a **one-line breadcrumb** at the top (newest first), month heading
   optional.
3. Shape: **`short title`** — one sentence; add `→ canonical path` when promoted.

### Promote

When the same issue appears twice or the lesson is rule-shaped:

| Content type                     | Target home                                                             |
| -------------------------------- | ----------------------------------------------------------------------- |
| Stack rule (React, Nest, Prisma) | Expand matching `.agents/skills/**/SKILL.md` or `references/<topic>.md` |
| Monorepo boundary                | `skills/turborepo-monorepo/`                                            |
| Cross-cutting TS                 | `skills/typescript-standards/`                                          |
| Delivery / process tweak         | Workflow skills in `skills/` (see THIRD-PARTY-NOTICES if adapted)       |
| Design or plan artifact          | `docs/agents/specs/` or `docs/agents/plans/`                            |
| Setup / env step                 | `.agents/repos/<area>/SETUP.md`                                         |
| Long incident narrative          | `.agents/repos/<area>/POSTMORTEMS.md` _(create when needed)_            |

Leave a breadcrumb in `LESSONS.md` pointing at the canonical home.

### Supersede

Do not delete outdated lessons. Mark:
`Status: superseded by → <path>` or inline `superseded by <path>`.

### Agents

After substantive debugging or architecture decisions, follow
`skills/record-learning/SKILL.md`.

## Editing skills

- Add new skills under `.agents/skills/<kebab-name>/SKILL.md` and list them in
  `skills/README.md`; link from `AGENTS.md` if default workflows change.
- Do not duplicate generic documentation—link out and keep project-specific
  rules here.
- When pruning text, re-home concrete facts (paths, env vars, function names)
  per the promote table above.

## Workflow skills

Maintain delivery skills in `.agents/skills/` like stack skills. Adapted
workflows credit Superpowers in `.agents/THIRD-PARTY-NOTICES.md`.

## Deferred (add when pain justifies)

- `.agents/.tools/` validators
- `POSTMORTEMS.md` until a real incident needs narrative
- Feature-specific skill subfolders (e.g. `skills/auth-feature/`)
