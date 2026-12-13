import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import lock from '../../src/specifications/lock.json' with { type: 'json' };
it('binds every shipped schema or authored validator to the pinned source provenance', () => {
  for (const source of lock) {
    const pinnedSnapshots = [
      'https://www.ietf.org/archive/id/draft-mozleywilliams-dnsop-dnsaid-02.txt',
      'https://www.ietf.org/archive/id/draft-ietf-webbotauth-httpsig-protocol-00.txt',
      'https://paymentauth.org/draft-httpauth-payment-01.html',
      'https://paymentauth.org/draft-payment-discovery-01.html',
      'https://blog.cloudflare.com/content-signals-policy/',
    ];
    expect(
      /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[a-f0-9]{40}\//.test(
        source.sourceUrl,
      ) || pinnedSnapshots.includes(source.sourceUrl),
    ).toBe(true);
    expect(source.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(source.license.length).toBeGreaterThan(0);
    const actual = createHash('sha256')
      .update(
        readFileSync(
          new URL(
            '../../src/specifications/' + source.artifactPath,
            import.meta.url,
          ),
        ),
      )
      .digest('hex');
    if ('consumerPath' in source && source.consumerPath) {
      const consumer = readFileSync(
        new URL(
          '../../src/specifications/' + source.consumerPath,
          import.meta.url,
        ),
      );
      expect(createHash('sha256').update(consumer).digest('hex')).toBe(
        source.consumerSha256,
      );
      expect(JSON.parse(consumer.toString())).toEqual(
        JSON.parse(
          readFileSync(
            new URL(
              '../../src/specifications/' + source.artifactPath,
              import.meta.url,
            ),
            'utf8',
          ),
        ),
      );
    }
    expect(actual).toBe(
      'artifactSha256' in source ? source.artifactSha256 : source.sha256,
    );
  }
});
