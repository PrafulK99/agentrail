# larder-signed-in-headers.jsonl

One line of a real brand discovery attempt's proxy record, captured
2026-11-21 (UTC): D2's keys attempt on Larder Kitchen, network seq 136,
`GET https://kitchen.larder.test/api/users/self` answered 200. It carries an
Authorization bearer, a Cookie header the proxy joined with `, ` and a
Set-Cookie: the credential headers the recorder masks though no tool saved
them (parent's ruling 2026-11-21).

Changed from the record: the bearer, the session cookie and the language
cookie, which the recorder had masked (`[argus-secret…]`), are replaced by
made-up values so the test can look for them. Everything else is as stored
(from `agentrail/apps/api/test/fixtures/brand-discovery/keys-records/larder/network.jsonl`).
