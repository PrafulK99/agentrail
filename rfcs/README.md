# Request for Comments (RFCs)

Significant changes to Agentrail's public specifications — especially **Agent Readiness scoring weights, new scored checks, and `READINESS_METHOD` bumps** — go through a 14-day public RFC here before merging.

## How to submit an RFC

1. Open a pull request adding `rfcs/NNNN-short-title.md` with:
   - **Motivation:** What agent behavior or protocol gap this addresses.
   - **Specification:** Exact deterministic rules and the 5 evidence cases (`valid`, `invalid`, `missing`, `blocked`, `unsupported`).
   - **Scoring impact:** Proposed points/layer and impact on existing scores.
   - **Alternatives considered:** Why simpler or different rules were rejected.
2. Maintainers open a companion GitHub Discussion and leave the RFC open for **14 days** for community review.
3. Approved scoring changes batch into the next quarterly method release (bug fixes that do not alter weights ship continuously).
