# GitHub fixtures

GitHub's own deliveries and connect answers on the local stack, replayed through the real GitHub
adapter (`src/adapters/integration-vendors/github.ts`) by
`test/adapters/integration-vendors/github-adapter.integration.test.ts`.
Normal CI never calls GitHub.

|            |                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------- |
| Provider   | GitHub App webhooks, to the "Agentrail Dev" app                                                   |
| Version    | GitHub sends no API version with a webhook; signature `X-Hub-Signature-256`                       |
| Captured   | 2026-10-26 (UTC), the `created_at` / `updated_at` in each body                                    |
| Provenance | Deliveries to the local API through an ngrok tunnel, read from ngrok's local inspector afterwards |

## What was captured

- `installation-created.json`: the `installation` event GitHub sent when the
  app was installed on an organization through Agentrail's Connect, with one
  selected private repository.
- `installation-deleted.json`: the `installation` event GitHub sent when the
  same installation was uninstalled in the organization's settings on GitHub.

## Redactions

- Every id (installation, account, app, target, repository, person) replaced
  with a synthetic number from 1000 up; the same real id maps to the same
  synthetic one across both files.
- Logins, node ids, the app slug, the app's client id and repository names
  replaced with `synthetic-…` text; every URL with
  `https://github.example/synthetic`.
- `X-GitHub-Delivery` replaced with a synthetic UUID. Both signatures
  (`X-Hub-Signature`, `X-Hub-Signature-256`) dropped: they were made with the
  real secret. The test signs each body again with a test secret, as GitHub
  signs. Hook ids and transport headers dropped.
- Kept as sent: the event and action, account and target types, repository
  selection, permissions, timestamps and booleans.

A parsed audit of both files found none of the 51 original values, no GitHub
token prefix, and not the organization's name.

## Connect answers

Captured 2026-10-26 (UTC) while connecting through the local stack. A
preload outside Git copied each answer the API received from GitHub into
an owner-only file in a temporary folder, never printed; the API ran with it
for those connects only, and the raw file was deleted once sanitised.

- `user-token-exchange.json`: `POST /login/oauth/access_token` exchanging the
  code GitHub put on the install return for the person's user token.
- `user-installations.json`: `GET /user/installations` read with that token,
  by an owner of the organization.
- `installation.json`: `GET /app/installations/<id>` read with the app's own
  token.

Version: the two `api.github.com` reads were sent with
`X-GitHub-Api-Version: 2022-11-28`, the version the adapter pins. The code
exchange goes to `github.com/login/oauth/access_token`, GitHub's OAuth
endpoint, which the adapter calls with no version header.

The revoke of the user token answered 204 with no body; the test answers the
same without a fixture. Refusing an installation id the user token does not
list is a synthetic case: the same answers, with another id on the
callback.

Redactions: every token replaced with `synthetic-access-token` or
`synthetic-refresh-token`; ids, names and logins with `synthetic-…` values
(GitHub's numeric ids with numbers from 1000 up); every URL with
`https://vendor.example/synthetic`. Kept as sent: status, content type, token
type, scopes, lifetimes, permissions, timestamps and booleans. A parsed audit
of the files found none of the 34 original values across the three vendors
and no vendor token prefix.
