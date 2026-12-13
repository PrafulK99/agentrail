# Slack fixtures

Slack's own deliveries and connect answers on the local stack, replayed through the real Slack
adapter (`src/adapters/integration-vendors/slack.ts`) by
`test/adapters/integration-vendors/slack-adapter.integration.test.ts`.
Normal CI never calls Slack.

|            |                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------- |
| Provider   | Slack Events API, to the "Agentrail Dev" app                                                      |
| Version    | Slack's v0 request signature; the Events API sends no other version                               |
| Captured   | 2026-10-26 (UTC), the `x-slack-request-timestamp` in each file                                    |
| Provenance | Deliveries to the local API through an ngrok tunnel, read from ngrok's local inspector afterwards |

## What was captured

- `url-verification.json`: the check Slack sent when the Request URL was set.
- `app-uninstalled.json` and `tokens-revoked.json`: the two events Slack sent,
  in the same second, when the app was removed at slack.com/apps/manage.
  The revoke names the bot's token and no person's.

The test that a revoke naming only a person's token is ignored edits
`tokens-revoked.json` in the test itself; that case is synthetic.

## Redactions

- `token` removed from every body: it is Slack's deprecated verification
  token, a credential.
- `team_id`, `api_app_id`, `event_id`, the bot's user id and the challenge
  replaced with visibly synthetic values (`T00000000A0`, `A00000000A0`,
  `Ev00000000A1`/`A2`, `U00000000A0`, `synthetic-challenge-…`).
- `X-Slack-Signature` dropped: it was made with the real signing secret. The
  test signs each body again with a test secret, as Slack signs. Transport
  headers (host, forwarding, user agent) dropped.
- Kept as sent: event types, `event_ts`, `event_time`, the request timestamp.

A parsed audit of the three files found none of the 10 original values and no
Slack token prefix (`xox…`).

## Connect answers

Captured 2026-10-26 (UTC) while connecting through the local stack. A
preload outside Git copied each answer the API received from Slack into
an owner-only file in a temporary folder, never printed; the API ran with it
for those connects only, and the raw file was deleted once sanitised.

- `oauth-access.json`: `POST /api/oauth.v2.access` exchanging the connect
  code for the bot token.

Version: Slack's Web API carries its version in the method name
(`oauth.v2.access`); the adapter sends no version header.

Redactions: every token replaced with `synthetic-access-token` or
`synthetic-refresh-token`; ids, names and logins with `synthetic-…` values
(GitHub's numeric ids with numbers from 1000 up); every URL with
`https://vendor.example/synthetic`. Kept as sent: status, content type, token
type, scopes, lifetimes, permissions, timestamps and booleans. A parsed audit
of the files found none of the 34 original values across the three vendors
and no vendor token prefix.
