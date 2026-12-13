# Readiness scan evidence

`example.com/`: the three files the readiness worker stores for a scan
(`scan.json`, `observations.jsonl`, `coverage.json`), from the collector's own
`scan-once` of https://example.com/ on 2026-10-11. `observations.jsonl` keeps
what the scored checks and the site facts read (robots.txt, llms.txt, the
entry page as a plain agent got it, sitemaps and metadata files); browser
records are left out. Bodies are whole; the leak audit found nothing to
redact. The scoring job tests replay it with the captured Clef answers in
`../cloudflare/site-facts/`.
