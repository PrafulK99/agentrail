# Brand discovery attempt records

Attempt records in the shape the discovery image stores them, for the
attempt loader's and the workflow writer's tests. Every product, host,
account and identifier in them is synthetic: hosts are under `.test` or
`.example`, and the products (Mailer, AcmeBot, ShopCo, JobBoard) are
made-up names.

| Folder     | Task                                                                                                 | Surface           |
| ---------- | ---------------------------------------------------------------------------------------------------- | ----------------- |
| `mailer/`  | Open mailer.test/pricing in the browser, then the page its Docs control leads to; report both titles | web app (browser) |
| `acmebot/` | With curl, request acmebot.test/ and /robots.txt with a made-up bearer token; report both statuses   | API (shell)       |
| `shopco/`  | Install ShopCo's CLI with shopco.test's command, run its help, report the first line                 | CLI (shell)       |

Three job attempts on JobBoard, for the workflow writer's tests. Their
`report.json` is the agent's own report (the envelope's `agent` part), as the
attempt ended with it; `row.json` also keeps `product_key` and
`capability_key`.

| Folder                  | Job                                                       | Surface    | Result  |
| ----------------------- | --------------------------------------------------------- | ---------- | ------- |
| `jobboard-api-done/`    | apply to a gig (applied, then withdrew)                   | API        | done    |
| `jobboard-api-stopped/` | apply to a gig (the stored key was dead: 403)             | API        | stopped |
| `jobboard-mcp-located/` | apply to a gig (found `apply_to_gig`, applied to nothing) | MCP server | located |

A job attempt on AcmeBot's MCP server, for the record's MCP parse. It was
configured while the agent's MCP server still went by its URL, so Claude
Code named its tools `mcp__https___mcp_acmebot_test_mcp__<tool>`.

| Folder             | Job                             | Surface    | Kept                                                                             |
| ------------------ | ------------------------------- | ---------- | -------------------------------------------------------------------------------- |
| `acmebot-mcp-job/` | add two answers to a bot (done) | MCP server | `stream.jsonl` only: the init line and the two `add_answer` calls (seq 1, 30–33) |

A job attempt on Agentrail's own web app, for page steps: its click on
"Real traffic" opened `/analytics?view=agent-tools`.

| Folder                        | Job                               | Surface | Kept                                                                                                 |
| ----------------------------- | --------------------------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `agentrail-web-real-traffic/` | analyze real agent traffic (done) | web app | `stream.jsonl`, the browser's `pages.jsonl`, `cdp-commands.jsonl` and `address.txt`; no network part |

Its test account's inbox address is `agentrail-test@agentmail.to`.

Each folder holds the files the attempt loader reads, with three trims:

- `row.json`: only the row's `kind`, `surface`, `started_at`, `record_parts`
  and `result`.
- `network.jsonl`: Claude Code's own telemetry posts to a log intake are
  left out (the recorder turns that traffic off); request and response
  bodies are cut to their first 1,000 characters. Storage bucket names,
  edge request ids and analytics tokens are placeholders
  (`synthetic-…-000000000000`, `synth-…-000000000000`, `phc_synthetic`).
- The video, screenshots and Claude Code's session files are left out: the
  loader does not read them.

Every secret is in its masked form (`[argus-secret------------]`), as the
recorder stores it.

Two things in these files are not as the product would see them:

- A cut body is not the real body: any byte count or parsed body the loader
  derives from one (a step's `receivedBytes`, a JSON `output`) is wrong. Do not
  build a test on them.
- `mailer/network.jsonl` keeps two other requests of Claude Code's own (its
  model catalog from `downloads.claude.test`, shell listener, agent phase).

A gate run on the JobBoard website ("find gigs to apply for"), for the
gate's step check: its step "Browse open gigs" on `jobboard.test/` leads to
`/gigs`, which the browser showed at seq 11 and 12.

| Folder                     | Job                           | Surface | Kept                                                                                                                                   |
| -------------------------- | ----------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `jobboard-find-gigs-gate/` | find gigs to apply for (gate) | website | `stream.jsonl`, the browser's `pages.jsonl`, `cdp-commands.jsonl` and `address.txt`, and the version's `content.json`; no network part |
