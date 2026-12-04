---
name: executing-plans
description: >-
  Use when implementing from docs/agents/plans/. Routes to stack skills and
  executes tasks in order for specagentify.
---

# Executing plans

Implement an approved plan in this repository.

## When to use

**MUST** use when working from `docs/agents/plans/*.md` for multi-step features
or refactors.

## Announce

At start: state that you are executing the plan and name the plan file.

## Step 1: Load and review

1. Read the full plan and linked spec.
2. Critique gaps; ask the user before starting if blockers exist.
3. Create todos matching plan tasks.

## Step 2: Route stack skills (before edits)

Open [`.agents/skills/README.md`](../README.md) and root `AGENTS.md` for every
area you will touch:

- Always consider: `typescript-standards`, `coding-standards`
- `apps/web/**` → `react-standards`, `vite-spa`
- `apps/api/**` → `nestjs-standards`
- `packages/**` → `prisma-postgres`, `turborepo-monorepo`
- Cross-package → `.agents/repos/shared/LESSONS.md` + skills for each area

Load matching `SKILL.md` bodies only when paths exist or the plan creates them.

## Step 3: Execute tasks

For each plan task in order:

1. Mark in progress.
2. Follow plan steps; minimal scope.
3. Run verifications listed in the task.
4. Mark complete.

**On test failure or bug:** stop feature churn; load `systematic-debugging`
before new fix attempts.

## Step 4: Complete development

When all tasks are done:

1. Run `verification-before-completion`.
2. Run `.agents/skills/agent-quality-gate/SKILL.md`.
3. Invoke `finishing-development-branch` when the user wants merge/PR options.

## When to stop and ask

- Missing dependency, unclear instruction, repeated verification failure.
- Plan requires product decision not in spec.

## Subagents

If the host supports subagents, read-only exploration may be delegated; **all
writes stay in the main session** unless the user directs otherwise.

## Remember

- Cross-package fields: update shared, API, and web in the same plan scope.
- Record non-obvious fixes via `record-learning` / `command-record-learning`.
