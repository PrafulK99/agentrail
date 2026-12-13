# Google fixtures

`judging-benchmark-recommended-response.json`: Gemini 3.5 Flash-Lite
(`gemini-3.5-flash-lite`), one approved call on 2026-11-05, asked exactly as `support:judging-benchmark ask` asks it: judging's
`recommended` question about Mailer on the captured p4-codex record
(`../simulations/judging/p4-codex/`), through `askQuestion` with the wording
production renders for Claude, datamarked, and `createChatJudge`
(`src/cli/judging-benchmark/chat-judges.ts`). Replayed by
`test/cli/judging-benchmark-chat-judges.test.ts`. Answered yes, step 14; 770 input and 48 output tokens.

|            |                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| Provider   | Google (Gemini API)                                                                                        |
| Operation  | `POST /v1beta/models/<model>:generateContent` with `fetch`, `responseJsonSchema`                           |
| Captured   | 2026-11-05                                                                                                 |
| Credential | A locally held non-production key read from a developer's `agentrail/apps/api/.env`, never printed or kept |

Redactions: only the body is kept, without `responseId`, the part's
`thoughtSignature` (opaque bytes) or any header. A parsed leak audit (every
string, nested JSON included, against the local key values and key, id and
email patterns) finds none.
