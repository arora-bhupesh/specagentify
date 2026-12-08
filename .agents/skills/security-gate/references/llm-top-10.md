# OWASP Top 10 for LLM Applications (2025) — review checks

> Adapted from UnitOneAI/SecuritySkills `skills/ai-security/llm-top-10/SKILL.md`
> at commit `70bc259bb01abb3015ad2ad859ad5253cbf0bcab` (MIT). Trimmed for
> specagentify. Reference only: load when the gate touches MCP, tool
> definitions, spec import/parsing, or LLM calls.

Upstream: <https://genai.owasp.org/llm-top-10/>

## Where LLMs meet specagentify

- **We serve tools to LLMs.** Tool names, descriptions and schemas come from
  tenant-imported OpenAPI specs and are read by the _client's_ LLM. Hostile
  text there is indirect prompt injection we deliver.
- **We relay upstream responses** to LLMs as tool results — another injection
  channel.
- **We act on LLM requests.** A tool call from an agent becomes a real HTTP
  call to a tenant's upstream API (excessive agency).
- **We may call LLMs** ourselves (enrichment proposals, evals): prompts, output
  handling and cost apply.

Core rule: LLM inputs and outputs cross trust boundaries. Controls must be in
code (validation, scoping, confirmation), not in prompt wording.

| ID    | Risk                             | Priority for us | Main check                                       |
| ----- | -------------------------------- | --------------- | ------------------------------------------------ |
| LLM01 | Prompt injection                 | **High**        | Tool definitions linted; upstream results capped |
| LLM02 | Sensitive information disclosure | **High**        | No secrets in prompts/tool output/logs           |
| LLM03 | Supply chain                     | Medium          | Pinned, scanned deps; no unsafe deserialization  |
| LLM04 | Data and model poisoning         | Low             | Reviewed imports; audited writes                 |
| LLM05 | Improper output handling         | **High**        | LLM output treated as untrusted input            |
| LLM06 | Excessive agency                 | **High**        | Least-privilege scopes; confirmation on writes   |
| LLM07 | System prompt leakage            | Medium          | No secrets or security rules in prompts          |
| LLM08 | Vector and embedding weaknesses  | Low (no RAG)    | Tenant filter if a vector store is added         |
| LLM09 | Misinformation                   | Medium          | AI proposals reviewed by a human before use      |
| LLM10 | Unbounded consumption            | **High**        | Per-key/per-tool limits; `max_tokens`; budgets   |

## LLM01 — Prompt injection

Direct (user text) and indirect (content the model reads: tool descriptions,
upstream responses, documents).

- [ ] Imported tool names/descriptions/schema text are linted for
      instruction-like text, hidden Unicode / zero-width characters and
      excessive length; flagged tools default to disabled until reviewed.
- [ ] Changes to an imported tool definition are a reviewed diff, not silent
      (rug pull).
- [ ] Upstream responses returned to agents are size-capped and structured;
      free-text stripping available via hooks where configured.
- [ ] When we build prompts: role-separated messages, untrusted content inside
      clear delimiters, never concatenated into system instructions.
- [ ] Any action an LLM requests passes a deterministic check (scope, policy)
      before it runs.

## LLM02 — Sensitive information disclosure

- [ ] No credentials, internal URLs or keys in prompts, tool descriptions or
      tool results.
- [ ] Tool results only include data the calling principal may see.
- [ ] Prompt/response and invocation payload logging is redacted, capped and
      access-controlled.

## LLM03 — Supply chain

- [ ] LLM SDKs and MCP libraries pinned and covered by dependency scanning.
- [ ] No `pickle`-style deserialization of untrusted artifacts.
- [ ] Third-party plugins/integrations vetted before adoption.

## LLM04 — Data and model poisoning

- [ ] Writes to anything an LLM later reads (tool catalog, policies, docs) are
      authenticated, authorized and audited.
- [ ] Content entering those stores is validated (format, length, lint).

## LLM05 — Improper output handling

- [ ] LLM output (ours or relayed) is never passed to `eval`, shell, raw SQL or
      used to build URLs/paths without validation.
- [ ] Web never renders LLM output as raw HTML (`dangerouslySetInnerHTML`);
      markdown is sanitized; CSP as defense in depth.
- [ ] LLM-proposed changes (e.g. enriched descriptions) are validated against
      the same Zod schemas as human input before saving.

## LLM06 — Excessive agency

- [ ] Agent credentials (API keys, OAuth tokens) are scoped to projects/toolsets
      and capabilities; a read-only credential can never call a mutating tool.
- [ ] Destructive tools are marked (`destructiveHint`) and can require
      confirmation; policies can block them.
- [ ] Calls run with the tenant's configured upstream auth only; agent tokens
      are never passed through upstream.
- [ ] Every tool invocation is logged with principal, tool and outcome.
- [ ] Hard limits on calls per request/session where we run loops.

## LLM07 — System prompt leakage

- [ ] System prompts hold behavior, not secrets or security rules.
- [ ] Prompts are built server-side only, never shipped to the browser.

## LLM08 — Vectors and embeddings

- [ ] If a vector store is introduced: authenticated, tenant-filtered queries,
      encrypted at rest. Otherwise `n/a`.

## LLM09 — Misinformation

- [ ] AI-generated content (enrichment proposals) is shown as a proposal and
      applied only after human review.

## LLM10 — Unbounded consumption

- [ ] Rate limits per API key, per tool and per workspace on `/mcp`.
- [ ] Every LLM call sets `max_tokens` and a timeout; inputs are size-checked.
- [ ] Per-workspace usage tracking and provider budget alerts for our LLM spend.

## Pitfalls

- Reviewing only prompt text, not the whole flow (import → catalog → client
  LLM → tool call → upstream → result).
- Treating "never reveal…" style instructions as controls.
- Forgetting tool permissions: enumerate every tool's blast radius.
