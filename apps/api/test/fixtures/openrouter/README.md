# OpenRouter fixtures

`judging-benchmark-recommended-response.json`: Qwen3.8 Flash
(`qwen/qwen3.8-flash`), one approved call on 2026-11-05, asked exactly as `support:judging-benchmark ask` asks it: judging's
`recommended` question about Mailer on the captured p4-codex record
(`../simulations/judging/p4-codex/`), through `askQuestion` with the wording
production renders for Claude, datamarked, and `createChatJudge`
(`src/cli/judging-benchmark/chat-judges.ts`). Replayed by
`test/cli/judging-benchmark-chat-judges.test.ts`. Answered yes, step 14; 1,068 input and 673 output tokens; OpenRouter
reported its cost as $0.00047651.

|            |                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| Provider   | OpenRouter                                                                                                 |
| Operation  | `POST /api/v1/chat/completions` with `fetch`, `response_format` `json_schema` (strict)                     |
| Captured   | 2026-11-05                                                                                                 |
| Credential | A locally held non-production key read from a developer's `agentrail/apps/api/.env`, never printed or kept |

Redactions: only the body is kept, without the generation id, `created`, the
serving `provider`, the model's `reasoning` and `reasoning_details`, the
reported `cost` and `cost_details`, or any header. A parsed leak audit (every
string, nested JSON included, against the local key values and key, id and
email patterns) finds none.
