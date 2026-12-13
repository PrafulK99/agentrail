import { verifyAttemptToken } from '@agentrail/simulation-tokens';
import type { FastifyRequest, onRequestAsyncHookHandler } from 'fastify';

import {
  AuthenticationError,
  InvariantViolationError,
} from '../../../errors/index.js';
import type { AttemptScope } from './attempt-repository.js';
import { attemptParamsSchema } from './schema.js';

/** The workspace each checked request's token was minted for. */
const scopes = new WeakMap<FastifyRequest, AttemptScope>();

/**
 * The attempt token check every route under `/internal/brand-attempts/:id`
 * runs on `onRequest`, before the body is read, as the journeys' routes do:
 * a caller that proved nothing is told only "no", and no body is buffered or
 * streamed for it. A token opens only its own attempt's routes, until the
 * sandbox's time limit and the margin. The organization and workspace come
 * from the verified token, never from the request, so every read and write
 * after it filters on all three.
 *
 * Exported for every routes file under that path (getting in's tools add
 * their own file and use this same check).
 */
export function attemptTokenCheck(secret: string): onRequestAsyncHookHandler {
  // `async`: Fastify waits on what a hook returns when it takes no `done`.
  // eslint-disable-next-line @typescript-eslint/require-await -- see above
  return async (request) => {
    const parsed = attemptParamsSchema.safeParse({
      attemptId: (request.params as { attemptId?: unknown }).attemptId,
    });
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ')
      ? header.slice('Bearer '.length)
      : undefined;
    const verification =
      parsed.success && token !== undefined
        ? verifyAttemptToken({
            secret,
            token,
            attemptId: parsed.data.attemptId,
            now: new Date(),
          })
        : ({ kind: 'invalid', reason: 'absent' } as const);
    // The attempt the token names must be the path's, so the path is never
    // trusted on its own.
    if (
      verification.kind !== 'valid' ||
      !parsed.success ||
      verification.attemptId !== parsed.data.attemptId
    ) {
      request.log.warn(
        {
          reason:
            verification.kind === 'valid' ? 'attempt' : verification.reason,
        },
        'refused a call to the brand attempt routes',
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

/** The checked request's workspace; only after `attemptTokenCheck` ran. */
export function attemptScopeOf(request: FastifyRequest): AttemptScope {
  const scope = scopes.get(request);
  if (scope === undefined)
    throw new InvariantViolationError(
      'the attempt token check did not run for this request',
    );
  return scope;
}
