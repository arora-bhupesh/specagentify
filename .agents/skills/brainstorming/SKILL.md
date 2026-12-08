---
name: brainstorming
description: >-
  Use before creative or behavioral work on specagentify—features, APIs, UI flows.
  Produces an approved design doc before any implementation.
---

# Brainstorming (design before code)

Turn ideas into an approved design for this monorepo.

## When to use

**MUST** use before:

- New features (e.g. authentication, authorization, billing)
- New API surfaces or shared contract changes
- Material UI or data model changes

Skip only for trivial one-line fixes with zero design ambiguity (typos, comment
only)—and note why in the handoff.

## HARD-GATE

Do **not** write production code, scaffold packages, or run generators until:

1. A design is presented, and
2. The user approves it (or approves a written spec file).

## Process

1. **Context** — Read `AGENTS.md`, `.agents/STRUCTURE.md`, relevant `LESSONS.md`,
   and existing code in touched areas (when code exists).
2. **Clarify** — Ask questions one at a time: goals, constraints, security,
   roles, out-of-scope.
3. **Approaches** — Offer 2–3 options with trade-offs; recommend one.
4. **Design** — Sections scaled to complexity (data model, API, web, shared types,
   migration). For auth: identity, sessions/tokens, roles, protected routes.
   **Security considerations** — when the feature adds a route, data store,
   credential, external call, LLM call or trust boundary: list new threats, new
   `SEC-*` controls (status `planned`) and the `docs/security/` updates. See
   [security-checklist.md](../../../docs/security/security-checklist.md).
5. **Write spec** — Save to:

   `docs/agents/specs/YYYY-MM-DD-<topic>-design.md`

   See [docs/agents/README.md](../../../docs/agents/README.md).

6. **User review** — Ask user to review the spec file before `writing-plans`.
7. **Next** — Invoke `writing-plans` to create the implementation plan.

## Monorepo checklist (design must address)

- What lives in `packages/shared` vs `apps/api` vs `apps/web`
- Prisma / DB changes and migration risk
- Env vars (API secrets vs `VITE_*` only on web)
- Test strategy at a high level
- Security considerations section when applicable (step 4)

## Anti-pattern

“This is too small to design” — short design is fine; skipping design on
cross-package work causes duplicate DTOs and security gaps.
