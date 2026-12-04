---
name: systematic-debugging
description: >-
  Use on bugs, test failures, or unexpected behavior in specagentify before
  proposing fixes.
---

# Systematic debugging

Find root cause before patching symptoms.

## When to use

**MUST** use for bugs, failing tests, build failures, or wrong runtime behavior
— especially under time pressure or after a failed fix attempt.

## Iron law

```
NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST
```

## Phase 1: Root cause investigation

1. **Read errors** — full stack trace, line numbers, Prisma/Nest/Vite messages.
2. **Reproduce** — exact steps; note if intermittent.
3. **Recent changes** — `git diff`, last commits, env/config drift.
4. **Multi-component boundaries** — for web → API → DB issues, trace each hop
   (network tab, API logs, query) before editing code.

## Phase 2: Hypothesis

- One concrete hypothesis tied to evidence.
- Predict what you would see if true; how to falsify.

## Phase 3: Minimal fix

- Smallest change that addresses root cause.
- Load stack skills for areas you edit (see `.agents/skills/README.md`).
- No drive-by refactors.

## Phase 4: Verify

- Re-run the repro steps.
- Run relevant lint/tests per `verification-before-completion`.
- If auth/security: check for regression on adjacent routes/roles.

## When stuck

- Document findings in `repos/<area>/LESSONS.md` via `record-learning` after
  resolution.
- Ask user for missing env or credentials—do not guess secrets.

## Monorepo notes

- Stale shared types often look like “API bug” — verify `packages/shared`
  built and consumers import workspace package.
- CORS/proxy issues mimic 404 — check `vite-spa` proxy and API base URL.

## Optional depth

For long investigations, add notes under
`systematic-debugging/references/` (create when needed); promote repeated
patterns to LESSONS or stack skills.
