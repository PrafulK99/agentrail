import { sdkSetupReportSchema } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  buildInstructions,
  INSTRUCTION_PACK_HOSTS,
} from '../../../src/modules/sdk-setup/domain/instructions.js';
import { snapshotOf } from './attempt-fixtures.js';

/**
 * The instruction pack.
 * Every value is synthetic.
 */

const SNAPSHOT = snapshotOf({
  planId: '01a1f000-0000-7000-8000-000000000001',
  planRepositoryId: '01a1f000-0000-7000-8000-000000000002',
  githubRepositoryId: 4001,
  fullName: 'example-org/api',
});

describe('the instructions', () => {
  // Fails if someone changes the report the agent is shown, or the report
  // schema, so that a report written as shown is refused (every run ends
  // `no_result`) or loses a list the pull request prints.
  it('show the agent a report the API reads', () => {
    const instructions = buildInstructions({
      mode: 'cloud',
      snapshot: SNAPSHOT,
      collectorOrigin: 'https://api.example.com',
      reportPath: '/output/report.json',
    });
    const shown = /```json\n([\s\S]+?)\n```/u.exec(instructions)?.[1];
    expect(shown).toBeDefined();
    // Unknown keys are dropped, not refused: each list must survive the read.
    const read = sdkSetupReportSchema.parse(JSON.parse(shown ?? ''));
    expect(read.services).toHaveLength(1);
    expect(read.checks).toHaveLength(1);
    expect(read.variables).toHaveLength(1);
    expect(read.followUps).toHaveLength(1);
    expect(instructions).toContain('Write /output/report.json');
  });

  // Fails if someone points the SDKs anywhere but this environment's
  // collector, or names a variable other than the ones the guides set.
  it("point each SDK at this environment's collector with the guides' variables", () => {
    const instructions = buildInstructions({
      mode: 'cloud',
      snapshot: SNAPSHOT,
      collectorOrigin: 'https://api.example.com/',
      reportPath: '/output/report.json',
    });
    expect(instructions).toContain(
      "endpoint: 'https://api.example.com/ingest/otlp'",
    );
    expect(instructions).toContain('process.env.AGENTRAIL_SECRET');
    expect(instructions).toContain('process.env.AGENTRAIL_HASH_KEY');
    expect(instructions).not.toContain('AGENTRAIL_SOURCE_SECRET');
  });
});

describe('the local instructions', () => {
  // Fails if someone uses the Cloud directives for a local checkout or
  // tells the coding agent to publish the changes itself.
  it('asks for working-tree edits and a checkout-relative report', () => {
    const instructions = buildInstructions({
      mode: 'local',
      snapshot: SNAPSHOT,
      collectorOrigin: 'https://api.example.com',
      reportPath: '.agentrail/setup-report.json',
    });

    expect(instructions).toContain('Write .agentrail/setup-report.json');
    expect(instructions).toContain('Leave your edits in the working tree');
    expect(instructions).toContain('Do not commit');
    expect(instructions).toMatch(/do not push or open a pull request/iu);
    expect(instructions).toContain('Leave every other folder as it is');
    expect(instructions).not.toMatch(
      /\/output\/report\.json|Nobody is available to answer questions|Make one commit per package|nothing is published|Your work becomes one pull request/u,
    );
  });

  // Fails if someone changes a shared service, contract, rule, report field,
  // or playbook only in the local pack, or puts credential values in it.
  it('shares the setup content with Cloud and only names secret variables', () => {
    const contractSentence = 'Allow traceparent from example.com.';
    const snapshot = {
      ...SNAPSHOT,
      contracts: [
        {
          kind: 'trace_header',
          services: [
            { repository: 'example-org/web', appPath: '.', kind: 'browser' },
            { repository: SNAPSHOT.fullName, appPath: '.', kind: 'server' },
          ],
          sentence: contractSentence,
        },
      ],
      mergeOrder: ['Merge and deploy the API before the website.'],
      siblingRepositories: ['example-org/web'],
    } satisfies typeof SNAPSHOT;
    const options = { snapshot, collectorOrigin: 'https://api.example.com' };
    const cloud = buildInstructions({
      ...options,
      mode: 'cloud',
      reportPath: '/output/report.json',
    });
    const local = buildInstructions({
      ...options,
      mode: 'local',
      reportPath: '.agentrail/setup-report.json',
    });
    const sharedSections = (pack: string) =>
      pack
        .split('\n\n## ')
        .slice(1)
        .map((section) =>
          section
            .replace(/^Your work\n\n[^\n]+\n\n/u, 'Your work\n\n')
            .replace(
              /: a change anywhere else is refused, and nothing is published/u,
              '',
            )
            .replace(
              /Write \S+ as the very last thing/u,
              'Write the report as the very last thing',
            ),
        );

    expect(sharedSections(local)).toEqual(sharedSections(cloud));
    expect(local).toContain(contractSentence);
    expect(local).toContain(snapshot.mergeOrder[0]);
    expect(local).toContain(snapshot.siblingRepositories[0]);
    expect(local).toContain('process.env.AGENTRAIL_SECRET');
    expect(local).toContain('process.env.AGENTRAIL_HASH_KEY');
    expect(local).not.toMatch(
      /ajs_[A-Za-z0-9_-]{43}|sk-argus-|\[argus-secret/u,
    );
  });
});

/** A snapshot holding one service of each kind given, at the repository's root. */
function snapshotWith(
  services: readonly Partial<(typeof SNAPSHOT.services)[number]>[],
) {
  return {
    ...SNAPSHOT,
    services: services.map((service) => ({
      ...SNAPSHOT.services[0],
      ...service,
    })) as typeof SNAPSHOT.services,
  };
}
const build = (snapshot: typeof SNAPSHOT) =>
  buildInstructions({
    mode: 'cloud',
    snapshot,
    collectorOrigin: 'https://api.example.com',
    reportPath: '/output/report.json',
  });
const PUBLIC_KEY = `ajp_${'P'.repeat(43)}`;

describe('the instructions for each kind of service', () => {
  // Fails if someone tells the agent to write in a key the plan did not
  // link, or to read a variable when a browser source is linked (D6).
  it('write in a linked browser key, and read the variable when none is linked', () => {
    const linked = build(
      snapshotWith([
        {
          kind: 'browser',
          sdk: 'agentrail-browser',
          framework: 'Next.js',
          source: {
            id: '01a1f000-0000-7000-8000-000000000003',
            kind: 'browser',
            variables: [],
            publicKey: PUBLIC_KEY,
          },
        },
      ]),
    );
    expect(linked).toContain(
      `Public key, written into the code: \`${PUBLIC_KEY}\``,
    );
    expect(linked).not.toContain('NEXT_PUBLIC_AGENTRAIL_KEY');
    const unlinked = build(
      snapshotWith([
        {
          kind: 'browser',
          sdk: 'agentrail-browser',
          framework: 'Next.js',
          source: {
            id: null,
            kind: 'browser',
            variables: ['NEXT_PUBLIC_AGENTRAIL_KEY'],
            publicKey: null,
          },
        },
      ]),
    );
    expect(unlinked).toContain('`NEXT_PUBLIC_AGENTRAIL_KEY`');
    expect(unlinked).not.toContain('Public key, written into the code');
  });

  // Fails if someone drops a kind's playbook section, or gives a section to
  // a repository with no service of its kind.
  it.each([
    ['edge', 'agentrail-edge', '## Edge: agentrail-edge'],
    ['browser', 'agentrail-browser', '## Browser: agentrail-browser'],
    ['cli', 'agentrail-cli-sdk', '## Command-line tool: agentrail-cli-sdk'],
  ] as const)(
    'give the %s section only to an %s service',
    (kind, sdk, heading) => {
      const source =
        kind === 'cli'
          ? null
          : {
              id: null,
              kind,
              variables:
                kind === 'browser'
                  ? ['NEXT_PUBLIC_AGENTRAIL_KEY']
                  : ['AGENTRAIL_SECRET'],
              publicKey: null,
            };
      expect(build(snapshotWith([{ kind, sdk, source }]))).toContain(heading);
      expect(build(SNAPSHOT)).not.toContain(heading);
    },
  );

  // Fails if someone widens what the setup container may reach: the names
  // the pack's package managers download from are the whole list (HLD Q12 A).
  it('let the container reach only the package registries', () => {
    expect(INSTRUCTION_PACK_HOSTS).toEqual([
      'registry.npmjs.org',
      'registry.yarnpkg.com',
      'repo.yarnpkg.com',
    ]);
  });
});
