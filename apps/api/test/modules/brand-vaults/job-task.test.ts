import type {
  AttemptAccess,
  BrandVaultSnapshot,
  JobReport,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { InvariantViolationError } from '../../../src/errors/index.js';
import type { AttemptRow } from '../../../src/modules/brand-vaults/attempts/attempt-repository.js';
import {
  createJobKind,
  jobReportProblem,
  sectionOfExcerpt,
} from '../../../src/modules/brand-vaults/attempts/job-task.js';
import type { readHandedLogin } from '../../../src/modules/brand-vaults/attempts/keys-task.js';
import type { JobSourceRow } from '../../../src/modules/brand-vaults/attempts/job-sources-repository.js';

/**
 * A job attempt's task (explore-attempts LLD §6.2, §6.3) built from fakes of
 * its reads at their contract boundary, and the rules over its report that
 * need the row's surface or the record (§6.5).
 */

const ids = {
  org: '0b8e9a52-6a1d-4c47-9a54-1f8f0c3a2d11',
  workspace: '5f0c7a8e-3b2d-4e19-8c6a-7d4e2b1a9f20',
  version: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
};
const fact = <V>(value: V) => ({
  id: crypto.randomUUID(),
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
const JOB = 'transactional-email/send-an-email';
const snapshot: BrandVaultSnapshot = {
  schemaVersion: 2,
  workspaceId: ids.workspace,
  versionId: ids.version,
  company: {
    key: 'mailer',
    facts: { host: [fact({ host: 'mailer.test' })] },
    surfaces: [
      { kind: 'docs', key: 'mailer.test/docs', facts: {} },
      { kind: 'website', key: 'mailer.test', facts: {} },
    ],
    ...owner,
  },
  products: [
    {
      key: 'transactional-email',
      facts: { name: [fact({ text: 'Transactional email' })] },
      surfaces: [
        {
          kind: 'cli',
          key: 'npm:mailer-cli',
          facts: { binary: [fact({ name: 'mailer' })] },
        },
        {
          kind: 'api',
          key: 'api.mailer.test',
          facts: {
            host: [fact({ host: 'api.mailer.test' })],
            base_url: [
              fact({ url: 'https://api.mailer.test', environment: 'live' }),
            ],
          },
        },
      ],
      ...owner,
      capabilities: [
        {
          key: JOB,
          facts: {
            job: [fact({ text: 'send an email' })],
            needs_first: [fact({ text: 'a sender address' })],
          },
        },
      ],
    },
  ],
  competitors: [],
};

const KEY = 're_live_4f2a9c';
const apiKey: AttemptAccess = {
  environment: { MAILER_API_KEY: KEY },
  secrets: [KEY],
  howSupplied: 'The key is in MAILER_API_KEY.',
  accessAt: '2026-11-20T10:00:00.000Z',
};

const row = {
  id: '3a7f1c2e-8b4d-4f6a-9e0c-1d2b3a4c5e6f',
  org_id: ids.org,
  workspace_id: ids.workspace,
  kind: 'job',
  product_key: 'transactional-email',
  capability_key: JOB,
  surface: 'api',
} as AttemptRow;

const exploreReport = {
  agent: {
    result: 'done',
    sections: [
      {
        name: 'Emails',
        url: 'https://mailer.test/emails',
        line: 'Transactional email',
        purpose: 'the log of every email the account sent',
        canDo: [{ text: 'send an email', control: 'button "Send email"' }],
        needsPlan: false,
        event: { file: 'pages', seq: 7 },
      },
    ],
    tools: [],
    resources: [],
    prompts: [],
    commands: [],
    cli: null,
    notOpened: [],
    forcedFirst: null,
    stoppedReason: null,
    stoppedBy: null,
    notMadeReason: null,
    endedEvent: null,
    leftBehind: [],
  },
};

const kindWith = (input: {
  access?: AttemptAccess;
  words?: { text: string; outcome?: string } | undefined;
  sources?: JobSourceRow[];
  signIn?: Awaited<ReturnType<typeof readHandedLogin>>;
  mail?: boolean;
  record?: BrandVaultSnapshot;
}) =>
  createJobKind({
    company: () => Promise.resolve({ name: 'Mailer', domain: 'mailer.test' }),
    snapshot: () => Promise.resolve(input.record ?? snapshot),
    access: () => Promise.resolve(input.access ?? apiKey),
    words: () =>
      Promise.resolve(
        'words' in input
          ? input.words
          : {
              text: 'send an email',
              outcome: 'the email is accepted and has an id',
            },
      ),
    sources: () => Promise.resolve(input.sources ?? []),
    signIn: () => Promise.resolve(input.signIn),
    mail: input.mail ?? false,
  });

describe("a job attempt's task", () => {
  // Fails if someone writes the key into the prompt, drops the outcome
  // `jobWordsOf` gave, gives an API attempt a browser, or loses the API's
  // address or the docs the job was read from (LLD §6.2, §6.3).
  it('gives the job, its outcome and the API, and keeps the key out of the prompt', async () => {
    const task = await kindWith({
      sources: [
        {
          origin: 'page',
          url: 'https://mailer.test/docs/api-reference/emails/send-email',
          excerpt: null,
          exploreReport: null,
        },
      ],
    }).build(row);
    expect(task.prompt).not.toContain(KEY);
    expect(task.prompt).toContain('<job>send an email</job>');
    expect(task.prompt).toContain(
      '<outcome>the email is accepted and has an id</outcome>',
    );
    expect(task.prompt).toContain(
      '<surface>API: https://api.mailer.test</surface>',
    );
    expect(task.prompt).toContain(
      '<access>The key is in MAILER_API_KEY.</access>',
    );
    expect(task.prompt).toContain(
      '<needs_first>a sender address</needs_first>',
    );
    expect(task.prompt).toContain(
      '<docs>https://mailer.test/docs/api-reference/emails/send-email; docs home: mailer.test/docs</docs>',
    );
    expect(task.prompt).toContain('This attempt is on the API.');
    // Two real JobBoard runs replaced a located path with stopped, and one
    // posted a public gig just to apply to it (parent's ruling, 2026-11-21).
    expect(task.prompt).toContain(
      'do not make anything the job itself does not make just to have something to try it on',
    );
    expect(task.browser).toBe(false);
    expect(task.outcomeFiles).toEqual(['network', 'pages']);
    expect(task.environment).toEqual({ MAILER_API_KEY: KEY });
    expect(task.secrets).toEqual([KEY]);
  });

  // Fails if someone defaults a job's words: an attempt with no words would
  // try a job nobody named (rule: no default for a value that must exist).
  it('refuses a job with no words', async () => {
    await expect(
      kindWith({ words: undefined }).build(row),
    ).rejects.toBeInstanceOf(InvariantViolationError);
  });

  // Fails if someone stops giving the section the explorer saw the job in
  // (LLD D10): the agent would spend turns finding it again.
  it('starts the agent where the explorer saw the job', async () => {
    const task = await kindWith({
      sources: [
        {
          origin: 'attempt',
          url: null,
          excerpt:
            '- A person can send an email, with the "Send email" button.',
          exploreReport,
        },
      ],
    }).build(row);
    expect(task.prompt).toContain(
      '<seen_in>Emails: https://mailer.test/emails</seen_in>',
    );
  });
});

describe('a CLI or MCP job attempt', () => {
  const MCP_KEY = 'mcp_live_7d1e';
  const mcpAccess: AttemptAccess = {
    mcpServers: [
      {
        name: 'mailer',
        url: 'https://mcp.mailer.test/mcp',
        headers: { Authorization: `Bearer ${MCP_KEY}` },
      },
    ],
    secrets: [MCP_KEY],
    howSupplied: 'The MCP server mailer is set up with the key.',
    accessAt: '2026-11-20T10:00:00.000Z',
  };
  const PASSWORD = 'agentrail-pw-91c2';
  // Mailer's login, made through its API: the browser holds no session.
  const savedLogin = {
    state: undefined,
    handed: {
      account: {
        login: 'mailer@agentrail.example',
        browserSignedIn: false,
        password: PASSWORD,
        signInUrl: 'https://mailer.test/login',
      },
      password: PASSWORD,
    },
  };

  // Fails if someone drops the MCP block or its server: the agent would not
  // know which connected server is the product's (LLD §6.9).
  it('connects the MCP server access configures, and names it in the prompt', async () => {
    const task = await kindWith({ access: mcpAccess }).build({
      ...row,
      surface: 'mcp_server',
    });
    expect(task.prompt).toContain('connected to you as "mailer"');
    expect(task.prompt).not.toContain(MCP_KEY);
    expect(task.mcpServers).toEqual(mcpAccess.mcpServers);
    expect(task.browser).toBe(false);
  });

  // Fails if someone writes the saved password into the prompt, or stops
  // handing a CLI the login and the mail tool its sign-in needs (the
  // parent's CLI and MCP follow-up, 2026-11-21).
  it("signs a CLI in with the line's saved login, its password in a variable", async () => {
    const task = await kindWith({
      access: 'none',
      signIn: savedLogin,
      mail: true,
    }).build({ ...row, surface: 'cli' });
    expect(task.prompt).not.toContain(PASSWORD);
    expect(task.prompt).toContain('<login>mailer@agentrail.example</login>');
    expect(task.prompt).toContain(
      '<password>in the environment variable PRODUCT_PASSWORD</password>',
    );
    expect(task.environment).toEqual({ PRODUCT_PASSWORD: PASSWORD });
    expect(task.secrets).toEqual([PASSWORD]);
    expect(task.tools).toEqual(['read_mail', 'report']);
    expect(task.prompt).toContain(
      'This attempt is with the command-line tool.',
    );
  });

  // Fails if someone starts a CLI attempt with nothing to sign in with.
  it('refuses a CLI with neither a key nor a login', async () => {
    await expect(
      kindWith({ access: 'none' }).build({ ...row, surface: 'cli' }),
    ).rejects.toBeInstanceOf(InvariantViolationError);
  });
});

describe('a job attempt on the public website', () => {
  // Fails if someone opens a website job only with access (a public site
  // has none, so its jobs would stay goals forever, as JobBoard's did), or
  // gives it no browser, or checks its pages against the record's hosts
  // alone (www. beside the site's apex would be refused).
  it('opens the site in a browser with nothing given, its whole domain the product’s', async () => {
    const task = await kindWith({ access: 'none' }).build({
      ...row,
      surface: 'website',
    });
    expect(task.browser).toBe(true);
    expect(task.secrets).toEqual([]);
    expect(task.environment).toEqual({});
    expect(task.productHosts).toContain('*.mailer.test');
    expect(task.outcomeFiles).toEqual(['network', 'pages', 'browser_result']);
    expect(task.prompt).toContain(
      "This attempt is on the product's public website",
    );
    expect(task.prompt).toContain('<surface>website: mailer.test</surface>');
  });
});

describe("a product's places on a host it shares", () => {
  const withCompanySurfaces = (
    surfaces: BrandVaultSnapshot['company']['surfaces'],
  ): BrandVaultSnapshot => ({
    ...snapshot,
    company: { ...snapshot.company, surfaces },
  });

  // Fails if someone admits the whole registrable domain of a website
  // under a path, or its host fact's whole host: any github.com page would
  // count as the product's answer.
  it('admits only the path of a website under a path on a shared host', async () => {
    const task = await kindWith({
      access: 'none',
      record: withCompanySurfaces([
        {
          kind: 'website',
          key: 'github.com/acme/tool',
          // Research writes the host fact of a site under a path with it.
          facts: { host: [fact({ host: 'github.com', path: '/acme/tool' })] },
        },
      ]),
    }).build({ ...row, surface: 'website' });
    expect(task.productHosts).toContain('github.com/acme/tool');
    expect(task.productHosts).not.toContain('*.github.com');
    expect(task.productHosts).not.toContain('github.com');
  });

  // Fails if someone keeps a bare host for a non-website surface on a host
  // the company does not own: its CLI's host fact on github.com would admit
  // every github.com page as the product's, beside its scoped website.
  it('scopes a CLI on a shared host to its path, beside the website', async () => {
    const task = await kindWith({
      access: 'none',
      record: withCompanySurfaces([
        { kind: 'website', key: 'github.com/acme/tool', facts: {} },
        {
          kind: 'cli',
          key: 'npm:acme-tool',
          facts: {
            host: [fact({ host: 'github.com', path: '/acme/tool-cli' })],
          },
        },
      ]),
    }).build({ ...row, surface: 'website' });
    expect(task.productHosts).toContain('github.com/acme/tool-cli');
    expect(task.productHosts).not.toContain('github.com');
  });

  // Fails if someone narrows an API's host fact to its base path: the
  // product owns api.mailer.test, and a request outside /v1 (its OAuth
  // token, a v2 route) is still the product's.
  it("keeps an API's whole host when its host fact has a base path", async () => {
    const record: BrandVaultSnapshot = {
      ...snapshot,
      products: snapshot.products.map((product) => ({
        ...product,
        surfaces: product.surfaces.map((surface) =>
          surface.kind === 'api'
            ? {
                ...surface,
                facts: {
                  ...surface.facts,
                  host: [fact({ host: 'api.mailer.test', path: '/v1' })],
                },
              }
            : surface,
        ),
      })),
    };
    const task = await kindWith({ record }).build(row);
    expect(task.productHosts).toContain('api.mailer.test');
    expect(task.productHosts).not.toContain('api.mailer.test/v1');
  });

  // Fails if someone scopes a web app to a path, its record key's or its
  // signed-in page's: its key is often an entry page (/login) and its API
  // sits on a sibling host, so real evidence would be refused (parent's
  // ruling on #850: a web app on the company's own domain keeps it whole).
  it.each([
    ['at the root', 'app.example.com'],
    ['under a path', 'app.example.com/login'],
  ])(
    'admits a web app recorded %s by its whole domain',
    async (_where, key) => {
      const task = await kindWith({
        access: {
          browserState: {
            signedInUrl: 'https://app.example.com/acme/home',
            cookies: [],
            origins: [],
          },
          secrets: [],
          howSupplied: 'The browser is signed in.',
          accessAt: '2026-11-20T10:00:00.000Z',
        } as unknown as AttemptAccess,
        record: withCompanySurfaces([{ kind: 'web_app', key, facts: {} }]),
      }).build({ ...row, surface: 'web_app' });
      expect(task.productHosts).toContain('*.example.com');
      expect(task.productHosts.filter((entry) => entry.includes('/'))).toEqual(
        [],
      );
    },
  );
});

describe('the section a job was seen in', () => {
  // Fails if someone matches by job text alone: "send an email" would match
  // a section listing "send an email to an audience".
  it('needs both the phrase and the control', () => {
    expect(
      sectionOfExcerpt(
        exploreReport,
        '- A person can send an email, with the "Compose" button.',
      ),
    ).toBeUndefined();
  });
});

const emptyReport: JobReport = {
  result: 'located',
  steps: [],
  outcome: null,
  stoppedReason: null,
  stoppedBy: null,
  notMadeReason: null,
  notMadeBecause: null,
  endedEvent: null,
  neededFirst: null,
  leftBehind: [],
  waitUntil: null,
};
const browserStep = {
  action: 'opened the Send email form',
  where: 'mailer.test/emails',
  saw: 'fields From, To, Subject',
  event: { file: 'stream' as const, seq: 18 },
  found: {
    kind: 'browser' as const,
    host: 'mailer.test',
    path: '/emails',
    control: 'button "Send email"',
  },
};
const pages = `${JSON.stringify({ seq: 3, t: '2026-11-20T10:01:00.000Z', url: 'https://mailer.test/emails/' })}\n`;
const network = [
  {
    seq: 41,
    phase: 'agent',
    event: {
      type: 'exchange',
      request: { method: 'POST', url: 'https://api.mailer.test/emails' },
      response: { status: 422 },
    },
  },
  {
    seq: 42,
    phase: 'agent',
    event: {
      type: 'exchange',
      request: { method: 'POST', url: 'https://api.mailer.test/emails' },
      response: { status: 200 },
    },
  },
]
  .map((line) => JSON.stringify(line))
  .join('\n');

const recorded = {
  pages,
  network,
  productHosts: ['mailer.test', 'api.mailer.test'],
};

describe("a job report's own rules", () => {
  // Fails if someone drops the surface pairing: a web-app attempt that
  // found an API request would be kept as the web app's path (LLD §6.5).
  it('refuses a located report whose path is of another surface', () => {
    const report: JobReport = {
      ...emptyReport,
      steps: [
        {
          ...browserStep,
          found: {
            kind: 'request',
            method: 'POST',
            host: 'api.mailer.test',
            path: '/emails',
          },
        },
      ],
    };
    expect(jobReportProblem('web_app', report, recorded)).toMatch(
      /names no path of kind browser/u,
    );
    expect(jobReportProblem('api', report, recorded)).toBeNull();
  });

  // Fails if someone stops checking a browser path against the page log:
  // a path the agent never opened would become a workflow step.
  it('refuses a browser path the browser never opened, and takes one it did', () => {
    const report: JobReport = { ...emptyReport, steps: [browserStep] };
    expect(jobReportProblem('web_app', report, recorded)).toBeNull();
    expect(
      jobReportProblem(
        'web_app',
        {
          ...report,
          steps: [
            {
              ...browserStep,
              found: { ...browserStep.found, path: '/broadcasts' },
            },
          ],
        },
        recorded,
      ),
    ).toMatch(/not a page the browser opened/u);
  });

  // Fails if someone leaves the outcome rule to the API alone: the sandbox
  // would take a done that cites the agent's own stream line, and the API
  // would then end a real result as ours (D7's checkpoint 4 on Agentrail).
  // On a CLI or an MCP server the stream line is the product's answer.
  it.each([
    ['web_app', ['network', 'pages', 'browser_result']],
    ['api', ['network', 'pages']],
    ['cli', undefined],
    ['mcp_server', undefined],
  ] as const)(
    'tells the sandbox which files an outcome on the %s may cite',
    (surface, files) => {
      const kind = kindWith({});
      expect(kind.outcomeFilesOf?.({ ...row, surface })).toEqual(files);
    },
  );

  // Fails if someone drops the host check: a page on another site the
  // browser opened would become the product's path.
  it("refuses a browser path on a host that is not the product's", () => {
    const report: JobReport = {
      ...emptyReport,
      steps: [
        {
          ...browserStep,
          found: { ...browserStep.found, host: 'evil.example' },
        },
      ],
    };
    expect(jobReportProblem('web_app', report, recorded)).toMatch(
      /not one of the product's hosts/u,
    );
  });

  // Fails if someone checks a browser path's host against the exact list
  // while the shared check reads `*.` domain entries: a page on the web
  // app's sibling host would pass in the sandbox and end as ours here.
  it('takes a browser path on a host under a `*.` domain entry, and refuses one beside it', () => {
    const onDomain = {
      ...recorded,
      pages: `${JSON.stringify({ seq: 3, t: '2026-11-20T10:01:00.000Z', url: 'https://billing.mailer.test/plans' })}\n`,
      productHosts: ['*.mailer.test'],
    };
    const report = (host: string): JobReport => ({
      ...emptyReport,
      steps: [
        {
          ...browserStep,
          found: { ...browserStep.found, host, path: '/plans' },
        },
      ],
    });
    expect(
      jobReportProblem('web_app', report('billing.mailer.test'), onDomain),
    ).toBeNull();
    expect(
      jobReportProblem('web_app', report('billing.notmailer.test'), onDomain),
    ).toMatch(/not one of the product's hosts/u);
  });

  // Fails if someone has the job kind's check read the record or access
  // itself: it runs inside the transaction that ends the row, where no
  // network call or extra connection belongs (agentrail/apps/api AGENTS.md).
  it('checks a report from what it is handed, reading nothing', async () => {
    const unread = () =>
      Promise.reject(new Error('read inside the transaction'));
    const kind = createJobKind({
      company: unread,
      snapshot: unread,
      access: unread,
      words: unread,
      sources: unread,
      signIn: unread,
      mail: false,
    });
    await expect(
      kind.checkReport?.(
        { ...row, surface: 'web_app' },
        { ...emptyReport, steps: [browserStep] },
        {} as never,
        { ...recorded, mailUnreadable: false },
      ),
    ).resolves.toBeNull();
  });

  // Fails if someone takes the domain without the Public Suffix List's
  // private section: every app on a shared domain would count as the
  // product. And fails if a web app's own API host (api-dev beside
  // app-dev) is not admitted (parent's decision, 2026-11-21).
  it.each([
    ['https://app-dev.useagentrail.test/home', '*.useagentrail.test'],
    ['https://meta-models.github.io/dashboard', '*.meta-models.github.io'],
    ['https://ajv.js.org/', '*.ajv.js.org'],
  ])('admits the hosts under %s as %s', async (signedInUrl, entry) => {
    const access: AttemptAccess = {
      browserState: {
        signedInUrl,
        cookies: [],
        origins: [],
        savedAt: '2026-11-20T10:00:00.000Z',
      },
      secrets: [],
      howSupplied: 'The browser is already signed in.',
      accessAt: '2026-11-20T10:00:00.000Z',
    };
    const task = await kindWith({ access }).build({
      ...row,
      surface: 'web_app',
    });
    expect(task.productHosts).toContain(entry);
    expect(task.productHosts).not.toContain('*.github.io');
    expect(task.productHosts).not.toContain('*.js.org');
  });
});
