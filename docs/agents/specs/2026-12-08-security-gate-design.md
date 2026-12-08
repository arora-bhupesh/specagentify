# Security gate and living security docs — design

**Status:** Draft — awaiting user review  
**Date:** 2026-12-08  
**Scope:** agent infrastructure (`.agents/`, `docs/`) only — no application code

## Goal

Make security a repeatable, checkable part of every story:

1. **Living security docs** in `docs/security/` that describe the system's
   _current_ security state (threats, attack surface, secrets, controls with
   evidence) and are updated in the same diff as the code.
2. A **`security-gate`** skill that runs before a story is claimed done, checks
   the diff against the controls it touches, and blocks handoff when a required
   control is missing or the docs were not updated.
3. A **`threat-modeling`** skill used during `brainstorming` so new features add
   their threats and controls _before_ code is written.
4. Selected, pinned **reference material** from
   [UnitOneAI/SecuritySkills](https://github.com/UnitOneAI/SecuritySkills) (MIT)
   loaded on demand, not as standalone skills.

## Context

What already exists:

| Asset                                                                                                                                                                          | Where                                                      | Gap                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Security architecture: principals, authn, RBAC matrix, data protection, MCP threat table, audit, supply chain, **per-story security DoD** (§9)                                 | `.claude/plans/02-security-architecture.md`                | **Local only** (gitignored). Not visible to CI, teammates, Cursor/Gemini, or a fresh agent session. Describes targets, not what is implemented. |
| CI security scanning (gitleaks, CodeQL, `pnpm audit --prod`, Trivy, SBOM, SHA-pinned actions)                                                                                  | Planned in S01 story                                       | Already planned — **out of scope here**; the gate reads its results.                                                                            |
| Security primitives: auth guard + `@Public()`, JWT verifier, SecretBox + key provider, SafeHttpClient + egress policy, audit service, idempotency, error filter, log redaction | `apps/api/src/**` on `feat/s01-platform-security-baseline` | No committed threat model or control register pointing at them.                                                                                 |
| "No secrets in diff"                                                                                                                                                           | `agent-quality-gate` §5                                    | The only security step in the handoff flow.                                                                                                     |
| Built-in Claude Code `/security-review`                                                                                                                                        | Claude Code only                                           | Generic, not repo-aware, not available in Cursor/Gemini. Useful as an optional extra pass.                                                      |

Product risk profile (why this matters more than usual): specagentify turns
OpenAPI specs into MCP servers that LLM agents call. It stores upstream
credentials, makes outbound calls on behalf of tenants, and exposes tool
descriptions that LLMs read. That puts **OWASP API Top 10**, **SSRF**,
**multi-tenant authz**, **secrets handling**, and **LLM/MCP threats** (tool
poisoning, prompt injection, excessive agency) all in scope.

## Non-goals

- CI security tooling (owned by S01).
- Compliance frameworks (SOC 2, ISO 27001, HIPAA, PCI) and cloud-provider
  posture reviews.
- Machine-readable findings (SARIF / normalized JSON). Markdown report only in
  v1.
- Changing application code. The bootstrap may **find** issues; fixes go into
  the owning story.

## Approaches considered

| Option                                                           | Summary                                         | Verdict                                                                                                                                                                                 |
| ---------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Vendor UnitOne skills wholesale                               | Copy 10+ skills into `.agents/skills/`          | Rejected: 250–730 lines each vs our 80–150 line guideline; generic (unaware of Supabase/NestJS/Prisma/SafeHttpClient); large irrelevant surface; more third-party prompt text to trust. |
| B. Rely on built-in `/security-review`                           | No repo changes                                 | Rejected: Claude-only, stateless, no control register, cannot tell whether _our_ controls were applied or docs kept current.                                                            |
| **C. Lean repo-specific gate + living docs + pinned references** | Two small skills, four docs, trimmed references | **Recommended.** Repo-aware, works across agents, cheap to load, docs become the record of truth.                                                                                       |

## Design

### 1. `docs/security/` (committed, living)

| File                    | Contents                                                                                                                                                                                                     | Updated when                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `README.md`             | Purpose, how the four docs relate, baselines (ASVS 5.0 L2, OWASP API Top 10 2023, OWASP LLM Top 10 2025, MCP security best practices), update rule                                                           | Rarely                                                 |
| `threat-model.md`       | System diagram (Mermaid) with trust boundaries; STRIDE register: `TM-<n>` ID, component, threat, likelihood/impact, control IDs, residual risk, owning story. Includes the MCP threat table.                 | New component, trust boundary, or external integration |
| `attack-surface.md`     | Inventory of every HTTP route: method + path, controller, auth (`@Public` / permission), input schema, rate-limit class, egress, audit action. Plus non-HTTP entry points (queue consumers, cron, webhooks). | Any route, guard, queue consumer or webhook change     |
| `secrets.md`            | Every secret/credential **by name only**: purpose, where stored (env / SecretBox / KMS), who reads it, rotation procedure, blast radius if leaked. Never values.                                             | Any env var, key, token or credential change           |
| `security-checklist.md` | Control register (see §2) plus the per-story DoD checklist                                                                                                                                                   | Any change that adds, implements or weakens a control  |

**Update rule:** a diff that changes security-relevant code updates the matching
doc in the **same diff**. The gate enforces this.

### 2. Control register format (`security-checklist.md`)

```markdown
| ID            | Control                                                        | Baseline       | Status      | Evidence                                             | Story |
| ------------- | -------------------------------------------------------------- | -------------- | ----------- | ---------------------------------------------------- | ----- |
| SEC-AUTHN-01  | JWT verified with alg allowlist, iss, aud, exp/nbf skew ≤ 30 s | ASVS V9 / API2 | implemented | apps/api/src/auth/jwt-verifier.service.ts, *.spec.ts | S01   |
| SEC-EGRESS-01 | All outbound HTTP goes through SafeHttpClient                  | API7 / CWE-918 | implemented | apps/api/src/common/net/                             | S01   |
| SEC-EGRESS-02 | Per-project egress allowlist                                   | API7           | planned     | —                                                    | S02   |
```

- **ID families:** `AUTHN`, `AUTHZ`, `TENANT`, `INPUT`, `SECRETS`, `CRYPTO`,
  `EGRESS`, `AUDIT`, `LOG`, `ERR`, `RATE`, `WEB` (CSP/CORS), `SUPPLY`, `MCP`,
  `LLM`.
- **Status:** `implemented` (has evidence), `partial`, `planned`, `n/a`
  (with reason). `implemented` without an evidence path is invalid.
- **Evidence** is a code path and, where possible, a test. Tests beat prose.
- Seeded from `02-security-architecture.md` (see Open question 1) and
  maintained per story.

### 3. Skill: `security-gate`

`.agents/skills/security-gate/SKILL.md` (~120 lines) + `references/`.

**When (MUST):** before claiming done, when the diff touches any of:

- `apps/api/src/**/*.controller.ts`, `**/*.guard.ts`, `**/*.decorator.ts`
- `apps/api/src/{auth,audit,config}/**`, `apps/api/src/common/{crypto,net,filters,logging,idempotency}/**`
- `packages/database/prisma/schema.prisma`, migrations
- `packages/shared/src/**/*.schema.ts`, `packages/shared/src/authz/**`
- `**/env.example`, `**/.env*.example`, `Dockerfile*`, `docker-compose*`
- `.github/workflows/**`, any `package.json` dependency change
- `apps/web/src/**` auth, CSP or HTML-rendering code
- Later: MCP server, tool execution, import parser, LLM call sites

**SHOULD** run once per story regardless, since a story may change security
behavior outside these paths.

**Process:**

1. **Scope** — list changed files; map each to control families and docs.
2. **Docs delta** — new/changed route → `attack-surface.md` row; new env var or
   credential → `secrets.md`; new component or external call →
   `threat-model.md`; control added or changed → `security-checklist.md`. Each
   missing update is a **blocker**.
3. **Controls** — for each touched family, verify the relevant register rows
   still hold against the diff (read the code, not just the doc). Load the
   matching `references/` file only for families in scope.
4. **Per-story DoD** — walk the DoD list in `security-checklist.md`.
5. **Tool evidence** — when CI or local tools exist (gitleaks, `pnpm audit`,
   CodeQL), cite their results; don't re-implement them in prose.
6. **Report.**

**Report format** (in the handoff message, and in the PR body via
`finishing-development-branch`):

```markdown
## Security gate — <PASS | PASS WITH NOTES | BLOCKED>

Scope: <families touched>
Docs updated: attack-surface ✅ · secrets n/a · threat-model ✅ · checklist ✅
| Control | Result | Evidence / note |
| SEC-AUTHZ-01 | ✅ pass | inventory test covers new route |
| SEC-INPUT-02 | ❌ fail | POST /projects body not strict() |
Follow-ups: <deferred items with owning story>
```

- `BLOCKED` when any required control fails or a docs delta is missing. The
  agent must not claim completion; it fixes or asks the user to accept a
  documented deferral (recorded in the register with an owning story).
- Optional: in Claude Code, the agent may also run the built-in
  `/security-review` and fold any real findings into the report.

### 4. Skill: `threat-modeling`

`.agents/skills/threat-modeling/SKILL.md` (~90 lines).

- **When:** during `brainstorming` for any feature adding a route, data store,
  external integration, credential, LLM call, or trust boundary.
- **Does:** lightweight STRIDE on _only the new/changed components_ →
  proposes `TM-*` rows, new `SEC-*` controls (status `planned`), and
  `attack-surface.md` / `secrets.md` additions. The spec gets a
  "Security considerations" section listing them; `writing-plans` turns them
  into tasks.
- Detailed STRIDE prompts live in `references/stride.md` (trimmed from UnitOne
  `appsec/threat-modeling`).

### 5. Reference material from UnitOneAI/SecuritySkills

Pinned to commit `70bc259bb01abb3015ad2ad859ad5253cbf0bcab`. Each reference is
**read in full before vendoring**, trimmed to what applies to our stack, and
headed with source path + commit + "adapted" note. Target ≤ 200 lines each.

| Reference file                                   | Source                                           | Used by               | When                                      |
| ------------------------------------------------ | ------------------------------------------------ | --------------------- | ----------------------------------------- |
| `security-gate/references/api-security.md`       | `appsec/api-security`                            | gate                  | now                                       |
| `security-gate/references/secure-code-review.md` | `appsec/secure-code-review` (TS/Node parts only) | gate                  | now                                       |
| `security-gate/references/secrets-management.md` | `devsecops/secrets-management`                   | gate                  | now                                       |
| `security-gate/references/web-top-10.md`         | `appsec/owasp-top-10-web`                        | gate (web)            | now                                       |
| `threat-modeling/references/stride.md`           | `appsec/threat-modeling`                         | threat-modeling       | now                                       |
| `security-gate/references/llm-top-10.md`         | `ai-security/llm-top-10`                         | gate (`LLM`, `MCP`)   | now — product exposes tools to LLMs       |
| `security-gate/references/prompt-injection.md`   | `ai-security/prompt-injection`                   | gate, threat-modeling | now — tool poisoning / response injection |
| `security-gate/references/agent-security.md`     | `ai-security/agent-security`                     | gate                  | defer to S11 (MCP server)                 |

Our own `references/mcp.md` (original) captures the MCP-specific controls from
the security architecture (tool poisoning, rug pull, token passthrough, Origin
validation, confused deputy), since UnitOne has no MCP-specific skill.

Attribution: add an "UnitOneAI/SecuritySkills (MIT)" section to
`.agents/THIRD-PARTY-NOTICES.md` with the copyright line and file list.

### 6. Workflow integration

| File                                                   | Change                                                                                                                |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `.agents/skills/brainstorming/SKILL.md`                | Step 4: invoke `threat-modeling` when the trigger list applies; spec must include "Security considerations"           |
| `.agents/skills/writing-plans/SKILL.md`                | Plan template: tasks reference `SEC-*` IDs; last task "update `docs/security/`"                                       |
| `.agents/skills/agent-quality-gate/SKILL.md`           | New step: run `security-gate` when trigger paths changed; §5 points to it                                             |
| `.agents/skills/finishing-development-branch/SKILL.md` | PR body includes the security gate report                                                                             |
| `.agents/skills/README.md`                             | New "Security" table with both skills                                                                                 |
| `AGENTS.md`                                            | "Start here" rows: _Security review before done_ → `security-gate`; _New component / integration_ → `threat-modeling` |
| `.agents/STRUCTURE.md`                                 | Add `docs/security/` to the layout                                                                                    |
| `docs/agents/README.md`                                | Mention `docs/security/` as a living artifact                                                                         |

Handoff order becomes: `verification-before-completion` → `agent-quality-gate`
(which calls `security-gate` when triggered) → `finishing-development-branch`.

## Bootstrap on S01

After the skills land, populate the four docs from the current
`feat/s01-platform-security-baseline` code (routes: `GET /api/health/live`,
`GET /api/health/ready`, `GET /api/auth/me`, `POST /api/storage/presign-upload`;
env schema in `apps/api/src/config/env.ts`; primitives listed in Context), then
run `security-gate` once as a baseline. Any failures become S01 tasks or
register entries with an owning story — not silent fixes inside this change.

## Files

**Add**

- `docs/security/{README,threat-model,attack-surface,secrets,security-checklist}.md`
- `.agents/skills/security-gate/SKILL.md` + `references/{api-security,secure-code-review,secrets-management,web-top-10,llm-top-10,prompt-injection,mcp}.md`
- `.agents/skills/threat-modeling/SKILL.md` + `references/stride.md`

**Modify** — the eight files in §6 plus `.agents/THIRD-PARTY-NOTICES.md`.

## Acceptance

- Both skills follow `.agents/SKILL-CREATION.md` (frontmatter, When to use,
  Scope; `SKILL.md` ≤ ~150 lines).
- Every vendored reference carries source path + pinned commit and is listed in
  third-party notices.
- No broken relative links in edited files.
- `pnpm format:check` passes.
- Every route in the API appears in `attack-surface.md`; every secret-type env
  var in `env.ts` appears in `secrets.md`; no `implemented` control lacks
  evidence.
- A dry run of `security-gate` on the S01 diff produces a report in the format
  above.

## Risks

| Risk                                               | Mitigation                                                                                                             |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Docs drift from code                               | Gate blocks on missing docs delta; route inventory test (S02) can later assert `attack-surface.md` matches controllers |
| Checklist theatre (ticking without checking)       | Evidence must be a code/test path; gate reads code, not just docs                                                      |
| Context bloat                                      | References loaded per touched family only; skills stay small                                                           |
| Vendored prompt text carries injected instructions | Read every file in full before committing; pin commit; no auto-update                                                  |
| Over-blocking small changes                        | Trigger list is path-based; docs-only and non-security diffs skip the gate                                             |

## Open questions

1. **Promote the security architecture into committed docs?** `02-security-architecture.md`
   is local-only, but it is the normative control set. Recommendation: seed
   `docs/security/` (controls, RBAC matrix, MCP threats, DoD) from it so the
   gate works for every agent and teammate; story plans stay local. Threat
   models in a repo are normal practice; they contain no secrets.
2. **Branch.** Recommendation: land on `feat/s01-platform-security-baseline`,
   because the bootstrap documents that branch's code. Alternative: separate
   branch for skills/docs, bootstrap on S01 afterwards.
