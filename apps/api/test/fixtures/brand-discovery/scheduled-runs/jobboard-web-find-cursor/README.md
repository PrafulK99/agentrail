# JobBoard website run: find gigs, Cursor (`agent acp`)

The first 110 lines of a scheduled run's stream, on a synthetic JobBoard site. The client was Cursor (`agent acp`), image `argus-test-runner/run-cursor:test`, on Composer 2.5.

The ask was "Look for gigs for our agent on the JobBoard website". The agent drove the run's browser through the Playwright MCP server, which every agent image names `playwright`. The lines are as the runner stored them, kept at their `seq`, and cut after the call that opened /gigs completed.

An MCP call is a `tool_call` titled "MCP: tool", then a `tool_call_update` whose `rawInput` is `{ providerIdentifier, toolName, args }`. Its completion carries only `rawOutput: { success: true }`. Cursor's stream holds no MCP result text, so no page is read from it. This run stored no session transcript either.

Captured for the readers that turn this client's MCP calls into steps, and the browser's own pages into what the done judgement reads. No key or token is in these lines.
