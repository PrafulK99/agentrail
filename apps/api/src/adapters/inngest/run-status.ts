import { z } from 'zod';

import {
  InngestRunStatusError,
  type InngestRuns,
} from '../../ports/inngest-runs.js';

/**
 * Inngest's REST API "Get a function run": `GET /v1/runs/{runID}` on
 * `https://api.inngest.com` (the Dev Server answers the same path on its own
 * origin), with `Authorization: Bearer <signing key>` and, for a branch
 * environment, `x-inngest-env` (https://api-docs.inngest.com/v1/function-runs/GetRun
 * and its spec https://api-docs.inngest.com/api-specs/v1.json, read
 * 2026-11-23). It answers `data.status` as one of `Running`, `Completed`,
 * `Failed` or `Cancelled`, `data.ended_at` once the run has ended, and, for a
 * run it does not hold, the spec's 404 body
 * `{"error":"Unable to load function run: <runID>","data":null,"status":500}`.
 * The Dev Server sends that same body with HTTP 200 (captured on
 * inngest/inngest:v1.22.0, 2026-11-23), and its source writes it for any
 * failure to read the run, a missing run included
 * (`pkg/api/apiv1/runs.go`, `GetFunctionRun`). So "not found" is read from
 * the HTTP 404 or from that body naming the asked run, and locally any
 * failed read of a run is taken as gone. The Dev Server is local only:
 * deployed environments use Inngest Cloud, and config refuses
 * `INNGEST_DEV` there. Never retried here: retries belong to the job that
 * asks.
 */
const REQUEST_TIMEOUT_MS = 30_000;

/** Only what this adapter uses is enforced. */
const runSchema = z.object({
  data: z.object({
    status: z.enum(['Running', 'Completed', 'Failed', 'Cancelled']),
    ended_at: z.string().nullish(),
  }),
});

/** The documented error object. */
const errorSchema = z.object({ error: z.string().min(1) });

/** The spec's 404 example: the error names the run, and there is no data. */
const runNotFoundSchema = z.object({ error: z.string(), data: z.null() });

function isRunNotFound(body: unknown, runId: string): boolean {
  const parsed = runNotFoundSchema.safeParse(body);
  return (
    parsed.success &&
    parsed.data.error === `Unable to load function run: ${runId}`
  );
}

function retriableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export interface InngestRunsConfig {
  /** `https://api.inngest.com`, or the Dev Server's origin locally. */
  readonly baseUrl: string;
  /** The environment's signing key; the Dev Server takes none. */
  readonly signingKey?: string;
  /** The Inngest environment, sent as the SDK sends it. */
  readonly env?: string;
}

export function createInngestRuns(config: InngestRunsConfig): InngestRuns {
  return {
    async status(runId) {
      const url = new URL(
        `/v1/runs/${encodeURIComponent(runId)}`,
        config.baseUrl,
      );
      let response: Response;
      let text: string;
      try {
        response = await fetch(url, {
          headers: {
            ...(config.signingKey
              ? { authorization: `Bearer ${config.signingKey}` }
              : {}),
            ...(config.env ? { 'x-inngest-env': config.env } : {}),
          },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        text = await response.text();
      } catch (error) {
        // DNS, reset, TLS or the timeout: nothing was learnt about the run.
        throw new InngestRunStatusError(
          true,
          'the request to Inngest did not complete',
          { cause: error },
        );
      }
      if (response.status === 404) return { kind: 'not_found' };
      const body = readJson(text);
      if (response.ok && isRunNotFound(body, runId))
        return { kind: 'not_found' };
      if (!response.ok) {
        const parsed = errorSchema.safeParse(body);
        throw new InngestRunStatusError(
          retriableStatus(response.status),
          `Inngest answered HTTP ${String(response.status)}${
            parsed.success ? `: ${parsed.data.error}` : ''
          }`,
        );
      }
      const run = runSchema.safeParse(body);
      if (!run.success)
        throw new InngestRunStatusError(
          false,
          "Inngest's answer did not match a function run",
          { cause: run.error },
        );
      const { status, ended_at: endedAt } = run.data.data;
      if (status === 'Running') return { kind: 'running' };
      return {
        kind: 'ended',
        status:
          status === 'Completed'
            ? 'completed'
            : status === 'Failed'
              ? 'failed'
              : 'cancelled',
        endedAt: endedAt ? new Date(endedAt) : null,
      };
    },
  };
}

/** The body as JSON, or undefined when it is not: no schema then matches it. */
function readJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}
