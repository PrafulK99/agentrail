import { describe, expect, it } from 'vitest';

import type { PlanInput } from '../../../src/modules/sdk-setup/domain/planner.js';
import { buildPlanSnapshot } from '../../../src/modules/sdk-setup/domain/snapshot.js';
import {
  API,
  BROWSER_KEY,
  BROWSER_SOURCE,
  PLAN_ID,
  PLATFORM,
  repository,
  service,
  WEB,
  workedExample,
} from './plan-fixtures.js';

/** The frozen, non-secret plan for one repository (HLD §6, §8). */

const SOURCE_SECRET = `ajs_${'s'.repeat(43)}`;
const HASH_KEY = 'h'.repeat(64);
const NODE_SOURCE = '01a1f000-0000-7000-8000-0000000000b3';

/**
 * The worked example with the secrets a source and the workspace hold
 * riding along on each source, as a row read with more columns would carry
 * them: the snapshot must still hold neither.
 */
function withSecretsAlongside(input: PlanInput): PlanInput {
  return {
    ...input,
    sources: input.sources.map((source) => ({
      ...source,
      secret: SOURCE_SECRET,
      hashKey: HASH_KEY,
    })),
  };
}

function built(planRepositoryId: string, input = workedExample().input) {
  const build = buildPlanSnapshot({
    planId: PLAN_ID,
    planRepositoryId,
    plan: withSecretsAlongside(input),
    instructionPackVersion: '0.5.1',
  });
  if (build.kind !== 'built') throw new Error(`not built: ${build.kind}`);
  return build.snapshot;
}

describe('the snapshot a run is given', () => {
  // Fails if someone adds a field that carries a source's `ajs_…` secret or
  // the workspace's hash key into a snapshot, such as by spreading a source
  // row into it: the strict schema refuses it, and neither value appears.
  it('holds neither a source secret nor the hash key, only the variables that hold them', () => {
    const { input } = workedExample();
    const withServerSource: PlanInput = {
      ...input,
      sources: [
        ...input.sources,
        { id: NODE_SOURCE, kind: 'node', label: 'API', publicKey: null },
      ],
    };
    const snapshots = [WEB, API, PLATFORM].map((id) =>
      built(id, withServerSource),
    );
    for (const snapshot of snapshots) {
      const text = JSON.stringify(snapshot);
      expect(text).not.toContain('ajs_');
      expect(text).not.toContain(HASH_KEY);
    }
    const api = snapshots[1];
    expect(api?.services[0]?.source).toEqual({
      id: NODE_SOURCE,
      kind: 'node',
      variables: ['AGENTRAIL_SECRET', 'AGENTRAIL_HASH_KEY'],
      publicKey: null,
    });
  });

  // Fails if someone drops the public key a linked browser source writes
  // into the page (D6), or writes it in with no source linked.
  it("writes a linked browser source's public key in, and names the framework's variable without one", () => {
    const web = built(WEB);
    expect(
      web.services.find((service) => service.kind === 'browser')?.source,
    ).toEqual({
      id: BROWSER_SOURCE,
      kind: 'browser',
      variables: [],
      publicKey: BROWSER_KEY,
    });
    const { input } = workedExample();
    const unlinked = built(WEB, { ...input, sources: [] });
    expect(
      unlinked.services.find((service) => service.kind === 'browser')?.source,
    ).toEqual({
      id: null,
      kind: 'browser',
      variables: ['NEXT_PUBLIC_AGENTRAIL_KEY'],
      publicKey: null,
    });
  });

  // Fails if someone freezes another repository's contracts or order into
  // this one, or leaves out the ones that touch it.
  it('carries the contracts and the order that touch the repository, and names its siblings', () => {
    const api = built(API);
    expect(api.contracts.map((contract) => contract.kind).sort()).toEqual([
      'cli_mark',
      'trace_header',
      'trace_header',
    ]);
    expect(api.mergeOrder).toEqual([
      'Merge and deploy example-org/api before example-org/web.',
      'Merge and deploy example-org/api before example-org/platform.',
    ]);
    expect(api.siblingRepositories).toEqual([
      'example-org/platform',
      'example-org/web',
    ]);
    const web = built(WEB);
    expect(web.contracts.some((contract) => contract.kind === 'cli_mark')).toBe(
      false,
    );
  });

  // Fails if someone freezes a repository with nothing for a pull request to
  // do, or one not yet discovered, into an attempt.
  it('builds nothing for a repository with only guides, or none discovered', () => {
    const { input } = workedExample();
    const goOnly: PlanInput = {
      ...input,
      repositories: input.repositories.map((repository) =>
        repository.id === API
          ? {
              ...repository,
              services: repository.services.map((service) => ({
                ...service,
                runtime: 'go' as const,
              })),
            }
          : repository,
      ),
    };
    expect(
      buildPlanSnapshot({
        planId: PLAN_ID,
        planRepositoryId: API,
        plan: goOnly,
        instructionPackVersion: '0.5.1',
      }),
    ).toEqual({ kind: 'nothing_to_set_up' });
    expect(
      buildPlanSnapshot({
        planId: PLAN_ID,
        planRepositoryId: API,
        plan: {
          ...input,
          repositories: input.repositories.map((repository) => ({
            ...repository,
            discoveredCommit: null,
          })),
        },
        instructionPackVersion: '0.5.1',
      }),
    ).toEqual({ kind: 'not_discovered' });
  });

  // Fails if someone lets a plan whose services pair with too many others
  // throw the schema's error at a start, instead of the refusal the start
  // answers with.
  it('refuses a repository whose contracts are more than one snapshot holds', () => {
    // 20 sites and 20 APIs, each pair on one domain: 400 trace headers each.
    const sites = Array.from({ length: 20 }, (_unused, index) =>
      service({
        kind: 'browser',
        appPath: `sites/s${String(index)}`,
        framework: 'Vite',
        hosts: [`s${String(index)}.example.com`],
      }),
    );
    const apis = Array.from({ length: 20 }, (_unused, index) =>
      service({
        kind: 'server',
        appPath: `apis/a${String(index)}`,
        framework: 'Fastify',
        hosts: [`a${String(index)}.example.com`],
      }),
    );
    expect(
      buildPlanSnapshot({
        planId: PLAN_ID,
        planRepositoryId: PLATFORM,
        plan: {
          repositories: [
            repository(
              PLATFORM,
              'example-org/platform',
              [...sites, ...apis],
              '1003',
            ),
          ],
          sources: [],
        },
        instructionPackVersion: '0.5.1',
      }),
    ).toEqual({ kind: 'plan_too_large' });
  });

  // Fails if someone checks only the snapshot's contract and line counts:
  // a site that sends its trace header to 34 APIs passes both, and would
  // throw the schema's error on its first-party hosts at a start.
  it("refuses a site whose first-party hosts are more than a snapshot's list holds", () => {
    const site = service({
      kind: 'browser',
      appPath: 'site',
      framework: 'Vite',
      hosts: ['www.example.com'],
    });
    const apis = Array.from({ length: 34 }, (_unused, index) =>
      service({
        kind: 'server',
        appPath: `apis/a${String(index)}`,
        framework: 'Fastify',
        hosts: [`a${String(index)}.example.com`],
      }),
    );
    expect(
      buildPlanSnapshot({
        planId: PLAN_ID,
        planRepositoryId: PLATFORM,
        plan: {
          repositories: [
            repository(
              PLATFORM,
              'example-org/platform',
              [site, ...apis],
              '1003',
            ),
          ],
          sources: [],
        },
        instructionPackVersion: '0.5.1',
      }),
    ).toEqual({ kind: 'plan_too_large' });
  });
});
