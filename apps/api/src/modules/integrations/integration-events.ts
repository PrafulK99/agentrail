import { integrationProviderSchema } from '@agentrail/contracts';
import { z } from 'zod';

import type { PrBuildSignalData, PrChangedData } from '../pr-checks/events.js';

/**
 * The events integrations send. A vendor's notice is sent under an id made from the vendor's own
 * delivery id, so a redelivery is processed once.
 */
export const VENDOR_CHANGE_RECEIVED = 'integrations/vendor.change-received';
export const WORKSPACE_DELETED = 'integrations/workspace.deleted';
export const ORGANIZATION_DELETED = 'integrations/organization.deleted';
/**
 * One per live connection of a deleted workspace or organization, so each
 * ends on its own.
 */
export const CONNECTION_END_REQUESTED = 'integrations/connection.end-requested';
/**
 * The two Integrations events `brand-vault-research` starts on, each a run
 * with trigger `connection` that reads only the workspace's GitHub sources: a GitHub connection
 * committed, and a release was published in one of its repositories.
 */
export const CONNECTION_COMPLETED = 'integrations/connection.completed';
export const RELEASE_PUBLISHED = 'integrations/release.published';
/**
 * A GitHub pull request was closed, merged or reopened, whatever PR checks
 * made of the delivery: SDK setup's `sdk-setup-pr-webhook` updates the
 * attempts tracking it. Sent under
 * `github:<delivery>:sdk-setup`, beside PR checks' `github/pr.changed` from
 * the same delivery when there is one, whose payload it leaves unchanged.
 */
export const GITHUB_PR_STATE = 'github/pr.state';

export const vendorChangeDataSchema = z
  .object({
    provider: integrationProviderSchema,
    externalId: z.string().min(1),
  })
  .strict();
export type VendorChangeData = z.infer<typeof vendorChangeDataSchema>;

export const workspaceDeletedDataSchema = z
  .object({ orgId: z.string().min(1), workspaceId: z.string().min(1) })
  .strict();

export const organizationDeletedDataSchema = z
  .object({ orgId: z.string().min(1) })
  .strict();

/** Why a deletion ended the connection: its `ended_by_reason`. */
export const connectionEndReasonSchema = z.enum([
  'workspace_deleted',
  'org_deleted',
]);
export type ConnectionEndReason = z.infer<typeof connectionEndReasonSchema>;

export const connectionEndRequestedDataSchema = z
  .object({
    orgId: z.string().min(1),
    workspaceId: z.string().min(1),
    connectionId: z.string().min(1),
    reason: connectionEndReasonSchema,
  })
  .strict();

/**
 * Both Brand Vault events' data: the scope and the provider, strict, with
 * `schemaVersion: 1` as every Brand Vault event has.
 */
export const connectionResearchDataSchema = z
  .object({
    schemaVersion: z.literal(1),
    orgId: z.uuid(),
    workspaceId: z.uuid(),
    provider: z.literal('github'),
  })
  .strict();
export type ConnectionResearchData = z.infer<
  typeof connectionResearchDataSchema
>;

const hostingScope = {
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
  installationId: z.string().min(1),
};

export const githubPushDataSchema = z.strictObject({
  ...hostingScope,
  repositoryId: z.number().int(),
  ref: z.string().min(1),
  after: z.string().min(1),
  deleted: z.boolean(),
  forced: z.boolean(),
});

export const githubPrBranchChangedDataSchema = z.strictObject({
  ...hostingScope,
  repositoryId: z.number().int(),
  pullRequestNumber: z.number().int(),
  headRef: z.string().min(1),
});

export const githubHostingRerunDataSchema = z.strictObject({
  ...hostingScope,
  repositoryId: z.number().int(),
  deploymentId: z.string().min(1),
  checkRunId: z.number().int(),
  headSha: z.string().min(1),
});

export const githubRepositoriesRemovedDataSchema = z.strictObject({
  ...hostingScope,
  repositoryIds: z.array(z.number().int()).readonly(),
});

export type GithubHostingEvent = {
  id: `${string}:hosting`;
} & (
  | { name: 'github/push'; data: z.infer<typeof githubPushDataSchema> }
  | {
      name: 'github/pr.branch-changed';
      data: z.infer<typeof githubPrBranchChangedDataSchema>;
    }
  | {
      name: 'github/hosting.rerun';
      data: z.infer<typeof githubHostingRerunDataSchema>;
    }
  | {
      name: 'github/repositories.removed';
      data: z.infer<typeof githubRepositoriesRemovedDataSchema>;
    }
);

/**
 * `github/pr.state`'s data: the scope the receiver resolved from the
 * installation, and the pull request matched by the repository's id and its
 * number, never its branch. `url` and `fullName` are refreshed from each
 * notice; `updatedAt` orders notices that arrive out of order.
 */
export const githubPrStateDataSchema = z.strictObject({
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
  /** The GitHub installation's id: the connection's `external_id`. */
  installationId: z.string().min(1),
  repository: z.strictObject({
    id: z.number().int().positive(),
    fullName: z.string().min(1),
  }),
  pullRequest: z.strictObject({
    number: z.number().int().positive(),
    url: z.string().min(1),
    state: z.enum(['open', 'closed', 'merged']),
    updatedAt: z.iso.datetime(),
  }),
});
export type GithubPrStateData = z.infer<typeof githubPrStateDataSchema>;

export interface IntegrationEventPublisher {
  hosting?(
    event: GithubHostingEvent,
  ): Promise<{ acceptedEventId: string | null }>;
  /** Resolves once Inngest accepted it; the receiver answers only then. */
  vendorChange(input: {
    deliveryId: string;
    data: VendorChangeData;
  }): Promise<{ acceptedEventId: string | null }>;
  workspaceDeleted(scope: {
    orgId: string;
    workspaceId: string;
  }): Promise<void>;
  organizationDeleted(orgId: string): Promise<void>;
  /** `integrations/connection.completed`, after a GitHub connection commits. */
  connectionCompleted(scope: {
    orgId: string;
    workspaceId: string;
  }): Promise<{ acceptedEventId: string | null }>;
  /**
   * `integrations/release.published`, under an id made from GitHub's
   * delivery id, so a redelivery starts one run. Resolves once Inngest
   * accepted it; the receiver answers only then.
   */
  releasePublished(input: {
    deliveryId: string;
    scope: { orgId: string; workspaceId: string };
  }): Promise<{ acceptedEventId: string | null }>;
  /**
   * `github/pr.changed` (PR checks' event), under an id made from GitHub's
   * delivery id. With `prState`, `github/pr.state` from the same delivery
   * goes in the same send, so Inngest accepts both or neither. Resolves once
   * Inngest accepted them; the receiver answers only then.
   */
  prChanged(input: {
    deliveryId: string;
    data: PrChangedData;
    prState?: GithubPrStateData;
  }): Promise<{ acceptedEventId: string | null }>;
  /** `github/pr.state` alone, for a delivery PR checks ignores. */
  prState(input: {
    deliveryId: string;
    data: GithubPrStateData;
  }): Promise<{ acceptedEventId: string | null }>;
  /** `github/pr.build-signal` (PR checks' event), the same way. */
  prBuildSignal(input: {
    deliveryId: string;
    data: PrBuildSignalData;
  }): Promise<{ acceptedEventId: string | null }>;
}
