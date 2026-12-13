import { describe, expect, it } from 'vitest';

import type { DatabaseRuntime } from '@agentrail/db';
import type { BlobStore } from '@agentrail/blob-storage';

import { createResearchService } from '../../../src/modules/brand-vaults/research/research-service.js';
import {
  AddressLookupUnavailableError,
  type AddressResolver,
} from '../../../src/ports/address-resolver.js';

const MAILER = { name: 'Mailer', domain: 'mailer.test' };

/**
 * DNS as the fake answers it: each name in `resolving` leads to an address,
 * every other name to none, and `everyName` makes every name under the
 * domain resolve, as a wildcard record does.
 */
function dns(options: {
  resolving?: readonly string[];
  everyName?: boolean;
  unavailable?: string;
}): AddressResolver {
  return {
    addressesOf(host) {
      if (host === options.unavailable)
        return Promise.reject(
          new AddressLookupUnavailableError(host, 'ETIMEOUT'),
        );
      return Promise.resolve(
        options.everyName === true || options.resolving?.includes(host)
          ? ['192.0.2.10']
          : [],
      );
    },
  };
}

function service(addresses: AddressResolver) {
  return createResearchService({
    database: {} as DatabaseRuntime['db'],
    store: {} as BlobStore,
    findGithubInstallation: () => Promise.resolve(undefined),
    wikidata: { companyItems: () => Promise.resolve(null) },
    addresses,
  });
}

describe("the company's surface hosts from DNS", () => {
  it.each<{
    name: string;
    named: string[];
    resolver: Parameters<typeof dns>[0];
    expected: Awaited<
      ReturnType<ReturnType<typeof service>['dnsHostUrls']>
    >['kind'];
    urls: string[];
  }>([
    // Fails if someone stops asking DNS for a surface label no URL named, or
    // adds a name that does not resolve: app.mailer.test resolves and
    // api.mailer.test does not, so only the web app's root page is added.
    {
      name: 'adds the root page of a missing label whose name resolves',
      named: ['https://mailer.test/', 'https://status.mailer.test/'],
      resolver: { resolving: ['app.mailer.test'] },
      expected: 'resolved',
      urls: ['https://app.mailer.test/'],
    },
    // Fails if someone drops the `.<domain>` check on a named host: a
    // look-alike on another domain whose first label is `api` would count
    // as Mailer's API host, and api.mailer.test would never be looked up.
    {
      name: 'still looks up a label a look-alike on another domain names',
      named: [
        'https://mailer.test/',
        'https://api.mailer.example.example.net/',
      ],
      resolver: { resolving: ['api.mailer.test'] },
      expected: 'resolved',
      urls: ['https://api.mailer.test/'],
    },
    // Fails if someone drops the wildcard probe: a domain whose wildcard
    // record answers for any name would have app., api. and status. added
    // though none of them need exist.
    {
      name: 'adds nothing when a made-up name under the domain resolves too',
      named: ['https://mailer.test/'],
      resolver: { everyName: true },
      expected: 'wildcard',
      urls: [],
    },
    // Fails if someone asks DNS for every label whatever round 1 named: the
    // site already names its status page, web app and API hosts, so nothing
    // is added even though every one of those names resolves.
    {
      name: 'adds nothing for labels the URLs already name',
      named: [
        'https://status.mailer.test/',
        'https://app.mailer.test/login',
        'https://api.mailer.test/emails',
      ],
      resolver: {
        resolving: ['status.mailer.test', 'app.mailer.test', 'api.mailer.test'],
      },
      expected: 'resolved',
      urls: [],
    },
  ])('$name', async ({ named, resolver, expected, urls }) => {
    const found = await service(dns(resolver)).dnsHostUrls({
      company: MAILER,
      named,
    });

    expect(found.kind).toBe(expected);
    expect(
      found.kind === 'resolved' ? found.urls.map(({ url }) => url) : [],
    ).toEqual(urls);
  });

  // Fails if someone turns a DNS timeout into "no such host": the name is
  // then never retried, and a web app that exists is dropped for the run
  // because one lookup timed out. The error reaches the step, and Inngest
  // retries it.
  it('lets a lookup DNS could not answer throw, for the step to retry', async () => {
    await expect(
      service(dns({ unavailable: 'app.mailer.test' })).dnsHostUrls({
        company: MAILER,
        named: ['https://mailer.test/'],
      }),
    ).rejects.toBeInstanceOf(AddressLookupUnavailableError);
  });
});
