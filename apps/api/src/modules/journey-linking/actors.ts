import type { JourneyActor, JourneyStepDriver } from '@agentrail/contracts';
import { joinKeysOf } from '@agentrail/journey-linker';
import {
  CLI_SESSION_PREFIX,
  CONSENT_SESSION_PREFIX,
  MCP_SESSION_PREFIX,
  SESSION_IDENTIFIED,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import {
  AGENT_KINDS,
  agentNamed,
  agentOfClient,
  agentOfClientId,
  agentOfUserAgent,
  operatorOf,
  signerOf,
  type KnownAgent,
} from '../../domain/agent-names.js';
import { unlistedCrawlerOf } from '../../domain/declared-crawler.js';
import { CRAWLING_BOT_CATEGORIES } from '../../domain/known-agents.js';
import { stepCallerOf } from '../../domain/step-caller.js';

/**
 * Who walked a journey, from what its steps carry, in the journey's order:
 * who drove it, and whether a verified person's account was used on it. A
 * verified agent's credential makes the driver an agent. Without one, a
 * crawler (by its user agent, MCP client name, or a crawling category the
 * edge's platform verified) is a crawler on any surface, and so, last, is one
 * the list does not name whose user agent says it is a crawler, on a
 * journey no check names and nothing shows a person on. Else a request
 * signature that checked against the keys its agent publishes (Web Bot
 * Auth), named by the agent's own URL, or a bot the edge's platform verified
 * against its directory makes it an agent; a credential's agent is named by
 * a verified signature, or else by the steps that carry the credential,
 * never by what a step the journey merely holds beside them calls itself;
 * failing those, a browser step driven the way software drives one (no
 * pointer path before its clicks, machine-speed typing) is observed to be an
 * agent's, named by a user agent if one named it; failing that, a user agent
 * or an MCP client that names a known agent declares one, and any MCP client
 * is an agent by what it is. Else a verified person drove it, else a person
 * observed on every browser step that said anything, else nobody says, and
 * an HTTP library that named itself is kept as the name: it is a program,
 * which says nothing of who drove it. An agent acting for a person is that
 * agent, signed in; a person's session used only from `curl` is unknown,
 * signed in, since the account is known and the hand on it is not, and the
 * server's own spans under those calls, which carry no user agent, say no
 * more. So is one a sign-in or a page's own session step names and nothing
 * else says who held: an agent signs in through a browser the way a person
 * does.
 */

/** What one step says of who took it. */
export interface ActorStep extends Pick<
  LinkageEvent,
  'actor' | 'principal' | 'surface' | 'kind'
> {
  /** The event's id when known, so identity can match wire evidence steps. */
  readonly id?: string;
  /** The HTTP method when known, to tell an MCP `POST` from a crawler's `GET`. */
  readonly method?: string | null;
  /** Who drove a browser step, from how its page was used; null where nothing was observed. */
  readonly driver: JourneyStepDriver | null;
  /** What a customer's CLI said of itself on the request, its detected agent among it; absent where not read. */
  readonly cli?: LinkageEvent['cli'];
}

/**
 * A stored step as `actorOf` reads it, whichever shape it was stored in: its
 * client's own name in `actor.client`, and its token's client id, where one
 * checked it, in `principal.client`.
 */
export function actorStepOf(
  event: LinkageEvent,
  driver: JourneyStepDriver | null,
): ActorStep {
  const caller = stepCallerOf(event);
  return {
    id: event.id,
    method: event.http?.method ?? null,
    actor: { ...event.actor, client: caller.name },
    principal:
      event.principal === null
        ? null
        : { ...event.principal, client: caller.oauthClient },
    surface: event.surface,
    kind: event.kind,
    driver,
    cli: event.cli ?? null,
  };
}

/**
 * The first known agent any step names: its MCP client first, then its user
 * agent. Without `browserApps`, an app whose own browser opened the page
 * (Claude Desktop's) is passed over: it names the app, not whose hand was on
 * it.
 */
function declaredAgent(
  steps: readonly ActorStep[],
  browserApps = true,
): string | null {
  for (const { actor } of steps) {
    const named = agentNamed(actor.client, actor.userAgent);
    if (named !== null && (browserApps || !named.agent.browserApp))
      return named.agent.name;
  }
  return null;
}

/** The HTTP library a user agent names: a program anyone may run, so never an agent by itself. */
function libraryOf(userAgent: string | null): string | null {
  return agentOfUserAgent(userAgent, ['library'])?.agent.name ?? null;
}

/** The first library any step's user agent names. */
function declaredProgram(steps: readonly ActorStep[]): string | null {
  for (const { actor } of steps) {
    const named = libraryOf(actor.userAgent);
    if (named !== null) return named;
  }
  return null;
}

function onLibrary(step: ActorStep): boolean {
  return libraryOf(step.actor.userAgent) !== null;
}

/**
 * The agent a verified signature names: the host of the URL it publishes
 * its keys at, as a known signer's name where that host is one, else the
 * host itself (`crawler.example.net`). An unverified signature names
 * nothing: it is a claim.
 */
function signedName(steps: readonly ActorStep[]): string | null {
  for (const { actor } of steps) {
    if (actor.signature?.outcome !== 'verified') continue;
    const { agent } = actor.signature;
    return (
      operatorOf(agent) ?? (URL.parse(agent)?.hostname ?? agent).toLowerCase()
    );
  }
  return null;
}

/**
 * The bot the edge's platform verified, by the name it gave, else by the
 * name its user agent gives on the list. Never by its category: a Search
 * Engine Crawler is what kind of bot it is, not which.
 */
function verifiedBotName(step: ActorStep): string | null {
  const { verifiedBot, userAgent } = step.actor;
  if (verifiedBot === null) return null;
  return (
    verifiedBot.name ??
    agentOfUserAgent(userAgent, AGENT_KINDS)?.agent.name ??
    null
  );
}

/** The first MCP client any step names, whatever it calls itself. */
function firstClient(steps: readonly ActorStep[]): string | null {
  return steps.find(({ actor }) => actor.client !== null)?.actor.client ?? null;
}

/** What steps call whoever took them: an agent's own name above its library's. */
function nameInSteps(steps: readonly ActorStep[]): string | null {
  return declaredAgent(steps) ?? firstClient(steps) ?? declaredProgram(steps);
}

/**
 * Whether a check confirms what this step's user agent says it is, rather
 * than the user agent's own word: the edge's platform verified the bot (and,
 * where it named one, named this one), or the step was signed with a key its
 * own operator publishes. A signature from another company proves that
 * company sent it, and says this user agent was not its own.
 */
function confirmedAs(step: ActorStep, agent: KnownAgent): boolean {
  const { verifiedBot, signature } = step.actor;
  if (
    verifiedBot !== null &&
    (verifiedBot.name === null || verifiedBot.name === agent.name)
  )
    return true;
  return (
    signature?.outcome === 'verified' &&
    agent.operator !== null &&
    signerOf(signature.agent)?.operator === agent.operator
  );
}

/**
 * Whether a crawler the list does not name may name a journey on its own
 * word: no check named who sent it (a signature that checked, a bot the
 * edge's platform verified, whose category said what it is), and no person
 * signed in or was seen on its pages.
 */
function onlyItsOwnWord(steps: readonly ActorStep[]): boolean {
  return (
    signedName(steps) === null &&
    !signedInOf(steps) &&
    steps.every(
      ({ actor, driver }) => actor.verifiedBot === null && driver !== 'person',
    )
  );
}

/** Whether a step spoke MCP: its client named itself, it called a method, or it posted to the MCP surface. */
function speaksMcp(step: ActorStep): boolean {
  return (
    step.actor.client !== null ||
    (step.surface === 'mcp' &&
      (step.kind !== 'mcp.request' || step.method === 'POST'))
  );
}

function listedCrawlerOf({ actor }: ActorStep): KnownAgent | null {
  const client = agentOfClient(actor.client);
  if (client?.type === 'crawler') return client;
  const agent = agentOfUserAgent(actor.userAgent, AGENT_KINDS)?.agent;
  return agent?.type === 'crawler' ? agent : null;
}

/**
 * A crawler a journey's steps show: one the platform verified in a crawling
 * category, verified, named by its user agent on the list where it is there;
 * else one whose MCP client name or user agent the list types a crawler,
 * verified only where a check confirms it (`confirmedAs`), declared otherwise;
 * else, where only its own word is left (`onlyItsOwnWord`) and no step spoke
 * MCP, one whose user agent declares a crawler the list does not name
 * (`unlistedCrawlerOf`), declared, by the name it gives itself.
 */
function crawlerOf(
  steps: readonly ActorStep[],
): Pick<JourneyActor, 'kind' | 'name' | 'basis'> | null {
  for (const step of steps) {
    const category = step.actor.verifiedBot?.category;
    if (category !== undefined && CRAWLING_BOT_CATEGORIES.has(category))
      return {
        kind: 'crawler',
        name: verifiedBotName(step),
        basis: 'verified',
      };
  }
  for (const step of steps) {
    const named = listedCrawlerOf(step);
    if (named !== null)
      return {
        kind: 'crawler',
        name: named.name,
        basis: confirmedAs(step, named) ? 'verified' : 'declared',
      };
  }
  if (!onlyItsOwnWord(steps) || steps.some(speaksMcp)) return null;
  for (const step of steps) {
    const declared = unlistedCrawlerOf(step.actor.userAgent);
    if (declared !== null)
      return { kind: 'crawler', name: declared.name, basis: 'declared' };
  }
  return null;
}

function mintedEdgeSession({ surface, session }: LinkageEvent): boolean {
  if (surface !== 'edge' || session === null || session.previousId !== null)
    return false;
  const source = 'source' in session ? session.source : null;
  return (
    (source == null || source === 'ephemeral') &&
    !session.id.startsWith(CLI_SESSION_PREFIX) &&
    !session.id.startsWith(MCP_SESSION_PREFIX) &&
    !session.id.startsWith(CONSENT_SESSION_PREFIX)
  );
}

function stripServerMintedJoinKeys(event: LinkageEvent): LinkageEvent {
  const dropServerSpan =
    event.span !== null &&
    event.span.kind === 'server' &&
    event.span.parentSpanId === null &&
    event.span.subtreeSpanIds.length === 0 &&
    event.span.links.length === 0;
  return {
    ...event,
    ...(dropServerSpan ? { span: null } : {}),
    ...(mintedEdgeSession(event) ? { session: null } : {}),
    ...(event.markers.served.length === 0
      ? {}
      : { markers: { served: [], seen: event.markers.seen } }),
  };
}

/**
 * Only anonymous HTTP visits can be filtered before linking. Edge sessions
 * with no provenance retain the legacy assumption that the edge minted them.
 * A returned session or connected span is evidence the linker must see.
 */
export function rawCrawlerOf(event: LinkageEvent): string {
  if (
    (event.surface !== 'edge' && event.surface !== 'http') ||
    event.principal !== null ||
    event.registration !== null ||
    event.cli != null ||
    event.actor.client !== null ||
    event.actor.signature?.outcome === 'verified' ||
    joinKeysOf(stripServerMintedJoinKeys(event)).length > 0
  )
    return '';
  const step = actorStepOf(event, null);
  const crawler = crawlerOf([step]);
  return crawler === null
    ? ''
    : (crawler.name ?? step.actor.verifiedBot?.category ?? '');
}

/**
 * The agent a connected app's token names, where its client id is a client
 * metadata URL on a known operator's host: Codex's on chatgpt.com. What a
 * check holds, for a step that names nothing itself, as a call with no
 * `initialize` on its journey does on an older protocol.
 */
function tokenName(steps: readonly ActorStep[]): string | null {
  for (const { principal } of steps) {
    const client = principal?.kind === 'oauth_client' ? principal.client : null;
    if (
      client?.startsWith('https://') === true &&
      operatorOf(client) !== null
    ) {
      const named = agentOfClientId(client);
      if (named !== null) return named.name;
    }
  }
  return null;
}

/** Whether any of these steps was taken signed in: a person's account, or an agent acting for one. */
export function signedInOf(steps: readonly ActorStep[]): boolean {
  return steps.some(
    ({ principal }) =>
      principal !== null &&
      (principal.kind === 'user' || principal.actingUserId !== null),
  );
}

/**
 * An agent a credential proves: named by a verified signature, else by the
 * operator's client its token checked, else by the steps that carry the
 * credential, and verified only where a check names it or there is no name
 * to doubt.
 */
function credentialedActor(
  credentialed: readonly ActorStep[],
  signed: string | null,
  checked: (name: string) => boolean,
  signedIn: boolean,
): JourneyActor {
  // The operator's client its token checked, then what the agent calls
  // itself, and only then the library under it (`Node.js client`). A
  // client's own name is its word: a Codex token beside `clientInfo` `probe`
  // or `mcp` is Codex, verified, never a scanner by that word.
  const name =
    signed ??
    tokenName(credentialed) ??
    declaredAgent(credentialed) ??
    firstClient(credentialed) ??
    declaredProgram(credentialed);
  return {
    kind: 'agent',
    name,
    basis:
      name === null || signed !== null || checked(name)
        ? 'verified'
        : 'declared',
    signedIn,
  };
}

/**
 * Who walked a journey, from its proven steps. `checked` says whether a check
 * named the agent (`behaviour.ts`): a credential proves the account or the
 * consent, never the name its client gave, which stays declared unless a
 * check names it.
 */
export function actorOf(
  steps: readonly ActorStep[],
  checked: (name: string) => boolean,
): JourneyActor {
  // An app's own browser declares the app, and is read after a person's signs.
  const agent = declaredAgent(steps, false);
  // An MCP client is an agent by what it is, named or not.
  const client = firstClient(steps);
  // SDKs can call a method without `clientInfo`, which comes with `initialize`.
  // Bare curl is a command anyone can send, even with a valid MCP method.
  const spokeMcp = steps.some((step) => {
    if (step.surface !== 'mcp' || step.kind === 'mcp.request') return false;
    const library = libraryOf(step.actor.userAgent);
    return library !== null && library !== 'curl';
  });
  const program = declaredProgram(steps);
  // What an agent calls itself says more than the library it runs on.
  const name = nameInSteps(steps);
  const signedIn = signedInOf(steps);
  const observed = new Set(
    steps.flatMap(({ driver }) => (driver === null ? [] : [driver])),
  );
  const signed = signedName(steps);
  // Under a credential, a verified signature still names the agent better
  // than its user agent's own word does. That word comes from the steps with
  // the credential: `curl` on the same address, joined by inference, is no
  // part of what the credential proves.
  const credentialed = steps.filter(
    ({ principal }) => principal !== null && principal.kind !== 'user',
  );
  if (credentialed.length > 0)
    return credentialedActor(credentialed, signed, checked, signedIn);
  // A crawler does nobody's task, on the MCP surface as anywhere: Amazonbot
  // fetching a URL it found on a page under the MCP server's host is still
  // indexing. Only an MCP client that does not say it is a crawler is an
  // agent by speaking MCP.
  const crawler = crawlerOf(steps);
  if (crawler !== null) return { ...crawler, signedIn };
  const bot = steps.find(({ actor }) => actor.verifiedBot !== null);
  if (signed !== null || bot !== undefined)
    return {
      kind: 'agent',
      name: signed ?? (bot === undefined ? null : verifiedBotName(bot)),
      basis: 'verified',
      signedIn,
    };
  // A signed-in journey with person evidence can contain automation-like
  // clicks on another page. Keep their step verdicts and let person
  // evidence decide the journey unless stronger evidence identifies an agent.
  if (observed.has('agent') && (!signedIn || !observed.has('person')))
    return { kind: 'agent', name, basis: 'observed', signedIn };
  if (agent !== null || client !== null || spokeMcp)
    return { kind: 'agent', name, basis: 'declared', signedIn };
  // A library on a step of its own is a server's hop in a person's journey.
  // Used only from a library, the account says whose it was, not who held it.
  // So does a step with no user agent: a server's own span under the request
  // that carried the account (`member.login` under `curl`'s sign-in), which
  // names no client at all.
  if (
    steps.some(
      (step) =>
        step.principal?.kind === 'user' &&
        step.actor.userAgent !== null &&
        !onLibrary(step) &&
        // Whose account a session is says nothing of who holds it.
        step.kind !== 'session.created' &&
        step.kind !== SESSION_IDENTIFIED,
    )
  )
    return { kind: 'person', name: null, basis: 'verified', signedIn };
  if (observed.has('person'))
    return { kind: 'person', name: null, basis: 'observed', signedIn };
  // Nothing says a person: the app the page was opened in says what is known,
  // as its own word.
  const app = declaredAgent(steps);
  if (app !== null)
    return { kind: 'agent', name: app, basis: 'declared', signedIn };
  return { kind: 'unknown', name: program, basis: null, signedIn };
}
