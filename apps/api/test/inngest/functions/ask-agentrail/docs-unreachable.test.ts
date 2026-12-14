import { Inngest } from 'inngest';
import pino from 'pino';
import { expect, it } from 'vitest';

import { AgentrailDocsUnreachableError } from '../../../../src/adapters/agentrail-docs/docs-adapter.js';
import { reportUnreachableDocs } from '../../../../src/inngest/functions/ask-agentrail/answer.js';
import type { Telemetry } from '../../../../src/observability/reporter.js';

// Fails if someone drops the log line or the Sentry report from the answer
// job's docs wiring: docs failures would stop reaching operators again.
it('docs the answer could not read are logged at error and reported', () => {
  const logged: { level: number; err?: { type?: string; message?: string } }[] =
    [];
  const logger = pino(
    { level: 'error' },
    {
      write: (line: string) => {
        logged.push(JSON.parse(line) as (typeof logged)[number]);
      },
    },
  );
  const reported: unknown[] = [];
  const telemetry: Telemetry = {
    captureException: (error) => {
      reported.push(error);
    },
    startCheckIn: () => 'check-in',
    checkIn: () => undefined,
    flush: () => Promise.resolve(true),
  };
  const error = new AgentrailDocsUnreachableError(
    'https://www.agentrail.co/docs/llms.txt',
    503,
  );

  reportUnreachableDocs(
    new Inngest({ id: 'ask-agentrail-test', logger }),
    telemetry,
  )(error);

  expect(logged).toHaveLength(1);
  expect(logged[0]?.level).toBe(50);
  expect(logged[0]?.err?.type).toBe('AgentrailDocsUnreachableError');
  expect(logged[0]?.err?.message).toBe(
    'Reading https://www.agentrail.co/docs/llms.txt answered 503',
  );
  expect(reported).toEqual([error]);
});
