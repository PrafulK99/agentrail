import { z } from 'zod';
import {
  simulationAskTypeSchema,
  simulationFaultClassSchema,
  simulationJudgingConclusionSchema,
  simulationJudgingStatusSchema,
  simulationRecordObservabilitySchema,
  simulationRunValiditySchema,
} from './judging.js';
import { simulationDataPointKindSchema } from './closed-values.js';

// Values carried in the run Results response and interpreted by its clients.
export const SIMULATION_RESULT_VALUES = {
  yes: 'Yes',
  no: 'No',
  claimedDone: 'Done',
  claimedDoneMismatch: 'Claimed done, but the workflow was not completed',
  absentProductName: 'Product name unavailable',
} as const;

export const simulationRunResultsSchema = z
  .strictObject({
    attempt: z.number().int().positive().nullable(),
    judgingStatus: simulationJudgingStatusSchema.nullable(),
    runValidity: simulationRunValiditySchema.nullable(),
    askType: simulationAskTypeSchema.nullable(),
    recordObservability: simulationRecordObservabilitySchema.nullable(),
    conclusion: simulationJudgingConclusionSchema.nullable(),
    consistencyFlags: z.array(z.string()),
    recordComplete: z.boolean().nullable(),
    state: z.enum(['not_judged', 'judging', 'judged', 'failed', 'no_record']),
    cause: z.string().nullable(),
    sections: z.array(
      z.strictObject({
        kind: simulationDataPointKindSchema,
        label: z.string(),
        state: z.enum(['judged', 'failed', 'earlier_version', 'not_judged']),
        cause: z.string().nullable(),
        items: z.array(
          z.strictObject({
            faultClass: simulationFaultClassSchema.nullable().optional(),
            errorCode: z.string().nullable().optional(),
            requestSummary: z.string().nullable().optional(),
            replySummary: z.string().nullable().optional(),
            subjectHost: z.string().nullable().optional(),
            subject: z.string().nullable(),
            value: z.string(),
            seq: z.number().int().nullable(),
            evidence: z.string().nullable(),
          }),
        ),
      }),
    ),
  })
  .meta({ id: 'SimulationRunResults' });
export type SimulationRunResults = z.infer<typeof simulationRunResultsSchema>;
