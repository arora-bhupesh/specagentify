# Third-party notices — `.agents` workflows

Several workflow skills under `.agents/skills/` are **adapted from**
the [Superpowers](https://github.com/obra/superpowers) project (MIT License).

Copyright (c) 2025 Jesse Vincent and Superpowers contributors.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Adapted skills (derivative, specagentify-specific)

- `using-agent-skills` (from `using-superpowers`)
- `brainstorming`
- `writing-plans`
- `executing-plans`
- `verification-before-completion`
- `systematic-debugging`
- `finishing-development-branch`

Stack skills (e.g. `react-standards`, `nestjs-standards`) are original to
specagentify
unless noted otherwise in a skill file.

## UnitOneAI SecuritySkills (MIT)

Two security reference files are **adapted from**
[UnitOneAI/SecuritySkills](https://github.com/UnitOneAI/SecuritySkills) at
commit `70bc259bb01abb3015ad2ad859ad5253cbf0bcab`, under the MIT License (same
terms as reproduced above).

Copyright (c) 2025 UnitOne.ai

| Adapted file                                              | Source                                              |
| --------------------------------------------------------- | --------------------------------------------------- |
| `.agents/skills/security-gate/references/api-security.md` | `skills/appsec/api-security/api-top10-checklist.md` |
| `.agents/skills/security-gate/references/llm-top-10.md`   | `skills/ai-security/llm-top-10/SKILL.md`            |

The files are trimmed and rewritten for specagentify. Update them only by
re-reading the source at a new pinned commit.

## Ponytail (MIT)

`.agents/skills/ponytail/SKILL.md` is **adapted from**
[DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail)
(`skills/ponytail/SKILL.md`) at commit
`ebd8654c2c627f721eb8f9c0d1bd4090a29f9e10`, under the MIT License (same terms
as reproduced above).

Copyright (c) 2026 DietrichGebert

Changes: dropped `argument-hint`, added `When to use`, `Scope` and
`Precedence in this repo` sections. The rules body is unchanged.
