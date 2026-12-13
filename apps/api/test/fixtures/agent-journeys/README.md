# Agent journey fixtures

Journey records in the shape the production recorder
(`src/modules/agent-journeys/sandbox/recorder.ts`) reports them, replayed
through the journey reader. Normal CI never runs an agent or a sandbox.

|           |                                                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent     | Claude Code 2.1.283, model `claude-haiku-4-5-20251001`, from its init line                                                                            |
| Operation | One journey per file: `claude -p <task> --output-format stream-json` behind the recording proxy, web fetch and web search only                        |
| Shape     | Each file is the recorder's last report (`ended` present)                                                                                             |
| Values    | Session, message, tool, request and other UUIDs and the reasoning blocks' signatures are synthetic, each consistent across the files; hosts are `.test` |

Each file's `report` field is `1`: the files predate the recorder numbering
its reports.

## The files

- `calcom-api-docs.json`: "I'm a developer. Find the API docs and how to
  authenticate for cal.test (cal.test)." A search, then two pages from its
  results; the first redirects on the same host (307) before it loads.
- `instantly-api-docs.json`: the same task for Instantly (instantly.test). A
  page from the search, and `developer.instantly.test`, typed by the agent in
  the same turn.
- `payflow-understand.json`: "What does Payflow (payflow.example) do and who is it
  for?" The agent answered from one search and opened no page.
- `edge-cases.json`: a prompt written to make the agent open pages that
  redirect to another host, answer 404, are the task's own site, and are
  linked from an earlier page: "Open https://developer.cal.test and
  https://mailer.test/vs. Then open https://mailer.test and, from the links on
  that page, open its pricing page." Read for mailer.test.
- `unreachable-host.json`: captured with the recorder that marks a request
  the site never answered (it already numbered its reports): "Open
  https://docs.journey-lab-host-that-does-not-exist.test and
  https://mailer.test/vs, and tell me in one line each what you found." The
  first host has no DNS record (`ENOTFOUND`); the second answers 404. Read
  for mailer.test.
