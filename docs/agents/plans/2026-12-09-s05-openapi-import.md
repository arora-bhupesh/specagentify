# S05: OpenAPI import with preview and safe re-import

Story: `.claude/plans/stories/s05-openapi-import.md`. Decisions: D8 (diff keyed on
`sourceOperationRef`), D9 (base ⊕ enrichment ⊕ overrides), D17, D18.
Builds on S03 (`@specagentify/tool-engine`) and S04 (outbox jobs).

## Context

Users import an OpenAPI 3.0/3.1 or Swagger 2 spec into a project, from an
upload, a URL or pasted JSON/YAML. They see what will be added, changed or
removed, pick which operations to take, and confirm. Re-importing never
destroys user edits or history: removed operations become deprecated and
disabled. This fixes legacy W5, W9, W10, W14 and W22.

## Decisions (deviations from the story are marked ✱)

1. **Two phases, persisted preview.**
   - `POST …/imports/preview` loads, parses and normalises the spec, then stores
     it in S3 as `specs/<projectId>/<sha256>.json` (normalised, not
     dereferenced, so it stays plain JSON).
   - It runs `generateTools` and `lintTool`, diffs against the project's tools,
     and saves an `ImportPreview` row (diff summary, `baseToolsVersion`,
     expires in 30 min).
   - Preview is always synchronous. ✱ The tool engine caps a spec at 2,000
     operations.
2. **Commit is a job.** ✱ `POST …/imports/:previewId/commit` (Idempotency-Key
   required):
   - stores the choices (`excludeRefs`, `enableNewTools`) on the preview;
   - enqueues `import.openapi-commit.v1` with input `{ previewId }` and
     returns the Operation.
   - The worker re-loads the spec from S3, regenerates the tools
     (deterministic), and applies the diff in one transaction via
     `ctx.once('apply')`.
   - The UI follows the Operation's progress.
   - If tools changed since the preview (`toolsVersion` ≠ `baseToolsVersion`)
     or the preview expired, the job fails non-retryably with a "re-run
     preview" hint.
   - A per-project `pg_advisory_xact_lock` guards both the commit request
     (another import QUEUED or RUNNING → 409 `IMPORT_IN_PROGRESS`) and the
     apply step.
3. **Sources.**
   - **upload:** the existing presign endpoint, plus a server-side `getObject`
     capped at 10 MB. The key must start with `workspaces/<activeWs>/uploads/`,
     otherwise 404; this blocks reading another tenant's objects.
   - **url:** SafeHttpClient with no `projectId`: private and metadata IPs are
     blocked, 10 MB cap, `purpose: 'spec.fetch'`.
   - **paste:** ✱ capped at 1 MB by the global JSON body limit; the UI points
     larger specs to upload.
4. **Parsing hardening.**
   - JSON via `JSON.parse`. YAML via `yaml` with `maxAliasCount: 100`, core
     schema, unique keys, custom tags rejected.
   - A post-parse walk rejects nesting depth > 64 and more than 2 M nodes, and
     drops `__proto__` / `constructor` / `prototype` keys.
   - The document must have `openapi` 3.x or `swagger` 2.0 and `paths`.
5. **`$ref` handling.** `@apidevtools/json-schema-ref-parser` (CommonJS check)
   dereferences internal refs only. ✱ External refs are always off; they show
   up as tool-engine `unresolved_ref` diagnostics, and the external-ref flag is
   dropped. Circular refs are left to the engine, which cuts the cycles.
6. **Diff** (`import-diff.ts`, pure). Keyed on `sourceOperationRef`:

   | Case                   | Result                                                                                     |
   | ---------------------- | ------------------------------------------------------------------------------------------ |
   | New ref                | added                                                                                      |
   | Same `contentHash`     | unchanged (no write)                                                                       |
   | Different hash         | changed: replace `base`, keep `overrides`, `enabled` and `enrichment` (S15 marks it stale) |
   | Missing ref            | removed: `deprecated`, disabled, `removedFromSpecAt`                                       |
   | Ref back after removal | reappeared: clear `removedFromSpecAt`, restore `enabled` from `enabledBeforeRemoval`       |

   For changed tools the diff lists the field names that differ (stable-JSON
   comparison of top-level base fields).

7. **Name collisions with existing rows.** Before writing, canonical and wire
   names taken by other refs (deprecated tools, manual tools in S06) get a
   suffix: `.<6hex>` from `sha256(ref)` for canonical names, `toWireName` for
   wire names. The result is reported in the preview.
8. **New tools are enabled** when `enableNewTools !== false`, the tool's
   `suggestEnabled` is true, it has no critical lint finding and it isn't
   excluded. Tools with a critical finding are created disabled with
   `quality.reviewRequired = true`.
9. **`servers[]`.** The loader extracts server URLs with defaults substituted
   for variables (capped at 10). The preview returns them; the Review step
   offers "Add as environment", which calls the existing environments API.
10. **Deferred.** ✱
    - Saved-URL update checks and `requireApprovalForDefinitionChanges` go to
      S21 (they need scheduled checks and notifications).
    - The full "what agents will see" wire diff goes to S06 (the field list is
      shown now).
    - Enrichment children go to S15.

## Data (migration `…_s05_openapi_import`)

- **`Tool`** (tenant): story fields plus:
  - `quality Json?` (`{ score, findings[≤20], reviewRequired }`)
  - `enabledBeforeRemoval Boolean?`

  FK project with `onDelete: Cascade`. Unique on
  `(projectId, sourceOperationRef)`, `(projectId, canonicalName)` and
  `(projectId, wireName)`.

- **`ImportPreview`** (tenant):
  - `id`, `workspaceId`, `projectId`, `createdById`
  - spec: `specSha256`, `objectKey`, `sourceKind`, `sourceUrl?`, `title?`,
    `version?`
  - computed: `diff Json` (refs and counts), `baseToolsVersion`
  - commit choices: `options Json?`, `committedAt?`, `operationId?`
  - `expiresAt`, `createdAt`
- **`SpecImport`** (tenant, history): as in the story, plus `previewId`.
- **`Project.toolsVersion Int @default(0)`**, bumped in every tool-changing
  transaction.
- `TENANT_MODELS` gains `Tool`, `ImportPreview` and `SpecImport`.
- Retention adds expired, uncommitted previews older than 1 day.

## API (`apps/api/src/imports/`)

| Route                                            | Permission       | Notes                                                                                         |
| ------------------------------------------------ | ---------------- | --------------------------------------------------------------------------------------------- |
| `POST /projects/:slug/imports/preview`           | `import:run`     | body `{ source: upload \| url \| paste }` (strict Zod); returns `ImportPreviewResponse`       |
| `POST /projects/:slug/imports/:previewId/commit` | `import:run`     | `@Idempotent()`; body `{ enableNewTools?, excludeRefs?[≤2000] }`; returns the Operation (202) |
| `GET /projects/:slug/imports`                    | `workspace:read` | history (keyset by `createdAt`)                                                               |
| `GET /projects/:slug/imports/:previewId`         | `workspace:read` | re-open a preview (Review step after navigating away)                                         |

- Presign: `presignUploadRequestSchema` gains an allowlist of content types
  (`application/json`, `application/yaml`, `application/x-yaml`, `text/yaml`,
  `text/plain`).
- `StorageService` gains `putObject` / `getObject(maxBytes)` and is exported.
  Integration tests override it with an in-memory store, so CI needs no S3
  (`createTestApp` gains an override hook).
- Errors: `IMPORT_IN_PROGRESS`, `PREVIEW_EXPIRED`, `SPEC_INVALID` (400, with
  the parse location), `SPEC_TOO_LARGE` (413), `SPEC_FETCH_FAILED` (422, maps
  OutboundRequestError codes to safe text).
- Audit: `import.previewed`, and `import.committed` with stats from the request.

### Code layout

- `imports/spec-loader.service.ts`: source → bytes → parsed document.
- `imports/spec-parse.ts`: pure parsing and hardening.
- `imports/import-diff.ts`: pure.
- `imports/import-preview.service.ts`
- `imports/import-commit.service.ts`: `apply(previewId)`, called by the handler
  and by tests.
- `imports/import-commit.handler.ts`: `@JobHandler`.
- `imports/imports.controller.ts`, `imports.module.ts`
- `ImportJobsModule` is registered in `main.worker.ts` via
  `WorkerModule.forRoot({ handlers })`.

## Shared

- `packages/shared/src/imports/import.schema.ts`:
  - `importSourceSchema` (a discriminated union);
  - preview response (diff counts plus capped item lists with
    `ref, wireName, method, path, tags, quality, changedFields`);
  - `servers`, `diagnostics[≤200]`, commit body, history item.
- `packages/shared/src/tools/tool.schema.ts`: `toolSummarySchema` (S06 extends
  it).

## Web (`apps/web/src/features/import/`)

- Route `/projects/:slug/import`. Buttons on the project overview and on the
  Tools placeholder.
- **Steps:**
  - **Source:** Upload (file input, accepts drops), URL, or Paste (textarea;
    JSON/YAML detection shown).
  - **Review:**
    - API title/version, count chips, a "No environment yet" warning, and
      "Add as environment" for each server;
    - a diagnostics list;
    - an operation picker grouped by tag with search, select all/none per
      tag, and a > 40 enabled-tools warning;
    - changed rows list their field names;
    - removed and critical tools carry badges.
  - **Done:** follows the Operation (progress, then a success summary or an
    error with a "Re-run preview" action), plus a link to Operations.
- No new dependencies. Vitest covers source detection, the picker, the
  commit payload, permissions and axe.

## Tests

- **Unit:**
  - parse hardening: YAML aliases, custom tags, depth, proto keys, Swagger 2,
    missing `paths`;
  - every row of the diff table;
  - collision suffixing;
  - enable rules;
  - preview-expired and tools-changed failures.
- **Integration** (in-memory object store):
  - the full flow: first import → re-import identical (no writes, all
    unchanged) → changed op keeps its override → removed op is deprecated and
    disabled → reappears → excluded refs;
  - YAML paste;
  - 5 MB upload spec;
  - a URL pointing at a private IP → 422;
  - an upload key from another workspace → 404;
  - oversized → 413;
  - concurrent commit → 409;
  - expired preview;
  - idempotent commit replay;
  - route inventory and tenant isolation for 4 routes.
- **Jobs:** the commit handler goes through `ImportCommitService.apply` in the
  integration test. Retry and dead-letter behaviour are already covered by S04.

## Verification

- `pnpm format:check`
- `pnpm turbo run typecheck lint test build`
- the API integration suite
- `pnpm audit --prod`
- **Manual:** compose up (LocalStack + RabbitMQ), run API, worker and web,
  import the Petstore YAML from a URL and from an upload, then re-import a
  modified copy.
- `docs/security` updates: new routes, `spec.fetch` egress, upload key
  scoping, YAML hardening (SEC-INPUT-07 moves to done), and a new TM row for
  reading other tenants' uploads.

## Rev 2: review outcome (supersedes the sections above where they conflict)

An independent edge-case and simplicity review found four real problems and
several simplifications.

### Correctness fixes

1. **Exponential schema walk.** Shared `$ref` targets form a graph whose
   branches converge on the same nodes. `transformSchema`/`plainCopy` only
   track ancestors, so a schema 32 levels deep with two references per level
   takes about 2^32 visits.
   - **Engine fix:** a node budget per walk, `LIMITS.maxSchemaNodes`, that
     truncates and reports a `schema_too_large` diagnostic.
   - **API fix:** any tool whose serialised `base` is over 1 MB is skipped with
     a diagnostic.
2. **Stable names.** Existing refs keep their stored `canonicalName` and
   `wireName` (on change and on reappear). Only new tools take generated
   names, re-suffixed against every name already used, deprecated rows
   included. This uses the engine's `uniqueCanonicalName` (now exported) and
   `toWireName`. Names that agents see never change on re-import, and no two
   tools can swap names.
3. **Apply timeout.** `ctx.once(step, fn, { timeoutMs })` in the S04 runner.
   The apply step runs with a 120 s timeout and inserts with `createMany`;
   parse, dereference, generate and lint happen before `once`.
4. **Poisoning on update.** A changed or reappearing tool with a critical lint
   finding is disabled and marked `reviewRequired`, and the preview shows it.

### Diff semantics

5. The reappear check runs before the "same hash" check. On reappear,
   `deprecated` follows the spec. The `removed` state is tracked only by
   `removedFromSpecAt`.
6. **`excludeRefs`:**
   - added: not created;
   - changed: keeps its old base and hash, so it shows as changed again next
     time;
   - removed: stays active;
   - reappeared: stays removed.
   - Any ref that isn't in the preview's diff → 400.

### Determinism, staleness and scoping

7. **Determinism.** The preview stores the generate options (`projectSlug`,
   `includeProjectPrefix`) and `TOOL_DEFINITION_SPEC_VERSION`. The worker uses
   those stored values, not the current project's, and fails if the engine
   version changed. The preview is generated from `JSON.parse(storedBytes)`,
   exactly as the worker does it. Lint runs without `allowedHosts`.
8. **Expiry** is checked only when the commit request arrives, never in the
   worker. A preview already committed under a different Idempotency-Key gets
   a 409.
9. **Staleness.** In the apply transaction:
   `SELECT "toolsVersion" … FOR UPDATE`. If it isn't the preview's base,
   `NonRetryableJobError('IMPORT_STALE')`. `toolsVersion` is bumped only when
   a row was written. A unique-constraint error (P2002) during apply is
   non-retryable. The request side keeps a short
   `pg_advisory_xact_lock(hashtext('import:'||projectId))` for the
   "already in progress" 409.
10. **Preview lookup** is scoped by `workspaceId` and by the `projectId` from
    the slug.
11. **Upload key** must match
    `^workspaces/<ws>/uploads/<uuid>-[A-Za-z0-9._-]{1,200}$`.
12. **No ref-parser library.** A small internal-only `#/…` dereferencer (about
    50 lines, no I/O possible) replaces it. External refs, file refs and URLs
    are left as `$ref`, so the engine reports `unresolved_ref`. Tests cover
    `/etc/passwd` and a metadata-IP URL.
13. **YAML:**
    - fail on `doc.errors` and `doc.warnings`;
    - `toJS({ maxAliasCount: 100 })`;
    - a single document only;
    - `RangeError` → `SPEC_INVALID`;
    - errors never echo spec text.

### Smaller choices

- **Data:**
  - Tool FK is composite `(projectId, workspaceId)`.
  - Specs live under `workspaces/<ws>/specs/<projectId>/<sha256>.json`.
  - Quality is stored as `qualityScore Int?` + `reviewRequired Boolean`;
    findings are recomputed on read.
- **API:**
  - Commit returns 202.
  - `GET` preview is deferred: the web app keeps the preview in route state.
  - History is the latest 50, with no paging.
- **Audit:** `import.committed` is recorded at request time with the preview
  counts. The worker writes `SpecImport` with the final stats.
- **Dependency:** `yaml` becomes a direct dependency of `apps/api` (its
  CommonJS export works under Jest). No other new dependencies.
