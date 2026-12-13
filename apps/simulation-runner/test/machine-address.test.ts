import { describe, expect, it } from 'vitest';

import {
  MachineAddressError,
  readMachineAddress,
} from '../src/claim/machine-address.js';

const TOKEN = 'a-session-token';
const ADDRESS = '203.0.113.7';

type Answer = Response | Error;

const answer = (status: number, body = ''): Response =>
  new Response(body, { status });

/** A metadata service giving the token answer, then the address answer. */
function metadataService(tokenAnswer: Answer, addressAnswer?: Answer) {
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    asked.push({
      url: input instanceof URL ? input.href : JSON.stringify(input),
      init,
    });
    const given = asked.length === 1 ? tokenAnswer : addressAnswer;
    if (given === undefined) throw new Error('asked for more than was given');
    return given instanceof Error
      ? Promise.reject(given)
      : Promise.resolve(given);
  };
  const warnings: string[] = [];
  return {
    asked,
    warnings,
    read: () =>
      readMachineAddress({
        fetch,
        warn: (message) => warnings.push(message),
      }),
  };
}

const unreachable = new TypeError('fetch failed', {
  cause: Object.assign(new Error('connect ECONNREFUSED'), {
    code: 'ECONNREFUSED',
    syscall: 'connect',
  }),
});
const timedOut = new DOMException('timed out', 'TimeoutError');
const notHttp = new TypeError('fetch failed', {
  cause: Object.assign(new Error('Parse Error'), {
    code: 'HPE_INVALID_CONSTANT',
  }),
});
const notAHeader = new TypeError('Headers.append: invalid header value.');
const cutOff = new TypeError('terminated');
const bodyCutOff = (): Response =>
  new Response(
    new ReadableStream({
      start: (stream) => {
        stream.error(cutOff);
      },
    }),
  );

describe("reading the machine's public address", () => {
  it('asks for a session token, then the address with that token', async () => {
    const service = metadataService(
      answer(200, TOKEN),
      answer(200, `${ADDRESS}\n`),
    );

    expect(await service.read()).toBe(ADDRESS);
    expect(service.warnings).toEqual([]);
    expect(service.asked).toMatchObject([
      {
        url: 'http://169.254.169.254/latest/api/token',
        init: {
          method: 'PUT',
          redirect: 'manual',
          headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '60' },
        },
      },
      {
        url: 'http://169.254.169.254/latest/meta-data/public-ipv4',
        init: {
          redirect: 'manual',
          headers: { 'x-aws-ec2-metadata-token': TOKEN },
        },
      },
    ]);
  });

  /** This test fails if someone stops a machine that is simply not on EC2. */
  it.each<[string, Answer, Answer | undefined]>([
    ['no service to connect to', unreachable, undefined],
    ['no answer to the token request in time', timedOut, undefined],
    ['the service going away after the token', answer(200, TOKEN), unreachable],
    ['no answer to the address request in time', answer(200, TOKEN), timedOut],
    ['a machine with no public address', answer(200, TOKEN), answer(404)],
  ])('gives null and one warning for %s', async (_, token, address) => {
    const service = metadataService(token, address);

    expect(await service.read()).toBeNull();
    expect(service.warnings).toHaveLength(1);
  });

  /** This test fails if someone turns an unexpected answer into null. */
  it.each<[string, Answer, Answer | undefined]>([
    ['a refused token request', answer(403), undefined],
    ['a token request that is not found', answer(404), undefined],
    ['a failing token request', answer(500), undefined],
    ['a redirected token request', answer(302), undefined],
    ['a refused address request', answer(200, TOKEN), answer(401)],
    ['a redirected address request', answer(200, TOKEN), answer(302)],
    ['a failing address request', answer(200, TOKEN), answer(503)],
    ['a body that is no address', answer(200, TOKEN), answer(200, '<html>')],
    ['an IPv6 body', answer(200, TOKEN), answer(200, '2001:db8::1')],
  ])('stops the process for %s', async (_, token, address) => {
    await expect(metadataService(token, address).read()).rejects.toBeInstanceOf(
      MachineAddressError,
    );
  });

  /** This test fails if someone counts any TypeError as no connection. */
  it.each<[string, Answer, Answer | undefined, Error]>([
    ['a reply that is not HTTP', notHttp, undefined, notHttp],
    ['a token whose body is cut off', bodyCutOff(), undefined, cutOff],
    [
      'a token that cannot be a header',
      answer(200, 'not\na-header'),
      notAHeader,
      notAHeader,
    ],
    [
      'an address whose body is cut off',
      answer(200, TOKEN),
      bodyCutOff(),
      cutOff,
    ],
  ])('stops the process for %s', async (_, token, address, raised) => {
    await expect(metadataService(token, address).read()).rejects.toBe(raised);
  });
});
