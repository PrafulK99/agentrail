'use client';

import { useMemo, useState } from 'react';
import {
  CircleAlert,
  CircleCheck,
  CircleMinus,
  CircleQuestionMark,
  CircleX,
  History,
} from 'lucide-react';
import type {
  AgentReadinessScanCheck,
  AgentReadinessScanDetail,
  AgentReadinessScanFinding,
  ReadinessCheckStatus,
  ReadinessLayer,
} from '@agentrail/contracts';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Input } from '@agentrail/ui/components/input';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import {
  SelectableList,
  SelectableListItem,
  SelectableListSection,
} from '@agentrail/ui/components/selectable-list';
import { aboutLabel } from '../../copy/tooltips';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import { CheckDetail } from './check-detail';
import {
  CHECK_FILTERS,
  checkSection,
  familyName,
  filterCount,
  layerSections,
  sectionsOf,
  visibleSections,
  type CheckEntry,
  type CheckFilter,
} from './check-groups';
import { readinessTerms as terms, scanCopy as copy } from './copy';
import { scoreText } from './format';
import { GainBadge } from './score-parts';

type Result = NonNullable<AgentReadinessScanDetail['result']>;

/**
 * Which check a scan's page shows. The one chosen is in the URL as
 * `?check=`, so a link can open a scan on a check; while a chip or a search
 * hides it, the first check they leave shows instead. With none chosen, the
 * page opens on the first check that can raise the score, or the first in the
 * list.
 */
export function useCheckBrowser(result: Result) {
  const params = useLocationSearch();
  const replaceParams = useReplaceSearchParams();
  const [filter, setFilter] = useState<CheckFilter>('all');
  const [search, setSearch] = useState('');
  const [layer, setLayer] = useState<ReadinessLayer | null>(null);
  const all = useMemo(() => sectionsOf(result), [result]);
  const sections = useMemo(() => layerSections(all, layer), [all, layer]);
  const visible = useMemo(
    () => visibleSections(sections, filter, search),
    [sections, filter, search],
  );
  const shown = visible.flatMap(({ entries }) => entries);
  const every = all.flatMap(({ entries }) => entries);
  const wanted = params.get('check');
  const chosen =
    shown.find((entry) => entry.id === wanted) ??
    shown[0] ??
    every.find((entry) => entry.id === wanted) ??
    every[0];
  // A check chosen from outside the list, such as Fix next, clears what
  // hides it.
  function choose(id: string) {
    if (!shown.some((entry) => entry.id === id)) {
      setFilter('all');
      setSearch('');
      setLayer(null);
    }
    replaceParams({ check: id });
  }
  return {
    sections,
    layer,
    setLayer,
    visible,
    shown,
    chosen,
    filter,
    setFilter,
    search,
    setSearch,
    choose,
  };
}

type Browser = ReturnType<typeof useCheckBrowser>;

type FindingSelection = {
  scanId: string;
  // One selection for the whole scan, for one fix prompt.
  selected: ReadonlySet<string>;
  onSelect: (findingIds: readonly string[], on: boolean) => void;
  onEvidence: (evidenceId: string) => void;
};

// Every check of the scan in a list on the left, by what fixing it would do
// to the score, and the chosen one in full on the right.
export function ScanChecks({
  result,
  browser,
  ...findings
}: { result: Result; browser: Browser } & FindingSelection) {
  const { visible, shown, chosen, filter, search, sections } = browser;
  // A check names its findings; an earlier family's are those of its id.
  const { byId, byCheck } = useMemo(() => {
    const byCheck = new Map<string, AgentReadinessScanFinding[]>();
    for (const finding of result.findings) {
      const own = byCheck.get(finding.checkId);
      if (own) own.push(finding);
      else byCheck.set(finding.checkId, [finding]);
    }
    return {
      byId: new Map(
        result.findings.map((finding) => [finding.findingId, finding]),
      ),
      byCheck,
    };
  }, [result]);
  const findingsOf = (entry: CheckEntry): AgentReadinessScanFinding[] =>
    entry.kind === 'check'
      ? entry.check.findingIds.flatMap((id) => byId.get(id) ?? [])
      : (byCheck.get(entry.id) ?? []);
  const position = chosen ? shown.indexOf(chosen) : -1;
  const step = (offset: number) => {
    const next = shown[position + offset];
    if (next) browser.choose(next.id);
  };
  return (
    <section
      aria-label={copy.checks}
      className="grid grid-cols-1 rounded-md border xl:h-[calc(100dvh-8rem-var(--app-banner-height,0px))] xl:max-h-[860px] xl:min-h-[560px] xl:grid-cols-[280px_minmax(0,1fr)] xl:overflow-hidden"
    >
      <div className="flex min-h-0 min-w-0 flex-col border-b xl:border-r xl:border-b-0">
        <div className="flex flex-col gap-2.5 border-b p-3">
          <Input
            type="search"
            controlSize="compact"
            placeholder={copy.findCheck}
            aria-label={copy.findCheck}
            value={search}
            onChange={(event) => browser.setSearch(event.target.value)}
          />
          <SegmentedControl
            aria-label={copy.showChecks}
            value={filter}
            onValueChange={(value) => {
              const next = CHECK_FILTERS.find((one) => one === value);
              if (next) browser.setFilter(next);
            }}
          >
            {CHECK_FILTERS.map((one) => (
              <SegmentedControlItem
                key={one}
                value={one}
                count={filterCount(sections, one)}
              >
                {copy.filters[one]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
        {visible.length === 0 ? (
          <p className="p-4 text-[13px] text-muted-foreground">
            {copy.noMatch}
          </p>
        ) : (
          <SelectableList
            aria-label={copy.checks}
            value={position === -1 ? undefined : chosen?.id}
            onValueChange={browser.choose}
            className="max-h-72 min-h-0 flex-1 xl:max-h-none"
          >
            {visible.map(({ section, entries }) => (
              <SelectableListSection
                key={section}
                title={
                  section === 'other' ? (
                    <span className="inline-flex items-center gap-1">
                      {copy.sections.other}
                      <InfoTip
                        label={aboutLabel(copy.sections.other)}
                        className="normal-case"
                      >
                        {copy.otherChecksDescription}
                      </InfoTip>
                    </span>
                  ) : (
                    copy.sections[section]
                  )
                }
                count={entries.length}
              >
                {entries.map((entry) => (
                  <SelectableListItem key={entry.id} value={entry.id}>
                    {entry.kind === 'check' ? (
                      <CheckRow check={entry.check} />
                    ) : (
                      <FamilyRow
                        name={familyName(entry.family)}
                        failed={
                          findingsOf(entry).filter(
                            (finding) => finding.outcome === 'fail',
                          ).length
                        }
                      />
                    )}
                  </SelectableListItem>
                ))}
              </SelectableListSection>
            ))}
          </SelectableList>
        )}
      </div>
      <div className="min-h-0 min-w-0">
        {chosen ? (
          <CheckDetail
            entry={chosen}
            findings={findingsOf(chosen)}
            position={
              position === -1
                ? undefined
                : { index: position + 1, total: shown.length }
            }
            onPrevious={position > 0 ? () => step(-1) : undefined}
            onNext={
              position !== -1 && position < shown.length - 1
                ? () => step(1)
                : undefined
            }
            {...findings}
          />
        ) : null}
      </div>
    </section>
  );
}

const statusIcons = {
  passed: { Icon: CircleCheck, ink: 'text-[var(--color-text-success)]' },
  warning: { Icon: CircleAlert, ink: 'text-[var(--tone-warning-ink)]' },
  failed: { Icon: CircleX, ink: 'text-[var(--tone-error-ink)]' },
  not_applicable: {
    Icon: CircleMinus,
    ink: 'text-[var(--color-text-tertiary)]',
  },
  couldnt_check: {
    Icon: CircleQuestionMark,
    ink: 'text-[var(--tone-warning-ink)]',
  },
} as const satisfies Record<ReadinessCheckStatus, unknown>;

// A check's result as an icon, named for a screen reader.
function StatusIcon({ status }: { status: ReadinessCheckStatus }) {
  const { Icon, ink } = statusIcons[status];
  return (
    <span className={`inline-flex shrink-0 ${ink}`}>
      <Icon aria-hidden="true" className="size-3.5" />
      <span className="sr-only">{terms.checkStatuses[status]}</span>
    </span>
  );
}

// A check's name over its layer and tier, or, for one left out of the score,
// the reason it was.
function CheckRow({ check }: { check: AgentReadinessScanCheck }) {
  const section = checkSection(check);
  const layer = terms.layers[check.layer];
  const tier = copy.tiers[check.tier];
  const leftOut = section === 'not_applicable' || section === 'couldnt_check';
  return (
    <>
      <StatusIcon status={check.status} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={`truncate ${section === 'raise' ? 'font-medium' : ''}`}
        >
          {check.name}
        </span>
        <span
          className={`text-xs text-[var(--color-text-tertiary)] ${leftOut ? 'line-clamp-2' : 'truncate'}`}
        >
          {leftOut
            ? check.detail
            : section === 'not_counted'
              ? copy.notCountedMeta(layer, tier)
              : copy.checkMeta(layer, tier)}
        </span>
      </span>
      {check.fixGain !== null && check.fixGain > 0 ? (
        <GainBadge gain={check.fixGain} />
      ) : null}
    </>
  );
}

function FamilyRow({ name, failed }: { name: string; failed: number }) {
  return (
    <>
      <History
        aria-hidden="true"
        className="size-3.5 shrink-0 text-[var(--color-text-tertiary)]"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{name}</span>
        <span className="truncate text-xs text-[var(--color-text-tertiary)]">
          {copy.familyMeta}
        </span>
      </span>
      {failed > 0 ? (
        <span className="shrink-0 text-xs text-[var(--tone-error-ink)]">
          {copy.familyFailed(failed)}
        </span>
      ) : null}
    </>
  );
}

// The layers as tabs, each with its result on its weight (N/A when nothing
// in it counted). Choosing one narrows the checks to it; choosing it again
// shows every layer.
export function LayerTabs({
  layers,
  browser,
}: {
  layers: Result['layers'];
  browser: Browser;
}) {
  return (
    <div
      role="group"
      aria-label={copy.layers}
      className="grid grid-cols-4 overflow-hidden rounded-md border"
    >
      {layers.map((layer) => {
        const chosen = browser.layer === layer.id;
        return (
          <button
            key={layer.id}
            type="button"
            aria-pressed={chosen}
            onClick={() => browser.setLayer(chosen ? null : layer.id)}
            className={`flex min-w-0 flex-col items-start gap-0.5 border-l px-4 py-2.5 text-left first:border-l-0 hover:bg-[var(--color-bg-surface-2)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] ${chosen ? 'bg-[var(--color-bg-subtle)] shadow-[inset_0_-2px_0_var(--color-tab-indicator)]' : ''}`}
          >
            <span className="text-xs text-muted-foreground">
              {terms.layers[layer.id]}
            </span>
            {layer.score === null ? (
              <span className="text-[15px] font-semibold text-[var(--color-text-tertiary)]">
                {copy.layerNotApplicable}
              </span>
            ) : (
              <span className="font-numeric text-[15px] font-semibold tabular-nums">
                {scoreText(layer.score)}
                <span className="text-xs font-medium text-[var(--color-text-tertiary)]">
                  {' '}
                  / {String(layer.weight)}
                </span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
