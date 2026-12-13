import type { GettingInReport } from '@agentrail/contracts';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import type {
  GettingInCredential,
  GettingInRow,
  GettingInSurface,
} from '../../../src/modules/brand-vaults/attempts/getting-in-repository.js';
import {
  choose,
  siteLoginOf,
  stopRestsOnlyOnErrors,
  targetsOf,
  windowStartOf,
  type GettingInTarget,
} from '../../../src/modules/brand-vaults/attempts/getting-in-task.js';

// Mailer: workspace address agentrail-dev+…@agentmail.to; its web app was
// made at website entry by getting in, keyed by the host it signed in at.
const ADDRESS = 'agentrail-dev+0195b2aa01@agentmail.to';
const NOW = new Date('2026-11-20T12:00:00Z');
const MAILER_APP: GettingInSurface = {
  id: '0195b2aa-0000-7000-8000-000000000001',
  kind: 'web_app',
  key: 'mailer.test',
  productKey: null,
  name: null,
};
const MAILER: GettingInTarget = { kind: 'web_app', surface: MAILER_APP };

function report(overrides: Partial<GettingInReport>): GettingInReport {
  return {
    result: 'stopped',
    mode: null,
    stoppedReason: null,
    notMadeReason: null,
    stoppedBy: null,
    signedIn: null,
    signUpUrl: null,
    signInUrl: null,
    method: null,
    steps: [],
    leftBehind: [],
    waitUntil: null,
    ...overrides,
  };
}

function ended(
  id: string,
  at: string,
  agent: Partial<GettingInReport>,
  surface = 'web_app',
): GettingInRow {
  const full = report(agent);
  return {
    id,
    productKey: null,
    surface,
    startedAt: new Date(new Date(at).getTime() - 5 * 60_000),
    endedAt: new Date(at),
    result: full.result,
    failureCause: null,
    report: { agent: full },
  };
}

function login(
  madeBy: 'us' | 'person',
  loginOf = ADDRESS,
): GettingInCredential {
  return {
    surfaceEntityId: MAILER_APP.id,
    kind: 'login',
    login: loginOf,
    signInUrl: 'https://mailer.test/login',
    madeInAttemptId: madeBy === 'us' ? 'attempt-1' : null,
    hasBrowserState: true,
  };
}

describe('choose: the ladder', () => {
  // Fails if someone gives a customer's login the mail tools: its reset mail
  // would go to them, and recovery would change their password.
  it('signs in with a person’s login with no recovery and no mail', () => {
    const choice = choose({
      target: MAILER,
      credentials: [login('person', 'ops@mailer.test')],
      rows: [],
      address: ADDRESS,
      canSignUp: true,
      refused: false,
      now: NOW,
    });
    expect(choice).toMatchObject({
      kind: 'sign_in',
      recovery: false,
      tools: ['report'],
    });
  });

  // Fails if someone withholds read_mail when a person created the login with
  // an address under our AgentMail inbox inventory (base inbox or subaddress):
  // emailed sign-in codes (e.g. Clerk Device Trust) would be unreadable, while
  // recovery must still stay off so we never reset their password.
  it.each([
    ADDRESS,
    'agentrail-dev@agentmail.to',
    'agentrail-dev+lumora@agentmail.to',
  ])(
    'gives read_mail without recovery when a person saves a login under our inbox inventory (%s)',
    (savedLogin) => {
      const choice = choose({
        target: MAILER,
        credentials: [login('person', savedLogin)],
        rows: [],
        address: ADDRESS,
        canSignUp: true,
        refused: false,
        now: NOW,
      });
      expect(choice).toMatchObject({
        kind: 'sign_in',
        recovery: false,
        mailAddress: savedLogin,
        tools: ['report', 'read_mail'],
      });
    },
  );

  // Fails if someone allows recovery on a login we made whose login is not
  // this workspace's address (the reset mail would not reach us).
  it('recovers only our login on the workspace’s own address', () => {
    expect(
      choose({
        target: MAILER,
        credentials: [login('us')],
        rows: [],
        address: ADDRESS,
        canSignUp: true,
        refused: false,
        now: NOW,
      }),
    ).toMatchObject({ kind: 'sign_in', recovery: true });
    expect(
      choose({
        target: MAILER,
        credentials: [login('us', 'someone@else.test')],
        rows: [],
        address: ADDRESS,
        canSignUp: true,
        refused: false,
        now: NOW,
      }),
    ).toMatchObject({ kind: 'sign_in', recovery: false, tools: ['report'] });
  });

  // Fails if someone starts a sign-in before the product's own "try again
  // at": the next try would be refused again, or lock the account.
  it('waits while the product’s waitUntil is in the future', () => {
    const rows = [
      ended('a1', '2026-11-20T11:30:00Z', {
        stoppedReason: 'rate_limited',
        stoppedBy: 'Too many attempts, try again in an hour.',
        waitUntil: '2026-11-20T12:30:00Z',
      }),
    ];
    expect(
      choose({
        target: MAILER,
        credentials: [login('us')],
        rows,
        address: ADDRESS,
        canSignUp: true,
        refused: false,
        now: NOW,
      }),
    ).toEqual({ kind: 'waiting', until: '2026-11-20T12:30:00Z' });
    expect(
      choose({
        target: MAILER,
        credentials: [login('us')],
        rows,
        address: ADDRESS,
        canSignUp: true,
        refused: false,
        now: new Date('2026-11-20T12:31:00Z'),
      }).kind,
    ).toBe('sign_in');
  });

  // Patchy: after the waitlist refusal the Admin presses "I've sent the
  // invite"; the sign-up agent must read the invitation, not look for the
  // form again. A discovery run after the same refusal tries the website.
  // Fails if someone reads "invitation sent" from the refusal alone, or
  // drops the late-confirmation rule after mail_not_arrived (D2, D8 rule 6).
  it.each([
    [
      'invite_sent after a waitlist',
      'invite_or_waitlist',
      'invite_sent',
      false,
      true,
    ],
    [
      'discovery after a waitlist',
      'invite_or_waitlist',
      'discovery',
      false,
      false,
    ],
    ['discovery after no mail', 'mail_not_arrived', 'discovery', true, false],
  ] as const)(
    '%s',
    (_case, stoppedReason, reason, mailWaiting, invitationSent) => {
      const rows = [
        ended('a1', '2026-11-20T10:00:00Z', {
          stoppedReason,
          stoppedBy: 'Join the beta waitlist',
        }),
      ];
      expect(
        choose({
          target: MAILER,
          credentials: [],
          rows,
          address: ADDRESS,
          canSignUp: true,
          refused: false,
          now: NOW,
          reason,
        }),
      ).toMatchObject({ kind: 'sign_up', mailWaiting, invitationSent });
    },
  );

  // 2026-11-30: the weekly refresh signed up wherever no login was found.
  // Fails if someone lets a getting in that may not make an account sign up,
  // or stops it signing in with the login we hold.
  it('never signs up when it may not make an account, and still signs in', () => {
    const base = {
      target: MAILER,
      rows: [],
      address: ADDRESS,
      now: NOW,
      reason: 'discovery' as const,
      canSignUp: false,
      refused: false,
    };
    expect(choose({ ...base, credentials: [] })).toEqual({ kind: 'skipped' });
    expect(choose({ ...base, credentials: [login('us')] }).kind).toBe(
      'sign_in',
    );
  });

  // shopco.test: three sso_only stops in a row, each a paid run. Fails if someone
  // retries a refused target on its own, or stops "I've sent the invite"
  // from trying it.
  it('tries a refused target again only for an invitation', () => {
    const base = {
      target: MAILER,
      credentials: [],
      rows: [],
      address: ADDRESS,
      now: NOW,
      canSignUp: true,
      refused: true,
    };
    expect(choose({ ...base, reason: 'discovery' })).toEqual({
      kind: 'skipped',
    });
    expect(choose({ ...base, reason: 'invite_sent' }).kind).toBe('sign_up');
  });
});

describe('targetsOf', () => {
  // Grapecrux: nothing to sign up for. Fails if someone lets discovery try
  // the website again after it ended "no account to make".
  it('does not target the website again after no_sign_up', () => {
    const rows = [
      ended(
        'a1',
        '2026-11-19T10:00:00Z',
        { result: 'not_made', notMadeReason: 'no_sign_up' },
        'website',
      ),
    ];
    expect(
      targetsOf({
        reason: 'discovery',
        surfaceEntityId: undefined,
        website: 'https://grapecrux.test',
        surfaces: [],
        credentials: [],
        rows,
      }),
    ).toEqual([]);
  });

  // Grapecrux saved its website again and that attempt ended as ours: the
  // access read says could_not_check and "Try again" asks for discovery's
  // targets. Fails if someone lets an older no_sign_up hide the website, so
  // the retry opens nothing and the page spins on "Still trying."
  it('targets the website again when its newest ending is a failure of ours', () => {
    const rows = [
      {
        ...ended('a2', '2026-11-22T09:11:52Z', {}, 'website'),
        result: null,
        failureCause: 'The sandbox stopped without reporting an end.',
        report: null,
      },
      ended(
        'a1',
        '2026-11-19T10:00:00Z',
        { result: 'not_made', notMadeReason: 'no_sign_up' },
        'website',
      ),
    ];
    expect(
      targetsOf({
        reason: 'discovery',
        surfaceEntityId: undefined,
        website: 'https://grapecrux.test',
        surfaces: [],
        credentials: [],
        rows,
      }),
    ).toEqual([{ kind: 'website', url: 'https://grapecrux.test' }]);
  });

  // Fails if someone makes a stored login or a stale state run getting in
  // on every surface instead of the one the event names.
  it('targets only the named surface', () => {
    const other: GettingInSurface = {
      ...MAILER_APP,
      id: '0195b2aa-0000-7000-8000-000000000002',
      key: 'pages.mailer.test',
    };
    expect(
      targetsOf({
        reason: 'credential_stored',
        surfaceEntityId: other.id,
        website: 'https://mailer.test',
        surfaces: [MAILER_APP, other],
        credentials: [],
        rows: [],
      }),
    ).toEqual([{ kind: 'web_app', surface: other }]);
  });
});

// JobBoard on argus-d1 (2026-11-21): our login lives on the fact-less
// `sign_up:jobboard.test`; research later filed the company's
// `jobboard.test/api/members` and the line's `jobboard.test/docs/getting-started`
// as sign-up surfaces, and each got a sign-up agent that tried a second
// account ("The following field is invalid: email").
describe('targetsOf: one account per site', () => {
  const holder: GettingInSurface = {
    id: '01a1fb83-1b6a-7b87-adfb-90bffa1f78ac',
    kind: 'sign_up',
    key: 'jobboard.test',
    productKey: null,
    name: null,
  };
  const members: GettingInSurface = {
    id: '01a1fe12-4569-7724-9b86-ef190ac47c72',
    kind: 'sign_up',
    key: 'jobboard.test/api/members',
    productKey: 'jobboard.test',
    name: null,
  };
  const docs: GettingInSurface = {
    id: '01a1fe6e-6a89-7111-b5e8-f7c7797750b2',
    kind: 'sign_up',
    key: 'jobboard.test/docs/getting-started',
    productKey: 'jobboard',
    name: null,
  };
  const ours: GettingInCredential = {
    surfaceEntityId: holder.id,
    kind: 'login',
    login: ADDRESS,
    signInUrl: 'https://jobboard.test/api/members/login',
    madeInAttemptId: '01a1fb82-4310-7e0a-80aa-2296d58f77e0',
    hasBrowserState: false,
  };

  // Fails if someone targets each sign-up surface on its own, or keeps the
  // first surface on a host when another there holds the login: research's
  // `jobboard.test/api/members` would get the sign-up agent, a second account.
  it('signs in once, on the surface holding our login', () => {
    expect(
      targetsOf({
        reason: 'discovery',
        surfaceEntityId: undefined,
        website: 'https://jobboard.test',
        surfaces: [members, holder, docs],
        credentials: [ours],
        rows: [],
      }),
    ).toEqual([{ kind: 'sign_up', surface: holder }]);
  });

  // Fails if someone targets a web app with no login of its own when a
  // sign-up surface on its host holds ours: web apps go first, so the web
  // app would get the sign-up agent and a second account, and an
  // `account_gone` on it would delete nothing.
  it('signs a web app’s host in on the surface holding the login', () => {
    const app: GettingInSurface = {
      id: '01a1fe11-1eed-7a5b-b88f-f0a9ef690001',
      kind: 'web_app',
      key: 'jobboard.test/app',
      productKey: 'jobboard',
      name: null,
    };
    expect(
      targetsOf({
        reason: 'discovery',
        surfaceEntityId: undefined,
        website: 'https://jobboard.test',
        surfaces: [holder, app],
        credentials: [ours],
        rows: [],
      }),
    ).toEqual([{ kind: 'sign_up', surface: holder }]);
  });

  // Fails if someone targets every surface on a host that holds no login
  // yet: the first signs up and saves its login on `sign_up:jobboard.test`,
  // and the second, read before that, would try a second account.
  it('targets one surface per host while no login is there yet', () => {
    expect(
      targetsOf({
        reason: 'discovery',
        surfaceEntityId: undefined,
        website: 'https://jobboard.test',
        surfaces: [members, docs],
        credentials: [],
        rows: [],
      }),
    ).toEqual([{ kind: 'sign_up', surface: members }]);
  });

  // Fails if someone groups by exact host: Mailer's sign-up saved our login
  // on `sign_up:mailer.test`, and research's dashboard at `app.mailer.test`
  // would get the sign-up agent, a second account on one product.
  it('signs a subdomain’s web app in with the login on its domain', () => {
    const signUp: GettingInSurface = {
      ...MAILER_APP,
      kind: 'sign_up',
      key: 'mailer.test',
    };
    const dashboard: GettingInSurface = {
      ...MAILER_APP,
      id: '0195b2aa-0000-7000-8000-000000000003',
      key: 'app.mailer.test',
    };
    expect(
      targetsOf({
        reason: 'discovery',
        surfaceEntityId: undefined,
        website: 'https://mailer.test',
        surfaces: [signUp, dashboard],
        credentials: [login('us')],
        rows: [],
      }),
    ).toEqual([{ kind: 'sign_up', surface: signUp }]);
  });

  // Fails if someone reads registrable domains without the Public Suffix
  // List's private section: every app on a shared domain would be one site, and a
  // login on one would sign another product in.
  it('keeps two apps on a shared platform apart', () => {
    const acme: GettingInSurface = {
      ...MAILER_APP,
      key: 'fonts.googleapis.com',
    };
    const other: GettingInSurface = {
      ...MAILER_APP,
      id: '0195b2aa-0000-7000-8000-000000000004',
      key: 'generativelanguage.googleapis.com',
    };
    expect(
      targetsOf({
        reason: 'discovery',
        surfaceEntityId: undefined,
        website: 'https://fonts.googleapis.com',
        surfaces: [acme, other],
        credentials: [login('us')],
        rows: [],
      }),
    ).toEqual([
      { kind: 'web_app', surface: acme },
      { kind: 'web_app', surface: other },
    ]);
  });

  // Fails if someone counts a login on any host: a product on another host
  // is another account (Mailer's login says nothing about JobBoard).
  it('keeps a surface whose host holds none of our logins', () => {
    const mailerSignUp: GettingInSurface = {
      ...MAILER_APP,
      kind: 'sign_up',
      key: 'mailer.test/signup',
    };
    expect(
      targetsOf({
        reason: 'discovery',
        surfaceEntityId: undefined,
        website: 'https://jobboard.test',
        surfaces: [mailerSignUp, members],
        credentials: [login('us')],
        rows: [],
      }),
    ).toEqual([
      { kind: 'sign_up', surface: mailerSignUp },
      { kind: 'sign_up', surface: members },
    ]);
  });
});

// Mailer's site holds two logins: a person's shared one on
// `sign_up:mailer.test` and ours on `broadcasts.mailer.test`. An attempt and a
// run on the dashboard at `app.mailer.test` must sign in with the same one.
describe('siteLoginOf: which login a site signs in with', () => {
  const holders = [
    { key: 'broadcasts.mailer.test', ours: true, hasState: true },
    { key: 'mailer.test', ours: false, hasState: true },
  ];
  const pick = (
    list: readonly (typeof holders)[number][],
    passwordSignIn: boolean,
  ) => siteLoginOf('mailer.test', list, (one) => one, { passwordSignIn })?.key;

  // Fails if someone takes the oldest holder, or ours first: the run and an
  // attempt could sign in as different accounts, and ours would override a
  // person's credential, which wins.
  it('takes a person’s login with a state before ours', () => {
    expect(pick(holders, false)).toBe('mailer.test');
    expect(pick(holders, true)).toBe('mailer.test');
  });

  // Fails if someone lets a person's login with no state beat ours with
  // one, or hands it to an attempt (which starts only from a browser), or
  // picks ours with no state, which getting in is renewing.
  it('takes ours with a state over a person’s without, and a password only for a run', () => {
    const personNoState = { key: 'mailer.test', ours: false, hasState: false };
    expect(pick([personNoState, holders[0]!], false)).toBe(
      'broadcasts.mailer.test',
    );
    expect(pick([personNoState], false)).toBeUndefined();
    expect(pick([personNoState], true)).toBe('mailer.test');
    expect(
      pick([{ key: 'mailer.test', ours: true, hasState: false }], true),
    ).toBeUndefined();
  });
});

describe('windowStartOf: which mail an attempt may read', () => {
  const attempt = { id: 'a2', startedAt: new Date('2026-11-20T12:00:00Z') };

  // A slow confirmation arrives after the first attempt gave up. Fails if
  // someone starts the second attempt's window at its own start, losing it.
  it('reads from the earlier attempt’s start after mail_not_arrived', () => {
    const previous = ended('a1', '2026-11-20T11:00:00Z', {
      stoppedReason: 'mail_not_arrived',
      stoppedBy: 'Check your email',
    });
    expect(windowStartOf(attempt, [previous])).toEqual(previous.startedAt);
  });

  // Fails if someone reads the whole inbox history, or none of the time
  // between the refusal and this attempt, when the invitation was sent.
  it('reads from the refusal’s end when an invitation can follow it', () => {
    const previous = ended('a1', '2026-11-20T09:00:00Z', {
      stoppedReason: 'invite_or_waitlist',
      stoppedBy: 'Join the beta waitlist',
    });
    expect(windowStartOf(attempt, [previous])).toEqual(previous.endedAt);
  });

  it('otherwise reads from its own start, less a minute', () => {
    expect(windowStartOf(attempt, [])).toEqual(
      new Date('2026-11-20T11:59:00Z'),
    );
  });
});

describe('stopRestsOnlyOnErrors: a website never reached is ours', () => {
  const fixture = (name: string) =>
    readFileSync(
      new URL(
        `../../fixtures/brand-discovery/getting-in/unreachable/${name}`,
        import.meta.url,
      ),
      'utf8',
    );
  // The real run: larder.test does not resolve, the browser showed its own
  // error page and the agent stopped with "other". Fails if someone lets a
  // browser error page stand as the product's answer.
  it('reads the real stop on the browser’s own error page as unreached', () => {
    const report = JSON.parse(fixture('agent-report.json')) as GettingInReport;
    expect(
      stopRestsOnlyOnErrors(report, {
        pages: fixture('pages.jsonl'),
        network: '',
      }),
    ).toBe(true);
  });

  // Mailer's real proxy record: line 13 is a document exchange the product
  // answered, line 84 a TLS handshake Chrome refused.
  const mailerNetwork = readFileSync(
    new URL(
      '../../fixtures/brand-discovery/attempt-records/mailer/network.jsonl',
      import.meta.url,
    ),
    'utf8',
  )
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const mailerLine = (seq: number) => {
    const line = mailerNetwork.find((one) => one['seq'] === seq);
    if (line === undefined) throw new Error(`no line ${seq}`);
    return line;
  };

  // An empty-bodied 403, 429 or 5xx also lands Chrome on chrome-error://
  // (measured over CDP). Fails if someone reads the error page alone: a
  // product's refusal, whose answer the proxy holds, would end as ours.
  it('keeps an error page the product answered with an HTTP status', () => {
    const report = JSON.parse(fixture('agent-report.json')) as GettingInReport;
    const document = mailerLine(13) as { event: { response: object } };
    const refused = {
      ...document,
      seq: 2,
      t: '2026-11-21T00:31:14.100Z',
      event: {
        ...document.event,
        response: { ...document.event.response, status: 403 },
        startedAt: '2026-11-21T00:31:13.900Z',
      },
    };
    expect(
      stopRestsOnlyOnErrors(report, {
        pages: fixture('pages.jsonl'),
        network: JSON.stringify(refused),
      }),
    ).toBe(false);
  });

  // The proxy writes a page's line before Chrome shows it (Mailer: seq 13
  // at :02.048, its page at :02.200). Fails if someone times answers by the
  // line: a site that loads after the error page, in the same tab, would
  // turn the unreached website into the product's answer.
  it('does not take a later page’s answer for the error page’s', () => {
    const report = JSON.parse(fixture('agent-report.json')) as GettingInReport;
    const document = mailerLine(13) as { event: object };
    // The real record's tab up to its first error page, then a site that
    // loads in that tab (its line written before Chrome showed it).
    const firstError = fixture('pages.jsonl')
      .split('\n')
      .filter(
        (line) => line !== '' && (JSON.parse(line) as { seq: number }).seq <= 4,
      );
    const pages = [
      ...firstError,
      JSON.stringify({
        seq: 5,
        t: '2026-11-21T00:31:16.437Z',
        targetId: 'AB4333E9346A8D1AF0D1DC4BBB38FE0A',
        event: 'Page.frameNavigated',
        url: 'https://www.google.com/search?q=larder',
      }),
    ].join('\n');
    const later = {
      ...document,
      seq: 3,
      t: '2026-11-21T00:31:16.300Z',
      event: { ...document.event, startedAt: '2026-11-21T00:31:16.000Z' },
    };
    expect(
      stopRestsOnlyOnErrors(report, {
        pages,
        network: JSON.stringify(later),
      }),
    ).toBe(true);
  });

  // A page line is written about 150 ms after its own request. Fails if
  // someone bounds on the page line: a page that redirects at once to an
  // empty-bodied 403 would have the product's refusal read as unreached.
  it('keeps the answer to a redirect the page before started at once', () => {
    const document = mailerLine(13) as {
      event: { request: object; response: object };
    };
    const exchange = (url: string, startedAt: string, status: number) => ({
      ...document,
      t: startedAt,
      event: {
        ...document.event,
        request: { ...document.event.request, url },
        response: { ...document.event.response, status },
        startedAt,
      },
    });
    const tab = 'AB4333E9346A8D1AF0D1DC4BBB38FE0A';
    const pages = [
      { seq: 1, t: '2026-11-21T00:31:07.269Z', url: 'about:blank' },
      {
        seq: 2,
        t: '2026-11-21T00:31:10.200Z',
        url: 'https://kitchen.larder.test/',
      },
      {
        seq: 3,
        t: '2026-11-21T00:31:10.400Z',
        url: 'chrome-error://chromewebdata/',
      },
    ]
      .map((line) =>
        JSON.stringify({
          ...line,
          targetId: tab,
          event: 'Page.frameNavigated',
        }),
      )
      .join('\n');
    const network = [
      exchange('https://kitchen.larder.test/', '2026-11-21T00:31:10.000Z', 200),
      exchange(
        'https://kitchen.larder.test/blocked',
        '2026-11-21T00:31:10.100Z',
        403,
      ),
    ]
      .map((line) => JSON.stringify(line))
      .join('\n');
    const report = {
      steps: [
        {
          action: 'Opened the site',
          where: 'https://kitchen.larder.test/',
          saw: 'Access denied',
          event: { file: 'pages' as const, seq: 3 },
        },
      ],
    };
    expect(stopRestsOnlyOnErrors(report, { pages, network })).toBe(false);
  });

  // Fails if someone drops the proxy half of the rule: a stop citing only a
  // refused TLS handshake would stand as the product's answer.
  it('reads a stop citing only a failed proxy line as unreached', () => {
    const network = [mailerLine(13), mailerLine(84)]
      .map((line) => JSON.stringify(line))
      .join('\n');
    const citing = (seq: number) => ({
      steps: [
        {
          action: 'Opened the site',
          where: 'https://mailer.test/',
          saw: 'connection closed early',
          event: { file: 'network' as const, seq },
        },
      ],
    });
    expect(stopRestsOnlyOnErrors(citing(84), { pages: '', network })).toBe(
      true,
    );
    expect(stopRestsOnlyOnErrors(citing(13), { pages: '', network })).toBe(
      false,
    );
  });

  // Fails if someone reads any stop as unreached: Patchy's waitlist page is
  // the product's own answer.
  it('keeps a stop that cites the product’s own page', () => {
    const pages = [
      '{"seq":1,"targetId":"T","event":"Page.frameNavigated","url":"https://patchyhq.test/"}',
      '{"seq":2,"targetId":"T","event":"Page.loadEventFired","screenshot":1}',
    ].join('\n');
    const report = {
      steps: [
        {
          action: 'Opened the site',
          where: 'https://patchyhq.test/',
          saw: 'Join the beta waitlist',
          event: { file: 'pages' as const, seq: 2 },
        },
      ],
    };
    expect(stopRestsOnlyOnErrors(report, { pages, network: '' })).toBe(false);
  });

  // Fails if someone parses the logs unguarded: a torn last line (the agent
  // stopped mid-write), which the shared check skips, would throw here and
  // the attempt would never end.
  it('skips a torn last line of the record', () => {
    const report = JSON.parse(fixture('agent-report.json')) as GettingInReport;
    const torn = `${fixture('pages.jsonl')}{"seq":8,"targetId":"AB43`;
    expect(
      stopRestsOnlyOnErrors(report, { pages: torn, network: '{"seq":1,' }),
    ).toBe(true);
  });
});
