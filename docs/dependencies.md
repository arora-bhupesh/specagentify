# Dependencies

What every package in the workspace is for and where it is used. Update this
file in the same change that adds or removes a dependency.

**Runtime** = `dependencies` (ships with the app). **Dev** = `devDependencies`
(build, test and lint only).

Packages marked _indirect_ are not imported by name in our code but are still
required: a framework or tool loads them, or they are a peer dependency.

## Root (`package.json`)

| Package                  | Kind | What it does                                    | Used in                      |
| ------------------------ | ---- | ----------------------------------------------- | ---------------------------- |
| `turbo`                  | dev  | Runs workspace tasks with caching               | `turbo.json`, root scripts   |
| `typescript`             | dev  | Type checker / compiler                         | every `tsconfig.json`        |
| `eslint`                 | dev  | Linter                                          | `eslint.config.mjs`          |
| `@eslint/js`             | dev  | ESLint's recommended JS rules                   | `eslint.config.mjs`          |
| `typescript-eslint`      | dev  | TypeScript parser and rules for ESLint          | `eslint.config.mjs`          |
| `eslint-config-prettier` | dev  | Turns off ESLint rules that clash with Prettier | `eslint.config.mjs`          |
| `globals`                | dev  | Browser/Node global names for ESLint            | `eslint.config.mjs`          |
| `prettier`               | dev  | Code formatter                                  | `.prettierrc`, `pnpm format` |

## `apps/api` (NestJS)

| Package                                                            | Kind    | What it does                                                                                              | Used in                                                         |
| ------------------------------------------------------------------ | ------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `@nestjs/common`, `@nestjs/core`                                   | runtime | NestJS framework                                                                                          | everywhere under `src/`                                         |
| `@nestjs/platform-express`                                         | runtime | Runs Nest on Express                                                                                      | `src/main.ts`, `src/configure-app.ts`                           |
| `@nestjs/config`                                                   | runtime | Typed config from env vars                                                                                | `src/config/`, `src/app.module.ts`                              |
| `@nestjs/throttler`                                                | runtime | Rate limiting (120 req/min)                                                                               | `src/app.module.ts`                                             |
| `reflect-metadata`                                                 | runtime | _Indirect_: decorator metadata Nest needs (peer dep)                                                      | loaded by `@nestjs/core`                                        |
| `rxjs`                                                             | runtime | Observables used by Nest interceptors                                                                     | `src/common/idempotency/`, `src/common/request-context/`        |
| `helmet`                                                           | runtime | Security HTTP headers                                                                                     | `src/configure-app.ts`                                          |
| `jose`                                                             | runtime | Verifies Supabase JWTs (JWKS / HS256)                                                                     | `src/auth/`                                                     |
| `zod`                                                              | runtime | Request validation and env parsing                                                                        | `src/common/pipes/`, `src/config/env.ts`                        |
| `undici`                                                           | runtime | HTTP client with egress (SSRF) controls                                                                   | `src/common/net/safe-http-client.ts`                            |
| `@anthropic-ai/sdk`                                                | runtime | Claude client for AI suggestions and evals                                                                | `src/enrichment/llm/anthropic-client.ts`                        |
| `openai`                                                           | runtime | OpenAI and OpenAI-compatible client for AI suggestions and evals                                          | `src/enrichment/llm/openai-client.ts`                           |
| `@aws-sdk/client-s3`                                               | runtime | S3 client                                                                                                 | `src/storage/storage.service.ts`                                |
| `@aws-sdk/s3-request-presigner`                                    | runtime | Presigned S3 upload URLs                                                                                  | `src/storage/storage.service.ts`                                |
| `nestjs-pino`                                                      | runtime | pino logger wired into Nest                                                                               | `src/app.module.ts`, `src/common/logging/`                      |
| `pino`                                                             | runtime | JSON logger                                                                                               | used through `nestjs-pino`                                      |
| `pino-http`                                                        | runtime | _Indirect_: per-request logging (peer of `nestjs-pino`)                                                   | loaded by `nestjs-pino`                                         |
| `@opentelemetry/api`                                               | runtime | Tracing API (spans, trace ids)                                                                            | `src/common/net/`, `src/common/logging/`, `src/common/filters/` |
| `@opentelemetry/sdk-node`                                          | runtime | OpenTelemetry SDK                                                                                         | `src/telemetry.ts`                                              |
| `@opentelemetry/exporter-trace-otlp-http`                          | runtime | Sends traces to an OTLP endpoint                                                                          | `src/telemetry.ts`                                              |
| `@opentelemetry/instrumentation-http`                              | runtime | Traces incoming HTTP requests                                                                             | `src/telemetry.ts`                                              |
| `@opentelemetry/instrumentation-express`                           | runtime | Traces Express middleware                                                                                 | `src/telemetry.ts`                                              |
| `@opentelemetry/instrumentation-nestjs-core`                       | runtime | Traces Nest handlers                                                                                      | `src/telemetry.ts`                                              |
| `@prisma/instrumentation`                                          | runtime | Traces Prisma queries                                                                                     | `src/telemetry.ts`                                              |
| `@nestjs/schedule`                                                 | runtime | Cron and interval timers in the worker (6.x: the Nest 11, CommonJS line)                                  | `src/jobs/scheduler.service.ts`, `src/worker.module.ts`         |
| `amqplib`                                                          | runtime | RabbitMQ client (worker only)                                                                             | `src/messaging/`                                                |
| `amqp-connection-manager`                                          | runtime | Reconnecting AMQP connection and channels; 4.x because 5.x is ESM-only                                    | `src/messaging/broker-connection.ts`                            |
| `yaml`                                                             | runtime | Parses YAML specs (core schema, alias cap, no custom tags)                                                | `src/imports/spec-parse.ts`                                     |
| `@modelcontextprotocol/sdk`                                        | runtime | MCP server (low-level `Server`, web-standard Streamable HTTP transport) and the test client; pinned exact | `src/mcp/`, `test/integration/mcp.int-spec.ts`                  |
| `@specagentify/tool-engine`                                        | runtime | Workspace: OpenAPI → MCP tool definitions, naming, lint                                                   | `src/imports/`                                                  |
| `@specagentify/database`                                           | runtime | Workspace: Prisma client                                                                                  | services under `src/`                                           |
| `@specagentify/shared`                                             | runtime | Workspace: shared Zod schemas and types                                                                   | controllers and services under `src/`                           |
| `@nestjs/cli`                                                      | dev     | `nest build` / `nest start --watch`                                                                       | `package.json` scripts, `nest-cli.json`                         |
| `@nestjs/testing`                                                  | dev     | Builds Nest apps in tests                                                                                 | `test/integration/test-app.ts`                                  |
| `jest`, `ts-jest`                                                  | dev     | Test runner (unit + integration)                                                                          | `jest.config.cjs`, `jest.integration.config.cjs`                |
| `supertest`                                                        | dev     | HTTP assertions in integration tests                                                                      | `test/integration/`                                             |
| `pino-pretty`                                                      | dev     | Readable log lines when `NODE_ENV=development`                                                            | `src/common/logging/logger.config.ts`                           |
| `@types/express`, `@types/jest`, `@types/node`, `@types/supertest` | dev     | _Indirect_: type definitions                                                                              | used by `tsc`                                                   |

## `apps/web` (React + Vite)

| Package                                                                                                                                                         | Kind    | What it does                                           | Used in                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------ | -------------------------------------------------- |
| `react`, `react-dom`                                                                                                                                            | runtime | UI library                                             | everywhere under `src/`                            |
| `react-router-dom`                                                                                                                                              | runtime | Routing                                                | `src/app.tsx`                                      |
| `@tanstack/react-query`                                                                                                                                         | runtime | Server state, caching, mutations                       | `src/lib/query-client.ts`, `src/features/*/api.ts` |
| `@supabase/supabase-js`                                                                                                                                         | runtime | Supabase sign-in                                       | `src/lib/supabase.ts`                              |
| `react-hook-form`, `@hookform/resolvers`                                                                                                                        | runtime | Forms with Zod validation                              | `src/features/auth/`, `src/features/projects/`     |
| `zod`                                                                                                                                                           | runtime | Form and env validation                                | `src/config/env.ts`, `src/features/`               |
| `@radix-ui/react-dialog`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-label`, `@radix-ui/react-slot`, `@radix-ui/react-switch`, `@radix-ui/react-tooltip` | runtime | Accessible UI primitives (shadcn/ui)                   | `src/components/ui/`                               |
| `cmdk`                                                                                                                                                          | runtime | Command palette                                        | `src/components/ui/command.tsx`                    |
| `sonner`                                                                                                                                                        | runtime | Toasts                                                 | `src/app.tsx`, `src/components/`                   |
| `lucide-react`                                                                                                                                                  | runtime | Icons                                                  | `src/`                                             |
| `class-variance-authority`, `clsx`, `tailwind-merge`                                                                                                            | runtime | Tailwind class helpers (shadcn/ui)                     | `src/lib/utils.ts`, `src/components/ui/`           |
| `@specagentify/shared`                                                                                                                                          | runtime | Workspace: shared schemas, permissions                 | `src/`                                             |
| `vite`, `@vitejs/plugin-react`                                                                                                                                  | dev     | Dev server and build                                   | `vite.config.ts`                                   |
| `tailwindcss`                                                                                                                                                   | dev     | CSS framework                                          | `tailwind.config.js`, `postcss.config.js`          |
| `postcss`, `autoprefixer`                                                                                                                                       | dev     | _Indirect_: CSS pipeline run by Vite                   | `postcss.config.js`                                |
| `vitest`, `jsdom`                                                                                                                                               | dev     | Test runner and browser DOM                            | `vitest.config.ts`, `*.test.tsx`                   |
| `@testing-library/react`, `@testing-library/user-event`                                                                                                         | dev     | Component tests                                        | `*.test.tsx`                                       |
| `@testing-library/jest-dom`                                                                                                                                     | dev     | DOM matchers (`toBeInTheDocument`)                     | `src/test/setup.ts`                                |
| `@testing-library/dom`                                                                                                                                          | dev     | _Indirect_: peer of `@testing-library/react`           | —                                                  |
| `vitest-axe`, `axe-core`                                                                                                                                        | dev     | Accessibility checks in tests (`axe-core` is its peer) | `src/test/setup.ts`, `*.test.tsx`                  |
| `typescript`, `@types/react`, `@types/react-dom`                                                                                                                | dev     | Type checking                                          | `tsconfig.json`                                    |

## `packages/shared`

| Package      | Kind    | What it does                        | Used in          |
| ------------ | ------- | ----------------------------------- | ---------------- |
| `zod`        | runtime | API contracts shared by web and API | `src/`           |
| `vitest`     | dev     | Tests                               | `src/__tests__/` |
| `typescript` | dev     | Build and type checking             | `tsconfig.json`  |

## `packages/database`

| Package          | Kind    | What it does                                                       | Used in                         |
| ---------------- | ------- | ------------------------------------------------------------------ | ------------------------------- |
| `@prisma/client` | runtime | _Indirect_: runtime for the generated client in `prisma/generated` | `src/index.ts` (via generated)  |
| `prisma`         | dev     | Schema, migrations, client generation                              | `prisma/schema.prisma`, scripts |
| `typescript`     | dev     | Build and type checking                                            | `tsconfig.json`                 |

## `packages/tool-engine`

| Package               | Kind | What it does                                     | Used in                            |
| --------------------- | ---- | ------------------------------------------------ | ---------------------------------- |
| `vitest`              | dev  | Tests                                            | `src/**/*.test.ts`, `test/`        |
| `@vitest/coverage-v8` | dev  | _Indirect_: coverage for `vitest run --coverage` | `vitest.config.mts`, `test` script |
| `fast-check`          | dev  | Property-based tests                             | `test/property.test.ts`            |
| `typescript`          | dev  | Build and type checking                          | `tsconfig.json`                    |
| `@types/node`         | dev  | _Indirect_: Node type definitions                | used by `tsc`                      |
