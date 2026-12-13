import { mintMarker, type LinkageEvent } from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import {
  actorOf as actorWith,
  actorStepOf,
  rawCrawlerOf,
  type ActorStep,
} from '../../src/modules/journey-linking/actors.js';
import { checkedName } from '../../src/modules/journey-linking/identity.js';
import { pairedEvent } from '../support/journey-paired-fixture.js';

/** Who walked these steps, with the real check of a name. */
const actorOf = (steps: readonly ActorStep[]) =>
  actorWith(steps, (name) => checkedName(name, steps));

const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0 Safari/537.36';
const step = (
  actor: Partial<ActorStep['actor']> = {},
  principal: ActorStep['principal'] = null,
  driver: ActorStep['driver'] = null,
): ActorStep => ({
  actor: {
    egress: null,
    userAgent: CHROME,
    client: null,
    clientVersion: null,
    protocol: null,
    accept: null,
    fetchMetadata: null,
    network: null,
    signature: null,
    verifiedBot: null,
    transport: null,
    ...actor,
  },
  principal,
  surface: 'edge',
  kind: 'http.request',
  driver,
});
const user = { kind: 'user', id: 'user-1', actingUserId: null } as const;
const registration = {
  kind: 'agent_registration',
  id: 'reg-1',
  actingUserId: null,
} as const;

// Fails if someone stamps a listed crawler even when the linker can join its event.
it('preserves session-bearing and trace-bearing events from listed crawlers for linking', () => {
  const base = pairedEvent('crawler', 0);
  const event = {
    ...base,
    actor: { ...base.actor, userAgent: 'Amazonbot/0.1' },
  };
  expect(rawCrawlerOf(event)).toBe('Amazonbot');
  const keyed = [
    { ...event, session: { id: 'session', previousId: null } },
    {
      ...event,
      span: {
        traceId: 'trace',
        spanId: 'span',
        parentSpanId: null,
        kind: 'internal',
        publicEntry: false,
        subtreeSpanIds: [],
        links: [],
      },
    },
  ] satisfies LinkageEvent[];
  expect(keyed.map(rawCrawlerOf)).toEqual(['', '']);
});

// Fails if someone exempts a crawler solely because the edge planted a marker.
it('stamps a crawler that was served a marker without echoing one', () => {
  const base = pairedEvent('crawler-served-marker', 0);
  const value = mintMarker(new Uint8Array(8).fill(1));
  const event: LinkageEvent = {
    ...base,
    actor: { ...base.actor, userAgent: 'ShapBot/0.1.0' },
    markers: { served: [{ value, durable: false }], seen: [] },
  };
  expect(rawCrawlerOf(event)).toBe('ShapBot');
});

// Fails if someone also ignores echoed markers when stamping a crawler.
it('preserves a crawler that echoed a valid marker for linking', () => {
  const base = pairedEvent('crawler-echoed-marker', 0);
  const event: LinkageEvent = {
    ...base,
    actor: { ...base.actor, userAgent: 'ShapBot/0.1.0' },
    markers: { served: [], seen: [mintMarker(new Uint8Array(8).fill(1))] },
  };
  expect(rawCrawlerOf(event)).toBe('');
});

// Fails if edge-minted single-hop traces/sessions or OTLP server spans exempt
// cookieless crawlers (like meta-externalagent or Amazonbot) from filtering.
it('stamps cookieless edge crawlers and OTLP server crawler spans while preserving linked callers', () => {
  const base = pairedEvent('edge-crawler', 0);
  const edgeCrawler: LinkageEvent = {
    ...base,
    surface: 'edge',
    actor: {
      ...base.actor,
      userAgent:
        'Mozilla/5.0 (compatible; meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler))',
    },
    session: { id: 'edge-minted-uuid', previousId: null },
    span: {
      traceId: '1'.repeat(32),
      spanId: '2'.repeat(16),
      parentSpanId: null,
      kind: 'server',
      publicEntry: true,
      subtreeSpanIds: [],
      links: [],
    },
  };
  expect(rawCrawlerOf(edgeCrawler)).toBe('meta-externalagent');

  const otlpServerCrawler: LinkageEvent = {
    ...base,
    surface: 'http',
    actor: { ...base.actor, userAgent: 'Amazonbot/0.1' },
    session: null,
    span: {
      traceId: '1'.repeat(32),
      spanId: '3'.repeat(16),
      parentSpanId: '2'.repeat(16),
      kind: 'server',
      publicEntry: false,
      subtreeSpanIds: [],
      links: [],
    },
  };
  expect(rawCrawlerOf(otlpServerCrawler)).toBe('');
  expect(
    rawCrawlerOf({
      ...otlpServerCrawler,
      span: { ...otlpServerCrawler.span!, parentSpanId: null },
    }),
  ).toBe('Amazonbot');
  expect(
    rawCrawlerOf({
      ...edgeCrawler,
      span: { ...edgeCrawler.span!, subtreeSpanIds: ['4'.repeat(16)] },
    }),
  ).toBe('');

  // Caller-supplied traceparent (span links) or rotated session stays eligible for linking.
  const callerLinked: LinkageEvent = {
    ...edgeCrawler,
    span: {
      ...edgeCrawler.span!,
      links: [{ traceId: '4'.repeat(32), spanId: '5'.repeat(16) }],
    },
  };
  expect(rawCrawlerOf(callerLinked)).toBe('');
  const rotatedSession: LinkageEvent = {
    ...edgeCrawler,
    session: { id: 'next-session', previousId: 'prev-session' },
  };
  expect(rawCrawlerOf(rotatedSession)).toBe('');
  const credentialedAgent: LinkageEvent = {
    ...edgeCrawler,
    principal: registration,
  };
  expect(rawCrawlerOf(credentialedAgent)).toBe('');
});

// Fails if a listed crawler UA is enough to discard authenticated traffic,
// a protocol call, or a returned session before the linker sees it.
it('keeps MCP calls, principals and returned sessions even on listed crawler UAs', () => {
  const base = pairedEvent('crawler-without-keys', 0);
  const actor = { ...base.actor, userAgent: 'ShapBot/0.1.0' };
  const edge = { ...base, surface: 'edge', actor } as const;
  expect(rawCrawlerOf(edge)).toBe('ShapBot');
  expect(rawCrawlerOf({ ...edge, surface: 'mcp', kind: 'tool.call' })).toBe('');
  expect(rawCrawlerOf({ ...edge, principal: user })).toBe('');
  expect(
    rawCrawlerOf({ ...edge, actor: { ...actor, client: 'claude-code' } }),
  ).toBe('');
  const session = {
    id: 'session',
    previousId: null,
    source: 'cookie',
  } as const;
  expect(rawCrawlerOf({ ...edge, session })).toBe('');
  const minted = { ...session, source: 'ephemeral' } as const;
  expect(rawCrawlerOf({ ...edge, session: minted })).toBe('ShapBot');
  expect(
    rawCrawlerOf({ ...edge, session: { id: 'cli:run', previousId: null } }),
  ).toBe('');
});

describe('who walked a journey', () => {
  // Fails if someone lets a sign-in or a session's own step say who held the
  // account: Codex signed up through a browser with nothing else to say who
  // drove it, and its journey read as a person, verified. Also fails if the
  // account stops counting as signed in, or the steps that do name a person
  // lose that.
  it('takes a sign-in and a session’s own step for the account, not the hand', () => {
    const named = (kind: string) => ({ ...step({}, user), kind });
    for (const steps of [
      [named('session.created')],
      [named('session.identified')],
      [named('session.created'), step(), named('session.identified')],
    ])
      expect(actorOf(steps)).toEqual({
        kind: 'unknown',
        name: null,
        basis: null,
        signedIn: true,
      });
    expect(
      actorOf([named('session.identified'), step({}, null, 'person')]),
    ).toMatchObject({ kind: 'person', basis: 'observed', signedIn: true });
    expect(
      actorOf([named('session.identified'), step({}, user)]),
    ).toMatchObject({ kind: 'person', basis: 'verified', signedIn: true });
    // A browser's own call under the account is the person's, however the
    // guard that keeps it from their agents reads it.
    expect(
      actorOf([
        step(
          { fetchMetadata: { site: 'same-site', mode: 'cors', dest: 'empty' } },
          user,
        ),
      ]),
    ).toMatchObject({ kind: 'person', basis: 'verified', signedIn: true });
  });

  // Fails if someone lets Claude Desktop's browser outrank a person's own
  // signs (a person browsing in it under their account would read as an
  // agent), stops naming it where nothing else says who drove (a Claude
  // Desktop run read as unknown in production), or drops the name from a
  // journey whose pages were seen driven by software.
  it('names the app a page was opened in, below a person’s own signs', () => {
    const desktop =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Claude/5.11492.5 Chrome/156.0.8078.75 Safari/537.36';
    const page = (driver: ActorStep['driver'], principal = null) => ({
      ...step({ userAgent: desktop }, principal, driver),
      surface: 'browser' as const,
      kind: 'page.view',
    });
    expect(actorOf([page(null), page('unknown')])).toEqual({
      kind: 'agent',
      name: 'Claude Desktop',
      basis: 'declared',
      signedIn: false,
    });
    expect(
      actorOf([page('unknown'), step({ userAgent: desktop }, user)]),
    ).toMatchObject({ kind: 'person', name: null, basis: 'verified' });
    expect(actorOf([page('person')])).toMatchObject({
      kind: 'person',
      name: null,
      basis: 'observed',
    });
    expect(actorOf([page('agent'), step({}, user)])).toEqual({
      kind: 'agent',
      name: 'Claude Desktop',
      basis: 'observed',
      signedIn: true,
    });
  });

  // Fails if someone names a credential's agent from any step of its journey:
  // on one address, `curl` before the MCP steps made a Codex connection
  // "curl, verified", because inference had joined them. Also fails if a
  // credential makes the name its client gave verified: it proves the
  // consent, and only a check names the agent.
  it('names a credential’s agent from the steps that carry the credential', () => {
    const connection = {
      kind: 'oauth_client',
      id: 'client:consent',
      actingUserId: 'user-1',
      client: 'client_01ABC',
    } as const;
    const codex = step(
      { userAgent: 'codex-mcp-client/0.166.0', client: null },
      connection,
    );
    expect(
      actorOf([
        step({ userAgent: 'curl/8.7.1' }),
        step({ userAgent: 'Claude-User/1.0' }),
        step({ userAgent: 'Python-urllib/3.12', client: 'acme-mcp' }),
        codex,
      ]),
    ).toEqual({
      kind: 'agent',
      name: 'Codex',
      basis: 'declared',
      signedIn: true,
    });
    // Its operator's client checked: the name is.
    expect(
      actorOf([
        step(
          { userAgent: 'codex-mcp-client/0.166.0' },
          {
            ...connection,
            client: 'https://chatgpt.com/oauth/codex/BX7tHb-89K8_/client.json',
          },
        ),
      ]),
    ).toEqual({
      kind: 'agent',
      name: 'Codex',
      basis: 'verified',
      signedIn: true,
    });
    // Nothing on the credential's own steps names it: a name from beside it
    // would be a guess under the word "verified".
    expect(
      actorOf([
        step({ userAgent: 'curl/8.7.1' }),
        step({ userAgent: 'Mozilla/5.0' }, registration),
      ]),
    ).toEqual({
      kind: 'agent',
      name: null,
      basis: 'verified',
      signedIn: false,
    });
  });

  // Fails if someone lets a user agent outrank a credential the customer's
  // service checked, calls an MCP client that names no known agent anything
  // but an agent, or calls an ordinary browser a person: a journey would be
  // shown as walked by someone its steps do not say.
  it('is verified by a principal, declared by a user agent or an MCP client, and unknown in a browser', () => {
    expect(
      actorOf([step({ userAgent: 'ChatGPT-User/1.0' }, registration)]),
    ).toEqual({
      kind: 'agent',
      name: 'ChatGPT',
      basis: 'declared',
      signedIn: false,
    });
    expect(actorOf([step({ client: 'acme-internal-mcp' })])).toEqual({
      kind: 'agent',
      name: 'acme-internal-mcp',
      basis: 'declared',
      signedIn: false,
    });
    expect(
      actorOf([step(), step({ userAgent: 'Perplexity-User/1.0' })]),
    ).toEqual({
      kind: 'agent',
      name: 'Perplexity',
      basis: 'declared',
      signedIn: false,
    });
    expect(actorOf([step({}, user)])).toEqual({
      kind: 'person',
      name: null,
      basis: 'verified',
      signedIn: true,
    });
    expect(actorOf([step(), step({ userAgent: null })])).toEqual({
      kind: 'unknown',
      name: null,
      basis: null,
      signedIn: false,
    });
  });

  // Fails if a verified person's account hides the software that used it (a
  // person's session from curl would read as the person browsing), if that
  // software is called an agent for being a library, if a server's own hop
  // in a signed-in person's journey takes the journey from them, with or
  // without their session, or if the agent's label loses that a person's
  // account was behind it (an agent acting for someone would read as acting
  // alone). Also fails if a server's own span under that account, which
  // carries no user agent, makes the journey a person's: Claude Code's `curl`
  // sign-in on JobBoard read as a person, verified, in production, from the
  // sign-in's child span and its `member.login` span.
  it('names what used a verified person’s account, and says it was signed in', () => {
    const curl = step({ userAgent: 'curl/8.7.1' }, user);
    expect(actorOf([curl, curl])).toEqual({
      kind: 'unknown',
      name: 'curl',
      basis: null,
      signedIn: true,
    });
    const signIn: ActorStep[] = [
      { ...step({ userAgent: 'curl/8.5.0' }, user), surface: 'http' },
      { ...step({ userAgent: null }, user), surface: 'http' },
      {
        ...step({ userAgent: null }, user),
        surface: 'custom',
        kind: 'member.login',
      },
    ];
    expect(actorOf(signIn)).toEqual({
      kind: 'unknown',
      name: 'curl',
      basis: null,
      signedIn: true,
    });
    for (const hop of [
      step({ userAgent: 'node' }),
      step({ userAgent: 'node' }, user),
    ])
      expect(actorOf([step({}, user), hop])).toEqual({
        kind: 'person',
        name: null,
        basis: 'verified',
        signedIn: true,
      });
    expect(
      actorOf([step({}, null, 'person'), step({ userAgent: 'node' }, user)]),
    ).toEqual({
      kind: 'person',
      name: null,
      basis: 'observed',
      signedIn: true,
    });
    expect(
      actorOf([
        step(
          { client: 'claude-code' },
          { kind: 'oauth_client', id: 'client-1', actingUserId: 'user-1' },
        ),
      ]),
    ).toEqual({
      kind: 'agent',
      name: 'Claude Code',
      basis: 'declared',
      signedIn: true,
    });
  });

  // Fails if someone names a generic HTTP library as an agent: a website's
  // server reading an API, or anyone's script, would be counted as an
  // agent that declared itself; or if a person's journey loses its person
  // to a server's hop, or a known agent's journey its name to a library's.
  it('is unknown when only a generic HTTP library names it, and keeps that name', () => {
    for (const [userAgent, name] of [
      ['node', 'Node.js client'],
      ['node-fetch/1.0', 'Node.js client'],
      ['axios/1.7.2', 'Node.js client'],
      ['curl/8.7.1', 'curl'],
      ['python-requests/2.32.3', 'Python client'],
      ['Go-http-client/2.0', 'Go client'],
    ] as const)
      expect(actorOf([step({ userAgent })])).toEqual({
        kind: 'unknown',
        name,
        basis: null,
        signedIn: false,
      });
    expect(
      actorOf([step({ userAgent: 'node' }), step({}, null, 'person')]),
    ).toEqual({
      kind: 'person',
      name: null,
      basis: 'observed',
      signedIn: false,
    });
    expect(
      actorOf([
        step({ userAgent: 'node' }),
        step({ userAgent: 'Claude-User/1.0' }),
      ]),
    ).toEqual({
      kind: 'agent',
      name: 'Claude',
      basis: 'declared',
      signedIn: false,
    });
  });

  // Fails if someone makes an MCP client or a credential lose its agent kind
  // because its user agent is generic, or because the name it gives itself
  // is one (the official MCP SDKs send `node` and `python-httpx` whoever runs
  // them), or because it called a method with no `clientInfo` on the journey;
  // or lets the library's name replace the agent's own, or takes a bare POST
  // to an MCP path that named no method for an MCP client.
  it('stays an agent on a credential, an MCP client or what drove a page, whatever library it runs on', () => {
    expect(actorOf([step({ userAgent: 'node' }, registration)])).toEqual({
      kind: 'agent',
      name: 'Node.js client',
      basis: 'declared',
      signedIn: false,
    });
    expect(
      actorOf([step({ userAgent: 'node', client: 'acme-internal-mcp' })]),
    ).toEqual({
      kind: 'agent',
      name: 'acme-internal-mcp',
      basis: 'declared',
      signedIn: false,
    });
    expect(
      actorOf([step({ userAgent: 'python-httpx/0.28.1', client: 'node' })]),
    ).toEqual({
      kind: 'agent',
      name: 'node',
      basis: 'declared',
      signedIn: false,
    });
    expect(actorOf([step({ userAgent: 'node' }, null, 'agent')])).toEqual({
      kind: 'agent',
      name: 'Node.js client',
      basis: 'observed',
      signedIn: false,
    });
    const onMcp = (kind: string): ActorStep => ({
      ...step({ userAgent: 'node' }),
      surface: 'mcp',
      kind,
    });
    expect(actorOf([onMcp('tool.call')])).toEqual({
      kind: 'agent',
      name: 'Node.js client',
      basis: 'declared',
      signedIn: false,
    });
    expect(actorOf([onMcp('mcp.request')])).toEqual({
      kind: 'unknown',
      name: 'Node.js client',
      basis: null,
      signedIn: false,
    });
  });

  // Fails if someone lets how a page was used outrank a credential the
  // customer's service checked, or lets a user agent's own word outrank it
  // (an agent in a plain Chrome would stay unknown, and one that named
  // itself would read as merely declared); if a step software drove is
  // pooled away on an anonymous journey, overrides a signed-in journey that
  // also observed a person, or if a person observed on the page outranks
  // an agent's declared name, or
  // makes a journey a person's where another step said nothing.
  it('is observed from how its browser steps were driven, below a credential and above a user agent', () => {
    expect(actorOf([step({}, null, 'agent')])).toEqual({
      kind: 'agent',
      name: null,
      basis: 'observed',
      signedIn: false,
    });
    expect(
      actorOf([step({ userAgent: 'Perplexity-User/1.0' }, null, 'agent')]),
    ).toEqual({
      kind: 'agent',
      name: 'Perplexity',
      basis: 'observed',
      signedIn: false,
    });
    expect(
      actorOf([step({}, null, 'person'), step({}, null, 'agent')]),
    ).toEqual({
      kind: 'agent',
      name: null,
      basis: 'observed',
      signedIn: false,
    });
    expect(
      actorOf([step({}, user, 'person'), step({}, null, 'agent')]),
    ).toEqual({
      kind: 'person',
      name: null,
      basis: 'verified',
      signedIn: true,
    });
    expect(actorOf([step({}, registration, 'person')])).toEqual({
      kind: 'agent',
      name: null,
      basis: 'verified',
      signedIn: false,
    });
    expect(
      actorOf([step({}, null, 'person'), step({}, null, 'unknown')]),
    ).toEqual({
      kind: 'person',
      name: null,
      basis: 'observed',
      signedIn: false,
    });
    expect(
      actorOf([step({ userAgent: 'Perplexity-User/1.0' }, null, 'person')]),
    ).toEqual({
      kind: 'agent',
      name: 'Perplexity',
      basis: 'declared',
      signedIn: false,
    });
    expect(actorOf([step({}, null, 'unknown'), step()])).toEqual({
      kind: 'unknown',
      name: null,
      basis: null,
      signedIn: false,
    });
  });
  // Fails if someone lets a signature that did not check name the actor (a
  // forged `Signature-Agent` would make any request "verified" as
  // ChatGPT), names a signer by the words in its host rather than the host
  // (anyone publishing keys at notchatgpt.example would be shown as
  // ChatGPT, verified), lets a verified signature or the platform's
  // verified bot be outranked by what a page's use or a user agent says, or
  // lets either outrank a credential the customer's own service checked.
  it('is verified by a signature that checked, or by the edge’s platform, below a credential', () => {
    const signed = (
      outcome: NonNullable<ActorStep['actor']['signature']>['outcome'],
    ) =>
      step({
        userAgent: 'Mozilla/5.0 (compatible; Perplexity-User/1.0)',
        signature: { agent: 'https://chatgpt.com', keyId: 'k1', outcome },
      });
    expect(actorOf([signed('verified'), step({}, null, 'person')])).toEqual({
      kind: 'agent',
      name: 'ChatGPT',
      basis: 'verified',
      signedIn: false,
    });
    for (const outcome of [
      'invalid',
      'directory_unreachable',
      'unsupported',
      'unchecked',
    ] as const)
      expect(actorOf([signed(outcome)])).toEqual({
        kind: 'agent',
        name: 'Perplexity',
        basis: 'declared',
        signedIn: false,
      });
    const signedBy = (agent: string) =>
      step({ signature: { agent, keyId: null, outcome: 'verified' } });
    expect(actorOf([signedBy('https://crawler.example.net')])).toMatchObject({
      name: 'crawler.example.net',
      basis: 'verified',
    });
    expect(actorOf([signedBy('https://notchatgpt.example')])).toMatchObject({
      name: 'notchatgpt.example',
      basis: 'verified',
    });
    expect(actorOf([signedBy('https://api.openai.com/')])).toMatchObject({
      name: 'ChatGPT',
      basis: 'verified',
    });
    // A platform-verified bot is named by the name its user agent gives on
    // the list, never by the category it was verified as: Perplexity's
    // fetcher read "AI Assistant", and a bot no list names reads as unnamed.
    expect(
      actorOf([
        step({
          userAgent:
            'Mozilla/5.0 (compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)',
          verifiedBot: { category: 'AI Assistant', name: null },
        }),
      ]),
    ).toEqual({
      kind: 'agent',
      name: 'Perplexity',
      basis: 'verified',
      signedIn: false,
    });
    expect(
      actorOf([
        step({ verifiedBot: { category: 'AI Assistant', name: null } }),
        step({ userAgent: 'curl/8.7.1' }),
      ]),
    ).toEqual({
      kind: 'agent',
      name: null,
      basis: 'verified',
      signedIn: false,
    });
    // Under a credential the basis is the credential's; the name is the
    // signature's, which says more than the user agent does.
    expect(actorOf([signed('verified'), step({}, registration)])).toEqual({
      kind: 'agent',
      name: 'ChatGPT',
      basis: 'verified',
      signedIn: false,
    });
  });
});

describe('a connected app’s name', () => {
  /** One connected app's MCP call as the recorder stored it. */
  const stored = (
    client: string,
    principal: LinkageEvent['principal'],
  ): LinkageEvent =>
    ({
      id: 'e1',
      surface: 'mcp',
      kind: 'tool.call',
      resource: { serviceName: 'agentrail-api', serviceInstanceId: null },
      actor: { ...step().actor, userAgent: 'acme-agent/1.0', client },
      principal,
    }) as LinkageEvent;
  const consent = {
    kind: 'oauth_client',
    id: 'hashed-consent',
    actingUserId: 'hashed-user',
  } as const;

  // Fails if someone names a connected app by its token's client id again
  // when reading a step stored before the id had a field of its own: an app
  // on no list showed as `client_01…`, marked Verified. (The recorder's own
  // write is held by journey-recorder.integration.test.ts.)
  it.each([
    [
      'as it is stored now',
      stored('acme-agent', { ...consent, client: 'client_01KACME' }),
      'acme-agent',
    ],
    ['as it was stored before', stored('client_01KACME', consent), null],
  ])('is what it calls itself, %s', (_, event, name) => {
    expect(actorOf([actorStepOf(event, null)])).toEqual({
      kind: 'agent',
      name,
      // Its own word, which no check named; unnamed, its credential still
      // proves it an agent.
      basis: name === null ? 'verified' : 'declared',
      signedIn: true,
    });
  });
});

describe('a crawler', () => {
  const GOOGLEBOT =
    'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
  const GPTBOT =
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)';

  // Fails if a crawler is listed as an agent doing a task, by its user agent
  // or by what the edge's platform verified it as.
  it('is its own kind, by its user agent or the platform', () => {
    expect(actorOf([step({ userAgent: GPTBOT })])).toEqual({
      kind: 'crawler',
      name: 'GPTBot',
      basis: 'declared',
      signedIn: false,
    });
    expect(
      actorOf([
        step({
          userAgent: GOOGLEBOT,
          verifiedBot: { category: 'Search Engine Crawler', name: null },
        }),
      ]),
    ).toEqual({
      kind: 'crawler',
      name: 'Googlebot',
      basis: 'verified',
      signedIn: false,
    });
  });

  // Fails if a crawler's user agent is believed on its own word, or on a
  // check of someone else: anyone can write GPTBot, and a signature from
  // another company proves that company sent the call, not that the user
  // agent was OpenAI's. A check that confirms it (OpenAI's own key, or the
  // edge's platform verifying the bot) is what makes it Verified.
  it.each([
    [
      'its own operator’s signature',
      {
        signature: {
          agent: 'https://openai.com',
          keyId: 'k',
          outcome: 'verified',
        },
      },
      'verified',
    ],
    [
      'another company’s signature',
      {
        signature: {
          agent: 'https://claude.ai',
          keyId: 'k',
          outcome: 'verified',
        },
      },
      'declared',
    ],
    [
      'a signature on a host no list names',
      {
        signature: {
          agent: 'https://crawler.example.net',
          keyId: 'k',
          outcome: 'verified',
        },
      },
      'declared',
    ],
    [
      'its operator’s signature that did not check',
      {
        signature: {
          agent: 'https://openai.com',
          keyId: 'k',
          outcome: 'invalid',
        },
      },
      'declared',
    ],
    [
      'the platform naming another bot',
      { verifiedBot: { category: 'Page Preview', name: 'ClaudeBot' } },
      'declared',
    ],
    [
      'the platform verifying it, naming none',
      { verifiedBot: { category: 'Page Preview', name: null } },
      'verified',
    ],
  ] as const)('is GPTBot, %s', (_, check, basis) => {
    expect(actorOf([step({ userAgent: GPTBOT, ...check })])).toEqual({
      kind: 'crawler',
      name: 'GPTBot',
      basis,
      signedIn: false,
    });
  });

  // Fails if the platform's crawling categories stop making a crawler of a
  // bot no list names, or an assistant's or an SEO tool's category starts
  // to, a bot's own user agent included: a category the platform verified
  // says what it is.
  it.each([
    ['AI Crawler', 'crawler'],
    ['Search Engine Crawler', 'crawler'],
    ['AI Assistant', 'agent'],
    ['Search Engine Optimization', 'agent'],
  ] as const)('is one the platform verified as %s: %s', (category, kind) => {
    expect(
      actorOf([
        step({
          userAgent: 'ExampleBot/1.0',
          verifiedBot: { category, name: 'ExampleBot' },
        }),
      ]),
    ).toEqual({ kind, name: 'ExampleBot', basis: 'verified', signedIn: false });
  });

  // Fails if an assistant fetching a page for a person becomes a crawler:
  // it does a person's task, not an index's.
  it.each([
    [
      'ChatGPT-User',
      step({
        userAgent:
          'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
      }),
    ],
    ['Claude-User', step({ userAgent: 'Claude-User/1.0' })],
  ] as const)('is never %s', (_, one) => {
    expect(actorOf([one]).kind).toBe('agent');
  });

  // Fails if speaking MCP makes an agent of a crawler again. Production,
  // 2026-11-17: Amazonbot fetched `mcp.agentrail.co/mcp/readonly).`, a URL
  // with a stray ")." it found on a page, got a 404, and the first journey
  // alerts email listed it as an agent that stopped.
  it.each([
    ['a body-less GET on the MCP host', 'mcp.request'],
    ['a tool call', 'tool.call'],
  ] as const)('stays a crawler on the MCP surface: %s', (_, kind) => {
    const amazonbot = step({
      userAgent:
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amazonbot/0.1; +https://developer.amazon.com/support/amazonbot) Chrome/119.0.6045.214 Safari/537.36',
    });
    expect(actorOf([{ ...amazonbot, surface: 'mcp', kind }])).toEqual({
      kind: 'crawler',
      name: 'Amazonbot',
      basis: 'declared',
      signedIn: false,
    });
  });
});

describe('a crawler the list does not name', () => {
  const SEMRUSH =
    'Mozilla/5.0 (compatible; SemrushBot/7~bl; +http://www.semrush.test/bot.html)';

  // Fails if a crawler that says what it is in its user agent falls to
  // unknown again because the list does not name it (production, from
  // 2026-11-16: about 1,037 of 6,617 Unknown www journeys in our own
  // workspace), or is named by anything but the token it gives itself, or
  // by a guess where it gives no clean one.
  it.each([
    [SEMRUSH, 'SemrushBot'],
    [
      'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.test/robot/)',
      'AhrefsBot',
    ],
    [
      'Mozilla/5.0 (compatible; Barkrowler/0.9; +https://babbar.test/crawler)',
      'Barkrowler',
    ],
    [
      'Mozilla/5.0 (compatible; ibou-search/2.0; +https://ibou.test/crawlers.html)',
      'ibou-search',
    ],
    ['Mozilla/5.0 (compatible; CrolBot/0.1; +https://cloro.test)', 'CrolBot'],
    [
      'FlowHuntAmICited/site-audit (+https://flowhunt.test)',
      'FlowHuntAmICited',
    ],
    ['FlowHuntAmICited/backlinks (+https://flowhunt.test)', 'FlowHuntAmICited'],
    // No contact URL: its first product token calls itself a crawler.
    ['ExampleSpider/2.1', 'ExampleSpider'],
    // A browser's shape with no clean name of its own.
    [
      'Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.test/help/us/ysearch/slurp)',
      null,
    ],
  ] as const)('is a crawler, declared: %s', (userAgent, name) => {
    expect(actorOf([step({ userAgent })])).toEqual({
      kind: 'crawler',
      name,
      basis: 'declared',
      signedIn: false,
    });
  });

  // Fails if someone reads a crawler into a browser, a browser an agent
  // drives (isbot calls HeadlessChrome and Cursor's own window bots), an
  // HTTP library, an MCP client or anything else the list names, the MCP
  // fetch server's fetch for an agent's task, or a WordPress probe that put a
  // URL in its user agent.
  it.each([
    ['Mac Chrome', CHROME, 'unknown'],
    [
      'iPhone Safari',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      'unknown',
    ],
    [
      'HeadlessChrome',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
      'unknown',
    ],
    [
      'Cursor’s browser',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Cursor/3.29.15 Chrome/150.0.7871.250 Electron/43.8.4 Safari/537.36',
      'unknown',
    ],
    ['curl', 'curl/8.5.0', 'unknown'],
    ['node', 'node', 'unknown'],
    ['undici', 'undici', 'unknown'],
    ['Wget', 'Wget/1.21.4', 'unknown'],
    ['okhttp', 'okhttp/4.12.0', 'unknown'],
    ['a URL', 'http://x.com/wp-admin/install.php?step=1', 'unknown'],
    [
      'the MCP fetch server',
      'ModelContextProtocol/1.0 (User-Specified; +https://github.com/modelcontextprotocol/servers)',
      'unknown',
    ],
    ['Codex', 'codex-mcp-client/0.169.0', 'agent'],
    [
      'Claude-User',
      'Claude-User (claude-code/2.1.283; +https://support.anthropic.com/)',
      'agent',
    ],
    // Past the length the list reads, it names nothing, ChatGPT-User included.
    [
      'an overlong ChatGPT-User',
      `Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)${' '.repeat(1_024)}`,
      'unknown',
    ],
  ] as const)('is never one: %s', (_, userAgent, kind) => {
    expect(actorOf([step({ userAgent })]).kind).toBe(kind);
  });

  // Fails if a crawler's own word overrules the list, whose name and kind
  // stay the list's (`bingbot` is shown as Bingbot).
  it.each([
    [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Googlebot',
    ],
    [
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36',
      'Bingbot',
    ],
  ] as const)(
    'leaves a listed crawler its list name: %s',
    (userAgent, name) => {
      expect(actorOf([step({ userAgent })])).toEqual({
        kind: 'crawler',
        name,
        basis: 'declared',
        signedIn: false,
      });
    },
  );

  // Fails if a crawler's own word outranks a check that named who sent the
  // journey (a signature that checked, on its step or another), a person who
  // signed in or was seen on the journey's pages, or names an MCP client a
  // crawler.
  it('is no crawler beside a check, a person, or speaking MCP', () => {
    const semrush = step({ userAgent: SEMRUSH });
    const signedBy = (agent: string, userAgent = CHROME) =>
      step({
        userAgent,
        signature: { agent, keyId: 'k', outcome: 'verified' },
      });
    expect(
      actorOf([
        signedBy(
          'https://acme.example',
          'Mozilla/5.0 (compatible; AcmeAgent/1.0; +https://acme.example/agent)',
        ),
      ]),
    ).toEqual({
      kind: 'agent',
      name: 'acme.example',
      basis: 'verified',
      signedIn: false,
    });
    expect(actorOf([signedBy('https://chatgpt.com'), semrush])).toMatchObject({
      kind: 'agent',
      name: 'ChatGPT',
      basis: 'verified',
    });
    expect(
      actorOf([semrush, { ...step({}, user), kind: 'session.created' }]),
    ).toMatchObject({ kind: 'unknown', signedIn: true });
    expect(
      actorOf([
        semrush,
        { ...step({}, null, 'person'), surface: 'browser', kind: 'page.view' },
      ]),
    ).toMatchObject({ kind: 'person', basis: 'observed' });
    const contact = 'acme-agent/1.0 (+https://acme.example)';
    expect(
      actorOf([step({ userAgent: contact, client: 'acme-agent' })]),
    ).toMatchObject({ kind: 'agent', name: 'acme-agent' });
    expect(
      actorOf([
        { ...step({ userAgent: contact }), surface: 'mcp', kind: 'tool.call' },
      ]).kind,
    ).toBe('unknown');
    // An accompanying edge fetch on a journey whose client spoke MCP does not
    // turn the journey into an unlisted crawler.
    expect(
      actorOf([
        step({ userAgent: contact }),
        {
          ...step({ userAgent: contact, client: 'acme-agent' }),
          surface: 'mcp',
          kind: 'mcp.initialize',
        },
      ]),
    ).toMatchObject({ kind: 'agent', name: 'acme-agent' });
    // A POST on the MCP surface (`mcp.request`, e.g. unparsed/401 JSON-RPC) is
    // not treated as an unlisted crawler by `actorOf` or dropped by
    // `rawCrawlerOf`. A GET probe can still be labelled a crawler after linking.
    const mcpRequestEvent = (method: 'GET' | 'POST'): LinkageEvent =>
      ({
        id: `mcp-${method}`,
        surface: 'mcp',
        kind: 'mcp.request',
        resource: { serviceName: 'agentrail-api', serviceInstanceId: null },
        actor: { ...step().actor, userAgent: 'audit-bot/1.0' },
        principal: null,
        session: null,
        span: null,
        markers: { served: [], seen: [] },
        registration: null,
        http: {
          method,
          host: 'mcp.test',
          path: '/mcp',
          status: method === 'POST' ? 401 : 405,
          location: null,
          contentType: null,
          linksOut: [],
          requestBytes: null,
          responseBytes: null,
          tool: null,
        },
      }) as unknown as LinkageEvent;
    expect(actorOf([actorStepOf(mcpRequestEvent('POST'), null)]).kind).toBe(
      'unknown',
    );
    expect(rawCrawlerOf(mcpRequestEvent('POST'))).toBe('');
    expect(actorOf([actorStepOf(mcpRequestEvent('GET'), null)])).toMatchObject({
      kind: 'crawler',
      name: 'audit-bot',
    });
    expect(rawCrawlerOf(mcpRequestEvent('GET'))).toBe('');
  });
});

describe('a connected app no step names', () => {
  const consent = {
    kind: 'oauth_client',
    id: 'hashed-consent',
    actingUserId: 'hashed-user',
  } as const;

  // Fails if an operator's client metadata URL stops naming the agent where
  // nothing else does, as a call with no `initialize` on its journey on an
  // older protocol: its token checked Codex's own client. Also fails if the
  // library the call ran on (`node`, `python-httpx`) is taken for its name
  // first, which would hide the token's.
  it.each(['some-runtime/1.0', 'node', 'python-httpx/0.28.1'])(
    'is named by its token’s client, where that is an operator’s, under %s',
    (userAgent) => {
      expect(
        actorOf([
          step(
            { userAgent, client: null },
            {
              ...consent,
              client:
                'https://chatgpt.com/oauth/codex/BX7tHb-89K8_/client.json',
            },
          ),
        ]),
      ).toEqual({
        kind: 'agent',
        name: 'Codex',
        basis: 'verified',
        signedIn: true,
      });
    },
  );

  // Fails if a span's step under the recorder's service name, as agentrail-node
  // in the API sends one, is read as one the recorder stored before: its
  // client's own name would be lost, and taken for its token's client id.
  it('keeps a span step’s own client name, under any service name', () => {
    const span = {
      id: 'otel:0123456789abcdef0123456789abcdef:0123456789abcdef',
      surface: 'mcp',
      kind: 'tool.call',
      resource: { serviceName: 'agentrail-api', serviceInstanceId: null },
      actor: { ...step().actor, client: 'synthetic-mcp-host' },
      principal: consent,
    } as LinkageEvent;
    expect(actorStepOf(span, null).actor.client).toBe('synthetic-mcp-host');
  });
});

describe('a verified token beside a client’s own word', () => {
  const codexToken = {
    kind: 'oauth_client',
    id: 'hashed-consent',
    actingUserId: 'hashed-user',
    client: 'https://chatgpt.com/oauth/codex/BX7tHb-89K8_/client.json',
  } as const;

  // Fails if someone lets the name an MCP client gave itself outrank the
  // agent its checked token names: a Codex connection whose client said
  // `probe` was shown as `probe`, declared, and the alerts pass took it for
  // a scanner (`PROBE_ACTOR_NAMES`); one that said `mcp` lost its name.
  it.each(['probe', 'mcp', 'claude-code'])(
    'names the token’s agent, verified, over the client %j',
    (client) => {
      expect(
        actorOf([step({ userAgent: 'node', client }, codexToken)]),
      ).toEqual({
        kind: 'agent',
        name: 'Codex',
        basis: 'verified',
        signedIn: true,
      });
    },
  );
});

describe('personal agents', () => {
  const LINUX_CHROME = (version: number) =>
    `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Safari/537.36`;
  const signedBy = (agent: string, userAgent: string) =>
    step({ userAgent, signature: { agent, keyId: 'k', outcome: 'verified' } });

  // Fails if someone drops a personal agent's own token or key host, or lets
  // `isbot` read Manus's or Nova Act's browser as a crawler again: a person's
  // task would be shown as a crawler's, and never reach the alerts pass.
  it.each([
    [
      'Manus, by its browser’s token',
      step({ userAgent: `${LINUX_CHROME(156)}; Manus-User/1.0` }),
      { kind: 'agent', name: 'Manus', basis: 'declared' },
    ],
    [
      'Manus, signed',
      signedBy('https://api.manus.im', LINUX_CHROME(156)),
      { kind: 'agent', name: 'Manus', basis: 'verified' },
    ],
    [
      'Grok Bot, by its fetch token',
      step({ userAgent: 'Cursor-GrokBot-HTTP/1.0' }),
      { kind: 'agent', name: 'Grok Bot', basis: 'declared' },
    ],
    [
      'Grok Bot’s browser, signed by Cursor',
      signedBy('https://cursorusercontent.com', LINUX_CHROME(151)),
      { kind: 'agent', name: 'Cursor', basis: 'verified' },
    ],
    [
      'Muse, signed',
      signedBy('https://muse.ai', LINUX_CHROME(154)),
      { kind: 'agent', name: 'Muse', basis: 'verified' },
    ],
    [
      'Nova Act',
      step({ userAgent: `${LINUX_CHROME(154)} Agent-NovaAct/0.9` }),
      { kind: 'agent', name: 'Nova Act', basis: 'declared' },
    ],
    [
      'GitHub Copilot’s web fetch',
      step({ userAgent: 'GitHubCopilotRuntime-WebFetch' }),
      { kind: 'agent', name: 'GitHub Copilot', basis: 'declared' },
    ],
    [
      'OpenClaw over MCP',
      step({ userAgent: 'undici', client: 'openclaw-bundle-mcp' }),
      { kind: 'agent', name: 'OpenClaw', basis: 'declared' },
    ],
    [
      'Hermes over MCP',
      step({ userAgent: 'python-httpx/0.28.1', client: 'hermes-agent' }),
      { kind: 'agent', name: 'Hermes Agent', basis: 'declared' },
    ],
    [
      'Alexa+ over MCP',
      step({ userAgent: 'node', client: 'Alexa+ MCP Client' }),
      { kind: 'agent', name: 'Alexa+', basis: 'declared' },
    ],
  ] as const)('names %s', (_, taken, expected) => {
    expect(actorOf([taken])).toEqual({ ...expected, signedIn: false });
  });

  // Fails if someone widens a key host to an operator's apex or a word in
  // it: ShapBot's and ExaSearchBot's signatures are their crawlers', and a
  // crawler's journey shown as Parallel's or Exa's fetcher would be scored
  // as a person's task. Also fails if a plain cloud Chrome, all Instinct
  // sends and all Muse sends unsigned, is named anything: it is a person's
  // browser as often.
  it.each([
    [
      'ShapBot, signed by its crawler’s host',
      signedBy(
        'https://shapbot.parallel.ai',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ShapBot/0.1.0',
      ),
      { kind: 'crawler', name: 'ShapBot', basis: 'declared' },
    ],
    [
      'ExaSearchBot, signed by its crawler’s host',
      signedBy(
        'https://crawler.exa.ai',
        'Mozilla/5.0 (compatible; ExaSearchBot/1.0; +https://crawler.exa.ai/)',
      ),
      { kind: 'crawler', name: 'ExaSearchBot', basis: 'declared' },
    ],
    [
      'an unnamed signer on ShapBot’s host',
      signedBy('https://shapbot.parallel.ai', LINUX_CHROME(154)),
      { kind: 'agent', name: 'shapbot.parallel.ai', basis: 'verified' },
    ],
    [
      'an unnamed signer on ExaSearchBot’s host',
      signedBy('https://crawler.exa.ai', LINUX_CHROME(154)),
      { kind: 'agent', name: 'crawler.exa.ai', basis: 'verified' },
    ],
    [
      'a plain cloud Chrome (Instinct, unsigned Muse)',
      step({ userAgent: LINUX_CHROME(154) }),
      { kind: 'unknown', name: null, basis: null },
    ],
  ] as const)('never names %s as a personal agent', (_, taken, expected) => {
    expect(actorOf([taken])).toEqual({ ...expected, signedIn: false });
  });
});
