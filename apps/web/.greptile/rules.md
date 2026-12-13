# apps/web review rules

Authority: [the web service rules](../SERVICE_RULES.md) and [the web agent map](../AGENTS.md).
ESLint enforces the import fences for Axios, TanStack, backend internals, and
`fetch`. Run `pnpm --filter @agentrail/web test` for web tests. New tests follow
[the root test admission rule](../../../AGENTS.md).

## Ownership and transport

- Only `api/client.ts` owns transport. Request functions in `api/<domain>/`
  own endpoint, serialization, and runtime response parsing with shared
  contracts. Screens consume domain query and mutation hooks, never request
  functions or command executors.
- Query keys include every relevant identity, organization, workspace,
  resource, and filter dimension; a key missing a tenant dimension is P1.
  Hidden workspace UI does not remove its scope.
- Domain mutations own cache invalidation; a screen or dialog repeating it is
  P1. Late responses must not repopulate a newly selected context.
- No interceptor toasts, navigation, automatic 403 logout, or blind write
  replay. Only reads may replay once after a 401 refresh; mutations never
  retry automatically. A lost response is not proof of failure and never
  authorizes a new write; pending or uncertain mutations keep their operation
  identity and recover status before a conflicting replacement.
- Preserve HTTP status for empty or non-JSON error bodies and the safe
  `code` and `requestId`; never expose raw server or provider responses.

## Authentication

- Access tokens stay in memory; refresh credentials stay server-side. Any
  `NEXT_PUBLIC_*` value is public. A secret reaching a client component, a
  log, or a build artifact is P0.
- Each authenticated server entrypoint establishes its own authority. UI
  visibility or a previous request never authorizes a later action (P1).
- Tenant-scoped cache identity and transition cleanup must prevent
  old-context responses from appearing under a new identity or organization.
- The API is the authority for permissions and business rules; do not infer
  permissions from counts or client state.

## State, forms, and copy

- A page shows only the sections and controls its approved scope names. A
  history list, log, or "who did this, when" line nobody asked for is P1, and
  an audit fact (actor, email, created or ended time) on a customer page is P1.

- TanStack Query owns fetched state, URL state owns shareable filters, React
  owns local interaction state. Mirroring fetched entities into another store,
  or adding Zustand without an approved need, is P1.
- React Hook Form and Zod own forms with shared contracts. Refreshed server
  data updates pristine values without overwriting dirty input.
- User actions live in handlers; external synchronization lives in effects
  with complete dependencies and cleanup.
- User-facing text, including accessibility labels and error or toast
  messages, lives in typed feature copy modules; shared destinations live in
  `lib/routes.ts`. Request ids stay in diagnostic data, never in user copy.
- Expected form errors render inline and connect to controls accessibly. Each
  toast has one owner; transport code never emits notifications. Raw
  failures are never shown and errors are never swallowed.
- Loading, empty, error, and not-found states match their actual consumers.
  A pending read of backend data shows a skeleton in the shape of the content
  it replaces (`Skeleton`, or `PageLoading` / `LoadingSkeleton` for a page),
  with `role="status"` and the loading sentence visually hidden. A blank
  region or a visible "Loading…" line while that read is pending is P1.
  Cached content stays visible on a background refresh; a mutation's pending
  state stays on its control.

## Design constraints

- Shared shadcn/Radix components and semantic Tailwind tokens only. Forked
  component styles inside a feature, a raw palette value, or a new UI library
  is P1.
- Prefer composition and explicit variants; growing boolean-prop interfaces is
  a finding.
- Light is the default theme; explicit selection persists without following
  the operating system; theme markup is hydration-safe; one toast host.
- Every normal page, including recovery routes, requires a width of at least
  1024 CSS pixels and shows only the larger-screen notice below it. Sign-in,
  sign-up, password reset, and sign-in recovery stay usable below that width. Root
  error recovery owns its document, minimal light styling, and copy from
  `copy/foundation.ts`, and must survive failed providers and shared UI.
- Never edit generated `next-env.d.ts`.
