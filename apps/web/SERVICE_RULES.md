# Web service rules

## Code ownership

- Routes compose screens and required server adapters; keep product interaction
  in its feature and backend integration in api/<domain>/.
- API modules own endpoint functions, query keys, query hooks, mutation hooks,
  and invalidation.
- Components own presentation and form interaction. Feature flow hooks coordinate
  domain mutations, session transitions, and navigation.
- Generic UI belongs in @agentrail/ui and receives domain data, copy, and callbacks.
  Check existing components before adding one. Do not add another UI library.

## Clean code

- Give each module one clear responsibility. Extract repeated policy or behavior;
  do not combine flows whose permissions or recovery semantics differ.
- Prefer composition and explicit variants to growing boolean-prop interfaces.
  Create abstractions and directories only for actual consumers.
- Use descriptive domain names, readable conditions, and early returns.
  Fix lint violations at their cause; do not suppress them.
- Validate unknown external input with shared contracts. Reuse contract types;
  do not substitute unchecked assertions or duplicate interfaces.
- Keep backend/database internals and server-only dependencies out of client code.

## State and forms

- TanStack Query owns fetched state; URL state owns shareable filters; React
  owns local interaction state. Do not mirror fetched entities in another store.
  Zustand requires an approved shared client-state need.
- React Hook Form and Zod own forms. Shared contracts supply reusable validation;
  the API remains the authority for permissions and business rules.
- Derive render values directly. Put user actions in handlers and external
  synchronization in effects with complete dependencies and cleanup.
- Refreshed server data updates pristine form values without overwriting dirty
  input or discarding pending-operation recovery.
- Keep transport, cache invalidation, and multi-step recovery out of components.

## Authentication and recovery

- Browser API traffic uses same-origin `/api/*`. Next streams the request and
  response to the API named by runtime `API_INTERNAL_URL`. Server-side API
  callers use the internal origin directly. The API owns authorization.
- Next owns credential actions, session, refresh, organization transition,
  and logout. The Core app uses local auth. The Cloud app supplies WorkOS
  AuthKit and its callbacks.
- Access tokens stay in memory; refresh credentials remain server-side.
  Treat NEXT_PUBLIC_* values as public. Never expose secrets in logs or artifacts.
- Each authenticated server entrypoint establishes its own authority.
  UI visibility and previous requests do not authorize a later action.
- Tenant-scoped cache identity and transition cleanup must prevent old-context
  responses from appearing under a new identity or organization.
- Preserve operation identity and recovery for pending/uncertain mutations.
  A lost response does not prove failure or authorize a new write.

## Copy and feedback

- A screen shows what its user acts on, and only the sections and controls
  the approved scope names: no history, log or detail panel nobody asked for,
  and no tooltip, helper text, badge or label the approved mock-up does not show.
  Audit facts — who created, changed or ended a record, and when — belong to
  the audit log and the admin panel, never to a customer page, and the API
  sends no field its screen does not show.
- **Zero filler, zero duplicate chrome:** Do not repeat the same metric across
  summary cards and the table/content below on the same page. Cut explanatory
  filler text; every section, column, and badge must earn its space for the
  user.
- **Never ship broken fallbacks or awkward pagination:** Never display raw
  fallback labels like `Unnamed product` when a product key/domain exists,
  never repeat `"Not enough runs yet"` across rows, and do not group rows
  inside paginated table pages where pagination cuts groups arbitrarily.
- **Surface complete domain signal:** For detail and result views (Executions,
  Analytics, Recommendations), audit every relevant backend data point against
  the screen so critical judgment or evidence fields are never silently omitted.
- **Strict single-page ownership across threads:** One thread owns one product
  page (`/executions`, `/analytics`, `/recommendations`). Never patch another
  page's UI unasked; hand cross-page issues to the owning thread.
- Keep user-facing text in typed feature copy modules, including accessibility
  labels and error/toast messages. Share genuinely common copy without creating
  one unstructured global strings file.
- An API refusal is shown in the API's own words: `ApiError.message`, through
  `errorMessage()`. The API writes it for the person reading it, so the screen
  does not swap it for its own text. Branch on `code` only where the screen
  behaves differently (a field to mark, a button to change), and place the
  same message there. Copy modules hold text only for what the API did not
  answer: no connection, an unreadable answer, a write whose outcome is
  unknown.
- Shared destinations live in lib/routes.ts. Name repeated protocol/domain
  constants; import paths, CSS classes, and framework literals need no wrappers.
- Expected form errors render inline and connect to controls accessibly.
  Each toast has one owner. Transport code never emits notifications.
- Keep request IDs in diagnostic error data, never in user-facing copy. Do not
  show raw failures (a stack, an exception's own text), swallow errors, or
  treat 403 as automatic logout.
- Loading, empty, error, and not-found states match their actual consumers.
  A pending read of backend data shows a `Skeleton` in the shape of the
  content that will replace it. A whole page uses `PageLoading` or
  `LoadingSkeleton` (table, form, or summary). The region has `role="status"`
  and the loading sentence is visually hidden. Cached content stays visible
  during a background refresh. A mutation's pending state stays on its control.

## Design constraints

- Use shared shadcn/Radix components and semantic Tailwind tokens.
  Preserve the approved palette; do not fork component styles inside features.
  A control that exists in `@agentrail/ui` is that component: do not redraw a
  button, chip, badge, pill, delta, tag, or icon button in a feature.
- A table is `Table` from `@agentrail/ui`. Rows are separated by horizontal rules
  only. Do not add vertical column dividers.
- A control that deletes or removes a saved record is red. On the page it is
  the danger button; in a menu it is a destructive item. The button that
  confirms that deletion inside a dialog is solid destructive. Ghost, link,
  secondary, and muted text are not delete controls.
- Light is the default; persist the explicit light, dark or system selection.
  Only an explicit System selection follows the operating system. Keep theme markup hydration-safe and one app toast host.
- Support widths >=1024px. Below that, show only the larger-screen notice,
  including recovery routes; hidden content and toasts cannot retain keyboard
  access. Sign-in, sign-up, password reset, and sign-in recovery stay usable
  below that width.
  This presentation gate does not replace authentication.
- Root error recovery owns its document, minimal light styling, and safe actions.
  It must survive failed providers/shared UI. Its copy stays dependency-free in
  copy/foundation.ts, and it preserves the same width constraint.
