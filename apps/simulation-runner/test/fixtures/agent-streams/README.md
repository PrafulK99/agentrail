# Agent stream fixtures

What each agent printed on its own protocol while it was kept live, replayed
through that agent's driver adapter in `test/agent-adapters.test.ts` and
`test/claude-hook-questions.integration.test.ts`. Normal CI never runs an
agent or calls a provider.

|             |                                                                                                                              |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Provider    | Anthropic, through Claude Code; OpenAI, through Codex and OpenCode                                                           |
| Operation   | One live session per file: Claude Code `stream-json` in and out, Codex `app-server`, OpenCode `serve` and its event stream   |
| CLI version | Claude Code 2.1.302 (`claude-sonnet-5-5`), from its init event; Codex 0.163.0 (`gpt-6-luna`); OpenCode 1.19.3 (`gpt-6-luna`) |
| Captured    | 2026-10-18                                                                                                                   |
| Sanitized   | Yes: see Redactions                                                                                                          |

## What was captured

Each file is the agent's stdout -- or, for OpenCode, its server's event
stream -- as a spike driver read it, one protocol line per line, before the
images had a driver of their own. Every agent was told to ask which framework
and database to use for a small todo app before writing code, and waited.
The delta and progress notifications no adapter reads are left out.

- `claude-code-plain-question.jsonl`: Claude Code asked in plain text and
  ended its turn (16 lines).
- `claude-code-ask-tool.jsonl`: Claude Code asked with its `AskUserQuestion`
  tool (22 lines).
- `codex-sleep-question.jsonl`: Codex asked, then started a `sleep` in the
  same turn, and was steered (123 lines).
- `codex-wait-without-question-mark.jsonl`: Codex said it would wait without
  ending on a question mark (24 lines).
- `codex-turn-question.jsonl`: Codex asked and ended its turn (99 lines).
- `opencode-ask-tool.jsonl`: OpenCode asked with its `question` tool, was
  answered, and built the app (127 lines).

## Redactions

- The run's token and the gateway's address, where Codex printed them in a
  process listing, were scrubbed when captured, to
  `http://gateway.invalid/r/sk-argus-scrubbed/v1`.
- In the Claude Code streams, Anthropic's message, request and tool-use ids
  are replaced with `msg_synthetic_N`, `req_synthetic_N` and
  `toolu_synthetic_N` (also inside Claude Code's `-heartbeat` ids), every
  thinking signature with `synthetic-signature-not-from-the-provider`, and
  the session id with `session_synthetic_1`.
- In the Codex streams, the thread id is replaced with `thread_synthetic_1`
  everywhere it appears (also as `sessionId` and inside the rollout file
  name), the turn ids with `turn_synthetic_N`, OpenAI's item and call ids
  with `msg_synthetic_N`, `rs_synthetic_N` and `call_synthetic_N`, and the
  remote-control server name and installation id with `server_synthetic_1`
  and `installation_synthetic_1`.
- In the OpenCode stream, the session id is replaced with `ses_synthetic_1`,
  the question id with `que_synthetic_1`, and OpenAI's item and call ids in
  its metadata with `msg_synthetic_1` and `call_synthetic_1`.
- Each replacement is consistent within its file, so a call still pairs with
  its result and a turn with its thread. The tests name the synthetic ids
  where the adapter writes one back.
- Kept as captured: Claude Code's event UUIDs and its background task and run
  ids, Codex's own item ids and process ids, OpenCode's own event, message
  and part ids, and everything the agents printed.

## The harnesses captured on 2026-11-13

Recorded by the run images' own drivers in `run-once` runs, with the persona
live: each file is a run's `stream.jsonl` turned back into what the agent
printed -- every record's `event`, in order, without the driver's own
`argus.persona` records. Asked to write and run a hello program, each agent
ended its turn on "anything else?", was told to add a README for both
programs, ended its turn again, and the persona then said it was not
waiting. The `-failed` and `-not-found` files are runs whose provider refused
the first model call.

|             |                                                                                                                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Provider    | Google through Antigravity and OpenClaw; xAI through Grok Build; Meta through Muse Code; DeepSeek through Pi; Anthropic (refused) through Grok Build and Pi                                                                                                              |
| Operation   | Antigravity `agy acp`, Grok Build `grok agent stdio` and OpenClaw `openclaw acp` (ACP); Muse Code `muse serve` (Muse Session Protocol); Pi `pi --mode rpc`                                                                                                               |
| CLI version | Antigravity 1.5.8 (`gemini-3.8-flash`); Grok Build 1.0.77 (`grok-4.7`; refused: `claude-haiku-5-5`); Muse Code 1.4.18 (`muse-spark-1.3`; not found: `muse-spark-0.9`); Pi 1.5.2 (`deepseek-flash`; refused: `claude-haiku-5-5`); OpenClaw 2026.11.3 (`gemini-3.8-flash`) |
| Captured    | 2026-11-13                                                                                                                                                                                                                                                               |
| Sanitized   | Yes: see below                                                                                                                                                                                                                                                           |

- `antigravity-turn-question.jsonl` (41 lines). Its driver holds agy's
  `session/new` answer until the run's model is set, so the record has the
  `set_config_option` answer first; the two are put back in the order agy
  printed them.
- `grok-build-turn-question.jsonl` (239 lines), `grok-build-turn-failed.jsonl`
  (29 lines).
- `muse-code-turn-question.jsonl` (82 lines), `muse-code-model-not-found.jsonl`
  (15 lines), without the `item/delta` notifications no adapter reads.
- `pi-turn-question.jsonl` (70 lines), `pi-turn-failed.jsonl` (12 lines),
  without the `message_update` events no adapter reads.
- `openclaw-turn-question.jsonl` (64 lines).

- `antigravity-turn-failed.jsonl` and `antigravity-executor-error.jsonl`
  (10 lines each), captured 2026-11-15 with `run-once` through the local
  gateway holding a Gemini key Google refuses (400, `API_KEY_INVALID`), on
  agy 1.5.8 with `gemini-3.8-flash`. Two runs of the same failure: agy said it
  with its "Agent execution terminated due to error." line in one and its
  executor error line in the other. Taken from the stored stream, which has
  the driver's order, so the two answers its model choice reorders (lines 2
  and 3) are put back in agy's own: `session/new`'s, then the model's. Nothing
  in them was scrubbed; they hold no key or token.

- `grok-build-ask-tool.jsonl` (189 lines) and `muse-code-ask-tool.jsonl`
  (83 lines, without `item/delta`), captured 2026-11-15 through the local
  gateway with `run-once` (Grok Build 1.0.77 on `grok-4.7`, Muse Code 1.4.18
  on `muse-spark-1.3`) and the prompt "Before writing any code, use your tool
  for asking the user a question to ask me which language I want: Python or
  JavaScript. Then create a hello program in that language and run it." Each
  agent asked with its own tool -- Grok's `_x.ai/ask_user_question` request,
  Muse's `userInput/request` -- and went on with the persona's reply. Grok's
  `requestId` is `request_synthetic_1` and its thinking signatures are
  synthetic, as below; Meta's reasoning item ids (`providerItemId`) through
  Muse are `rs_synthetic_N`; the container's host name is kept, as in the first
  Grok capture.

Redactions: the drivers' records already hold every secret as
`[argus-secret-…]`; OpenClaw printed its environment in a tool call, so
there the gateway's address is `http://gateway.invalid/r/sk-argus-scrubbed`,
its key `sk-argus-scrubbed`, its own gateway token
`openclaw-gateway-token-scrubbed` and the container's host name
`container-synthetic-1`. Anthropic's request ids are `req_synthetic_1`,
Meta's `request_synthetic_1`, Grok's `requestId`s `request_synthetic_N`,
DeepSeek's `responseId`s through Pi `response_synthetic_N`, and every thinking or text
signature `synthetic-signature-not-from-the-provider`. Kept as captured: the
agents' own session, turn, item and tool-call ids, and everything they said.

A grep for the original ids, for provider id shapes (`msg_011…`, `req_011…`,
`toolu_01…`, `rs_0…`, `call_…`, `tool_…`) and for the capturing containers'
host names finds none outside the synthetic values above.

## Cursor's print-mode turns, measured on 2026-11-21

`cursor-print-turn-1.jsonl` and `cursor-print-turn-2.jsonl` are two turns of
one session, each its own `agent -p --output-format stream-json` process,
the second started with `--resume <session_id>`, run in the `run-cursor`
image (Cursor CLI 2026.11.19-f005e9d, `composer-2.5`) with the key straight
to Cursor, not through a gateway. Turn 1 was told to remember `orca-77` and
write about dogs dreaming; turn 2 asked for the word and got `orca-77`.

Only each turn's `init` and `result` lines were kept from that run, so the
`user` and `assistant` lines between them are written in Cursor's print-mode
shape (as `agentrail/apps/api/test/fixtures/simulations/cursor-stream.jsonl` shows it),
and turn 1's text is cut where the kept `result` was cut. The session id,
request ids, durations and `usage` are as Cursor printed them; nothing is
scrubbed, as the lines hold no token or address.
