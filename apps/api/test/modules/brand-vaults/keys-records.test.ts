import { readFile } from 'node:fs/promises';

import {
  BRAND_ATTEMPT_RESULTS,
  checkAttemptReport,
  keysReportSchema,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

/**
 * Two real keys attempts from keys' validation (2026-11-20; trimmed, see
 * `test/fixtures/brand-discovery/keys-records/README.md`): Larder Kitchen's
 * key made, AcmeBot's stored key still valid. The API runs the same report
 * check on the masked record when the report arrives; each real report must
 * pass it there, as it passed in the sandbox.
 */

const FIXTURES = new URL(
  '../../fixtures/brand-discovery/keys-records/',
  import.meta.url,
);

async function fixture(label: string, file: string): Promise<string> {
  return readFile(new URL(`${label}/${file}`, FIXTURES), 'utf8');
}

describe.each([
  ['larder', 'kitchen.larder.test', 'key_made'],
  ['acmebot', 'acmebot.test', 'key_valid'],
] as const)('the %s keys record', (label, host, mode) => {
  // Fails if someone changes the keys report's schema or the shared report
  // check so that a real keys report, as the recorder took it, is refused on
  // its masked record when it reaches the API.
  it(`is taken by the API's report check as ${mode}`, async () => {
    const report = JSON.parse(await fixture(label, 'report.json')) as {
      ended: { agentStartedAt: string; agentEndedAt: string };
      agent: unknown;
    };
    const agent = keysReportSchema.parse(report.agent);
    expect(agent.mode).toBe(mode);
    expect(
      checkAttemptReport(
        agent,
        {
          stream: '',
          network: await fixture(label, 'network.jsonl'),
          pages: await fixture(label, 'browser-pages.jsonl'),
          cdp: '',
          agentStartedAt: report.ended.agentStartedAt,
          agentEndedAt: report.ended.agentEndedAt,
          productHosts: [host],
          literalFields: [],
        },
        BRAND_ATTEMPT_RESULTS,
      ),
    ).toEqual({ ok: true });
  });
});
