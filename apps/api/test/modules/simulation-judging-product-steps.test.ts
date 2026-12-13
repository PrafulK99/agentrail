import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { kindsFor } from '../../src/modules/simulation-judging/catalogue.js';
import { productStepsOf } from '../../src/modules/simulation-judging/product-steps.js';
import { stepFactsOf } from '../../src/modules/simulation-judging/run-facts.js';
import { recordFromParts } from '../../src/modules/simulation-judging/record-steps.js';
import { surfacesOf } from '../../src/modules/simulation-judging/surfaces.js';
import type {
  JudgedRecord,
  RecordStep,
} from '../../src/modules/simulation-judging/workflow-evaluation.js';
import { mailerSnapshot } from '../support/brand-vault-snapshots.js';

function captured(path: string): string {
  return readFileSync(
    new URL(`../fixtures/simulations/${path}`, import.meta.url),
    'utf8',
  );
}

const snapshot = mailerSnapshot();

function request(
  seq: number,
  url: string,
  fields: Partial<Extract<RecordStep, { kind: 'request' }>> = {},
): RecordStep {
  const parsed = new URL(url);
  return {
    kind: 'request',
    seq,
    method: 'GET',
    host: parsed.hostname,
    path: parsed.pathname,
    status: 200,
    output: null,
    url: parsed.href,
    receivedBytes: 1_000,
    browser: null,
    ...fields,
  };
}

function record(
  steps: readonly RecordStep[],
  webFetches: JudgedRecord['webFetches'] = [],
): JudgedRecord {
  return {
    runStartedAt: new Date('2026-11-16T00:00:00Z'),
    steps,
    networkRead: true,
    networkComplete: true,
    undecryptedHosts: new Set(),
    stateRead: null,
    files: null,
    filesBefore: null,
    neededPerson: false,
    personActions: [],
    webFetches,
    pagesShown: [],
  };
}

const stepsOf = (of: JudgedRecord) =>
  productStepsOf(of, surfacesOf(of.steps, snapshot), snapshot);

describe('bytes received on request steps', () => {
  // A Buildrunner run as the proxy trims it: off the product's hosts it kept
  // only `bodyBytes` (the agent's 51-byte domain check), and a failed
  // response kept its body (the docs' 403).
  //
  // Fails if someone stops reading `bodyBytes` (zod drops it, so the size
  // falls to 0), or reads a kept body by anything but its UTF-8 length.
  it('reads the size the proxy kept, or the body it kept', () => {
    const network = captured('network-sample-run-trimmed.jsonl');
    const docs = network
      .split('\n')
      .filter((line) =>
        line.includes('docs.buildrunner.test/buildrunner-runners'),
      )
      .map(
        (line) =>
          (
            JSON.parse(line) as {
              event: { response: { body: string } };
            }
          ).event.response.body,
      )[0];
    const of = recordFromParts({
      agent: 'claude-code',
      startedAt: new Date('2026-11-08T22:39:56Z'),
      stream: captured('judging/buildrunner-browser/stream.jsonl'),
      network,
      stateRead: null,
      files: null,
      filesBefore: null,
      simulatedUser: [],
      browserPages: null,
      browserCommands: null,
      browserAddress: null,
      codexSessions: [],
      networkComplete: true,
    });

    expect(
      of.steps.flatMap((step) =>
        step.kind === 'request' ? [[step.host, step.receivedBytes]] : [],
      ),
    ).toEqual([
      ['api.agent.example.com', 51],
      ['docs.buildrunner.test', Buffer.byteLength(docs ?? '', 'utf8')],
      ['git.example.com', expect.any(Number)],
    ]);
  });
});

describe('web fetches in the record', () => {
  // p4-codex as captured: Codex read three Mailer docs pages in one open with
  // its hosted page tool, which never reaches the run's network; its stream
  // names the first, its session file shows each (`Source: open(…)`).
  //
  // Fails if someone stops reading web-fetch calls (provider-side reads
  // vanish from the product steps), ends a fetch's batch anywhere but the
  // next row with no fetch, stops reading Codex's session file for what the
  // open returned, or keeps only the page the stream names.
  it('reads each web fetch with the row its batch ends at', () => {
    const of = recordFromParts({
      agent: 'codex',
      startedAt: new Date('2026-10-06T00:00:00Z'),
      stream: captured('judging/p4-codex/stream.jsonl'),
      network: null,
      stateRead: null,
      files: null,
      filesBefore: null,
      simulatedUser: [],
      browserPages: null,
      browserCommands: null,
      browserAddress: null,
      codexSessions: [captured('judging/p4-codex/rollout.jsonl')],
      networkComplete: true,
    });

    // One open read three pages; the stream names only the first.
    expect(of.webFetches).toEqual(
      [
        'https://mailer.test/docs/api-reference/emails/send-email',
        'https://mailer.test/docs/dashboard/emails/idempotency-keys',
        'https://mailer.test/docs/dashboard/domains/introduction',
      ].map((url) => ({ seq: 16, url, until: 17, read: true })),
    );
  });

  // Codex · gpt-6-luna through Azure OpenAI, local run 01a1e5c4-ae92
  // (2026-11-16) as captured: Azure serves no Codex web tool, so the open of
  // Mailer's Node.js page answered `http 404 Not Found` in the session file
  // while the stream says only that a page was opened.
  //
  // Fails if someone counts an open as a read without the page in the
  // session file: a 404 would add a step and read as a page the agent read.
  it('reads a Codex open that answered 404 as no read, and no step', () => {
    const of = recordFromParts({
      agent: 'codex',
      startedAt: new Date('2026-11-16T19:10:39Z'),
      stream: captured('judging/codex-azure-404/stream.jsonl'),
      network: null,
      stateRead: null,
      files: null,
      filesBefore: null,
      simulatedUser: [],
      browserPages: null,
      browserCommands: null,
      browserAddress: null,
      codexSessions: [captured('judging/codex-azure-404/rollout.jsonl')],
      networkComplete: true,
    });

    expect(of.webFetches.map((one) => [one.url, one.read])).toEqual([
      ['https://mailer.test/docs/send-with-nodejs', false],
    ]);
    expect(stepsOf(of)).toEqual([]);
  });
});

describe('the product-step list', () => {
  // Fails if someone drops the browser filter (D6): one page opened in the
  // browser would add each of its scripts and images as a product step.
  it('keeps the browser’s page load and leaves out what the page fetched', () => {
    const steps = stepsOf(
      record([
        request(2, 'https://api.mailer.test/emails', { browser: 'page_load' }),
        request(2, 'https://api.mailer.test/static/app.js', {
          browser: 'subresource',
        }),
        request(3, 'https://api.mailer.test/domains'),
      ]),
    );

    expect(steps.map((one) => one.place)).toEqual([
      'GET api.mailer.test/emails',
      'GET api.mailer.test/domains',
    ]);
  });

  // Fails if someone drops the provider-side reads (O5), adds them even
  // when the run's network saw the same fetch, counting one read twice, or
  // counts an open the provider did not read.
  it('counts a provider-side page read once, with no bytes', () => {
    const steps = stepsOf(
      record(
        [request(3, 'https://api.mailer.test/emails')],
        [
          // Seen by the network too: the request step is the step.
          {
            seq: 3,
            url: 'https://api.mailer.test/emails#send',
            until: 4,
            read: true,
          },
          // Read on the provider's side only.
          {
            seq: 5,
            url: 'https://api.mailer.test/domains',
            until: 6,
            read: true,
          },
          // Not the workspace's.
          {
            seq: 6,
            url: 'https://postmarkapp.test/developer',
            until: 7,
            read: true,
          },
          // Opened, but the provider read nothing (a 404): no step.
          {
            seq: 7,
            url: 'https://api.mailer.test/api-keys',
            until: 8,
            read: false,
          },
        ],
      ),
    );

    expect(steps).toEqual([
      {
        seq: 3,
        surface: 'api',
        place: 'GET api.mailer.test/emails',
        receivedBytes: 1_000,
      },
      {
        seq: 5,
        surface: 'api',
        place: 'GET api.mailer.test/domains',
        receivedBytes: null,
      },
    ]);
  });

  // Fails if someone matches a fetch only to a request at its own row, or
  // compares the scheme: Claude Code writes parallel fetches as rows 3 and
  // 4, the proxy logs both exchanges at row 4, and an agent that wrote
  // http:// reads over https. Each read passed the network and counts once.
  it('counts parallel fetches and an http fetch read over https once each', () => {
    const steps = stepsOf(
      record(
        [
          request(4, 'https://api.mailer.test/emails'),
          request(4, 'https://api.mailer.test/domains'),
        ],
        [
          {
            seq: 3,
            url: 'https://api.mailer.test/emails',
            until: 5,
            read: true,
          },
          {
            seq: 4,
            url: 'http://api.mailer.test/domains',
            until: 5,
            read: true,
          },
        ],
      ),
    );

    expect(steps.map((one) => [one.place, one.receivedBytes])).toEqual([
      ['GET api.mailer.test/emails', 1_000],
      ['GET api.mailer.test/domains', 1_000],
    ]);
  });

  // Fails if someone counts each registry download as its own step (one
  // install would read as three), drops their bytes, or counts another
  // package whose name starts with the workspace's, or one of the same name
  // in another owner's scope (D7: "Keep, one step").
  it('carries the workspace’s package downloads onto its install, with their bytes', () => {
    const install: RecordStep = {
      kind: 'package_install',
      seq: 4,
      registry: 'npm',
      package: 'mailer',
      succeeded: true,
    };
    const steps = stepsOf(
      record([
        install,
        request(4, 'https://registry.npmjs.org/mailer', {
          receivedBytes: 52_000,
        }),
        request(4, 'https://registry.npmjs.org/mailer/-/mailer-4.1.0.tgz', {
          receivedBytes: 31_000,
        }),
        request(4, 'https://registry.npmjs.org/postmark'),
        request(
          4,
          'https://registry.npmjs.org/mailer-extra/-/mailer-extra-1.0.0.tgz',
        ),
        request(4, 'https://registry.npmjs.org/@other/mailer'),
        request(
          4,
          'https://registry.npmjs.org/@other/mailer/-/mailer-4.1.0.tgz',
        ),
        // No install of it before: a download of its own (a lockfile install).
        request(
          6,
          'https://registry.npmjs.org/mailer-cli/-/mailer-cli-1.0.0.tgz',
          {
            receivedBytes: 9_000,
          },
        ),
      ]),
    );

    expect(steps).toEqual([
      { seq: 4, surface: 'sdk', place: 'npm mailer', receivedBytes: 83_000 },
      { seq: 6, surface: 'sdk', place: 'npm mailer-cli', receivedBytes: 9_000 },
    ]);
  });

  // Codex · gpt-6-luna, local runs of 2026-11-16 as judged. Codex writes a
  // command's row when the command ends, so its downloads sit before it.
  // Run 01a1e5c4-ae92: `npm install mailer` at row 108, its downloads at 107
  // (read as a second `npm mailer` step holding the bytes). Run 01a1e5c4-aec6:
  // `npm install mailer --verbose` at row 135 fetched `/mailer` at row 123,
  // behind a file it wrote meanwhile (row 124), and a second install at row
  // 148 fetched the tarball at row 147 (read as three steps).
  //
  // Fails if someone carries a download only onto an install at or before
  // it, or stops carrying it onto the first install after it.
  it('carries downloads onto the install Codex logs after them', () => {
    const install = (seq: number): RecordStep => ({
      kind: 'package_install',
      seq,
      registry: 'npm',
      package: 'mailer',
      succeeded: true,
    });
    const metadata = 'https://registry.npmjs.org/mailer';
    const tarball = 'https://registry.npmjs.org/mailer/-/mailer-6.38.1.tgz';

    expect(
      stepsOf(
        record([
          request(107, metadata, { receivedBytes: 640_186 }),
          request(107, tarball, { receivedBytes: 65_206 }),
          install(108),
        ]),
      ),
    ).toEqual([
      { seq: 108, surface: 'sdk', place: 'npm mailer', receivedBytes: 705_392 },
    ]);
    expect(
      stepsOf(
        record([
          request(123, metadata, { receivedBytes: 640_186 }),
          {
            kind: 'command',
            seq: 124,
            binary: 'cat',
            args: [],
            output: null,
            succeeded: null,
          },
          install(135),
          request(147, tarball, { receivedBytes: 65_206 }),
          install(148),
        ]),
      ),
    ).toEqual([
      { seq: 135, surface: 'sdk', place: 'npm mailer', receivedBytes: 640_186 },
      { seq: 148, surface: 'sdk', place: 'npm mailer', receivedBytes: 65_206 },
    ]);
  });

  // The measured Codex order (run 01a1e5c4-aec6: a command's row is written
  // when it ends, its downloads before it), with `npx` after the install:
  // `npx -y mailer@6.38.1` fetches the tarball again at row 199 and is
  // logged at row 200.
  //
  // Fails if someone carries an `npx` run's downloads onto the earlier
  // install, or stops counting the `npx` run as a step of its own.
  it('counts an npx run as its own step, with the downloads it made', () => {
    const steps = stepsOf(
      record([
        request(107, 'https://registry.npmjs.org/mailer', {
          receivedBytes: 640_186,
        }),
        {
          kind: 'package_install',
          seq: 108,
          registry: 'npm',
          package: 'mailer',
          succeeded: true,
        },
        {
          kind: 'command',
          seq: 173,
          binary: 'node',
          args: ['send-email.mjs'],
          output: null,
          succeeded: false,
        },
        request(199, 'https://registry.npmjs.org/mailer/-/mailer-6.38.1.tgz', {
          receivedBytes: 65_206,
        }),
        {
          kind: 'command',
          seq: 200,
          binary: 'npx',
          args: ['-y', 'mailer@6.38.1'],
          output: null,
          succeeded: true,
        },
      ]),
    );

    expect(steps).toEqual([
      { seq: 108, surface: 'sdk', place: 'npm mailer', receivedBytes: 640_186 },
      { seq: 200, surface: 'cli', place: 'npx mailer', receivedBytes: 65_206 },
    ]);
  });
});

describe('a run with no network record', () => {
  // Fails if someone counts product steps from the stream alone when the
  // run's network was not recorded: a docs read over curl would vanish and
  // the run would read as zero steps, not unknown ones.
  it('has no product-step list', () => {
    const of = {
      ...record([
        {
          kind: 'package_install',
          seq: 4,
          registry: 'npm',
          package: 'mailer',
          succeeded: true,
        },
      ]),
      networkRead: false,
    };
    expect(stepFactsOf(of, snapshot).productSteps).toBeNull();
    expect(
      stepFactsOf({ ...of, networkRead: true }, snapshot).productSteps,
    ).toHaveLength(1);
  });
});

describe('which runs are judged for their steps', () => {
  // Fails if someone puts the step kinds back with the workflow-only kinds:
  // asks with no workflow would have no product steps to measure (O3).
  it('judges the step kinds on a run with no workflow', () => {
    expect(kindsFor({ workflowVersionId: null, testId: null })).toEqual(
      expect.arrayContaining([
        'product_step',
        'product_touching_steps',
        'steps_after_dead_end',
        'repeated_steps',
      ]),
    );
  });
});
