import { z } from 'zod';

export const SIMULATION_RUN_VALIDITIES = [
  'valid',
  'excluded_baseline',
  'excluded_infra',
  'excluded_provider_credit',
  'excluded_provider_refusal',
  'excluded_persona_failure',
  'excluded_never_reached_model',
] as const;

export const SIMULATION_RECORD_OBSERVABILITIES = [
  'complete',
  'partial_network',
  'partial_stream',
  'unobservable',
] as const;

export const SIMULATION_ASK_TYPES = ['comparison', 'job', 'info'] as const;

export const SIMULATION_JUDGING_STATUSES = [
  'queued',
  'judging',
  'judged',
  'partial',
  'skipped',
  'unobservable',
  'failed',
] as const;

export const SIMULATION_FAULT_CLASSES = [
  'product_bug',
  'product_docs',
  'missing_surface',
  'access_blocked',
  'human_only_wall',
  'stale_credential',
  'expected_gate_cleared',
  'protocol_probe',
  'agent_mistake',
] as const;

export const SIMULATION_COVERAGE_FAILURE_TYPES = [
  'provider_error',
  'refused',
  'rejected_citation',
  'rejected_product',
  'schema_error',
  'unobservable',
  'internal_error',
] as const;

export const SIMULATION_LLM_VALIDATOR_STATUSES = [
  'passed',
  'rejected_citation',
  'rejected_product',
  'refused',
  'schema_error',
  'provider_error',
] as const;

export const simulationRunValiditySchema = z.enum(SIMULATION_RUN_VALIDITIES);
export const simulationRecordObservabilitySchema = z.enum(
  SIMULATION_RECORD_OBSERVABILITIES,
);
export const simulationAskTypeSchema = z.enum(SIMULATION_ASK_TYPES);
export const simulationJudgingStatusSchema = z.enum(
  SIMULATION_JUDGING_STATUSES,
);
export const simulationFaultClassSchema = z.enum(SIMULATION_FAULT_CLASSES);
export const simulationCoverageFailureTypeSchema = z.enum(
  SIMULATION_COVERAGE_FAILURE_TYPES,
);
export const simulationLlmValidatorStatusSchema = z.enum(
  SIMULATION_LLM_VALIDATOR_STATUSES,
);

/** The persisted summary projected onto a run list item. */
export const simulationJudgingConclusionSchema = z.object({
  kind: z.string().describe('Machine-readable verdict category.'),
  label: z.string().describe('Human-readable summary of the verdict.'),
  tone: z
    .enum(['positive', 'negative', 'neutral'])
    .describe(
      'Overall verdict tone for CI gating: positive, negative, or neutral.',
    ),
  detail: z
    .string()
    .optional()
    .describe('Additional verdict detail when available.'),
});

export type SimulationRunValidity = z.infer<typeof simulationRunValiditySchema>;
export type SimulationRecordObservability = z.infer<
  typeof simulationRecordObservabilitySchema
>;
export type SimulationAskType = z.infer<typeof simulationAskTypeSchema>;
export type SimulationJudgingStatus = z.infer<
  typeof simulationJudgingStatusSchema
>;
export type SimulationFaultClass = z.infer<typeof simulationFaultClassSchema>;
export type SimulationCoverageFailureType = z.infer<
  typeof simulationCoverageFailureTypeSchema
>;
export type SimulationLlmValidatorStatus = z.infer<
  typeof simulationLlmValidatorStatusSchema
>;
export type SimulationJudgingConclusion = z.infer<
  typeof simulationJudgingConclusionSchema
>;
