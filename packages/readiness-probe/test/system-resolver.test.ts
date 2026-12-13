import { describe, expect, it } from 'vitest';
import { ResolverConfigurationError } from '../src/errors.js';
import { pickResolver } from '../src/types.js';

const noResolvConf = () => null;

describe('the system DNS resolver', () => {
  // Fails if someone goes back to reading only /etc/resolv.conf: on Windows
  // or a minimal container that file does not exist and every scan throws
  // ENOENT before it starts, though Node's resolver names a server.
  it.each([
    [['192.0.2.53'], { address: '192.0.2.53', port: 53 }],
    [['192.0.2.53:5353'], { address: '192.0.2.53', port: 5353 }],
    [['2001:db8::53'], { address: '2001:db8::53', port: 53 }],
    [['[2001:db8::53]:5353'], { address: '2001:db8::53', port: 5353 }],
    [['', 'not-an-address', '192.0.2.53'], { address: '192.0.2.53', port: 53 }],
  ])('%j comes from the servers Node reads', (servers, resolver) => {
    expect(pickResolver(servers, noResolvConf)).toEqual(resolver);
  });

  it('falls back to /etc/resolv.conf when Node names no server', () => {
    expect(
      pickResolver([], () => '# comment\nnameserver 198.51.100.53\n'),
    ).toEqual({ address: '198.51.100.53', port: 53 });
  });

  // Fails if someone lets a missing /etc/resolv.conf surface as ENOENT
  // instead of the collector's own configuration error.
  it('names a host with no resolver at all as a configuration error', () => {
    expect(() => pickResolver([], noResolvConf)).toThrow(
      ResolverConfigurationError,
    );
  });
});
