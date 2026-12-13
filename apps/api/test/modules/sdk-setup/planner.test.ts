import { describe, expect, it } from 'vitest';

import { planSetup } from '../../../src/modules/sdk-setup/domain/planner.js';
import {
  API,
  BROWSER_SOURCE,
  PLATFORM,
  repository,
  service,
  WEB,
  workedExample,
} from './plan-fixtures.js';

/** The planner, on the HLD's worked example. */

describe('the cross-repository contracts and the merge order', () => {
  // Fails if someone drops the traceparent CORS prerequisite, aims it at a
  // site's own server (which would make web and platform depend on each
  // other), or drops its order: the API must merge and deploy first.
  it('has each site send traceparent to the API, which allows it in CORS and merges first', () => {
    const { input, ids } = workedExample();
    const plan = planSetup(input);

    const traces = plan.contracts.filter(
      (contract) => contract.kind === 'trace_header',
    );
    expect(traces.map((contract) => contract.serviceIds)).toEqual([
      [ids.webBrowser, ids.apiServer],
      [ids.dashboardBrowser, ids.apiServer],
    ]);
    for (const contract of traces)
      expect(contract.sentence).toContain(
        'Access-Control-Allow-Headers: content-type, traceparent',
      );
    const site = plan.services.find((one) => one.serviceId === ids.webBrowser);
    expect(site?.firstParty).toEqual(['api.example.com']);
    expect(plan.mergeOrder).toEqual({
      kind: 'ordered',
      repositories: [
        'example-org/api',
        'example-org/platform',
        'example-org/web',
      ],
    });
    // The order is the API's before each site's, not the names' order.
    expect(plan.orderSteps).toContainEqual({
      before: {
        serviceId: ids.apiServer,
        repository: 'example-org/api',
        appPath: '.',
      },
      after: {
        serviceId: ids.webBrowser,
        repository: 'example-org/web',
        appPath: '.',
      },
    });
  });

  // Fails if someone lets two hosts with no registrable domain (a local
  // name, an address) count as one domain: a site on localhost would send
  // its trace header to an API on 127.0.0.1, and the plan would ask the API
  // for a CORS change and an order neither needs.
  it('sends no trace header between hosts with no registrable domain', () => {
    const site = service({
      kind: 'browser',
      appPath: '.',
      framework: 'Vite',
      hosts: ['localhost'],
    });
    const api = service({
      kind: 'server',
      appPath: '.',
      framework: 'Fastify',
      hosts: ['127.0.0.1'],
    });
    const plan = planSetup({
      repositories: [
        repository(WEB, 'example-org/web', [site], '1001'),
        repository(API, 'example-org/api', [api], '1002'),
      ],
      sources: [],
    });
    expect(plan.contracts).toEqual([]);
    expect(
      plan.services.find((one) => one.serviceId === site.id)?.firstParty,
    ).toEqual([]);
  });

  // Fails if someone drops the command-line receiver's minimum-version
  // check, its order (the receiver deploys before the tool), or the tool's
  // proposed origins.
  it('has the command-line tool call the API, which needs 0.4.0 and deploys first', () => {
    const { input, ids } = workedExample();
    const plan = planSetup(input);

    const tool = plan.services.find((one) => one.serviceId === ids.cli);
    expect(tool?.hosts).toEqual(['api.example.com']);
    const marks = plan.contracts.filter(
      (contract) => contract.kind === 'cli_mark',
    );
    expect(marks).toHaveLength(1);
    expect(marks[0]?.serviceIds).toEqual([ids.cli, ids.apiServer]);
    expect(marks[0]?.sentence).toContain('agentrail-node 0.4.0 or later');
    expect(plan.orderSteps).toContainEqual({
      before: {
        serviceId: ids.apiServer,
        repository: 'example-org/api',
        appPath: '.',
      },
      after: {
        serviceId: ids.cli,
        repository: 'example-org/platform',
        appPath: 'packages/cli',
      },
    });
  });

  // Fails if someone lets a Go or Python receiver below its minimum pass
  // unsaid: no pull request upgrades it in this version.
  it.each([
    ['go', 'agentrail-go', 'v0.3.2', 'v0.4.0'],
    ['python', 'agentrail-python', '==0.2.9', '0.3.0'],
  ] as const)(
    'warns when a %s receiver declares an SDK too old to read the mark',
    (runtime, sdk, range, minimum) => {
      const receiver = service({
        kind: 'server',
        appPath: '.',
        runtime,
        framework: runtime === 'go' ? 'Go' : 'FastAPI',
        existingSdk: { sdk, range },
        hosts: ['api.example.com'],
      });
      const plan = planSetup({
        repositories: [
          repository(API, 'example-org/api', [receiver], '1002'),
          repository(
            PLATFORM,
            'example-org/platform',
            [service({ kind: 'cli', appPath: 'packages/cli' })],
            '1003',
          ),
        ],
        sources: [],
      });
      expect(plan.warnings).toEqual([
        expect.stringContaining(`below ${minimum}`),
      ]);
      expect(
        plan.contracts.find((contract) => contract.kind === 'cli_mark')
          ?.sentence,
      ).toContain(`${sdk} ${minimum} or later`);
    },
  );

  // Fails if someone forces one order onto repositories that depend on each
  // other both ways, instead of giving the steps between their services.
  it('gives no single order when two repositories depend on each other', () => {
    const plan = planSetup({
      repositories: [
        repository(
          WEB,
          'example-org/web',
          [
            service({
              kind: 'browser',
              appPath: 'site',
              hosts: ['www.example.com'],
            }),
            service({
              kind: 'server',
              appPath: 'api',
              hosts: ['web-api.example.com'],
            }),
          ],
          '1001',
        ),
        repository(
          API,
          'example-org/api',
          [
            service({
              kind: 'server',
              appPath: '.',
              hosts: ['api.example.com'],
            }),
            service({
              kind: 'cli',
              appPath: 'cli',
              hosts: ['web-api.example.com'],
            }),
          ],
          '1002',
        ),
      ],
      sources: [],
    });
    expect(plan.mergeOrder).toEqual({ kind: 'cycle' });
    expect(
      plan.orderSteps.map((step) => [
        step.before.repository,
        step.after.repository,
      ]),
    ).toEqual([
      ['example-org/api', 'example-org/web'],
      ['example-org/web', 'example-org/api'],
    ]);
  });
});

describe('what each service gets', () => {
  // Fails if someone proposes a source of the wrong kind, links several
  // sources' first one instead of asking, gives a command-line tool a
  // source, or keeps a revoked choice as linked.
  it('proposes the one live source of a kind, asks when there are several, and gives a tool none', () => {
    const { input, ids } = workedExample();
    const plan = planSetup(input);
    const sourceOf = (id: string) =>
      plan.services.find((one) => one.serviceId === id)?.source;
    expect(sourceOf(ids.webBrowser)).toEqual({
      kind: 'proposed',
      sourceId: BROWSER_SOURCE,
      sourceKind: 'browser',
    });
    expect(sourceOf(ids.apiServer)).toEqual({
      kind: 'create',
      sourceKind: 'node',
    });
    expect(sourceOf(ids.cli)).toEqual({ kind: 'none' });

    const revoked = planSetup({
      ...input,
      sources: [
        ...input.sources,
        {
          id: '01a1f000-0000-7000-8000-0000000000b2',
          kind: 'browser',
          label: 'Docs',
          publicKey: null,
        },
      ],
      repositories: input.repositories.map((one) => ({
        ...one,
        services: one.services.map((ofRepository) =>
          ofRepository.id === ids.webBrowser
            ? {
                ...ofRepository,
                journeySourceId: '01a1f000-0000-7000-8000-0000000000ff',
              }
            : ofRepository,
        ),
      })),
    });
    expect(
      revoked.services.find((one) => one.serviceId === ids.webBrowser)?.source,
    ).toEqual({ kind: 'choose', sourceKind: 'browser' });
  });

  // Fails if someone plans an unticked service, or gives Go a pull request.
  it('plans only selected services, and points Go and Python to their guide', () => {
    const go = service({
      kind: 'server',
      appPath: 'worker',
      runtime: 'go',
      framework: 'Go',
    });
    const skipped = service({ kind: 'server', appPath: '.', selected: false });
    const plan = planSetup({
      repositories: [repository(API, 'example-org/api', [go, skipped], '1002')],
      sources: [],
    });
    expect(plan.services.map((one) => one.serviceId)).toEqual([go.id]);
    expect(plan.services[0]?.sdk).toEqual({
      kind: 'guide',
      sdk: 'agentrail-go',
      guideUrl: 'https://www.agentrail.co/docs/guides/journeys-go',
    });
  });
});

describe('the contracts between edges, servers and sites', () => {
  // Fails if someone takes a Worker in front of a site (the edge guide's main
  // use) for an API: another site would be told to send it traceparent and
  // wait for its CORS, its repository would be ordered first for nothing,
  // and a command-line tool would be given the site's host to call.
  it('reads a Worker in front of a site as the site, and a Worker API as an API', () => {
    const docsSite = service({
      kind: 'browser',
      appPath: 'site',
      framework: 'Astro',
      hosts: ['docs.example.com'],
    });
    const docsEdge = service({
      kind: 'edge',
      appPath: 'edge',
      framework: 'Cloudflare Workers',
      hosts: ['docs.example.com'],
    });
    const workerApi = service({
      kind: 'edge',
      appPath: 'api',
      framework: 'Cloudflare Workers',
      hosts: ['api.example.com'],
    });
    const www = service({
      kind: 'browser',
      appPath: '.',
      hosts: ['www.example.com'],
    });
    const cli = service({ kind: 'cli', appPath: '.' });
    const plan = planSetup({
      repositories: [
        repository(
          WEB,
          'example-org/docs',
          [docsSite, docsEdge, workerApi],
          '1001',
        ),
        repository(API, 'example-org/www', [www], '1002'),
        repository(PLATFORM, 'example-org/cli', [cli], '1003'),
      ],
      sources: [],
    });
    const traces = plan.contracts
      .filter((contract) => contract.kind === 'trace_header')
      .map((contract) => contract.serviceIds);
    expect(traces).not.toContainEqual([www.id, docsEdge.id]);
    expect(traces).toContainEqual([www.id, workerApi.id]);
    expect(
      plan.services.find((one) => one.serviceId === www.id)?.firstParty,
    ).toEqual(['api.example.com']);
    expect(
      plan.services.find((one) => one.serviceId === cli.id)?.hosts,
    ).toEqual(['api.example.com']);
    expect(
      plan.orderSteps.some((step) => step.before.serviceId === docsEdge.id),
    ).toBe(false);
  });

  // Fails if someone drops the signed handoff between an edge and the
  // server it fronts, or the session cookie an edge and a site share, or
  // names a cookie domain where one host needs none.
  it('has an edge share the hash key with its server and the session cookie with its site', () => {
    const { input, ids } = workedExample();
    const plan = planSetup(input);
    const kindsOf = (id: string) =>
      plan.contracts
        .filter((contract) => contract.serviceIds.includes(id))
        .map((contract) => contract.kind);
    const web = input.repositories[0]?.services ?? [];
    const [, webEdge, webServer] = web;
    expect(
      plan.contracts.find(
        (contract) =>
          contract.kind === 'signed_handoff' &&
          contract.serviceIds[0] === webEdge?.id &&
          contract.serviceIds[1] === webServer?.id,
      )?.sentence,
    ).toContain('AGENTRAIL_HASH_KEY');
    expect(kindsOf(ids.webBrowser)).toContain('session_cookie');
    // The web's edge and site on one host share no cookie domain, so the
    // sentence names none; with the dashboard on app.example.com they do.
    const sameHost = plan.contracts.find(
      (contract) =>
        contract.kind === 'session_cookie' &&
        contract.serviceIds[0] === webEdge?.id &&
        contract.serviceIds[1] === ids.webBrowser,
    );
    expect(sameHost?.sentence).toContain(
      'the same cookie name and idle timeout',
    );
    expect(sameHost?.sentence).not.toContain('sessionCookieDomain');
    const across = plan.contracts.find(
      (contract) =>
        contract.kind === 'session_cookie' &&
        contract.serviceIds[0] === webEdge?.id &&
        contract.serviceIds[1] === ids.dashboardBrowser,
    );
    expect(across?.sentence).toContain('sessionCookieDomain (example.com)');
  });

  // Fails if someone orders services of one repository as two repositories,
  // or drops the step between them.
  it('turns a step inside one repository into a deploy note', () => {
    const site = service({
      kind: 'browser',
      appPath: 'apps/site',
      framework: 'Vite',
      hosts: ['www.example.com'],
    });
    const api = service({
      kind: 'server',
      appPath: 'apps/api',
      framework: 'Fastify',
      hosts: ['api.example.com'],
    });
    const plan = planSetup({
      repositories: [
        repository(PLATFORM, 'example-org/platform', [site, api], '1003'),
      ],
      sources: [],
    });
    expect(plan.orderSteps).toEqual([]);
    expect(plan.deployNotes).toEqual([
      {
        before: {
          serviceId: api.id,
          repository: 'example-org/platform',
          appPath: 'apps/api',
        },
        after: {
          serviceId: site.id,
          repository: 'example-org/platform',
          appPath: 'apps/site',
        },
      },
    ]);
    expect(plan.mergeOrder).toEqual({
      kind: 'ordered',
      repositories: ['example-org/platform'],
    });
  });
});
