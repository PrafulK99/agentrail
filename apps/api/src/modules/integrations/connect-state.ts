import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import {
  integrationProviderSchema,
  integrationReturnToSchema,
  type IntegrationReturnTo,
} from '@agentrail/contracts';
import type { IntegrationProvider } from '@agentrail/db';
import { z } from 'zod';

/**
 * The `state` a connect link carries to the vendor and the vendor hands back
 * unchanged. It names the
 * organization, the workspace and the Admin who started the connect, and
 * expires: a callback whose state another person, organization or workspace
 * started, or an old one, connects nothing. Nothing is stored for it; each vendor's code is single-use.
 *
 * It may name the page to return to after the callback, one of a closed list. The key is written only when a
 * page was asked for, so an API without the field still reads every other
 * state during a rolling deploy, and a state signed before the field existed
 * still verifies.
 */
export const CONNECT_STATE_LIFETIME_MS = 10 * 60 * 1000;

const statePayloadSchema = z
  .object({
    org: z.string(),
    workspace: z.string(),
    user: z.string(),
    provider: integrationProviderSchema,
    nonce: z.string(),
    expires: z.number().int(),
    returnTo: integrationReturnToSchema.optional(),
  })
  .strict();

export function signConnectState(
  input: {
    orgId: string;
    workspaceId: string;
    userId: string;
    provider: IntegrationProvider;
    returnTo?: IntegrationReturnTo;
  },
  key: Buffer,
  now: Date,
): string {
  const payload = {
    org: input.orgId,
    workspace: input.workspaceId,
    user: input.userId,
    provider: input.provider,
    nonce: randomBytes(16).toString('base64url'),
    expires: now.getTime() + CONNECT_STATE_LIFETIME_MS,
    ...(input.returnTo === undefined ? {} : { returnTo: input.returnTo }),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${mac(body, key)}`;
}

/**
 * One outcome for every refusal: telling a forger which check failed helps
 * only the forger.
 */
export type ConnectStateCheck =
  | { kind: 'valid'; returnTo: IntegrationReturnTo | undefined }
  | { kind: 'invalid' };

export function verifyConnectState(
  state: string,
  key: Buffer,
  expected: {
    orgId: string;
    workspaceId: string;
    userId: string;
    provider: IntegrationProvider;
    now: Date;
  },
): ConnectStateCheck {
  const [body, signature, extra] = state.split('.');
  if (body === undefined || signature === undefined || extra !== undefined) {
    return { kind: 'invalid' };
  }
  const sent = Buffer.from(signature, 'base64url');
  const computed = Buffer.from(mac(body, key), 'base64url');
  // Constant time, so the signature cannot be guessed from response times.
  if (sent.length !== computed.length || !timingSafeEqual(sent, computed)) {
    return { kind: 'invalid' };
  }
  const parsed = statePayloadSchema.safeParse(
    parseJson(Buffer.from(body, 'base64url').toString('utf8')),
  );
  if (!parsed.success) return { kind: 'invalid' };
  const payload = parsed.data;
  const matches =
    payload.expires > expected.now.getTime() &&
    payload.org === expected.orgId &&
    payload.workspace === expected.workspaceId &&
    payload.user === expected.userId &&
    payload.provider === expected.provider;
  return matches
    ? { kind: 'valid', returnTo: payload.returnTo }
    : { kind: 'invalid' };
}

function mac(body: string, key: Buffer): string {
  return createHmac('sha256', key).update(body).digest('base64url');
}

/** A signed body is ours, so it is JSON; anything else is a forged state. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}
