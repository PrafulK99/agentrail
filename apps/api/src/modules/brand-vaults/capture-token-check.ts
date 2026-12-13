import { verifyCaptureToken } from '@agentrail/simulation-tokens';
import type { FastifyRequest, onRequestAsyncHookHandler } from 'fastify';

import {
  AuthenticationError,
  InvariantViolationError,
} from '../../errors/index.js';
import { captureParamsSchema } from './schema.js';

interface CaptureScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** The workspace each checked request's token was minted for. */
const scopes = new WeakMap<FastifyRequest, CaptureScope>();

/**
 * The capture token check every route under
 * `/internal/brand-captures/:captureRequestId` runs on `onRequest`, before
 * the body is read, as the attempts' routes do (`attempt-token-check.ts`): a
 * caller that proved nothing is told only "no", and no document is streamed
 * for it. A token opens only its own request's routes. The organization and
 * workspace come from the verified token, never from the request.
 */
export function captureTokenCheck(secret: string): onRequestAsyncHookHandler {
  // `async`: Fastify waits on what a hook returns when it takes no `done`.
  // eslint-disable-next-line @typescript-eslint/require-await -- see above
  return async (request) => {
    const parsed = captureParamsSchema.safeParse({
      captureRequestId: (request.params as { captureRequestId?: unknown })
        .captureRequestId,
    });
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ')
      ? header.slice('Bearer '.length)
      : undefined;
    const verification =
      parsed.success && token !== undefined
        ? verifyCaptureToken({
            secret,
            token,
            captureRequestId: parsed.data.captureRequestId,
            now: new Date(),
          })
        : ({ kind: 'invalid', reason: 'absent' } as const);
    // The request the token names must be the path's, so the path is never
    // trusted on its own.
    if (
      verification.kind !== 'valid' ||
      !parsed.success ||
      verification.captureRequestId !== parsed.data.captureRequestId
    ) {
      request.log.warn(
        {
          reason:
            verification.kind === 'valid' ? 'request' : verification.reason,
        },
        'refused a call to the brand capture routes',
      );
      throw new AuthenticationError(
        'This request is not signed correctly. Send it again with a valid signature.',
      );
    }
    scopes.set(request, {
      orgId: verification.orgId,
      workspaceId: verification.workspaceId,
    });
  };
}

/** The checked request's workspace; only after `captureTokenCheck` ran. */
export function captureScopeOf(request: FastifyRequest): CaptureScope {
  const scope = scopes.get(request);
  if (scope === undefined)
    throw new InvariantViolationError(
      'the capture token check did not run for this request',
    );
  return scope;
}
