---
name: verification-before-completion
description: >-
  Use before claiming work is complete on specagentify. Requires fresh command
  evidence; pair with agent-quality-gate.
---

# Verification before completion

Evidence before claims—always.

## When to use

**MUST** use before stating that work is complete, fixed, passing, or ready to
merge/PR.

## Iron law

```
NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE
```

If you have not run the proving command in this turn, do not claim success.

## Gate (every completion claim)

1. **Identify** — what command proves the claim?
2. **Run** — full command, fresh (not stale output).
3. **Read** — exit code and full output.
4. **Verify** — output supports the claim; if not, state actual status.
5. **Then** — make the claim with evidence cited briefly.

## specagentify commands (update when scaffold exists)

| Claim              | Typical command                                                     |
| ------------------ | ------------------------------------------------------------------- |
| Package lint clean | `pnpm turbo run lint --filter=<pkg>`                                |
| Formatting clean   | `pnpm format:check`                                                 |
| Package tests pass | `pnpm turbo run test --filter=<pkg>`                                |
| Package builds     | `pnpm turbo run build --filter=<pkg>`                               |
| Monorepo check     | `pnpm format:check` then `pnpm turbo run typecheck lint test build` |

For docs/skills-only edits, still run `pnpm format:check` when you changed
formatted files (Markdown, JSON, YAML).

## Common failures

| Claim        | Not sufficient                           |
| ------------ | ---------------------------------------- |
| Tests pass   | Earlier run, “should pass”, linter only  |
| Bug fixed    | Code changed without repro check         |
| Feature done | Plan tasks checked without running tests |

## Pair with quality gate

After this skill’s evidence step, **MUST** also apply
`.agents/skills/agent-quality-gate/SKILL.md` (scope, contract grep,
LESSONS).

## Red flags — stop

“Should”, “probably”, “seems fine”, celebrating before commands, trusting tool
success without reading output.
