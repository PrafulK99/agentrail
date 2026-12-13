import { z } from 'zod';

import type {
  IntegrationVendor,
  RawWebhook,
  SlackChannelEntry,
  SlackMessage,
  SlackMessenger,
  VerifiedWebhook,
} from '../../ports/integration-vendor.js';
import {
  headerValue,
  hmacHexMatches,
  parseVendorAnswer,
  parseVendorJson,
  readVendorBody,
  vendorFailure,
  vendorFetch,
  type VendorRequestContext,
} from './vendor-http.js';

/**
 * Slack through its OAuth v2 install and Web API, with `fetch`
 * (https://docs.slack.dev/authentication/installing-with-oauth). The bot
 * token Slack returns does not expire.
 */
export interface SlackIntegrationConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly signingSecret: string;
  readonly requestTimeoutMs: number;
  /** Overridden only to point at a local server in tests. */
  readonly apiBaseUrl?: string;
}

const AUTHORIZE = 'https://slack.com/oauth/v2/authorize';
const API = 'https://slack.com/api/';
const SCOPES = 'chat:write,chat:write.public,channels:read';
/** Slack's own replay window for a signed request. */
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/** Slack answers 200 with `ok: false` and a code for most refusals. */
const slackAnswerSchema = z.looseObject({
  ok: z.boolean(),
  error: z.string().optional(),
});
const accessAnswerSchema = z.looseObject({
  ok: z.literal(true),
  access_token: z.string().min(1),
  team: z.object({ id: z.string().min(1), name: z.string().min(1) }),
});
const eventSchema = z.looseObject({
  type: z.string(),
  challenge: z.string().optional(),
  team_id: z.string().optional(),
  event_id: z.string().optional(),
  event: z
    .looseObject({
      type: z.string(),
      tokens: z.looseObject({ bot: z.array(z.string()).optional() }).optional(),
    })
    .optional(),
});

/** The codes Slack gives for a code that cannot be exchanged again. */
const CODE_REFUSALS = new Set(['invalid_code', 'code_already_used']);
/** The codes that mean the app is already gone from the workspace. */
const ALREADY_GONE = new Set(['token_revoked', 'account_inactive']);

export function createSlackIntegration(
  config: SlackIntegrationConfig,
): IntegrationVendor {
  const api = (method: string) => new URL(method, config.apiBaseUrl ?? API);
  const context = (
    operation: VendorRequestContext['operation'],
    doing: string,
  ): VendorRequestContext => ({
    provider: 'slack',
    operation,
    doing,
    timeoutMs: config.requestTimeoutMs,
  });

  return {
    provider: 'slack',

    connectLink({ state, redirectUri }) {
      const url = new URL(AUTHORIZE);
      url.searchParams.set('client_id', config.clientId);
      url.searchParams.set('scope', SCOPES);
      url.searchParams.set('state', state);
      url.searchParams.set('redirect_uri', redirectUri);
      return url.toString();
    },

    async completeConnect({ code, redirectUri }) {
      if (code === undefined) return { kind: 'code_refused' };
      const call = context('connect', 'Exchanging the Slack connect code');
      const response = await vendorFetch(call, api('oauth.v2.access'), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      });
      const answer = slackAnswerSchema.safeParse(
        parseVendorJson(await readVendorBody(call, response)),
      );
      if (!response.ok || !answer.success) {
        throw vendorFailure(call, response, answer.data?.error);
      }
      if (!answer.data.ok) {
        if (CODE_REFUSALS.has(answer.data.error ?? '')) {
          return { kind: 'code_refused' };
        }
        throw vendorFailure(call, response, answer.data.error, 400);
      }
      const access = parseVendorAnswer(
        call,
        response,
        accessAnswerSchema,
        answer.data,
      );
      return {
        kind: 'connected',
        externalId: access.team.id,
        externalName: access.team.name,
        paused: false,
        credentials: { accessToken: access.access_token },
      };
    },

    async remove({ credentials }) {
      const call = context('remove', 'Removing the Agentrail app from Slack');
      if (credentials.accessToken === undefined) return 'already_gone';
      const response = await vendorFetch(call, api('apps.uninstall'), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credentials.accessToken}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: config.clientId,
          client_secret: config.clientSecret,
        }),
      });
      const answer = slackAnswerSchema.safeParse(
        parseVendorJson(await readVendorBody(call, response)),
      );
      if (!response.ok || !answer.success) {
        throw vendorFailure(call, response, answer.data?.error);
      }
      if (answer.data.ok) return 'removed';
      if (ALREADY_GONE.has(answer.data.error ?? '')) return 'already_gone';
      throw vendorFailure(call, response, answer.data.error, 400);
    },

    async checkAccess({ credentials }) {
      const call = context('check', "Checking Agentrail's access to Slack");
      if (credentials.accessToken === undefined) return { state: 'gone' };
      const response = await vendorFetch(call, api('auth.test'), {
        method: 'POST',
        headers: { authorization: `Bearer ${credentials.accessToken}` },
      });
      const answer = slackAnswerSchema.safeParse(
        parseVendorJson(await readVendorBody(call, response)),
      );
      if (!response.ok || !answer.success) {
        throw vendorFailure(call, response, answer.data?.error);
      }
      if (answer.data.ok) return { state: 'live' };
      if (ALREADY_GONE.has(answer.data.error ?? '')) return { state: 'gone' };
      throw vendorFailure(call, response, answer.data.error, 400);
    },

    verifyWebhook(webhook: RawWebhook): VerifiedWebhook {
      if (!signedBySlack(webhook, config.signingSecret)) {
        return { kind: 'invalid' };
      }
      const parsed = eventSchema.safeParse(parseVendorJson(webhook.body));
      return parsed.success ? classifyEvent(parsed.data) : { kind: 'ignored' };
    },
  };
}

/** The codes `chat.postMessage` gives for a channel the bot cannot post to. */
const CHANNEL_UNAVAILABLE = new Set(['channel_not_found', 'not_in_channel']);
/** Slack's own largest page for `conversations.list`. */
const CHANNELS_PER_PAGE = 1000;

const postAnswerSchema = z.looseObject({
  ok: z.literal(true),
  ts: z.string().min(1),
});
const channelsAnswerSchema = z.looseObject({
  ok: z.literal(true),
  channels: z.array(
    z.looseObject({ id: z.string().min(1), name: z.string().min(1) }),
  ),
  response_metadata: z.looseObject({ next_cursor: z.string() }).optional(),
});

export type SlackMessengerConfig = Pick<
  SlackIntegrationConfig,
  'requestTimeoutMs' | 'apiBaseUrl'
>;

/**
 * Journey alerts in Slack (https://docs.slack.dev/reference/methods/chat.postMessage,
 * https://docs.slack.dev/reference/methods/conversations.list), with the
 * bot token of the workspace's Slack connection. `chat:write.public` lets
 * the bot post to a public channel it has not joined.
 */
export function createSlackMessenger(
  config: SlackMessengerConfig,
): SlackMessenger {
  const api = (method: string) => new URL(method, config.apiBaseUrl ?? API);
  const context = (
    operation: VendorRequestContext['operation'],
    doing: string,
  ): VendorRequestContext => ({
    provider: 'slack',
    operation,
    doing,
    timeoutMs: config.requestTimeoutMs,
  });

  return {
    async postMessage({ token, channel, message, threadTs }) {
      const call = context('post', 'Posting a journey alert to Slack');
      const response = await vendorFetch(call, api('chat.postMessage'), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify({
          channel,
          ...slackBlocks(message),
          ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
        }),
      });
      const answer = slackAnswerSchema.safeParse(
        parseVendorJson(await readVendorBody(call, response)),
      );
      if (!response.ok || !answer.success) {
        throw vendorFailure(call, response, answer.data?.error);
      }
      if (!answer.data.ok) {
        const code = answer.data.error ?? '';
        if (CHANNEL_UNAVAILABLE.has(code)) {
          return { kind: 'channel_unavailable', code };
        }
        throw vendorFailure(call, response, answer.data.error, 400);
      }
      const posted = parseVendorAnswer(
        call,
        response,
        postAnswerSchema,
        answer.data,
      );
      return { kind: 'posted', ts: posted.ts };
    },

    async listChannels(token) {
      const call = context('read', "Listing the Slack workspace's channels");
      const channels: SlackChannelEntry[] = [];
      let cursor = '';
      do {
        const url = api('conversations.list');
        url.searchParams.set('types', 'public_channel');
        url.searchParams.set('exclude_archived', 'true');
        url.searchParams.set('limit', String(CHANNELS_PER_PAGE));
        if (cursor !== '') url.searchParams.set('cursor', cursor);
        // Sequential: each page starts at the cursor the one before gave.
        // eslint-disable-next-line no-await-in-loop
        const response = await vendorFetch(call, url, {
          method: 'GET',
          headers: { authorization: `Bearer ${token}` },
        });
        const answer = slackAnswerSchema.safeParse(
          // eslint-disable-next-line no-await-in-loop
          parseVendorJson(await readVendorBody(call, response)),
        );
        if (!response.ok || !answer.success || !answer.data.ok) {
          throw vendorFailure(
            call,
            response,
            answer.data?.error,
            response.ok ? 400 : response.status,
          );
        }
        const page = parseVendorAnswer(
          call,
          response,
          channelsAnswerSchema,
          answer.data,
        );
        channels.push(...page.channels.map(({ id, name }) => ({ id, name })));
        cursor = page.response_metadata?.next_cursor ?? '';
      } while (cursor !== '');
      return channels;
    },
  };
}

const TONE_EMOJI: Record<SlackMessage['tone'], string | null> = {
  alert: ':rotating_light:',
  summary: ':bar_chart:',
  reply: null,
};

/** Slack's three characters that mrkdwn reads as markup. */
function escapeMrkdwn(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * The most characters a section block's text holds
 * (https://docs.slack.dev/reference/block-kit/blocks/section-block).
 */
const SECTION_TEXT_MAX = 3000;

/** Lines packed, in order, into as few texts of Slack's section size as hold them. */
function sectionTexts(lines: readonly string[]): string[] {
  const texts: string[] = [];
  let current = '';
  for (const line of lines) {
    const joined = current === '' ? line : `${current}\n${line}`;
    if (current !== '' && joined.length > SECTION_TEXT_MAX) {
      texts.push(current);
      current = line;
    } else current = joined;
  }
  if (current !== '') texts.push(current);
  return texts;
}

/**
 * The message as Slack blocks, with `text` as the notification's fallback.
 * The lines go in as many sections as Slack's size needs: a daily summary
 * listing many jobs runs past one.
 */
function slackBlocks(message: SlackMessage) {
  const emoji = TONE_EMOJI[message.tone];
  const heading =
    emoji === null ? message.heading : `${emoji} ${message.heading}`;
  const lines = message.lines.map(({ lead, text }) =>
    lead === null
      ? escapeMrkdwn(text)
      : `*${escapeMrkdwn(lead)}* ${escapeMrkdwn(text)}`,
  );
  const links = message.links
    .map(({ label, url }) => `<${url}|${escapeMrkdwn(label)}>`)
    .join('  ');
  return {
    text: message.heading,
    blocks: [
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `*${escapeMrkdwn(heading)}*` },
      },
      ...sectionTexts(lines).map((text) => ({
        type: 'section',
        text: { type: 'mrkdwn', text },
      })),
      ...(links === ''
        ? []
        : [{ type: 'context', elements: [{ type: 'mrkdwn', text: links }] }]),
    ],
  };
}

/** Slack's v0 signature over `v0:<timestamp>:<raw body>`, inside its window. */
function signedBySlack(webhook: RawWebhook, signingSecret: string): boolean {
  const timestamp = headerValue(webhook.headers, 'x-slack-request-timestamp');
  const signature = headerValue(webhook.headers, 'x-slack-signature');
  if (timestamp === undefined || signature === undefined) return false;
  if (!/^\d{1,12}$/u.test(timestamp) || !signature.startsWith('v0=')) {
    return false;
  }
  const age = Math.abs(webhook.now.getTime() / 1000 - Number(timestamp));
  if (age > SIGNATURE_TOLERANCE_SECONDS) return false;
  const base = Buffer.concat([
    Buffer.from(`v0:${timestamp}:`, 'utf8'),
    webhook.body,
  ]);
  return hmacHexMatches(signingSecret, base, signature.slice(3));
}

/**
 * The URL check Slack sends when the Request URL is set, and the two events
 * that end a connection. `tokens_revoked` matters only when it names the bot.
 */
function classifyEvent(event: z.infer<typeof eventSchema>): VerifiedWebhook {
  if (event.type === 'url_verification' && event.challenge !== undefined) {
    return { kind: 'url_verification', challenge: event.challenge };
  }
  if (
    event.type !== 'event_callback' ||
    event.team_id === undefined ||
    event.event_id === undefined
  ) {
    return { kind: 'ignored' };
  }
  const removesBot =
    event.event?.type === 'app_uninstalled' ||
    (event.event?.type === 'tokens_revoked' &&
      (event.event.tokens?.bot?.length ?? 0) > 0);
  return removesBot
    ? { kind: 'notice', deliveryId: event.event_id, externalId: event.team_id }
    : { kind: 'ignored' };
}
