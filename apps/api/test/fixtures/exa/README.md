# Exa fixtures

Captured evidence replayed through the real adapter
(`src/adapters/exa/exa-adapter.ts`): the wording search and Exa's copy of a
page. Normal CI never calls the provider.

|            |                                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------------------- |
| Provider   | Exa, `https://api.exa.ai`                                                                             |
| Operations | `POST /search` (type `auto`, highlights), `POST /contents` (`text: true`)                             |
| Version    | Exa's unversioned REST API, as published on 2026-11-20 (no version header sent)                       |
| Captured   | 2026-11-20, by the real check's script through the real adapter                                       |
| Subject    | Buildrunner's situation "CI jobs sit in a queue waiting for a machine to pick them up"                |
| Credential | A locally held non-production key, read from `agentrail/apps/api/.env` and never printed or persisted |

## Files

- `search.json`: the search, trimmed to its first three results (url, title,
  highlights, published date), each highlight cut to 400 characters;
  `costDollars` as Exa reported it ($0.007).
- `contents.json`: Exa's copy of dockyard-dev.test's queue-times guide, its text cut
  to 600 characters, with that page's status. The call asked for five pages;
  the other four results and their statuses were removed.

Request ids are replaced with visibly synthetic values. The pages are public;
the results name public GitHub discussions and their public titles.
