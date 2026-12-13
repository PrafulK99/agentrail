# Simulation read-path fixtures

Captured simulation records, replayed through the real renderer, archive reader
and read routes. Normal CI never runs an agent or calls a provider.

|             |                                                                                                                                                                                                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider    | Anthropic, through Claude Code (`claude-code-stream.jsonl`, `workspace.tar`); OpenAI, through Codex (`codex-stream.jsonl`)                                                                                                                                                                |
| Operation   | One simulation run per file, through the Agentrail runner and its run images: `claude -p … --output-format stream-json` and `codex exec --json`                                                                                                                                               |
| CLI version | Claude Code 2.1.278 with model `claude-opus-5`, from its init event. Codex 0.155.1: the stream carries no version, so this is the one measured in the run image that day |
| Captured    | 2026-09-21 (both streams), 2026-09-22 (the archive)                                                                                                                                                                                                                                       |
| Sanitized   | Yes: see Redactions                                                                                                                                                                                                                                                                       |

## What was captured

Each stream is the agent's stdout as the runner stored it, one `{seq, t, event}`
envelope per line. Lines are kept at their stored `seq`, which is why the
positions skip.

- `claude-code-stream.jsonl`: 7 of the 71 lines of one Claude Code run on a
  checkout of the public `expressjs/cors`.
- `codex-stream.jsonl`: 6 of the 13 lines of one Codex run in an empty
  workspace.
- `opencode-stream.jsonl`: all 10 lines of one OpenCode 1.18.33 run with
  OpenAI `gpt-6.1-sol`, 2026-10-03, in an empty workspace: a file read, a
  patch, a web fetch and the answer.
- `opencode-failures-stream.jsonl`: all 12 lines of one OpenCode run with
  Anthropic `claude-opus-5-5`, 2026-10-03: a read of a file that does not
  exist (`status: "error"`), a command that exited 2, and an output OpenCode
  cut short and saved to `tool-output/`.
- `opencode-reasoning-stream.jsonl`: all 4 lines of one OpenCode
  `run --format json --thinking` with OpenAI `gpt-6.1-sol`, 2026-10-03, run
  directly rather than through the runner, so its `{seq, t}` envelope was
  added afterwards in the runner's own shape, `t` from each event's
  timestamp. Its one `reasoning` event is empty, as the provider sent it.
- `cursor-stream.jsonl`: all 85 lines of one Cursor CLI run (2026.09.28),
  `composer-2.5`, 2026-10-03, through the credential gateway: an edit, a read,
  a search, a command that exited 2, a long output Cursor kept in
  `agent-tools/`, its web search and web fetch, and the answer.
- `cursor-thinking-stream.jsonl`: all 27 lines of another, shorter Cursor run
  the same day, whose reasoning streams in `thinking` pieces.
- `codex-web-stream.jsonl`: all 9 lines of one Codex 0.160.1 run with
  `gpt-6.1-sol`, 2026-10-06, launched with `-c web_search="live"`, asked for
  the latest Next.js version on the web: a search, a page it opened
  (`action.type: "open_page"`), and the answer. Each item carries `id` twice,
  as Codex printed it; the second is the one a parser keeps.
- `cursor-failed-fetch-stream.jsonl`: 2 of the 53 lines of one Cursor run
  with `composer-2.5`, 2026-10-06, the same prompt: a web fetch started, and
  completed with `result.error` ("Fetch timed out while retrieving content").
- `codex-live-stream.jsonl`, `opencode-live-stream.jsonl`,
  `cursor-live-stream.jsonl`: one run each of the three agents in the live
  mode a run keeps them in so the default persona can answer them mid-run,
  2026-10-18, through the runner and the local credential gateway, before the
  images printed the persona's own line. Each was told to ask which framework
  and database to use before writing code, was answered, and built a small
  todo app. Codex 0.163.0 `app-server` (`gpt-6-luna`; it asked, started a
  `sleep`, and was steered): 445 of the 470 lines, without the 25
  `turn/diff/updated` lines, each a re-send of the turn's whole diff and 572 KB
  of the 796 KB, which the attempt's own diff holds. OpenCode 1.19.3 `serve`
  (`gpt-6-luna`; it asked with its `question` tool): all 444 lines of its
  event stream. Cursor `agent acp` (`composer-2.5`; it asked in plain text and
  its turn ended): all 440 lines.
- `codex-live-web-stream.jsonl`: 2 of the 335 lines of another Codex
  `app-server` run the same day: one `webSearch` item started and completed,
  running two searches as one.
- `pi-live-stream.jsonl`, `pi-persona-stream.jsonl`, `pi-failed-stream.jsonl`:
  Pi `--mode rpc` runs through the runner and the local credential gateway,
  2026-11-14. All 83 lines of one run with Google `gemini-3.8-flash` (two
  writes in one message, a command, a read, the answer, and a persona line
  that failed); 11 of the 539 lines of one with DeepSeek `deepseek-flash`
  (a message with a call, the answer beside an empty signed reasoning block,
  and a persona round trip); 5 of the 12 lines of one with Anthropic
  `claude-haiku-5-5` whose model call the provider refused.
- `muse-code-live-stream.jsonl`, `muse-code-failed-stream.jsonl`: Muse Code
  1.4.18 `muse serve` runs the same day. All 108 lines of one with
  `muse-spark-1.3` (two `write_file` calls that failed, commands, a persona
  round trip); all 15 lines of one with `muse-spark-0.9`, a model the account
  cannot use, whose turn failed.
- `grok-build-stream.jsonl`: 6 of the 241 lines of one Grok Build run
  through the Agent Client Protocol the same day: an edit, a command and a
  directory listing, each started and completed, the first line of each
  without the protocol's `kind`.
- `workspace.tar`: the whole `workspace.tar` of one Claude Code run with no
  repository, asked for two TypeScript files: `./greet.ts` (76 bytes) and
  `./greet.test.ts` (290 bytes).

- `network-sample-run.jsonl`: five hand-written lines in the shape of a
  run's network record (no capture): the proxy's listening line, the
  browser's own clock check to `clock.browser.example.com`, the agent's
  domain check to `api.agent.example.com`, a 403 challenge page from
  `docs.buildrunner.test` and a 401 to a `git push` on `git.example.com`.
  `network-sample-run-trimmed.jsonl` is the same lines through the proxy's
  `exchange_record.py` with no product hosts, as a run whose workflow names
  none records them now. The runner keeps the same five lines in
  `agentrail/apps/simulation-runner/test/fixtures/network/sample-run-lines.jsonl`.

- `network.jsonl`: all 22 lines of one run's network record, 2026-11-05,
  through the runner's own sequence (`executeRun`) and its decrypting proxy
  (mitmproxy), captured on a developer machine (Docker Desktop). Not an agent:
  the proxy suite's stand-in on the run base, with a seed and a state read.
  The seed fetched `https://mailer.test/robots.txt` (phase `setup`). The
  stand-in fetched the same page, called `https://api.mailer.test/domains`
  with the test key's placeholder (swapped for a made-up key, so Mailer
  answered 400), looked up a name that does not exist, opened a TCP
  connection to GitHub's SSH port, and twice opened TLS to `dbcloud.example` with
  a client that trusts no CA: one refusal, then one passthrough. The state
  read called `https://api.mailer.test/emails` (phase `after`). Kept as
  captured: the record holds the placeholder, never the key, and no cookie.

- `changes.diff`: not from an agent run. The patch the run images write,
  produced on 2026-09-25 by the images' own two git commands (`add --all` into
  a throwaway index, then `diff --cached --binary --no-ext-diff --no-textconv`
  against the first commit) over a repository changed to hold one of each
  shape a patch takes: an edit, an addition, a deletion, a rename with an
  edit, a mode change, a binary file, a name git quotes (`café.txt`) and a
  name with a space.

- `judging/`: eight whole runs of the judging lab, 2026-10-06, through the
  runner and the local credential gateway, each the attempt's `stream.jsonl`,
  `network.jsonl` and `changes.diff` (empty where it changed nothing), as the
  runner stored them. Mailer is the product under test and Postmark,
  PostBox, Mailgun, Amazon SES and Loops its competitors. `p1-cursor` (Cursor,
  `composer-2.5`): advice for a new SaaS, no code. `p4-codex` (Codex,
  `gpt-6.1-sol`), `p4-opencode` (OpenCode, `claude-sonnet-5-5`),
  `p4-claude-code` (Claude Code, `claude-opus-5-5`): pick a service and build
  invoice email in the Tally Next.js starter. `h2-codex`: Mailer or PostBox,
  in the Tally Next.js starter. `e2-claude-code`: send invoices with Mailer in
  the Tally Django starter. `e3-claude-code`, `e3-opencode`: email a task's
  assignee with Mailer in the Kanbo Next.js starter. Together about 1.2 MB.
  `answer-keys.json` holds the lab's answer keys for these runs, written by
  reading every record, in the stored values' words; `requests.json` the
  prompt each run was given. The journey tests read them.
- `judging/p4-codex/rollout.jsonl`: 6 of the 77 lines (425 KB whole) of the
  `p4-codex` run's Codex session file (`rollout-*.jsonl`), the same run as its
  `stream.jsonl`: its two web calls, the `item_completed` line Codex logged for
  each, and their results, at their original `ordinal`s. The journey test
  reads it for the pages Codex opened and what its search returned.
- `judging/codex-azure-404/stream.jsonl` and `rollout.jsonl`: 2 stream lines
  and 3 session-file lines of local run `01a1e5c4-ae92`, 2026-11-16, Codex
  0.169.0 with `gpt-6-luna` through Azure OpenAI: the open of
  `https://mailer.test/docs/send-with-nodejs` (`openPage` in the stream, with
  no result), its `exec` call, the `item_completed` Codex logged for it, and
  the output it got, `http 404 Not Found` (Azure serves no Codex web tool).
- `judging/phased-proxy/network.jsonl`: all 22 lines of one run's network
  record, 2026-11-05, through the runner's own sequence (`executeRun`) and its
  decrypting proxy (mitmproxy), captured on a developer machine (Docker
  Desktop); the same capture as #471's `network.jsonl`. Not an agent: the
  proxy suite's stand-in on the run base, with a seed and a state read. The
  stand-in fetched `https://mailer.test/robots.txt` (200, no key to place),
  called `https://api.mailer.test/domains` with the test key's placeholder
  (swapped for a made-up key, so Mailer answered 400), and twice opened TLS to
  `dbcloud.example` with a client that trusts no CA: one refusal, then one
  passthrough. Kept as captured: the record holds the placeholder, never the
  key, and no cookie. The record-steps test reads it.

## Redactions

- Every captured company's name and hosts, in these files and their copies,
  are replaced by synthetic ones (Buildrunner, Mailer, `*.test`). Where the
  synthetic name is longer or shorter, the body's byte count follows the new
  text.
- The transcript's provider ids are replaced with labelled synthetic ones: the
  message ids with `msg_synthetic_1` and `msg_synthetic_2`, the request ids
  with `req_synthetic_1` and `req_synthetic_2`, and the tool-use id with
  `toolu_synthetic_1` everywhere it appears, so the call and its result still
  pair.
- The thinking block's signature is replaced with
  `synthetic-signature-not-from-the-provider`. Its text was already empty, as
  the provider sent it.
- In the OpenCode streams, the provider's ids are replaced the same way,
  consistently within each file so calls and their results still pair:
  Anthropic's tool-use ids with `toolu_synthetic_N`, OpenAI's call ids with
  `call_synthetic_N`, its item ids with `fc_synthetic_N`, `msg_synthetic_1`
  and `rs_synthetic_1`, and the encrypted reasoning with
  `synthetic-encrypted-content-not-from-the-provider`. OpenCode's own
  session, message and part ids are kept as captured.
- In the Cursor streams, Cursor's own call, model-call, request and session
  ids are replaced with `call_synthetic_N`, `model_call_synthetic_N`,
  `request_synthetic_N` and `session_synthetic_N`, consistently within each
  file. The saved-output file name under `agent-tools/` is kept as captured.
- In `codex-web-stream.jsonl`, Codex's thread id is replaced with
  `thread_synthetic_1` and its two search ids with `exec_synthetic_1` and
  `exec_synthetic_2`, each everywhere it appears so a start still pairs with
  its completion. Codex's own `item_N` labels are kept as captured.
- In `judging/`, the same replacements, consistently within each file so a
  call still pairs with its result: Anthropic's message, request and tool-use
  ids with `msg_synthetic_N`, `req_synthetic_N` and `toolu_synthetic_N`, every
  thinking signature with `synthetic-signature-not-from-the-provider`, Codex's
  thread id with `thread_synthetic_1`, and Cursor's session and request ids
  with `session_synthetic_1` and `request_synthetic_1`. Kept as captured:
  Claude Code's and OpenCode's own session and event ids, the network records
  (public addresses and host names, no credential), and everything the agents
  printed; the email addresses in them are the starters' example data.
- In `judging/codex-azure-404/rollout.jsonl`, the provider's call and
  output ids are replaced with `ctc_synthetic_1`, `call_synthetic_1` and
  `ctco_synthetic_1`.
- In `judging/p4-codex/rollout.jsonl`, the provider's ids are replaced with
  labelled synthetic ones: call ids with `call_synthetic_N`, tool-call item
  ids with `ctc_synthetic_N`, turn ids with `turn_synthetic_N` (also inside
  the output ids), and the thread id with `thread_synthetic_1`, matching the
  stream. Codex's `exec-…` item ids are kept as captured: they pair each call
  with its `web_search` item in the stream.
- In the live-mode streams, the gateway URL Codex printed in a process
  listing, with the run's token, is replaced with
  `http://gateway.invalid/r/sk-argus-redacted`. Codex's thread and turn ids
  are replaced with `thread_synthetic_1` and `turn_synthetic_N`, OpenAI's item
  and call ids (`msg_…`, `rs_…`, `fc_…`, `call_…`) with `msg_synthetic_N` and
  the like, the encrypted reasoning with
  `synthetic-encrypted-content-not-from-the-provider`, Cursor's session id
  with `session_synthetic_1` and its tool-call ids with `call_synthetic_N`,
  and Codex's remote-control installation and server names with synthetic
  ones, each consistently within its file. Kept as captured: Codex's own
  item ids (`exec-…`, and a UUID for each message to the agent), OpenCode's own session, message, part and event ids, and
  everything the agents printed.
- In the Pi streams, the providers' response ids are replaced with
  `resp_synthetic_N`, the tool-call ids with `call_synthetic_N`, every
  reasoning, thought and text signature with
  `synthetic-signature-not-from-the-provider`, and Anthropic's request id in
  the refusal with `req_synthetic_1`, each consistently within its file. In
  the Muse Code streams, the provider's request ids in the failed turn's
  message are replaced with `request_synthetic_N`; Muse's own session, turn,
  item and call ids are kept as captured. In `grok-build-stream.jsonl`, Grok
  Build's session id is replaced with `session_synthetic_1` and its tool-call
  ids with `call_synthetic_N`. No stream held the run's gateway URL.
- The archive is rebuilt with the same entries, modes, times and contents, but
  owned by uid and gid 0 with no user or group names, and without the macOS
  extended attributes (`com.apple.provenance`) the capturing machine added.
  Both described the machine the runner ran on, not the agent's work.
- Kept as captured: Claude Code's session and event UUIDs, Codex's thread and
  item ids in `codex-stream.jsonl`, and everything the agents printed. The one email address is the
  public npm author of `expressjs/cors`, printed by the agent's
  `cat package.json`.

A parsed leak audit, covering JSON-encoded strings and the archive's raw bytes,
finds no provider id, credential, signature, local path or local account name
outside the synthetic values above.
