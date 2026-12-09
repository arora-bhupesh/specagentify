# S09: tool execution engine and "Try it" console

Story: `.claude/plans/stories/s09-tool-execution.md`. Fixes legacy W1 (body
fields sent as query), W7 (no response cap), W9 (no SSRF guard), W21 (execute
skipped validation) and W22 (base URL baked in). Unblocks S11 (MCP server),
S12 (activity) and S14 (hooks).

## Context

Every tool call, whether from an agent over MCP (S11) or a person in the
console, must:

- be validated before anything leaves the building;
- go to the right environment with the right credentials;
- be bounded (time, size, concurrency, a failing host);
- be recorded without leaking secrets.

Most building blocks exist already:

- `buildHttpRequest` and `shapeOutput` (tool-engine);
- `effectiveTool` (tools);
- `AuthResolver.resolve` (S07);
- `SafeHttpClient` with the per-project egress allowlist (D17), DNS-time IP
  checks, redirect and byte limits;
- project settings `requestTimeoutMs`, `maxConcurrentCalls`, `logPayloads`.

S09 is the pipeline that joins them, plus a minimal invocation ledger and
the web "Try it" tab.

## Decisions (deviations marked ✱)

### 1. Pipeline (`apps/api/src/execution/`)

`ExecutionService.execute(call)` takes:

- `caller: 'console' | 'mcp'`;
- `principal` (the S02 union: `user` or `apiKey`);
- `workspaceId`, `projectId`, `toolId`, `args`;
- optional `environmentId`;
- `confirmed?: boolean` (console only).

The steps, each a small pure or near-pure unit with its own tests:

1. **Load the tool.** One PK query, scoped by workspace and project. The
   effective tool and its compiled validator are cached in a bounded LRU
   (500) keyed `toolId:version`.
   - Missing tool → `NOT_FOUND`.
   - Disabled or removed from the spec → `TOOL_DISABLED`.
2. **Capability check.**
   - API keys: read-only tools need `mcp:tools:call:read`; anything else
     needs `mcp:tools:call:write`.
   - Console: mutating tools need `tools:write` and `confirmed: true`.
   - Otherwise → `SCOPE_INSUFFICIENT` / `CONFIRMATION_REQUIRED`.
   - "Read-only" = effective `safety.readOnly`.
3. **Validate args** with Ajv (`allErrors`, `strict: false`,
   `ajv-formats`). Args must be a plain object.
   - Failure → `ARGS_INVALID` with up to 20 `{ path, message }` issues.
   - Unknown args are rejected only if the schema says
     `additionalProperties: false`.
4. **Environment.** In order:
   1. the explicit `environmentId`, which must belong to the project;
   2. the key's pinned environment for this project;
   3. the project's default environment.

   With none → `NO_ENVIRONMENT`. An explicit environment that differs from
   the key's pinned one → `ENVIRONMENT_NOT_ALLOWED`.

5. **Build the request** with `buildHttpRequest(tool, args, env.baseUrl)`.
   `ToolArgumentError` → `ARGS_INVALID`.
6. **Credentials.** `AuthResolver.resolve({ workspaceId, projectId, toolId, environmentId })`.
   The merge (`header-merge.ts`):
   - auth headers and query values **win** over argument values with the
     same (case-insensitive) name;
   - `Authorization`, `Cookie` and `Proxy-Authorization` built from
     arguments are always stripped, so there's no token passthrough;
   - SafeHttpClient already forbids `Host`, `Connection` and
     `Transfer-Encoding`;
   - `CREDENTIAL_UNAVAILABLE` passes through (fail closed).
7. **Send** through `SafeHttpClient`:
   - `egress: { purpose: 'tool.call', workspaceId, projectId }`;
   - timeout from `settings.requestTimeoutMs`;
   - `maxResponseBytes` = 5 MB;
   - `Accept-Encoding: gzip, deflate, br`, decompressed with zlib
     `maxOutputLength` = 5 MB (zip-bomb safe) → `RESPONSE_TOO_LARGE`.

   Outbound failures map as follows:

   | Outbound failure                                                            | Code                   |
   | --------------------------------------------------------------------------- | ---------------------- |
   | `TIMEOUT`                                                                   | `UPSTREAM_TIMEOUT`     |
   | `RESPONSE_TOO_LARGE`                                                        | `RESPONSE_TOO_LARGE`   |
   | `BLOCKED_DESTINATION`, `EGRESS_DENIED`, `SCHEME_NOT_ALLOWED`, `INVALID_URL` | `OUTBOUND_BLOCKED`     |
   | `NETWORK_ERROR`, `TOO_MANY_REDIRECTS`                                       | `UPSTREAM_UNREACHABLE` |

8. **Parse** (`response-parser.ts`):
   - JSON content types → parsed, falling back to text when invalid;
   - `text/*`, XML, empty → text;
   - anything else → binary metadata `{ contentType, bytes }`, never
     inlined.
9. **Shape.** A non-2xx response → `UPSTREAM_HTTP_ERROR` with the status
   and a 2 KB body preview. For 2xx, `shapeOutput(outputWrap, body)` gives
   `structuredContent` when it fits the output schema.
10. **Record** (`InvocationRecorder`, below).

Pre and post hooks (S14) ✱ get no abstraction yet: S14 adds them at steps 3
and 9 when it has something to plug in.

### 2. Results, not exceptions

`execute` **returns**
`ExecutionResult { ok, output?, structuredContent?, error?: { code, message, details? }, http?: { status, durationMs }, request?: { method, url, headers }, invocationId }`
for every tool-level outcome: validation, environment, auth, upstream and
limits. It throws `AppException` only for "you can't address this"
(`NOT_FOUND`, permission). S11 maps a result to an MCP result (`isError`);
the console returns it with HTTP 200 ✱. The story's codes become typed
`ExecutionErrorCode` values in shared, alongside `SCOPE_INSUFFICIENT`,
`CONFIRMATION_REQUIRED`, `ENVIRONMENT_NOT_ALLOWED`, `UPSTREAM_UNREACHABLE`,
`UPSTREAM_UNAVAILABLE` (open circuit), `RATE_LIMITED` and
`CREDENTIAL_UNAVAILABLE`.

`UPSTREAM_AUTH_NOT_CONNECTED` waits for S08 (OAuth) ✱.

### 3. Redaction

- `request.url`: query values of auth parameters become `•••`.
- `request.headers`: auth header values and any credential-looking header
  name (the audit `SENSITIVE_KEY` regex) become `•••`.
- Responses never echo the resolved secret. A test injects distinctive
  secrets and greps every result, row and captured log line.

### 4. Robustness (in-process, per API instance ✱; S11/S12 can move them to Redis/DB)

- **Retries:** only `GET`, `HEAD` and `OPTIONS` (safe methods; `PUT` and
  `DELETE` are idempotent but not safe to repeat blindly against unknown
  APIs ✱).
  - Up to 2 retries on network errors, 502, 503, 504 and 429.
  - Backoff 200 ms × 2ⁿ + jitter, or `Retry-After` capped at 5 s.
  - Never beyond the call's overall deadline.
- **Circuit breaker per upstream host:** 5 consecutive failures (network,
  timeout, 5xx) open it for 30 s, then one half-open probe. While open →
  `UPSTREAM_UNAVAILABLE` with `retryAfterMs`. 4xx never trips it.
- **Bulkhead:**
  - per project: `settings.maxConcurrentCalls` in flight;
  - per API key: a fixed 10.

  Over the limit → `RATE_LIMITED` with `retryAfterMs: 1000` (no queueing).

### 5. Invocation ledger (`ToolInvocation`, minimal; S12 extends)

The story's model, with these differences:

- `caller` is an enum `MCP | CONSOLE`;
- `userId?` sits next to `apiKeyId?`;
- `environmentId?` sits next to `environmentName`.

Constraints:

- FKs: workspace (cascade) and project (cascade); `toolId` is a plain
  column (tools can be deleted).
- Added to `TENANT_MODELS`.
- `input` / `output` are stored **only when the project's `logPayloads` is
  on** ✱ (default off). Then:
  - keys matching `SENSITIVE_KEY` become `•••`;
  - each is capped at 16 KB (`*Truncated` flags).
- `errorMessage` is our curated message. The upstream preview is stored only
  with `logPayloads`.

`InvocationRecorder`:

- buffers rows and flushes every 500 ms or at 50 rows, with `createMany`;
- the buffer is bounded at 1,000; overflow drops the row and logs a warning
  with the dropped count;
- flushes on `onApplicationShutdown`;
- a write failure is logged and never fails the call.

The `invocationId` is generated up front, so the result can return it
before the row is written.

### 6. Console API

`POST /api/projects/:slug/tools/:toolId/execute`:

- permission `tools:write` (Editor+) ✱. Viewers can't make the platform
  call upstream with the project's stored credentials;
- body `executeToolRequestSchema { args: object, environmentId?: uuid, confirmed?: boolean }`;
- body limit is the app's existing JSON limit;
- not `@Idempotent`;
- a route inventory entry and a tenant-isolation case.

### 7. Web: Try-it tab (`apps/web/src/features/tools/try-it/`)

The tab sits in tool detail, next to Overview / Schema / Edit.

- **Form:**
  - top-level `string`, `number`, `integer`, `boolean` and `enum`
    properties become fields, with required markers;
  - anything else, or "Edit as JSON", uses a JSON textarea;
  - example presets come from `effective.examples`.
- **Environment select** (default first).
- **Run.** A mutating tool shows a confirmation dialog first and then sends
  `confirmed: true`.
- **Result:**
  - status badge, HTTP status and duration;
  - pretty JSON or text output;
  - the redacted request;
  - "Copy as curl" built from the redacted request;
  - error code → hint (`describeError`-style map).
- Viewers see the tab disabled with the usual `Can` explanation.
- Replay (S12) reuses the same panel with prefilled args. The panel accepts
  `initialArgs`.

### 8. Not in S09

- Per-tool rate-limit overrides.
- OAuth "connect" errors (S08).
- Hooks (S14).
- Activity UI (S12).
- Distributed breaker and bulkhead state.

## Data

Migration `…_s09_tool_invocations`: `ToolInvocation` + `InvocationCaller`
enum, indexes `(projectId, createdAt)`, `(workspaceId, createdAt)` and
`(toolId, createdAt)`.

## Tests

- **Unit:**
  - schema validator (cache, issue paths, non-object args);
  - environment resolver (all branches);
  - header merge (auth wins, passthrough stripped);
  - response parser (JSON / text / binary, gzip, bomb cap);
  - the error mapping;
  - retry policy (methods, `Retry-After`, deadline);
  - circuit breaker (open, half-open, close);
  - bulkhead;
  - redaction;
  - the recorder (batching, overflow, shutdown flush, failure isolation).
- **Integration** (`execution.int-spec.ts`): a fake upstream on 127.0.0.1
  (`OUTBOUND_ALLOW_PRIVATE=true` in the test env) that records requests.
  - `POST /pets {name:'Rex'}` → JSON body, no query (W1);
  - GET with path + query params; header params;
  - bearer, header, query and basic auth injected and winning over
    same-named args;
  - 4xx/5xx → `UPSTREAM_HTTP_ERROR`;
  - timeout; oversize; gzip;
  - invalid args never reach the upstream;
  - disabled tool;
  - staging → prod switch changes the host;
  - a host outside the allowlist → `OUTBOUND_BLOCKED`;
  - a mutating tool without `confirmed` → `CONFIRMATION_REQUIRED`;
  - a Viewer → 403;
  - invocation rows written (payloads only with `logPayloads`);
  - secrets never in results, rows or captured logs;
  - route inventory; tenant isolation.
- **Web:**
  - form generation;
  - JSON fallback;
  - mutating confirm;
  - result and error rendering;
  - copy as curl without secrets;
  - permission state;
  - axe.

## Rev 2: review outcome (supersedes the sections above where they conflict)

### Validation

1. **Ajv.** The engine emits 2020-12 keywords (`prefixItems`,
   `unevaluated*`, `$defs`, `dependentSchemas`), and spec patterns often
   aren't valid `u`-mode regexes. Use `Ajv2020` with these options:
   - `strict: false`, `allErrors`, `unicodeRegExp: false`, `logger: false`;
   - a `code.regExp` factory that falls back to match-all on an invalid
     pattern;
   - no-op OAS formats (`int32`, `int64`, `float`, `double`, `byte`,
     `binary`, `password`) plus `ajv-formats`;
   - boolean `exclusiveMinimum`/`exclusiveMaximum` (OAS 3.0) normalised
     before compiling.

   A schema that still fails to compile is cached as broken →
   `TOOL_SCHEMA_INVALID`. Only the compiled validator is cached (LRU,
   `toolId:version`); the effective tool is cheap to resolve.

2. **`ToolArgumentError` mapping.** `missing_required_arg` / `invalid_arg`
   → `ARGS_INVALID`; `invalid_base_url`, `unsupported_content_type` and
   others → `TOOL_MISCONFIGURED`.

### Authorisation

3. **Read-only is decided by HTTP method** (`GET`, `HEAD`, `OPTIONS`), the
   same rule the UI uses, not by the (overridable) safety hint.
   - API keys need `mcp:tools:call:write` for any other method.
   - The console requires `confirmed: true` for any other method, or when
     `safety.requiresConfirmation` is set. `confirmed` is a boolean set by
     the UI dialog, not a signed token ✱ (route already requires
     `tools:write`).
4. **API-key principals.**
   - `principal.workspaceId` must equal the call's workspace and
     `principal.projects` must contain the project; else `NOT_FOUND`.
   - Pinned-environment resolution is a unit-tested pure function; S11
     exercises it end to end.
   - A pinned environment can't be silently unpinned: deleting an
     environment that API keys pin → 409 `ENVIRONMENT_IN_USE` (closes an S10
     gap).

### Credentials and secrets

5. **Redirects.** `SafeRequest` gains `sensitiveHeaders?: string[]`; the
   executor passes the credential's header names, and they are dropped on
   cross-origin redirects like `Authorization`.
6. **Query auth can't be overridden.**
   - After `buildHttpRequest`, the final query is split into raw pairs.
   - Pairs whose decoded key equals an auth query name (case-insensitive)
     are dropped; this covers exploded objects.
   - Then the credential is appended, without re-serialising the other
     pairs.
   - Argument headers named like auth headers are dropped too, and
     `Authorization`, `Cookie` and `Proxy-Authorization` from arguments
     always are.
   - `content-type` and `accept-encoding` are set last.
7. **No secret echo.** Before anything is returned or recorded, every exact
   occurrence of each credential value is replaced with `•••`, in all its
   forms:
   - the raw secret;
   - the full header value;
   - the percent-encoded form;
   - the basic `user:pass` base64.

   This covers output, the error preview and request URL/headers. A shared
   `redactSensitive()` (extracted next to the audit guard) masks whole
   subtrees under sensitive keys for stored payloads.

8. **`CREDENTIAL_UNAVAILABLE`** (thrown by the resolver) is caught and
   returned as a result. No matching profile means no auth is sent. The
   _resolved_ environment id is passed to the resolver.

### Sending, retries and limits

9. **Retries and deadline.**
   - Each attempt passes `timeoutMs = deadline − now`.
   - A `Retry-After` longer than the remaining time isn't slept.
   - Bulkhead slots are released in `finally`.
10. **Breaker key and tripping.**
    - Keyed by `projectId + url.origin`, so one tenant can't trip another.
    - Trips only on network errors, timeouts and 502/503/504, counted once
      per call (not per retry).
    - The map is capped (LRU 1,000).
11. **Compression.** Send `Accept-Encoding: gzip` only.
    - `gunzip` uses `maxOutputLength` 5 MB; `ERR_BUFFER_TOO_LARGE` →
      `RESPONSE_TOO_LARGE`.
    - Other encodings → treated as binary.
12. **Bodies.**
    - HEAD, 204 and empty bodies → `output: null` with no
      `structuredContent`.
    - Text is decoded with the declared charset (`TextDecoder`, falling back
      to utf-8).
    - The 2 KB preview is cut on a code-point boundary.

### Recording and scope

13. **Recorder simplified ✱.** One awaited `toolInvocation.create` in
    `try/catch` per call. No buffer, so no overflow, shutdown-order or
    batch-FK problems; S12 batches if volume needs it.
    - `environmentId`, `apiKeyId`, `userId` and `toolId` are plain columns
      (no FK).
    - Truncated payloads are stored as `{ truncated: true, preview }`.
    - Sensitive-key masking also hits names like `nextPageToken`; that's
      acceptable and documented.
14. **Cut.**
    - The per-API-key bulkhead → S11.
    - `br` and `deflate`.
    - Effective-tool caching.
    - Integration cases for key-pinned environments → S11.
15. **Web input.** The JSON editor with example presets is the main input.
    Scalar fields are a convenience that writes into the same JSON (one
    source of truth).
