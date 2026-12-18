# Agentrail Readiness GitHub Action

[![Apache-2.0 License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/agentrail-co/agentrail/blob/main/LICENSE)
[![npm version](https://img.shields.io/npm/v/agentrail-cli)](https://www.npmjs.com/package/agentrail-cli)

Open-source GitHub Action for **AI Agent Readiness** in CI/CD. Runs [`agentrail check`](../cli#readme) in your workflow to validate whether AI agents can discover, read, and use your website, docs, `llms.txt`, `robots.txt` AI crawler rules, OpenAPI spec, and MCP server — with no account, no API key, and zero telemetry. The scan runs entirely on your GitHub Actions runner and contacts only the URLs you pass it, never Agentrail.

Each run writes the Markdown summary to the Job Summary, uploads the JSON
report and summary as an artifact, and can post the summary as a pull
request comment that later pushes update in place.

```yaml
- uses: agentrail-co/agentrail/action@v1
  with:
    url: https://example.com
```

## Inputs

| Input            | Default                      | What it does                                                                                                                                                                                                                                                                                                      |
| :--------------- | :--------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`            | required                     | The URL to check. A server started earlier in the job works (`http://127.0.0.1:4321`).                                                                                                                                                                                                                            |
| `docs`           | `''`                         | A docs URL, read as a second surface.                                                                                                                                                                                                                                                                             |
| `api`            | `''`                         | An app or API origin, read as the app surface.                                                                                                                                                                                                                                                                    |
| `fail-below`     | `'0'`                        | Fail the step when the score is below this (0-100).                                                                                                                                                                                                                                                               |
| `baseline`       | `''`                         | Path on the runner of an earlier JSON report: another run's `json` output, or the `result.json` in its artifact. The step fails on a regression against it, and the summary shows the score change and the checks that moved (requires `agentrail-cli` 0.4.0 or newer; `@v1` includes it once 0.4.0 is released). |
| `emulate-agents` | `'false'`                    | `'true'` to also ask as named AI agents (ChatGPT-User and others), to test how robots.txt rules and WAFs treat them. By default requests say `Agentrail-Readiness/<version>`.                                                                                                                                     |
| `comment`        | `'false'`                    | `'true'` to post the summary as a pull request comment. Needs `permissions: pull-requests: write` and a `pull_request` event; without them (as on fork PRs) the comment is skipped with a warning.                                                                                                                |
| `artifact-name`  | `agentrail-readiness-report` | Name of the uploaded artifact, and of the comment this run updates. Give each run its own when the Action runs more than once in a workflow.                                                                                                                                                                      |
| `github-token`   | `${{ github.token }}`        | Token for the optional pull request comment.                                                                                                                                                                                                                                                                      |

Every input reaches the shell through `env`, never `${{ }}` inside a `run`
script, so a crafted URL or path cannot inject a command.

## Outputs

| Output      | What it holds                                                                                                                                                                   |
| :---------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `score`     | The local readiness score (0-100), or empty when the site could not be scored (it needs a sign-in, say) or no report was written.                                               |
| `exit-code` | The CLI's exit code: 0 pass, 1 below `fail-below` or regressed against `baseline`, 2 usage (or a `baseline` file that is not a JSON report), 4 unreachable, 5 unexpected error. |
| `json`      | Path of the JSON report on the runner, or empty when none was written. Pass it to a later run's `baseline`.                                                                     |

## When the step fails

- **`fail-below`.** With the default `0`, a score never fails the step, and
  neither does a site that could not be scored: a missing score is below any
  threshold above 0 and passes at 0. Set `fail-below: 1` or more to fail when
  the site cannot be scored.
- **`baseline`.** The step fails when the score is lower than the
  baseline's, when the baseline was scored and this run was not, or when a
  check that passed in the baseline now falls short (failed, warning, or a
  read that failed), even if the score went up. A check that is new to the
  catalog, or that is not counted in either run, is not compared. A baseline
  made with a different profile (`emulate-agents`, say) prints a warning and
  is still compared.
- **Always.** Exit codes 2, 4 and 5 fail the step.

## Examples

### A preview built and served in the job

The surest preview: the job builds the pull request's code and serves it,
so the check reads exactly that commit. Scanning production first gives the
baseline.

```yaml
on: pull_request

permissions:
  contents: read
  pull-requests: write

jobs:
  readiness:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - run: npm ci && npm run build
      - run: npm run preview -- --port 4321 &
      - run: curl --fail --silent --retry 30 --retry-delay 2 --retry-all-errors --output /dev/null http://127.0.0.1:4321

      - id: production
        uses: agentrail-co/agentrail/action@v1
        with:
          url: https://example.com
          artifact-name: agentrail-readiness-production

      - uses: agentrail-co/agentrail/action@v1
        with:
          url: http://127.0.0.1:4321
          baseline: ${{ steps.production.outputs.json }}
          comment: 'true'
```

### A Netlify Deploy Preview

Netlify publishes a pull request's Deploy Preview at
`https://preview.example.com` (for example, your Netlify Deploy Preview URL). Wait for it to
answer before the check. Until the new deploy is published, that URL serves
the previous push's deploy.

```yaml
on: pull_request

permissions:
  contents: read
  pull-requests: write

jobs:
  readiness:
    runs-on: ubuntu-latest
    env:
      PREVIEW: https://preview-${{ github.event.pull_request.number }}.example.com
    steps:
      - run: curl --fail --silent --show-error --retry 30 --retry-delay 10 --retry-all-errors --output /dev/null "$PREVIEW"

      - id: production
        uses: agentrail-co/agentrail/action@v1
        with:
          url: https://example.com
          artifact-name: agentrail-readiness-production

      - uses: agentrail-co/agentrail/action@v1
        with:
          url: ${{ env.PREVIEW }}
          baseline: ${{ steps.production.outputs.json }}
          comment: 'true'
```

### A Vercel preview deployment

Vercel can start a workflow once a deployment is ready, with a
`repository_dispatch` event of type `vercel.deployment.success` whose
`client_payload.url` is the deployment's URL (see Vercel's
external pipelines documentation).
That event is not a pull request, so the Action writes the Job Summary and
the artifact but does not comment. `agentrail check` sends no Deployment
Protection bypass header, so a protected preview cannot be read.

```yaml
on:
  repository_dispatch:
    types: [vercel.deployment.success]

jobs:
  readiness:
    runs-on: ubuntu-latest
    steps:
      - id: production
        uses: agentrail-co/agentrail/action@v1
        with:
          url: https://example.com
          artifact-name: agentrail-readiness-production

      - uses: agentrail-co/agentrail/action@v1
        with:
          url: ${{ github.event.client_payload.url }}
          baseline: ${{ steps.production.outputs.json }}
```

### A baseline kept in the repository

A report committed to the repository works too. The path is read from the
workspace, so check the repository out first.

```yaml
- uses: actions/checkout@v7
- uses: agentrail-co/agentrail/action@v1
  with:
    url: https://example.com
    baseline: .agentrail/baseline.json
```

Write it with `npx agentrail-cli check https://example.com --format json > .agentrail/baseline.json`,
and write it again whenever you accept a new score.

### More than one run

Give each run its own `artifact-name`, so each uploads its own artifact and
updates its own pull request comment.

## What the Action runs

The Action runs the `agentrail-cli` version it pins, with `npx`, on Node 22.12
or newer (it installs Node 24 when the runner's Node is older). Releases move
the `v1` tag; pin a full release tag or a commit SHA to choose when you take
a new version.
