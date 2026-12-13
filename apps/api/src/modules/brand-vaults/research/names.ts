import type { Candidate, CurrentFact, EntityRef } from './candidate.js';
import { entityIdentity } from './candidate.js';
import { aliasScope } from './extraction.js';
import { isPersonFact as person } from './person.js';
import { isLegalName } from './lists.js';

/**
 * One name per company, product and competitor (decided 2026-11-07): `name`
 * holds one value and every other name research finds is an `alias`. Names
 * that differ only in case are one name. The name that wins is the one the
 * thing's own site uses: the company's homepage for the company and its
 * products, the competitor's homepage for a competitor. Buildrunner's main
 * product had four names ("Managed runners for GitHub Actions", "Runners",
 * "Buildrunner Managed Runners", "Managed runners") and its company two
 * ("Buildrunner", "Buildrunner Software Inc"), each waiting for a person.
 * Pure: decide applies it to the run's passing candidates.
 */

const NAMED_KINDS: ReadonlySet<string> = new Set([
  'company',
  'product',
  'competitor',
]);

/**
 * The key `ownSiteNames` holds for a name the entity's own site uses, in the
 * site's own spelling: the winner is spelt the way the site spells it.
 */
export function ownSiteName(entity: EntityRef, text: string): string {
  return `${entityIdentity(entity)} ${text}`;
}

export interface NamedCandidates {
  /**
   * The candidates with each named entity's names settled: the winning name
   * in the winner's spelling, every other name an alias, aliases in one
   * spelling each, and an alias that is the name dropped.
   */
  readonly candidates: Candidate[];
  /** Live research facts the settled names replace: decide deletes them. */
  readonly superseded: string[];
}

function textOf(value: Readonly<Record<string, unknown>>): string | null {
  return typeof value.text === 'string' ? value.text : null;
}

/** Spellings of one name, by how often each was seen. */
type Spellings = Map<string, number>;

function add(spellings: Spellings, text: string, by = 1): void {
  spellings.set(text, (spellings.get(text) ?? 0) + by);
}

/** The most-seen spelling, the first alphabetically on a tie. */
function mostSeen(spellings: Spellings): string | undefined {
  return [...spellings].sort(
    ([a, x], [b, y]) => y - x || a.localeCompare(b),
  )[0]?.[0];
}

interface NameGroup {
  readonly lower: string;
  /** Every spelling the run found, counted per candidate. */
  readonly found: Spellings;
  /** The spellings the entity's own site uses. */
  readonly ownSite: Spellings;
  /** The spelling of a live fact holding this name, if one does. */
  live: string | undefined;
}

/**
 * The winning name: never a legal name while another name is found; then one the entity's own site uses, then the name the
 * vault already holds, then the one the run found most, then the shorter,
 * then the first alphabetically. It is spelt as the own site spells it, else
 * as the run spelt it most, else as the vault holds it.
 */
function winningName(groups: readonly NameGroup[]): string | undefined {
  const count = (spellings: Spellings) =>
    [...spellings.values()].reduce((total, seen) => total + seen, 0);
  const [winner] = [...groups].sort(
    (a, b) =>
      Number(isLegalName(a.lower)) - Number(isLegalName(b.lower)) ||
      Number(b.ownSite.size > 0) - Number(a.ownSite.size > 0) ||
      Number(b.live !== undefined) - Number(a.live !== undefined) ||
      count(b.found) - count(a.found) ||
      a.lower.length - b.lower.length ||
      a.lower.localeCompare(b.lower),
  );
  if (winner === undefined) return undefined;
  return mostSeen(winner.ownSite) ?? mostSeen(winner.found) ?? winner.live;
}

const isNamed = (entity: EntityRef) => NAMED_KINDS.has(entity.kind);

/** `<entity> <name in lower case>`: one alias, in any spelling. */
function aliasKey(entity: EntityRef, text: string): string {
  return `${entityIdentity(entity)} ${text.toLowerCase()}`;
}

/** The live name and alias facts of named entities. */
function liveNames(current: readonly CurrentFact[]): CurrentFact[] {
  return current.filter(
    (fact) =>
      fact.status === 'live' &&
      isNamed(fact.entity) &&
      (fact.attribute === 'name' || fact.attribute === 'alias') &&
      textOf(fact.value) !== null,
  );
}

/**
 * The name each entity the run named keeps: a person's, else the winner of
 * the run's names and the vault's live ones.
 */
function winners(
  candidates: readonly Candidate[],
  live: readonly CurrentFact[],
  ownSiteNames: ReadonlySet<string>,
  removed: (fact: CurrentFact) => boolean,
): Map<string, string> {
  const names = new Map<string, Map<string, NameGroup>>();
  const groupOf = (entity: EntityRef, text: string) => {
    const id = entityIdentity(entity);
    const byLower = names.get(id) ?? new Map<string, NameGroup>();
    names.set(id, byLower);
    const lower = text.toLowerCase();
    let group = byLower.get(lower);
    if (group === undefined) {
      group = { lower, found: new Map(), ownSite: new Map(), live: undefined };
      byLower.set(lower, group);
    }
    return group;
  };
  for (const candidate of candidates) {
    const text = textOf(candidate.value);
    if (candidate.attribute !== 'name' || !isNamed(candidate.entity) || !text)
      continue;
    const group = groupOf(candidate.entity, text);
    add(group.found, text);
    if (ownSiteNames.has(ownSiteName(candidate.entity, text)))
      add(group.ownSite, text);
  }
  const winner = new Map<string, string>();
  for (const fact of live) {
    const id = entityIdentity(fact.entity);
    if (fact.attribute !== 'name' || !names.has(id)) continue;
    const text = textOf(fact.value) ?? '';
    if (person(fact)) winner.set(id, text);
    // A live name this run neither found again nor keeps (every source it
    // came from was read and no longer states it) is being removed: it
    // cannot win, or the entity would be left with only aliases.
    else if (
      (names.get(id)?.get(text.toLowerCase())?.found.size ?? 0) > 0 ||
      !removed(fact)
    )
      groupOf(fact.entity, text).live ??= text;
  }
  for (const [id, byLower] of names) {
    if (winner.has(id)) continue;
    const name = winningName([...byLower.values()]);
    if (name !== undefined) winner.set(id, name);
  }
  return winner;
}

/** One spelling per alias: the vault's, a person's first, else the run's most seen. */
function aliasSpelling(
  live: readonly CurrentFact[],
  aliases: readonly { readonly key: string; readonly text: string }[],
): (key: string) => string | undefined {
  const vault = new Map<string, string>();
  for (const fact of live) {
    if (fact.attribute !== 'alias') continue;
    const text = textOf(fact.value) ?? '';
    const key = aliasKey(fact.entity, text);
    if (!vault.has(key) || person(fact)) vault.set(key, text);
  }
  const found = new Map<string, Spellings>();
  for (const { key, text } of aliases) {
    const spellings = found.get(key) ?? new Map<string, number>();
    add(spellings, text);
    found.set(key, spellings);
  }
  return (key) =>
    vault.get(key) ?? mostSeen(found.get(key) ?? new Map<string, number>());
}

export function oneNamePerEntity(input: {
  readonly candidates: readonly Candidate[];
  readonly current: readonly CurrentFact[];
  readonly ownSiteNames: ReadonlySet<string>;
  /** Whether decide deletes this live research fact as no longer stated. */
  readonly removed: (fact: CurrentFact) => boolean;
}): NamedCandidates {
  // A name or alias a person deleted never comes back, as a name or as an
  // alias: research's names of an entity are dropped before they are settled.
  const personDeleted = new Set(
    input.current.flatMap((fact) => {
      const text = textOf(fact.value);
      return fact.status === 'deleted' &&
        person(fact) &&
        isNamed(fact.entity) &&
        (fact.attribute === 'name' || fact.attribute === 'alias') &&
        text !== null
        ? [aliasKey(fact.entity, text)]
        : [];
    }),
  );
  const offered = input.candidates.filter((candidate) => {
    const text = textOf(candidate.value);
    return !(
      text !== null &&
      isNamed(candidate.entity) &&
      (candidate.attribute === 'name' || candidate.attribute === 'alias') &&
      personDeleted.has(aliasKey(candidate.entity, text))
    );
  });
  const live = liveNames(input.current);
  const winner = winners(offered, live, input.ownSiteNames, input.removed);
  // The name an alias is compared with: this run's winner, else the vault's.
  const nameOf = new Map(winner);
  for (const fact of live)
    if (fact.attribute === 'name' && !nameOf.has(entityIdentity(fact.entity)))
      nameOf.set(entityIdentity(fact.entity), textOf(fact.value) ?? '');
  const isName = (entity: EntityRef, text: string, names: typeof winner) =>
    names.get(entityIdentity(entity))?.toLowerCase() === text.toLowerCase();

  // What becomes an alias: every alias, and every name that lost.
  const settled = offered.map((candidate) => {
    const text = textOf(candidate.value);
    if (
      text === null ||
      !isNamed(candidate.entity) ||
      (candidate.attribute !== 'name' && candidate.attribute !== 'alias')
    )
      return { candidate, as: 'kept' as const };
    if (candidate.attribute === 'name') {
      if (!winner.has(entityIdentity(candidate.entity)))
        return { candidate, as: 'kept' as const };
      if (isName(candidate.entity, text, winner))
        return { candidate, as: 'name' as const, text };
    }
    // An alias that is the name, in any case, says nothing more.
    if (isName(candidate.entity, text, nameOf))
      return { candidate, as: 'dropped' as const };
    return {
      candidate,
      as: 'alias' as const,
      text,
      key: aliasKey(candidate.entity, text),
    };
  });
  const spelling = aliasSpelling(
    live,
    settled.flatMap((each) => (each.as === 'alias' ? [each] : [])),
  );

  const candidates = settled.flatMap((each): Candidate[] => {
    const { candidate } = each;
    switch (each.as) {
      case 'kept':
        return [candidate];
      case 'dropped':
        return [];
      case 'name': {
        const name = winner.get(entityIdentity(candidate.entity)) ?? each.text;
        return [{ ...candidate, value: { ...candidate.value, text: name } }];
      }
      case 'alias': {
        const spelt = spelling(each.key) ?? each.text;
        return [
          {
            ...candidate,
            attribute: 'alias',
            value:
              candidate.attribute === 'alias'
                ? { ...candidate.value, text: spelt }
                : { text: spelt, scope: aliasScope(spelt) },
          },
        ];
      }
    }
  });

  const superseded = live.flatMap((fact) => {
    const name = winner.get(entityIdentity(fact.entity));
    if (person(fact) || name === undefined) return [];
    const text = textOf(fact.value) ?? '';
    if (fact.attribute === 'name') return text === name ? [] : [fact.id];
    if (text.toLowerCase() === name.toLowerCase()) return [fact.id];
    const spelt = spelling(aliasKey(fact.entity, text));
    return spelt !== undefined && spelt !== text ? [fact.id] : [];
  });

  return { candidates, superseded };
}
