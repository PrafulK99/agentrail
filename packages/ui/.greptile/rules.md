# packages/ui review rules

Authority: `packages/ui/SERVICE_RULES.md`.

- `@agentrail/ui` is presentation only: shadcn/ui patterns on Radix primitives,
  receiving data, pending and error state, copy, and callbacks from consumers.
  An import of an application or domain API module, Axios, TanStack Query,
  AuthKit, database code, or server-only configuration is P1.
- Generic components never embed product headings, error messages, or action
  labels. Component-owned accessibility defaults live in named local copy
  objects and remain overridable.
- Tokens in `src/styles/globals.css` and existing variants define the visual
  baseline. An alternate palette, a hardcoded color, or an app-specific
  styling fork is P1.
- Components are exported through the package `exports` map and consumed as
  `@agentrail/ui/components/*`.
- `class-variance-authority` and `tailwind-merge` stay inside this package.
- No unchecked assertions, non-null shortcuts, or universal components for
  hypothetical reuse. Explicit variants over boolean-prop growth.
- Preserve semantic headings and landmarks: `ErrorState` renders the page
  `h1`; the consuming route owns `main`. Touched text, controls, and focus
  indicators work in both themes.
- The app owns theme selection and the single toast host; this package only
  renders with the supplied theme. Correctable form errors belong inline.
- No web test runner is configured: do not request unit tests; verify through
  the consuming web build.
