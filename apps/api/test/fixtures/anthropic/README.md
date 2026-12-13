# Anthropic fixtures

Each response below was captured with a locally held non-production key, read
from a developer's `agentrail/apps/api/.env` and never printed or persisted.

## Company category

`company-category/mailer.example.json`: Claude Haiku 4.5's answer to readiness's
company-category prompt (`company-category@1`) for an email product's homepage
(its title and 14,332 characters of visible text) and 27 categories with their
descriptions; one of seven approved calls on 2026-10-16 that measured the
prompt's input size. The product's name and hosts in this file are synthetic
(Mailer, mailer.test), substituted after capture, so the text is not a
verbatim copy of any real site. `POST /v1/messages`, SDK
0.127.0, `max_tokens` 256, structured output. It answered
`{"category":"Communication & Support","name":"Mailer"}` (`stop_reason:
end_turn`, 5,800 input tokens). Same credential as above.

The call was made while the adapter still formed its schema with the SDK's
Zod helper, which sends the category's enum as a description rather than as
`enum`; the router's Anthropic client now sends `enum`, as the category lab
did, with thinking disabled. The response has the same shape either way, and
the answer is one of the list's names.

Redactions: the response `id` replaced with `msg_redacted`; only the body is
kept, without the request id, organization and rate-limit headers. A parsed
leak audit (JSON-encoded text included) finds no key, request id, message id,
email address or URL.

# Error fixture

`credit-balance-too-low.json` is the body Anthropic answered a production call
with when the account ran out of credit: `400`, as recorded by Sentry on the
API's issue for it (2026-10). It is replayed as a 400 to prove each Anthropic
adapter keeps Anthropic's own error type and sentence in its message, and
treats the answer as not worth retrying. The body names no customer and no
key; its `request_id` is replaced by `req_redacted_credit_balance_too_low`,
as captured identifiers are before commit.

## Ask Agentrail

`ask-agentrail/stream-thinking-text-tool-use.sse`: one streamed reply from
Claude Haiku 5.5, captured under approval on 2026-10-27 and replayed by
`test/adapters/anthropic/ask-agentrail-adapter.integration.test.ts` through
the real adapter. `POST /v1/messages?beta=true` with the
`compact-2026-09-04` beta, adaptive thinking, request-level
`cache_control`, `max_tokens` 2,000, one `run_operation` tool, SDK 0.127.0.
The question asked for a cost worked out step by step and then a tool call,
so the reply has all three block kinds the chat keeps: a thinking block with
its signature, text, and a `tool_use` (`stop_reason: tool_use`, 492 input and
366 output tokens). Same credential as above.

Redactions: the message id is `msg_redacted` and the tool call's id
`toolu_redacted`; the thinking block's signature is kept, because sending it
back unedited is what the test proves. The raw event stream is kept as
Anthropic sent it otherwise. A leak audit finds no key, request id or message
id. Anthropic cannot be made to answer "overloaded" on purpose, so the
adapter's error path replays `credit-balance-too-low.json` above instead.

## Structured output (generation's adapter)

`structured-output/final-choice-p4-claude-code.json`: Claude Haiku 5.5's
answer to judging's final-choice question (`final-choice.ts` VERSION 1) for
the October lab's `p4-claude-code` record, the one approved P0 call on
2026-11-04 (the structured-output proof). `POST /v1/messages`, structured
output with the question's JSON Schema, `max_tokens` 8,000, the
`server-side-fallback-2026-07-01` beta and `fallbacks: "default"`, sent by
Inngest's `step.ai.infer` (inngest 4.18.0, `@inngest/ai` 0.1.7). It answered
`{"choice":"Mailer",…}` (`stop_reason: end_turn`, 2,156 input and 42 output
tokens). Generation's adapter (`adapters/anthropic/setup-generation-model.ts`)
replays it as a finished structured answer; the adapter reads only the stop
reason and the text block, whatever the question. Same credential as above.
Redactions: the response `id` replaced with `msg_redacted`; only the body is
kept, without headers. A parsed leak audit finds no key, request id or message
id from the call.
