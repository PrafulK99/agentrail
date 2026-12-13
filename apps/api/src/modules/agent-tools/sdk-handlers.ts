import { sdkSetupLocalReportRequestSchema } from '@agentrail/contracts';

import { adminOf, bodyOf } from './write-handlers.js';
import {
  countOf,
  required,
  result,
  UNTRUSTED_NOTICE,
  workspaceResolver,
  type AgentToolServices,
  type ToolHandler,
} from './tool-kit.js';

/** The Local Runner's tools, through the service its routes call. */
export function createSdkToolHandlers(
  services: Pick<AgentToolServices, 'context' | 'sdkSetup'>,
): Readonly<Record<string, ToolHandler>> {
  const workspaceOf = workspaceResolver(services.context);
  return {
    async sdk_get_repo_plan(context, input) {
      const plan = await services.sdkSetup.localPlan(adminOf(context), {
        workspaceId: await workspaceOf(context, input),
        planId: required(input, 'planId'),
        repository: { fullName: required(input, 'repository') },
      });
      const { snapshot } = plan;
      return result(
        `Local run ${String(plan.attemptNumber)} of ${snapshot.fullName}: ${countOf(snapshot.services, 'service')} to set up. Report it with sdk_report_local_run. ${UNTRUSTED_NOTICE}`,
        plan,
        // Folder, framework and service names come from the repository's files.
        true,
      );
    },

    async sdk_report_local_run(context, input) {
      const reported = await services.sdkSetup.reportLocalRun(
        adminOf(context),
        {
          workspaceId: await workspaceOf(context, input),
          planId: required(input, 'planId'),
          repositoryId: required(input, 'repositoryId'),
          attemptId: required(input, 'attemptId'),
        },
        bodyOf(sdkSetupLocalReportRequestSchema, input),
      );
      const { pullRequest } = reported.attempt;
      return result(
        pullRequest === null
          ? 'Reported the local run.'
          : `Reported the local run, with pull request #${String(pullRequest.number)} (${pullRequest.state}).`,
        reported,
      );
    },
  };
}
