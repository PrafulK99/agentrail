# Provider answers, for reading usage

What providers sent back to real agents through the credential gateway,
replayed through the gateway's usage readers. Normal CI never runs an agent or
calls a provider.

|           |                                                                                                                                                                                                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Providers | Anthropic (`POST /v1/messages`, server-sent events); OpenAI (`POST /v1/responses`, server-sent events, and `GET /v1/responses` as a WebSocket)                                                                                                                   |
| Agents    | Claude Code 2.1.288 (`claude-sonnet-5-5`); Codex `codex_exec` 0.160.0 (`gpt-6-luna`); OpenCode 1.18.34 on OpenAI (`gpt-6-luna`)                                                                                                                                  |
| Captured  | 2026-10-04, one `run-once` per agent with the prompt "Create fib.py that prints the first 15 Fibonacci numbers, run it, and fix it if the output is wrong.", through a local gateway that wrote each answer's bytes to a temporary folder outside the repository |
| Sanitized | Yes: see Redactions                                                                                                                                                                                                                                              |

## What was captured

- `anthropic-messages.sse`: Claude Code's first `/v1/messages` call of its
  run, every event: a `message_start` whose usage says 16 output tokens, the
  `Write` tool call streamed in pieces, and the final `message_delta` whose
  cumulative usage says 177. The provider sent it gzip-compressed
  (`content-encoding: gzip`); it is stored decompressed and the tests compress
  it again.
- `openai-responses.sse`: the call OpenCode made to title its session, every
  event. It went to `gpt-5.4-nano`, a model the run never named, and the
  provider names it `gpt-5.4-nano-2026-03-17`. OpenAI sent it uncompressed,
  though OpenCode offered gzip, deflate, br and zstd.
- `openai-responses-websocket.jsonl`: every message the provider sent on
  Codex's one WebSocket for its whole run, one per line, in order: four
  answers, each ending with a `response.completed` -- the first is Codex's
  prewarm (10,297 input tokens, 0 output), which Codex's own summary leaves
  out. The provider accepted `permessage-deflate` with no parameters, so with
  context takeover; the messages are stored decompressed and the tests frame
  and compress them again the same way.
- `anthropic-messages-thinking.sse`: a reply that thought before it answered,
  so its usage says how much of the output was thinking -- which no agent
  call above does. Not an agent's call and not through the gateway: a byte
  for byte copy of the API's
  `agentrail/apps/api/test/fixtures/anthropic/ask-agentrail/stream-thinking-text-tool-use.sse`
  (that folder's README says how it was captured: Anthropic,
  `POST /v1/messages?beta=true` with adaptive thinking, Claude Haiku 5.5,
  2026-10-27). Its `message_start` says 7 output tokens and has no thinking
  count; its final `message_delta` says 366, of which
  `output_tokens_details.thinking_tokens` is 196. Stored decompressed, as
  the API keeps it; the tests compress it the way Anthropic sends one.
  Redactions are that copy's, not the list below: the message id is
  `msg_redacted` and the tool call's `toolu_redacted`; the thinking
  signature and the provider's padding inside data lines are kept as sent.

- `gemini-generate-content.sse`: Gemini's answer to
  `POST /v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse`,
  every chunk, uncompressed. Not an agent's call and not through the
  gateway: two direct calls on 2026-11-14 with the same long prompt, so the
  second -- this one -- read 4,913 of its 6,959 prompt tokens from Gemini's
  cache. Each chunk carries the call's running `usageMetadata`; only the last
  carries `cachedContentTokenCount` and the candidate's `finishReason`, and
  every one says 1,058 `thoughtsTokenCount`, counted apart from the 51
  `candidatesTokenCount`. Redactions: `responseId` is
  `synthetic-response-id` and the `thoughtSignature`
  `synthetic-signature-not-from-the-provider`; each data line is
  re-serialized without spaces.

## Redactions

- Provider ids are replaced with labelled synthetic ones, the same value for
  the same id throughout, so an item and the events that name it still pair:
  `msg_synthetic_N`, `toolu_synthetic_N`, `resp_synthetic_N`, `rs_synthetic_N`,
  `call_synthetic_N`, `ctc_synthetic_N`; UUIDs (the prompt cache key, turn
  ids) become `00000000-0000-4000-8000-00000000000N`. Ids inside JSON-encoded
  strings (tool arguments) are replaced the same way.
- Opaque provider data is replaced: a thinking `signature` with
  `synthetic-signature-not-from-the-provider`, and encrypted reasoning with
  `synthetic-encrypted-content-not-from-the-provider`.
- OpenAI echoes the agent's own `instructions` and `tools` in each answer; they
  are replaced with `[removed: the agent's own text, not needed here]`. They
  are the agents' system prompts and tool lists, carry no usage, and are not
  ours to keep.
- Each data line is re-serialized without the spaces the provider padded some
  of them with.
- Kept as captured, in the three agent captures above: the models, every usage figure, every event type and its
  order, timestamps, and everything the agents and models wrote.
