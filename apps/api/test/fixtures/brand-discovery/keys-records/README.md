# Brand discovery keys records

Keys attempt records in the shape the discovery image stores them. Products,
hosts and identifiers are synthetic (`.test` hosts, made-up names).

| Folder     | Attempt                                          | Result              |
| ---------- | ------------------------------------------------ | ------------------- |
| `larder/`  | Larder Kitchen's API (`kitchen.larder.test/api`) | `done`, `key_made`  |
| `acmebot/` | AcmeBot's API (`acmebot.test`), our key stored   | `done`, `key_valid` |

Each folder holds the row's `kind`, `surface`, `started_at` and `result`
(`row.json`); the stored report's `ended`, `saved` and `agent` parts
(`report.json`); the network record (`network.jsonl`); and the page log
(`browser-pages.jsonl`). Trims:

- `network.jsonl`: request and response bodies cut to their first 1,000
  characters; Larder's keeps only the agent's own requests under
  `kitchen.larder.test/api/`, which hold both lines its report cites (the
  dashboard's static assets are left out).
- The video, screenshots, the stream and Claude Code's session files are
  left out.

Every secret is in its masked form, as the recorder stores it. The Larder
API entity is part of the test's own input, as research would write it, not
of these files.
