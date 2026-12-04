# Agent artifacts (specagentify)

Human- and agent-readable outputs from **workflow skills** in
[`.agents/skills/`](../../.agents/skills/).

| Directory            | Purpose                                        | Produced by     |
| -------------------- | ---------------------------------------------- | --------------- |
| [`specs/`](./specs/) | Approved design before code                    | `brainstorming` |
| [`plans/`](./plans/) | Implementation plans with file paths and tasks | `writing-plans` |

## Naming

- `specs/YYYY-MM-DD-<topic>-design.md`
- `plans/YYYY-MM-DD-<feature>.md`

## Workflow

1. Write and approve a **spec**.
2. Write and approve a **plan** linked to that spec.
3. Implement with `executing-plans` (load stack skills from `.agents/skills/`).

Do not skip specs for cross-package features (shared types + API + web).

Catalog: [`.agents/skills/README.md`](../../.agents/skills/README.md).
