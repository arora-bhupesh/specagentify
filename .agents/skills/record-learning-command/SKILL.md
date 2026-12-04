---
name: command-record-learning
description: >-
  Record a lesson in specagentify LESSONS.md and promote when appropriate.
  Use when the user invokes record-learning or asks to capture a gotcha.
disable-model-invocation: true
argument-hint: '[area: root|web|api|shared] [one-line summary]'
---

# Command: record-learning

Same workflow as
[record-learning](../record-learning/SKILL.md).

## When to use

**SHOULD** when the user explicitly asks to record a lesson or runs this command.

## Scope

`.agents/repos/**/LESSONS.md`

## Steps

1. **Area** — `root`, `web`, `api`, or `shared` from argument or changed paths.
2. **Summary** — one sentence from user input or the fix just completed.
3. **Append** breadcrumb to `.agents/repos/<area>/LESSONS.md` (newest first).
4. **Promote** — if rule-shaped, move to the right skill/`references/` and
   leave a pointer in LESSONS per [MAINTENANCE.md](../../MAINTENANCE.md).
5. **Confirm** — tell the user which file was updated and any promotion target.

## [INPUT]

- `area` — optional if inferable from recent edits
- `summary` — required unless inferable from conversation
