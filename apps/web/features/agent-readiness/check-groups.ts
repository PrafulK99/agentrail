import type {
  AgentReadinessOtherCheck,
  AgentReadinessScanCheck,
  AgentReadinessScanDetail,
  ReadinessLayer,
} from '@agentrail/contracts';

type Result = NonNullable<AgentReadinessScanDetail['result']>;

/**
 * Where a scan page lists a check: a counted check that failed or warned can
 * raise the score; an emerging or beta one that did would not count yet; the
 * rest passed or were left out of the score, not applicable and couldn't
 * check apart. The earlier families come last, under Other checks.
 */
export const CHECK_SECTIONS = [
  'raise',
  'not_counted',
  'passed',
  'not_applicable',
  'couldnt_check',
  'other',
] as const;
export type CheckSection = (typeof CHECK_SECTIONS)[number];

/** The chips over the list, each showing one or more sections. */
export const CHECK_FILTERS = [
  'all',
  'raise',
  'not_counted',
  'passed',
  'left_out',
] as const;
export type CheckFilter = (typeof CHECK_FILTERS)[number];

const filterSections: Record<CheckFilter, readonly CheckSection[]> = {
  all: CHECK_SECTIONS,
  raise: ['raise'],
  not_counted: ['not_counted'],
  passed: ['passed'],
  left_out: ['not_applicable', 'couldnt_check'],
};

export type CheckEntry =
  | { kind: 'check'; id: string; check: AgentReadinessScanCheck }
  | { kind: 'family'; id: string; family: AgentReadinessOtherCheck };

export type CheckSections = readonly {
  section: CheckSection;
  entries: readonly CheckEntry[];
}[];

type CheckOnlySection = Exclude<CheckSection, 'other'>;

/**
 * A couldn't-check that counted: a read the site should have answered
 * failed, so the check earned none of its points. Only a counted check that
 * fell short has a fix gain.
 */
export function countedCouldntCheck(check: AgentReadinessScanCheck): boolean {
  return check.status === 'couldnt_check' && check.fixGain !== null;
}

export function checkSection(check: AgentReadinessScanCheck): CheckOnlySection {
  switch (check.status) {
    case 'not_applicable':
      return 'not_applicable';
    case 'couldnt_check':
      return countedCouldntCheck(check) ? 'raise' : 'couldnt_check';
    case 'passed':
      return 'passed';
    case 'failed':
    case 'warning':
      return check.label === null ? 'raise' : 'not_counted';
  }
}

// The largest gain first; among equal gains, the most points missed. The
// sort is stable, so the engine's order decides the rest.
function byGain(left: AgentReadinessScanCheck, right: AgentReadinessScanCheck) {
  return (
    (right.fixGain ?? 0) - (left.fixGain ?? 0) ||
    right.points - right.earned - (left.points - left.earned)
  );
}

export function familyName(family: AgentReadinessOtherCheck) {
  return family.name ?? family.id;
}

function checkEntries(
  checks: readonly AgentReadinessScanCheck[],
): CheckEntry[] {
  return checks.map((check) => ({ kind: 'check', id: check.id, check }));
}

/** Every check and family of a result, by section, in the order shown. */
export function sectionsOf(result: Result): CheckSections {
  const inSection = (section: CheckOnlySection) =>
    result.checks.filter((check) => checkSection(check) === section);
  return [
    {
      section: 'raise',
      entries: checkEntries(inSection('raise').toSorted(byGain)),
    },
    { section: 'not_counted', entries: checkEntries(inSection('not_counted')) },
    { section: 'passed', entries: checkEntries(inSection('passed')) },
    {
      section: 'not_applicable',
      entries: checkEntries(inSection('not_applicable')),
    },
    {
      section: 'couldnt_check',
      entries: checkEntries(inSection('couldnt_check')),
    },
    {
      section: 'other',
      entries: result.otherChecks.map((family) => ({
        kind: 'family',
        id: family.id,
        family,
      })),
    },
  ];
}

export function entryName(entry: CheckEntry) {
  return entry.kind === 'check' ? entry.check.name : familyName(entry.family);
}

/** The sections a chip and a search leave, each with what matches in it. */
export function visibleSections(
  sections: CheckSections,
  filter: CheckFilter,
  search: string,
): CheckSections {
  const shown = filterSections[filter];
  const query = search.trim().toLocaleLowerCase();
  return sections.flatMap(({ section, entries }) => {
    if (!shown.includes(section)) return [];
    const matching = query
      ? entries.filter((entry) =>
          entryName(entry).toLocaleLowerCase().includes(query),
        )
      : entries;
    return matching.length === 0 ? [] : [{ section, entries: matching }];
  });
}

/** How many checks a chip shows before any search. */
export function filterCount(sections: CheckSections, filter: CheckFilter) {
  const shown = filterSections[filter];
  return sections
    .filter(({ section }) => shown.includes(section))
    .reduce((sum, { entries }) => sum + entries.length, 0);
}

/**
 * The sections narrowed to one layer's checks. The earlier families belong
 * to no layer, so a chosen layer leaves them out.
 */
export function layerSections(
  sections: CheckSections,
  layer: ReadinessLayer | null,
): CheckSections {
  if (layer === null) return sections;
  return sections.map(({ section, entries }) => ({
    section,
    entries: entries.filter(
      (entry) => entry.kind === 'check' && entry.check.layer === layer,
    ),
  }));
}
