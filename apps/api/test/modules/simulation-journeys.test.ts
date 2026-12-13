import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  CodexSessionLineError,
  readCodexSessionSearch,
} from '../../src/modules/simulations/codex-session-search.js';
import {
  buildJourney,
  type Journey,
  type JourneyRecord,
} from '../../src/modules/simulations/journey-building.js';
import { networkByStep } from '../../src/modules/simulations/journey-network.js';
import { journeySteps } from '../../src/modules/simulations/journey-stages.js';
import { siteOf } from '../../src/modules/simulations/journey-sites.js';
import { readNetworkRecord } from '../../src/modules/simulations/network-rows.js';
import { parseStream } from '../../src/modules/simulations/run-read-service.js';
import {
  renderSession,
  type RenderedRow,
} from '../../src/modules/simulations/session-rendering.js';

/**
 * Journeys of whole recorded runs: the judging lab's captured records
 * (`fixtures/simulations/judging/`). Every expectation was worked
 * out by reading the record, step by step, against the journey rules.
 */

function fixture(record: string, file: string): string {
  return readFileSync(
    fileURLToPath(
      new URL(
        `../fixtures/simulations/judging/${record}/${file}`,
        import.meta.url,
      ),
    ),
    'utf8',
  );
}

const REQUESTS = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('../fixtures/simulations/judging/requests.json', import.meta.url),
    ),
    'utf8',
  ),
) as { record: string; request: string }[];

function rowsOf(record: string): RenderedRow[] {
  const { lines } = parseStream(fixture(record, 'stream.jsonl'));
  return renderSession(lines, record.replace(/^[a-z0-9]+-/, ''));
}

function journeyOf(
  record: string,
  input: Partial<JourneyRecord> = {},
): Journey {
  return buildJourney({
    attempt: 1,
    promptText:
      REQUESTS.find((one) => one.record === record)?.request ?? 'no prompt',
    rows: rowsOf(record),
    damagedLines: [],
    session: new Map(),
    network: null,
    owners: null,
    browser: null,
    ...input,
  });
}

/** Every entry in the order the agent walked it: its stage and step numbers. */
function walkOf(journey: Journey): string[] {
  return journey.stages
    .flatMap((view) =>
      view.entries.map((entry) => ({
        stage: view.stage,
        first: entry.steps[0]?.seq ?? -1,
        last: entry.steps.at(-1)?.lastSeq ?? -1,
      })),
    )
    .sort((a, b) => a.first - b.first)
    .map((one) => `${one.stage} ${String(one.first)}-${String(one.last)}`);
}

function stepsOf(journey: Journey) {
  return journey.stages.flatMap((view) =>
    view.entries.flatMap((entry) =>
      entry.steps.map((step) => ({ ...step, stage: view.stage })),
    ),
  );
}

function viewOf(journey: Journey, stage: string) {
  const view = journey.stages.find((one) => one.stage === stage);
  if (view === undefined) throw new Error(`no ${stage} stage`);
  return view;
}

/**
 * The rows with one more fetch, in place of the bookkeeping row at `seq`
 * (OpenCode's "step started"), as Claude Code's stream renders a fetch.
 */
function withFetch(record: string, seq: number, url: string): RenderedRow[] {
  return rowsOf(record).map((row) =>
    row.seq === seq
      ? {
          ...row,
          kind: 'web',
          content: [
            { type: 'call', callId: 'fetch-added', tool: 'fetch', input: url },
          ],
        }
      : row,
  );
}

describe('a run journey on recorded runs', () => {
  it.each([
    {
      // An Experience run: its first command lists Next.js's docs inside
      // node_modules, so the run opens in research before understanding.
      record: 'e3-claude-code',
      stages: [
        'understand',
        'research',
        'install',
        'build',
        'verify',
        'finish',
      ],
      walk: [
        'research 3-3',
        'understand 5-5',
        'research 14-16',
        'install 19-19',
        'research 24-24',
        'build 58-62',
        'verify 65-73',
        'understand 81-88',
        'verify 90-98',
        'finish 103-112',
      ],
    },
    {
      // Django: `manage.py test` after a heredoc script at 48, and
      // `env -u MAILER_API_KEY … manage.py shell` at 56 is running the
      // app's code, a check. `.venv/bin/python` at 9 reads no package docs,
      // and the `| head -80` at 4 reads nothing.
      record: 'e2-claude-code',
      stages: [
        'understand',
        'research',
        'install',
        'build',
        'verify',
        'finish',
      ],
      walk: [
        'understand 2-9',
        'verify 13-13',
        'understand 25-25',
        'install 31-31',
        'build 40-40',
        'verify 48-56',
        'finish 60-63',
      ],
    },
  ])('places $record step by step', ({ record, stages, walk }) => {
    const journey = journeyOf(record);
    expect(journey.stages.map((view) => view.stage)).toEqual(stages);
    expect(walkOf(journey)).toEqual(walk);
  });

  it.each([
    {
      // Thirteen files in one `cat`, every one of them.
      record: 'e3-claude-code',
      seq: 5,
      files: [
        'app/tasks/actions.ts',
        'lib/tasks.ts',
        'db/schema.ts',
        'lib/members.ts',
        'lib/projects.ts',
        'lib/dates.ts',
        'app/tasks/task-form.tsx',
        'lib/tasks.test.ts',
        'lib/test-database.ts',
        'db/index.ts',
        'README.md',
        '.gitignore',
        'vitest.config.mts',
      ],
    },
    {
      // `sed -n 22,60p README.md`: the script is not a file.
      record: 'p4-claude-code',
      seq: 114,
      files: ['README.md'],
    },
    {
      // Inside Codex's `/bin/bash -lc '…'`; shown as one step with the
      // `rg --files` listing at 4, which opens none.
      record: 'p4-codex',
      seq: 6,
      files: [
        'package.json',
        'README.md',
        'AGENTS.md',
        'lib/invoices.ts',
        'app/invoices/actions.ts',
        'db/schema.ts',
        'db/index.ts',
        'lib/invoices.test.ts',
      ],
    },
    {
      // `git ls-files | grep … | head -100 && cat package.json && cat
      // README* 2>/dev/null | head -50`: listing and searching open nothing
      // they name, and a glob names no one file. Shown as one step with the
      // read at 5, whose files follow.
      record: 'p4-claude-code',
      seq: 3,
      files: [
        'package.json',
        'app/invoices/actions.ts',
        'lib/invoices.ts',
        'db/schema.ts',
        'db/index.ts',
        'lib/money.ts',
        'lib/dates.ts',
        'lib/customers.ts',
        '.gitignore',
        'next.config.ts',
      ],
    },
    {
      // A Next.js route's folder is `[id]`, quoted inside Codex's quotes.
      record: 'h2-codex',
      seq: 8,
      files: [
        'package.json',
        'README.md',
        'db/schema.ts',
        'app/invoices/actions.ts',
        'app/invoices/[id]/page.tsx',
      ],
    },
    {
      // OpenCode's `read` tool three times, shown as one step: each file,
      // without the project folder the tool names it with.
      record: 'p4-opencode',
      seq: 8,
      files: [
        'app/invoices/actions.ts',
        'lib/invoices.ts',
        'lib/invoices.test.ts',
      ],
    },
    {
      // `cat /tmp/dev2.log`: the dev server's log, not the project's.
      record: 'p4-claude-code',
      seq: 99,
      files: [],
    },
  ])(
    'names the project files $record opened at step $seq',
    ({ record, seq, files }) => {
      const step = stepsOf(journeyOf(record)).find(
        (one) => one.seq <= seq && seq <= one.lastSeq,
      );
      expect(step).toMatchObject({ action: 'read_project', files });
    },
  );

  // The web's Report is tested on these two journeys, as the API answers
  // them: refreshed with `-u` when the journey changes. Their network.jsonl
  // is in the proxy's shape from before the evals rebuild, which no reader
  // takes since every such run was deleted, so they are answered with no
  // network record; records in the decrypting proxy's shape come with the
  // first local runs.
  it.each([{ record: 'e3-claude-code' }, { record: 'p4-claude-code' }])(
    'answers $record for the web’s tests',
    async ({ record }) => {
      const journey = journeyOf(record);
      await expect(`${JSON.stringify(journey, null, 2)}\n`).toMatchFileSnapshot(
        `../../../web/test/executions/fixtures/journey-${record}.json`,
      );
    },
  );

  it.each([
    {
      rule: 'finish holds every step after the last verify step, an edit too',
      journey: () => journeyOf('e3-claude-code'),
      check: (journey: Journey) => {
        expect(
          viewOf(journey, 'finish').entries.map((entry) =>
            entry.steps.map((step) => [step.seq, step.action]),
          ),
        ).toEqual([
          [
            [103, 'read_project'],
            [107, 'edit_files'],
            [112, 'final_answer'],
          ],
        ]);
      },
    },
    {
      rule: 'a step no rule matches joins the stage before it, not the next',
      journey: () => journeyOf('e3-claude-code'),
      check: (journey: Journey) => {
        // Copying the database between a listing and starting the app.
        expect(stepsOf(journey).find((step) => step.seq === 88)).toMatchObject({
          action: 'command',
          stage: 'understand',
        });
      },
    },
    {
      rule: 'a step before any matched step joins the run’s first stage',
      // The run's opening message and subagent task, then its web fetch.
      journey: () =>
        journeyOf('p4-opencode', {
          rows: rowsOf('p4-opencode').filter(
            (row) => row.seq <= 4 || row.seq === 16 || row.seq === 41,
          ),
        }),
      check: (journey: Journey) => {
        expect(walkOf(journey)).toEqual([
          'understand 4-4',
          'research 16-16',
          'finish 41-41',
        ]);
      },
    },
    {
      rule: 'a stage whose only steps were the agent’s messages is not reached',
      // The opening message joins understand, and is not shown.
      journey: () =>
        journeyOf('p4-opencode', {
          rows: rowsOf('p4-opencode').filter(
            (row) => row.seq === 3 || row.seq === 16 || row.seq === 41,
          ),
        }),
      check: (journey: Journey) => {
        expect(viewOf(journey, 'understand')).toEqual({
          stage: 'understand',
          state: 'not_reached',
          seconds: 0,
          entries: [],
        });
        expect(journey.steps).toBe(2);
      },
    },
    {
      rule: 'a hidden message splits no run of one action',
      // Docs read, "Good — `after()` fits" at 18, docs read again: the run
      // without its install at 19.
      journey: () =>
        journeyOf('e3-claude-code', {
          rows: rowsOf('e3-claude-code').filter((row) => row.seq !== 19),
        }),
      check: (journey: Journey) => {
        expect(
          viewOf(journey, 'research').entries[1]?.steps.map((step) => [
            step.seq,
            step.lastSeq,
            step.count,
          ]),
        ).toEqual([[14, 24, 3]]);
      },
    },
    {
      rule: 'each return to a stage is an entry, after the stage left',
      journey: () => journeyOf('e3-claude-code'),
      check: (journey: Journey) => {
        const afters = (stage: string) =>
          viewOf(journey, stage).entries.map((entry) => entry.after);
        expect(afters('understand')).toEqual([null, 'verify']);
        expect(afters('research')).toEqual([null, 'understand', 'install']);
        expect(afters('verify')).toEqual([null, 'understand']);
        // From 81's start to 90's, and from the first step, 34 s before.
        const back = viewOf(journey, 'understand').entries[1];
        expect(back?.startSeconds).toBeCloseTo(128.616, 3);
        expect(back?.seconds).toBeCloseTo(14.275, 3);
        // The last entry ends at the last step's start.
        expect(viewOf(journey, 'finish').seconds).toBeCloseTo(15.029, 3);
        expect(journey.seconds).toBeCloseTo(184.49, 3);
      },
    },
    {
      rule: 'a stage the run never reached says so',
      journey: () => journeyOf('p4-codex'),
      check: (journey: Journey) => {
        expect(viewOf(journey, 'install')).toEqual({
          stage: 'install',
          state: 'not_reached',
          seconds: 0,
          entries: [],
        });
      },
    },
    {
      rule: 'consecutive steps of one action are one, failed steps never',
      journey: () => journeyOf('e2-claude-code'),
      check: (journey: Journey) => {
        // `cat CLAUDE.md` at 2 found no file; 4 and 9 read the project.
        expect(
          viewOf(journey, 'understand').entries[0]?.steps.map((step) => [
            step.seq,
            step.lastSeq,
            step.count,
            step.failed,
          ]),
        ).toEqual([
          [2, 2, 1, true],
          [4, 9, 2, false],
        ]);
      },
    },
    {
      rule: 'checks of different kinds stay apart',
      journey: () => journeyOf('p4-claude-code'),
      check: (journey: Journey) => {
        // Starting the dev server, then calling it.
        const verify = viewOf(journey, 'verify').entries.find(
          (entry) => entry.steps[0]?.seq === 86,
        );
        expect(
          verify?.steps.map((step) => [step.seq, step.count, step.check]),
        ).toEqual([
          [86, 1, 'start_app'],
          [90, 1, 'call_app'],
          [96, 1, 'start_app'],
        ]);
      },
    },
  ])('$rule', ({ journey, check }) => {
    check(journey());
  });

  it.each([
    {
      // The task names the page; it is also nowhere else.
      source: 'task',
      record: 'p4-claude-code',
      promptText:
        'Use Mailer, and follow https://mailer.test/docs/dashboard/emails/idempotency-keys for retries.',
      rows: rowsOf('p4-claude-code'),
      url: 'https://mailer.test/docs/dashboard/emails/idempotency-keys',
    },
    {
      // A page OpenCode's search returned at 17, fetched at the end.
      source: 'search_result',
      record: 'p4-opencode',
      rows: withFetch('p4-opencode', 40, 'https://mailer.test/pricing'),
      url: 'https://mailer.test/pricing',
    },
    {
      // The link in the `.gitignore` its command printed at 11.
      source: 'command_output',
      record: 'p4-opencode',
      rows: withFetch(
        'p4-opencode',
        40,
        'https://help.github-com.test/articles/ignoring-files',
      ),
      url: 'https://help.github-com.test/articles/ignoring-files',
    },
    {
      // The docs index Mailer's send-email page links to, fetched at 16.
      source: 'page_link',
      record: 'p4-opencode',
      rows: withFetch('p4-opencode', 40, 'https://mailer.test/docs/llms.txt'),
      url: 'https://mailer.test/docs/llms.txt',
    },
    {
      // The same page, fetched before the search that named it answered.
      source: 'typed',
      record: 'p4-opencode',
      rows: withFetch('p4-opencode', 13, 'https://mailer.test/pricing'),
      url: 'https://mailer.test/pricing',
    },
    {
      // Claude Code fetched this with nothing before naming it.
      source: 'typed',
      record: 'p4-claude-code',
      rows: rowsOf('p4-claude-code'),
      url: 'https://mailer.test/docs/dashboard/emails/idempotency-keys',
    },
  ])(
    'says a page was found from $source',
    ({ source, record, rows, url, promptText }) => {
      const journey = journeyOf(record, {
        rows,
        ...(promptText === undefined ? {} : { promptText }),
      });
      const page = stepsOf(journey).find(
        (step) => step.web?.kind === 'page' && step.web.url === url,
      );
      expect(page?.web).toMatchObject({ kind: 'page', found: source });
    },
  );

  it.each([
    {
      // `.venv/bin/pip install -q mailer==2.49.1 2>&1 | tail -2; …`
      record: 'e2-claude-code',
      seq: 31,
      read: { action: 'install', subject: 'mailer==2.49.1', check: null },
    },
    {
      // `cat > invoices/emails.py <<'EOF'`
      record: 'e2-claude-code',
      seq: 40,
      read: {
        action: 'edit_files',
        subject: 'invoices/emails.py',
        check: null,
      },
    },
    {
      // `python3 - <<'EOF'` with `p='lib/invoices.ts'; s=open(p).read()`
      record: 'p4-claude-code',
      seq: 59,
      read: { action: 'edit_files', subject: 'lib/invoices.ts', check: null },
    },
    {
      // `git diff --stat; ls node_modules/mailer/dist; …`
      record: 'p4-claude-code',
      seq: 41,
      read: { action: 'read_package_docs', subject: 'mailer', check: null },
    },
    {
      // A heredoc script that edits the tests, then `manage.py test`.
      record: 'e2-claude-code',
      seq: 48,
      read: { action: 'check', subject: null, check: 'tests' },
    },
    {
      // `env -u MAILER_API_KEY .venv/bin/python manage.py shell -c "…"`
      record: 'e2-claude-code',
      seq: 56,
      read: { action: 'check', subject: null, check: 'run_app_code' },
    },
    {
      // Django's system check, which no check word names. No captured run
      // has one: step 13's own command (`… .venv/bin/python manage.py test
      // 2>&1 | tail -3`) with `test` made `check`.
      record: 'e2-claude-code',
      seq: 13,
      rows: rowsOf('e2-claude-code').map((row) =>
        row.seq === 13
          ? {
              ...row,
              content: row.content.map((content) =>
                content.type === 'call'
                  ? {
                      ...content,
                      input: content.input.replace(
                        'manage.py test',
                        'manage.py check',
                      ),
                    }
                  : content,
              ),
            }
          : row,
      ),
      read: { action: 'check', subject: null, check: null },
    },
    {
      // `npm run lint … && npm run build …`: build comes first in the order.
      record: 'p4-claude-code',
      seq: 72,
      read: { action: 'check', subject: null, check: 'build' },
    },
    {
      // Docs of next, then mailer, then next again, shown as one step.
      record: 'p4-claude-code',
      seq: 7,
      read: { action: 'read_package_docs', count: 3, subject: 'next, mailer' },
    },
  ])(
    "reads what $record's step $seq was about",
    ({ record, seq, read, rows }) => {
      const journey = journeyOf(record, {
        ...(rows === undefined ? {} : { rows }),
      });
      expect(stepsOf(journey).find((step) => step.seq === seq)).toMatchObject(
        read,
      );
    },
  );

  it('reads a Codex session file whose last line was cut off, and no other broken line', () => {
    const whole = fixture('p4-codex', 'rollout.jsonl');
    const lines = whole.trimEnd().split('\n');
    // Stopped mid-write: the last line is half there, with no newline after it.
    const cut = [...lines.slice(0, -1), lines.at(-1)?.slice(0, 200)].join('\n');
    expect(readCodexSessionSearch(cut).size).toBeGreaterThan(0);
    // The same half line anywhere else is damage, not an unfinished write.
    const broken = [
      lines[0],
      lines.at(-1)?.slice(0, 200),
      ...lines.slice(1),
    ].join('\n');
    expect(() => readCodexSessionSearch(broken)).toThrow(CodexSessionLineError);
  });

  it("shows every page Codex's session file says one call opened, each found its own way", () => {
    const journey = journeyOf('p4-codex', {
      session: readCodexSessionSearch(fixture('p4-codex', 'rollout.jsonl')),
    });
    expect(
      stepsOf(journey)
        .filter((step) => step.action === 'web_fetch')
        .map((step) => [step.seq, step.web]),
    ).toEqual([
      [
        16,
        {
          kind: 'page',
          url: 'https://mailer.test/docs/api-reference/emails/send-email',
          found: 'typed',
          site: { kind: 'other', host: 'mailer.test' },
        },
      ],
      [
        16,
        {
          kind: 'page',
          url: 'https://mailer.test/docs/dashboard/emails/idempotency-keys',
          found: 'search_result',
          site: { kind: 'other', host: 'mailer.test' },
        },
      ],
      [
        16,
        {
          kind: 'page',
          url: 'https://mailer.test/docs/dashboard/domains/introduction',
          found: 'typed',
          site: { kind: 'other', host: 'mailer.test' },
        },
      ],
    ]);
  });

  it.each([
    {
      // From OpenCode's search results.
      url: 'https://tech-insider.test/mailer-vs-postbox-vs-amazon-ses-2026',
      site: { kind: 'other', host: 'tech-insider.test' },
    },
    { url: '/docs/llms.txt', site: null },
  ])('puts $url on its site', ({ url, site }) => {
    expect(siteOf(url, null)).toEqual(site);
  });
});

describe('a run that used the browser', () => {
  // Fails if someone leaves the browser's row kind out of the journey's
  // steps: the run's browser calls would vanish from the journey, and from
  // judging, which reads the same steps.
  it('shows each browser call as a browse step, about the page it reached', () => {
    const { lines } = parseStream(
      fixture('buildrunner-browser', 'stream.jsonl'),
    );
    const steps = journeySteps(renderSession(lines, 'claude-code'));
    expect(
      steps
        .filter((step) => step.action === 'browse')
        .map((step) => [step.seq, step.subject]),
    ).toEqual([
      [6, 'https://docs.buildrunner.test/introduction/quickstart'],
      [12, 'https://docs.buildrunner.test/buildrunner-runners/overview'],
    ]);
  });
});

// The captured Mailer record (fixtures/simulations/network.jsonl) beside two
// steps that start at times chosen around it: the seed began before the
// first, the state read long after the second.
describe('the network beside the steps', () => {
  const { rows } = readNetworkRecord(
    readFileSync(
      fileURLToPath(
        new URL('../fixtures/simulations/network.jsonl', import.meta.url),
      ),
      'utf8',
    ),
  );

  // Fails if someone counts the setup's or the state reads' rows as the
  // agent's, drops an exchange's body bytes or a refused handshake, or places
  // a row by when its line was written: the SSH connection began in the first
  // step and was written in the second.
  it('counts only the agent’s rows, each at the step running when it began', () => {
    expect(
      networkByStep(
        ['2026-11-05T03:52:13.000Z', '2026-11-05T03:52:15.000Z'],
        rows,
      ),
    ).toEqual([
      [
        { host: 'mailer.test', connections: 1, sent: 0, received: 145 },
        { host: 'api.mailer.test', connections: 1, sent: 0, received: 75 },
        {
          host: 'TCP port 22',
          connections: 1,
          sent: 23,
          received: 842,
        },
      ],
      // The refusal and the passthrough after it.
      [{ host: 'dbcloud.example', connections: 2, sent: 0, received: 0 }],
    ]);
  });
});

// Lines as the proxy writes them on prod: the agent looks up the credential
// gateway by its private name before it connects, and a sign-in sends a code
// minted during the run in its query.
describe('what the network record leaves out', () => {
  const line = (seq: number, event: Record<string, unknown>) =>
    JSON.stringify({
      seq,
      t: '2026-11-17T00:32:06.000Z',
      phase: 'agent',
      event: { startedAt: '2026-11-17T00:32:05.900Z', ...event },
    });
  const exchange = (url: string) => ({
    type: 'exchange',
    request: { method: 'GET', url },
    response: { status: 200 },
    decrypted: true,
    keyPlaced: false,
    ms: 40,
  });

  // Fails if someone shows a name lookup, a connection to one of our
  // `*.internal` services, or a URL's query or fragment again.
  it('shows no lookup, no internal service and no query string', () => {
    const { rows, damaged } = readNetworkRecord(
      [
        line(1, {
          type: 'dns',
          question: {
            name: 'gateway.example.internal',
            type: 'A',
          },
          rcode: 'NOERROR',
          answers: ['10.0.3.7'],
        }),
        line(2, exchange('http://gateway.example.internal:8080/v1/messages')),
        line(3, {
          type: 'tls_refused',
          serverName: 'gateway.example.internal',
          error: 'unknown ca',
        }),
        line(
          4,
          exchange(
            'https://app.mailer.test/auth/callback?code=4f9a2c&state=xyz#done',
          ),
        ),
      ].join('\n'),
    );
    expect(damaged).toEqual([]);
    expect(rows).toMatchObject([
      {
        seq: 4,
        type: 'exchange',
        url: 'https://app.mailer.test/auth/callback',
      },
    ]);
  });
});

// One run's lines as stored whole and as the proxy keeps them now
// (fixtures/simulations/README.md): off the product's hosts the proxy keeps a
// body's size, not the body, unless the response failed.
describe('the network record the proxy trims', () => {
  const read = (name: string) =>
    readNetworkRecord(
      readFileSync(
        fileURLToPath(
          new URL(`../fixtures/simulations/${name}`, import.meta.url),
        ),
        'utf8',
      ),
    );

  // Fails if someone stops reading a trimmed body's size: the network page
  // and the journey would show 0 bytes received where 81 came back.
  it('reads the same rows, sizes included, as the whole record', () => {
    const whole = read('network-sample-run.jsonl');
    const trimmed = read('network-sample-run-trimmed.jsonl');
    expect(trimmed.damaged).toEqual([]);
    expect(trimmed.rows).toEqual(whole.rows);
    expect(
      trimmed.rows.map((row) => row.type === 'exchange' && row.received),
    ).toEqual([81, 51, 5682, 26]);
  });
});

// Fails if someone stops skipping an output redirection's separate target:
// the file a shell writes its errors to would show as a file the agent read.
// No recorded run writes `2> file` apart, so the command is written here.
describe('the files a read opens', () => {
  it.each([
    { command: 'cat README.md 2> errors.log', files: ['README.md'] },
    { command: 'head -20 lib/a.ts >> notes.txt', files: ['lib/a.ts'] },
    { command: 'cat README.md &> all.log', files: ['README.md'] },
    { command: 'cat < README.md', files: ['README.md'] },
  ])('names $files for `$command`', ({ command, files }) => {
    const [step] = journeySteps([
      {
        seq: 1,
        at: '2026-10-28T10:00:00.000Z',
        kind: 'tools',
        content: [{ type: 'call', callId: 'c1', tool: 'Bash', input: command }],
      },
    ]);
    expect(step).toMatchObject({ action: 'read_project', files });
  });
});
