import {
  RULE_NAMES,
  isMcpTransportDiagnostic,
  journeyIdOf,
  parseMarker,
  type Journey,
  type JourneyEvent,
  type LinkCheck,
  type Linkage,
  type LinkageConfig,
  type LinkageEvent,
  type OrderEdge,
  type ProofLink,
  type RuleName,
  type RuleQuality,
} from '@agentrail/capture-schema';

import { CONSENT_IDLE_MS, DEFAULT_LINKAGE_CONFIG } from './config.js';
import {
  DuplicateEventError,
  DuplicateSpanError,
  LinkageInvariantError,
  MixedTenantError,
} from './errors.js';
import { joinOnIdentity, namedAreOne } from './identity.js';
import {
  canRotate,
  isDaySession,
  registrationIdsOf,
  rotatedFrom,
} from './keys.js';

export interface LinkInput {
  readonly tenant: string;
  readonly events: readonly LinkageEvent[];
}

/** JSON with every object's keys sorted: equal content, equal text. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  return value === undefined ? 'null' : JSON.stringify(value);
}

/** Earlier start first; the id breaks a tie, so the order never depends on input order. */
function byStartThenId(a: LinkageEvent, b: LinkageEvent): number {
  if (a.start !== b.start) return a.start - b.start;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** Each event once; a second delivery of the same content is the same event. */
function uniqueEvents(input: LinkInput): LinkageEvent[] {
  const byId = new Map<string, { event: LinkageEvent; text: string }>();
  for (const event of input.events) {
    if (event.tenant !== input.tenant)
      throw new MixedTenantError(
        `Event ${event.id} belongs to another tenant than the one being linked.`,
      );
    const text = canonical(event);
    const held = byId.get(event.id);
    if (held === undefined) byId.set(event.id, { event, text });
    else if (held.text !== text)
      throw new DuplicateEventError(
        `Two different events carry the id ${event.id}.`,
      );
  }
  return [...byId.values()].map(({ event }) => event).sort(byStartThenId);
}

const spanKey = (traceId: string, spanId: string) =>
  JSON.stringify([traceId, spanId]);

/** Who holds each span: an event's own span, then the spans it reported beneath it. */
function spanOwners(events: readonly LinkageEvent[]) {
  const own = new Map<string, LinkageEvent>();
  const beneath = new Map<string, LinkageEvent>();
  for (const event of events) {
    if (event.span === null) continue;
    const key = spanKey(event.span.traceId, event.span.spanId);
    const held = own.get(key);
    if (held !== undefined)
      throw new DuplicateSpanError(
        `Events ${held.id} and ${event.id} both claim span ${event.span.spanId}.`,
      );
    own.set(key, event);
  }
  for (const event of events) {
    if (event.span === null) continue;
    for (const spanId of event.span.subtreeSpanIds) {
      const key = spanKey(event.span.traceId, spanId);
      if (!beneath.has(key)) beneath.set(key, event);
    }
  }
  return (traceId: string, spanId: string, except: LinkageEvent) => {
    const key = spanKey(traceId, spanId);
    const found = own.get(key) ?? beneath.get(key);
    return found === undefined || found.id === except.id ? undefined : found;
  };
}

class Links {
  readonly byId = new Map<string, ProofLink>();
  /** The steps that make each link a proof, whose agents' claims it is checked with. */
  readonly evidence = new Map<string, readonly (readonly LinkageEvent[])[]>();

  add(link: {
    readonly rule: RuleName;
    readonly from: string;
    readonly to: string;
    readonly causal: boolean;
    readonly identifier: string;
    readonly checks: readonly LinkCheck[];
    readonly status: ProofLink['status'];
    readonly reason: string | null;
    readonly lane: number | null;
    readonly evidence: readonly (readonly LinkageEvent[])[];
  }): void {
    // Content-anchored: the same link in a re-run keeps its id.
    const id = JSON.stringify([
      link.rule,
      link.from,
      link.to,
      link.identifier,
      link.lane,
    ]);
    if (this.byId.has(id)) return;
    const { evidence, ...proof } = link;
    this.byId.set(id, { id, ...proof, p: null, evidence: null });
    this.evidence.set(id, evidence);
  }

  evidenceOf(link: ProofLink): readonly (readonly LinkageEvent[])[] {
    const evidence = this.evidence.get(link.id);
    if (evidence === undefined)
      throw new LinkageInvariantError(`Link ${link.id} was never added.`);
    return evidence;
  }
}

/** Events grouped by each value a key function names, every group in event order. */
function groupsBy(
  events: readonly LinkageEvent[],
  valuesOf: (event: LinkageEvent) => readonly string[],
): Map<string, LinkageEvent[]> {
  const groups = new Map<string, LinkageEvent[]>();
  for (const event of events)
    for (const value of valuesOf(event)) {
      const group = groups.get(value);
      if (group === undefined) groups.set(value, [event]);
      else group.push(event);
    }
  return groups;
}

/**
 * A key shared by several events: chained in order, each with the next.
 * Where `endsWhenIdle` names the key, a step that starts more than
 * `CONSENT_IDLE_MS` after the latest end before it is not chained: an
 * earlier step can outlast a later one, so the step before is not always
 * the last that ended.
 */
function chainShared(
  links: Links,
  rule: 'session' | 'registration',
  events: readonly LinkageEvent[],
  valuesOf: (event: LinkageEvent) => readonly string[],
  endsWhenIdle: (value: string) => boolean = () => false,
): void {
  for (const [value, group] of groupsBy(events, valuesOf)) {
    const idleEnds = endsWhenIdle(value);
    let activeUntil = -Infinity;
    for (let at = 1; at < group.length; at += 1) {
      const from = group[at - 1];
      const to = group[at];
      if (from === undefined || to === undefined) continue;
      activeUntil = Math.max(activeUntil, from.end ?? from.start);
      if (idleEnds && to.start - activeUntil > CONSENT_IDLE_MS) continue;
      links.add({
        rule,
        from: from.id,
        to: to.id,
        causal: false,
        identifier: value,
        checks: [{ name: `shared_${rule}`, passed: true }],
        status: 'active',
        reason: null,
        lane: null,
        evidence: [group],
      });
    }
  }
}

/** Only a cookie can rotate. Verify the claims of both visits before joining. */
function rotationLinks(
  links: Links,
  sessions: ReadonlyMap<string, readonly LinkageEvent[]>,
): void {
  for (const [sessionId, members] of sessions) {
    const first = members.find((event) => rotatedFrom(event) !== null);
    if (first === undefined) continue;
    const previousId = rotatedFrom(first);
    if (previousId === null) continue;
    const before = sessions.get(previousId);
    const previous = before?.at(-1);
    if (
      before === undefined ||
      previous === undefined ||
      previous.session === null ||
      !canRotate(previous.session)
    )
      continue;
    links.add({
      rule: 'session',
      from: previous.id,
      to: first.id,
      causal: false,
      identifier: `${previousId}>${sessionId}`,
      checks: [{ name: 'session_rotation', passed: true }],
      status: 'active',
      reason: null,
      lane: null,
      evidence: [before, members],
    });
  }
}

class UnionFind {
  readonly #parent = new Map<string, string>();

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

  union(a: string, b: string): void {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA === rootB) return;
    // The smaller id roots the set, so the result never depends on call order.
    if (rootA < rootB) this.#parent.set(rootB, rootA);
    else this.#parent.set(rootA, rootB);
  }
}

/** When the earliest of these events starts and the latest ends, in one pass. */
function spanOfEvents(events: readonly LinkageEvent[]) {
  let first = Infinity;
  let last = -Infinity;
  for (const event of events) {
    first = Math.min(first, event.start);
    last = Math.max(last, event.start, event.end ?? event.start);
  }
  return { first, last };
}

/** Whether a trace stays within its bounds and names one identity; else its links join nothing. */
function traceBound(group: readonly LinkageEvent[], config: LinkageConfig) {
  const { first, last } = spanOfEvents(group);
  const tooManySteps = group.length > config.trace.maxSteps;
  const tooLong = last - first > config.trace.maxDurationMs;
  // Check all principals together. A trace naming two people has leaked
  // context, so none of its links counts as proof.
  const onePrincipal = namedAreOne(group);
  const checks: LinkCheck[] = [
    { name: 'max_steps', passed: !tooManySteps },
    { name: 'max_duration', passed: !tooLong },
    { name: 'single_principal', passed: onePrincipal },
  ];
  const reason = tooManySteps
    ? 'trace_too_many_steps'
    : tooLong
      ? 'trace_too_long'
      : onePrincipal
        ? null
        : 'single_principal';
  const status: ProofLink['status'] = reason === null ? 'active' : 'downgraded';
  return { checks, reason, status };
}

function traceLinks(
  links: Links,
  events: readonly LinkageEvent[],
  config: LinkageConfig,
  ownerOf: ReturnType<typeof spanOwners>,
): number {
  let missingParents = 0;
  const traces = groupsBy(events, (event) =>
    event.span === null ? [] : [event.span.traceId],
  );
  for (const [traceId, group] of traces) {
    const { checks, reason, status } = traceBound(group, config);
    const local = new UnionFind();
    for (const event of group) {
      const parentSpanId = event.span?.parentSpanId ?? null;
      if (event.span === null || parentSpanId === null) continue;
      const parent = ownerOf(traceId, parentSpanId, event);
      if (parent === undefined) {
        if (!event.span.publicEntry) missingParents += 1;
        continue;
      }
      local.union(parent.id, event.id);
      links.add({
        rule: 'trace',
        from: parent.id,
        to: event.id,
        causal: true,
        identifier: parentSpanId,
        checks,
        status,
        reason,
        lane: null,
        evidence: [group],
      });
    }
    // The rest of the trace, one request after another: one trace is one journey.
    for (let at = 1; at < group.length; at += 1) {
      const from = group[at - 1];
      const to = group[at];
      if (from === undefined || to === undefined) continue;
      if (local.find(from.id) === local.find(to.id)) continue;
      local.union(from.id, to.id);
      links.add({
        rule: 'trace',
        from: from.id,
        to: to.id,
        causal: false,
        identifier: traceId,
        checks,
        status,
        reason,
        lane: null,
        evidence: [group],
      });
    }
  }
  return missingParents;
}

function traceLinkLinks(
  links: Links,
  events: readonly LinkageEvent[],
  ownerOf: ReturnType<typeof spanOwners>,
): void {
  for (const event of events) {
    if (event.span === null) continue;
    for (const linked of event.span.links) {
      const named = ownerOf(linked.traceId, linked.spanId, event);
      if (named === undefined) continue;
      links.add({
        rule: 'trace_link',
        from: named.id,
        to: event.id,
        causal: true,
        identifier: linked.spanId,
        checks: [{ name: 'linked_span', passed: true }],
        status: 'directional',
        reason: null,
        lane: null,
        evidence: [[named, event]],
      });
    }
  }
}

function markerLinks(
  links: Links,
  events: readonly LinkageEvent[],
  config: LinkageConfig,
): { invalidMarkers: number; unmatchedMarkers: number } {
  let invalidMarkers = 0;
  let unmatchedMarkers = 0;
  const served = new Map<string, LinkageEvent | 'duplicate'>();
  for (const event of events) {
    for (const marker of event.markers.served) {
      const parsed = parseMarker(marker.value);
      // Served markers carry a bare base token (never a lane suffix) and must
      // have a unique source event to constitute a causal proof.
      if (!parsed.valid || parsed.link !== null) {
        invalidMarkers += 1;
        continue;
      }
      const existing = served.get(parsed.base);
      if (existing === undefined) {
        served.set(parsed.base, event);
      } else if (existing !== event) {
        served.set(parsed.base, 'duplicate');
      }
    }
  }
  for (const seer of events) {
    for (const value of seer.markers.seen) {
      const parsed = parseMarker(value);
      if (!parsed.valid) {
        invalidMarkers += 1;
        continue;
      }
      const server = served.get(parsed.base);
      if (
        server === undefined ||
        server === 'duplicate' ||
        server.id === seer.id ||
        server.start >= seer.start
      ) {
        unmatchedMarkers += 1;
        continue;
      }
      const gapMs = seer.start - (server.end ?? server.start);
      const withinGap = gapMs <= config.marker.maxJourneyGapMs;
      links.add({
        rule: 'marker',
        from: server.id,
        to: seer.id,
        causal: true,
        identifier: parsed.base,
        checks: [{ name: 'max_journey_gap', passed: withinGap }],
        status: withinGap ? 'active' : 'downgraded',
        reason: withinGap ? null : 'marker_gap',
        lane: parsed.link,
        evidence: [[server, seer]],
      });
    }
  }
  return { invalidMarkers, unmatchedMarkers };
}

function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Whether `to` reaches `from` already: adding from→to would close a cycle. */
function reaches(
  graph: ReadonlyMap<string, ReadonlySet<string>>,
  start: string,
  target: string,
): boolean {
  const seen = new Set<string>([start]);
  const stack = [start];
  for (;;) {
    const at = stack.pop();
    if (at === undefined) return false;
    if (at === target) return true;
    for (const next of graph.get(at) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
  }
}

type Placement = { readonly p: number; readonly via: string | null };

/** Where each member stands: breadth first from the anchor over the joining links, by link id. */
function placementsOf(
  anchorId: string,
  joining: readonly ProofLink[],
): Map<string, Placement> {
  const neighbours = new Map<string, ProofLink[]>();
  for (const link of joining)
    for (const end of [link.from, link.to]) {
      const held = neighbours.get(end);
      if (held === undefined) neighbours.set(end, [link]);
      else held.push(link);
    }
  const placed = new Map<string, Placement>([[anchorId, { p: 1, via: null }]]);
  const queue = [anchorId];
  for (let at = 0; at < queue.length; at += 1) {
    const current = queue[at];
    const from = current === undefined ? undefined : placed.get(current);
    if (current === undefined || from === undefined) continue;
    for (const link of neighbours.get(current) ?? []) {
      const other = link.from === current ? link.to : link.from;
      if (placed.has(other)) continue;
      placed.set(other, {
        p: 1,
        via: link.id,
      });
      queue.push(other);
    }
  }
  return placed;
}

/** Each causal link once, from its cause to its effect. */
function causalEdges(inside: readonly ProofLink[]): Map<string, Set<string>> {
  const edges = new Map<string, Set<string>>();
  for (const link of inside) {
    if (!link.causal || link.status === 'downgraded') continue;
    if (link.from === link.to) continue;
    const held = edges.get(link.from);
    if (held === undefined) edges.set(link.from, new Set([link.to]));
    else held.add(link.to);
  }
  return edges;
}

/** Whether these edges hold no cycle: every node drains in a topological pass. */
function isAcyclic(edges: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  const waiting = new Map<string, number>();
  for (const [from, targets] of edges) {
    if (!waiting.has(from)) waiting.set(from, 0);
    for (const target of targets)
      waiting.set(target, (waiting.get(target) ?? 0) + 1);
  }
  const ready = [...waiting].flatMap(([id, count]) =>
    count === 0 ? [id] : [],
  );
  let drained = 0;
  for (let next = ready.pop(); next !== undefined; next = ready.pop()) {
    drained += 1;
    for (const target of edges.get(next) ?? []) {
      const left = (waiting.get(target) ?? 0) - 1;
      waiting.set(target, left);
      if (left === 0) ready.push(target);
    }
  }
  return drained === waiting.size;
}

/**
 * The causal links that point forward. Almost always they hold no cycle, and
 * all are kept in one pass; where they do, each is added in link id order and
 * one that would close a cycle is left out and counted.
 */
function forwardLinks(inside: readonly ProofLink[]) {
  const all = causalEdges(inside);
  if (isAcyclic(all)) return { forward: all, causalCycles: 0 };
  let causalCycles = 0;
  const forward = new Map<string, Set<string>>();
  for (const link of inside) {
    if (!link.causal || link.status === 'downgraded') continue;
    if (link.from === link.to || forward.get(link.from)?.has(link.to)) continue;
    if (reaches(forward, link.to, link.from)) {
      causalCycles += 1;
      continue;
    }
    const held = forward.get(link.from);
    if (held === undefined) forward.set(link.from, new Set([link.to]));
    else held.add(link.to);
  }
  return { forward, causalCycles };
}

/** A binary min-heap of events, earlier start first, then id. */
class EventHeap {
  readonly #items: LinkageEvent[] = [];

  push(event: LinkageEvent): void {
    const items = this.#items;
    items.push(event);
    let at = items.length - 1;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      const above = items[parent];
      if (above === undefined || byStartThenId(above, event) <= 0) break;
      items[at] = above;
      at = parent;
    }
    items[at] = event;
  }

  pop(): LinkageEvent | undefined {
    const items = this.#items;
    const top = items[0];
    const last = items.pop();
    if (top === undefined || last === undefined || items.length === 0)
      return top;
    let at = 0;
    for (;;) {
      const left = at * 2 + 1;
      const right = left + 1;
      let smallest = last;
      let to = at;
      const leftItem = items[left];
      const rightItem = items[right];
      if (leftItem !== undefined && byStartThenId(leftItem, smallest) < 0) {
        smallest = leftItem;
        to = left;
      }
      if (rightItem !== undefined && byStartThenId(rightItem, smallest) < 0) {
        smallest = rightItem;
        to = right;
      }
      if (to === at) break;
      items[at] = smallest;
      at = to;
    }
    items[at] = last;
    return top;
  }
}

/** Members in an order every forward link agrees with, earlier start first otherwise. */
function sequenceOf(
  members: readonly LinkageEvent[],
  forward: ReadonlyMap<string, ReadonlySet<string>>,
): LinkageEvent[] {
  const byId = new Map(members.map((event) => [event.id, event]));
  const waiting = new Map(members.map((event) => [event.id, 0]));
  for (const targets of forward.values())
    for (const target of targets)
      waiting.set(target, (waiting.get(target) ?? 0) + 1);
  const ready = new EventHeap();
  for (const event of members)
    if (waiting.get(event.id) === 0) ready.push(event);
  const sequence: LinkageEvent[] = [];
  for (let next = ready.pop(); next !== undefined; next = ready.pop()) {
    sequence.push(next);
    for (const target of forward.get(next.id) ?? []) {
      const left = (waiting.get(target) ?? 0) - 1;
      waiting.set(target, left);
      const event = byId.get(target);
      if (left === 0 && event !== undefined) ready.push(event);
    }
  }
  return sequence;
}

const MAX_CARTESIAN_LAYER_EDGES = 64;

/** Layers of concurrent members and the edges between consecutive layers. */
function orderOf(
  sequence: readonly LinkageEvent[],
  forward: ReadonlyMap<string, ReadonlySet<string>>,
): Journey['order'] {
  const incoming = new Map<string, Set<string>>();
  for (const [from, targets] of forward) {
    for (const to of targets) {
      let sources = incoming.get(to);
      if (sources === undefined) {
        sources = new Set<string>();
        incoming.set(to, sources);
      }
      sources.add(from);
    }
  }
  const touchesLayer = (eventId: string, layerIds: ReadonlySet<string>) => {
    for (const src of incoming.get(eventId) ?? []) {
      if (layerIds.has(src)) return true;
    }
    for (const dst of forward.get(eventId) ?? []) {
      if (layerIds.has(dst)) return true;
    }
    return false;
  };
  const layers: LinkageEvent[][] = [];
  let currentLayerIds = new Set<string>();
  for (const event of sequence) {
    const layer = layers.at(-1);
    const head = layer?.[0];
    if (
      layer === undefined ||
      head?.start !== event.start ||
      touchesLayer(event.id, currentLayerIds)
    ) {
      layers.push([event]);
      currentLayerIds = new Set([event.id]);
    } else {
      layer.push(event);
      currentLayerIds.add(event.id);
    }
  }
  const edges: OrderEdge[] = [];
  for (let at = 1; at < layers.length; at += 1) {
    const prev = layers[at - 1] ?? [];
    const curr = layers[at] ?? [];
    if (prev.length * curr.length <= MAX_CARTESIAN_LAYER_EDGES) {
      for (const from of prev) {
        for (const to of curr) {
          edges.push({
            from: from.id,
            to: to.id,
            basis:
              forward.get(from.id)?.has(to.id) === true ? 'causal' : 'time',
          });
        }
      }
    } else {
      const currIds = new Set(curr.map((event) => event.id));
      let hasRepresentative = false;
      for (const from of prev) {
        for (const target of forward.get(from.id) ?? []) {
          if (currIds.has(target)) {
            edges.push({ from: from.id, to: target, basis: 'causal' });
            hasRepresentative = true;
          }
        }
      }
      if (
        !hasRepresentative &&
        prev[0] !== undefined &&
        curr[0] !== undefined
      ) {
        edges.push({ from: prev[0].id, to: curr[0].id, basis: 'time' });
      }
    }
  }
  return {
    layers: layers.map((layer) => layer.map((event) => event.id)),
    edges,
  };
}

function journeyOf(
  members: readonly LinkageEvent[],
  /** The links with both ends among the members. */
  inside: readonly ProofLink[],
): { journey: Journey; causalCycles: number } {
  const anchor = members.find((event) => event.principal !== null);
  const anchorEvent = anchor ?? members[0];
  if (anchorEvent === undefined)
    throw new LinkageInvariantError('A journey was made with no event.');
  const placed = placementsOf(
    anchorEvent.id,
    inside.filter((link) => link.status === 'active'),
  );
  const { forward, causalCycles } = forwardLinks(inside);
  const sequence = sequenceOf(members, forward);
  const events: JourneyEvent[] = sequence.map((event) => {
    const placement = placed.get(event.id);
    if (placement === undefined)
      throw new LinkageInvariantError(
        `Event ${event.id} is in a journey nothing joins it to.`,
      );
    return { eventId: event.id, state: 'proven', ...placement };
  });
  return {
    journey: {
      id: journeyIdOf(anchorEvent.id),
      anchor: {
        eventId: anchorEvent.id,
        basis: anchor === undefined ? 'earliest' : 'principal',
      },
      events,
      order: orderOf(sequence, forward),
    },
    causalCycles,
  };
}

function qualityOf(links: readonly ProofLink[]): RuleQuality[] {
  return RULE_NAMES.map((rule) => {
    let active = 0;
    let directional = 0;
    const downgraded: Record<string, number> = {};
    for (const link of links) {
      if (link.rule !== rule) continue;
      if (link.status === 'active') active += 1;
      else if (link.status === 'directional') directional += 1;
      else {
        const reason = link.reason ?? 'unknown';
        downgraded[reason] = (downgraded[reason] ?? 0) + 1;
      }
    }
    return { rule, version: 1, active, directional, downgraded };
  });
}

/**
 * Links one tenant's steps into journeys on the correlation keys they carry,
 * and nothing else: a span and its parent, the rest of their trace, a
 * session, a marker served and later seen, an agent registration. Every link
 * is a proof; a span link orders two steps and never joins them. No link
 * joins two verified principals that cannot be one identity, read with the
 * agents' claims of its own session, trace or marker; a trace naming two
 * people joins nothing. A session with no idle timeout of its own breaks
 * after `CONSENT_IDLE_MS` idle. Only cookies rotate. A refused MCP transport
 * attempt joins nothing and claims nothing. The same events, in any order and with any identical duplicate, give the same
 * linkage, so stored members linked again with a late step land in the
 * journey they share a key with.
 */
export function linkJourneys(
  input: LinkInput,
  config: LinkageConfig = DEFAULT_LINKAGE_CONFIG,
): Linkage {
  const events = uniqueEvents(input);
  const window = spanOfEvents(events);
  // A refused MCP transport attempt stays a record of its own: it holds no
  // span another step is parented to, and supplies no proof.
  const activity = events.filter((event) => !isMcpTransportDiagnostic(event));
  const ownerOf = spanOwners(activity);
  const links = new Links();
  const missingParents = traceLinks(links, activity, config, ownerOf);
  traceLinkLinks(links, activity, ownerOf);
  const sessionOf = (event: LinkageEvent) =>
    event.session === null ? [] : [event.session.id];
  chainShared(links, 'session', activity, sessionOf, isDaySession);
  rotationLinks(links, groupsBy(activity, sessionOf));
  chainShared(links, 'registration', activity, registrationIdsOf);
  const markers = markerLinks(links, activity, config);
  // Only activity can join, or supply a claim: a refused MCP transport attempt
  // is put in a journey of its own below, with every event.
  const { links: allLinks, sets } = joinOnIdentity(
    [...links.byId.values()].sort((a, b) => compareIds(a.id, b.id)),
    activity,
    (link) => links.evidenceOf(link),
  );
  const components = groupsBy(events, (event) => [sets.find(event.id)]);
  // Each component's own links, found once: a link between two components
  // (one that orders and never joins) belongs to neither.
  const linksByComponent = new Map<string, ProofLink[]>();
  for (const link of allLinks) {
    const root = sets.find(link.from);
    if (root !== sets.find(link.to)) continue;
    const held = linksByComponent.get(root);
    if (held === undefined) linksByComponent.set(root, [link]);
    else held.push(link);
  }
  let causalCycles = 0;
  const journeys = [...components]
    .map(([root, members]) => {
      const made = journeyOf(members, linksByComponent.get(root) ?? []);
      causalCycles += made.causalCycles;
      return made.journey;
    })
    .sort((a, b) => compareIds(a.id, b.id));

  return {
    run: {
      tenant: input.tenant,
      config,
      eventCount: events.length,
      windowStart: events.length === 0 ? 0 : window.first,
      windowEnd: events.length === 0 ? 0 : window.last,
    },
    links: allLinks,
    journeys,
    inference: null,
    ambiguities: [],
    quality: {
      rules: qualityOf(allLinks),
      invalidMarkers: markers.invalidMarkers,
      unmatchedMarkers: markers.unmatchedMarkers,
      missingParents,
      causalCycles,
      clockOffsets: [],
    },
  };
}
