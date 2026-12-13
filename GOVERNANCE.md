# Governance

This document describes how decisions, scoring methods, and maintainership work in `agentrail-co/agentrail`.

## What this repository is

This is the standalone Agentrail repository. It includes the self-hosted Core apps and libraries, the Agent Readiness check, and the `agentrail` command line.

- **Core** lives in `apps/` and `packages/`.
- **`agentrail-cli`** (`cli/`) is the only package this repository publishes to npm. It installs the `agentrail` command, which bundles the readiness engine, probe, and readiness contracts. Its signed-in commands work with Agentrail Cloud or a self-hosted server.
- **The engine, probe, contracts and config** (`packages/agent-readiness`, `packages/readiness-probe`, `packages/readiness-contracts`, `packages/config`) are private workspace packages, never published on their own. Changes are developed and reviewed in this repository. See [CONTRIBUTING.md](./CONTRIBUTING.md).
- **The GitHub Action** (`action/`) runs a pinned `agentrail-cli` release; its `v1` tag moves only after that release is on npm.

## License

Core code is licensed under the [Apache License, Version 2.0](./LICENSE). Contributions require DCO sign-off. See [CONTRIBUTING.md](./CONTRIBUTING.md). Vendored specifications keep their own licenses, attributed in [NOTICE](./NOTICE) with their texts in [LICENSES/](./LICENSES/).

## Scoring method governance (`rfcs/`)

Neutrality and reproducibility are core to Agent Readiness:

- **Bug fixes & edge cases** (fixing a parser bug or false positive without changing scoring weights) ship continuously as patch releases.
- **Scoring-weight changes, new scored checks, and scoring-method version bumps** go through a **14-day public RFC** in [`rfcs/`](./rfcs/) and batch into quarterly versioned method releases so scores remain stable and comparable.
- New checks start as **emerging** (run and shown, never scored) until an RFC promotes them.
- Agentrail retains final tie-breaking authority on scoring weights to prevent score gaming.

## Contributor ladder

1. **Contributor:** Anyone with a merged PR — credited in release notes and changelogs.
2. **Triager:** Repeat contributors (3+ merged PRs or sustained issue triage) granted GitHub `triage` permissions to label issues and guide newcomers.
3. **Area Maintainer:** Contributors with sustained ownership of a check family, protocol specification, or CLI/Action area — listed in `CODEOWNERS` with review/approval authority for that area and invited to scoring-method reviews.

## Relationship to Agentrail Cloud

Agentrail Cloud (hosted simulations, scheduled scans, model-decided site facts, registry lookups, and managed infrastructure) is operated separately by Agentrail and funds the ongoing development of this open-source project. The same engine scores both; a local `agentrail check` states the profile it ran under and is not presented as comparable with Cloud scores.
