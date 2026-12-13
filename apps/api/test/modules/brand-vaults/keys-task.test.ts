import { describe, expect, it } from 'vitest';

import type {
  GettingInCredential,
  GettingInSurface,
} from '../../../src/modules/brand-vaults/attempts/getting-in-repository.js';
import type { GettingInRecord } from '../../../src/modules/brand-vaults/attempts/getting-in-task.js';
import {
  hostOfKey,
  type KeySurface,
} from '../../../src/modules/brand-vaults/attempts/keys-repository.js';
import {
  canMakeOrTest,
  keySurfacesOf,
  keysStateOf,
  signedInLogins,
} from '../../../src/modules/brand-vaults/attempts/keys-task.js';

// Mailer: a web app under the product `mailer`, the API under the company.
// AcmeBot: signed up over plain HTTP, so its login is on its sign-up surface
// and it has no web app.
const MAILER_APP: GettingInSurface = {
  id: '0195b2aa-0000-7000-8000-000000000001',
  kind: 'web_app',
  key: 'mailer.test',
  productKey: 'mailer',
  name: null,
};
const MAILER_API: KeySurface = {
  id: '0195b2aa-0000-7000-8000-000000000002',
  kind: 'api',
  key: 'api.mailer.test',
  productKey: 'mailer',
  signIn: null,
};
const MAILER_MCP_OAUTH: KeySurface = {
  id: '0195b2aa-0000-7000-8000-000000000003',
  kind: 'mcp_server',
  key: 'mcp.mailer.test/mcp',
  productKey: 'mailer',
  signIn: 'oauth',
};
const ACMEBOT_SIGN_UP: GettingInSurface = {
  id: '0195b2aa-0000-7000-8000-000000000011',
  kind: 'sign_up',
  key: 'acmebot.test/signup',
  productKey: 'acmebot',
  name: null,
};

function ours(surface: { readonly id: string }, kind = 'api_key') {
  return {
    surfaceEntityId: surface.id,
    kind,
    login: null,
    signInUrl: null,
    madeInAttemptId: '0195b2aa-0000-7000-8000-0000000000a1',
    hasBrowserState: false,
  } as GettingInCredential;
}

describe('keySurfacesOf', () => {
  it('leaves a surface a person holds to their credential, with no attempt', () => {
    const picked = keySurfacesOf({
      surfaces: [MAILER_API],
      credentials: [{ ...ours(MAILER_API), madeInAttemptId: null }],
      signedIn: [MAILER_APP],
      gettingInSurfaces: [],
    });
    expect(picked.targets).toEqual([]);
    expect(picked.heldByPerson).toEqual([MAILER_API]);
  });

  it('starts nothing for a line getting in has not signed in to', () => {
    const picked = keySurfacesOf({
      surfaces: [MAILER_API],
      credentials: [],
      signedIn: [],
      gettingInSurfaces: [],
    });
    expect(picked.targets).toEqual([]);
  });

  it('gives an OAuth MCP server no keys attempt', () => {
    const picked = keySurfacesOf({
      surfaces: [MAILER_MCP_OAUTH],
      credentials: [],
      signedIn: [MAILER_APP],
      gettingInSurfaces: [],
    });
    expect(picked.targets).toEqual([]);
  });

  it('tests a stored key of ours before making one', () => {
    const picked = keySurfacesOf({
      surfaces: [MAILER_API],
      credentials: [ours(MAILER_API)],
      signedIn: [MAILER_APP],
      gettingInSurfaces: [],
    });
    expect(picked.targets).toEqual([
      {
        surface: MAILER_API,
        login: MAILER_APP,
        existingKey: true,
        signedInSession: false,
        ourLogin: false,
        sharedFrom: [],
      },
    ]);
  });
});

describe('loginFor', () => {
  // Fails if someone keeps a line's API from the company's login, which a
  // run of that line reaches.
  it("falls back to the company's login for a line's surface", () => {
    const companyApp = { ...MAILER_APP, productKey: null };
    expect(
      keySurfacesOf({
        surfaces: [MAILER_API],
        credentials: [],
        signedIn: [companyApp],
        gettingInSurfaces: [],
      }).targets,
    ).toEqual([
      {
        surface: MAILER_API,
        login: companyApp,
        existingKey: false,
        signedInSession: false,
        ourLogin: false,
        sharedFrom: [],
      },
    ]);
  });
});

describe('loginFor across one site', () => {
  // Getting in signs one account in per site: Acme's line `api` on
  // `app.acme.example` holds our login, and its line `console` on
  // `console.acme.example` waits for no sign-up of its own. Fails if someone
  // hands a line only its own or the company's login: `console`'s API would
  // get no keys attempt, and its explorer and jobs no account.
  it('hands a line the login on its own site', () => {
    const app: GettingInSurface = {
      id: '0195b2aa-0000-7000-8000-000000000021',
      kind: 'web_app',
      key: 'app.acme.example',
      productKey: 'api',
      name: null,
    };
    const consoleApp: GettingInSurface = {
      id: '0195b2aa-0000-7000-8000-000000000022',
      kind: 'web_app',
      key: 'console.acme.example',
      productKey: 'console',
      name: null,
    };
    const consoleApi: KeySurface = {
      id: '0195b2aa-0000-7000-8000-000000000023',
      kind: 'api',
      key: 'console.acme.example/api',
      productKey: 'console',
      signIn: null,
    };
    expect(
      keySurfacesOf({
        surfaces: [consoleApi],
        credentials: [],
        signedIn: [app],
        gettingInSurfaces: [app, consoleApp],
      }).targets.map(({ surface, login }) => [surface.id, login.id]),
    ).toEqual([[consoleApi.id, app.id]]);
  });

  // Acme's line `console` has only its API at `console.acme.example/api`, no
  // web app or sign-up page of its own. Fails if someone reads a line's
  // site from its web apps and sign-up pages only: its API would get no
  // keys attempt, though the key is made on the dashboard of that site.
  it('hands an API-only line the login on its API’s site', () => {
    const app: GettingInSurface = {
      id: '0195b2aa-0000-7000-8000-000000000025',
      kind: 'web_app',
      key: 'app.acme.example',
      productKey: 'api',
      name: null,
    };
    const consoleApi: KeySurface = {
      id: '0195b2aa-0000-7000-8000-000000000026',
      kind: 'api',
      key: 'console.acme.example/api',
      productKey: 'console',
      signIn: null,
    };
    expect(
      keySurfacesOf({
        surfaces: [consoleApi],
        credentials: [],
        signedIn: [app],
        gettingInSurfaces: [app],
      }).targets.map(({ surface, login }) => [surface.id, login.id]),
    ).toEqual([[consoleApi.id, app.id]]);
  });

  // Fails if someone hands a line any line's login: a line on another site
  // is another product's account (Mailer's login says nothing about AcmeBot).
  it('hands no login from another site', () => {
    const acmebotApi: KeySurface = {
      id: '0195b2aa-0000-7000-8000-000000000024',
      kind: 'api',
      key: 'api.acmebot.test',
      productKey: 'acmebot',
      signIn: null,
    };
    expect(
      keySurfacesOf({
        surfaces: [acmebotApi],
        credentials: [],
        signedIn: [MAILER_APP],
        gettingInSurfaces: [MAILER_APP, ACMEBOT_SIGN_UP],
      }).targets,
    ).toEqual([]);
  });
});

describe("the key maker's login", () => {
  // Fails if someone hands the key maker a person's login: its password
  // and its mail are theirs (a person's save can replace ours after
  // getting in signed in).
  it("counts only a login of ours, never a person's", () => {
    const [target] = keySurfacesOf({
      surfaces: [MAILER_API],
      credentials: [{ ...ours(MAILER_APP, 'login'), madeInAttemptId: null }],
      signedIn: [MAILER_APP],
      gettingInSurfaces: [],
    }).targets;
    expect(target?.ourLogin).toBe(false);
  });
});

describe('signedInLogins', () => {
  it("counts AcmeBot's login on its sign-up surface, which has no web app", () => {
    const record: GettingInRecord = {
      website: 'https://acmebot.test',
      surfaces: [ACMEBOT_SIGN_UP],
      credentials: [ours(ACMEBOT_SIGN_UP, 'emailed_code')],
      rows: [
        {
          id: '0195b2aa-0000-7000-8000-0000000000a1',
          productKey: 'acmebot',
          surface: 'sign_up',
          startedAt: new Date('2026-11-20T21:30:00Z'),
          endedAt: new Date('2026-11-20T21:35:00Z'),
          result: 'done',
          failureCause: null,
          report: null,
        },
      ],
      surfaceWithoutCredential: false,
    };
    expect(signedInLogins(record)).toEqual([ACMEBOT_SIGN_UP]);
  });
});

describe('keysStateOf', () => {
  const ended = { endedAt: new Date(), failureCause: null };
  it.each([
    ['done', 'has_key'],
    ['stopped', 'no_key'],
    ['not_made', 'no_key'],
  ] as const)('reads a %s keys row as %s', (result, state) => {
    expect(keysStateOf({ ...ended, result })).toBe(state);
  });
  it('reads a failure of ours as still trying', () => {
    expect(
      keysStateOf({ ...ended, result: null, failureCause: 'The agent left.' }),
    ).toBe('still_trying');
  });
});

describe('hostOfKey', () => {
  // Fails if someone cuts a URL-keyed MCP server's key at its first slash:
  // its host would read `https:` and every keys report on it be refused.
  it.each([
    ['https://mcp.mailer.test/mcp', 'mcp.mailer.test'],
    ['api.mailer.test/v1', 'api.mailer.test'],
  ])('reads %s as %s', (key, host) => {
    expect(hostOfKey(key)).toBe(host);
  });
});

describe("a key shared by one account's surfaces", () => {
  // JobBoard, as recorded on D1's stack: its API and its MCP server start
  // from one sign-up login, and the API holds our key.
  const SIGN_UP: GettingInSurface = {
    id: '0195b2aa-0000-7000-8000-000000000021',
    kind: 'sign_up',
    key: 'jobboard.test',
    productKey: null,
    name: null,
  };
  const API: KeySurface = {
    id: '0195b2aa-0000-7000-8000-000000000022',
    kind: 'api',
    key: 'jobboard.test',
    productKey: null,
    signIn: null,
  };
  const MCP: KeySurface = {
    id: '0195b2aa-0000-7000-8000-000000000023',
    kind: 'mcp_server',
    key: 'https://mcp.jobboard.test/mcp',
    productKey: null,
    signIn: 'header',
  };

  // Fails if someone ends a surface with a shared key to test as "nothing
  // to make a key from" because its login holds no session of ours.
  it('lets a surface with a shared key to test run without a session', () => {
    expect(
      canMakeOrTest({
        existingKey: false,
        sharedFrom: [API],
        signedInSession: false,
        ourLogin: false,
      }),
    ).toBe(true);
  });

  // Fails if someone makes the MCP server's key without first testing the
  // API's: on JobBoard a new key revoked the API's (D6, 2026-11-21).
  it("hands the MCP server the API's key to test first", () => {
    const { targets } = keySurfacesOf({
      surfaces: [API, MCP],
      credentials: [ours(SIGN_UP, 'login'), ours(API)],
      signedIn: [SIGN_UP],
      gettingInSurfaces: [],
    });
    expect(targets.map((one) => [one.surface.kind, one.sharedFrom])).toEqual([
      ['api', []],
      ['mcp_server', [API]],
    ]);
  });
});
