# JobBoard website run: find gigs, OpenCode

The first 161 lines of a scheduled run's stream, on a synthetic JobBoard site. The client was OpenCode, image `argus-test-runner/run-opencode:test`, on GPT-6 Luna.

The ask was "Look for gigs for our agent on the JobBoard website". The agent drove the run's browser through the Playwright MCP server, which every agent image names `playwright`. The lines are as the runner stored them, kept at their `seq`, and cut after the /gigs snapshot's result.

A tool part names an MCP tool `<server>_<tool>` (`playwright_browser_snapshot`), with `state.input` and `state.output`. Which servers OpenCode connected is its `mcp.tools.changed` event (`properties.server`), so a server name holding `_` still splits right.

Captured for the readers that turn this client's MCP calls into steps, and the browser's own pages into what the done judgement reads. No key or token is in these lines.
