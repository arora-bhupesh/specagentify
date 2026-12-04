---
name: using-agent-skills
description: >-
  Gateway for specagentify agent skills. Use at the start of non-trivial work
  to find and load the right workflows and stack skills from .agents/.
---

# Using agent skills (specagentify)

How to use this repository’s skills—**not** user plugins or Cursor-only packs.

## When to use

**MUST** read this skill when starting a non-trivial task or before the first
implementation edit on a new feature.

## The rule

If a skill might apply, **load and follow it** before acting. Use
[`.agents/skills/README.md`](../README.md) and root `AGENTS.md` (“Start here by
task”); open `SKILL.md` bodies only when descriptions match. Do **not** bulk-read
every skill.

## Priority (process before stack)

1. **Workflows** — plan, execute, verify, debug, finish (`brainstorming`,
   `writing-plans`, `executing-plans`, etc.).
2. **Stack** — skills listed under “Stack” in `skills/README.md` for paths you edit.
3. **Learnings** — `record-learning` after non-obvious fixes.

| User intent                      | Load first                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------- |
| Build or change product behavior | `brainstorming` → `writing-plans` → `executing-plans`                                       |
| Fix bug / test failure           | `systematic-debugging`                                                                      |
| Say “done” or open PR            | `verification-before-completion`, `agent-quality-gate`, then `finishing-development-branch` |

## Always-load docs (repository root)

1. `AGENTS.md`
2. `.agents/STRUCTURE.md`
3. `.agents/skills/README.md`

Then open individual `SKILL.md` files on demand.

## Cross-package work

When a task touches `packages/shared` plus `apps/web` or `apps/api` (when those
paths exist), load stack skills for each area and follow `AGENTS.md` →
Cross-package tasks.

## User instructions

`AGENTS.md`, direct user requests, and approved specs/plans override default
behavior. Skills do not justify skipping user-approved design.

## Optional external plugins

Superpowers or other IDE plugins may duplicate these workflows; **this repo’s
`.agents/skills/` is canonical** for the team.
