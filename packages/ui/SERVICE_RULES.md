# UI package rules

- `@agentrail/ui` is the shared Agentrail design-system package for web UI only.
- Components are built with shadcn/ui patterns on Radix primitives.
- Generic components receive product copy through typed props or children;
  they do not embed application headings, error messages, or action labels.
  Reusable component-owned accessibility defaults belong in named local copy
  objects and remain overridable by consumers.
- Current tokens in `src/styles/globals.css` and existing component variants
  define the visual baseline. Adopt designer specifications when supplied and
  approved; do not invent alternate brand palettes in apps.
- The Agentrail sidebar uses rail-and-panel navigation built from shared shadcn
  primitives.
- Shared feedback components own presentation; callers supply product copy and
  actions. Empty and error states are `EmptyState`, `TableState`, or
  `ErrorState`. `Empty` primitives stay inside this package. Preserve semantic
  headings and landmarks. `ErrorState` renders a page heading (`h1`); the
  consuming route owns its `main` landmark.
- Keep vendor styling utilities (`class-variance-authority`, `tailwind-merge`) inside this package.
- Shared UI receives data, pending/error state, copy, and callbacks from consumers.
  Do not import application/domain API modules, Axios, TanStack Query, AuthKit,
  database code, or server-only configuration.
- Export components through package `exports`; apps import from `@agentrail/ui/components/*`.
  A screen uses that component. It does not redraw a button, chip, badge, pill,
  delta, tag, or icon button with its own classes.
- `Table` separates rows with a horizontal rule only. It does not draw vertical
  column dividers, and a screen does not add them on cells.
- Keep components focused on presentation. Compose accessible primitives and
  explicit variants; domain behavior, API calls, and cache ownership stay in apps.
- Use strict types and readable conditions. Do not add unchecked assertions,
  non-null shortcuts, or universal components for hypothetical reuse.
- Verify touched text, controls, and focus indicators in both themes. Use shared
  semantic tokens rather than application-specific palettes or styling forks.
- The app owns theme selection and one toast host; this package only renders
  notifications with the supplied theme. Correctable form errors belong inline.
- Follow [the web agent map](../../apps/web/AGENTS.md) for skill routing and
  verification. UI has lint and typecheck scripts. Verify integration through
  the consuming web build. Browser checks require approved dogfood scenarios.
