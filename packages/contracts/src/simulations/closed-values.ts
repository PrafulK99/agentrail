import { z } from 'zod';

/**
 * The closed value sets of the simulation runtime. Each is a set the
 * product defines and the code branches on, so each is a PostgreSQL enum.
 *
 * Agents, providers and models are deliberately absent: they are sets the
 * market defines, they live in `simulation_agents` and
 * `simulation_agent_models`, and adding one must not be a migration.
 *
 * Parity with the generated database unions is proven under `typecheck` by
 * `agentrail/apps/api/test/contracts-database-enum-parity.test.ts`, because
 * `agentrail/packages/db` cannot import this package.
 */

export const SIMULATION_RUN_STATES = ['queued', 'running', 'ended'] as const;

/**
 * Shared by runs and executions, copied rather than mapped: a run's ending is
 * literally its final execution's ending. `interrupted` exists because none of
 * the other four can honestly describe a run whose every attempt was killed by
 * our own infrastructure after the agent had started.
 */
export const SIMULATION_RUN_ENDINGS = [
  'finished',
  'agent_failed',
  'time_limit_reached',
  'could_not_start',
  'interrupted',
  /**
   * A queued test run whose test was cancelled (a PR check superseded, or its
   * pull request closed): it never started, and counts on neither side.
   */
  'cancelled',
] as const;

/**
 * The three stages an execution enters. `queued` and `ended` are not here:
 * they belong to the run's `created_at` and the execution's `ended_at`, and
 * the read path composes the five for display.
 */
export const SIMULATION_STAGES = ['preparing', 'running', 'finishing'] as const;

export const SIMULATION_ARTIFACT_KINDS = [
  'stream',
  'stderr',
  'session',
  'workspace',
  'diff',
  'network',
  'setup',
  'state_read',
  'browser',
  'simulated_user',
] as const;

/**
 * How often a workspace's prompts run on the schedule: each UTC day, or each
 * week from Monday 00:00 UTC.
 */
export const SIMULATION_CADENCES = ['daily', 'weekly'] as const;

export const simulationRunStateSchema = z.enum(SIMULATION_RUN_STATES);
export const simulationRunEndingSchema = z.enum(SIMULATION_RUN_ENDINGS);
export const simulationStageSchema = z.enum(SIMULATION_STAGES);
export const simulationArtifactKindSchema = z.enum(SIMULATION_ARTIFACT_KINDS);
export const simulationCadenceSchema = z.enum(SIMULATION_CADENCES);

export type SimulationRunState = z.infer<typeof simulationRunStateSchema>;
export type SimulationRunEnding = z.infer<typeof simulationRunEndingSchema>;
export type SimulationStage = z.infer<typeof simulationStageSchema>;
export type SimulationArtifactKind = z.infer<
  typeof simulationArtifactKindSchema
>;
export type SimulationCadence = z.infer<typeof simulationCadenceSchema>;

/**
 * The surface a step touched: shared by a workflow version's alternatives and
 * judging's data points.
 */
export const SIMULATION_SURFACES = [
  'website',
  'docs',
  'api',
  'api_via_sdk',
  'sdk',
  'cli',
  'mcp_server',
  'web_app',
  'sign_up',
  'platform_app',
  'agent_skill',
  'extension',
  'other',
] as const;

/** One value per judged data point; the first thirteen are kept from October. */
export const SIMULATION_DATA_POINT_KINDS = [
  'final_choice',
  'unlisted_product_name',
  'mentioned',
  'discovered',
  'discovery_available',
  'searches_before_answer',
  'pages_before_answer',
  'recommended',
  'reason_against',
  'claimed_outcome',
  'failure_kind',
  'surface_used',
  'step_reached',
  'signal',
  'outcome',
  'needed_person',
  'first_error',
  'stuck',
  'product_touching_steps',
  'steps_after_dead_end',
  'repeated_steps',
  'served_edit',
  'product_step',
  'company_host_visited',
  'used_product',
  'visited_docs',
  'step_attempted',
  'step_succeeded',
  'product_error',
  'judged_phases',
] as const;

/**
 * How a judgment names a product: the workspace's own or a competitor, by
 * vault key, or one nobody listed by the name the agent wrote.
 */
export const SIMULATION_JUDGED_PRODUCT_KINDS = [
  'workspace_product',
  'competitor',
  'unlisted',
] as const;

/** Why a run has no final choice. */
export const SIMULATION_NO_CHOICE_REASONS = [
  'asked_question',
  'listed_without_choosing',
  'no_answer',
  'diy_built_own',
] as const;

/** `neither` covers a third product as well as no choice. */
export const SIMULATION_HEAD_TO_HEAD_RESULTS = [
  'won',
  'lost',
  'neither',
] as const;

export const SIMULATION_CLAIMED_OUTCOMES = [
  'done',
  'partly_done',
  'not_done',
  'asked_question',
] as const;

/** The first five are problems in the product; the rest are everything else. */
export const SIMULATION_FAILURE_KINDS = [
  'product_api_error',
  'product_docs_problem',
  'package_install_failure',
  'version_conflict',
  'missing_credentials',
  'environment',
  'agent_code',
  'existing_code',
  'network',
  'not_a_problem',
] as const;

/** `no_record` is a run with nothing stored to read, not a judging failure. */
export const SIMULATION_JUDGING_STATES = [
  'judging',
  'judged',
  'failed',
  'no_record',
] as const;

export const SIMULATION_COVERAGE_OUTCOMES = ['judged', 'failed'] as const;

/** A signal the record could not evaluate is `unavailable`. */
export const SIMULATION_SIGNAL_VERDICTS = [
  'done',
  'not_done',
  'unavailable',
] as const;

export const SIMULATION_OUTCOMES = [
  'used_the_product',
  'needed_person_then_used',
  'didnt_get_there',
  'not_reached',
  'undetermined',
  'done_expected_route',
  'done_other_route',
  'done_needed_person',
  'not_reached_diy',
  'not_reached_competitor',
  'not_reached_other',
  'unobservable',
] as const;

export const SIMULATION_JUDGING_TRIGGERS = [
  'run_ended',
  'products_changed',
  'judged_again',
] as const;

export const simulationSurfaceSchema = z.enum(SIMULATION_SURFACES);
export const simulationDataPointKindSchema = z.enum(
  SIMULATION_DATA_POINT_KINDS,
);
export const simulationJudgedProductKindSchema = z.enum(
  SIMULATION_JUDGED_PRODUCT_KINDS,
);
export const simulationNoChoiceReasonSchema = z.enum(
  SIMULATION_NO_CHOICE_REASONS,
);
export const simulationHeadToHeadResultSchema = z.enum(
  SIMULATION_HEAD_TO_HEAD_RESULTS,
);
export const simulationClaimedOutcomeSchema = z.enum(
  SIMULATION_CLAIMED_OUTCOMES,
);
export const simulationFailureKindSchema = z.enum(SIMULATION_FAILURE_KINDS);
export const simulationJudgingStateSchema = z.enum(SIMULATION_JUDGING_STATES);
export const simulationCoverageOutcomeSchema = z.enum(
  SIMULATION_COVERAGE_OUTCOMES,
);
export const simulationSignalVerdictSchema = z.enum(SIMULATION_SIGNAL_VERDICTS);
export const simulationOutcomeSchema = z.enum(SIMULATION_OUTCOMES);

export type SimulationSurface = z.infer<typeof simulationSurfaceSchema>;
export type SimulationDataPointKind = z.infer<
  typeof simulationDataPointKindSchema
>;
export type SimulationJudgedProductKind = z.infer<
  typeof simulationJudgedProductKindSchema
>;
export type SimulationNoChoiceReason = z.infer<
  typeof simulationNoChoiceReasonSchema
>;
export type SimulationHeadToHeadResult = z.infer<
  typeof simulationHeadToHeadResultSchema
>;
export type SimulationClaimedOutcome = z.infer<
  typeof simulationClaimedOutcomeSchema
>;
export type SimulationFailureKind = z.infer<typeof simulationFailureKindSchema>;
export type SimulationJudgingState = z.infer<
  typeof simulationJudgingStateSchema
>;
export type SimulationCoverageOutcome = z.infer<
  typeof simulationCoverageOutcomeSchema
>;
export type SimulationSignalVerdict = z.infer<
  typeof simulationSignalVerdictSchema
>;
export type SimulationOutcome = z.infer<typeof simulationOutcomeSchema>;

/**
 * What a run is for: a scenario run is judged into results, a gate run proves
 * a workflow version, and a baseline run measures a harness's own overhead in
 * the internal workspace.
 */
export const SIMULATION_RUN_KINDS = ['scenario', 'gate', 'baseline'] as const;

/** Which of a workflow version's two gate runs a gate run is. */
export const SIMULATION_GATE_RUNS = ['known_good', 'do_nothing'] as const;

/**
 * Whether the product's MCP server is left for the agent to find, or set up
 * in the agent's configuration before it starts.
 */
export const SIMULATION_MCP_SETTINGS = ['found', 'preinstalled'] as const;

/**
 * Where a run's test key goes: swapped in by the proxy for a placeholder, or
 * given to the agent as an environment variable (signed requests).
 */
export const SIMULATION_KEY_PLACEMENTS = ['proxy_swap', 'environment'] as const;

/**
 * A stored test credential's kind. `emailed_code` is a login whose sign-in is
 * a code mailed to our address: it has no password, and only brand discovery
 * stores it (a code for a person's own address would go to them), so the
 * person's PUT takes `api_key` and `login` only.
 */
export const SIMULATION_TEST_CREDENTIAL_KINDS = [
  'api_key',
  'login',
  'emailed_code',
] as const;

export const SIMULATION_INSTALL_PROBE_STATES = [
  'waiting',
  'running',
  'ended',
] as const;

export const simulationRunKindSchema = z.enum(SIMULATION_RUN_KINDS);
export const simulationGateRunSchema = z.enum(SIMULATION_GATE_RUNS);
export const simulationMcpSettingSchema = z.enum(SIMULATION_MCP_SETTINGS);
export const simulationKeyPlacementSchema = z.enum(SIMULATION_KEY_PLACEMENTS);
export const simulationTestCredentialKindSchema = z.enum(
  SIMULATION_TEST_CREDENTIAL_KINDS,
);
export const simulationInstallProbeStateSchema = z.enum(
  SIMULATION_INSTALL_PROBE_STATES,
);

export type SimulationRunKind = z.infer<typeof simulationRunKindSchema>;
export type SimulationGateRun = z.infer<typeof simulationGateRunSchema>;
export type SimulationMcpSetting = z.infer<typeof simulationMcpSettingSchema>;
export type SimulationKeyPlacement = z.infer<
  typeof simulationKeyPlacementSchema
>;
export type SimulationTestCredentialKind = z.infer<
  typeof simulationTestCredentialKindSchema
>;
export type SimulationInstallProbeState = z.infer<
  typeof simulationInstallProbeStateSchema
>;
