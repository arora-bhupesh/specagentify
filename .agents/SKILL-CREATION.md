# Skill authoring (specagentify)

On-demand reference when creating or editing skills under `.agents/skills/**`.
For learnings and promotion rules, see [MAINTENANCE.md](./MAINTENANCE.md).

## Directory convention

Flat **kebab-case** folders at `.agents/skills/<name>/`:

```text
.agents/skills/
  brainstorming/
    SKILL.md
  react-standards/
    SKILL.md
  my-new-skill/
    SKILL.md
    references/   # optional
    scripts/        # optional
```

List every shared skill in [`.agents/skills/README.md`](./skills/README.md).

## Required `SKILL.md` sections

1. **YAML frontmatter** — `name` (lowercase, hyphens) and `description` (what +
   when to use, third person). The description drives skill activation.
2. **## When to use** — **MUST** or **SHOULD**; state path globs when relevant.
3. **## Scope** — path globs or explicit folders.
4. **Body** — concise rules; link to official docs for generic knowledge.
   Prefer `references/<topic>.md` for long or promoted content.

Example frontmatter:

```markdown
---
name: my-skill
description: >-
  Does X for specagentify. Use when editing Y under apps/api/.
---
```

## Catalog obligations

When adding a skill:

1. Create `.agents/skills/<kebab-name>/SKILL.md`.
2. Add a row to `.agents/skills/README.md`.
3. If it changes how agents should start tasks, add or update a row in root
   `AGENTS.md` (“Start here by task”).

## Size

Keep v1-style skills roughly **80–150 lines** in the main `SKILL.md`; grow via
`references/` and lessons promotion, not one-shot encyclopedias.
