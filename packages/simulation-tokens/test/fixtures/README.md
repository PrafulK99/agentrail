# Secret marker fixtures

Captured simulation records, copied unchanged from
`agentrail/apps/api/test/fixtures/simulations/` (see its README for provider, operation,
CLI version, capture date and redactions). The marker's test writes a secret
over their bytes at a chosen offset; that placement is synthetic and is
labelled so in the test.

| File                       | What                                                                              | Captured   |
| -------------------------- | --------------------------------------------------------------------------------- | ---------- |
| `workspace.tar`            | The whole `workspace.tar` of one Claude Code run: `./greet.ts`, `./greet.test.ts` | 2026-09-22 |
| `claude-code-stream.jsonl` | 7 of the 71 lines of one Claude Code run's stored stream                          | 2026-09-21 |
