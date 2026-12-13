# Parallel research fixtures

Captured evidence replayed through the real adapter
(`src/adapters/parallel/parallel-adapter.ts`). Normal CI never calls the
provider. The two earlier files are the body Parallel answered; the
alternatives files are whole exchanges (method, path, status, headers, body),
read by `readCapture`.

|            |                                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------------------- |
| Provider   | Parallel Task API, `https://api.parallel.ai`                                                          |
| Operations | `POST /v1/tasks/runs`, `GET /v1/tasks/runs/{id}`, `GET /v1/tasks/runs/{id}/result`                    |
| Credential | A locally held non-production key, read from `agentrail/apps/api/.env` and never printed or persisted |

## Files

- `run-created.json`: captured 2026-09-22 for the earlier 24-field research
  call on processor `base` (Sentry, `https://sentry.io`). Creating the run
  answered `202`. Replayed only as the answer to a create; the adapter reads
  `run_id` and `status`. `run_id` and `interaction_id` are the visibly
  synthetic `trun_00000000000000000000000000000001`, `created_at` and
  `modified_at` are fixed, `metadata` is emptied.
- `refused-key.json`: what Parallel answered, with `401`, to a deliberately
  invalid key on 2026-10-19: `{code, message}`, not the documented
  `{error: {ref_id, message}}`. It names nothing but the key's refusal.

## Alternatives question (outside research, 2026-11-20)

Recorded by the real check's script through the real adapter, processor `pro`.

- `alternatives-run-completed.json`: the poll that reported Buildrunner
  runners' run `completed`.
- `alternatives-result.json`: that run's `/result`, trimmed to its first
  three alternatives (RapidCI, Dockyard, Nimbus), the list's and those
  elements' basis entries, at most two citations per entry and three
  excerpts per citation; each entry's `reasoning` removed.
- `alternatives-result-empty.json`: JobBoard's `/result`, an empty list
  (no page weighs an alternative against it); `reasoning` removed.

Run ids are replaced with visibly synthetic `trun_0000…0002` and `…0003`.
JobBoard's poll was not kept: its test replays the Buildrunner runners poll
with the run id swapped. The API version is `/v1`, in each path.
