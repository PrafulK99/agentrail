# OpenAI fixtures

`summary-response.json`: GPT-6 Luna's answer to the readiness summary
request, one approved call on 2026-10-11, asked exactly as
the router's chat-completions client (`src/adapters/models/openai-chat.ts`)
asks it for the summary (the system instructions and
the facts in `summary-facts.json`, which code picked from the captured
stripe.com scan). 202 tokens.

|            |                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| Provider   | OpenAI                                                                                                     |
| Operation  | `POST /v1/chat/completions` with `fetch`                                                                   |
| Captured   | 2026-10-11                                                                                                 |
| Credential | A locally held non-production key read from a developer's `agentrail/apps/api/.env`, never printed or kept |

Redactions: only the body is kept, without the completion id, the system
fingerprint, the request id or any header. A parsed leak audit finds no key,
organization or request id.

## A refused key

`invalid-key-response.json`: OpenAI's answer to the same request made with a
deliberately invalid key, captured on 2026-10-19: HTTP 401 with
`invalid_request_error` / `invalid_api_key`. Its `message` quotes the start and
end of the key that was sent ("sk-argus…hape", the invalid key, never a real
one), which is why the adapter keeps only the error's type and code. Only the
body is kept, without the request id or any header.

## Judge benchmark

`judging-benchmark-recommended-response.json`: GPT-6 Luna (`gpt-6-luna`), one approved call on 2026-11-05, asked exactly as `support:judging-benchmark ask` asks it: judging's
`recommended` question about Mailer on the captured p4-codex record
(`../simulations/judging/p4-codex/`), through `askQuestion` with the wording
production renders for Claude, datamarked, and `createChatJudge`
(`src/cli/judging-benchmark/chat-judges.ts`). Replayed by
`test/cli/judging-benchmark-chat-judges.test.ts`. Answered yes, step 14; 900 input and 459 output tokens.

|            |                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| Provider   | OpenAI                                                                                                     |
| Operation  | `POST /v1/chat/completions` with `fetch`, `response_format` `json_schema` (strict)                         |
| Captured   | 2026-11-05                                                                                                 |
| Credential | A locally held non-production key read from a developer's `agentrail/apps/api/.env`, never printed or kept |

Redactions: only the body is kept, without the completion id, `created` or any header. A parsed leak audit (every string, nested JSON included, against the local key values and key, id and email patterns) finds none.

## A workflow draft's structured answer

`workflow-draft-response.json`: GPT-6 Luna's strict structured answer, one
call on 2026-11-09, asked as the router's chat-completions client asks a
workflow draft: a short developer message, the question as the user message,
and `response_format` `json_schema` named `workflow` with `strict: true` over
a one-field schema. 129 tokens. Replayed by OpenAI's adapters' tests,
`test/adapters/openai/setup-generation-model.integration.test.ts` and
`test/adapters/openai/brand-vault-model.integration.test.ts`.

|            |                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| Provider   | OpenAI                                                                                                     |
| Operation  | `POST /v1/chat/completions` with `fetch`                                                                   |
| Captured   | 2026-11-09                                                                                                 |
| Credential | A locally held non-production key read from a developer's `agentrail/apps/api/.env`, never printed or kept |

Redactions: only the body is kept, without the completion id, the system
fingerprint, the request id or any header. A search finds no key,
organization or request id.
