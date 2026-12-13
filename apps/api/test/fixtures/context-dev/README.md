# context.dev research fixtures

Exchanges in the shape the provider documents, replayed through the real
adapter (`src/adapters/context-dev/context-dev-scrape.ts`) and its Zod
boundary. Normal CI never calls the provider.

|            |                                                                       |
| ---------- | --------------------------------------------------------------------- |
| Provider   | context.dev Scrape, `https://api.context.dev`                         |
| Operation  | `POST /v1/web/scrape`, `formats.markdown`                             |
| API source | OpenAPI `https://docs.context.dev/openapi.json`, retrieved 2026-11-03 |
| Request    | Buildrunner's quickstart page (a synthetic product)                   |
| Data       | Synthetic: no customer data, no credential                            |

## Files

Each file is one exchange: `{method, path, status, headers, body}`.

- `scrape.json`: `POST /v1/web/scrape`, `formats.markdown`, for
  Buildrunner's quickstart (`https://docs.buildrunner.test/introduction/quickstart`),
  the docs page Buildrunner's collector was refused on. `200`, the page's
  Markdown, `key_metadata.credits_consumed: 1`. Replayed through
  `src/adapters/context-dev/context-dev-scrape.ts`; the refused-key
  exchange is replayed for Scrape too, at its path.
- `refused-key.json`: an invalid key, `401`,
  `{message, error_code: "NOT_FOUND", request_id}`. The message names the
  provider's published support address and does not repeat the key.

## Spend (as the exchange reports it)

`key_metadata.credits_consumed`: 1 credit for the scrape. The refused call
reports none.

## Values

- `request_id` (body and header) is a visibly synthetic UUID
  (`00000000-0000-4000-8000-00000000000N`).
- `key_metadata.credits_remaining`, an account's balance, is left out.

The same recursive sanitizer and parsed leak audit as the Exa fixtures
(`../exa/README.md`) reports nothing; `hello@context.dev` in the refusal is
the one address it is told to allow.
