import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';

import { markSecrets } from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';

import {
  recordSecretValuesOf,
  type RunRequest,
} from '../src/execution/execute-run.js';

/**
 * What the stored record must not hold, as the run's streams and its
 * stored files are masked with it. Values are made up.
 */

const proxy: RunRequest['proxy'] = {
  personaBaseUrl: 'https://gateway.example.com/run/token',
  productHosts: ['app.example.com'],
  seedRequests: [],
  stateReads: [],
  rules: [],
};

async function masked(values: readonly string[], input: string) {
  return text(Readable.from([Buffer.from(input)]).pipe(markSecrets(values)));
}

describe("the record's secret values", () => {
  // Fails if someone leaves the Self-Test token off the masking list: a
  // product that echoes its request headers would put Agentrail's token in
  // the stored network record and the agent's stream.
  it('masks a Self-Test token the product echoed back', async () => {
    const selfTestToken = 'v1.0123456789.selftestsignature';
    const values = recordSecretValuesOf({
      secretValues: ['run-token-value'],
      proxy: { ...proxy, selfTestToken },
    });
    const echoed = `{"headers":{"x-agentrail-self-test":"${selfTestToken}"},"auth":"run-token-value"}`;
    const stored = await masked(values, echoed);
    expect(stored).not.toContain(selfTestToken);
    expect(stored).not.toContain('run-token-value');
    expect(stored).toHaveLength(echoed.length);
  });
});
