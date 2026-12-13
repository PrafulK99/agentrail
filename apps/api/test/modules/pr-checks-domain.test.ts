import { readFileSync } from 'node:fs';

import type {
  BrandVaultSnapshot,
  PrCheckEntry,
  SimulationTestResult,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  diffApi,
  readApi,
  typesEntryOf,
} from '../../src/modules/pr-checks/domain/api-diff.js';
import {
  parseCheckFile,
  resolveEntries,
} from '../../src/modules/pr-checks/domain/check-file.js';
import {
  conclusionOf,
  entryResultOf,
  needsBaseRuns,
} from '../../src/modules/pr-checks/domain/conclusion.js';
import {
  buildPackageJson,
  filesThatDiffer,
  packageFiles,
} from '../../src/modules/pr-checks/domain/package-tarball.js';
import {
  addedLinesOf,
  lineFor,
} from '../../src/modules/pr-checks/domain/problems.js';
import {
  checkRunText,
  diffCommentText,
} from '../../src/modules/pr-checks/domain/report-text.js';
import { npmMetadataRules } from '../../src/modules/pr-checks/domain/npm-metadata.js';
import { matchSurfaces } from '../../src/modules/pr-checks/domain/surface-matching.js';
import type { PrCheckContext } from '../../src/modules/pr-checks/job-context.js';
import { buildRules } from '../../src/modules/pr-checks/start-test.js';

/**
 * Mailer's mailer-node #1193: the two builds as
 * pkg.pr.new serves them, the base at the merge base 71df7e7 and the PR at its
 * head 1e4377d. Synthetic builds that keep the shape of a real pair: the PR
 * changes `Domains.verify` and adds `Forge` behind `domains.forge`.
 */
const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/pr-checks/${name}`, import.meta.url));

describe("what mailer-node #1193's build changes", () => {
  // Fails if someone reads the API from exported names only: `Domains` is
  // reached through `Mailer.domains` and never exported by name, so the
  // changed `verify` and the new `forge.enable` would not be seen.
  it('finds the files that differ and the changed and added methods, with their paths', async () => {
    const base = await packageFiles(fixture('mailer-71df7e7.tgz'));
    const pr = await packageFiles(fixture('mailer-1e4377d.tgz'));
    expect(filesThatDiffer(base, pr)).toEqual([
      'dist/index.cjs',
      'dist/index.d.cts',
      'dist/index.d.mts',
      'dist/index.mjs',
      'package.json',
    ]);
    const entry = typesEntryOf(buildPackageJson(pr));
    expect(entry).toBe('dist/index.d.mts');
    const diff = diffApi(readApi(base, entry ?? ''), readApi(pr, entry ?? ''));
    expect(diff.changed.map((one) => [one.name, one.paths])).toContainEqual([
      'Domains.verify',
      ['mailer.domains.verify'],
    ]);
    expect(diff.added.map((one) => [one.name, one.paths])).toContainEqual([
      'Forge.enable',
      ['mailer.domains.forge.enable'],
    ]);
    expect(diff.removed).toEqual([]);
  });
});

/** An entry of mailer-node's check file, resolved. */
const entry = (overrides: Partial<PrCheckEntry> = {}): PrCheckEntry => ({
  workflow: 'verify-a-sending-domain',
  agent: 'claude-code',
  runs: 2,
  workflowId: '01900000-0000-7000-8000-0000000000f1',
  scenarioVersionId: '01900000-0000-7000-8000-0000000000a1',
  agentModelId: '01900000-0000-7000-8000-0000000000c2',
  testId: '01900000-0000-7000-8000-0000000000e1',
  problem: null,
  ...overrides,
});

const id = (n: number) =>
  `01900000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`;

/**
 * The entry's test as the engine stores it: `pr` and `base` list each
 * side's runs, counted and done.
 */
function entryTest(sides: {
  pr: { runs: number; counted: number; done: number };
  base?: { runs: number; counted: number; done: number };
}): { ended: boolean; result: SimulationTestResult } {
  let n = 0;
  const side = (
    one: { runs: number; counted: number; done: number } | undefined,
  ) => {
    const runIds = Array.from({ length: one?.runs ?? 0 }, () => id((n += 1)));
    const counted = runIds.slice(0, one?.counted ?? 0);
    return { runIds, counted, done: counted.slice(0, one?.done ?? 0) };
  };
  const b = side(sides.pr);
  const a = side(sides.base);
  return {
    ended: true,
    result: {
      overall: null,
      worsePairs: [],
      note: '',
      pending: 0,
      pairs: [
        {
          agentModelId: '01900000-0000-7000-8000-0000000000c2',
          result: 'too_few_reached',
          reached: { a: a.counted.length, b: b.counted.length },
          judged: { a: a.runIds.length, b: b.runIds.length },
          leftOut: { a: 0, b: 0 },
          didNotApply: { a: 0, b: 0 },
          runIds: { a: a.runIds, b: b.runIds },
          finish: null,
          steps: null,
          tokens: null,
          smallestChange: null,
          counted: {
            a: { runIds: a.counted, doneRunIds: a.done },
            b: { runIds: b.counted, doneRunIds: b.done },
          },
        },
      ],
    },
  };
}

describe("an entry's result", () => {
  // Fails if someone blames the PR without the base build: a counted PR-build
  // run not done only fails the entry when every counted base run did the
  // job (H6); one base run not done is already failing.
  it('is new in this PR only when every counted base run did the job', () => {
    expect(
      entryResultOf(
        entry(),
        entryTest({
          pr: { runs: 2, counted: 2, done: 1 },
          base: { runs: 2, counted: 2, done: 2 },
        }),
      ),
    ).toBe('new_in_this_pr');
    expect(
      entryResultOf(
        entry(),
        entryTest({
          pr: { runs: 2, counted: 2, done: 1 },
          base: { runs: 2, counted: 2, done: 1 },
        }),
      ),
    ).toBe('already_failing');
  });

  // Fails if someone reads a failed PR-build result as final before its base
  // runs are added, or counts base runs that never reached the base build:
  // the entry would say "not tested on the base" while its base runs are
  // still to come (HLD 3.5, H5).
  it('waits for base runs, and is not tested on the base when none reached it', () => {
    const failedOnPr = entryTest({ pr: { runs: 2, counted: 2, done: 0 } });
    expect(needsBaseRuns(failedOnPr)).toBe(true);
    expect(entryResultOf(entry(), failedOnPr)).toBe('testing');
    expect(
      entryResultOf(
        entry(),
        entryTest({
          pr: { runs: 2, counted: 2, done: 0 },
          base: { runs: 2, counted: 0, done: 0 },
        }),
      ),
    ).toBe('not_tested_on_base');
    // Every counted PR-build run done, one unreached: passed, no base runs.
    const passed = entryTest({ pr: { runs: 2, counted: 1, done: 1 } });
    expect(needsBaseRuns(passed)).toBe(false);
    expect(entryResultOf(entry(), passed)).toBe('passed');
  });
});

describe("a tested check's conclusion", () => {
  // Fails if someone fails a check on anything but an entry new in this PR:
  // an entry already failing on the base, or one that named an unknown
  // workflow, is neutral, never a failure.
  it('fails only on an entry new in this PR', () => {
    expect(conclusionOf(['passed', 'new_in_this_pr'])).toBe('failure');
    expect(conclusionOf(['passed', 'already_failing', 'unresolved'])).toBe(
      'neutral',
    );
    expect(conclusionOf(['passed', 'passed'])).toBe('success');
    expect(conclusionOf(['passed', 'testing'])).toBeNull();
  });
});

describe('the check file', () => {
  // Fails if someone matches the file's workflow by its exact title: the
  // file names "Verify a sending domain" as verify-a-sending-domain (H1).
  it('resolves a workflow by its title as the file writes it, and its oldest named scenario and model', () => {
    const parsed = parseCheckFile(
      'checks:\n  - workflow: verify-a-sending-domain\n    agent: claude-code\n    runs: 2\n  - workflow: send-an-email\n    agent: codex\n    runs: 3\n',
    );
    if (parsed.kind !== 'valid') throw new Error(parsed.message);
    const entries = resolveEntries(parsed.file, {
      workflows: [
        { id: 'wf_verify', title: 'Verify a sending domain', inUse: true },
      ],
      namedScenarios: [
        {
          scenario_id: 's_old',
          workflow_id: 'wf_verify',
          scenario_version_id: 'sv_old',
        },
        {
          scenario_id: 's_new',
          workflow_id: 'wf_verify',
          scenario_version_id: 'sv_new',
        },
      ],
      pairs: [
        {
          scenario_id: 's_old',
          agent_model_id: 'am_opus',
          agent: 'claude-code',
        },
        {
          scenario_id: 's_old',
          agent_model_id: 'am_sonnet',
          agent: 'claude-code',
        },
      ],
    });
    expect(
      entries.map((one) => [
        one.scenarioVersionId,
        one.agentModelId,
        one.problem,
      ]),
    ).toEqual([
      ['sv_old', 'am_opus', null],
      [null, null, 'unknown_workflow'],
    ]);
  });

  // Fails if someone lets a broken file through as no checks: a file that
  // is not YAML, or misses `runs`, is the company's to see (H4).
  it('is invalid when it is not YAML or not the schema', () => {
    expect(parseCheckFile('checks: [').kind).toBe('invalid');
    expect(
      parseCheckFile(
        'checks:\n  - workflow: verify-a-sending-domain\n    agent: claude-code\n',
      ).kind,
    ).toBe('invalid');
  });
});

describe("a failed entry's comment", () => {
  // Fails if someone places a comment on any added line with the last name:
  // a `verify(` in another resource's file would get Mailer's domains
  // problem.
  it("places a problem on the added line that declares it, in its resource's file", () => {
    const added = [
      ...addedLinesOf(
        'src/webhooks/webhooks.ts',
        '@@ -10,0 +10,1 @@\n+  verify(payload: string) {',
      ),
      ...addedLinesOf(
        'src/domains/domains.ts',
        '@@ -86,2 +86,3 @@\n   }\n \n+  async verify(payload: VerifyDomainOptions) {',
      ),
    ];
    expect(lineFor('api.mailer.test/domains/<id>/verify', null, added)).toEqual(
      {
        path: 'src/domains/domains.ts',
        line: 88,
        text: '  async verify(payload: VerifyDomainOptions) {',
      },
    );
  });
});

describe("a side's npm metadata rules", () => {
  // Fails if someone answers only npm's registry: yarn asks its own front,
  // registry.yarnpkg.com, so a yarn install would read npm's own metadata and
  // never install the build (HLD 3.6, measured with yarn 4.18.1).
  it('answers a yarn install as it answers npm', () => {
    const rules = npmMetadataRules({
      id: 'pkg-b-1',
      metadata: {
        name: 'mailer',
        'dist-tags': { latest: '6.39.0' },
        versions: {},
        time: {},
      },
    });
    expect(rules.map((rule) => [rule.url, rule.reach])).toEqual([
      ['https://registry.npmjs.org/mailer', false],
      ['https://registry.yarnpkg.com/mailer', false],
    ]);
    expect(new Set(rules.map((rule) => rule.body)).size).toBe(1);
  });
});

describe('the lines a PR adds', () => {
  // Fails if someone counts GitHub's "\ No newline at end of file" as a
  // line: every comment after it lands one line low, and GitHub refuses the
  // whole review when one points past the hunk.
  it('skips the no-newline marker when numbering added lines', () => {
    const patch = [
      '@@ -86,1 +86,2 @@',
      '-  }',
      '\\ No newline at end of file',
      '+  }',
      '+  async verify(payload: VerifyDomainOptions) {}',
    ].join('\n');
    expect(
      addedLinesOf('src/domains/domains.ts', patch).map((one) => one.line),
    ).toEqual([86, 87]);
  });
});

describe('a diff comment', () => {
  it('uses the reported surface to place a diff comment', () => {
    const evidence = {
      runId: 'pr-run',
      whatHappened: 'picked_a_competitor' as const,
      place: 'docs.example.com/domains/verify',
      request: null,
      reply: null,
      quote: null,
    };
    const facts = {
      repository: 'mailer/mailer-node',
      headSha: '4c2e9f0aa1b2c3d4e5f60718293a4b5c6d7e8f90',
      baseRef: 'canary',
      baseSha: '71df7e7aa1b2c3d4e5f60718293a4b5c6d7e8f90',
      builds: [],
      changed: null,
      checkUrl: 'https://app.agentrail.co/pr-checks/prc_1',
      draftUrl: 'https://app.agentrail.co/pr-checks/check-file',
    };
    const text = diffCommentText({
      facts,
      entry: {
        workflow: 'verify-a-sending-domain',
        agent: 'codex',
        label: 'Codex',
        runs: 2,
        problem: null,
        result: 'new_in_this_pr',
        pr: { counted: 2, done: 0 },
        base: { counted: 2, done: 2 },
      },
      evidence,
      prRunId: evidence.runId,
      baseRunId: null,
      runUrl: (runId) => `https://app.agentrail.co/executions/${runId}`,
    });
    expect(text).toContain('`docs.example.com/domains/verify`');
    const unrelated = { path: 'src/brand.ts', line: 2, text: "'mailer'" };
    const declaration = {
      path: 'src/domains/verify.ts',
      line: 3,
      text: 'verify() {}',
    };
    expect(
      lineFor(evidence.place, evidence.quote, [unrelated, declaration]),
    ).toEqual(declaration);
  });

  // Fails if someone drops the evidence or the base run: the design asks each
  // comment to quote what the agent did and what the build answered, and to
  // link the PR-build run and the base run; GitHub names harnesses only.
  it('quotes what the agent did and what the build answered, and links both runs', () => {
    const text = diffCommentText({
      facts: {
        repository: 'mailer/mailer-node',
        headSha: '4c2e9f0aa1b2c3d4e5f60718293a4b5c6d7e8f90',
        baseRef: 'canary',
        baseSha: '71df7e7aa1b2c3d4e5f60718293a4b5c6d7e8f90',
        builds: [],
        changed: null,
        checkUrl: 'https://app.agentrail.co/pr-checks/prc_1',
        draftUrl: 'https://app.agentrail.co/pr-checks/check-file',
      },
      entry: {
        workflow: 'verify-a-sending-domain',
        agent: 'codex',
        label: 'Codex',
        runs: 2,
        problem: null,
        result: 'new_in_this_pr',
        pr: { counted: 2, done: 0 },
        base: { counted: 2, done: 2 },
      },
      evidence: {
        whatHappened: 'blocked',
        place: 'api.mailer.test/domains/<id>/verify',
        request: 'POST https://api.mailer.test/domains/undefined/verify',
        reply: { status: 404, text: 'Domain not found' },
        quote: null,
      },
      prRunId: '01900000-0000-7000-8000-0000000000b1',
      baseRunId: '01900000-0000-7000-8000-0000000000a9',
      runUrl: (runId) => `https://app.agentrail.co/executions/${runId}`,
    });
    expect(text).toContain(
      '> POST https://api.mailer.test/domains/undefined/verify',
    );
    expect(text).toContain('> 404 Domain not found');
    expect(text).toContain(
      '[base run](https://app.agentrail.co/executions/01900000-0000-7000-8000-0000000000a9)',
    );
    expect(text).not.toMatch(/gpt|claude-|openai|anthropic/iu);
  });
});

describe('an exported class renamed', () => {
  // Fails if someone names a class by its declaration instead of its export:
  // `export { Client as PublicClient }` renamed to `RenamedClient` would read
  // as no change, though every `PublicClient` import breaks.
  it('is removed under its old export name and added under its new one', () => {
    const build = (exported: string) =>
      new Map([
        [
          'index.d.ts',
          Buffer.from(
            `declare class Client { send(to: string): void; }\nexport { Client as ${exported} };\n`,
          ),
        ],
      ]);
    const diff = diffApi(
      readApi(build('PublicClient'), 'index.d.ts'),
      readApi(build('RenamedClient'), 'index.d.ts'),
    );
    expect(diff.removed.map((one) => one.name)).toEqual([
      'PublicClient',
      'PublicClient.send',
    ]);
    expect(diff.added.map((one) => one.name)).toEqual([
      'RenamedClient',
      'RenamedClient.send',
    ]);
  });
});

describe('a static method changed', () => {
  // Fails if someone reads only a class's instance members: a changed
  // `Client.create()` signature would read as no API change, though every
  // agent that calls it breaks.
  it('is listed as changed, under the class name', () => {
    const build = (argument: string) =>
      new Map([
        [
          'index.d.ts',
          Buffer.from(
            `export declare class Client { static create(key: ${argument}): Client; send(to: string): void; }\n`,
          ),
        ],
      ]);
    const diff = diffApi(
      readApi(build('string'), 'index.d.ts'),
      readApi(build('{ key: string }'), 'index.d.ts'),
    );
    expect(diff.changed.map((one) => one.name)).toEqual(['Client.create']);
  });
});

describe('a failed entry with no added line', () => {
  // Fails if someone drops a failed entry's comment when its place is on no
  // added line: the PR would show "new in this PR" with nothing about what
  // the agent did or the runs (HLD 3.7: with no line, it goes in the summary).
  it('puts its comment in the summary', () => {
    const facts = {
      repository: 'mailer/mailer-node',
      headSha: '4c2e9f0aa1b2c3d4e5f60718293a4b5c6d7e8f90',
      baseRef: 'canary',
      baseSha: '71df7e7aa1b2c3d4e5f60718293a4b5c6d7e8f90',
      builds: [],
      changed: null,
      checkUrl: 'https://app.agentrail.co/pr-checks/prc_1',
      draftUrl: 'https://app.agentrail.co/pr-checks/check-file',
    };
    const comment =
      '**Agentrail · new in this PR** — "verify-a-sending-domain", Codex';
    const { summary } = checkRunText(facts, {
      kind: 'tested',
      conclusion: 'failure',
      entries: [],
      unplaced: [comment],
    });
    expect(summary).toContain(comment);
  });
});

describe('a docs surface with two hosts the repository deploys', () => {
  // Fails if someone finds the changed docs surface by its entityKey alone:
  // only mailer.test/docs changed, and the first host's preview would be routed.
  it("routes the changed host to that host's preview", async () => {
    const base = { kind: 'live' as const, sha: 'a'.repeat(40) };
    const { sideB } = await buildRules(
      // Docs rules read nothing: only a package's rules use the context.
      {} as PrCheckContext,
      [
        {
          productKey: null,
          surfaceKind: 'docs',
          entityKey: 'docs',
          host: 'docs.mailer.test',
        },
        {
          productKey: null,
          surfaceKind: 'docs',
          entityKey: 'docs',
          host: 'mailer.test',
          path: '/docs',
        },
      ],
      [
        {
          base: { ...base, host: 'docs.mailer.test' },
          pr: {
            kind: 'deployment',
            url: 'https://docs-git-pr-mailer.vercel-app.test/',
          },
        },
        {
          base: { ...base, host: 'mailer.test' },
          pr: {
            kind: 'deployment',
            url: 'https://site-git-pr-mailer.vercel-app.test/',
          },
        },
      ],
      [
        {
          kind: 'docs',
          entityKey: 'docs',
          host: 'mailer.test',
          pages: ['https://mailer.test/docs/send-with-nodejs'],
        },
      ],
    );
    expect(sideB).toMatchObject([
      {
        kind: 'route',
        host: 'mailer.test',
        pathPrefix: '/docs',
        to: 'https://site-git-pr-mailer.vercel-app.test',
      },
    ]);
  });
});

describe('a docs surface on a host the company only shares', () => {
  const fact = (value: unknown) => ({
    id: '00000000-0000-4000-8000-0000000000d1',
    status: 'accepted' as const,
    value,
  });
  const owner = {
    capabilities: [],
    plans: [],
    access_paths: [],
    markers: [],
    claims: [],
    situations: [],
  };
  const snapshotWith = (
    companyKey: string,
    name: string,
    docs: { host: string; path: string },
    website: string,
  ) =>
    ({
      schemaVersion: 2,
      workspaceId: '00000000-0000-4000-8000-0000000000d2',
      versionId: '00000000-0000-4000-8000-0000000000d3',
      company: {
        key: companyKey,
        facts: { name: [fact({ text: name })] },
        surfaces: [],
        ...owner,
      },
      products: [
        {
          key: 'tool',
          facts: {},
          surfaces: [
            { kind: 'website', key: website, facts: {} },
            {
              kind: 'docs',
              key: `${docs.host}${docs.path}`,
              facts: { host: [fact(docs)] },
            },
          ],
          ...owner,
        },
      ],
      competitors: [],
    }) as unknown as BrandVaultSnapshot;

  // Fails if someone matches a docs surface by its host alone again: a
  // repository deployed to github.com would be taken for the docs at
  // github.com/acme/tool/wiki. A root-hosted company's docs (mailer.test
  // under /docs) match as they did, path and all, as pr-checks on main does.
  it('matches a deployment to the company’s own docs host, never a shared one', () => {
    expect(
      matchSurfaces(
        { packageJsons: [], productionHosts: ['github.com'] },
        snapshotWith(
          'github.com',
          'Acme',
          { host: 'github.com', path: '/acme/tool/wiki' },
          'github.com/acme/tool',
        ),
      ),
    ).toEqual([]);
    expect(
      matchSurfaces(
        { packageJsons: [], productionHosts: ['mailer.test'] },
        snapshotWith(
          'mailer.test',
          'Mailer',
          { host: 'mailer.test', path: '/docs' },
          'mailer.test',
        ),
      ),
    ).toEqual([
      {
        productKey: 'tool',
        surfaceKind: 'docs',
        entityKey: 'mailer.test/docs',
        host: 'mailer.test',
        path: '/docs',
      },
    ]);
  });

  // Fails if someone drops a docs fact for being off the company's key
  // domain: Vercel's Next.js docs live under a path on nextjs.org, a domain
  // Vercel owns but not its key, and a deployment there still matches.
  it('matches a deployment to docs under a path on a second own domain', () => {
    expect(
      matchSurfaces(
        { packageJsons: [], productionHosts: ['nextjs.org'] },
        snapshotWith(
          'vercel-com.test',
          'Vercel',
          { host: 'nextjs.org', path: '/docs' },
          'vercel-com.test',
        ),
      ),
    ).toEqual([
      {
        productKey: 'tool',
        surfaceKind: 'docs',
        entityKey: 'nextjs.org/docs',
        host: 'nextjs.org',
        path: '/docs',
      },
    ]);
  });
});
