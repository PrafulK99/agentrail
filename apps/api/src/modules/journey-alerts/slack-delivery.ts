import type { DatabaseExecutor } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import type {
  SlackMessage,
  SlackMessenger,
} from '../../ports/integration-vendor.js';
import { decryptToken } from '../integrations/token-cipher.js';
import { findSlackAlertConnection, type WorkspaceScope } from './repository.js';

/**
 * Where journey alerts are posted in Slack: the workspace's connected Slack,
 * and the alert channel an Admin picked on it. Present where the
 * Slack app is configured.
 */
export interface SlackAlerts {
  readonly messenger: SlackMessenger;
  /** `INTEGRATION_TOKEN_KEY`: the connection's token is stored encrypted with it. */
  readonly tokenKey: Buffer;
  /** Where the message's links point. */
  readonly webAppUrl: string;
}

export type SlackDelivery =
  /** No Slack here, no Slack connected, or no channel picked. */
  | { readonly kind: 'not_sent' }
  | { readonly kind: 'sent'; readonly channelId: string; readonly ts: string }
  | {
      readonly kind: 'channel_unavailable';
      readonly channelId: string;
      /** Slack's answer: `channel_not_found` or `not_in_channel`. */
      readonly code: string;
    };

/**
 * The alert channel Slack would not post to, kept as a value on the stop
 * (no retry fixes it) and logged by the job that kept it.
 */
export class SlackChannelUnavailableError extends Error {
  override readonly name = 'SlackChannelUnavailableError';

  constructor(
    delivery: Extract<SlackDelivery, { kind: 'channel_unavailable' }>,
  ) {
    super(
      `Slack answered ${delivery.code} for the journey alert channel ${delivery.channelId}.`,
    );
  }
}

/** Posts the message to the workspace's alert channel, if it has one. */
export async function postToAlertChannel(
  executor: DatabaseExecutor,
  slack: SlackAlerts | undefined,
  scope: WorkspaceScope,
  message: SlackMessage,
): Promise<SlackDelivery> {
  if (slack === undefined) return { kind: 'not_sent' };
  const connection = await findSlackAlertConnection(executor, scope);
  if (connection === undefined) return { kind: 'not_sent' };
  const channelId = connection.alert_channel_id;
  // The read asks for a picked channel; Slack's install always returns a
  // bot token, and a connected row keeps it.
  if (channelId === null || connection.access_token === null)
    throw new InvariantViolationError(
      'A connected Slack connection with an alert channel holds no token.',
    );
  const posted = await slack.messenger.postMessage({
    token: decryptToken(connection.access_token, slack.tokenKey, connection.id),
    channel: channelId,
    message,
  });
  return posted.kind === 'posted'
    ? { kind: 'sent', channelId, ts: posted.ts }
    : { kind: 'channel_unavailable', channelId, code: posted.code };
}

/**
 * Replies in the thread a first alert started, in the channel it was posted
 * to, with the workspace's connected Slack; not sent when Slack is no longer
 * connected or no alert channel is picked (edge case 18).
 */
export async function replyInThread(
  executor: DatabaseExecutor,
  slack: SlackAlerts,
  scope: WorkspaceScope,
  thread: { readonly channelId: string; readonly ts: string },
  message: SlackMessage,
): Promise<SlackDelivery> {
  const connection = await findSlackAlertConnection(executor, scope);
  if (connection === undefined) return { kind: 'not_sent' };
  // Slack's install always returns a bot token, and a connected row keeps it.
  if (connection.access_token === null)
    throw new InvariantViolationError(
      'A connected Slack connection with an alert channel holds no token.',
    );
  const posted = await slack.messenger.postMessage({
    token: decryptToken(connection.access_token, slack.tokenKey, connection.id),
    channel: thread.channelId,
    message,
    threadTs: thread.ts,
  });
  return posted.kind === 'posted'
    ? { kind: 'sent', channelId: thread.channelId, ts: posted.ts }
    : {
        kind: 'channel_unavailable',
        channelId: thread.channelId,
        code: posted.code,
      };
}

/** A link into the web app. */
export function webLink(
  slack: SlackAlerts,
  path: string,
  query: Readonly<Record<string, string>> = {},
): string {
  const url = new URL(path, slack.webAppUrl);
  for (const [name, value] of Object.entries(query))
    url.searchParams.set(name, value);
  return url.toString();
}
