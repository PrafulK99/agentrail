# Web agent map

Paths below are relative to the repository root.
Read [the root agent map](../../AGENTS.md) and [the web service rules](SERVICE_RULES.md) before editing.

## Commands

Run from the repository root using .node-version and the root packageManager.

- Development server: pnpm --filter @agentrail/web dev
- Lint: pnpm --filter @agentrail/web lint
- Typecheck: pnpm --filter @agentrail/web typecheck
- Tests: pnpm --filter @agentrail/web test
- Production build: pnpm --filter @agentrail/web build
- Shared UI changes: also run @agentrail/ui lint and typecheck using pnpm --filter.
  UI has no build script; verify it through the consuming web build.

Run checks within the approved verification scope. Dependency builds must precede
checks that consume generated exports. Follow the verification rules below.

## Architecture

- app/: Next.js routes, layouts, and framework entrypoints; compose feature screens.
- features/<feature>/: screens, form interaction, copy, and multi-step flow hooks.
- api/<domain>/: endpoint functions, query keys, queries, mutations, invalidation.
- api/client.ts: shared Axios transport.
- lib/auth/: authentication/session adapters.
- lib/: shared application infrastructure with real consumers.
- packages/ui/: reusable presentation and design tokens.
- Empty and error states use `EmptyState` or `TableState` from `@agentrail/ui`. Do not compose `Empty` primitives in app code. A failure that replaces the route uses `ErrorState`.
- A control that exists in `@agentrail/ui` is that component. Do not redraw a button, chip, badge, pill, delta, tag, or icon button in a feature.

Read [the web service rules](SERVICE_RULES.md) before changing API integration
and [the shared UI rules](../../packages/ui/SERVICE_RULES.md) before changing shared UI.

## Skills

Canonical entrypoints are .agents/skills/<name>/SKILL.md.
Claude's .claude/skills/ entries link to the same files.
Read the entrypoint directly if automatic discovery is unavailable.

| Work                                                                  | Required skill              |
| --------------------------------------------------------------------- | --------------------------- |
| React/Next.js implementation or review, including hooks/data fetching | vercel-react-best-practices |
| Reusable component APIs, composition, or providers                    | vercel-composition-patterns |
| shadcn component implementation                                       | shadcn                      |
| Designing a screen or redesign from an inspiration (mock-ups)         | design-mockup               |
| UI/accessibility review                                               | web-design-guidelines       |
| Approved browser verification                                         | dogfood                     |
| PR or branch review                                                   | review-pr                   |

Read the linked rules applicable to the changed code.
Skill examples do not authorize changing Agentrail dependencies or architecture.
Keep installed upstream skills unchanged.
test-feature is for backend live boundaries; use dogfood for web browser testing.

## Workflow

- Present material assumptions and plan changes before implementation.
- Finish the scoped changes before acceptance testing. Approved diagnostic
  checks may run during implementation.
- Before testing, present checks/scenarios, target, authentication needs, and
  side effects for approval. Existing approval remains valid within that scope.
- Use available supported browser tools through dogfood; do not assume native
  app access, install tooling, or invent authentication setup.
- Apply review-pr's reviewer/validator workflow to each stacked PR separately.
  Present review findings before implementing new fixes.
- Report check results, unfinished changes, and blocked/untested scenarios.
  Static checks do not establish authenticated or end-to-end acceptance.
- Never edit generated next-env.d.ts. CLAUDE.md imports this agent map.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
