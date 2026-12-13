# JobBoard website run: find gigs, Grok Build (ACP)

The first 554 lines of a scheduled run's stream, on a synthetic JobBoard site. The client was Grok Build (ACP), image `argus-test-runner/run-grok-build:test`, on GPT-6 Luna.

The ask was "Look for gigs for our agent on the JobBoard website". The agent drove the run's browser through the Playwright MCP server, which every agent image names `playwright`. The lines are as the runner stored them, kept at their `seq`, and cut after the /gigs snapshot's result.

An MCP call is its `use_tool`: `rawInput` is `{ tool_name: "playwright__browser_navigate", tool_input }`. Its completion's `rawOutput` is `{ type: "MCP", server_name, tool_name, output: { OkayOutput } }`, the server's text.

Captured for the readers that turn this client's MCP calls into steps, and the browser's own pages into what the done judgement reads. No key or token is in these lines.
