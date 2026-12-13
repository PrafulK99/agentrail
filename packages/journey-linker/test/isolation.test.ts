import { describe, expect, it } from 'vitest';

import { MixedTenantError, linkJourneys } from '../src/index.js';
import { event, linked, partition } from './support.js';

describe('tenant isolation', () => {
  it('never joins steps of two tenants that carry the same keys', () => {
    const shared = {
      session: { id: 'v1', previousId: null },
      span: null,
    } as const;
    const a = linked(
      [
        event('a1', 1_000, { ...shared, tenant: 'workspace-a' }),
        event('a2', 2_000, { ...shared, tenant: 'workspace-a' }),
      ],
      'workspace-a',
    );
    const b = linked(
      [event('b1', 1_500, { ...shared, tenant: 'workspace-b' })],
      'workspace-b',
    );
    expect(partition(a)).toEqual([['a1', 'a2']]);
    expect(partition(b)).toEqual([['b1']]);
    expect(a.run.tenant).toBe('workspace-a');
    expect(b.run.tenant).toBe('workspace-b');
  });

  it("refuses a run holding another tenant's step", () => {
    expect(() =>
      linkJourneys({
        tenant: 'workspace-a',
        events: [
          event('a1', 1_000, { tenant: 'workspace-a' }),
          event('b1', 1_000, { tenant: 'workspace-b' }),
        ],
      }),
    ).toThrow(MixedTenantError);
  });
});

describe('explicit keys only', () => {
  it('keeps apart steps that share an address, User-Agent, TLS and header fingerprint, and nothing else', () => {
    const sameCaller = {
      egress: 'hashed-address-1',
      userAgent: 'ExampleAgent/1.0 (+https://example.com/bot)',
      client: 'example-client',
      network: { asn: 64_500, country: 'US', ja4: 't13d1516h2_8daaf6152771' },
      transport: {
        headerNames: 'host,user-agent,accept',
        acceptEncoding: 'gzip',
      },
      fetchMetadata: { site: 'none', mode: 'navigate', dest: 'document' },
    };
    const linkage = linked([
      event('first', 1_000, { actor: sameCaller }),
      event('second', 1_001, { actor: sameCaller }),
    ]);
    expect(partition(linkage)).toEqual([['first'], ['second']]);
    expect(linkage.links).toEqual([]);
  });
});
