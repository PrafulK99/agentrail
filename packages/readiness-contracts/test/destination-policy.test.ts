import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { BLOCKED_IPV4_RANGES } from '../src/index.js';

// The SDK setup hosts' firewall refuses
// the ranges in this file. It fails if someone adds or removes a range here
// or there without the other, so a setup container could reach an address
// every other wall in front of a private address refuses.
describe('the IPv4 ranges the SDK setup hosts refuse', () => {
  it('are exactly the IPv4 ranges classifyIpAddress blocks', () => {
    const file: unknown = JSON.parse(
      readFileSync(
        new URL(
          '../destination-policy/blocked-ipv4-ranges.json',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    expect(file).toEqual(BLOCKED_IPV4_RANGES);
  });
});
