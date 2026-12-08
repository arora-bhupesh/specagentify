# Shared skills (specagentify)

Reusable guidance for coding agents in this repository. Each skill is a folder
with a `SKILL.md` file. **Progressive disclosure:** read names and descriptions
from this catalog first; open a skill body only when the task matches.

Do **not** bulk-read every `SKILL.md` under this tree.

Task routing for common intents lives in root [`AGENTS.md`](../../AGENTS.md)
(“Start here by task”). Maintaining skills: [`.agents/MAINTENANCE.md`](../MAINTENANCE.md).

## Delivery (workflows)

| Skill                                                                         | When to open                                                |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------- |
| [`using-agent-skills`](./using-agent-skills/SKILL.md)                         | Start of non-trivial work; how to pick skills               |
| [`brainstorming`](./brainstorming/SKILL.md)                                   | New behavior, APIs, UI flows — before coding                |
| [`writing-plans`](./writing-plans/SKILL.md)                                   | Approved spec → implementation plan in `docs/agents/plans/` |
| [`executing-plans`](./executing-plans/SKILL.md)                               | Implement from an approved plan                             |
| [`systematic-debugging`](./systematic-debugging/SKILL.md)                     | Bugs, test failures, unexpected behavior                    |
| [`verification-before-completion`](./verification-before-completion/SKILL.md) | Before claiming done; fresh command evidence                |
| [`finishing-development-branch`](./finishing-development-branch/SKILL.md)     | Merge, PR, or branch cleanup after verification             |

Adapted workflows are credited in [`.agents/THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md).

## Stack (when matching paths exist)

| Skill                                                     | Typical paths                                   |
| --------------------------------------------------------- | ----------------------------------------------- |
| [`coding-standards`](./coding-standards/SKILL.md)         | Any production code                             |
| [`ponytail`](./ponytail/SKILL.md)                         | Any code change; smallest complete diff         |
| [`typescript-standards`](./typescript-standards/SKILL.md) | `**/*.ts`, `**/*.tsx`                           |
| [`turborepo-monorepo`](./turborepo-monorepo/SKILL.md)     | Root workspace config, `apps/**`, `packages/**` |
| [`react-standards`](./react-standards/SKILL.md)           | `apps/web/**`                                   |
| [`vite-spa`](./vite-spa/SKILL.md)                         | `apps/web` config, env, proxy                   |
| [`nestjs-standards`](./nestjs-standards/SKILL.md)         | `apps/api/**`                                   |
| [`prisma-postgres`](./prisma-postgres/SKILL.md)           | `packages/database/**`, API data access         |

Until the monorepo is scaffolded, stack skills apply when you add or edit those
paths; they document **planned** conventions.

## Handoff and learnings

| Skill                                                           | When to open                                  |
| --------------------------------------------------------------- | --------------------------------------------- |
| [`agent-quality-gate`](./agent-quality-gate/SKILL.md)           | Before stating work is complete               |
| [`security-gate`](./security-gate/SKILL.md)                     | End of every story; diff vs `docs/security/`  |
| [`record-learning`](./record-learning/SKILL.md)                 | After non-obvious fixes; promote to skills    |
| [`record-learning-command`](./record-learning-command/SKILL.md) | Same as record-learning (command-style entry) |

## Adding a skill

Create `.agents/skills/<kebab-name>/SKILL.md`, add a row to this README, and
link from `AGENTS.md` if it changes default workflows. See
[`.agents/SKILL-CREATION.md`](../SKILL-CREATION.md).
