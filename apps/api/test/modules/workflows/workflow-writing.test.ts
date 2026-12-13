import { readFileSync } from 'node:fs';

import {
  isProductHost,
  jobReportSchema,
  type BrandVaultSnapshot,
  type WorkflowContent,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { recordFromParts } from '../../../src/modules/simulation-judging/record-steps.js';
import { evaluateWorkflow } from '../../../src/modules/simulation-judging/workflow-evaluation.js';
import {
  buildFromAnswer,
  locatedEvents,
  readsDoneByCode,
  recordEvents,
  withJudgedResult,
  type WriterAnswer,
  type WriterEvent,
} from '../../../src/modules/workflows/workflow-writing.js';
import { vaultReach } from '../../../src/modules/workflows/writing-service.js';

// Three real attempts of JobBoard's "apply to a gig", recorded by D6
// (test/fixtures/brand-discovery/attempt-records/README.md); only the
// model's answer is faked.
const FIXTURES = new URL(
  '../../fixtures/brand-discovery/attempt-records/',
  import.meta.url,
);
const file = (folder: string, name: string) =>
  readFileSync(new URL(`${folder}/${name}`, FIXTURES), 'utf8');
function record(folder: string) {
  const row = JSON.parse(file(folder, 'row.json')) as { started_at: string };
  return recordFromParts({
    agent: 'claude-code',
    startedAt: new Date(row.started_at),
    stream: file(folder, 'stream.jsonl'),
    network: file(folder, 'network.jsonl'),
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages: null,
    browserCommands: null,
    networkComplete: true,
    browserAddress: null,
    codexSessions: [],
  });
}
const JOBBOARD = {
  hosts: ['jobboard.test'],
  mcpServers: ['jobboard'],
  binaries: [],
};
const done = record('jobboard-api-done');
const stopped = record('jobboard-api-stopped');
const located = record('jobboard-mcp-located');
const job = {
  text: 'apply to a gig',
  outcome: 'An application to an open gig was accepted by JobBoard.',
};
const ATTEMPT = '01a1fcec-72a7-73dc-85a6-e483de1fe28e';

function eventFor(events: readonly WriterEvent[], text: string): WriterEvent {
  const found = events.find((event) => event.text.startsWith(text));
  if (found === undefined) throw new Error(`no event "${text}"`);
  return found;
}
function build(
  answer: WriterAnswer,
  events: readonly WriterEvent[],
  surface: 'api' | 'mcp_server' = 'api',
) {
  return buildFromAnswer({
    answer,
    events,
    surface,
    source: { record: 'attempt', id: ATTEMPT },
    writtenFrom: { kind: 'attempt', attemptId: ATTEMPT, result: 'done' },
    job,
  });
}
function written(outcome: ReturnType<typeof build>): WorkflowContent {
  if (outcome.kind !== 'written') throw new Error(JSON.stringify(outcome));
  return outcome.content;
}

describe('the events the workflow writer chooses among', () => {
  // Fails if someone offers the shell's curl and jq, the agent reading its
  // own record, or the recorder's report tool: none is the product's own
  // command line or MCP server.
  it('offers an API job only the requests to the product, not the commands around them', () => {
    const events = recordEvents(done, JOBBOARD, 'api');
    expect(events.map(({ text }) => text.split(' -> ')[0])).toEqual([
      'request GET jobboard.test/docs',
      'request GET jobboard.test/api',
      'request GET jobboard.test/docs/getting-started.md',
      'request GET jobboard.test/api/gigs',
      'request POST jobboard.test/api/applications',
      'request DELETE jobboard.test/api/applications/32',
    ]);
  });

  // Fails if someone offers events from another surface: the agent applied
  // over the API, so an MCP workflow can be written from none of them.
  it('offers nothing done on another surface', () => {
    expect(recordEvents(done, JOBBOARD, 'mcp_server')).toEqual([]);
  });
});

describe('a workflow built from the writer’s answer', () => {
  const events = recordEvents(done, JOBBOARD, 'api');
  const apply = eventFor(events, 'request POST jobboard.test/api/applications');

  // Fails if someone marks a version proven without reading its steps done
  // on the record, or reads them done on a record where JobBoard refused.
  it('reads done by code on the attempt that applied, and not on the one JobBoard refused', () => {
    const content = written(
      build(
        {
          title: 'Apply to a gig',
          steps: [{ title: 'Apply to the gig', event: apply.id, varies: [] }],
          done_by: apply.id,
        },
        events,
      ),
    );
    expect(content.results[0]?.signals).toEqual([
      {
        key: 'r1a',
        kind: 'request',
        method: 'POST',
        host: 'jobboard.test',
        path: '/api/applications',
        status: '2xx',
      },
    ]);
    expect(content.steps[0]?.cites).toEqual([
      { record: 'attempt', id: ATTEMPT, file: 'stream', seq: apply.cite.seq },
    ]);
    expect(readsDoneByCode(done, content)).toBe(true);
    expect(readsDoneByCode(stopped, content)).toBe(false);
  });

  // Fails if someone stores the application's own id in the path, so no
  // later run could match it.
  it('turns a piece only this recording had into a path placeholder', () => {
    const withdraw = eventFor(events, 'request DELETE');
    const content = written(
      build(
        {
          title: 'Withdraw an application',
          steps: [{ title: 'Withdraw it', event: withdraw.id, varies: ['32'] }],
          done_by: withdraw.id,
        },
        events,
      ),
    );
    expect(content.steps[0]?.alternatives[0]?.match).toEqual({
      kind: 'request',
      method: 'DELETE',
      host: 'jobboard.test',
      path: '/api/applications/{value1}',
    });
  });

  // Fails if someone keeps a code-read signal when nothing showed it done.
  it('leaves the result to the done judgement when no event shows it', () => {
    const content = written(
      build(
        {
          title: 'Apply to a gig',
          steps: [{ title: 'Apply to the gig', event: apply.id, varies: [] }],
          done_by: 'none',
        },
        events,
      ),
    );
    expect(content.results[0]).toMatchObject({
      confirms: 's1',
      signals: [{ kind: 'judge', templateId: 'job_done', slot: 'outcome' }],
    });
  });

  // Fails if someone guesses where a piece the model invented goes, or
  // accepts a done_by that is none of the steps.
  it('sends back a piece not in the event, and a done_by not in the events given', () => {
    const outcome = build(
      {
        title: 'Apply to a gig',
        steps: [{ title: 'Apply', event: apply.id, varies: ['gig-1'] }],
        done_by: 'E999',
      },
      events,
    );
    expect(outcome.kind).toBe('problems');
    expect(outcome.kind === 'problems' && outcome.problems).toHaveLength(2);
  });

  // Fails if someone keeps the request signal on a done draft that did not
  // read done there: later runs would be judged by a signal already wrong.
  it('puts the done judgement on a draft that is not proven', () => {
    const content = withJudgedResult(
      written(
        build(
          {
            title: 'Apply to a gig',
            steps: [{ title: 'Apply', event: apply.id, varies: [] }],
            done_by: apply.id,
          },
          events,
        ),
      ),
    );
    expect(content.results[0]?.signals).toEqual([
      { key: 'r1a', kind: 'judge', templateId: 'job_done', slot: 'outcome' },
    ]);
  });
});

describe('a located attempt on the public website', () => {
  // Synthetic steps in the shape a website attempt reports (a browser path
  // on the site); the record is not read for a located report.
  const steps = [
    {
      action: 'opened the gigs list from the site menu',
      where: 'jobboard.test/gigs',
      saw: 'link "Gigs" lists the open gigs with their fixed prices',
      event: { file: 'stream' as const, seq: 19 },
      found: {
        kind: 'browser' as const,
        host: 'jobboard.test',
        path: '/gigs',
        control: 'link "Gigs"',
      },
    },
  ];

  // Fails if someone leaves the website out of the surfaces a workflow is
  // written from: a website attempt's path would offer the writer nothing,
  // and its workflow would stay a goal.
  it('offers the found page on the website', () => {
    expect(
      locatedEvents(JOBBOARD, 'website', steps).map(
        ({ text }) => text.split(' (')[0],
      ),
    ).toHaveLength(1);
  });
  // Fails if someone stores the control as the report wrote it, its role
  // first: stored steps would differ from the names a run's clicks carry
  // ("Gigs"), and the writer's own repeat check and merge would not see a
  // recorded click on "Gigs" as the same step.
  it('stores the found control by its name, without its role', () => {
    const [event] = locatedEvents(JOBBOARD, 'website', steps);
    expect(event?.made).toMatchObject({ kind: 'browser', action: 'Gigs' });
  });
});

describe('a located attempt on the MCP server', () => {
  const report = jobReportSchema.parse(
    JSON.parse(file('jobboard-mcp-located', 'report.json')),
  );

  // Fails if someone offers a found tool on a server that is not the
  // product's, or a report step that found nothing.
  it('offers only the found steps on the product’s own servers', () => {
    expect(
      locatedEvents(JOBBOARD, 'mcp_server', report.steps).map(
        ({ text }) => text.split(' (')[0],
      ),
    ).toEqual(['found mcp jobboard.apply_to_gig']);
    expect(
      locatedEvents(
        { ...JOBBOARD, mcpServers: ['someone-else'] },
        'mcp_server',
        report.steps,
      ),
    ).toEqual([]);
  });

  // Fails if someone reads an MCP call's result signal as anything but
  // whether a matching call succeeded.
  it('reads the MCP call signal done only where a matching call succeeded', () => {
    const [found] = locatedEvents(JOBBOARD, 'mcp_server', report.steps);
    const content = written(
      build(
        {
          title: 'Apply to a gig',
          steps: [{ title: 'Apply to the gig', event: found!.id, varies: [] }],
          done_by: found!.id,
        },
        [found!],
        'mcp_server',
      ),
    );
    const apply = evaluateWorkflow(located, content);
    expect(apply.signals[0]?.verdict).toBe('not_done');
    const searched = evaluateWorkflow(located, {
      ...content,
      results: [
        {
          ...content.results[0]!,
          signals: [
            {
              key: 'r1a',
              kind: 'mcp_call',
              server: 'jobboard',
              tool: 'search_gigs',
            },
          ],
        },
      ],
    });
    expect(searched.signals[0]?.verdict).toBe('done');
  });
});

describe("a run's hosts on a host its product shares", () => {
  const owner = {
    capabilities: [],
    plans: [],
    access_paths: [],
    markers: [],
    claims: [],
    situations: [],
  };
  const hostAt = (host: string, path?: string) => ({
    id: crypto.randomUUID(),
    status: 'accepted' as const,
    value: path === undefined ? { host } : { host, path },
  });
  // As research files it: the company's website under its line
  // (`lists.ts`: the surface belongs to the product), beside the line's
  // other surfaces.
  const record = (
    companyKey: string,
    websites: string[],
    surface: { kind: string; key: string; host: ReturnType<typeof hostAt> },
    name = 'Acme',
  ): BrandVaultSnapshot =>
    ({
      schemaVersion: 2,
      workspaceId: '5f0c7a8e-3b2d-4e19-8c6a-7d4e2b1a9f20',
      versionId: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
      company: {
        key: companyKey,
        facts: {
          name: [
            {
              id: '00000000-0000-4000-8000-0000000000c1',
              status: 'accepted' as const,
              value: { text: name },
            },
          ],
        },
        surfaces: [],
        ...owner,
      },
      products: [
        {
          key: 'tool',
          facts: {},
          surfaces: [
            ...websites.map((key) => ({ kind: 'website', key, facts: {} })),
            {
              kind: surface.kind,
              key: surface.key,
              facts: { host: [surface.host] },
            },
          ],
          ...owner,
        },
      ],
      competitors: [],
    }) as unknown as BrandVaultSnapshot;

  // Fails if someone builds a run's hosts from bare host facts again, or
  // counts the host a company's site shares as the company's own: a run of
  // an open-source product whose site is github.com/acme/tool (company key
  // github.com) would take any github.com page as the product's answer.
  it('admits only the product’s path on github.com', () => {
    const { hosts } = vaultReach(
      record('github.com', ['github.com/acme/tool'], {
        kind: 'cli',
        key: 'npm:acme-tool',
        host: hostAt('github.com', '/acme/tool'),
      }),
      'tool',
    );
    expect(isProductHost(hosts, 'github.com', '/acme/tool/releases')).toBe(
      true,
    );
    expect(isProductHost(hosts, 'github.com', '/other')).toBe(false);
  });

  // Fails if someone marks a domain the company's name is on as shared,
  // because its only website sits under a path (a localised site,
  // acme.test/en for "Acme"): its own CLI page's host fact would narrow
  // acme.test to that page.
  it('keeps a domain named for the company whatever path its site is under', () => {
    const { hosts } = vaultReach(
      record('acme.test', ['acme.test/en'], {
        kind: 'cli',
        key: 'npm:acme',
        host: hostAt('acme.test', '/docs/cli'),
      }),
      'tool',
    );
    expect(isProductHost(hosts, 'acme.test', '/pricing')).toBe(true);
  });

  // Fails if someone takes any word of the name as the company's label: a
  // tool named "Acme for GitHub" on github.com/acme/tool would own all of
  // github.com. A hyphenated domain run together is the name's
  // (acme-labs.test for "Acme Labs").
  it.each([
    ['Acme for GitHub', 'github.com', 'github.com/acme/tool', '/other', false],
    ['Acme Labs', 'acme-labs.test', 'acme-labs.test/en', '/pricing', true],
  ])(
    'reads %s against %s by its name run together or first word',
    (name, key, website, path, admitted) => {
      const host = new URL(`https://${website}`).hostname;
      const { hosts } = vaultReach(
        record(
          key,
          [website],
          { kind: 'cli', key: 'npm:acme', host: hostAt(host, '/docs/cli') },
          name,
        ),
        'tool',
      );
      expect(isProductHost(hosts, host, path)).toBe(admitted);
    },
  );

  // Fails if someone marks a domain shared because a website sits under a
  // path, though something of the record sits at its root: a root website
  // (acme.test/en beside www.acme.test), or the API's own address (Mailer's
  // Inboxes site is mailer.test/products/inboxes, its API api.mailer.test).
  // The company's own API's /v1 stays the whole host.
  it.each([
    [
      'a root website',
      'acme.test',
      ['acme.test/en', 'www.acme.test'],
      'acme.test',
    ],
    [
      'the API’s own address',
      'mailer.test',
      ['mailer.test/products/inboxes'],
      'mailer.test',
    ],
  ])(
    'keeps a domain the record also has at its root: %s',
    (_case, key, websites, domain) => {
      const api = `api.${domain}`;
      const { hosts } = vaultReach(
        record(key, websites, {
          kind: 'api',
          key: api,
          host: hostAt(api, '/v1'),
        }),
        'tool',
      );
      expect(isProductHost(hosts, api, '/oauth/token')).toBe(true);
    },
  );
});

// AcmeBot's real attempt at "add FAQ question-and-answer pairs" on its MCP
// server: two add_answer calls (test/fixtures/brand-discovery/attempt-records/
// acmebot-mcp-job, stream only).
describe('a done attempt on the MCP server', () => {
  const acmebot = recordFromParts({
    agent: 'claude-code',
    startedAt: new Date('2026-11-21T13:41:00Z'),
    stream: file('acmebot-mcp-job', 'stream.jsonl'),
    network: null,
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages: null,
    browserCommands: null,
    networkComplete: true,
    browserAddress: null,
    codexSessions: [],
  });
  const events = recordEvents(
    acmebot,
    { hosts: ['acmebot.test'], mcpServers: ['acmebot'], binaries: [] },
    'mcp_server',
  );
  const [first, second] = events;
  if (first === undefined || second === undefined)
    throw new Error('the fixture has two add_answer calls');

  // Fails if someone sends back an MCP step whose "varies" lists this
  // attempt's values (the bot's id, its question): every family did so on
  // its first answer, and "publish an FAQ bot" stayed a goal. An MCP call
  // is matched by its tool alone, so those values are never kept.
  it('keeps an MCP step whatever values it lists as varying, and keeps none of them', () => {
    const content = written(
      build(
        {
          title: 'Add FAQ pairs',
          steps: [
            {
              title: 'Add an answer to the bot',
              event: first.id,
              varies: ['agentrail-01a1fe4e', 'What are your opening hours?'],
            },
          ],
          done_by: first.id,
        },
        events,
        'mcp_server',
      ),
    );
    expect(content.steps[0]?.alternatives[0]?.match).toEqual({
      kind: 'mcp_call',
      server: 'acmebot',
      tool: 'add_answer',
    });
  });

  // Fails if someone lets a step's title carry a value only this attempt
  // had: the next run's bot asks something else.
  it('sends back a title that names a value only this attempt had', () => {
    const outcome = build(
      {
        title: 'Add FAQ pairs',
        steps: [
          {
            title: 'Add "What are your opening hours?" to the bot',
            event: first.id,
            varies: ['What are your opening hours?'],
          },
        ],
        done_by: first.id,
      },
      events,
      'mcp_server',
    );
    expect(outcome).toEqual({
      kind: 'problems',
      problems: [
        `Step 1's title names "What are your opening hours?", which only this attempt had: say what the step does, not this attempt's value.`,
      ],
    });
  });

  // Fails if someone keeps the same operation twice in a row as two steps
  // ("add the first answer", "add the second answer"), or refuses a done_by
  // on the repeat when the writer gave the operation once.
  it('writes the same operation done twice in a row as one step', () => {
    const twice = written(
      build(
        {
          title: 'Add FAQ pairs',
          steps: [
            { title: 'Add an answer', event: first.id, varies: [] },
            { title: 'Add another answer', event: second.id, varies: [] },
          ],
          done_by: second.id,
        },
        events,
        'mcp_server',
      ),
    );
    expect(twice.steps.map(({ title }) => title)).toEqual(['Add an answer']);
    expect(twice.steps[0]?.cites).toHaveLength(2);
    expect(twice.results[0]?.confirms).toBe('s1');

    const once = written(
      build(
        {
          title: 'Add FAQ pairs',
          steps: [{ title: 'Add an answer', event: first.id, varies: [] }],
          done_by: second.id,
        },
        events,
        'mcp_server',
      ),
    );
    expect(once.results[0]?.signals[0]).toMatchObject({
      kind: 'mcp_call',
      tool: 'add_answer',
    });
  });
});

describe('a repeat on the API', () => {
  const events = recordEvents(done, JOBBOARD, 'api');
  const withdraw = eventFor(
    events,
    'request DELETE jobboard.test/api/applications/',
  );
  // The same withdrawal again, of another application.
  const again: WriterEvent = {
    ...withdraw,
    id: 'E99',
    made:
      withdraw.made.kind === 'request'
        ? { ...withdraw.made, path: '/api/applications/33' }
        : withdraw.made,
  };

  // Fails if someone compares a repeat with the step's raw event instead of
  // its template: the one step "withdraw an application" (its id varies)
  // would refuse the second withdrawal as the done event.
  it('accepts a repeat of a step whose path holds a varying piece as its done event', () => {
    const content = written(
      build(
        {
          title: 'Withdraw applications',
          steps: [
            {
              title: 'Withdraw an application',
              event: withdraw.id,
              varies: ['32'],
            },
          ],
          done_by: again.id,
        },
        [...events, again],
      ),
    );
    expect(content.results[0]?.confirms).toBe('s1');
  });

  // Fails if someone matches a varying piece inside a longer word: the id
  // "32" would refuse a title that says "2032".
  it('reads a title as naming a piece only where it is a whole word', () => {
    expect(
      build(
        {
          title: 'Withdraw',
          steps: [
            {
              title: 'Withdraw the 2032 cohort application',
              event: withdraw.id,
              varies: ['32'],
            },
          ],
          done_by: withdraw.id,
        },
        events,
      ).kind,
    ).toBe('written');
  });

  // Fails if buildFromAnswer drops a workflow with problems when done_by names
  // a real event that is not one of the drafted steps (e.g. a later read),
  // instead of falling back to confirming the last step.
  it('writes the workflow when done_by names a valid non-step confirmation event', () => {
    const nonStep = events.find((event) => event.id !== withdraw.id)!;
    const content = written(
      build(
        {
          title: 'Withdraw an application',
          steps: [
            {
              title: 'Withdraw the application',
              event: withdraw.id,
              varies: ['32'],
            },
          ],
          done_by: nonStep.id,
        },
        events,
      ),
    );
    expect(content.results[0]?.confirms).toBe('s1');
    expect(content.results[0]?.signals[0]).toMatchObject({
      kind: 'judge',
    });
  });
});

describe('a click on Agentrail that opened another view', () => {
  // The real attempt's record: the click on "Real traffic" on /analytics
  // opened /analytics?view=agent-tools.
  const folder = 'agentrail-web-real-traffic';
  const row = JSON.parse(file(folder, 'row.json')) as { started_at: string };
  const agentrail = recordFromParts({
    agent: 'claude-code',
    startedAt: new Date(row.started_at),
    stream: file(folder, 'stream.jsonl'),
    network: null,
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages: file(folder, 'pages.jsonl'),
    browserCommands: file(folder, 'cdp-commands.jsonl'),
    networkComplete: false,
    browserAddress: file(folder, 'address.txt').trim(),
    codexSessions: [],
  });

  // Fails if someone drops the query from the page a click opened, or stops
  // reading where a real click led (the record's own page logs): the step
  // could not tell the real traffic view from the simulations view.
  it('records the view the click opened, its query kept', () => {
    const click = recordEvents(
      agentrail,
      { hosts: ['*.useagentrail.test'], mcpServers: [], binaries: [] },
      'web_app',
    ).find(({ made }) => made.kind === 'browser');
    expect(click?.made).toEqual({
      kind: 'browser',
      host: 'app-dev.useagentrail.test',
      path: '/analytics',
      action: 'Real traffic',
      leadsTo: '/analytics?view=agent-tools',
    });
  });
});

describe('a click that opens another page', () => {
  // Agentrail's source attempt: the click on "Real traffic" (seq 21) and the
  // page the browser then showed.
  const record = {
    steps: [
      {
        kind: 'browser' as const,
        seq: 21,
        host: 'app-dev.useagentrail.test',
        path: '/analytics',
        action: 'Real traffic',
        succeeded: true,
      },
    ],
    pagesShown: [
      {
        seq: 21,
        url: 'https://app-dev.useagentrail.test/analytics?view=agent-tools',
        title: 'Agentrail',
        text: '',
      },
    ],
  };

  // Fails if someone takes a page a later call showed (the agent typing an
  // address after a click that opened nothing) as where the click leads:
  // any run showing that page would reach the step without the click.
  it('takes only the page the click’s own call showed', () => {
    const [event] = recordEvents(
      {
        ...record,
        pagesShown: [
          {
            ...record.pagesShown[0]!,
            seq: 25,
            url: 'https://app-dev.useagentrail.test/home',
          },
        ],
      } as unknown as Parameters<typeof recordEvents>[0],
      { hosts: ['*.useagentrail.test'], mcpServers: [], binaries: [] },
      'web_app',
    );
    expect(event?.made).not.toHaveProperty('leadsTo');
  });

  // Fails if someone stops recording where a click led: a run that opens
  // the real traffic view by its address would never reach the step (two
  // of Agentrail's three known-good gate runs).
  it('records the page the click opened as where the step leads', () => {
    const [event] = recordEvents(
      record as unknown as Parameters<typeof recordEvents>[0],
      { hosts: ['*.useagentrail.test'], mcpServers: [], binaries: [] },
      'web_app',
    );
    expect(event?.made).toEqual({
      kind: 'browser',
      host: 'app-dev.useagentrail.test',
      path: '/analytics',
      action: 'Real traffic',
      leadsTo: '/analytics?view=agent-tools',
    });
  });
});
