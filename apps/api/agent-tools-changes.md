# Agent tool changes

What changed in the tools agents use through the MCP server and the CLI,
newest first.

A change that breaks an agent already using a tool is declared here, in the
pull request that makes it, on a line starting `- Breaking:` that names the
tool in backticks. Breaking means a call that worked before can now fail: the
tool is removed or renamed, an input is removed or newly required, an input
accepts less than it did, or the tool now needs the Admin role or left the
read-only server. CI compares `agent-tools.json` with the pull request's base
and fails on a breaking change not declared here
(`pnpm --filter @agentrail/api agent-tools:breaking <base>`).

## 2026-12-08

- `journeys_list`, `journeys_get`, `journeys_get_steps` (new, Member,
  read-only): list or summarize linked real-traffic journeys, inspect one
  journey (or its `movedTo` target), and read cursor-paged ordered steps.
- `alerts_list`, `alerts_get_stop`, `alerts_list_stop_journeys` (new, Member,
  read-only): list journey alert stops in table view, read one stop's full
  detail and judged replay explanation, and list the journeys that stopped
  there.

## 2026-11-27

- `readiness_get_scan` takes an optional `view`: `summary` leaves out the
  findings and the earlier check families, and keeps what a check looked at,
  its detail, fix steps and finding ids only on checks that did not pass;
  `full`, the default, is the whole result as before.
- `brand_get_vault` takes an optional `kinds`, such as `["competitor"]`, and
  returns only those entities, from the live vault or a version.
- `simulations_create_scenario` and `simulations_update_scenario` say what
  `heldOut` does: a held-out scenario is also shown in no list in the app.

## 2026-11-23

- `simulations_get_logs` accepts three more `kinds`: `browser` (the run's
  browser), `mcp` (the product's MCP servers) and `cli` (installs, network
  calls and package command lines), which these calls now carry instead of
  `tools`. A shell command that only reads a page with one `curl` or `wget`
  GET is now a `web` fetch of that address.
- `simulations_get_journey` steps carry `surface`, browser and MCP calls are
  `browse` and `mcp_call` steps instead of `command`, a page's site names the
  workspace's product or a competitor from the run's Brand Vault version,
  and the journey carries `browser`.

## 2026-11-21

- `evaluations_change_workflow_surface` (new, Admin): moves a workflow's job
  to another surface of its product and asks for it to be tried there; the
  job is not added back on the old surface.
- `evaluations_get_workflow_last_attempt` (new, Member): what Agentrail's
  last attempt at a workflow's job did and met, in the agent's own words
  (its steps, and how it ended), for explaining why it did not get done.
- Breaking: `evaluations_create_workflow` takes a job in one sentence
  (`job`, with optional `productKey` and `surfaces`) instead of a complete
  definition, and returns `items`: one workflow on each surface (every
  surface the product has when `surfaces` is not given), each with `added`.
  Agentrail writes the goal, tries the job on each surface, and writes the
  steps from that attempt. A complete definition is saved with
  `evaluations_update_workflow`.
- Breaking: `evaluations_update_workflow` takes `browser` (true or false) in
  place of `browserSetup`, and `baseVersionId` is the version in use.
- `evaluations_check_workflow_readiness` starts nothing: it reads what the
  workflow's last attempt met (now read-only).
- `evaluations_regenerate_workflow` asks for the job to be tried again on
  its surface; a definition a person wrote stays in use, and nothing is
  written beside it.
- `evaluations_list_workflows` and `evaluations_get_workflow` no longer
  return a definition's check state (`status`, `attentionReason`, `reason`),
  `pendingVersion` or `gateRuns`; each workflow carries its `surface` and
  `lastAttempt`, each version `inUse`, `job`, `outcome` and `browser`.

## 2026-11-20

- `brand_get_access` (new, Admin): whether Agentrail's product discovery
  agent got into the workspace's product with its own test account, and when
  refused, why and what a person can do (the Access page's read).
- `simulations_list_scenarios` lists scenarios in priority order, then by
  creation, and takes an optional `surface` (a surface, or `any` for
  scenarios with no workflow). Every scenario now carries its `surface` and
  `browser`; its cursor is a new opaque value, so a cursor issued before
  this change is refused.
- `simulations_create_scenario` and `simulations_update_scenario` take an
  optional `browser`.

## 2026-11-17

- `simulations_get_network` no longer returns `dns` rows, rows for
  Agentrail's own services (hosts ending `.internal`, such as the credential
  gateway), or a URL's query and fragment. `simulations_get_journey` names
  no `.internal` host.
- `simulations_get_analytics` breaks completion and chosen down by product
  too (`dimension: product`, grouped by the product the run's scenario is
  about), and each grouped failure lists its runs per product.
- `simulations_list_analytics_runs` accepts `dimension: product`.
- `simulations_list_analytics_reasons` no longer requires `product`: with
  none it lists the reasons against every product of `productKind`, newest
  first.
  `product` also takes a list of keys (the reasons against any of them,
  newest first), and each quote now names its product (`productKind`,
  `productKey`).

## 2026-11-16

- `simulations_list_pr_checks` and `simulations_get_pr_check` read the
  workspace's PR checks: each check's builds, what changed, and each entry of
  the repository's `agentrail.yml` with its result on the PR build and, after
  a failure, on the base build.
- `simulations_get_pr_check_file` drafts `agentrail.yml` for a connected
  repository: one entry per workflow whose runs used its package, docs pages
  or MCP tools.
- `simulations_list_runs` and `simulations_summarize_runs` know the run
  status `cancelled`: a PR check's test run that never started because its
  check was superseded or its pull request closed.
- Breaking: `simulations_list_recommendations` no longer accepts `stage` or
  `surface`; it accepts `status` (open, fixed or muted). Recommendations are
  now raised only from the last 7 days of scheduled runs, never from research
  pages, and each returns three lines (headline, line, affects), what
  happened, its status, and a cause that is null until decided, in place of
  the failure kind, the product's answer and the proposed change.
- `simulations_get_recommendation` returns the per-agent counts, the products
  agents chose instead, the runs behind it, the capability that proves a find
  or choose problem true, and `prompt`, evidence-only text for a coding agent,
  in place of the change, its reason and its evidence references.
- `simulations_get_analytics` gains `efficiency` (with `interval`: per ask
  and pair the median product steps per done run with its count, and median
  steps and total tokens per series and period, and markers where a
  recommendation at a place the ask touched is Fixed now) and `places` (with
  `scenarioId`: per pair the masked places done runs touched, with median
  steps and bytes received, docs read against not, and the open and Fixed
  recommendations at those places). Its step medians are
  steps, steps after a dead end and repeated changes; the extra steps over a
  shortest path and their product, agent and unattributed split are gone
  (optimisation O1, D4). `evaluations_get_workflow` versions no longer carry
  `shortestSteps` or `shortestRunId`.

## 2026-11-15

- `simulations_run_scenario` is a Member tool, offered in MCP, the CLI and
  Ask Agentrail (behind its card): it starts exactly one run of one scenario
  now, on the one `agentModelId` it requires, which must be one the scenario
  runs on. A call that names no agent model is refused.

## 2026-11-11

- Breaking: `simulations_list_analytics_runs` no longer accepts `metric`
  `recommended` or `selection` `unvalidated`: the per-product funnel is
  discovered → mentioned → chosen, and every model answer counts, so no run
  is left out as unvalidated. `simulations_get_analytics` no longer returns
  the recommended measure or an `unvalidated` count among the runs not
  counted.
- `simulations_get_run`'s results no longer carry `validated` on each
  answer; its description and `simulations_list_analytics_reasons`' no
  longer mention unvalidated answers.

## 2026-11-10

- `evaluations_create_workflow`, `evaluations_update_workflow`,
  `evaluations_regenerate_workflow` and `evaluations_check_workflow_readiness`
  are Admin tools for workflow definitions. Each starts the definition's
  readiness checks, which run simulations; an edit carries the newest
  version's id. They are offered in MCP, the CLI and Ask Agentrail.
- `simulations_create_scenario` and `simulations_update_scenario` are offered
  in Ask Agentrail too, behind its approval card.
- `feedback_report_problem` takes the optional `requestReference` and
  `agent` its route accepts.
- `simulations_list_runs`, `simulations_summarize_runs` and
  `simulations_list_run_models` leave out gate runs, the checks that make a
  workflow ready, as the Executions page does; `evaluations_get_workflow`
  still links them. No input or response shape changes.

Descriptions corrected to what the tools return, with no input or result
change:

- `evaluations_get_workflow` no longer mentions a proposal waiting for an
  Admin; there has been none since 2026-11-07.
- `simulations_get_journey` says its per-step network leaves out DNS lookups
  and handshakes with no server name.
- `simulations_get_network` names the `tls_refused` and `tls_abandoned` rows.
- `simulations_list_starter_repositories` no longer points at a
  `repositoryId` input no tool has; the starters and their default are the
  same for every workspace.
- `simulations_update_settings` counts `samples` per scenario on each of its
  agent models, not per prompt and evaluation.
- `readiness_list_scans` no longer claims to say who started a scan.
- `simulations_get_analytics`, `simulations_list_analytics_runs` and
  `simulations_list_analytics_reasons` say when cost and seq are null and that
  contributing runs need the report's own filters.
- `simulations_get_changes` and `simulations_get_scenario` say which mode their
  paging inputs apply to.
- The 2026-11-03 entry says facts are accepted and rejected on the Brand
  Vault page; since 2026-11-07 a fact is live or deleted.

## 2026-11-08

- A successful MCP `initialize` is answered with an `Mcp-Session-Id` header,
  except to the `agentrail` CLI. The server keeps no session: the id is never
  checked or expired, and a client that omits it is served as before. No tool,
  input or response changes.

## 2026-11-06

- Breaking: `simulations_create_scenario` and `simulations_update_scenario` trim persona writes and reject blank personas, matching the existing database rule. Update `baseState.persona` remains an exact original value and is not normalised.

- Breaking: `simulations_update_scenario` now requires `baseState`, the complete editable state from the same scenario read as `baseVersionId`. Concurrent metadata or link edits are refused even when the ask version stays the same. A metadata-only edit still creates no ask version.

## 2026-11-05

- `simulations_get_analytics`, `simulations_list_analytics_runs` and
  `simulations_list_analytics_reasons` are read-only Member tools available
  through MCP, the CLI and Ask Agentrail.

- `simulations_list_recommendations` reads a workspace's product problems with
  stage and surface filters and cursor paging. `simulations_get_recommendation`
  reads the proposed change, its reason, last observed counts and evidence
  references. Both are read-only and available through MCP, the CLI and Ask
  Agentrail. No existing tool input or response changes.

- The new `simulations_get_scenario` returns the current ask without embedding
  all ask versions. Set `view` to `versions` and continue with `nextCursor` as
  `cursor` to read the complete saved ask history in pages. The read tool covers
  the new `GET /v1/workspaces/:workspaceId/scenarios/:scenarioId/versions`
  operation (`listScenarioVersions`); no new tool area or role is introduced.

- Added `simulations_list_scenarios`, `simulations_get_scenario` and
  `simulations_get_scenario_options` for saved asks, immutable history and
  real setup choices. These read-only tools are available through MCP, the
  CLI and Ask Agentrail.
- Added Admin tools `simulations_create_scenario` and
  `simulations_update_scenario`; edits carry the current ask version id.
  These write tools are available through MCP and the CLI, outside Home chat.
  Scenario deletion remains excluded for agents.

- `simulations_get_run` includes the selected attempt’s results and accepts an
  optional `attempt`. This existing read-only tool remains available through
  MCP, the CLI and Ask Agentrail.
- `evaluations_list_workflows` and `evaluations_get_workflow` are read-only
  Member tools for workflow definitions, editor choices and stored readiness.
  Both are available through MCP, the CLI and Ask Agentrail.
- `getJourneySummary` is explicitly covered by the existing web-only live journey decision. No tool contract changed.

The run's proxy now decrypts and records every exchange, so a run's network
rows say what each request was.

- `simulations_get_network` returns one row per line the proxy wrote, each
  with its phase (`setup`, `agent`, `after`) and its kind: `exchange` (method,
  URL, status or error, time taken, body bytes each way, decrypted, test key
  placed), `tcp`,
  `dns`, `passthrough`, `tls_refused` and `tls_abandoned`. The `lookup` and
  `connection` rows are gone.

## 2026-11-04

Runs come only from scenarios, a workflow version's gate runs and each new
agent image's baseline run, so nothing starts one from text.

- Breaking: `simulations_start` is removed.

## 2026-11-03

The Brand Vault is rebuilt as entities and facts with sources, and competitors
are entities in it.

- Breaking: `brand_update` is removed: the Brand Vault's facts are added,
  accepted and rejected on the Brand Vault page.
- Breaking: `competitors_list` is removed: competitors are entities in
  `brand_get_vault`.
- Breaking: `competitors_create` is removed.
- Breaking: `competitors_update` is removed.
- `brand_get_vault` returns the new Brand Vault: its entities, each with its
  facts and their status, and the current version's ID, in place of the nine
  fields it returned before.

Preference prompts, experience evaluations and the old judging are removed.

- Breaking: `prompts_list` is removed.
- Breaking: `prompts_get` is removed.
- Breaking: `prompts_create` is removed.
- Breaking: `prompts_update` is removed.
- Breaking: `evaluations_list` is removed.
- Breaking: `evaluations_get` is removed.
- Breaking: `evaluations_create` is removed.
- Breaking: `evaluations_update` is removed.
- Breaking: `simulations_run_prompt` is removed: a run no longer comes from a
  saved prompt.
- Breaking: `simulations_rerun` is removed, for the same reason.
- Breaking: `simulations_get_preference_analytics` is removed.
- Breaking: `simulations_get_experience_analytics` is removed.
- Breaking: `simulations_start` no longer takes `promptKind` or `promptId`.
- Breaking: `simulations_list_runs` no longer takes `promptKind`,
  `promptId`, `product`, `mentioned` or `usedInCode`, and no longer gives a
  run's `judgment`.
- Breaking: `simulations_list_run_models` no longer takes `promptKind` or
  `promptId`.
- Breaking: `simulations_summarize_runs` no longer takes `promptId`, and
  `groupBy` no longer accepts `prompt_kind`.
- Breaking: `simulations_get_logs` no longer takes the `mention` and `judge`
  kinds.
- `simulations_get_run` no longer gives the run's judgment, and
  `simulations_get_journey` no longer gives milestones, failure kinds, the
  compare and decide stages, or `judged`: every run has the understand,
  research, install, build, verify and finish stages.

## 2026-10-25

- Breaking: `simulations_get_preference_analytics` needs seconds in `from`
  and `to`.
- Breaking: `simulations_get_experience_analytics` needs seconds in `from`
  and `to`.

`2026-10-25T10:00:00Z` is accepted, `2026-10-25T10:00Z` no longer is. The zod
upgrade that clears a high-severity advisory made every date-time input follow
RFC 3339 this way. Nothing else changes.

## 2026-10-19

- Leaderboard tools, read with no workspace: `leaderboard_list_companies`
  reads the public agent-readiness ranking a page at a time with every
  category, and `leaderboard_get_company` reads one company by domain,
  with the change since its previous scored scan, its score history and
  which checks changed.
  The CLI gains `agentrail leaderboard`. Nothing existing changes.

## 2026-10-11

- Readiness scored by Agentrail's scoring model: `readiness_get_scan` answers a
  whole-number score with its grade, the four layers, and every check (layer,
  tier, label, bonus, status including warning, earned of points, "+N if
  fixed", detail sentence, fix steps and finding ids), with the earlier check
  families as `otherChecks`; per-surface scores are gone.
  `readiness_compare_scans` adds both scores, `methodsDiffer` and
  `checkChanges`. `readiness_list_scans` names the `sign_in_required` ending.
  Inputs are unchanged.

## 2026-10-10

- Agent feedback tools: `feedback_list_projects` and `feedback_get_project`
  read the workspace's feedback projects (addresses, status, suspension,
  signed-only, limits and recent refusals), and `feedback_list_reports` reads
  a project's reports, newest first, marked as agent-written content. The CLI
  runs them as `agentrail feedback …`. Where feedback is off, each says so.
- `feedback_list_placements` reads a project's named placements with the
  page views and first report each brought, and which are quiet.
- `feedback_report_problem` sends the Agentrail team a report about a problem
  with Agentrail itself, where the server names Agentrail's own project
  (`AGENTRAIL_FEEDBACK_SLUG`), 30 a minute for each person, recorded in the
  sender's audit log; the full server's instructions then invite it.

## 2026-10-08

- Agent readiness tools: `readiness_get_settings`, `readiness_list_scans`,
  `readiness_get_scan`, `readiness_get_resource_map`, `readiness_get_evidence`
  and `readiness_compare_scans` read the workspace's settings, scans, results,
  page map, evidence and comparisons; `readiness_start_scan` starts a scan or
  returns the one in progress; `readiness_create_fix_prompt` writes a fix
  prompt for chosen findings; and `readiness_update_settings` (Admin) saves the
  settings, starting a scan when readiness is on. `readiness_get_evidence`
  returns a response body, and a payload too long to return whole, 20,000
  characters a call. Where readiness does not run, each says so.
- `simulations_get_preference_analytics` and
  `simulations_get_experience_analytics` read the judged runs' analytics, one
  analytic a call.
- `simulations_get_run` gives the run's judgment: each answer with the step
  and quote that show it.
- `simulations_list_runs` gives each run's judgment, and takes `product` with
  `mentioned` or `usedInCode` to list runs by what judging found.
- `simulations_get_logs` takes the `mention` and `judge` kinds.

## 2026-10-07

- `simulations_list_runs` gives each run's `usage`: what its current attempt
  spent (tokens in and out, cache reads and writes, model calls, cost).
- `simulations_get_run` gives each attempt its own `usage`; the run's `usage`
  stays its current attempt's.

## 2026-10-06

- `simulations_get_logs` returns the rows so far while a run is still going,
  with the run's `status`, read from the log the runner keeps while the agent
  works; it said the attempt was still running before.
- `simulations_list_runs` lists every run, whatever its ending, gives each
  one's `status` (waiting, running, finished, failed, timed_out,
  couldnt_start, interrupted), and takes `status` to list one status.
- Breaking: `simulations_get_logs`, `simulations_get_changes`, `simulations_list_files`
  refuse an `attempt` above 2,147,483,647, the largest the database stores. A
  call with one failed before too, as a server error; it is now refused as
  invalid input.
- Breaking: `simulations_get_network` refuses an `attempt` above 2,147,483,647
  as invalid input too: it pages the record as `simulations_get_logs` does.

## 2026-10-05

- Breaking: `simulations_start` starts from one of our starter repositories:
  `repositoryId` replaces `repositoryUrl` and `repositoryRevision`.
- Breaking: `prompts_create` and `prompts_update` take `repositoryId`, a
  starter repository's id, instead of `repository`.
- Breaking: `evaluations_create` and `evaluations_update` take
  `repositoryId`, a starter repository's id, instead of `repository`.
- `simulations_list_starter_repositories` lists the starter repositories, with
  the ids `repositoryId` takes.
- `simulations_get_settings` and `simulations_update_settings` read and change
  how the workspace's prompts run on the schedule: samples and cadence.

## 2026-10-03

- `simulations_get_run` and `competitors_list` name an MCP Apps view in
  `_meta.ui`, and their results carry the web app's origin in `_meta`.
- The first catalog: read tools for workspaces, competitors, topics, tags,
  preference prompts, experience evaluations, the Brand Vault and simulation
  runs, and write tools for workspace content and starting runs.
