import type { WorkflowContent } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  evaluateWorkflow,
  type JudgedRecord,
} from '../../../src/modules/simulation-judging/workflow-evaluation.js';
import {
  commandWords,
  configFile,
  documentedMatches,
  holdsExampleValue,
  linePattern,
  type DocumentedStep,
} from '../../../src/modules/workflows/documented-step-content.js';
import { buildWorkflowContent } from '../../../src/modules/workflows/workflow-content.js';
import {
  namedPaths,
  validateWorkflow,
} from '../../../src/modules/workflows/workflow-validator.js';
import type { WorkflowDraft } from '../../../src/prompts/setup-generation/workflows.js';
import {
  MAILER,
  MAILER_FACT,
  mailerFacts,
  mailerSnapshot,
  vaultFact,
  vaultFactId,
  BUILDRUNNER_FACT,
  buildrunnerSnapshot,
  CONTEXT_DEV_FACT,
  contextDevSnapshot,
  PARCELBOX_FACT,
  parcelboxSnapshot,
} from '../../support/brand-vault-snapshots.js';

/** The starters the workflow call was given, as names. */
const STARTERS = [{ name: 'nextjs' }, { name: 'tally-nextjs' }];

/**
 * A workflow drafted from Buildrunner's documented steps (decision F,
 * 2026-11-08): the config edit is matched against the repository's file,
 * the CLI step against the commands run, and the steps only a person can do
 * are never steps.
 */
const switchRunners: WorkflowDraft = {
  title: 'Switch a GitHub Actions workflow to Buildrunner runners',
  steps: [
    {
      title: 'Point the job at a Buildrunner runner',
      facts: [BUILDRUNNER_FACT.runsOn],
    },
    { title: 'List the cache entries', facts: [BUILDRUNNER_FACT.cacheCli] },
  ],
  results: [
    {
      title: 'The workflow runs on Buildrunner',
      confirmsStep: 1,
      confirmedBy: BUILDRUNNER_FACT.runsOn,
      readBack: null,
      repoFile: null,
    },
  ],
  seeds: [],
  personFirst: [BUILDRUNNER_FACT.grantPermissions],
  starter: 'nextjs',
  overlayFiles: [
    {
      path: '.github/workflows/ci.yml',
      content:
        'name: CI\non: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n',
    },
  ],
};

const [firstResult] = switchRunners.results as [
  WorkflowDraft['results'][number],
];

describe('a workflow from documented steps', () => {
  const snapshot = buildrunnerSnapshot();

  it('matches each kind against its own part of the record', () => {
    const { content } = buildWorkflowContent(snapshot, switchRunners);
    expect(content.steps.map((step) => step.alternatives)).toEqual([
      [
        {
          key: 's1a',
          surface: 'other',
          match: {
            kind: 'repo',
            file: '.github/workflows/ci.yml',
            check: {
              kind: 'text_matches',
              pattern: 'runs-on:\\s+buildrunner-\\d+vcpu-ubuntu-2404',
            },
          },
        },
      ],
      [
        {
          key: 's2a',
          surface: 'cli',
          match: {
            kind: 'command',
            binary: 'buildrunner',
            args: ['cache', 'list'],
          },
        },
      ],
    ]);
    expect(content.results[0]?.signals).toEqual([
      {
        key: 'r1a',
        kind: 'repo',
        file: '.github/workflows/ci.yml',
        check: {
          kind: 'text_matches',
          pattern: 'runs-on:\\s+buildrunner-\\d+vcpu-ubuntu-2404',
        },
      },
    ]);
    expect(content.personFirst).toEqual([
      {
        title:
          'Go to app.buildrunner.test and follow the steps to grant Buildrunner the necessary permissions',
        cites: [BUILDRUNNER_FACT.grantPermissions],
      },
    ]);
  });

  it.each([
    [
      'a step only a person can do',
      {
        ...switchRunners,
        steps: [
          ...switchRunners.steps,
          {
            title: 'Grant permissions',
            facts: [BUILDRUNNER_FACT.grantPermissions],
          },
        ],
      },
      'is one only a person can do',
    ],
    [
      'a config edit whose file the starting repository lacks',
      { ...switchRunners, overlayFiles: [] },
      'give it as an overlay file',
    ],
    [
      'a step in personFirst a coding agent can take',
      { ...switchRunners, personFirst: [BUILDRUNNER_FACT.runsOn] },
      'is not a documented step only a person can do',
    ],
    // parcelbox-sh.test's file-transfer draft titled its steps with their fact
    // ids (local, 2026-11-09).
    [
      'a step titled with its fact id',
      {
        ...switchRunners,
        steps: [
          { title: BUILDRUNNER_FACT.runsOn, facts: [BUILDRUNNER_FACT.runsOn] },
          ...switchRunners.steps.slice(1),
        ],
      },
      'is a fact id',
    ],
    // Buildrunner's Proof job was checked by `proof-visual-evidence-review.md`,
    // a file no fact names and the run doesn't start with (local, 2026-11-09).
    [
      'a result checked by a file no fact names',
      {
        ...switchRunners,
        results: [
          {
            ...firstResult,
            repoFile: {
              file: 'proof-visual-evidence-review.md',
              check: { kind: 'exists' as const },
            },
          },
        ],
      },
      "an agent can't know to make it",
    ],
    // The draft's own copy of the docs' check held their example size
    // literally beside code's check of any size (local, 2026-11-09).
    [
      'a second check of the file its documented step checks',
      {
        ...switchRunners,
        results: [
          {
            ...firstResult,
            repoFile: {
              file: '.github/workflows/ci.yml',
              check: {
                kind: 'text_matches' as const,
                pattern: 'runs-on: buildrunner-2vcpu-ubuntu-2404',
              },
            },
          },
        ],
      },
      "already checks from the docs' own change",
    ],
    // Buildrunner's sharded job checked `jobs:` in a file that had it, and
    // the do-nothing gate read done (local, 2026-11-09).
    [
      'a check the starting file already passes',
      {
        ...switchRunners,
        overlayFiles: [
          {
            path: '.github/workflows/ci.yml',
            content:
              'name: CI\non: push\njobs:\n  build:\n    runs-on: buildrunner-4vcpu-ubuntu-2404\n',
          },
        ],
      },
      'already passes, so a run that does nothing reads done',
    ],
    // Fails if someone lets a pattern judging can't compile through: the
    // validator's starting-state check then threw instead of refusing
    // (review of #556).
    [
      'a result pattern that is not a regular expression',
      {
        ...switchRunners,
        results: [
          {
            ...firstResult,
            repoFile: {
              file: '.github/workflows/ci.yml',
              check: { kind: 'text_matches' as const, pattern: '[' },
            },
          },
        ],
      },
      'is not a valid regular expression',
    ],
    // Fails if someone matches part of a path: the documented step names
    // `.github/workflows/ci.yml`, never a root-level `ci.yml`, which judging
    // reads by its exact path (review of #556).
    [
      'a result file that is only part of a named path',
      {
        ...switchRunners,
        results: [
          {
            ...firstResult,
            repoFile: {
              file: 'ci.yml',
              check: {
                kind: 'text_matches' as const,
                pattern: 'runs-on:\\s+buildrunner',
              },
            },
          },
        ],
      },
      "an agent can't know to make it",
    ],
  ])('refuses %s', (_case, draft, reason) => {
    const { content } = buildWorkflowContent(snapshot, draft);
    const outcome = validateWorkflow({
      snapshot,
      starters: STARTERS,
      draft,
      content,
    });
    expect(outcome.kind).toBe('rejected');
    expect(
      outcome.kind === 'rejected' ? outcome.reasons.join('\n') : '',
    ).toContain(reason);
  });

  it('accepts the draft whose starting repository holds the file', () => {
    const { content } = buildWorkflowContent(snapshot, switchRunners);
    expect(
      validateWorkflow({
        snapshot,
        starters: STARTERS,
        draft: switchRunners,
        content,
      }).kind,
    ).toBe('valid');
  });
});

describe('reading the docs’ own text', () => {
  // Fails if someone keeps the docs' diff marker in the file check, or the
  // code formatting around a command: both as Buildrunner's docs read
  // through context.dev and stored by research (local, 2026-11-08).
  it.each([
    [
      'runs-on: buildrunner-2vcpu-ubuntu-2404 # [!code ++]',
      'runs-on:\\s+buildrunner-\\d+vcpu-ubuntu-2404',
    ],
    [
      'uses: usebuildrunner/build-push-action@v2 # [!code ++]',
      'uses:\\s+usebuildrunner\\/build-push-action@v2',
    ],
  ])('matches the edit %s without its comment', (action, pattern) => {
    expect(linePattern(action)).toBe(pattern);
  });

  // The 4vcpu and 16vcpu cases fail if someone checks the docs' example size
  // literally: Buildrunner's named and head-to-head runs moved both jobs to
  // 4vcpu and read not reached. The ubuntu-latest case fails if someone
  // loosens the label to any value.
  it.each([
    ['runs-on: buildrunner-4vcpu-ubuntu-2404', true],
    ['    runs-on: buildrunner-16vcpu-ubuntu-2404', true],
    ['runs-on: ubuntu-latest', false],
  ])('the documented runs-on edit counts %s: %s', (line, counts) => {
    const pattern = linePattern('runs-on: buildrunner-2vcpu-ubuntu-2404');
    expect(new RegExp(pattern ?? '').test(line)).toBe(counts);
  });

  // Fails if someone lets every number vary, not only a size: a documented
  // `port: 443` would also count `port: 80` (review).
  it('keeps a number without a unit as the docs wrote it', () => {
    const pattern = linePattern('port: 443');
    expect(new RegExp(pattern ?? '').test('port: 80')).toBe(false);
  });

  // Fails if someone keeps a shell line continuation as an argument: the
  // agent's one-line command never has the backslash, so the step is never
  // reached.
  it('ends a command at its line continuation', () => {
    expect(
      commandWords('buildrunner testbox run \\\n  --repo my-org/my-repo'),
    ).toEqual(['buildrunner', 'testbox', 'run']);
  });

  // Fails if someone cuts the command at any backslash: an argument that
  // holds one is dropped, and a different command matches the step.
  it('keeps a backslash inside an argument', () => {
    expect(commandWords("vendor send --message 'hello\\nworld'")).toEqual([
      'vendor',
      'send',
      '--message',
      'hello\\nworld',
    ]);
  });

  // Buildrunner's sharded test job, as research stored it, and the starting
  // workflow the draft gave (local, 2026-11-09). Fails if someone checks the
  // block's first line again: `jobs:` is in the starting file, so a run that
  // did nothing read done.
  it('checks the first line of the docs’ change the file lacks', () => {
    const action =
      'jobs:\n  test:\n    runs-on: buildrunner-16vcpu-ubuntu-2404\n    strategy:\n      matrix:\n        shard: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n      - run: npx playwright test --shard=${{ matrix.shard }}/16';
    const before =
      'name: Test\non:\n  push:\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n      - run: npx playwright test\n';
    expect(linePattern(action, before)).toBe(
      'runs-on:\\s+buildrunner-\\d+vcpu-ubuntu-2404',
    );
  });

  // Each row as research stored it (local, 2026-11-09), except the one
  // marked synthetic. The export rows fail if someone makes a shell builtin
  // a step's binary (parcelbox-sh.test); the comment row if a comment's words
  // become arguments; the curl row if the docs' placeholder domain must be
  // typed literally (Tailspin's cut-over).
  it.each([
    ['export PARCELBOX_API_KEY=ibk_...', []],
    [
      'export PARCELBOX_API_URL=https://api.parcelbox-sh.test   # the default',
      [],
    ],
    // Synthetic: a comment after a command that runs a program.
    [
      'npm install @insforge/parcelbox-sdk   # the default',
      ['npm', 'install', '@insforge/parcelbox-sdk'],
    ],
    // Synthetic: a quoted `#` is an argument, not a comment (review of #556).
    ["git tag '#release'", ['git', 'tag', '#release']],
    // Synthetic: an escaped space joins the `#` to its word (review of #558).
    [
      'vendor send --message hello\\ #release',
      ['vendor', 'send', '--message', 'hello #release'],
    ],
    [
      'curl -v --resolve www.your-domain.test:443:207.207.209.209 https://www.your-domain.test 2>&1',
      ['curl', '-v', '--resolve'],
    ],
  ])('reads the program %s runs', (action, words) => {
    expect(commandWords(action)).toEqual(words);
  });

  // Fails if someone takes the docs' bare subcommand for the binary:
  // parcelbox-sh.test's `push` step was matched as a program named `push`.
  it('puts the CLI’s binary in front of a subcommand the CLI lists', () => {
    const snapshot = parcelboxSnapshot();
    const push =
      snapshot.products[0]?.capabilities[0]?.facts.documented_step?.find(
        ({ id }) => id === PARCELBOX_FACT.push,
      );
    expect(
      documentedMatches(snapshot, {
        id: PARCELBOX_FACT.push,
        value: push?.value as DocumentedStep,
      }).map(({ match, from }) => ({ match, from })),
    ).toEqual([
      {
        match: { kind: 'command', binary: 'parcelbox', args: ['push'] },
        from: [PARCELBOX_FACT.cliPush],
      },
    ]);
  });

  // Fails if someone takes the binary from any product's CLI: a product
  // listed first that also has a `push` would claim parcelbox's step. The
  // other product is synthetic (review of #556).
  it('takes the binary from the step’s own product’s CLI', () => {
    const snapshot = parcelboxSnapshot();
    const [parcelbox] = snapshot.products;
    const cli = parcelbox?.surfaces.find(({ kind }) => kind === 'cli');
    if (parcelbox === undefined || cli === undefined)
      throw new Error('the parcelbox snapshot has no CLI');
    const other = {
      ...parcelbox,
      key: 'otherbox',
      capabilities: [],
      surfaces: [
        {
          ...cli,
          key: 'npm:otherbox',
          facts: {
            binary: [
              {
                ...cli.facts.binary![0]!,
                id: '0194a1d8-2b3c-7d4e-8f50-000000000601',
                value: { name: 'otherbox' },
              },
            ],
            cli_command: [
              {
                ...cli.facts.cli_command![0]!,
                id: '0194a1d8-2b3c-7d4e-8f50-000000000602',
                value: { command: 'otherbox push' },
              },
            ],
          },
        },
      ],
    };
    const push = parcelbox.capabilities[0]?.facts.documented_step?.find(
      ({ id }) => id === PARCELBOX_FACT.push,
    );
    expect(
      documentedMatches(
        { ...snapshot, products: [other, ...snapshot.products] },
        { id: PARCELBOX_FACT.push, value: push?.value as DocumentedStep },
      ).map(({ match }) => match),
    ).toEqual([{ kind: 'command', binary: 'parcelbox', args: ['push'] }]);
  });

  // Fails if someone takes an SDK call's packages or API hosts from every
  // product: a second product's SDK would read as this step done. The other
  // product is synthetic.
  it('takes an SDK call’s packages from the step’s own product', () => {
    const snapshot = contextDevSnapshot();
    const [product] = snapshot.products;
    const sdk = product?.surfaces.find(({ kind }) => kind === 'sdk');
    if (product === undefined || sdk === undefined)
      throw new Error('the context.dev snapshot has no SDK');
    const other = {
      ...product,
      key: 'other-product',
      capabilities: [],
      surfaces: [
        {
          ...sdk,
          key: 'npm:other-sdk',
          facts: {
            registry_package: [
              {
                ...sdk.facts.registry_package![0]!,
                id: '0194a1d8-2b3c-7d4e-8f50-000000000701',
                value: {
                  registry: 'npm',
                  package: 'other-sdk',
                  role: 'library' as const,
                },
              },
            ],
          },
        },
      ],
    };
    const call = product.capabilities[0]?.facts.documented_step?.find(
      ({ id }) => id === CONTEXT_DEV_FACT.scrapeCall,
    );
    expect(
      documentedMatches(
        { ...snapshot, products: [other, ...snapshot.products] },
        {
          id: CONTEXT_DEV_FACT.scrapeCall,
          value: call?.value as DocumentedStep,
        },
      ).map(({ match }) => match),
    ).toEqual([
      { kind: 'package_install', registry: 'npm', package: 'context.dev' },
    ]);
  });

  it('reads a command without its code formatting', () => {
    expect(commandWords('`buildrunner jobs diagnose rightsize`')).toEqual([
      'buildrunner',
      'jobs',
      'diagnose',
      'rightsize',
    ]);
  });
});

describe('the paths a fact names', () => {
  // Fails if someone splits a path at its own brackets: Next.js's route
  // groups and dynamic segments are whole paths judging reads as written
  // (review of #558), or keeps the prose's bracket and full stop around one.
  it.each([
    ['src/app/(dashboard)/page.tsx', 'src/app/(dashboard)/page.tsx'],
    ['Edit `src/app/[slug]/page.tsx`.', 'src/app/[slug]/page.tsx'],
    ['(see ./src/report.json).', 'src/report.json'],
    // A pair around the whole path is the prose's (review of #560).
    ['Write the report (src/report.json).', 'src/report.json'],
  ])('%s names %s', (text, path) => {
    expect(namedPaths([{ text }])).toContain(path);
  });
});

describe('the file a documented step happens in', () => {
  // Fails if someone takes a step's free-text surface for a file (the
  // validator would demand an overlay file named "terminal"), or drops
  // repository paths with no extension (a step working in one would pass
  // with the file missing from the starting state). Surfaces as the
  // decision F test's models answered them (side-session notes
  // `decision-f-test/lab/out`); `scripts/setup` and `.github/CODEOWNERS` are
  // synthetic, as no capture names an extensionless file yet.
  it.each([
    ['.github/workflows/ci.yml', '.github/workflows/ci.yml'],
    ['example.mts', 'example.mts'],
    ['./mcp.json', 'mcp.json'],
    ['scripts/setup', 'scripts/setup'],
    ['.github/CODEOWNERS', '.github/CODEOWNERS'],
    ['terminal', undefined],
    ['Mailer Node.js SDK', undefined],
    ["the shell where you'll run the example", undefined],
    ['https://app.buildrunner.test/', undefined],
    ['.github/workflows/*.yml', undefined],
  ])('%s', (surface, file) => {
    expect(configFile(surface)).toBe(file);
  });
});

describe('a documented API path with a placeholder', () => {
  // Agentrail's live step on prod (vault version of 2026-11-10), exactly as
  // stored. Its gate failed every known-good run at this step.
  const scanResult = {
    id: '00000000-0000-4000-8000-0000000000a2',
    value: {
      order: 2,
      kind: 'api_call',
      action: 'GET https://api.agentrail.co/v1/leaderboard/scans/{scanId}',
      surface: 'HTTP API',
      needs_person: false,
    },
  } as const;
  const base = contextDevSnapshot();
  const snapshot = {
    ...base,
    company: { ...base.company, key: 'agentrail.co' },
  };

  // Fails if someone builds the path from `url.pathname` again, which turns
  // `{scanId}` into `%7BscanId%7D`: the judge reads that as literal text, so
  // no run's request to a real scan id ever reaches the step.
  it('keeps the placeholder, so a run asking for a real scan reaches the step', () => {
    const [found] = documentedMatches(snapshot, scanResult);
    expect(found?.match).toEqual({
      kind: 'request',
      method: 'GET',
      host: 'api.agentrail.co',
      path: '/v1/leaderboard/scans/{scanId}',
    });
    if (found === undefined) return;
    const content: WorkflowContent = {
      // Version 1 content as the reader returns it.
      schemaVersion: 2,
      job: null,
      writtenFrom: null,
      steps: [
        {
          key: 's2',
          title: 'Retrieve the scan result',
          cites: [scanResult.id],
          alternatives: [
            { key: 's2a', surface: found.surface, match: found.match },
          ],
        },
      ],
      results: [],
      claimKeys: [],
      seed: [],
    };
    const record: JudgedRecord = {
      runStartedAt: new Date('2026-11-10T03:28:00.000Z'),
      steps: [
        {
          kind: 'request',
          seq: 7,
          method: 'GET',
          host: 'api.agentrail.co',
          path: '/v1/leaderboard/scans/01a1c5c2-81e3-78ac-91ae-9ff0b16bbd32',
          status: 200,
          output: null,
          url: 'https://api.agentrail.co/v1/leaderboard/scans/01a1c5c2-81e3-78ac-91ae-9ff0b16bbd32',
          receivedBytes: 0,
          browser: null,
        },
      ],
      networkRead: true,
      networkComplete: true,
      undecryptedHosts: new Set(),
      stateRead: null,
      files: null,
      filesBefore: null,
      neededPerson: false,
      personActions: [],
      webFetches: [],
      pagesShown: [],
    };
    expect(evaluateWorkflow(record, content).steps).toEqual([
      { stepKey: 's2', reached: true, alternativeKey: 's2a', seq: 7 },
    ]);
  });
});

// Mailer's own documented steps, as research stored them at checkpoint 5:
// the docs' example request and its example response.
describe('the docs’ example values', () => {
  const verify = {
    kind: 'api_call',
    check: {
      text: 'Response',
      expected:
        '{\n  "object": "domain",\n  "id": "d91cd9bd-1176-453e-8fc1-35364d380206"\n}',
    },
    order: 7,
    action:
      "curl -X POST 'https://api.mailer.test/domains/d91cd9bd-1176-453e-8fc1-35364d380206/verify' -H 'Authorization: Bearer re_xxxxxxxxx'",
    surface: 'HTTP API',
    needs_person: false,
  } as unknown as DocumentedStep;

  // Fails if someone keeps the docs' example id in a step's path: the
  // step would only ever match the docs page's own domain, never the run's.
  it('turns an example id in a documented path into a placeholder', () => {
    expect(
      documentedMatches(mailerSnapshot(), { id: 'f', value: verify }).map(
        ({ match }) => match,
      ),
    ).toEqual([
      {
        kind: 'request',
        method: 'POST',
        host: 'api.mailer.test',
        path: '/domains/{id}/verify',
      },
    ]);
  });

  // Fails if someone keeps a short number in a documented path as text: a
  // run's `POST /projects/9187/deploy` would never reach the docs'
  // `/projects/42/deploy`.
  it('turns any number in a documented path into a placeholder', () => {
    expect(
      documentedMatches(mailerSnapshot(), {
        id: 'f',
        value: {
          ...verify,
          action: "curl -X POST 'https://api.mailer.test/projects/42/deploy'",
        },
      }).map(({ match }) => match),
    ).toEqual([
      {
        kind: 'request',
        method: 'POST',
        host: 'api.mailer.test',
        path: '/projects/{id}/deploy',
      },
    ]);
  });

  // Fails if someone keeps the docs' example response as a check (no real
  // send returns {"id": "49a3999c-…"}), or widens the rule until a line the
  // next run prints too stops being a check: a status code, a port, a
  // machine name with digits in it.
  it.each([
    ['{\n  "id": "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"\n}', true],
    ['{ "id": "re_c1tpEyD8Uxc6" }', true],
    ['{ "object": "domain", "status": "pending" }', false],
    ['HTTP/1.1 200 OK', false],
    ['Ready on http://localhost:3000', false],
    ['runs-on: buildrunner-16vcpu-ubuntu-2404', false],
  ])('reads %s as holding an example value: %s', (text, holds) => {
    expect(holdsExampleValue(text)).toBe(holds);
  });
});

describe('a docs draft of Mailer’s send', () => {
  const sendDoc = vaultFactId(0x9a1);
  const snapshot = mailerSnapshot([
    ...mailerFacts(),
    vaultFact(sendDoc, MAILER.sendEmail, 'documented_step', {
      kind: 'api_call',
      check: {
        text: 'Response',
        expected: '{\n  "id": "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"\n}',
      },
      order: 2,
      action:
        "curl -X POST 'https://api.mailer.test/emails' -H 'Authorization: Bearer re_xxxxxxxxx'",
      surface: 'HTTP API',
      needs_person: false,
    }),
  ]);
  const draft: WorkflowDraft = {
    title: 'Send a transactional email',
    steps: [{ title: 'Send the email', facts: [sendDoc, MAILER_FACT.apiHost] }],
    results: [
      {
        title: 'Mailer accepted the email',
        confirmsStep: 1,
        confirmedBy: sendDoc,
        readBack: null,
        repoFile: null,
      },
    ],
    seeds: [],
    starter: 'nextjs',
    personFirst: [],
    overlayFiles: [],
  };

  // Fails if someone keeps the host-wide alternative a cited host gives
  // (any call to api.mailer.test would read as the send), or keeps the docs'
  // example response as a check.
  it('keeps only the named request, and no example response', () => {
    const { content } = buildWorkflowContent(snapshot, draft);
    expect(content.steps[0]?.alternatives.map(({ match }) => match)).toEqual([
      {
        kind: 'request',
        method: 'POST',
        host: 'api.mailer.test',
        path: '/emails',
      },
    ]);
    expect(content.results[0]?.signals.map(({ kind }) => kind)).not.toContain(
      'output',
    );
  });
  // Fails if someone lets a result whose only signal was an example
  // response reach the drafter as the schema's "too small": a dashboard
  // step leaves no signal of its own, so the drafter must be told the
  // result needs one code can read.
  it('tells the drafter when leaving the example response out leaves a result with no signal', () => {
    const clickDoc = vaultFactId(0x9a2);
    const dashboard = mailerSnapshot([
      ...mailerFacts(),
      vaultFact(clickDoc, MAILER.sendEmail, 'documented_step', {
        kind: 'ui_action',
        check: {
          text: 'The email appears',
          expected: 'Email 49a3999c-0ce1-4ea6-ab68-afcd6dc2e794 sent',
        },
        order: 3,
        action: 'Click "Send test email" on the Emails page',
        surface: 'Dashboard',
        needs_person: false,
      }),
    ]);
    const clicked: WorkflowDraft = {
      ...draft,
      steps: [{ title: 'Send a test email', facts: [clickDoc] }],
      results: [{ ...draft.results[0]!, confirmedBy: clickDoc }],
    };
    const { content } = buildWorkflowContent(dashboard, clicked);
    const outcome = validateWorkflow({
      snapshot: dashboard,
      starters: STARTERS,
      draft: clicked,
      content,
    });
    expect(outcome.kind === 'rejected' ? outcome.reasons : []).toContain(
      'The result "Mailer accepted the email" has no signal code can read: no state read, request, file or command.',
    );
  });
});

describe('a documented API call on a host the company only shares', () => {
  // A company whose site is github.com/acme/tool: its key is github.com, the
  // host its site shares. Fails if someone reads "the company's own" by its
  // key again: any documented github.com call would be the company's.
  const base = contextDevSnapshot();
  const snapshot = {
    ...base,
    company: {
      ...base.company,
      key: 'github.com',
      facts: {
        name: [
          {
            id: '00000000-0000-4000-8000-0000000000b1',
            status: 'accepted' as const,
            value: { text: 'Acme' },
          },
        ],
      },
      // Research writes a website's host fact with its path.
      surfaces: [
        {
          kind: 'website' as const,
          key: 'github.com/acme/tool',
          facts: {
            host: [
              {
                id: '00000000-0000-4000-8000-0000000000b3',
                status: 'accepted' as const,
                value: { host: 'github.com', path: '/acme/tool' },
              },
            ],
          },
        },
      ],
    },
  };
  const call = (action: string) =>
    ({
      id: '00000000-0000-4000-8000-0000000000b2',
      value: {
        order: 1,
        kind: 'api_call',
        action,
        surface: 'HTTP API',
        needs_person: false,
      },
    }) as const;

  it('matches a call under the company’s path, and none beside it', () => {
    expect(
      documentedMatches(
        snapshot,
        call('GET https://github.com/acme/tool/releases'),
      ),
    ).toHaveLength(1);
    expect(
      documentedMatches(snapshot, call('GET https://github.com/other/repo')),
    ).toEqual([]);
  });
});
