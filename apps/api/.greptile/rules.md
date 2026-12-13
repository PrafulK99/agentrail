# apps/api review rules

Authority: [the API agent map](../AGENTS.md) and [the database agent map](../../../packages/db/AGENTS.md).
Import fences between `routes.ts`, `schema.ts`, `service.ts`, `repository.ts`,
and Inngest functions are ESLint-enforced; do not re-check them.

## Tenancy and access (P0 when violated)

- Organization-scoped queries filter by the resolved local `org_id` mapped from
  the authenticated WorkOS claim. Workspace-scoped queries filter by that
  `org_id` and the explicit `workspace_id`, even when the workspace id is
  globally unique. A missing scope predicate is a data leak.
- The only unscoped paths are the bounded exceptions in `packages/db/AGENTS.md`.
  They anchor on verified identity (subject, exact canonical email, exact
  external-auth id). Any new selector-based access path is a finding.
- `X-Org-Id` and `X-Workspace-Id` headers are never authorization context. A
  cross-organization or deleted workspace returns the same not-found shape as a
  nonexistent one; a response that lets existence leak is a finding.
- A WorkOS role claim is drift telemetry, never the per-request role authority.
  Any path where a token claim promotes local access is a finding. Roles are
  only `admin` and `member`.
- Tenant invariants enforced on every relevant mutation: a workspace belongs to
  exactly one organization; an active organization keeps at least one active
  admin and one undeleted workspace; a user self-creates at most one
  organization; a deleted workspace is unavailable to users, ingestion, and
  jobs while its history is retained. A mutation that can break one of these
  is P0.
- Identity bootstrap fetches the WorkOS user outside any transaction and fails
  closed on a canonical-email collision. A provider-side email change disables
  the local identity; it is never adopted automatically.
- An idempotency replay must never return a payload the caller is no longer
  authorized to see.

## Responses

- A route exists only for a screen, job or agent tool the approved scope
  names; one with no named caller is P1.
- A customer route's response carries only what its screen shows. A field
  holding an audit fact — `created_by`, an actor's email, `created_at`,
  `status_changed_at`, `status_changed_by` — in a customer response is P1;
  audit facts reach operators only through the admin panel's routes.

## Layering

- `index.ts` registers routes and feature-local plugins only.
- `routes.ts` binds a schema, calls one service function, and maps a domain
  outcome to a status code. Business branching, iteration over domain data,
  or direct query construction in a route is P1.
- Services own business rules and transaction scope, receive plain arguments,
  and return plain results or a domain-discriminated union
  (`{ kind: 'created' | 'replayed' | ... }`). A service returning a
  `statusCode`, or touching Fastify `request` or `reply`, is P1.
- Repositories contain Kysely queries only. Every function takes a
  `DatabaseExecutor` as its first argument. Business branching, network calls,
  pool creation, or commit/rollback ownership in a repository is P1.
- Inngest functions are entry adapters: parse the event with a Zod schema, call
  a service, return. Retriable side effects go in named steps. Business
  branching inside a function body is P1.
- Vendor SDKs (WorkOS, Inngest, notification providers) live in
  `src/adapters/` only. A service or repository importing one is P1.
- No generic `components/`, `shared/`, `utils/`, `helpers/`, or `managers/`
  directories; files are named for a business responsibility
  (`operation-lifecycle.ts`, not `store.ts`). `modules/health/` is the one
  routes-only exception and is not a template.

## Transactions and provider calls

- No `await` of a provider call, HTTP request, Inngest send, or long
  computation inside `db.transaction().execute(...)` (P1). Provider plus
  database writes follow the three-phase shape: short transaction reserving
  intent, provider call with no transaction open and a bounded adapter
  timeout, new short transaction validating current state, finalizing, and
  writing the audit fact.
- No concurrent queries on a transaction executor (P0).
- Never hold a transaction across an Inngest step boundary or durable wait.
- Retry only idempotent operations, with backoff, jitter, and a bounded
  budget. An ambiguous provider outcome on a non-idempotent operation is
  resolved by reading provider state, never by re-sending; treating it as
  failure or retrying blind is P1.

## Lifecycle field writes

- Status transitions use the shared pure `buildStatusChange`; deletions use
  `buildSoftDelete`. A hand-written status, `status_changed_at`,
  `status_changed_by`, `deleted_at`, or `deleted_by` write, or a partial
  lifecycle field set, is P1.
- Repositories expose explicit lifecycle mutations with an expected current
  status or deletion predicate. A generic entity or status update, a
  trigger-managed lifecycle, or a mutation without its expected-state
  predicate is P1.
- The service appends the audit event in the same transaction as the
  transition. A transition without its audit fact is P1.
- Supported mutable resources are soft-deleted, never hard-deleted. A read
  that can return soft-deleted rows where the surface excludes them is P1.

## Parse, don't validate

- Validate once at the boundary (Zod route or event schema) and pass typed
  values inward. A defensive re-check of what the type already proves, an
  `as` narrowing of a generated enum union, or a fallback ternary on a closed
  set is a finding.
- Outside data entering anywhere else (provider response, queue payload) is a
  boundary and gets its own schema at the adapter.
- Closed value sets are typed where produced. Error codes and provider
  dispositions are unions, not string constants.

## Performance

- One query for N rows (`where('id', 'in', ids)`), never a query per loop
  iteration (P1).
- Bulk writes are one statement per kind of change; a loop of single
  inserts or updates is P1.
- Selection, filtering, joining, counting, and sorting happen in SQL. Loading
  a broad set and filtering in JavaScript is P1.
- `selectAll()` where a clear subset of columns is used is a suggestion.
- Every list query is bounded; an unbounded `SELECT` is P1. A table a person
  pages by number reads `OFFSET`/`LIMIT` and a same-snapshot total through
  `readNumberedPage` in `src/domain/page-number.ts`, its rows and count built
  from one filtered query and ordered with an id tie-break; everything else
  (Load more, feeds, agent tools, anything unbounded) pages with the keyset
  cursor in `src/domain/keyset-cursor.ts`. `OFFSET` outside
  `readNumberedPage`, or a count built apart from its rows, is P1.
- A new filter or join column ships with its index in the same migration.
- Independent awaits run concurrently; sequential `await` in a loop over
  independent items is a finding unless the loop carries a scoped disable
  naming the reason. `Promise.all` over an unbounded array is P1; chunk it.
- Every outbound call has a bounded timeout.
- Pool ownership is solved in `packages/db`; feature code that creates a
  pool, adds overflow, or tunes timeouts is P1.

## Errors and observability

- A response's error is an `ApplicationError` with a stable public code: a
  deliberate answer's own, or the error handler's `InternalError`. The
  envelope carries only `code`, the error's message, and the API-owned
  `requestId`. A serializer, provider, or database error's own text crossing
  it is P1.
- A refusal's message is written where the problem is found, for the person
  who reads it. Lint checks only its form. A
  message that does not say what happened and what to do next, blames the
  reader, uses the system's own words, repeats what the client sent, or
  copies text another site already holds as a constant is P2. An answer that
  reports a state the client handles on its own, leaving the reader no step
  to take, says only what happened; that is not a finding.
- An error built from a caught one keeps it as `cause`, and a translation that
  must drop a value keeps the names (SQLSTATE, column, provider code and
  request id, HTTP status). Dropping those is P1.
- Only an error that is a deliberate answer to the client carries a status.
  A status-carrying error used for a failure of our own (a broken invariant, a
  rejected query, startup, a job, shutdown) is P1: those are named classes
  with no status and their own `name`, answered as an internal error.
- A client's mistake ends as a 4xx. A change through which one can end as a
  5xx is P1: a value that reaches a query unchecked (an integer without its
  column's maximum, an opaque token not checked against the form the API
  issues), an untranslated provider error on a request path, a handler that
  waits for the end of a response that can stay open.
- A failure answered as a value logs `{ err }` and is reported once
  (`app.reportFailure`, `reportException`) when only a person can fix it;
  provider errors keep the provider's own request id. A failure recorded only
  as a code on a row is P1.
- Log `{ err }` so name, message, stack, and cause are recorded. A caught
  error logged without the error object is P1.
- Provider and database errors are translated at their owning boundary before
  logging or reporting. Raw SQL parameters, PostgreSQL detail or hint,
  provider bodies, emails, tokens, or URLs attached to a logged or reported
  error is P1.
- Fastify `genReqId` is the single request identity; a second id is P1.
  Request and job ids reach logs from the work's correlation, which the logger
  adds to every line; passing them to a log call by hand, or writing an id
  into a message instead of a field, is a finding.
- Pino is the only logger; `console.*` in source is a finding. One completion
  record per ordinary route; probes emit none.
- Sentry captures unexpected failures once at the owning boundary. Capturing
  an expected 4xx or a readiness 503, capturing twice, or a reporting failure
  that changes the request or process outcome is P1.

## Configuration and lifecycle

- A new environment variable is optional with a safe default unless the PR
  states explicit approval to make it required. A boot-blocking validator on a
  timeout, pool size, or rate limit is P1.
- Do not validate or reject environment variables the application does not
  own; pass the value explicitly to the SDK instead.
- A configuration failure names the exact key and reaches stderr.
- Resources register cleanup with Fastify `onClose` where they are created;
  cleanup added to `server.ts` is a finding.
- No per-route `handlerTimeout`; routes share the cooperative deadline and
  cancellable work observes `request.signal`.
- `SIGINT` and `SIGTERM` share one idempotent shutdown budget; a second
  shutdown path, or a process exit from an ordinary request error, is P1.
- `/health` is dependency-free; `/ready` performs one `select 1`.
- Migrations never run at API startup. One `pg.Pool` and one Kysely instance
  per process, created only by `createDatabase`.
