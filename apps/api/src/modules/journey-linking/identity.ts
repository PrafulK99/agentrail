import type {
  JourneyActor,
  JourneyHarnessState,
  JourneyBehaviourView,
  JourneyOperatorVia,
} from '@agentrail/contracts';
import type {
  JourneyBehaviour,
  WireRead as WireReading,
} from '../../ports/linking-engine.js';

import {
  AGENT_KINDS,
  agentNamed,
  agentOfCliAgent,
  agentOfClientId,
  agentOfUserAgent,
  operatorOf,
  signerOf,
} from '../../domain/agent-names.js';
import { actorOf, signedInOf, type ActorStep } from './actors.js';

/**
 * Who a journey is, from its proven steps alone, in one place: the list's
 * row and the journey's page are both written from what this returns, so the
 * two cannot disagree. A step joined by inference shows in the journey and names
 * nothing of it.
 *
 * Three facts are kept apart. Who walked it (`actor`): its kind, name and how
 * that is known. Who runs the agent (`operator`): what a verified signature,
 * an operator's OAuth client or a platform-verified bot proves, which is a
 * company, never a harness. Which harness made the calls (`harness`): what
 * the wire showed, what the steps declared, and what a check named, with two
 * of them on one journey kept as a state, not dropped.
 */

export interface JourneyOperator {
  /** The company; null where the platform verified a bot no list names. */
  readonly name: string | null;
  readonly via: JourneyOperatorVia;
  /** What kind of bot the platform verified it as; null for any other check. */
  readonly category: string | null;
}

export interface JourneyHarness {
  readonly state: JourneyHarnessState;
  /** The one harness a member is shown; null where mixed or in conflict. */
  readonly name: string | null;
  /**
   * Every harness it showed or said: the one where named; where mixed, each
   * that made calls; in conflict, what was declared or checked, then what the
   * wire showed.
   */
  readonly names: readonly string[];
  readonly basis: 'verified' | 'observed' | 'declared';
  /** The versions its steps gave the named harness, sorted; empty where none. */
  readonly versions: readonly string[];
  /**
   * What a wire row could read of its calls: `matched` where a row named the
   * harness or two rows matched, `no_match` where calls were read and no row
   * named one (none matched, or a row's few were outnumbered), or `not_read`
   * where no proven step was an MCP `POST` carrying its `Accept` and header
   * names (a source that sends no header names, or steps of another kind,
   * a CLI's or a page's), which is not a no.
   */
  readonly wire: 'matched' | 'no_match' | 'not_read';
  /** The harness a row was measured on, where one matched: what wrote the calls. */
  readonly row: { readonly name: string; readonly measuredOn: string } | null;
  /** Whether its steps also declared the harness a row named. */
  readonly alsoDeclared: boolean;
}

export interface JourneyIdentity {
  readonly actor: JourneyActor;
  readonly operator: JourneyOperator | null;
  readonly harness: JourneyHarness | null;
  readonly model: JourneyBehaviourView['model'];
  /**
   * Why the wire rows named its harness or named none, kept whether or not
   * any harness was named, so a journey whose calls matched no row and one
   * none of whose calls recorded its `Accept` and header names are told
   * apart; null for a journey with no MCP `POST`.
   */
  readonly wireReading: WireReading | null;
}

/** An OAuth client id that is a client metadata URL on a known operator's host. */
function operatorClient(step: ActorStep): string | null {
  const { principal } = step;
  const client = principal?.kind === 'oauth_client' ? principal.client : null;
  return client?.startsWith('https://') === true && signerOf(client) !== null
    ? client
    : null;
}

/**
 * Whether a check names this agent, rather than a credential sitting beside
 * its own word. A signature proves control of a host, so it counts only on a
 * known operator's. An OAuth client counts only where the id its token was
 * issued to is an HTTPS URL on a known operator's host: a client id elsewhere
 * is whatever its host chose to put in the path, and what a client calls
 * itself (`actor.client`) is its own text, never a token's. A registered
 * agent's credential proves the registration and says nothing of the name it
 * gave.
 */
export function checkedName(
  name: string,
  steps: readonly ActorStep[],
): boolean {
  return steps.some((step) => {
    const { signature } = step.actor;
    if (signature?.outcome === 'verified')
      return operatorOf(signature.agent) === name;
    const client = operatorClient(step);
    return client !== null && agentOfClientId(client)?.name === name;
  });
}

/** Who runs the agent, where a check says: a signature, then an OAuth client, then the platform's word. */
function operatorOfSteps(steps: readonly ActorStep[]): JourneyOperator | null {
  for (const { actor } of steps) {
    const { signature } = actor;
    if (signature?.outcome !== 'verified') continue;
    const signer = signerOf(signature.agent);
    // A signature on a host no list names proves that host's control: its
    // owner is the host, as the actor's name is.
    return {
      name:
        signer?.operator ??
        (URL.parse(signature.agent)?.hostname ?? signature.agent).toLowerCase(),
      via: 'signature',
      category: null,
    };
  }
  for (const step of steps) {
    const client = operatorClient(step);
    const signer = client === null ? null : signerOf(client);
    if (signer !== null)
      return { name: signer.operator, via: 'oauth_client', category: null };
  }
  for (const { actor } of steps) {
    if (actor.verifiedBot === null) continue;
    return {
      name:
        agentOfUserAgent(actor.userAgent, AGENT_KINDS)?.agent.operator ?? null,
      via: 'verified_bot',
      category: actor.verifiedBot.category,
    };
  }
  return null;
}

/**
 * The harnesses the steps declare, each with the versions they gave it: an
 * MCP client's name or a user agent, and on a request a customer's CLI made,
 * the agent it detected running it, with the version it read.
 */
function declaredHarnesses(
  steps: readonly ActorStep[],
): Map<string, Set<string>> {
  const declared = new Map<string, Set<string>>();
  const add = (name: string, version: string | null) => {
    const versions = declared.get(name) ?? new Set<string>();
    if (version !== null) versions.add(version);
    declared.set(name, versions);
  };
  for (const { actor, cli } of steps) {
    const detected = agentOfCliAgent(cli?.agent ?? null);
    if (detected !== null) add(detected.name, cli?.agentVersion ?? null);
    const named = agentNamed(actor.client, actor.userAgent);
    if (named?.agent.type !== 'harness') continue;
    // A name from `clientInfo` carries its version beside it, which an SDK
    // may send empty (no version, as the recorder stores one) or leave off a
    // call that is no `initialize`; then the user agent's, where it names the
    // same harness (`codex-mcp-client/0.166.0`).
    const clientVersion =
      actor.clientVersion === '' ? null : actor.clientVersion;
    const byUserAgent = agentOfUserAgent(actor.userAgent, ['harness']);
    add(
      named.agent.name,
      named.version ??
        clientVersion ??
        (byUserAgent?.agent === named.agent ? byUserAgent.version : null),
    );
  }
  return declared;
}

/** The harness an operator's OAuth client names, where one does. */
function checkedHarness(steps: readonly ActorStep[]): string | null {
  for (const step of steps) {
    const client = operatorClient(step);
    const agent = client === null ? null : agentOfClientId(client);
    if (agent?.type === 'harness') return agent.name;
  }
  return null;
}

/**
 * What a wire row could read of the calls: none read is not none matched,
 * and a row whose few calls were outnumbered named nothing, so beside a
 * declared harness it never reads as a match.
 */
function wireOf(read: JourneyBehaviour): JourneyHarness['wire'] {
  if (read.wire === null || read.wire.read === 0) return 'not_read';
  return read.wire.state === 'matched' || read.wire.state === 'mixed'
    ? 'matched'
    : 'no_match';
}

/** The versions the steps of one MCP client gave beside its name. */
function clientVersionsOf(
  steps: readonly ActorStep[],
  client: string,
): ReadonlySet<string> {
  return new Set(
    steps.flatMap(({ actor }) =>
      actor.client === client &&
      actor.clientVersion !== null &&
      actor.clientVersion !== ''
        ? [actor.clientVersion]
        : [],
    ),
  );
}

/** The first name a proven step's MCP client gave itself that the list does not know. */
function unlistedClient(steps: readonly ActorStep[]): string | null {
  for (const { actor } of steps)
    if (actor.client !== null && agentNamed(actor.client, null) === null)
      return actor.client;
  return null;
}

/** The three shapes a harness takes, over what the steps declared and the wire read. */
function harnessShapes(
  declared: ReadonlyMap<string, ReadonlySet<string>>,
  read: JourneyBehaviour,
) {
  const observed = read.harness;
  const base = {
    wire: wireOf(read),
    row:
      observed === null
        ? null
        : { name: observed.name, measuredOn: observed.measuredOn },
    alsoDeclared: observed !== null && declared.has(observed.name),
    versions: [],
  };
  return {
    named: (
      name: string,
      basis: JourneyHarness['basis'],
      versions: ReadonlySet<string> = declared.get(name) ?? new Set(),
    ): JourneyHarness => ({
      ...base,
      state: 'named',
      name,
      names: [name],
      basis,
      versions: [...versions].sort(),
    }),
    conflict: (
      claimed: string,
      behaved: string,
      basis: JourneyHarness['basis'],
    ): JourneyHarness => ({
      ...base,
      state: 'conflict',
      name: null,
      names: [claimed, behaved],
      basis,
    }),
    mixed: (
      names: readonly string[],
      basis: JourneyHarness['basis'],
    ): JourneyHarness => ({
      ...base,
      state: 'mixed',
      name: null,
      names: [...names].sort(),
      basis,
    }),
  };
}

/**
 * Whether every proven step cited as wire evidence declared a generic HTTP
 * library (`Python-urllib`, `curl`, `Go-http-client`, …). A library whose
 * header set happens to collide with a harness row behind a sorting proxy is
 * that library, not the harness.
 */
function evidenceOnlyFromLibrary(
  steps: readonly ActorStep[],
  harness: JourneyBehaviour['harness'],
): boolean {
  if (harness === null || harness.evidenceEventIds.length === 0) return false;
  const ids = new Set(harness.evidenceEventIds);
  const matched = steps.filter(
    (step) => step.id !== undefined && ids.has(step.id),
  );
  return (
    matched.length === ids.size &&
    matched.every(
      (step) => agentOfUserAgent(step.actor.userAgent, ['library']) !== null,
    )
  );
}

function observedHarness(
  steps: readonly ActorStep[],
  declared: ReadonlyMap<string, ReadonlySet<string>>,
  wireHarness: JourneyBehaviour['harness'],
  behaved: string,
  named: ReturnType<typeof harnessShapes>['named'],
): JourneyHarness | null {
  if (declared.size === 0) {
    // Its own name, on a client no list knows: the row is the library it
    // runs on, which the page says beside it.
    const own = unlistedClient(steps);
    if (own !== null)
      return named(own, 'declared', clientVersionsOf(steps, own));
    if (evidenceOnlyFromLibrary(steps, wireHarness)) return null;
  }
  return named(behaved, 'observed');
}

/** A harness the wire showed other than the one a check named; null where none. */
function otherThan(checked: string, read: JourneyBehaviour): string | null {
  const behaved = read.harness?.name ?? null;
  return (
    read.mixed?.find((name) => name !== checked) ??
    (behaved === checked ? null : behaved)
  );
}

/**
 * Which harness made the calls. A row names the HTTP library that wrote
 * them, measured on one product and one version, so it proves the library,
 * not the product: another client on that library would match it too. A
 * check outranks the wire, and the wire a declaration, where the declaration
 * is the row's own product or none; a client the list does not know that
 * matches a row is shown by its own name, with the row beside it; a known
 * harness on the other side is a conflict, shown with both names and neither
 * marked as checked. An assistant or a fetcher declared beside a harness is
 * no conflict: ChatGPT's connector running Codex is both OpenAI's. Two rows on
 * one journey are mixed, as are two harnesses declared and none observed; a
 * check beside two rows, one of them its own harness's, is mixed too, and a
 * conflict where neither is.
 */
function harnessOf(
  steps: readonly ActorStep[],
  read: JourneyBehaviour,
): JourneyHarness | null {
  const declared = declaredHarnesses(steps);
  const { named, conflict, mixed } = harnessShapes(declared, read);
  const behaved = read.harness?.name ?? null;
  const checked = checkedHarness(steps);
  if (checked !== null) {
    // The check's own harness among two rows: both made calls.
    if (read.mixed?.some((name) => name === checked) === true)
      return mixed(read.mixed, 'verified');
    const other = otherThan(checked, read);
    return other === null
      ? named(checked, 'verified')
      : conflict(checked, other, 'verified');
  }
  if (read.mixed !== null) return mixed(read.mixed, 'observed');
  if (behaved !== null) {
    const other = [...declared.keys()].find((name) => name !== behaved);
    if (other !== undefined) return conflict(other, behaved, 'observed');
    return observedHarness(steps, declared, read.harness, behaved, named);
  }
  const names = [...declared.keys()].sort();
  const [only] = names;
  if (only === undefined) return null;
  return names.length === 1
    ? named(only, 'declared')
    : mixed(names, 'declared');
}

/** Prefer a behavioural verdict. A declaration needs one consistent name across proven steps. */
function modelOf(
  steps: readonly ActorStep[],
  read: JourneyBehaviour,
): JourneyIdentity['model'] {
  if (read.model !== null)
    return { name: read.model.name, basis: 'observed', p: read.model.p };
  let name: string | undefined;
  for (const step of steps) {
    const model = step.actor.model;
    if (model === undefined) continue;
    if (model === null || (name !== undefined && name !== model)) return null;
    name = model;
  }
  return name === undefined ? null : { name, basis: 'declared' };
}

/** The journey's identity from its proven steps and what the engine read of their wire. */
export function identityOf(
  steps: readonly ActorStep[],
  read: JourneyBehaviour,
  /**
   * Every step the journey holds, inference's too: whether it was signed in
   * reads them all, as the linker's crowded-address read of signed-in
   * journeys always has (`repository.ts`, `actor_signed_in`).
   */
  every: readonly ActorStep[],
): JourneyIdentity {
  return {
    actor: {
      ...actorOf(steps, (name) => checkedName(name, steps)),
      signedIn: signedInOf(every),
    },
    operator: operatorOfSteps(steps),
    harness: harnessOf(steps, read),
    model: modelOf(steps, read),
    wireReading: read.wire,
  };
}

/** The harness the journeys list shows: the one the page shows, or none. */
export function listHarnessOf(identity: JourneyIdentity): string | null {
  const { harness } = identity;
  return harness?.state === 'named' ? harness.name : null;
}
