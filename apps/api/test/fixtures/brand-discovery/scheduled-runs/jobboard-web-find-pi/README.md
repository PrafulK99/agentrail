# JobBoard website run: find gigs, Pi

The first 446 lines of a scheduled run's stream, on a synthetic JobBoard site. The client was Pi, image `argus-test-runner/run-pi:test`, on GPT-6 Luna.

The ask was "Look for gigs for our agent on the JobBoard website". The agent drove the run's browser through the Playwright MCP server, which every agent image names `playwright`. The lines are as the runner stored them, kept at their `seq`, and cut after the /gigs snapshot's result.

Pi reaches the browser through `codemode`, a script the agent writes. Each call that script makes is its own `tool_execution_start` with a `parentToolCallId`, named `mcp__playwright__<tool>`. Its result is its `tool_execution_end`, the tool's own text, not the script's value.

Captured for the readers that turn this client's MCP calls into steps, and the browser's own pages into what the done judgement reads. No key or token is in these lines.
