# Agentrail API map

Fastify modular monolith. This file is the canonical API agent contract;
`apps/api/CLAUDE.md` imports it — edit content here.

## Feature module layout

Every feature is a directory under `src/modules/<feature>/`. Layering is
fixed: routes call a service, a service calls repositories. File count is not
fixed — add a file when the feature has content for it. A feature whose logic
outgrows one `service.ts` splits into command-per-file modules over a shared
context; `modules/invitations/` is the worked example.

```text
modules/<feature>/
├── index.ts       # encapsulated Fastify plugin; registers routes, nothing else
├── routes.ts      # HTTP only
├── schema.ts      # Zod request and response schemas for these routes
├── service.ts     # business rules, orchestration, transaction scope
└── repository.ts  # Kysely queries only
```

The import boundaries between these files (and for Inngest functions, which
are entry adapters like routes) are enforced by `no-restricted-imports` fences
in `eslint.config.mjs` — the lint error tells you the fix.

## Rules no machine can check

- Organization-scoped queries filter by the resolved local `org_id` mapped
  from the authenticated WorkOS claim; workspace-scoped queries filter by both
  that `org_id` and explicit `workspace_id`, even when the workspace
  identifier is globally unique. A missing scope predicate is a data leak.
  The bounded exceptions (identity bootstrap, pending invitations, ingestion
  keys, provider reconciliation, …) are listed in [the database rules](../../packages/db/AGENTS.md) —
  never generalize them into selector-based access.
- Services return domain outcomes (`{ kind: 'created' }`), never status
  codes; routes own the HTTP mapping.
- Vendor SDKs stay in `src/adapters/`; services and repositories never import
  them.
- No network calls or long computation inside
  `db.transaction().execute(...)`.
- Add a route only when the approved scope names the screen, job or agent
  tool that calls it. A customer route's response carries only the fields its
  screen shows, and never an audit fact — who created, changed or ended a
  record, their email, or when: those stay in `audit_events` and reach
  operators through the admin panel.

## Read before touching…

- Environment and startup settings: [`src/plugins/config.ts`](src/plugins/config.ts)
  and [`.env.example`](.env.example).
- Local authentication: [`src/modules/local-auth/`](src/modules/local-auth/)
  and [`src/modules/connected-app-auth/`](src/modules/connected-app-auth/).
- Behaviour only the hosted product has: an `ApiExtension`
  ([src/extensions/api-extension.ts](src/extensions/api-extension.ts)) and
  a port in `src/ports/`. The hosted application wires in its extension.
- A public route, or the tools agents use through MCP and the CLI:
  [src/modules/agent-tools/AGENTS.md](src/modules/agent-tools/AGENTS.md) and
  the `agent-surface` skill

## Before handing back

Run `typecheck` and `lint` for this package, the test files you touched, plus any
integration test covering a boundary you changed. Use
`pnpm --filter @agentrail/api exec vitest run <path>` for a single test file.
