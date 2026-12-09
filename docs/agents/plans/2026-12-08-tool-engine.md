# Tool Engine (`@specagentify/tool-engine`) Implementation Plan

> **For agents:** Execute with `executing-plans`. Load stack skills per task
> (`typescript-standards`, `turborepo-monorepo`, `coding-standards`, `ponytail`).

**Goal:** A pure, deterministic library that converts a dereferenced OpenAPI
3.x / Swagger 2 document into MCP tool definitions, including the reversible
argument map (`argMap`) that lets the executor rebuild the HTTP request.

**Architecture:** One new workspace package, `packages/tool-engine`, with no
I/O, no Nest and no Prisma. It exposes `generateTools`, `buildHttpRequest`,
`resolveEffectiveTool`, `renderWireTool`, `shapeOutput`, `toWireName` and a
`lint` module. Every consumer (import S05, management S06, execution S09, MCP
server S11, enrichment S15) shares this single source of truth.

**Tech stack:** TypeScript (strict, CommonJS like `packages/shared`), Vitest,
fast-check (dev only). Runtime deps: none (uses `node:crypto` for sha256).

**Spec/design:** [Story S03](../../../.claude/plans/stories/s03-tool-engine-package.md)
(local, gitignored), legacy v1 spec `docs/spec/mcp-tool-definition.md`. The
tracked product spec v2 is produced by Task 11:
`docs/agents/specs/2026-12-08-mcp-tool-definition-v2.md`.

## Cross-package map

| Layer       | Paths                                                                         | Responsibility                 |
| ----------- | ----------------------------------------------------------------------------- | ------------------------------ |
| tool-engine | `packages/tool-engine/**`                                                     | everything in this plan        |
| shared      | _unchanged_                                                                   | S05+ will add Zod wire schemas |
| api/web     | _unchanged_                                                                   | no consumer until S05/S09/S11  |
| docs        | `.agents/STRUCTURE.md`, `.agents/repos/shared/SETUP.md`, `docs/agents/specs/` | boundary + spec                |

No API/web task: nothing consumes the package yet. The boundary (no I/O, no
Nest, no Prisma, apps never imported) is documented in Task 11.

## Global constraints

- **No I/O**: input is an already-dereferenced document object. Fetching and
  `$ref` resolution belong to the API (S05) via `SafeHttpClient`.
- **Dereferenced documents may contain object cycles.** Nothing may call
  `JSON.stringify` on raw input; all output must be cycle-free.
- **Untrusted input** (D18): every spec-derived string is sanitised (NFC,
  control + invisible characters stripped, whitespace collapsed, length caps).
  Keys `__proto__`, `constructor`, `prototype` are never copied or used as
  argument names or JSON-pointer tokens.
- **Deterministic**: same input → byte-identical output. Operations are sorted
  by `(canonicalPath, method)`; hashes use sorted-key canonical JSON.
- **Hard limits yield diagnostics, never crashes**: 2000 operations, schema
  depth 32, 500 properties per object.
- **Security-sensitive request building** (`buildHttpRequest`): path values are
  percent-encoded and `.`/`..` rejected; header values with CR/LF and
  forbidden header names rejected; no host/scheme control from arguments.
- Deviations from the story (explicit, recorded in the spec v2 history):
  1. Package is **CommonJS**, not ESM — it must be `require`d by the CJS Nest
     API and `jest`, exactly like `@specagentify/shared`.
  2. Recursive schemas are cut at the **first re-entry** of an ancestor (not at
     depth 8) — smaller and deterministic; depth cap 32 remains.
  3. `shapeOutput(outputWrap, body)` takes the wrap marker stored on the tool
     (`outputWrap: 'items' | 'result'`), because a wrapper schema cannot be
     told from a real object with an `items` property.
  4. Non-object output roots wrap as `items` (array) / `result` (scalar),
     matching v1 code; v1 spec text said `value` — spec v2 fixes the text.

## File map (`packages/tool-engine/`)

```text
package.json  tsconfig.json  vitest.config.mts
src/index.ts  types.ts  constants.ts  generate.ts
src/util/{json,text}.ts
src/naming/{inflect,resource,action,canonical-name,wire-name}.ts
src/schema/{clone,simplify,optimize-input,output,collect-params,request-body}.ts
src/args/{arg-map,pointer,serialize,build-http-request}.ts
src/description/{structured,render,wire-compact}.ts
src/safety/{safety,annotations}.ts
src/pagination/detect.ts
src/effective/resolve-effective-tool.ts
src/wire/{render-wire-tool,shape-output,definition-hash}.ts
src/lint/{index,quality,security,project,strings}.ts
test/fixtures/{petstore-3.0,petstore-swagger2,github-subset-3.1,recursive,form-and-multipart}.json
test/{generate,roundtrip,determinism,property,perf}.test.ts   (+ colocated unit tests)
```

---

### Task 1: Scaffold package

**Files:** Create `packages/tool-engine/{package.json,tsconfig.json,vitest.config.mts,src/index.ts}`.

- [ ] `package.json`: name `@specagentify/tool-engine`, `main/types` → `dist`,
      scripts `build|dev|lint|test|typecheck` as in `packages/shared`; devDeps
      `typescript`, `vitest` (same versions as shared), `fast-check@^3.23.2`,
      `@vitest/coverage-v8` (same major as vitest), `@types/node`.
- [ ] `tsconfig.json`: copy of shared's, `types: ["node"]`.
- [ ] `vitest.config.mts`: node env, coverage v8, thresholds lines ≥ 90 for
      `src/**`, `include: ['src/**/*.test.ts','test/**/*.test.ts']`.
- [ ] `pnpm install`; confirm `pnpm --filter @specagentify/tool-engine build`
      emits `dist/`.

**Verification:** `pnpm turbo run build typecheck --filter=@specagentify/tool-engine`.

### Task 2: Types, constants, utilities

**Files:** `src/{types,constants}.ts`, `src/util/{json,text}.ts` + tests.

- [ ] `types.ts`: `OpenApiDocument`, `JsonSchemaObject`, `HttpMethod`,
      `ToolOperation`, `ToolSafety`, `StructuredDescription`, `ArgBinding`,
      `GeneratedTool`, `Diagnostic`, `ToolMetadata`, `HttpRequestPlan`.
- [ ] `constants.ts`: `TOOL_DEFINITION_SPEC_VERSION = '2.0.0'`, limits,
      `MCP_TOOL_NAME_MAX_LEN = 64`, `MCP_WIRE_DESCRIPTION_BODY_MAX = 200`,
      `MAX_DESCRIPTION = 1024`, `MAX_POLICY_BLOCK_PER_TOOL`.
- [ ] `util/json.ts`: `isPlainObject`, `isDangerousKey`, `stableStringify`
      (sorted keys), `sha256Hex`.
- [ ] `util/text.ts`: `sanitizeText(s, max) → { text, strippedInvisible }`.

**Verification:** `pnpm --filter @specagentify/tool-engine test`.

### Task 3: Naming (`src/naming/**`)

- [ ] `inflect.ts` `toPlural` (small irregular/uncountable table).
- [ ] `resource.ts` `resourceFromPath`, `detectRpcVerb` (verb allowlist:
      trailing static segment after a template, POST/PUT/PATCH only).
- [ ] `action.ts` `deriveAction` (v1 rules).
- [ ] `canonical-name.ts` `buildCanonicalName`, `truncateDotName` (keeps project + action), collision suffix = first 6 hex of sha256(`sourceOperationRef`).
- [ ] `wire-name.ts` `toWireName(canonical, taken, seed)`.
- [ ] Tests: spec §5.3 table, anti-patterns, RPC (`POST /orders/{id}/cancel` →
      `shop.orders.cancel`), plural collapse (`/pet` & `/pets`), 64-char cap,
      collision stability.

**Verification:** `pnpm --filter @specagentify/tool-engine test naming`.

### Task 4: Schema pipeline (`src/schema/**`)

- [ ] `clone.ts` cycle-safe, limit-aware schema walker used by faithful and
      simplified paths (ancestor stack; depth 32; 500 properties; dangerous
      keys; text sanitising; `$ref` leftovers → diagnostic).
- [ ] `simplify.ts` strips `xml/example/examples/$schema`; `nullable` → type
      union; `allOf` merge; `oneOf/anyOf` branch titles; optional
      `simplifyUnions`; `readOnly` dropped on input, `writeOnly` on output.
- [ ] `optimize-input.ts` date-time inference, system-field stripping (create),
      `additionalProperties: false`.
- [ ] `collect-params.ts` OAS 3 + Swagger 2 params (path-level merge, cookie →
      diagnostic, `Authorization`/`Accept`/`Content-Type` header params ignored).
- [ ] `request-body.ts` pick JSON / form / multipart; Swagger 2 `body` and
      `formData`; `requestBody.required`.
- [ ] `output.ts` 200/201/202/203 → other 2xx → `default`; wrap non-object roots.
- [ ] Tests ported from v1 specs plus cycle, nullable, 3.1 (`type: [x,'null']`,
      `const`, `prefixItems`), `allOf`, `oneOf`, limits.

**Verification:** `pnpm --filter @specagentify/tool-engine test schema`.

### Task 5: Arg map + request builder (`src/args/**`)

- [ ] `arg-map.ts` builds `mcpInputSchema` and `argMap` together from params +
      body: argument-name sanitising (`^[A-Za-z0-9_.-]{1,64}$`), clash →
      `<in>_<name>`, flatten body only when object with properties (clash →
      `body_<name>`), else single `body` arg; `required` honours
      `requestBody.required`.
- [ ] `pointer.ts` RFC 6901 escape/parse/set with prototype-pollution guard.
- [ ] `serialize.ts` query/header/path/form styles (`form`, `simple`,
      `spaceDelimited`, `pipeDelimited`, `deepObject`, `explode`).
- [ ] `build-http-request.ts` `buildHttpRequest(tool, args, baseUrl)` →
      `HttpRequestPlan`; typed `ToolArgumentError` for missing/invalid args;
      multipart → `unsupported_content_type`.
- [ ] Tests: path encoding + `..` rejection, array/object query styles, header
      CRLF + forbidden names, flattened body round trip, nested pointer,
      missing required path param, base URL path prefix preserved, pointer
      `__proto__` rejected.

**Verification:** `pnpm --filter @specagentify/tool-engine test args`.

### Task 6: Description, safety, pagination

- [ ] `description/{structured,render,wire-compact}.ts` (v1 behaviour + RPC
      verb phrase, 1024 cap, ~200-char wire compaction, constraints moved to
      `selectionConstraints`).
- [ ] `safety/{safety,annotations}.ts` (`deriveToolSafety` incl. RPC,
      `toMcpAnnotations`, `formatSafetyPrefix`).
- [ ] `pagination/detect.ts` (`cursor|page|offset` styles from params and
      response, `maxResults` hint).
- [ ] Tests: 1024 cap, 200 compaction + constraints moved, annotation matrix
      (§9.3), prefix table (§9.4), pagination fixtures.

**Verification:** `pnpm --filter @specagentify/tool-engine test description safety pagination`.

### Task 7: Generate orchestration + fixtures

**Files:** `src/generate.ts`, `src/index.ts`, `test/fixtures/*.json`, `test/generate.test.ts`.

- [ ] `generateTools(doc, { projectSlug, includeProjectPrefix, simplifyUnions? })`
      → `{ tools, diagnostics }`; sorted, name-unique, `contentHash`, `wireName`,
      `outputWrap`, `suggestEnabled`, 2000-operation cap.
- [ ] Fixtures: petstore 3.0, petstore Swagger 2, GitHub-style 3.1 subset,
      recursive, form + multipart.
- [ ] Snapshot test per fixture (`toMatchSnapshot` committed).

**Verification:** `pnpm --filter @specagentify/tool-engine test generate`.

### Task 8: Effective tool + wire rendering

- [ ] `effective/resolve-effective-tool.ts` D9 layers with per-field
      provenance (`sources`).
- [ ] `wire/{render-wire-tool,shape-output,definition-hash}.ts`:
      `renderWireTool` (safety prefix + `[Deprecated]` + compact base + policy
      block cap, annotations, `_meta.specagentify` LLM tier + `_system` tier,
      example normalisation), `shapeOutput`, `definitionHash`.
- [ ] Tests: layer precedence and partial overrides, description chain order,
      `_meta` tiers, example flatten + system-field strip, hash stability.

**Verification:** `pnpm --filter @specagentify/tool-engine test effective wire`.

### Task 9: Lint module (D18)

- [ ] `lint/quality.ts`, `lint/security.ts`, `lint/project.ts`, `lint/index.ts`:
      `lintTool(effective, ctx?)` → `{ score, findings, recommendDisabled }`;
      `lintProject(tools)`.
- [ ] Rules: see story "Tool linting" (quality + poisoning heuristics:
      injection phrases, off-allowlist URLs, zero-width/bidi, base64 blobs,
      repetition; cross-tool: > 40 enabled, duplicate intents, `get` vs
      `search` ambiguity).
- [ ] Tests: one positive and one negative case per rule code.

**Verification:** `pnpm --filter @specagentify/tool-engine test lint`.

### Task 10: Robustness tests

- [ ] `test/roundtrip.test.ts` every fixture: each MCP argument in exactly one
      `argMap` binding; `buildHttpRequest(tool, exampleArgs)` yields the
      expected method/URL/headers/body (W1 regression).
- [ ] `test/determinism.test.ts` double-generate equality.
- [ ] `test/property.test.ts` fast-check: random OpenAPI fragments never throw;
      argMap round-trips.
- [ ] `test/perf.test.ts` 1,000-operation synthetic spec generates in < 2 s.
- [ ] Wire names match `^[A-Za-z0-9_]{1,64}$` and are unique per project.

**Verification:** `pnpm --filter @specagentify/tool-engine test`; coverage ≥ 90 % lines.

### Task 11: Docs + spec v2

- [ ] `docs/agents/specs/2026-12-08-mcp-tool-definition-v2.md` (v1 structure;
      add argMap, environments, layers, RPC naming, lint; version history 2.0.0).
- [ ] Update `.agents/STRUCTURE.md` (package row, boundary, dependency table)
      and `.agents/repos/shared/SETUP.md`.
- [ ] Tick the story file boxes and set S03 status in
      `.claude/plans/README.md`.

**Verification:** `pnpm format:check`.

### Task 12: Quality gate

- [ ] `pnpm turbo run typecheck lint test build`
- [ ] `pnpm format` then `pnpm format:check`
- [ ] `verification-before-completion`, then `agent-quality-gate` (runs
      `security-gate`). No commit/push (story README rule).
