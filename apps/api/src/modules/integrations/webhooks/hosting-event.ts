import type { GithubHostingWebhook } from '../../../ports/integration-vendor.js';
import type { GithubHostingEvent } from '../integration-events.js';

export function hostingEvent(
  event: GithubHostingWebhook,
  deliveryId: string,
  workspace: { orgId: string; workspaceId: string },
): GithubHostingEvent {
  const id = `${deliveryId}:hosting` as const;
  const scope = {
    ...workspace,
    schemaVersion: 1 as const,
    installationId: event.externalId,
  };
  switch (event.kind) {
    case 'push':
      return {
        name: 'github/push',
        id,
        data: {
          ...scope,
          repositoryId: event.repositoryId,
          ref: event.ref,
          after: event.after,
          deleted: event.deleted,
          forced: event.forced,
        },
      };
    case 'branch_changed':
      return {
        name: 'github/pr.branch-changed',
        id,
        data: {
          ...scope,
          repositoryId: event.repositoryId,
          pullRequestNumber: event.pullRequestNumber,
          headRef: event.headRef,
        },
      };
    case 'hosting_rerun':
      return {
        name: 'github/hosting.rerun',
        id,
        data: {
          ...scope,
          repositoryId: event.repositoryId,
          deploymentId: event.deploymentId,
          checkRunId: event.checkRunId,
          headSha: event.headSha,
        },
      };
    case 'repositories_removed':
      return {
        name: 'github/repositories.removed',
        id,
        data: { ...scope, repositoryIds: event.repositoryIds },
      };
  }
}
