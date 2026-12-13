import {
  BRAND_SURFACE_KINDS,
  type BrandFactOrigin,
} from '@agentrail/contracts';

import {
  entityIdentity,
  type AttemptCheckScope,
  factIdentity,
  type Candidate,
  type CandidateSource,
  type CurrentEvidence,
  type CurrentFact,
  type EntityRef,
  type Finding,
} from './candidate.js';
import { heldKey, type HeldKey } from './gaps.js';
import { oneNamePerEntity } from './names.js';
import { isJobSurface } from './lists.js';
import { isPersonFact } from './person.js';
import { oneStatementPerThing } from './repeats.js';
import type { BrandRejectionReason } from './verifier.js';

/**
 * Turns one run's verified candidates and the workspace's current facts into
 * writes. A fact is live or deleted (decided 2026-11-07): what passed the
 * checks goes live at once, what failed is never written, and a research
 * fact stands only while today's research would still produce it (`gone`). A person's fact is never changed by
 * research, and a value a person deleted is never brought back. Pure: the
 * research service writes the result in one transaction.
 */

export interface VerifiedCandidate {
  readonly candidate: Candidate;
  readonly rejection: BrandRejectionReason | null;
}

export interface DecideInput {
  readonly candidates: readonly VerifiedCandidate[];
  /** Every fact, live and deleted, with its evidence. */
  readonly current: readonly CurrentFact[];
  /**
   * What this run asked, as `codeChecked`, `modelChecked`,
   * `researchChecked` and `attemptChecked` keys. A source counts as checked for a fact only when
   * this run asked it about that fact; one not here (unread, blocked, not
   * asked, its question dropped or its provider failed) deletes nothing.
   */
  readonly checked: ReadonlySet<string>;
  /**
   * On a full run (`first_fill`, `weekly`, `admin`), what today's research
   * reads, asked or not, as `readsProvider`, `readsPage`, `unreached`,
   * `readsDocument` and `unread` keys: a source of a live research fact that
   * is not among them is one today's research no longer reads (`retired`).
   * Null on any other run, which reads only some sources and retires none.
   */
  readonly reads: ReadonlySet<string> | null;
  /**
   * Live research facts that fail today's checks (`storedRejection`,
   * `rejectedPackages`), by id: deleted unless this run finds them again.
   */
  readonly failing: ReadonlySet<string>;
  /**
   * The names each company, product and competitor's own site uses, as
   * `ownSiteName` keys: the name that wins (names.ts).
   */
  readonly ownSiteNames: ReadonlySet<string>;
  /** Keys that live workflows use outside the vault. */
  readonly workflowProductKeys: ReadonlySet<string>;
}

/** A code reader of `origin` ran on the document at `url` this run. */
export function codeChecked(origin: BrandFactOrigin, url: string): string {
  return `code ${origin} ${url}`;
}

/** The page at `url` was extracted, and answered, for a point that states `held`. */
export function modelChecked(url: string, held: HeldKey): string {
  return `model ${url} ${held}`;
}

/**
 * The page at `url` was answered for `held`, but only about the facts of
 * `owner`: a product (its jobs) or a job's capability (its steps). Another
 * product's or job's facts on the same page are not checked by it.
 */
export function modelCheckedFor(
  url: string,
  held: HeldKey,
  owner: EntityRef,
): string {
  return `model ${url} ${held} ${entityIdentity(owner)}`;
}

/**
 * The checked keys with each `modelCheckedFor` owner the run resolved to a
 * stored entity (`sameAs`, by fresh identity) named as the stored one, as
 * the candidates are: the stored facts are the stored owner's.
 */
export function resolvedChecked(
  checked: readonly string[],
  sameAs: ReadonlyMap<string, EntityRef>,
): string[] {
  return checked.map((key) => {
    const parts = key.split(' ');
    const owner = parts[3];
    const stored = owner === undefined ? undefined : sameAs.get(owner);
    return parts.length === 4 &&
      (parts[0] === 'model' || parts[0] === 'research') &&
      stored !== undefined
      ? [...parts.slice(0, 3), entityIdentity(stored)].join(' ')
      : key;
  });
}

/**
 * The reads keys with each `readsProviderFor` owner the run resolved to a
 * stored entity named as the stored one: a line or situation the run named
 * afresh and resolve matched to a stored one is the stored one's question,
 * so its stored values are not retired as no longer asked.
 */
export function resolvedReads(
  reads: readonly string[],
  sameAs: ReadonlyMap<string, EntityRef>,
): string[] {
  return reads.map((key) => {
    const parts = key.split(' ');
    const owner = parts[4];
    const stored = owner === undefined ? undefined : sameAs.get(owner);
    return parts.length === 5 &&
      parts[0] === 'reads' &&
      parts[1] === 'research' &&
      stored !== undefined
      ? [...parts.slice(0, 4), entityIdentity(stored)].join(' ')
      : key;
  });
}

/**
 * An attempt of this scope had the chance to see its values this run, so
 * a value an earlier attempt of the same scope reported and this one did
 * not state is retired.
 */
export function attemptChecked(scope: AttemptCheckScope): string {
  return `attempt ${scope.kind} ${scope.productKey ?? '-'} ${scope.capabilityKey ?? '-'} ${scope.surface ?? '-'}`;
}

/** `provider` answered this run's question about the fact kind that states `held`. */
export function researchChecked(provider: string, held: HeldKey): string {
  return `research ${provider} ${held}`;
}

/**
 * A full run put `provider` the question about the fact kind that states
 * `held`, whether or not it answered.
 */
export function readsProvider(provider: string, held: HeldKey): string {
  return `reads research ${provider} ${held}`;
}

/**
 * `provider` answered this run's question about one line or situation
 * (`owner`), so it checked only that owner's facts that state `held`: line B's failed question and line A's
 * answered one do not share a key.
 */
export function researchCheckedFor(
  provider: string,
  held: HeldKey,
  owner: EntityRef,
): string {
  return `research ${provider} ${held} ${entityIdentity(owner)}`;
}

/**
 * A full run put `provider` the question about one line or situation
 * (`owner`) for the facts that state `held`, whether or not it answered.
 */
export function readsProviderFor(
  provider: string,
  held: HeldKey,
  owner: EntityRef,
): string {
  return `reads research ${provider} ${held} ${entityIdentity(owner)}`;
}

/**
 * A full run's list or help question reads the page at `url` for the facts
 * that state `held`: asked, or standing on its stored answer because the
 * page did not change, answered or not.
 */
export function readsPage(url: string, held: HeldKey): string {
  return `reads model ${url} ${held}`;
}

/**
 * A full run's question that states `held` could not run, so which pages it
 * reads is not known (a question it follows failed, or found no pages): no
 * model source of a fact that states `held` is retired by this run.
 */
export function unreached(held: HeldKey): string {
  return `reads model * ${held}`;
}

/** A full run asked for the public document at `url`, read or not. */
export function readsDocument(url: string): string {
  return `reads document ${url}`;
}

/** A full run asked for the public document at `url` and could not read it. */
export function unread(url: string): string {
  return `unread ${url}`;
}

export interface FactInsert {
  readonly finding: Finding;
  readonly sources: readonly CandidateSource[];
}

export interface FactMove {
  readonly factId: string;
  readonly to: 'live' | 'deleted';
}

export interface DeciderWrites {
  /** Every entity a write names; the repository inserts the missing ones. */
  readonly entities: readonly EntityRef[];
  /** New live facts. */
  readonly inserts: readonly FactInsert[];
  /** Research's own facts deleted, or brought back when found again. */
  readonly moves: readonly FactMove[];
  /** New sources on existing facts, never one the fact already has. */
  readonly evidence: readonly {
    readonly factId: string;
    readonly source: CandidateSource;
  }[];
}

const CODE_READ: ReadonlySet<BrandFactOrigin> = new Set([
  'file',
  'registry',
  'page',
]);

/**
 * One evidence row per fact and source, as the unique index counts them: a
 * public capture, a private document, or a run. A provider citing a page is
 * that page's capture.
 */
function sourceKey(source: CandidateSource): string {
  switch (source.kind) {
    case 'capture':
    case 'research':
      return `capture:${source.captureId}`;
    case 'private':
      return `private:${source.url}:${source.sha256}`;
    case 'run':
      return `run:${source.simulationRunId}`;
    case 'attempt':
      return `attempt:${source.attemptId}`;
  }
}

function evidenceKey(evidence: CurrentEvidence): string | null {
  if (evidence.captureId !== null) return `capture:${evidence.captureId}`;
  if (evidence.privateUrl !== null && evidence.privateSha256 !== null) {
    return `private:${evidence.privateUrl}:${evidence.privateSha256}`;
  }
  if (evidence.simulationRunId !== null) {
    return `run:${evidence.simulationRunId}`;
  }
  if (evidence.attemptId !== null) return `attempt:${evidence.attemptId}`;
  return null;
}

function uniqueSources(
  sources: readonly CandidateSource[],
  taken: ReadonlySet<string> = new Set(),
): CandidateSource[] {
  const seen = new Set(taken);
  const kept: CandidateSource[] = [];
  for (const source of sources) {
    const key = sourceKey(source);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(source);
  }
  return kept;
}

/** The writes as they are collected, group by group. */
interface Writes {
  readonly entities: Map<string, EntityRef>;
  readonly inserts: FactInsert[];
  readonly moves: FactMove[];
  readonly evidence: { factId: string; source: CandidateSource }[];
}

/** One fact's passing candidates this run. */
interface Group {
  readonly first: Candidate;
  readonly sources: CandidateSource[];
}

function groupCandidates(candidates: readonly Candidate[]): Map<string, Group> {
  const groups = new Map<string, Group>();
  for (const candidate of candidates) {
    const identity = factIdentity(candidate);
    const group = groups.get(identity);
    if (group) group.sources.push(candidate.source);
    else
      groups.set(identity, { first: candidate, sources: [candidate.source] });
  }
  return groups;
}

/**
 * The row research weighs for each value: the live one when there is one,
 * else a deleted one, a person's deletion first. The database holds at most
 * one live row per value, and any number of deleted ones.
 */
function currentByIdentity(
  current: readonly CurrentFact[],
): Map<string, CurrentFact> {
  const rank = (fact: CurrentFact) =>
    fact.status === 'live' ? 0 : isPersonFact(fact) ? 1 : 2;
  const byIdentity = new Map<string, CurrentFact>();
  for (const fact of current) {
    const identity = factIdentity(fact);
    const held = byIdentity.get(identity);
    if (held === undefined || rank(fact) < rank(held))
      byIdentity.set(identity, fact);
  }
  return byIdentity;
}

function insertNew(group: Group, writes: Writes): void {
  const { entity, attribute, value, link } = group.first;
  writes.entities.set(entityIdentity(entity), entity);
  if (link) writes.entities.set(entityIdentity(link), link);
  writes.inserts.push({
    finding: { entity, attribute, value, link },
    sources: uniqueSources(group.sources),
  });
}

function updateExisting(
  existing: CurrentFact,
  group: Group,
  writes: Writes,
): void {
  const person = isPersonFact(existing);
  // A value a person deleted stays deleted: research writes nothing.
  if (existing.status === 'deleted' && person) return;
  const taken = new Set(
    existing.evidence.flatMap((row) => {
      const key = evidenceKey(row);
      return key === null ? [] : [key];
    }),
  );
  for (const source of uniqueSources(group.sources, taken))
    writes.evidence.push({ factId: existing.id, source });
  // A value research deleted and found again is live again, on its row.
  if (existing.status === 'deleted')
    writes.moves.push({ factId: existing.id, to: 'live' });
}

/** What this run asked, and whose facts each fact is, for `modelCheckedFor`. */
interface Asked {
  readonly checked: ReadonlySet<string>;
  readonly reads: ReadonlySet<string> | null;
  readonly failing: ReadonlySet<string>;
  /**
   * The fact's own entity, its link, and what the entity's own live link
   * facts point at (a job's products, a competitor's lines).
   */
  readonly owners: (fact: CurrentFact) => readonly EntityRef[];
  /** What the fact's entity's own live link facts point at. */
  readonly linked: (fact: CurrentFact) => readonly EntityRef[];
}

function askedOf(
  input: Pick<DecideInput, 'checked' | 'reads' | 'failing' | 'current'>,
): Asked {
  const { checked, reads, failing, current } = input;
  const links = new Map<string, EntityRef[]>();
  for (const fact of current)
    if (fact.status === 'live' && fact.link !== null) {
      const key = entityIdentity(fact.entity);
      links.set(key, [...(links.get(key) ?? []), fact.link]);
    }
  const linked = (fact: CurrentFact) =>
    links.get(entityIdentity(fact.entity)) ?? [];
  return {
    checked,
    reads,
    failing,
    linked,
    owners: (fact) => [
      fact.entity,
      ...(fact.link === null ? [] : [fact.link]),
      ...linked(fact),
    ],
  };
}

/** Whether this run asked the evidence row's source about this fact. */
function sourceChecked(
  fact: CurrentFact,
  row: CurrentEvidence,
  asked: Asked,
): boolean {
  const { checked } = asked;
  const held = heldKey(fact.entity.kind, fact.attribute);
  if (row.origin === 'research') {
    const { provider } = row;
    if (provider === null) return false;
    if (checked.has(researchChecked(provider, held))) return true;
    const scoped = (owner: EntityRef) =>
      checked.has(researchCheckedFor(provider, held, owner));
    // A link is its far end's (a competitor's link to the line asked); any
    // other fact is its entity's (a situation's wording), or, when its
    // entity was not asked about, every line its entity links to: a
    // competitor's name stands while one line's question failed, since its
    // link to that line still stands.
    if (fact.link !== null) return scoped(fact.link) || scoped(fact.entity);
    const lines = asked.linked(fact);
    return scoped(fact.entity) || (lines.length > 0 && lines.every(scoped));
  }
  // An attempt's value is asked again only by a later attempt of the same
  // scope that could have seen it: one that ended done or located, not made
  // because the surface does not offer the job, or an exploring attempt
  // that covered its surface.
  if (row.origin === 'attempt')
    return (
      row.attemptScope !== null && checked.has(attemptChecked(row.attemptScope))
    );
  if (row.url === null) return false;
  if (row.origin === 'model') {
    const url = row.url;
    return (
      checked.has(modelChecked(url, held)) ||
      asked
        .owners(fact)
        .some((owner) => checked.has(modelCheckedFor(url, held, owner)))
    );
  }
  if (CODE_READ.has(row.origin))
    return checked.has(codeChecked(row.origin, row.url));
  return false;
}

/**
 * Whether a full run's research no longer reads the evidence row's source
 * for this fact at all, so it can never state the fact again:
 * - a provider's answer, when this run did not put that provider the
 *   question about the fact's kind (only competitors are asked every run;
 *   any other kind only while no source of our own holds it);
 * - a model's answer on a public page, when no list or help question this
 *   run reads that page for the fact's kind, unless the page could not be
 *   read or the question that would read it could not run;
 * - a code reader's on a public document, when this run did not ask for
 *   the document.
 * A private document (GitHub, Wikidata), an agent run and a person are
 * never retired: no full run reads all of them.
 */
function retired(
  fact: CurrentFact,
  row: CurrentEvidence,
  reads: ReadonlySet<string>,
  asked: Pick<Asked, 'linked'>,
): boolean {
  const held = heldKey(fact.entity.kind, fact.attribute);
  if (row.origin === 'research') {
    const { provider } = row;
    if (provider === null || reads.has(readsProvider(provider, held)))
      return false;
    // Still read while a question about its line or situation was put: a
    // link's far end, else its entity or any line its entity links to.
    const owners =
      fact.link !== null
        ? [fact.link, fact.entity]
        : [fact.entity, ...asked.linked(fact)];
    return !owners.some((owner) =>
      reads.has(readsProviderFor(provider, held, owner)),
    );
  }
  if (row.captureId === null || row.url === null) return false;
  if (row.origin === 'model')
    return (
      !reads.has(readsPage(row.url, held)) &&
      !reads.has(unreached(held)) &&
      !reads.has(unread(row.url))
    );
  return CODE_READ.has(row.origin) && !reads.has(readsDocument(row.url));
}

// A live research fact stands only while today's research would still
// produce it. It is deleted when it fails today's checks (`failing`), or
// when each of its sources was asked about it this run and no longer states
// it, or is one today's research no longer reads (`retired`). A source that
// was asked but couldn't be read, had its question dropped or whose provider
// failed deletes nothing.
function gone(fact: CurrentFact, asked: Asked): boolean {
  if (fact.status !== 'live') return false;
  if (isPersonFact(fact) || fact.evidence.length === 0) return false;
  if (asked.failing.has(fact.id)) return true;
  const { reads } = asked;
  return fact.evidence.every(
    (row) =>
      sourceChecked(fact, row, asked) ||
      (reads !== null && retired(fact, row, reads, asked)),
  );
}

/**
 * A link stands only beside something that says what is at its far end:
 * another fact this run keeps, or one still live.
 * - A surface's link to its owner: a package the verifier rejected leaves no
 *   entity behind holding only its link (parcelbox-sh.example's `sdk cli:parcelbox`, a
 *   research provider's identifier whose registry package failed the
 *   link-back check, 2026-11-09).
 * - A job's `done_on` and `serves`: Mailer's "send an
 *   email" listed as done on `sdk npm:mailer` is written without that surface
 *   when the verifier rejected the package.
 */
function withoutBareLinks(
  passing: readonly Candidate[],
  current: readonly CurrentFact[],
  asked: Asked,
): Candidate[] {
  const described = new Set<string>();
  for (const fact of [
    ...passing,
    ...current.filter((fact) => !gone(fact, asked) && fact.status === 'live'),
  ])
    if (fact.attribute !== 'belongs_to')
      described.add(entityIdentity(fact.entity));
  return passing.filter((candidate) => {
    if (candidate.attribute === 'done_on' || candidate.attribute === 'serves')
      return (
        candidate.link !== null && described.has(entityIdentity(candidate.link))
      );
    return (
      candidate.attribute !== 'belongs_to' ||
      !SURFACE_KINDS.has(candidate.entity.kind) ||
      described.has(entityIdentity(candidate.entity))
    );
  });
}

const SURFACE_KINDS: ReadonlySet<string> = new Set(BRAND_SURFACE_KINDS);

/**
 * A job's `done_on` to documentation or a sign-up page: never a place a job
 * is done (`isJobSurface`). Checkpoint 5 (2026-11-21) stored thirteen of
 * Buildrunner's jobs on a line's docs page; research neither writes such a
 * link nor keeps one it wrote, and a person's stands.
 */
function onNoJobSurface(fact: Pick<Finding, 'attribute' | 'link'>): boolean {
  return (
    fact.attribute === 'done_on' &&
    fact.link !== null &&
    SURFACE_KINDS.has(fact.link.kind) &&
    !isJobSurface(fact.link.kind as (typeof BRAND_SURFACE_KINDS)[number])
  );
}

/**
 * A sign-up surface keyed on documentation (`jobboard.example/docs/getting-
 * started`): a docs page is never a sign-up surface, whoever named it.
 * Checkpoint 5 (2026-11-21) gave JobBoard a second sign-up surface on its
 * getting-started docs beside `jobboard.example/api/members`, and with it a
 * second getting-started workflow and its asks. Research neither writes a
 * fact on or to one nor keeps one it wrote; a person's stands.
 */
function onDocsSignUp(fact: Pick<Finding, 'entity' | 'link'>): boolean {
  return [fact.entity, fact.link].some(
    (entity) =>
      entity !== null && entity.kind === 'sign_up' && isDocsAddress(entity.key),
  );
}

/** A host-and-path key on documentation: a `docs.` host or a docs segment. */
function isDocsAddress(key: string): boolean {
  const slash = key.indexOf('/');
  const host = slash === -1 ? key : key.slice(0, slash);
  const path = slash === -1 ? '' : key.slice(slash);
  return host.startsWith('docs.') || /\/(docs|documentation)(\/|$)/i.test(path);
}

/** Research never writes, and does not keep, a fact here (a person's stands). */
function noResearchFact(fact: Pick<Finding, 'attribute' | 'entity' | 'link'>) {
  return onNoJobSurface(fact) || onDocsSignUp(fact);
}

/**
 * A refresh can stop finding a product's name while a workflow or surface
 * still uses its key. Keep that name until the dependency is gone or the
 * same key has a replacement name.
 */
function retainReferencedProductNames(
  input: DecideInput,
  writes: Writes,
  deleted: Set<string>,
): void {
  const restored = new Set(writes.moves.map(({ factId }) => factId));
  const surviving = [
    ...input.current.filter(
      (fact) =>
        !deleted.has(fact.id) &&
        (fact.status === 'live' || restored.has(fact.id)),
    ),
    ...writes.inserts.map(({ finding }) => finding),
  ];
  const referenced = new Set(input.workflowProductKeys);
  const named = new Set<string>();
  for (const fact of surviving) {
    if (fact.entity.kind === 'product' && fact.attribute === 'name')
      named.add(fact.entity.key);
    if (
      fact.attribute === 'belongs_to' &&
      fact.link?.kind === 'product' &&
      SURFACE_KINDS.has(fact.entity.kind)
    )
      referenced.add(fact.link.key);
  }
  for (const fact of input.current) {
    if (
      fact.status === 'live' &&
      fact.entity.kind === 'product' &&
      fact.attribute === 'name' &&
      referenced.has(fact.entity.key) &&
      !named.has(fact.entity.key) &&
      deleted.delete(fact.id)
    )
      named.add(fact.entity.key);
  }
}

export function decide(input: DecideInput): DeciderWrites {
  const asked = askedOf(input);
  const passing = withoutBareLinks(
    input.candidates.flatMap(({ candidate, rejection }) =>
      rejection === null && !noResearchFact(candidate) ? [candidate] : [],
    ),
    input.current,
    asked,
  );
  const named = oneNamePerEntity({
    candidates: passing,
    current: input.current,
    ownSiteNames: input.ownSiteNames,
    removed: (fact) => gone(fact, asked),
  });
  const merged = oneStatementPerThing({
    candidates: named.candidates,
    current: input.current,
  });
  const groups = groupCandidates(merged.candidates);
  const current = currentByIdentity(input.current);
  const writes: Writes = {
    entities: new Map(),
    inserts: [],
    moves: [],
    evidence: [],
  };

  for (const [identity, group] of groups) {
    const existing = current.get(identity);
    if (existing === undefined) insertNew(group, writes);
    else updateExisting(existing, group, writes);
  }
  const deleted = new Set([
    ...named.superseded,
    ...merged.superseded,
    ...input.current
      .filter(
        (fact) =>
          fact.status === 'live' && noResearchFact(fact) && !isPersonFact(fact),
      )
      .map(({ id }) => id),
  ]);
  for (const [identity, fact] of current) {
    // Found again this run: still stated.
    if (groups.has(identity)) continue;
    if (gone(fact, asked)) deleted.add(fact.id);
  }
  retainReferencedProductNames(input, writes, deleted);
  for (const factId of deleted) writes.moves.push({ factId, to: 'deleted' });

  return {
    entities: [...writes.entities.values()],
    inserts: writes.inserts,
    moves: writes.moves,
    evidence: writes.evidence,
  };
}
