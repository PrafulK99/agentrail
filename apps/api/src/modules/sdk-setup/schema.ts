import { canonicalUuidSchema } from '@agentrail/contracts';
import { z } from 'zod';

export {
  sdkSetupAddRepositoryRequestSchema,
  sdkSetupAvailabilitySchema,
  sdkSetupClaimRequestSchema,
  sdkSetupClaimResponseSchema,
  sdkSetupGithubSchema,
  sdkSetupHeartbeatSchema,
  sdkSetupLocalPlanSchema,
  sdkSetupLocalReportRequestSchema,
  sdkSetupLocalReportResponseSchema,
  sdkSetupPlanReadSchema,
  sdkSetupPlanViewSchema,
  sdkSetupRepositoryChoicesSchema,
  sdkSetupRunnerReportResponseSchema,
  sdkSetupRunnerReportSchema,
  sdkSetupServiceChangeRequestSchema,
  sdkSetupStartRequestSchema,
  simulationLeaseResponseSchema,
  workspaceParamsSchema,
} from '@agentrail/contracts';

export const planRepositoryParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    planId: canonicalUuidSchema,
    repositoryId: canonicalUuidSchema,
  })
  .strict();

export const planServiceParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    planId: canonicalUuidSchema,
    serviceId: canonicalUuidSchema,
  })
  .strict();

export const planRepositoryAttemptParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    planId: canonicalUuidSchema,
    repositoryId: canonicalUuidSchema,
    attemptId: canonicalUuidSchema,
  })
  .strict();
