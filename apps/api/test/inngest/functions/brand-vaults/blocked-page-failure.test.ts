import { Inngest } from 'inngest';
import pino from 'pino';
import { expect, it } from 'vitest';

import { reportBlockedPageFailure } from '../../../../src/inngest/functions/brand-vaults/research.js';
import type { Telemetry } from '../../../../src/observability/reporter.js';
import { BlockedPageError } from '../../../../src/ports/blocked-pages.js';

// Fails if someone logs the failure at warn again, or without the error: a
// refused context.dev key looks the same as an unreadable page, so this line
// at error is how an operator finds out research lost a company's pages.
it('a blocked page no retry can read is logged at error with the error and reported', () => {
  const logged: { level: number; err?: { type?: string; message?: string } }[] =
    [];
  const logger = pino(
    { level: 'warn' },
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
  // A refused key: the same answer every time, so no retry fixes it.
  const error = new BlockedPageError(false, 'answered 401', 'req_123');

  reportBlockedPageFailure(
    new Inngest({ id: 'blocked-page-test', logger }),
    telemetry,
  )(error);

  expect(logged).toHaveLength(1);
  expect(logged[0]?.level).toBe(50);
  expect(logged[0]?.err?.type).toBe('BlockedPageError');
  expect(logged[0]?.err?.message).toBe(
    'context.dev could not read the page: answered 401',
  );
  expect(reported).toEqual([error]);
});
