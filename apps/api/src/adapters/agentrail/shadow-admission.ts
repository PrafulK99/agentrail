import type { IncomingMessage, ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';

export interface AdmissionCounts {
  admitted: number;
  busy: number;
  interval: number;
}

export interface ShadowAdmission {
  /**
   * Whether an arriving request may be recorded. One that may holds the
   * process's one place until its response closes (`answering`).
   */
  admit(request: IncomingMessage): boolean;
  /**
   * Each request's response as the server hands it on. The admitted one's
   * place is free again once its response closes, finished or cut off:
   * Fastify runs neither `onResponse` nor `onRequestAbort` for a client that
   * leaves after its body was read, nor any hook for a URL it cannot route.
   */
  answering(request: IncomingMessage, response: ServerResponse): void;
  counts(): AdmissionCounts;
}

/** One recorded request in flight per process, with monotonic spacing between their arrivals. */
export function limitJourneyShadow(
  intervalMs: number,
  now: () => number = () => performance.now(),
): ShadowAdmission {
  let holder: IncomingMessage | undefined;
  let nextStart = -Infinity;
  const counts = { admitted: 0, busy: 0, interval: 0 };
  return {
    admit(request) {
      if (holder !== undefined) {
        counts.busy += 1;
        return false;
      }
      const at = now();
      if (at < nextStart) {
        counts.interval += 1;
        return false;
      }
      holder = request;
      nextStart = at + intervalMs;
      counts.admitted += 1;
      return true;
    },
    answering(request, response) {
      if (request !== holder) return;
      // Nothing else is admitted while it holds the place.
      response.once('close', () => {
        holder = undefined;
      });
    },
    counts: () => ({ ...counts }),
  };
}
