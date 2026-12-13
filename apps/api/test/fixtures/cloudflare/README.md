# Clef fixtures

Responses from Cloudflare Workers AI
(`POST /client/v4/accounts/<account>/ai/run/@cf/cloudflare/<model>` with
`fetch`), each captured with a locally held non-production account id and API
token, read from a developer's `agentrail/apps/api/.env` and never printed or persisted.
Redactions: only the body is kept, without the account id in the path, the
request, audit and ray ids, or the cookie headers.

## Site facts

`site-facts/example.com-api.json`, `-developer.json` and `-paid.json`: `clef`'s
answers to readiness's site-fact questions about example.com, one approved
call each on 2026-10-11 (part of the 44 approved for PR 2's captured sites),
asked exactly as the scoring job asks them: the question's `noul` form, with
the homepage's text, links and the code facts in `state`. All three answered
no (0.0091, 0.0394, 0.0105). Same operation, credential and redactions as
above; a parsed leak audit finds no account id, token or request id.

## A refused token

`invalid-token-response.json`: Workers AI's answer to a Clef request made
with a deliberately invalid API token, captured on 2026-10-19: HTTP 401 with
the envelope's one error, `10000` "Authentication error". Only the body is
kept, without the account id in the path, the ray id or any header.

## Judge benchmark

`judging-benchmark-recommended-response.json`: Workers AI's Gemma (`@cf/google/gemma-4-26b-a4b-it`) through the OpenAI-compatible `POST /client/v4/accounts/<account>/ai/v1/chat/completions`, one approved call on 2026-11-05, asked exactly as `support:judging-benchmark ask` asks it: judging's
`recommended` question about Mailer on the captured p4-codex record
(`../simulations/judging/p4-codex/`), through `askQuestion` with the wording
production renders for Claude, datamarked, and `createChatJudge`
(`src/cli/judging-benchmark/chat-judges.ts`). Replayed by
`test/cli/judging-benchmark-chat-judges.test.ts`. Answered yes, step 14; 786 input and 712 output tokens. Same credential as above. Redactions: only the body is kept, without the id, `created`, the model's `reasoning` text or any header; a parsed leak audit finds no account id, token or request id.

The `readiness.example.com` replays use sanitized evidence. Their request
hashes match the sanitized payloads and their recorded answers are retained.
