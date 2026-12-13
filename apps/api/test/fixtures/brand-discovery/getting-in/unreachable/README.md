# A getting in that never reached the website

Captured 2026-11-20 (Pacific; the record's times are UTC) in D1's real getting-in run: attempt
`01a1fb83-7739-7567-8c26-d340e392b8d2`, website https://larder.test (a wrong
address: it does not resolve). The browser showed its own error page
(`chrome-error://chromewebdata/`, ERR_TUNNEL_CONNECTION_FAILED) and the
agent stopped with `other`.

- `pages.jsonl`: the record's browser page log, unchanged (it holds only
  `about:blank` and `chrome-error://` addresses).
- `agent-report.json`: the agent's part of the report as the database
  stored it, pretty-printed (content unchanged; key order is the database's).
- The record's `network.jsonl` held only Chrome's own traffic: an address
  that does not resolve leaves no proxy line for the product.
