import type { DatabaseRuntime, IntegrationProvider } from '@agentrail/db';

import { RetryableThirdPartyError } from '../../../errors/index.js';
import type {
  GithubHostingWebhook,
  GithubPullRequestState,
  IntegrationVendor,
  RawWebhook,
  VerifiedWebhook,
} from '../../../ports/integration-vendor.js';
import { IntegrationUnavailableError } from '../errors.js';
import { IntegrationWebhookInvalidError } from '../errors.js';
import { hostingEvent } from './hosting-event.js';
import type {
  GithubPrStateData,
  IntegrationEventPublisher,
} from '../integration-events.js';
import { prKeyOf } from '../../pr-checks/events.js';
import { findLiveAccount } from '../repository.js';

/**
 * The vendors' signed notices, in
 * the WorkOS receiver's order: verify the signature on the raw bytes, hand
 * the change to Inngest under the vendor's delivery id, and answer only once
 * Inngest accepted it, so a lost hand-off becomes the vendor's retry. A
 * GitHub release is handed on the same way, as a Brand Vault refresh of the
 * workspace that holds the installation, and so are GitHub's pull request,
 * Re-run and build events, as PR checks' events for that workspace. A pull
 * request closed, merged or reopened is also handed to SDK setup, in the
 * same send as PR checks' event when there is one.
 */
export interface IntegrationWebhookServiceDependencies {
  database: DatabaseRuntime['db'];
  vendors: Partial<Record<IntegrationProvider, IntegrationVendor>>;
  publisher: IntegrationEventPublisher;
  /** WorkOS's hand-off bound, reused: 5 seconds. */
  handoffTimeoutMs: number;
  now?: () => Date;
  hasHostedServerForRepo?: (scope: {
    orgId: string;
    workspaceId: string;
    repositoryId: number;
  }) => Promise<boolean>;
}

export type WebhookAnswer = { challenge?: string };

const HANDOFF_UNAVAILABLE =
  'Webhook events cannot be accepted right now. Send the event again later.';

export function createIntegrationWebhookService({
  database,
  vendors,
  publisher,
  handoffTimeoutMs,
  now = () => new Date(),
  hasHostedServerForRepo,
}: IntegrationWebhookServiceDependencies) {
  return {
    async receive(
      provider: IntegrationProvider,
      webhook: Omit<RawWebhook, 'now'>,
    ): Promise<WebhookAnswer> {
      const vendor = vendors[provider];
      if (!vendor) throw new IntegrationUnavailableError(provider);
      const verification = vendor.verifyWebhook({ ...webhook, now: now() });
      const events = Array.isArray(verification)
        ? verification
        : [verification];
      if (events.some(({ kind }) => kind === 'invalid'))
        throw new IntegrationWebhookInvalidError();
      const challenge = events.find(
        (event) => event.kind === 'url_verification',
      );
      if (challenge) return { challenge: challenge.challenge };

      await Promise.all(
        events.map(async (verified) => {
          if (
            verified.kind === 'invalid' ||
            verified.kind === 'url_verification' ||
            verified.kind === 'ignored'
          )
            return;
          const deliveryId = `${provider}:${verified.deliveryId}`;
          if (verified.kind === 'notice') {
            await accept(
              publisher.vendorChange({
                deliveryId,
                data: { provider, externalId: verified.externalId },
              }),
            );
            return;
          }
          // GitHub signed the installation ID. The live connection supplies
          // both tenant keys before any hosted-server lookup or handoff.
          const row = await findLiveAccount(database, {
            provider,
            externalId: verified.externalId,
          });
          if (!row) return;
          const scope = { orgId: row.org_id, workspaceId: row.workspace_id };
          switch (verified.kind) {
            case 'push':
            case 'branch_changed':
            case 'hosting_rerun':
            case 'repositories_removed':
              await handOffHosting(verified, deliveryId, scope);
              return;
            case 'release':
            case 'pull_request':
            case 'pull_request_closed':
            case 'pull_request_state':
            case 'check_rerun':
            case 'build_signal':
              await accept(
                handOffForWorkspace(publisher, verified, deliveryId, scope),
              );
          }
        }),
      );
      return {};
    },
  };

  async function accept(handoff: Promise<{ acceptedEventId: string | null }>) {
    const accepted = await withTimeout(handoff, handoffTimeoutMs);
    if (!accepted.acceptedEventId)
      throw new RetryableThirdPartyError(HANDOFF_UNAVAILABLE);
  }

  async function handOffHosting(
    verified: GithubHostingWebhook,
    deliveryId: string,
    scope: { orgId: string; workspaceId: string },
  ) {
    if (verified.kind === 'push' || verified.kind === 'branch_changed') {
      if (
        !hasHostedServerForRepo ||
        !(await hasHostedServerForRepo({
          ...scope,
          repositoryId: verified.repositoryId,
        }))
      )
        return;
    }
    if (!publisher.hosting)
      throw new RetryableThirdPartyError(HANDOFF_UNAVAILABLE);
    await accept(publisher.hosting(hostingEvent(verified, deliveryId, scope)));
  }
}

export type IntegrationWebhookService = ReturnType<
  typeof createIntegrationWebhookService
>;

/**
 * A GitHub event for the workspace that holds its installation: a release
 * refreshes its Brand Vault; a pull request, a Re-run and a build signal are
 * PR checks' events; a pull request's new state is SDK setup's.
 */
function handOffForWorkspace(
  publisher: IntegrationEventPublisher,
  verified: Extract<
    VerifiedWebhook,
    {
      kind:
        | 'release'
        | 'pull_request'
        | 'pull_request_closed'
        | 'pull_request_state'
        | 'check_rerun'
        | 'build_signal';
    }
  >,
  deliveryId: string,
  scope: { orgId: string; workspaceId: string },
): Promise<{ acceptedEventId: string | null }> {
  const prScope = {
    schemaVersion: 1 as const,
    ...scope,
    installationId: verified.externalId,
  };
  switch (verified.kind) {
    case 'release':
      return publisher.releasePublished({ deliveryId, scope });
    case 'pull_request_state':
      return publisher.prState({
        deliveryId,
        data: prStateData(prScope, verified.prState),
      });
    case 'pull_request':
    case 'pull_request_closed':
    case 'check_rerun': {
      const pr = {
        ...prScope,
        prKey: prKeyOf(
          verified.externalId,
          verified.repository.id,
          verified.pullRequest.number,
        ),
        repository: verified.repository,
      };
      const prState =
        verified.kind !== 'check_rerun' && verified.prState !== undefined
          ? { prState: prStateData(prScope, verified.prState) }
          : {};
      if (verified.kind === 'pull_request')
        return publisher.prChanged({
          deliveryId,
          data: {
            ...pr,
            trigger: 'pull_request',
            action: verified.action,
            pullRequest: verified.pullRequest,
          },
          ...prState,
        });
      if (verified.kind === 'pull_request_closed')
        return publisher.prChanged({
          deliveryId,
          data: { ...pr, trigger: 'closed', pullRequest: verified.pullRequest },
          ...prState,
        });
      return publisher.prChanged({
        deliveryId,
        data: {
          ...pr,
          trigger: 'rerun',
          checkRunId: verified.checkRunId,
          pullRequest: verified.pullRequest,
        },
      });
    }
    case 'build_signal':
      return publisher.prBuildSignal({
        deliveryId,
        data: {
          ...prScope,
          prKey: `${verified.externalId}-${String(verified.repositoryId)}-${verified.headSha}`,
          repositoryId: verified.repositoryId,
          sha: verified.headSha,
        },
      });
  }
}

/** `github/pr.state`'s data: the scope resolved here and the state as GitHub sent it. */
function prStateData(
  scope: {
    schemaVersion: 1;
    orgId: string;
    workspaceId: string;
    installationId: string;
  },
  prState: GithubPullRequestState,
): GithubPrStateData {
  return {
    ...scope,
    repository: prState.repository,
    pullRequest: {
      number: prState.number,
      url: prState.url,
      state: prState.state,
      updatedAt: prState.updatedAt,
    },
  };
}

/** A hand-off Inngest did not accept in time is the vendor's to send again. */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new RetryableThirdPartyError(HANDOFF_UNAVAILABLE));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(
          new RetryableThirdPartyError(HANDOFF_UNAVAILABLE, { cause: error }),
        );
      },
    );
  });
}
