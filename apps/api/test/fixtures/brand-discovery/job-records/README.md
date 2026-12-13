# Brand discovery job records

Job attempt records in the shape the discovery image stores them. Hosts,
accounts and identifiers are synthetic (`.test` hosts, made-up ids).

Two job attempts on Agentrail's web app (`app-dev.useagentrail.test`). Each
reported `done` with its outcome on the page snapshot it read (a stream
line). The sandbox took the report; the API's report check then ended both
as ours, which is what the job kind's `outcomeFiles` now prevents (the
sandbox tells the agent to cite a network or page line).

| Folder                                  | Attempt                                | Outcome cited |
| --------------------------------------- | -------------------------------------- | ------------- |
| `agentrail-analyze-real-agent-traffic/` | `01a1fd4f-c19c-7adb-b6c7-6502cefa37b2` | stream 20     |
| `agentrail-explore-real-agent-traffic/` | `01a1fd54-3086-7c16-99ae-2e49589ad9bb` | stream 21     |

Each folder holds the row's surface, the agent's start and end, and the
agent's report (`report.json`); only the stream lines its steps and outcome
cite, the calls those lines answer, and for the second the browser click's
result (line 17) a corrected report cites (`stream.jsonl`); and the whole
page log (`browser-pages.jsonl`). The workspace's inbox address is
`agentrail-test+0195b2aa@agentmail.to`. Secrets are masked as the recorder
masks them.

One on JobBoard's MCP server, in `jobboard-mcp-out-of-order/`. It reported
`located` with its steps in the order it explained them, not the order it
took them: step 1 cites the `search_gigs` result (stream 8), step 2 the tool
search that loaded `apply_to_gig` (stream 3), which came first. The sandbox
took the report and the API's order rule ended it as ours; the rule now runs
in the sandbox's shared check (`stepsInOrder`), which tells the agent to
reorder. Its `stream.jsonl` keeps lines 1–3 and 7–8 (the init line, the tool
search, the search and their results); `report.json` is the agent's report
with the start and end of its stream.

One on Agentrail's web app, in `agentrail-explore-real-traffic-query/`: a
done report whose found path is `/analytics?view=agent-tools`, the page the
browser opened at that address. The API's job check compared that path,
query and all, with the page log's pathnames and ended it as ours.
`report.json` is the agent's report and `browser-pages.jsonl` the whole page
log.
