import {
  liveSavedSchema,
  liveStatusSchema,
  liveTextSchema,
} from '@agentrail/contracts';
import type { Inngest } from 'inngest';
import { channel, getSubscriptionToken } from 'inngest/realtime';

import {
  ApplicationError,
  InvariantViolationError,
} from '../../errors/index.js';
import type {
  ConversationLive,
  RealtimeTokens,
} from '../../modules/ask-agentrail/index.js';

/**
 * One channel per conversation. The answer job publishes to it; the
 * chat window subscribes with a token the API mints only for the
 * conversation's owner. A channel keeps no history: a window that joins late
 * reads the saved events first.
 */
export const conversationChannel = channel({
  name: (conversationId: string) => `ask-agentrail:${conversationId}`,
  topics: {
    text: { schema: liveTextSchema },
    status: { schema: liveStatusSchema },
    saved: { schema: liveSavedSchema },
  },
});

/** Publishes as each piece comes, from inside the job's steps. */
export function createConversationLive(
  inngest: Pick<Inngest, 'realtime'>,
): ConversationLive {
  return {
    text: (conversationId, piece) =>
      inngest.realtime.publish(conversationChannel(conversationId).text, {
        piece,
      }),
    status: (conversationId, area) =>
      inngest.realtime.publish(conversationChannel(conversationId).status, {
        area,
      }),
    saved: (conversationId, lastEventId) =>
      inngest.realtime.publish(conversationChannel(conversationId).saved, {
        lastEventId,
      }),
  };
}

/**
 * Self-hosted deployments run their own Inngest server and must not let the
 * browser SDK fall back to Inngest Cloud (api.inngest.com) with a local token.
 */
export class RealtimeUnavailableError extends ApplicationError {
  readonly code = 'ASK_AGENTRAIL_REALTIME_UNAVAILABLE';
  readonly statusCode = 503;
  constructor() {
    super(
      'Ask Agentrail live streaming requires INNGEST_REALTIME_PUBLIC_URL on self-hosted deployments.',
    );
  }
}

/**
 * A token for one conversation's three topics. On local dev servers the SDK's
 * local address goes with the token; on self-hosted deployments a configured
 * browser-reachable URL is required so tokens are never sent to Inngest Cloud.
 */
export function createRealtimeTokens(
  inngest: Inngest,
  options: {
    readonly devServer: boolean;
    readonly selfHosted?: boolean;
    readonly realtimePublicUrl?: string;
  },
): RealtimeTokens {
  return {
    async token(conversationId) {
      if (options.selfHosted === true) {
        const apiBaseUrl = options.realtimePublicUrl;
        if (apiBaseUrl === undefined) {
          throw new RealtimeUnavailableError();
        }
        const token = await getSubscriptionToken(inngest, {
          channel: conversationChannel(conversationId),
          topics: ['text', 'status', 'saved'],
        });
        if (token.key === undefined)
          throw new InvariantViolationError(
            'Inngest answered a realtime token request without a key',
          );
        return { token: token.key, apiBaseUrl };
      }
      const token = await getSubscriptionToken(inngest, {
        channel: conversationChannel(conversationId),
        topics: ['text', 'status', 'saved'],
      });
      // The SDK's type allows no key; its request parses one or throws.
      if (token.key === undefined)
        throw new InvariantViolationError(
          'Inngest answered a realtime token request without a key',
        );
      return {
        token: token.key,
        ...(options.devServer && token.apiBaseUrl !== undefined
          ? { apiBaseUrl: token.apiBaseUrl }
          : {}),
      };
    },
  };
}
