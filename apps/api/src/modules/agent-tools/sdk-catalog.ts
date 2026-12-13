import {
  canonicalUuidSchema,
  sdkSetupLocalReportRequestSchema,
} from '@agentrail/contracts';
import { z } from 'zod';

import {
  CREATES,
  READ_ONLY,
  described,
  workspaceField,
  type AgentTool,
} from './definition.js';

/**
 * SDK setup's Local Runner: `agentrail setup apply` reads one repository's frozen plan and
 * reports the developer's run. Both tools are an Admin's, listed only where
 * SDK setup is available to the organization; no tool lists repositories,
 * starts a Cloud run or reads code.
 */

const planIdField = canonicalUuidSchema.describe(
  'The setup plan, by the id the setup page shows in the agentrail setup apply command (--plan).',
);

export const sdkTools: readonly AgentTool[] = [
  {
    name: 'sdk_get_repo_plan',
    title: 'SDK setup plan for one repository',
    description:
      "Returns the waiting local run's attemptId for sdk_report_local_run and attemptNumber, plus instructions for the developer's coding agent, instructionPackVersion, and reportPath (.agentrail/setup-report.json, relative to the checkout root). The frozen snapshot gives the planRepositoryId, repository, discovered commit, services to set up, contracts with other repositories, and merge order. It holds no secret: variables are names a person sets, and source.publicKey is a linked browser source's public ajp_ key, which its pages serve anyway, or null. Refused when no local run of the repository is waiting: an Admin chooses Run locally for it on the setup page first.",
    annotations: READ_ONLY,
    role: 'admin',
    chat: false,
    input: z
      .object({
        workspaceId: workspaceField,
        planId: planIdField,
        repository: z
          .string()
          .min(3)
          .max(255)
          .regex(/^[^/\s]+\/[^/\s]+$/)
          .describe(
            'The repository as owner/name (--repo), any case; it must be in the plan.',
          ),
      })
      .strict(),
    covers: ['getSdkSetupLocalPlan'],
  },
  {
    name: 'sdk_report_local_run',
    title: 'Report a local SDK setup run',
    description:
      "Ends a waiting local SDK setup run reported, and returns it: status reported, with pullRequest when one was named. report is the JSON text of {services: [{appPath, kind, outcome (set_up, failed, skipped or not_verified), summary}], checks: [{command, result}], variables: [{name, where}], followUps: [text]}, kept as the developer's account, not as proof. pullRequestUrl must be a pull request of that repository: Agentrail reads it on GitHub, then tracks its state. A report holding a secret (a source's ajs_ secret, the workspace's hash key, a token) is refused and nothing is kept; so is a run replaced by a newer start, or one reported already.",
    annotations: CREATES,
    role: 'admin',
    chat: false,
    input: z
      .object({
        workspaceId: workspaceField,
        planId: planIdField,
        repositoryId: canonicalUuidSchema.describe(
          "The repository's snapshot.planRepositoryId from sdk_get_repo_plan.",
        ),
        attemptId: canonicalUuidSchema.describe(
          'The attemptId sdk_get_repo_plan returned.',
        ),
        ...described(sdkSetupLocalReportRequestSchema.shape, {
          report:
            'The report as JSON text, in the shape the description gives; it is scanned for secrets before it is read.',
          pullRequestUrl:
            'The https link of the pull request the developer opened in this repository. Omit it when they opened none.',
        }),
      })
      .strict(),
    covers: ['reportSdkSetupLocalRun'],
  },
];
