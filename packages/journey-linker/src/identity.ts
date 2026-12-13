import type {
  LinkageEvent,
  ProofLink,
  RuleName,
} from '@agentrail/capture-schema';

import { LinkageInvariantError } from './errors.js';

type Principal = NonNullable<LinkageEvent['principal']>;

/** A verified principal with the hash key its ids were hashed with. */
interface Named {
  readonly hashKeyId: string | null;
  readonly principal: Principal;
}

/** A principal as `areOne` tells it apart, with the key it was hashed with. */
function principalKey({ hashKeyId, principal }: Named): string {
  return JSON.stringify([
    hashKeyId,
    principal.kind,
    principal.id,
    principal.actingUserId,
  ]);
}

/** An agent as its claims name it, with the key it was hashed with; a person is none. */
function agentKey({ hashKeyId, principal }: Named): string | null {
  return principal.kind === 'user'
    ? null
    : JSON.stringify([hashKeyId, principal.kind, principal.id]);
}

function namedOf(event: LinkageEvent): Named | null {
  return event.principal === null
    ? null
    : { hashKeyId: event.hashKeyId, principal: event.principal };
}

/** Each agent's claims, as `claimsOf` reads them from a link's evidence. */
type Claims = ReadonlyMap<string, ReadonlyMap<string, Named>>;

/**
 * Each agent's steps that show it acting for someone, among the steps that
 * make one link a proof: a session's, a trace's, a marker's two ends. An agent
 * is its person before and after the person claims it, so a link is checked
 * with its agents' claims in that evidence. A claim made elsewhere in the
 * run is no evidence for it. At most two claims each, of different people:
 * the first already makes the agent its person's, and a second already makes
 * two people.
 */
function claimsOf(events: readonly LinkageEvent[]): Claims {
  const claims = new Map<string, Map<string, Named>>();
  for (const event of events) {
    const named = namedOf(event);
    if (named?.principal.actingUserId == null) continue;
    const agent = agentKey(named);
    if (agent === null) continue;
    const found = claims.get(agent) ?? new Map<string, Named>();
    const key = principalKey(named);
    if (found.size < 2 && !found.has(key)) found.set(key, named);
    claims.set(agent, found);
  }
  return claims;
}

/**
 * Whether principals hashed with one key can all be one identity: at most
 * one person and at most one agent. A person, or an agent acting for one,
 * is that person. An agent that some principal shows acting for someone
 * stands for that person in its unclaimed uses too; one no principal shows
 * acting for anyone is a person of its own. Two agents acting for one person
 * are still two.
 */
function principalsAreOne(principals: readonly Principal[]): boolean {
  const agentOf = (principal: Principal) => `${principal.kind}:${principal.id}`;
  const claimed = new Set(
    principals.flatMap((principal) =>
      principal.kind !== 'user' && principal.actingUserId !== null
        ? [agentOf(principal)]
        : [],
    ),
  );
  const persons = new Set<string>();
  const agents = new Set<string>();
  for (const principal of principals) {
    if (principal.kind === 'user') {
      persons.add(`user:${principal.id}`);
      continue;
    }
    agents.add(agentOf(principal));
    if (principal.actingUserId !== null)
      persons.add(`user:${principal.actingUserId}`);
    else if (!claimed.has(agentOf(principal))) persons.add(agentOf(principal));
  }
  return persons.size <= 1 && agents.size <= 1;
}

/**
 * Whether a component's principals, with their agents' claims, can all be
 * one identity, among the principals hashed with each key: two values hashed
 * with different keys say nothing of each other.
 */
function areOne(
  held: ReadonlyMap<string, Named>,
  claimGroups: readonly Claims[],
): boolean {
  const all = new Map(held);
  for (const named of held.values()) {
    const agent = agentKey(named);
    if (agent === null) continue;
    for (const claims of claimGroups)
      for (const [key, claim] of claims.get(agent) ?? []) all.set(key, claim);
  }
  const byHashKey = new Map<string | null, Principal[]>();
  for (const { hashKeyId, principal } of all.values()) {
    const group = byHashKey.get(hashKeyId) ?? [];
    group.push(principal);
    byHashKey.set(hashKeyId, group);
  }
  return [...byHashKey.values()].every(principalsAreOne);
}

/**
 * Whether the verified principals these steps name can all be one identity,
 * with no claim beyond their own.
 */
export function namedAreOne(events: readonly LinkageEvent[]): boolean {
  const held = new Map<string, Named>();
  for (const event of events) {
    const named = namedOf(event);
    if (named !== null) held.set(principalKey(named), named);
  }
  return areOne(held, []);
}

/**
 * The order joining links are tried in: a trace's before a marker's, a
 * registration's, then a session's, which says only which browser or
 * connection carried a step, never whose work it was. Within a rule, links
 * are tried as their later step arrived, so a session shared by two people
 * one after the other breaks where the second is first named.
 */
const RULE_RANK: Readonly<Record<RuleName, number>> = {
  trace: 0,
  marker: 1,
  registration: 2,
  session: 3,
  trace_link: 4,
};

/** Union-find over events that also holds each set's verified principals. */
export class IdentitySets {
  readonly #parent = new Map<string, string>();
  readonly #named = new Map<string, Map<string, Named>>();

  constructor(events: readonly LinkageEvent[]) {
    for (const event of events) {
      const named = namedOf(event);
      if (named !== null)
        this.#named.set(event.id, new Map([[principalKey(named), named]]));
    }
  }

  find(id: string): string {
    let root = id;
    for (;;) {
      const parent = this.#parent.get(root) ?? root;
      if (parent === root) break;
      root = parent;
    }
    let cursor = id;
    while (cursor !== root) {
      const next = this.#parent.get(cursor) ?? root;
      this.#parent.set(cursor, root);
      cursor = next;
    }
    return root;
  }

  /**
   * Joins the sets of `a` and `b` unless their verified principals, with the
   * agents' `claims` the joining link's evidence holds, cannot be one
   * identity; whether they now share a set. A set that names no principal the
   * other lacks adds nothing to check.
   */
  join(a: string, b: string, claimGroups: readonly Claims[]): boolean {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA === rootB) return true;
    const namedA = this.#named.get(rootA);
    const namedB = this.#named.get(rootB);
    let named = namedA ?? namedB;
    if (namedA !== undefined && namedB !== undefined) {
      named = new Map([...namedA, ...namedB]);
      const addsNone = named.size === namedA.size || named.size === namedB.size;
      if (!addsNone && !areOne(named, claimGroups)) return false;
    }
    // The smaller id roots the set, so the result never depends on call order.
    const [root, child] = rootA < rootB ? [rootA, rootB] : [rootB, rootA];
    this.#parent.set(child, root);
    this.#named.delete(child);
    if (named === undefined) this.#named.delete(root);
    else this.#named.set(root, named);
    return true;
  }
}

/**
 * Joins events on their active links, never two verified principals that
 * cannot be one identity:
 * an anonymous step joins the one person its keys reach, and a key shared
 * by two people joins neither to the other, however many links apart they
 * are. A link refused is downgraded and joins nothing. `evidenceOf` names
 * the steps that make a link a proof, whose agents' claims it is checked
 * with; `events` are the steps that can join, a refused MCP transport attempt
 * never among them.
 */
export function joinOnIdentity(
  links: readonly ProofLink[],
  events: readonly LinkageEvent[],
  evidenceOf: (link: ProofLink) => readonly (readonly LinkageEvent[])[],
): { links: ProofLink[]; sets: IdentitySets } {
  const byId = new Map(events.map((event) => [event.id, event]));
  const laterOf = (link: ProofLink) => {
    const from = byId.get(link.from);
    const to = byId.get(link.to);
    if (from === undefined || to === undefined)
      throw new LinkageInvariantError(
        `Link ${link.id} names an event not in the run.`,
      );
    return from.start > to.start || (from.start === to.start && from.id > to.id)
      ? from
      : to;
  };
  const tried = links
    .filter((link) => link.status === 'active')
    .map((link) => ({ link, later: laterOf(link) }))
    .sort(
      (a, b) =>
        RULE_RANK[a.link.rule] - RULE_RANK[b.link.rule] ||
        a.later.start - b.later.start ||
        (a.later.id < b.later.id ? -1 : a.later.id > b.later.id ? 1 : 0) ||
        (a.link.id < b.link.id ? -1 : a.link.id > b.link.id ? 1 : 0),
    );
  const sets = new IdentitySets(events);
  // Links of one session or trace share their evidence group: each group's
  // claims are read once, and a rotation consults both cached maps lazily
  // only for the agents actually present in the two sets being joined.
  const claimsByGroup = new Map<readonly LinkageEvent[], Claims>();
  const claimsOfGroup = (group: readonly LinkageEvent[]): Claims => {
    const held = claimsByGroup.get(group);
    if (held !== undefined) return held;
    const claims = claimsOf(group);
    claimsByGroup.set(group, claims);
    return claims;
  };
  const claimsFor = (link: ProofLink): readonly Claims[] =>
    evidenceOf(link).map(claimsOfGroup);
  const refused = new Set<string>();
  for (const { link } of tried)
    if (!sets.join(link.from, link.to, claimsFor(link))) refused.add(link.id);
  return {
    links: links.map((link) =>
      refused.has(link.id)
        ? {
            ...link,
            checks: [
              ...link.checks,
              { name: 'single_principal', passed: false },
            ],
            status: 'downgraded',
            reason: 'single_principal',
          }
        : link,
    ),
    sets,
  };
}
