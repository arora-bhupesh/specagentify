# S06: tool management (browse, inspect, edit, manual tools)

Story: `.claude/plans/stories/s06-tool-management.md`. Decision D9: the
effective tool is base ⊕ enrichment ⊕ overrides, rendered by tool-engine.
Builds on S05 (`Tool`, `Project.toolsVersion`, `reviewRequired`).

## Context

After an import, users need to see exactly what agents receive for each
tool, improve definitions without losing them on re-import, turn tools on
and off, and add endpoints that aren't in a spec. This replaces the legacy
1,082-line tools page (W16: no delete).

## Decisions (story deviations marked ✱)

1. **Overrides are the engine's `EditableLayer`.** Fields:
   - `description`, `intent`, `tags`, `safety` (partial)
   - `metadata.examples`
   - `argDescriptions` (per argument)
   - `deprecated`

   ✱ Raw input/output schemas can't be edited. That removes the whole
   `ARGMAP_MISMATCH` failure class (W1). Per-argument descriptions cover the
   real need. `null` in a PATCH resets a field to the layer below.

2. **Rename** is part of the same PATCH (`canonicalName`). The server derives
   the wire name with `toWireName`, checks both names are unique in the
   project (409 `TOOL_NAME_TAKEN`), and validates against the spec §5 name
   rule. Names live in the `Tool` columns; the effective tool takes them from
   the row. The UI warns that agents will see the new name.
3. **Effective and wire rendering.** One helper
   (`tools/effective.ts`) does
   `resolveEffectiveTool(base ⊕ row names, enrichment, overrides)` →
   `renderWireTool`. It serves the detail page now and S11's `tools/list`
   later, which satisfies "wire preview = what S11 serves".
4. **Lint on save.** The effective tool after the change runs through
   `lintTool`. A critical finding blocks saving: 400 `TOOL_DEFINITION_UNSAFE`
   with the finding messages. `qualityScore` is updated on every save.
5. **Review.** `reviewRequired` tools can't be enabled until someone with
   `tools:write` marks them reviewed (`reviewed: true` in the PATCH, after a
   clean lint). This completes the SEC-MCP-01 loop started in S05.
6. **Manual tools.** A strict shared schema:
   - `method`, `path` template, `summary`, `description?`;
   - params (name, in: path|query|header, required, type
     string|integer|number|boolean, enum?, description?) ≤ 50;
   - optional JSON body schema (object root, ≤ 64 KB);
   - optional `name`.

   The API builds a one-operation OpenAPI 3.0 document and runs
   `generateTools`, so the base and argMap are built exactly like an import.
   Path parameters must match the `{}` placeholders. `source=MANUAL`,
   `sourceOperationRef=null` (imports never match manual tools; their names
   are reserved, as in S05). `PUT …/manual` regenerates the base and keeps
   overrides.

7. **Delete is a hard delete with confirmation.** ✱ There is no trash: soft
   delete would complicate re-import matching and unique names.
   - Manual tools and removed imported tools: a confirm dialog.
   - A live imported tool needs `?force=true` and a type-to-confirm in the UI,
     because it comes back as "added" on the next import.
   - Bulk delete follows the same rules (forced deletes skip live imported
     tools unless `force`).
8. **Bulk.** `{ toolIds ≤ 500, action: enable | disable | delete, force? }` in
   one transaction. `enable` skips `reviewRequired` tools and reports them.
   Disable gets an Undo toast that re-enables the same ids.
9. **Concurrency.** `version` is required on PATCH/PUT. A mismatch returns
   409 `VERSION_CONFLICT` with `details.current` (the existing pattern). Every
   change bumps `tool.version` and `Project.toolsVersion` in one transaction.
10. **Quality.**
    - The detail Overview has a quality panel: score and findings recomputed
      with `lintTool` on the effective tool.
    - The list sorts by quality and has a "Needs attention" filter (score
      < 70 or review required).
    - ✱ No separate report page: the sortable, filterable list is the report.
11. **Deferred.** ✱
    - ⌘K "Go to tool" / "Disable tool": a palette extension, later.
    - "Run examples": needs execution (S09).
    - A visual body-schema builder: raw JSON for now.
    - Virtualisation is unnecessary: lists page at 50 with "Load more".
12. **Audit.**
    - `tool.definition_changed`: field names only, plus the rename from/to;
    - `tool.created` (manual), `tool.deleted`, `tool.reviewed`;
    - `tool.enabled_changed` with counts for bulk actions.

## API (`apps/api/src/tools/`)

| Route                                      | Permission       | Notes                                                                                                                                |
| ------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /projects/:slug/tools`                | `workspace:read` | `q`, `enabled`, `status` (active \| removed), `kind` (read \| write), `attention`, `tag`, `source`, `sort` (name \| quality), cursor |
| `GET /projects/:slug/tools/:toolId`        | `workspace:read` | summary + effective fields + layers + `sources` + `wirePreview` + quality findings + last import                                     |
| `PATCH /projects/:slug/tools/:toolId`      | `tools:write`    | `{ version, overrides?, enabled?, canonicalName?, reviewed? }`                                                                       |
| `POST /projects/:slug/tools/bulk`          | `tools:write`    | see decision 8                                                                                                                       |
| `POST /projects/:slug/tools/manual`        | `tools:write`    | Idempotency-Key optional                                                                                                             |
| `PUT /projects/:slug/tools/:toolId/manual` | `tools:write`    | `{ version, definition }`                                                                                                            |
| `DELETE /projects/:slug/tools/:toolId`     | `tools:write`    | `?force=true` for live imported tools                                                                                                |

- Shared: `packages/shared/src/tools/` with
  - `tool.schema.ts`: `toolSummarySchema`, `toolDetailSchema`, list query;
  - `tool-edit.schema.ts`: overrides patch, bulk, manual definition.
- Errors: `TOOL_NAME_TAKEN`, `TOOL_DEFINITION_UNSAFE`,
  `TOOL_REVIEW_REQUIRED`, `TOOL_DELETE_CONFIRM` (live imported tool without
  force).
- Every write goes through a `ToolMutation` helper: conditional
  `updateMany(id, workspaceId, version)`, bump `toolsVersion`, audit, all in
  one transaction.

## Web (`apps/web/src/features/tools/`)

- `tools-page.tsx` replaces the placeholder:
  - search, filters and sort;
  - a table with name, method/path, safety badge, quality and enabled
    switch (permission-aware);
  - row checkboxes plus a bulk bar (enable, disable with Undo, delete with
    confirm);
  - empty state → Import.
- `tool-detail` sub-routes (NavLink tabs, no new dependency):
  - **Overview:** wire preview JSON + rendered description + quality panel
    - review banner;
  - **Input:** schema tree with editable argument descriptions;
  - **Output:** schema tree;
  - **Edit:** description, intent, tags, safety, rename with warning;
  - **Layers:** per-field source + reset;
  - **History:** last import.
- `manual-tool-page.tsx`: params table plus a raw JSON body.
- Shared `schema-tree.tsx`.
- Each page stays under 300 lines, with smaller components.

## Tests

- **Unit (API):**
  - effective/wire helper equals tool-engine;
  - manual definition → OpenAPI → argMap for path + query + body;
  - override patch merge and reset;
  - rename validation;
  - lint blocking.
- **Integration:**
  - list filters and sort;
  - override + reset;
  - a re-import keeps edits (one e2e);
  - rename conflict;
  - critical override blocked;
  - review then enable;
  - manual create/edit;
  - delete rules (force);
  - bulk with review skip;
  - version conflict;
  - viewer 403;
  - route inventory and tenant isolation for 7 routes.
- **Web:** list (filters, bulk, permission-disabled), detail tabs, edit +
  version conflict, reset, manual form validation, axe.

## Verification

- `pnpm format:check`, the turbo pipeline, the integration suite, audit.
- Manual: import Petstore in the running app, edit and rename a tool,
  re-import, and check the edit survives in the wire preview.
- Docs: threat model routes, checklist (SEC-MCP-01 → done), audit actions,
  API SETUP section.

## Rev 2: review outcome (supersedes the sections above where they conflict)

### Correctness and security

1. **Long override descriptions survive on the wire.** In tool-engine's
   `compactDescription`, the `structuredDescription` path is taken only when
   the description _is_ the rendered structured description. Otherwise a
   long user description is truncated, never replaced. Covered by an engine
   test.
2. **`enabled` has one source of truth: the `Tool.enabled` column.**
   - `enabled` is removed from `EditableLayer`/overrides; the strict Zod
     schema rejects it.
   - The effective helper sets `enabled` from the column.
3. **Safety can only get stricter.**
   - `readOnly`, `operation` and `allowedOperations` come from the HTTP
     method and are not editable.
   - Overrides may set `requiresConfirmation: true`, `idempotent`, and a
     lower `maxResults`, nothing else.
4. **Lint gating is relative.**
   - A save is blocked only by critical findings that are new compared with
     the effective tool before the change.
   - `reviewed: true` is allowed while findings remain; the finding codes are
     audited.
   - S05 import-commit now computes `reviewRequired` for changed and
     reappeared tools from base ⊕ enrichment ⊕ overrides, so a reviewed tool
     isn't re-flagged forever.
5. **Scoping.** Every read and write is scoped by
   `(id, workspaceId, projectId-from-slug)`, bulk included. Ids that aren't
   found are reported. The `toolsVersion` bump targets that project.
6. **Manual tools** (`manual-tool.ts`, pure):
   - The path must start with `/`. It can't contain `?`, `#`, whitespace,
     `//` or `..` segments, and its `{}` placeholders must equal the path
     params exactly.
   - Header names must be RFC token characters. These are denied: host,
     cookie, authorization, content-length, transfer-encoding, connection,
     `proxy-*`, `x-forwarded-*`.
   - The body schema needs an object root, ≤ 64 KB, no `$ref`, and passes
     through `harden` (depth and prototype keys).
   - Names run through `uniqueCanonicalName`/`toWireName` against the
     project's names.
   - The new tool is linted; enabled = `suggestEnabled && !reviewRequired`.

### Rules for names, overrides and listing

7. **Names.**
   - A user-given name or rename excludes the tool's own names from the
     taken set.
   - It returns 409 `TOOL_NAME_TAKEN` if either name is taken or the wire
     name would need a suffix.
   - P2002 maps to the same error.
   - The canonical-name rule follows spec §6.
8. **Override limits.**
   - Tags: at most 20, each ≤ 100 characters from `[\w .:/-]`.
   - Intent: `^[a-z0-9_.-]{1,120}$`.
   - `metadata` is limited to `examples`: at most 5, each ≤ 4 KB and
     validated against `mcpInputSchema`.
   - Description: at most `MAX_DESCRIPTION` characters.
   - The whole overrides document: ≤ 32 KB.
   - `argDescriptions` keys must exist in `mcpInputSchema.properties`. Keys
     orphaned by a later import or edit are shown in the UI.
   - PATCH uses JSON merge-patch semantics (`null` resets, including a single
     argument description).
9. **List.** SQL-only filters: `q`, `enabled`, `status`, `kind` (derived from
   the `method` column), `reviewRequired`, `source`. Sort by name, or by
   quality (nulls last, then id). The tag filter and the "attention" filter
   are dropped.
10. **Bulk.**
    - Each tool's `version` is incremented.
    - Audit records counts only, never id lists (4 KB metadata limit).
    - Enabling a removed tool is refused (it would be overwritten when the
      operation reappears).
    - Bulk delete covers only deletable tools.

### Simplifications

11. **Delete** applies only to manual tools and imported tools that the spec
    no longer contains. There is no force flag. A live imported tool can be
    disabled instead; deleting it would make it return as "added" on the
    next import with its edits lost.
12. **Detail tabs: three, not six.**
    - **Overview:** wire preview, quality panel, review banner, a "last
      import" line.
    - **Schema:** input and output trees; argument descriptions are editable
      here.
    - **Edit:** each field shows its source (generated, enrichment,
      override) with a reset button, which replaces the Layers tab.
13. **Requests.** Manual create needs no Idempotency-Key. Toggling a tool
    makes a pending import preview stale (409 at commit); the UI copy says
    "run the preview again".
