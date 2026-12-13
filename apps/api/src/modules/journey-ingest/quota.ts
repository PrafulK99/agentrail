import type { FastifyReply } from 'fastify';
import { RateLimiterMemory } from 'rate-limiter-flexible';

import { RateLimitedError } from '../../errors/index.js';
import type { AuthenticatedIngestSource } from './ingest-service.js';

const WINDOW_SECONDS = 60;

/** One weighted counter shared by the capture routes in this process. */
export function createIngestQuota(tasks: number) {
  const limiter = new RateLimiterMemory({
    points: 0,
    duration: WINDOW_SECONDS,
  });
  return async (
    source: AuthenticatedIngestSource,
    events: number,
    reply: FastifyReply,
  ) => {
    if (events === 0) return;
    const max = Math.ceil(
      (source.ingestEventsPerSecond * WINDOW_SECONDS) / tasks,
    );
    // Use the atomic increment without the library's fixed threshold. The
    // allowance belongs to the workspace and can change during a window.
    // An oversized batch takes the whole allowance and fits in an empty window.
    const weight = Math.min(events, max);
    const result = await limiter.penalty(source.workspaceId, weight);
    if (result.consumedPoints > max) {
      await limiter.reward(source.workspaceId, weight);
      reply.header(
        'Retry-After',
        String(Math.ceil(result.msBeforeNext / 1000)),
      );
      throw new RateLimitedError();
    }
  };
}

export type IngestQuota = ReturnType<typeof createIngestQuota>;
