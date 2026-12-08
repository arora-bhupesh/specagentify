# Security gate and living security docs — design

**Status:** Approved (v2, simplified)  
**Date:** 2026-12-08  
**Scope:** agent infrastructure (`.agents/`, `docs/`) only — no application code  
**Plan:** [2026-12-08-security-gate.md](../plans/2026-12-08-security-gate.md)

## Goal

Make security a checkable step at the end of every story, with the smallest
setup that works:

1. **Three living docs** in `docs/security/` that record the system's current
   security state and are updated in the same diff as the code.
2. **One skill, `security-gate`**, run before a story is claimed done. It checks
   the diff against the controls it touches and blocks handoff when a control
   fails or the docs were not updated.
3. A short **security step in `brainstorming`** so new features list their
   threats and controls before code is written.

## Context

| Already exists                                                                                                                             | Where                                       | Gap                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Security architecture: principals, authn, RBAC matrix, data protection, MCP threat table, audit, supply chain, per-story security DoD (§9) | `.claude/plans/02-security-architecture.md` | Local only (gitignored): invisible to CI, teammates, Cursor/Gemini, fresh agent sessions. |
| CI security scanning (gitleaks, CodeQL, `pnpm audit --prod`, Trivy, SBOM)                                                                  | Planned in S01                              | Out of scope here. The gate cites its results.                                            |
| Security code (auth guard, JWT verifier, SecretBox, SafeHttpClient + egress policy, audit, idempotency, error filter, log redaction)       | `apps/api/src/**` on S01 branch             | No committed record of what it protects against or how to verify it.                      |
| "No secrets in diff"                                                                                                                       | `agent-quality-gate` §5                     | The only security step in handoff today.                                                  |

Why it matters here: specagentify turns OpenAPI specs into MCP servers that LLM
agents call. It stores upstream credentials, makes outbound calls for tenants,
and serves tool descriptions that LLMs read. Multi-tenant authz, SSRF, secrets,
and LLM/MCP threats (tool poisoning, prompt injection) are all in scope.

## Design

### 1. `docs/security/` — three files

| File                    | Contents                                                                                                                                                                                     | Update when                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `security-checklist.md` | Header: purpose, baselines (ASVS 5.0 L2, OWASP API Top 10 2023, OWASP LLM Top 10 2025, MCP security best practices), update rule. **Control register** (below). **Per-story DoD** checklist. | A control is added, implemented or weakened                                |
| `threat-model.md`       | System diagram (Mermaid) with trust boundaries. **Entry points** table (route or consumer → auth). **Threats** table (threat → control IDs → owning story), including the MCP threats.       | New component, entry point, route, external integration or trust boundary  |
| `secrets.md`            | Every secret by **name only**: purpose, where stored, rotation, blast radius if leaked. Never values.                                                                                        | Any secret-type env var, key, token or credential is added/changed/removed |

**Update rule:** security-relevant code and its doc update land in the same
diff. The gate enforces this.

Control register format:

```markdown
| ID            | Control                                        | Status  | Evidence                                  | Story |
| ------------- | ---------------------------------------------- | ------- | ----------------------------------------- | ----- |
| SEC-AUTHN-01  | JWT verified with alg allowlist, iss, aud, exp | done    | apps/api/src/auth/jwt-verifier.service.ts | S01   |
| SEC-EGRESS-01 | All outbound HTTP goes through SafeHttpClient  | done    | apps/api/src/common/net/                  | S01   |
| SEC-EGRESS-02 | Per-project egress allowlist                   | planned | —                                         | S02   |
```

- **Status:** `done` (must have an evidence path, ideally a test), `planned`
  (with owning story), `n/a` (with reason). Partial work is `planned` with a
  note.
- **IDs:** `SEC-<AREA>-<nn>`. Areas follow the sections of the security
  architecture doc (AUTHN, AUTHZ, DATA, NET, INPUT, MCP, AUDIT, SUPPLY); add new
  ones only when needed.
- Baseline references (e.g. "API1", "ASVS V8") go in the Control text only when
  useful. No separate column.

### 2. Skill: `security-gate`

`.agents/skills/security-gate/SKILL.md`, target ~100 lines.

**When:** MUST run once at the end of every story, before claiming done. If the
diff touches nothing security-relevant, the report is one line and it takes
seconds. (No path trigger list to maintain.)

**Process:**

1. **Scope.** From the diff, name the areas touched (routes, auth, data model,
   env/secrets, outbound calls, dependencies, CI/Docker, web rendering,
   MCP/LLM). None → report `PASS — no security-relevant changes`.
2. **Docs updated?** New/changed route or entry point → `threat-model.md`. New
   secret → `secrets.md`. Control added or changed → `security-checklist.md`.
   A missing update is a blocker.
3. **Controls hold?** For each touched area, read the code (not just the doc)
   and check the matching `done` rows still hold and new code follows them.
4. **DoD.** Walk the per-story DoD in `security-checklist.md`.
5. **Tools.** Cite CI/local results (gitleaks, `pnpm audit`, CodeQL) when they
   exist. Don't redo them in prose.
6. **Report.**

```markdown
## Security gate — PASS | BLOCKED

Areas: routes, secrets
Docs: threat-model ✅ · secrets ✅ · checklist n/a

| Control      | Result | Note                             |
| ------------ | ------ | -------------------------------- |
| SEC-AUTHZ-01 | ✅     | new route covered by guard test  |
| SEC-INPUT-02 | ❌     | POST /projects body not strict() |

Deferred: <item → owning story>
```

- **BLOCKED** → do not claim done. Fix it, or ask the user to accept a
  deferral, which is recorded as a `planned` row with an owning story.
- In Claude Code the agent may also run the built-in `/security-review` and
  add any real findings. Optional.

### 3. Security step in `brainstorming`

Add one step to `.agents/skills/brainstorming/SKILL.md`: when a feature adds a
route, data store, credential, external call, LLM call or trust boundary, the
spec gets a **Security considerations** section listing new threats, new
`SEC-*` controls (`planned`) and doc updates. `writing-plans` already copies
security content from the spec, so no change is needed there.

No separate `threat-modeling` skill. Add one later only if this step proves
too thin.

### 4. Reference material from UnitOneAI/SecuritySkills

Vendor **two** files now, under `.agents/skills/security-gate/references/`,
pinned to commit `70bc259bb01abb3015ad2ad859ad5253cbf0bcab`:

| File              | Source                                                 | Why now                                          |
| ----------------- | ------------------------------------------------------ | ------------------------------------------------ |
| `api-security.md` | `appsec/api-security` (incl. `api-top10-checklist.md`) | Every story adds API routes; BOLA/BFLA/SSRF.     |
| `llm-top-10.md`   | `ai-security/llm-top-10`                               | The product serves tools to LLMs (S05/S09/S11+). |

Rules: read each file in full before committing; trim to what applies to our
stack (target ≤ 150 lines); head each with source path + commit + "adapted";
add a UnitOneAI (MIT) section to `.agents/THIRD-PARTY-NOTICES.md`. The gate
loads a reference only when its area is touched.

MCP-specific controls live as `SEC-MCP-*` rows in the checklist, not in a
separate reference.

### 5. Workflow wiring

| File                                         | Change                                                                |
| -------------------------------------------- | --------------------------------------------------------------------- |
| `.agents/skills/agent-quality-gate/SKILL.md` | New step: run `security-gate`; include its report. §5 points to it.   |
| `.agents/skills/brainstorming/SKILL.md`      | Security considerations step (§3).                                    |
| `.agents/skills/README.md`                   | Add `security-gate` row.                                              |
| `AGENTS.md`                                  | "Claim done" row gains `security-gate`; add `docs/security/` pointer. |
| `.agents/STRUCTURE.md`                       | One line: `docs/security/`.                                           |
| `.agents/THIRD-PARTY-NOTICES.md`             | UnitOneAI section.                                                    |

Handoff order stays `verification-before-completion` → `agent-quality-gate`
(now calls `security-gate`) → `finishing-development-branch`. The PR body
picks up the gate report because the quality-gate report already flows there.

## Bootstrap on the current tree

S01 is merged into `main`; S02 (workspaces, RBAC, projects) is in progress on
`feat/s02-workspaces-projects`. Once the skill lands, fill the three docs from
the working tree as it is (S01 + S02 so far):

- Entry points: every route from the controllers (health, auth/me, workspaces,
  projects, environments, storage).
- Secrets: from `apps/api/src/config/env.ts` (e.g. `SUPABASE_JWT_SECRET`,
  `SECRETS_ENCRYPTION_KEYS`, `AWS_SECRET_ACCESS_KEY`, `DATABASE_URL`,
  `SENTRY_DSN`).
- Controls: seeded from the security architecture doc, marked `done` only where
  code on disk proves it. S02 controls still being built stay `planned`.

Then run `security-gate` once on the S02 diff as a baseline. Failures become
S02 tasks or `planned` rows, not quiet fixes inside this change.

## Files

**Add (6):** `docs/security/{security-checklist,threat-model,secrets}.md`,
`.agents/skills/security-gate/SKILL.md`,
`.agents/skills/security-gate/references/{api-security,llm-top-10}.md`.

**Modify (6):** the files in §5.

## Acceptance

- `security-gate` follows `.agents/SKILL-CREATION.md` and is ≤ ~150 lines.
- Both references carry source path + pinned commit and appear in third-party
  notices.
- Every current API route appears in `threat-model.md`; every secret-type env
  var appears in `secrets.md`; no `done` control lacks evidence.
- No broken relative links; `pnpm format:check` passes.
- A dry run of the gate on the S02 diff produces a report in the format above.

## Left out on purpose (add when needed)

| Item                                                                                         | Add when                                                                        |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Separate `threat-modeling` skill + STRIDE reference                                          | The brainstorming step proves too thin                                          |
| Separate `attack-surface.md`                                                                 | Entry points outgrow a table in the threat model                                |
| More UnitOne references (secure-code-review, secrets, web, prompt-injection, agent-security) | A story needs depth the two references don't give (e.g. S11 for agent-security) |
| Path-based triggers, PASS WITH NOTES, extra status values, baseline column                   | Never, unless the simple version causes real friction                           |
| SARIF / JSON findings                                                                        | We wire the gate into CI                                                        |
| Automated check that `threat-model.md` matches the controllers                               | The route inventory test lands (S02)                                            |

## Risks

| Risk                                               | Mitigation                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------- |
| Docs drift from code                               | Gate blocks on missing doc updates; later, route inventory test (S02) |
| Ticking boxes without checking                     | `done` requires an evidence path; gate reads code, not just docs      |
| Vendored prompt text carries injected instructions | Read in full before committing; pinned commit; no auto-update         |

## Decisions

1. **Security controls are committed.** `docs/security/` is seeded from the
   local security architecture doc so the gate works for every agent and
   teammate. Story plans stay local, and committed docs never link to
   `.claude/plans/`.
2. **Branch.** S01 merged before this was built, so this lands on
   `feat/s02-workspaces-projects` alongside the S02 work and documents that
   tree. The developer creates branches and commits.
