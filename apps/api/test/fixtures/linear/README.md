# Linear fixtures

Linear's own deliveries and connect answers on the local stack, replayed through the real Linear
adapter (`src/adapters/integration-vendors/linear.ts`) by
`test/adapters/integration-vendors/linear-adapter.integration.test.ts`.
Normal CI never calls Linear.

|            |                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------- |
| Provider   | Linear webhooks to the "Agentrail Dev" OAuth app                                                  |
| Version    | Linear sends no API version with a webhook                                                        |
| Captured   | 2026-10-26 (UTC), the times in each body                                                          |
| Provenance | Deliveries to the local API through an ngrok tunnel, read from ngrok's local inspector afterwards |

## What was captured

- `oauth-app-revoked.json`: the delivery Linear sent when the app was removed
  in Linear's settings (`Linear-Event: OAuthApp`, `action: revoked`).
- `issue-update.json`: the delivery Linear sent when an issue in the connected
  workspace was moved to done. The app subscribes to no issue events; Linear
  sent it anyway, so the adapter must ignore it.

## Redactions

- Every id (organization, webhook, delivery, issue, team, state, label,
  person) replaced with a visibly synthetic UUID,
  `00000000-0000-4000-8000-00000000000N`. The same real id maps to the same
  synthetic one across both files.
- Names, titles, the issue identifier, team key, description and every URL
  replaced with `Synthetic …` text or `https://linear.app/example/synthetic`;
  the person's email with `person@example.test`; the JSON-encoded
  `descriptionData` with a synthetic one-paragraph document.
- `oauthClientId` replaced with a synthetic value.
- `Linear-Signature` dropped: it was made with the real secret. The test signs
  each body again with a test secret, as Linear signs (HMAC-SHA256 of the raw
  body, hex). Transport headers (host, forwarding, user agent) dropped.
- Kept as sent: event type and action, timestamps, numbers, booleans, state
  type and colours.

A parsed audit of both files, nested JSON strings included, found none of the
25 original identifiers, names or URLs, no email outside `example.test`, and
no Linear token prefix.

## Connect answers

Captured 2026-10-26 (UTC) while connecting through the local stack. A
preload outside Git copied each answer the API received from Linear into
an owner-only file in a temporary folder, never printed; the API ran with it
for those connects only, and the raw file was deleted once sanitised.

- `token-exchange.json`: `POST /oauth/token` exchanging the connect code.
- `organization.json`: `POST /graphql` with `{ organization { id name } }`,
  read with the token just received.

Version: Linear versions neither its OAuth endpoint nor its GraphQL API; the
adapter sends no version header.

Redactions: every token replaced with `synthetic-access-token` or
`synthetic-refresh-token`; ids, names and logins with `synthetic-…` values
(GitHub's numeric ids with numbers from 1000 up); every URL with
`https://vendor.example/synthetic`. Kept as sent: status, content type, token
type, scopes, lifetimes, permissions, timestamps and booleans. A parsed audit
of the files found none of the 34 original values across the three vendors
and no vendor token prefix.
