import type { DatabaseRuntime } from '@agentrail/db';
import type { BlobStore } from '@agentrail/blob-storage';
import { expect, it, vi, afterEach } from 'vitest';
import { createResearchService } from '../../src/modules/brand-vaults/research/research-service.js';
import * as facts from '../../src/modules/brand-vaults/repository.js';
import * as catalogue from '../../src/modules/simulations/catalogue-repository.js';
import * as probes from '../../src/modules/simulations/probe-repository.js';
import { createSimulationProbeService } from '../../src/modules/simulations/probe-service.js';

afterEach(() => vi.restoreAllMocks());
const database = {} as DatabaseRuntime['db'];

it('publishes expiry even in the scheduled sweep without a capture store', async () => {
  vi.spyOn(probes, 'findExpiredProbes').mockResolvedValue([]);
  vi.spyOn(probes, 'endUnclaimedProbes').mockResolvedValue([
    { id: 'probe', install_command: 'npm i -g example@1' },
  ]);
  const publish = vi.fn().mockResolvedValue(undefined);
  await createSimulationProbeService({
    database,
    leaseSeconds: 60,
    reporting: undefined,
    expiryPublisher: { publish },
  }).expireDeadLeases();
  expect(publish).toHaveBeenCalledWith({
    name: 'brand-vault/probe.reported',
    data: { probeId: 'probe' },
  });
});

it.each(['runner', 'image', 'link-back'])(
  'distinguishes missing %s when skipping a probe',
  async (missing) => {
    const image = vi.spyOn(catalogue, 'findAgentImage').mockResolvedValue(
      missing === 'image'
        ? undefined
        : {
            image_reference: 'registry.example.com/run',
            image_digest: 'example',
          },
    );
    vi.spyOn(facts, 'listCurrentFacts').mockResolvedValue([]);
    const enqueue = vi
      .spyOn(probes, 'insertOrFindProbes')
      .mockResolvedValue([]);
    const service = createResearchService({
      database,
      store: {} as BlobStore,
      findGithubInstallation: () => Promise.resolve(undefined),
      wikidata: { companyItems: () => Promise.resolve(null) },
      addresses: { addressesOf: () => Promise.resolve([]) },
      probeRunnerAvailable: () => Promise.resolve(missing !== 'runner'),
    });
    const candidates = (
      [
        ['install_command', { command: 'npm i -g example@1' }],
        ['binary', { name: 'example' }],
        ['package_version', { version: '1' }],
      ] as const
    ).map(([attribute, value]) => ({
      entity: { kind: 'cli' as const, key: 'npm:example' },
      attribute,
      value,
      link: null,
      source: {
        kind: 'capture' as const,
        captureId: 'capture',
        url: 'https://example.com',
        origin: 'page' as const,
        excerpt: null,
      },
    }));
    const releases = await service.requestProbes(
      { orgId: 'org', workspaceId: 'workspace' },
      {
        candidates,
        company: { name: 'Example', domain: 'example.com' },
        documents: [],
        packages: [
          {
            key: 'npm:example',
            status: 'found',
            repository: null,
            registryName: missing === 'link-back' ? null : 'com.example/cli',
          },
        ],
      },
    );
    expect(releases).toEqual(missing === 'link-back' ? [] : 'unavailable');
    if (missing === 'image')
      expect(image).toHaveBeenCalledWith(database, 'do-nothing');
    expect(enqueue).not.toHaveBeenCalled();
  },
);
