import type { BrandEntityKind } from '@agentrail/contracts';
import { hasScheme, siteHost, siteKey } from '@agentrail/contracts/site';

import type { ResolveAnswer } from '../../../prompts/brand-vaults/resolve.js';
import {
  entityIdentity,
  sourceUrl,
  type Candidate,
  type CompanyContext,
  type CurrentFact,
  type EntityRef,
} from './candidate.js';
import { normalisedName } from './lists.js';

/**
 * Whether this run's new names are things the vault already holds: code
 * first -- case, spacing, punctuation, the company's name in front, the
 * stored names and aliases -- and only the names code could not settle go to
 * one model call per kind, with the stored list and the new list side by
 * side. It replaces the pair-by-pair match question, whose pairs grew with
 * (pages × wordings)²: 1,159 Sonnet calls for Buildrunner and a 8.67 MB step
 * for Mailer's 14,337 pairs (2026-11-07/08). Pure.
 */

/** Candidate entities renamed to the stored entity each is the same as. */
export interface Resolution {
  readonly sameAs: ReadonlyMap<string, EntityRef>;
}

/** The kinds whose identity can hide behind another key, and the attributes that word them. */
const WORDED_BY: Readonly<Partial<Record<BrandEntityKind, readonly string[]>>> =
  {
    product: ['name', 'alias'],
    competitor: ['name', 'alias'],
    capability: ['job'],
    situation: ['situation'],
  };

/**
 * The two passes: lines first, so every job and situation key can
 * take its line's stored key before it is compared; then jobs and
 * situations, each only inside its own line.
 */
export const RESOLVE_PASSES = {
  lines: ['product', 'competitor'],
  jobs: ['capability', 'situation'],
} as const satisfies Record<string, readonly BrandEntityKind[]>;
export type ResolvePass = keyof typeof RESOLVE_PASSES;

const IN_A_LINE: ReadonlySet<BrandEntityKind> = new Set(RESOLVE_PASSES.jobs);

/**
 * The line a job or situation is in: its key before the `/`. Null for a
 * kind outside a line (all of its entities are compared with each other);
 * undefined for a job stored before jobs had lines, which is never compared.
 */
function lineOf(entity: EntityRef): string | null | undefined {
  if (!IN_A_LINE.has(entity.kind)) return null;
  const slash = entity.key.indexOf('/');
  return slash < 0 ? undefined : entity.key.slice(0, slash);
}

interface Named {
  readonly entity: EntityRef;
  readonly names: string[];
  readonly source: string;
}

function namedEntities(
  facts: readonly Pick<Candidate, 'entity' | 'attribute' | 'value'>[],
  sourceOf: (index: number) => string,
): Map<string, Named> {
  const byEntity = new Map<string, Named>();
  facts.forEach((fact, index) => {
    const attributes = WORDED_BY[fact.entity.kind];
    if (
      attributes === undefined ||
      !attributes.includes(fact.attribute) ||
      typeof fact.value.text !== 'string'
    )
      return;
    const id = entityIdentity(fact.entity);
    const held = byEntity.get(id) ?? {
      entity: fact.entity,
      names: [],
      source: sourceOf(index),
    };
    if (!held.names.includes(fact.value.text)) held.names.push(fact.value.text);
    byEntity.set(id, held);
  });
  return byEntity;
}

/** A name as code compares it: normalised, with the company's name in front taken off. */
function comparable(name: string, company: CompanyContext): string {
  const full = normalisedName(name);
  const prefix = normalisedName(company.name);
  return prefix !== '' && full.startsWith(prefix) && full !== prefix
    ? full.slice(prefix.length)
    : full;
}

/** One kind's names code could not settle, as the resolve question reads them. */
export interface ResolveQuestion {
  readonly kind: BrandEntityKind;
  /** The line every item of a job or situation question is in; null otherwise. */
  readonly line: string | null;
  readonly stored: readonly {
    readonly id: string;
    readonly kind: string;
    readonly name: string;
    readonly source: string;
    readonly entity: EntityRef;
  }[];
  readonly fresh: readonly {
    readonly id: string;
    readonly name: string;
    readonly source: string;
    readonly entity: EntityRef;
  }[];
}

/**
 * One pass's code matches, and per kind (and, for jobs and situations, per
 * line) the new names left over with the stored names nothing matched. A
 * new entity whose key the vault already holds is that entity and needs
 * nothing. A group with nothing stored left over asks nothing: a first fill
 * makes no call. A job or situation is compared only with stored ones of
 * its own line, and a job stored before jobs had lines with nothing.
 */
export function resolveByCode(input: {
  readonly candidates: readonly Candidate[];
  readonly current: readonly CurrentFact[];
  readonly company: CompanyContext;
  readonly pass: ResolvePass;
  /**
   * The surfaces holding a live credential (ours or a person's): stored, whether or not a
   * fact is live on them. Getting in saves a login at the bare host before
   * research has written a fact there (JobBoard's `sign_up:gigs.example.org`).
   */
  readonly credentialSurfaces: readonly EntityRef[];
}): { sameAs: [string, EntityRef][]; questions: ResolveQuestion[] } {
  const kinds: readonly BrandEntityKind[] = RESOLVE_PASSES[input.pass];
  const inPass = (entity: EntityRef) =>
    kinds.includes(entity.kind) && lineOf(entity) !== undefined;
  const live = input.current.filter(
    ({ status, entity }) => status === 'live' && inPass(entity),
  );
  const candidates = input.candidates.filter(({ entity }) => inPass(entity));
  const stored = namedEntities(live, (index) => {
    const row = live[index]?.evidence.find(({ url }) => url !== null);
    return row?.url ?? '';
  });
  const fresh = namedEntities(candidates, (index) => {
    const found = candidates[index];
    return found === undefined ? '' : (sourceUrl(found.source) ?? '');
  });
  const sameAs: [string, EntityRef][] =
    input.pass === 'lines'
      ? [
          ...sameApis(
            input.candidates,
            input.current.filter(isLive),
            input.credentialSurfaces,
          ),
          ...sameWebApps(
            input.candidates,
            input.current.filter(isLive),
            input.credentialSurfaces,
          ),
        ]
      : [];
  const matchedStored = new Set<string>();
  const left: Named[] = [];
  for (const [id, entity] of fresh) {
    if (stored.has(id)) {
      matchedStored.add(id);
      continue;
    }
    const names = new Set(
      entity.names.map((name) => comparable(name, input.company)),
    );
    const match = [...stored.values()].find(
      (held) =>
        held.entity.kind === entity.entity.kind &&
        lineOf(held.entity) === lineOf(entity.entity) &&
        held.names.some((name) => names.has(comparable(name, input.company))),
    );
    if (match === undefined) left.push(entity);
    else {
      sameAs.push([id, match.entity]);
      matchedStored.add(entityIdentity(match.entity));
    }
  }
  const questions: ResolveQuestion[] = [];
  const groups = new Map<
    string,
    { kind: BrandEntityKind; line: string | null }
  >();
  for (const { entity } of left) {
    const line = lineOf(entity) ?? null;
    groups.set(`${entity.kind} ${line ?? ''}`, { kind: entity.kind, line });
  }
  for (const { kind, line } of groups.values()) {
    const inGroup = (entity: EntityRef) =>
      entity.kind === kind && (lineOf(entity) ?? null) === line;
    const newOnes = left.filter(({ entity }) => inGroup(entity));
    const storedOnes = [...stored.values()].filter(
      ({ entity }) =>
        inGroup(entity) && !matchedStored.has(entityIdentity(entity)),
    );
    if (storedOnes.length === 0) continue;
    questions.push({
      kind,
      line,
      stored: storedOnes.map((held, index) => ({
        id: `S${String(index + 1)}`,
        kind,
        name: held.names.join(' / '),
        source: held.source,
        entity: held.entity,
      })),
      fresh: newOnes.map((entity, index) => ({
        id: `N${String(index + 1)}`,
        name: entity.names.join(' / '),
        source: entity.source,
        entity: entity.entity,
      })),
    });
  }
  return { sameAs, questions };
}

function isLive(fact: CurrentFact): boolean {
  return fact.status === 'live';
}

/**
 * Between the passes: every fresh job and situation whose line was
 * resolved to a stored line takes the stored line's key in front, so pass 2
 * compares it under the stored line. Each pair renames the fresh entity to
 * its re-prefixed key.
 */
export function linePrefixes(
  candidates: readonly Candidate[],
  lines: ReadonlyMap<string, EntityRef>,
): [string, EntityRef][] {
  const renamed = new Map<string, EntityRef>();
  for (const { entity, link } of candidates)
    for (const ref of link === null ? [entity] : [entity, link]) {
      const line = lineOf(ref);
      if (line === null || line === undefined) continue;
      const target = lines.get(entityIdentity({ kind: 'product', key: line }));
      if (target === undefined || target.key === line) continue;
      renamed.set(entityIdentity(ref), {
        kind: ref.kind,
        key: `${target.key}${ref.key.slice(line.length)}`,
      });
    }
  return [...renamed];
}

/**
 * The run's whole resolution from its two passes: pass 1's renames (lines,
 * competitors, and the re-prefixed jobs and situations), each followed
 * through pass 2's, which name re-prefixed keys.
 */
export function bothPasses(
  first: readonly (readonly [string, EntityRef])[],
  second: readonly (readonly [string, EntityRef])[],
): [string, EntityRef][] {
  const then = new Map(second);
  const whole = new Map<string, EntityRef>(second);
  for (const [id, target] of first)
    whole.set(id, then.get(entityIdentity(target)) ?? target);
  return [...whole];
}

/**
 * API entities on one host that are one API: an OpenAPI description keys its
 * API by the server URL (`api.context.dev/v1`) and the profile by the host
 * it names (`api.context.dev`), and context.dev's first fill stored both
 * (2026-11-09). A host with at most one keyed path is one API, kept under
 * the stored key when the vault holds exactly one, else under the path's:
 * the base URL requests go to. A host with two paths (`/v1` and `/v2`), two
 * different base URLs stated (an OpenAPI server per operation group: every
 * operation runs on its own server; the same URL stated under the stored
 * host key and the reader's path key is one), or two protocols
 * (GitHub's REST `api.github.com` and its GraphQL `api.github.com/graphql`)
 * is left as it is.
 */
function sameApis(
  candidates: readonly Candidate[],
  live: readonly CurrentFact[],
  held: readonly EntityRef[],
): [string, EntityRef][] {
  const protocols = apiValues(
    [...live, ...candidates],
    'api_protocol',
    (value) => value.protocol,
  );
  const baseUrls = apiValues([...live, ...candidates], 'base_url', (value) =>
    typeof value.url === 'string' ? siteKeyOf(value.url) : undefined,
  );
  return sameOnOneHost('api', candidates, live, held, [protocols, baseUrls]);
}

/**
 * Web apps on one host that are one web app, and the same for sign-up
 * pages: getting in keys the surface it signed in at by its host
 * (`mailer.example.com`), and research by the URL a model cited
 * (`mailer.example.com/login`). By `sameApis`' rule, so whichever was written first
 * keeps its key and the other is renamed onto it; with neither stored, the
 * path's key. Two paths on one host stay apart, as two APIs do.
 */
function sameWebApps(
  candidates: readonly Candidate[],
  live: readonly CurrentFact[],
  held: readonly EntityRef[],
): [string, EntityRef][] {
  return [
    ...sameOnOneHost('web_app', candidates, live, held, []),
    ...sameOnOneHost('sign_up', candidates, live, held, []),
    // Research's exact readers key an MCP server by its full URL and the
    // profile by host and path: one server, compared by site key (scheme
    // and `www.` aside). One host can serve two MCP servers on two paths
    // (Agentrail's `/mcp` and `/mcp/readonly`), so each path is one server
    // of its own.
    ...sameOnOneHost('mcp_server', candidates, live, held, [], {
      byPath: true,
    }),
  ];
}

/**
 * One kind's fresh keys renamed to the key their host's entities go under,
 * when they are one entity (`oneHostKey`). Keys are on one host when their
 * `siteHost` is one (scheme, case, port and `www.` aside). An entity holding
 * a live credential is stored even with no live fact, so research's key is
 * renamed onto the one getting in saved the login on, and the login stays
 * where the record reads it.
 */
function sameOnOneHost(
  kind: BrandEntityKind,
  candidates: readonly Candidate[],
  live: readonly CurrentFact[],
  held: readonly EntityRef[],
  /** Attributes the keys must not state two values of. */
  apart: readonly ReadonlyMap<string, ReadonlySet<unknown>>[],
  /**
   * Each path on a host is an entity of its own, compared by site key; a
   * host-only key joins its host's one path, and stays alone when the host
   * has more than one.
   */
  { byPath = false }: { readonly byPath?: boolean } = {},
): [string, EntityRef][] {
  const credentialed = new Set(
    held.filter((entity) => entity.kind === kind).map(({ key }) => key),
  );
  const stored = new Set([...keysOf(kind, live), ...credentialed]);
  const fresh = keysOf(kind, candidates);
  const hosts = new Map<string, Set<string>>();
  for (const key of [...stored, ...fresh])
    hosts.set(
      hostOfKey(key),
      (hosts.get(hostOfKey(key)) ?? new Set()).add(key),
    );
  return [...hosts]
    .flatMap(([host, group]) =>
      (byPath ? pathGroups(host, group) : [group]).map(
        (keys) => [host, keys] as const,
      ),
    )
    .flatMap(([host, group]) => {
      const target = oneHostKey(host, group, stored, credentialed, apart);
      if (target === undefined) return [];
      return [...group]
        .filter((key) => key !== target && fresh.has(key))
        .map((key): [string, EntityRef] => [
          entityIdentity({ kind, key }),
          { kind, key: target },
        ]);
    });
}

// A key that names no host (a model's stray text) is compared as written,
// on a host of its own.
const hostOfKey = (key: string): string => siteHost(key) ?? key;
const siteKeyOf = (key: string): string => siteKey(key) ?? key;

/**
 * One host's keys split by site key: `mcp.agentrail.co/mcp` and
 * `https://mcp.agentrail.co/mcp` are one group,
 * `https://mcp.agentrail.co/mcp/readonly` another. A host-only key goes with
 * the host's one path; beside two paths it cannot say which, so it is left
 * out and stays its own.
 */
function pathGroups(
  host: string,
  group: ReadonlySet<string>,
): ReadonlySet<string>[] {
  const paths = new Set(
    [...group].map(siteKeyOf).filter((path) => path !== host),
  );
  if (paths.size <= 1) return [group];
  return [...paths].map(
    (path) => new Set([...group].filter((key) => siteKeyOf(key) === path)),
  );
}

function keysOf(
  kind: BrandEntityKind,
  facts: readonly { readonly entity: EntityRef }[],
): Set<string> {
  return new Set(
    facts
      .filter(({ entity }) => entity.kind === kind)
      .map(({ entity }) => entity.key),
  );
}

/** Each API key's stated values of one attribute: its protocols, its base URLs. */
function apiValues(
  facts: readonly Pick<Candidate, 'entity' | 'attribute' | 'value'>[],
  attribute: string,
  read: (value: Candidate['value']) => unknown,
): Map<string, Set<unknown>> {
  const values = new Map<string, Set<unknown>>();
  for (const fact of facts)
    if (fact.entity.kind === 'api' && fact.attribute === attribute)
      values.set(
        fact.entity.key,
        (values.get(fact.entity.key) ?? new Set()).add(read(fact.value)),
      );
  return values;
}

/** The key one host's entities go under, when they are one entity. */
function oneHostKey(
  host: string,
  group: ReadonlySet<string>,
  stored: ReadonlySet<string>,
  /** The stored keys holding a live credential (ours or a person's). */
  credentialed: ReadonlySet<string>,
  /** Attributes the keys must not state two values of: protocol, base URL. */
  apart: readonly ReadonlyMap<string, ReadonlySet<unknown>>[],
): string | undefined {
  const keys = [...group];
  const stated = (values: ReadonlyMap<string, ReadonlySet<unknown>>) =>
    new Set(keys.flatMap((key) => [...(values.get(key) ?? [])])).size;
  if (apart.some((values) => stated(values) > 1)) return undefined;
  // Compared by site key: `https://mcp.gigs.example.org/mcp` and
  // `mcp.gigs.example.org/mcp` are one path.
  const paths = keys.filter((key) => siteKeyOf(key) !== host);
  if (keys.length < 2 || new Set(paths.map(siteKeyOf)).size > 1)
    return undefined;
  const storedHere = keys.filter((key) => stored.has(key));
  // The entity holding our login wins, research's key stored beside it or
  // not (JobBoard on argus-d1), so research's facts move onto the entity
  // `attemptAccess` reads the login from.
  const holding = storedHere.filter((key) => credentialed.has(key));
  if (holding.length === 1) return holding[0];
  // An MCP server keeps its full URL over a host-and-path key, stored or
  // not: plugin connector checks call the key as the server's address
  // (`plugin-registry-service.ts`). Other kinds' keys have no scheme.
  const full = keys.filter(hasScheme);
  if (full.length === 1) return full[0];
  if (storedHere.length === 1) return storedHere[0];
  return paths[0];
}

/**
 * A resolve answer read by its ids: each "same" renames the new entity to
 * the stored one; "new", "unsure", an unknown id or a missing answer keep the
 * new entity its own. The answer names the new name by `new_id` (the
 * research-models test's fix: a field named `new` was read as the answer).
 */
export function readResolveAnswer(
  question: ResolveQuestion,
  answer: ResolveAnswer,
): [string, EntityRef][] {
  const stored = new Map(question.stored.map((item) => [item.id, item.entity]));
  const fresh = new Map(question.fresh.map((item) => [item.id, item.entity]));
  return answer.answers.flatMap(
    ({ new_id: newId, answer: said, stored: storedId }) => {
      const entity = fresh.get(newId);
      const target = storedId === null ? undefined : stored.get(storedId);
      return said === 'same' && entity !== undefined && target !== undefined
        ? [[entityIdentity(entity), target] as [string, EntityRef]]
        : [];
    },
  );
}

/** The stored entity a fresh one was resolved to, or the entity itself. */
export function resolvedEntity(
  entity: EntityRef,
  sameAs: ReadonlyMap<string, EntityRef>,
): EntityRef {
  return sameAs.get(entityIdentity(entity)) ?? entity;
}

/** The candidates with every renamed entity, as the entity or as a link. */
export function applyResolution(
  candidates: readonly Candidate[],
  sameAs: ReadonlyMap<string, EntityRef>,
): Candidate[] {
  const rename = (entity: EntityRef) => resolvedEntity(entity, sameAs);
  return candidates.map((candidate) => ({
    ...candidate,
    entity: rename(candidate.entity),
    link: candidate.link ? rename(candidate.link) : null,
  }));
}
