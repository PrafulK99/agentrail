import { z } from 'zod';

import { readinessResourcesSchema } from './presentation.js';

export const AGENT_READINESS_OUTCOMES = [
  'pass',
  'fail',
  'not_applicable',
  'unverified',
] as const;
export const AGENT_READINESS_CHECK_MATURITIES = [
  'standard',
  'proposal',
  'experimental',
  'heuristic',
] as const;

/** A score's letter grade, best first. */
export const READINESS_GRADES = ['A+', 'A', 'B', 'C', 'D', 'F'] as const;
export type ReadinessGrade = (typeof READINESS_GRADES)[number];

const identifierSchema = z.string().trim().min(1);

export const agentReadinessOutcomeSchema = z.enum(AGENT_READINESS_OUTCOMES);

export const agentReadinessAssertionSchema = z
  .object({
    id: identifierSchema,
    outcome: agentReadinessOutcomeSchema,
    reasonCode: identifierSchema,
    evidenceIds: z.array(identifierSchema).readonly(),
  })
  .strict()
  .meta({ id: 'AgentReadinessAssertion' });

export const agentReadinessFindingSchema = z
  .object({
    checkId: identifierSchema,
    checkVersion: identifierSchema,
    resourceId: identifierSchema,
    surfaceIds: z.array(identifierSchema).readonly(),
    outcome: agentReadinessOutcomeSchema,
    reasonCode: identifierSchema,
    evidenceIds: z.array(identifierSchema).readonly(),
    assertions: z.array(agentReadinessAssertionSchema).min(1).readonly(),
  })
  .strict()
  .meta({ id: 'AgentReadinessFinding' });

/** One of the check families the engine ran before the scoring method: shown, never counted. */
export const agentReadinessCheckSchema = z
  .object({
    id: identifierSchema,
    version: identifierSchema,
    family: identifierSchema,
    maturity: z.enum(AGENT_READINESS_CHECK_MATURITIES),
    supportedVersions: z.array(identifierSchema).min(1).readonly(),
    /** The assertion IDs a finding may hold; null when the check has one part. */
    parts: z.array(identifierSchema).min(1).readonly().nullable(),
  })
  .strict()
  .meta({ id: 'AgentReadinessCheck' });

export type AgentReadinessOutcome = z.infer<typeof agentReadinessOutcomeSchema>;
export type AgentReadinessAssertion = z.infer<
  typeof agentReadinessAssertionSchema
>;
export type AgentReadinessFinding = z.infer<typeof agentReadinessFindingSchema>;
export type AgentReadinessCheck = z.infer<typeof agentReadinessCheckSchema>;

export type Outcome = AgentReadinessOutcome;
export type Assertion = AgentReadinessAssertion;
export type Finding = AgentReadinessFinding;

/**
 * The scoring method: the check catalogue's numbers (layers, weights, points,
 * bonus and labels) and the formula that adds them up. It changes when they
 * change, so two scans scored by different methods are never compared check
 * by check. Method 3 uses catalogue 1.42.0.
 */
export const READINESS_METHOD = 3;

/**
 * The methods a stored result may have been scored by: this one and the one
 * before it (catalogue 1.27.0 numbers, the version-2 formula). A stored scan
 * keeps the score it was given; nothing rescores it.
 */
export const READINESS_READABLE_METHODS = [2, READINESS_METHOD] as const;
export const readinessMethodSchema = z.union([
  z.literal(READINESS_READABLE_METHODS[0]),
  z.literal(READINESS_READABLE_METHODS[1]),
]);

export const READINESS_LAYERS = [
  'discovery',
  'access',
  'usability',
  'payments',
] as const;

/** What the scanned address is, decided by the engine from the evidence. */
export const READINESS_SCAN_KINDS = [
  'website',
  'mcp-server',
  'mcp-app',
] as const;

export const READINESS_CHECK_STATUSES = [
  'passed',
  'warning',
  'failed',
  'not_applicable',
  'couldnt_check',
] as const;

export const readinessLayerSchema = z.enum(READINESS_LAYERS);
export const readinessScanKindSchema = z.enum(READINESS_SCAN_KINDS);
export const readinessCheckStatusSchema = z.enum(READINESS_CHECK_STATUSES);

/** The values a check's detail sentence is built from, on read. */
export const readinessDetailsSchema = z.record(
  z.string(),
  z.union([z.string(), z.number()]),
);

export const readinessCheckResultSchema = z
  .object({
    id: identifierSchema,
    version: identifierSchema,
    status: readinessCheckStatusSchema,
    earned: z.number().nonnegative().finite(),
    points: z.number().int().nonnegative(),
    reasonCode: identifierSchema,
    details: readinessDetailsSchema,
    /** Points the score would gain with this check passed; null unless it counted and fell short. */
    fixGain: z.number().int().nonnegative().nullable(),
    /** Positions in the result's `findings`. */
    findings: z.array(z.number().int().nonnegative()).readonly(),
  })
  .strict()
  .meta({ id: 'AgentReadinessCheckResult' });

export const readinessLayerResultSchema = z
  .object({
    id: readinessLayerSchema,
    weight: z.number().int().positive(),
    earned: z.number().nonnegative().finite(),
    possible: z.number().nonnegative().finite(),
  })
  .strict()
  .meta({ id: 'AgentReadinessLayerResult' });

/**
 * A scored scan, as `result.json` holds it and the API reads it. Names,
 * grades, sentences and fix steps are worked out on read, never stored.
 * A begins at 90 and A+ begins at 95.
 */
export const readinessResultSchema = z
  .object({
    method: readinessMethodSchema,
    scanKind: readinessScanKindSchema,
    /** Why the scan has no score; null when it has one. */
    unscored: z.literal('sign_in_required').nullable(),
    score: z.number().int().min(0).max(100).nullable(),
    layers: z.array(readinessLayerResultSchema).readonly(),
    checks: z.array(readinessCheckResultSchema).readonly(),
    /** The checks' findings first, then the earlier families'. */
    findings: z.array(agentReadinessFindingSchema).readonly(),
    resources: readinessResourcesSchema,
  })
  .strict()
  .refine((result) => (result.score === null) === (result.unscored !== null), {
    message: 'a result has a score exactly when nothing made it unscored',
  })
  .meta({ id: 'AgentReadinessResult' });

export type ReadinessLayer = z.infer<typeof readinessLayerSchema>;
export type ReadinessScanKind = z.infer<typeof readinessScanKindSchema>;
export type ReadinessCheckStatus = z.infer<typeof readinessCheckStatusSchema>;
export type ReadinessDetails = z.infer<typeof readinessDetailsSchema>;
export type ReadinessCheckResult = z.infer<typeof readinessCheckResultSchema>;
export type ReadinessLayerResult = z.infer<typeof readinessLayerResultSchema>;
export type ReadinessResult = z.infer<typeof readinessResultSchema>;
