# Wikidata fixtures

Captured answers replayed through the real adapter
(`src/adapters/wikidata/wikidata-adapter.ts`) and its Zod boundary. Normal CI
never calls Wikidata.

|            |                                                                                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Service    | Wikidata's action API, `https://www.wikidata.org/w/api.php`                                                                                                                              |
| Operations | `action=query&list=search&srsearch=haswbstatement:P856=…` (the site's addresses), then `action=wbgetentities&props=labels\|claims&languages=en` (the hits, then the company items alone) |
| Captured   | 2026-11-04, one request each with `curl`, User-Agent `Agentrail-BrandVault/1 (https://agentrail.co)`                                                                                     |
| Subjects   | Mailer (`mailer.test`) and Greptile (`greptile.test`), public products; Wikidata is public data. No customer data.                                                                       |
| Credential | None: the API takes no key                                                                                                                                                               |

## Files

Each file is one exchange: `{method, path, status, headers, body}`.

- `search-mailer.json`: the search, `200`, two hits: `Q123921042` (Mailer,
  the company) and `Q120734122` (`mailer`, a Python library whose official
  website is also `https://mailer.test`).
- `entities-mailer.json`: `wbgetentities` for both, `200`. The company's item
  is as captured; the library's claims are trimmed to `P31` and `P856` (the
  captured answer was 162 KB, almost all of it the library's version
  claims).
- `entities-mailer-company.json`: `wbgetentities` for `Q123921042` alone,
  `200`, captured 2026-11-04 with `curl`, as served: the company's item,
  which Mailer's homepage JSON-LD names as its `sameAs`.
- `search-greptile.json`: the search, `200`, no hits: no item names
  `greptile.test` as its official website.

## Redactions

Every response header is dropped, `x-client-ip` (the capturing machine's
address) among them; the adapter reads none.
