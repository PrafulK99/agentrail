import type { Inngest } from 'inngest';

import {
  CONNECTION_COMPLETED,
  GITHUB_PR_STATE,
  ORGANIZATION_DELETED,
  RELEASE_PUBLISHED,
  VENDOR_CHANGE_RECEIVED,
  WORKSPACE_DELETED,
  type ConnectionResearchData,
  type GithubPrStateData,
  type IntegrationEventPublisher,
} from '../../modules/integrations/index.js';
import { PR_BUILD_SIGNAL, PR_CHANGED } from '../../modules/pr-checks/events.js';

export function createIntegrationEventPublisher(
  inngest: Pick<Inngest, 'send'>,
) {
  return {
    async hosting(event) {
      const response = await inngest.send(event);
      return { acceptedEventId: response.ids[0] ?? null };
    },
    async vendorChange({ deliveryId, data }) {
      const response = await inngest.send({
        name: VENDOR_CHANGE_RECEIVED,
        id: deliveryId,
        data,
      });
      return { acceptedEventId: response.ids[0] ?? null };
    },
    async workspaceDeleted({ orgId, workspaceId }) {
      await inngest.send({
        name: WORKSPACE_DELETED,
        id: `integrations-workspace-deleted:${workspaceId}`,
        data: { orgId, workspaceId },
      });
    },
    async organizationDeleted(orgId) {
      await inngest.send({
        name: ORGANIZATION_DELETED,
        id: `integrations-org-deleted:${orgId}`,
        data: { orgId },
      });
    },
    async connectionCompleted({ orgId, workspaceId }) {
      const response = await inngest.send({
        name: CONNECTION_COMPLETED,
        data: {
          schemaVersion: 1,
          orgId,
          workspaceId,
          provider: 'github',
        } satisfies ConnectionResearchData,
      });
      return { acceptedEventId: response.ids[0] ?? null };
    },
    async releasePublished({ deliveryId, scope }) {
      const response = await inngest.send({
        name: RELEASE_PUBLISHED,
        id: deliveryId,
        data: {
          schemaVersion: 1,
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          provider: 'github',
        } satisfies ConnectionResearchData,
      });
      return { acceptedEventId: response.ids[0] ?? null };
    },
    async prChanged({ deliveryId, data, prState }) {
      const prChanged = { name: PR_CHANGED, id: deliveryId, data };
      if (prState === undefined) {
        const response = await inngest.send(prChanged);
        return { acceptedEventId: response.ids[0] ?? null };
      }
      // One send, one request: Inngest accepts both events of the delivery
      // or neither, and GitHub's redelivery of a refused one resends both.
      const response = await inngest.send([
        prChanged,
        prStateEvent(deliveryId, prState),
      ]);
      // Accepted only with an id for each of the two.
      const [checks, state] = response.ids;
      return {
        acceptedEventId:
          checks !== undefined && state !== undefined ? checks : null,
      };
    },
    async prState({ deliveryId, data }) {
      const response = await inngest.send(prStateEvent(deliveryId, data));
      return { acceptedEventId: response.ids[0] ?? null };
    },
    async prBuildSignal({ deliveryId, data }) {
      const response = await inngest.send({
        name: PR_BUILD_SIGNAL,
        id: deliveryId,
        data,
      });
      return { acceptedEventId: response.ids[0] ?? null };
    },
  } satisfies IntegrationEventPublisher;
}

/**
 * SDK setup's event from a delivery, under an id of its own: Inngest drops
 * a repeated id within a day, and PR checks' event from the same delivery
 * already holds `github:<delivery>`.
 */
function prStateEvent(deliveryId: string, data: GithubPrStateData) {
  return { name: GITHUB_PR_STATE, id: `${deliveryId}:sdk-setup`, data };
}
