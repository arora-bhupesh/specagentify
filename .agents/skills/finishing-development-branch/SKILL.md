---
name: finishing-development-branch
description: >-
  Use when implementation is verified and the user wants merge, PR, or cleanup
  options for specagentify.
---

# Finishing a development branch

Guide integration after work is verified.

## When to use

**MUST** use when implementation is complete, verification passed, and the user
wants next steps (merge, PR, keep branch, or discard).

## Prerequisites

- `verification-before-completion` and `agent-quality-gate` already satisfied.
- Tests/lint for touched packages run (or user acknowledged pre-scaffold gap).

## Step 1: Verify tests

Run verification from `AGENTS.md` (or tests when the monorepo exists). If
failures: stop and fix; do not offer merge/PR.

## Step 2: Present options

Ask the user to choose (adapt if detached HEAD or no git remote):

```
Implementation complete. What would you like to do?

1. Merge back to <base-branch> locally
2. Push and create a Pull Request
3. Keep the branch as-is (I'll handle it later)
4. Discard this work
```

Default base branch: `main` (confirm with `git merge-base` if unsure).

## Step 3: Execute choice

### Option 1 — local merge

Checkout base, pull, merge feature branch, re-run tests, delete feature branch
when merge succeeds.

### Option 2 — push and PR

Only when the **user asked** to create a PR or chose option 2.

```bash
git push -u origin HEAD
```

Create PR with GitHub CLI:

```bash
gh pr create --title "<concise title>" --body "$(cat <<'EOF'
## Summary
- ...

## Test plan
- [ ] ...
EOF
)"
```

**Branch naming (recommended):** `feat/<short-description>` or `fix/<short-description>`.

**Safety:** Never force-push `main`/`master`. Do not push unless user requested.

Return the PR URL to the user.

### Option 3 — keep as-is

Report branch name; no cleanup required.

### Option 4 — discard

Require explicit confirmation before deleting branch/commits.

## Worktrees

If using a linked worktree, preserve it when opening a PR for follow-up commits.
Remove worktrees only after successful local merge or explicit discard.

## Commits

Create commits only when the user asks. Follow repository git safety rules (no
`--no-verify` unless requested).
