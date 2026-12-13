# Azure OpenAI fixtures for Ask Agentrail — synthetic

Both files are **synthetic**: written by hand on 2026-11-01 from OpenAI's
Responses API reference, as `src/adapters/models/ask-agentrail-responses.ts`
reads it. Nothing here was captured from Azure: capturing was not approved
for this change. Replace them with sanitized captures once one call per
operation is approved (`provider-fixture` skill).

| File                                      | Stands for                                                                                                                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stream-reasoning-text-function-call.sse` | `POST /openai/v1/responses` with `stream: true`: an encrypted reasoning item, three text deltas, then one function call, ending `response.completed` with usage (4,096 of 5,200 input tokens from the cache). |
| `summary-response.json`                   | The same call without streaming, as compaction makes it: a reasoning item and the summary's text.                                                                                                             |

|            |                                                                  |
| ---------- | ---------------------------------------------------------------- |
| Provider   | Azure OpenAI (Microsoft Foundry), deployment `gpt-6.1-terra`     |
| Operation  | `POST {AZURE_OPENAI_BASE_URL}responses` with `fetch`             |
| Provenance | Synthetic, from the published API reference; no request was made |
| Redactions | None needed: every id and the encrypted content are made up      |
