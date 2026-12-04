---
name: nestjs-standards
description: >-
  NestJS conventions for specagentify API: modules, validation, config,
  exceptions, shared DTOs. Use when editing apps/api.
---

# NestJS standards

Backend application structure for `apps/api`. See
[NestJS docs](https://docs.nestjs.com) for framework basics.

## When to use

**MUST** apply when adding or changing Nest modules, controllers, services, or
middleware under `apps/api`.

## Scope

- `apps/api/**`

## Layout (expected scaffold)

```text
apps/api/src/
  main.ts
  app.module.ts
  <feature>/
    <feature>.module.ts
    <feature>.controller.ts
    <feature>.service.ts
    dto/
```

Adjust to match the generated scaffold; do not invent parallel layouts without
updating this skill.

## Modules

- One feature per Nest module; export providers other features need.
- Import `ConfigModule` globally or per feature as the scaffold chooses.
- Keep controllers thin—delegate to services.

## Validation

- Enable `ValidationPipe` globally in `main.ts` (`whitelist`, `transform` as
  appropriate).
- DTO classes use `class-validator` decorators or align with Zod parsers from
  `packages/shared` if the project standardizes on Zod at the boundary.

## DTOs and shared types

- Wire shapes shared with the web client live in `packages/shared`.
- Nest DTOs may wrap or implement those shapes; avoid duplicating field lists in
  web and API separately.

## Configuration

- Read config via `@nestjs/config`; no scattered `process.env` except in config
  factories.
- Document required env vars in `apps/api/.env.example`.

## Errors

- Use Nest HTTP exceptions (`NotFoundException`, `BadRequestException`, …) with
  safe messages.
- Map unexpected errors to 500; log stack/details server-side.
- Consistent error body shape once defined in shared package—update all
  controllers together.

## Security

- Auth guards on protected routes; public routes explicit.
- Do not log tokens or passwords.

## Testing

- Unit-test services with mocked dependencies.
- E2E tests sparingly for critical HTTP paths once scaffold exists.

## Bootstrap

- `main.ts`: CORS as needed for `apps/web` origin in dev; graceful shutdown
  hooks when deployed.

## Learnings

API-specific invariants → `repos/api/LESSONS.md`.
