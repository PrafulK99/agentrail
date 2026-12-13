# Agent tools

One catalog of the operations an agent can perform, defined once for every
interface: the MCP server lists the tools, the CLI runs them as
`agentrail <area> <action>`, and the in-product assistant can call them. What
agents may and may not do is a product decision. Changing the catalog’s
capabilities needs product approval.

Read tools are in `catalog.ts` and write tools in `write-catalog.ts`, except
readiness's, both kinds, in `readiness-catalog.ts`, the public
leaderboard's in `leaderboard-catalog.ts`, and SDK setup's Local Runner's in
`sdk-catalog.ts`; each has a handler
(`handlers.ts`, `write-handlers.ts`, `readiness-handlers.ts`,
`leaderboard-handlers.ts`, `sdk-handlers.ts`, and `feedback-handlers.ts` for
feedback's tools)
that calls the
same services the routes call; the API refuses to start when a tool and its
handler do not match. The MCP server (`routes.ts`, `mcp-server.ts`) serves the catalog,
and the MCP Apps views built in [`packages/agent-views`](../../../../../packages/agent-views)
(`views.ts`).

`test/agent-tools.test.ts` enforces coverage (every public operation has a
tool or a decision in `coverage.ts`), names, hints, descriptions, input size,
and the committed `apps/api/agent-tools.json`; its messages are the rules. The
workflow for a route or tool change is the `agent-surface` skill.

## Rules no machine can check

- No tool returns a credential, key, or secret, even alongside other data:
  exclude the operation in `coverage.ts` and name the credential. One
  exception: `sdk_get_repo_plan` may return a
  linked browser source's public key (`ajp_…`), which that site's pages serve
  and which can only send that source's browser steps. No tool returns a
  source's secret (`ajs_…`), a hash key or a token.
- A description and every field description say only what the code makes
  true. Check each claim against the response schema of the operations the
  tool covers: an agent acts on it.
- Tools are task-shaped. Add an operation to an existing tool's `covers`
  before adding a tool per route.
- A `coverage.ts` reason is true and specific. `planned` means the spec
  approves the operation for agents and a pull request will bring its tool.
- A change that breaks agents using a tool is declared in
  `apps/api/agent-tools-changes.md`; CI fails on one that is not. Name it in
  the pull request description too.
- Setting a tool's `chat` needs product approval.
