# JobBoard website run: find gigs, Codex (`codex app-server`)

The first 70 lines of a scheduled run's stream, on a synthetic JobBoard site. The client was Codex (`codex app-server`), image `argus-test-runner/run-codex:test`, on GPT-6 Luna.

The ask was "Look for gigs for our agent on the JobBoard website". The agent drove the run's browser through the Playwright MCP server, which every agent image names `playwright`. The lines are as the runner stored them, kept at their `seq`, and cut after the /gigs snapshot's result.

An MCP call is an item of type `mcpToolCall`: `server`, `tool` and `arguments` when it starts, then its `result.content` (the server's text) when it completes.

Captured for the readers that turn this client's MCP calls into steps, and the browser's own pages into what the done judgement reads. No key or token is in these lines.
