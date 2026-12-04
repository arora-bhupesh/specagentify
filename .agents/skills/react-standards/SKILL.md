---
name: react-standards
description: >-
  React conventions for specagentify web SPA: components, hooks, state, basic
  a11y. Use when editing apps/web UI code.
---

# React standards (SPA)

Extends [typescript-standards](../../%5Bcommon%5D/typescript-standards/SKILL.md).
For React docs, see [react.dev](https://react.dev).

## When to use

**MUST** apply when creating or modifying React UI under `apps/web`.

## Scope

- `apps/web/src/**/*.{tsx,ts}` (adjust if src layout differs)

## Components

- Prefer function components.
- Colocate styles, tests, and small helpers with the feature when the repo
  adopts that layout.
- Keep components focused; extract when JSX or logic obscures intent.
- Props: explicit TypeScript types or interfaces; avoid prop drilling across
  many layers—use context or state library when the scaffold introduces one.

## Hooks

- Follow Rules of Hooks; only call hooks at top level of React functions.
- Custom hooks: `use` prefix; return stable shapes (tuple or object).
- Memoization (`useMemo`, `useCallback`, `memo`) only when measured or clearly
  needed—do not default-wrap everything.

## State

- Prefer local state; lift only when siblings need sharing.
- Server state (API data): use the project’s chosen data layer once scaffolded
  (fetch + cache pattern); keep loading and error UI explicit.

## Effects

- `useEffect` for synchronization with external systems—not for deriving state
  that can be computed during render.
- Clean up subscriptions and timers in effect return functions.

## Routing

- Match the router chosen at scaffold time (e.g. React Router).
- Route params and search params typed where possible.

## Accessibility (basics)

- Interactive elements: keyboard operable; use semantic HTML (`button`, `a`,
  `label`, `input`).
- Images: meaningful `alt` text; decorative images `alt=""`.
- Form fields: associated labels; announce errors in text, not color alone.

## Error handling

- Use error boundaries for route- or feature-level failures once the app shell
  exists.
- Show recoverable API errors with clear user messaging.

## API integration

- Call the backend via configured base URL (see `vite-spa`); do not embed
  business secrets in the client.
- Share DTO types with `packages/shared` where validation must match the API.

## Learnings

Repeatable UI gotchas → `.agents/repos/web/LESSONS.md` and promote into this
file or `references/`.
