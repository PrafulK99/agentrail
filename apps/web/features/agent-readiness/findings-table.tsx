'use client';

import { Fragment, useMemo, useState } from 'react';
import { useLocationSearch } from '../../lib/url-state';
import { ChevronDown, ChevronRight } from 'lucide-react';
import {
  agentReadinessOutcomeSchema,
  type AgentReadinessOutcome,
  type AgentReadinessOtherCheck,
  type AgentReadinessScanCheck,
  type AgentReadinessScanFinding,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { Checkbox } from '@agentrail/ui/components/checkbox';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableState,
} from '@agentrail/ui/components/table';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { useReplaceSearchParams } from '../../lib/url-state';
import { readinessTerms as terms, scanCopy as copy } from './copy';
import { outcomeBadge } from './format';

/** A finding's check: a scored one, or an earlier family, which has no points. */
export type CheckInfo = AgentReadinessScanCheck | AgentReadinessOtherCheck;

const COLUMNS = 4;
const ALL = 'all';
// The filter the findings open on: what needs fixing.
const DEFAULT_FILTER: AgentReadinessOutcome = 'fail';
const FILTERS: readonly AgentReadinessOutcome[] = [
  'fail',
  'unverified',
  'not_applicable',
  'pass',
];

// The result shown lives in the URL, so a view of one result can be shared.
// A value the list does not know is ignored.
function useOutcomeFilter() {
  const params = useLocationSearch();
  const replaceParams = useReplaceSearchParams();
  const value = params.get('result');
  const filter =
    value === ALL
      ? ALL
      : (agentReadinessOutcomeSchema.safeParse(value).data ?? DEFAULT_FILTER);
  return {
    filter,
    change: (next: string) => replaceParams({ result: next }),
  };
}

// The findings of one check or family, shown under its fix steps.
type FindingsTableProps = {
  findings: readonly AgentReadinessScanFinding[];
  // One selection for the whole scan, so findings of several checks and
  // results go into one fix prompt.
  selected: ReadonlySet<string>;
  onSelect: (findingIds: readonly string[], on: boolean) => void;
  onEvidence: (evidenceId: string) => void;
};

// The findings shown by their result, the filter kept in the URL.
export function FilteredFindingsTable({
  findings,
  ...table
}: FindingsTableProps) {
  const { filter, change } = useOutcomeFilter();
  const shown = useMemo(
    () =>
      filter === ALL
        ? findings
        : findings.filter((finding) => finding.outcome === filter),
    [findings, filter],
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SegmentedControl
        aria-label={copy.outcomeFilter}
        value={filter}
        onValueChange={change}
        className="self-start"
      >
        {FILTERS.map((outcome) => (
          <SegmentedControlItem key={outcome} value={outcome}>
            {terms.outcomes[outcome]}
          </SegmentedControlItem>
        ))}
        <SegmentedControlItem value={ALL}>{copy.all}</SegmentedControlItem>
      </SegmentedControl>
      <FindingsTable findings={shown} {...table} />
    </div>
  );
}

// Findings in the order the engine gave them.
export function FindingsTable({
  findings,
  selected,
  onSelect,
  onEvidence,
}: FindingsTableProps) {
  const allSelected =
    findings.length > 0 &&
    findings.every((finding) => selected.has(finding.findingId));
  return (
    <Table presentation="people">
      <TableHeader>
        <TableRow>
          <TableHead className="w-10">
            <Checkbox
              aria-label={copy.selectAll}
              checked={allSelected}
              disabled={findings.length === 0}
              onCheckedChange={(on) =>
                onSelect(
                  findings.map((finding) => finding.findingId),
                  on === true,
                )
              }
            />
          </TableHead>
          <TableHead className="w-10">
            <span className="sr-only">{copy.showDetails}</span>
          </TableHead>
          <TableHead>{copy.urlAndReason}</TableHead>
          <TableHead className="w-32">{copy.result}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {findings.map((finding) => (
          <FindingRow
            key={finding.findingId}
            finding={finding}
            selected={selected.has(finding.findingId)}
            onSelect={(on) => onSelect([finding.findingId], on)}
            onEvidence={onEvidence}
          />
        ))}
        {findings.length === 0 ? (
          <TableState
            columns={COLUMNS}
            state="empty"
            title={copy.noFindings}
            illustration={<RaccoonIllustration />}
          />
        ) : null}
      </TableBody>
    </Table>
  );
}

function FindingRow({
  finding,
  selected,
  onSelect,
  onEvidence,
}: {
  finding: AgentReadinessScanFinding;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onEvidence: (evidenceId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = `finding-${finding.findingId.replace(':', '-')}`;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <Fragment>
      <TableRow data-state={selected ? 'selected' : undefined}>
        <TableCell>
          <Checkbox
            aria-label={copy.selectFinding(finding.resourceUrl)}
            checked={selected}
            onCheckedChange={(on) => onSelect(on === true)}
          />
        </TableCell>
        <TableCell>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={open ? copy.hideDetails : copy.showDetails}
            onClick={() => setOpen(!open)}
          >
            <Chevron aria-hidden="true" />
          </Button>
        </TableCell>
        {/* The reason sits under the address, so both keep room in a
            narrow pane. */}
        <TableCell className="max-w-0">
          <span
            className="block truncate"
            title={finding.resourceUrl ?? undefined}
          >
            {finding.resourceUrl ?? copy.noUrl}
          </span>
          <code
            className="block truncate text-xs text-muted-foreground"
            title={finding.reasonCode}
          >
            {finding.reasonCode}
          </code>
        </TableCell>
        <TableCell>
          <Badge variant={outcomeBadge[finding.outcome]}>
            {terms.outcomes[finding.outcome]}
          </Badge>
        </TableCell>
      </TableRow>
      {open ? (
        <TableRow id={detailsId}>
          <TableCell />
          <TableCell colSpan={COLUMNS - 1}>
            <FindingDetails finding={finding} onEvidence={onEvidence} />
          </TableCell>
        </TableRow>
      ) : null}
    </Fragment>
  );
}

// Each part with its result and reason, and the evidence the finding rests
// on. The check's fix steps sit above the table.
function FindingDetails({
  finding,
  onEvidence,
}: {
  finding: AgentReadinessScanFinding;
  onEvidence: (evidenceId: string) => void;
}) {
  return (
    <div className="flex flex-col gap-4 py-2 text-[13px] whitespace-normal">
      <div className="flex flex-col gap-1">
        <h4 className="text-xs font-medium text-muted-foreground">
          {copy.parts}
        </h4>
        <ul className="flex flex-col gap-1">
          {finding.assertions.map((assertion, index) => (
            <li
              key={`${assertion.id}-${String(index)}`}
              className="flex flex-wrap items-center gap-2"
            >
              <span className="font-medium">{assertion.id}</span>
              <Badge variant={outcomeBadge[assertion.outcome]}>
                {terms.outcomes[assertion.outcome]}
              </Badge>
              <code className="text-xs text-muted-foreground">
                {assertion.reasonCode}
              </code>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-col gap-1">
        <h4 className="text-xs font-medium text-muted-foreground">
          {copy.evidence}
        </h4>
        {finding.evidenceIds.length === 0 ? (
          <p className="text-muted-foreground">{copy.noEvidence}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {finding.evidenceIds.map((evidenceId, index) => (
              <Button
                key={evidenceId}
                type="button"
                size="sm"
                variant="secondary"
                title={evidenceId}
                onClick={() => onEvidence(evidenceId)}
              >
                {copy.openEvidence(index + 1)}
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// A check's fix steps, each with its caveat and the reference it follows.
export function FixSteps({ fixes }: { fixes: CheckInfo['fix'] }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-xs font-medium text-muted-foreground">{copy.fix}</h3>
      {fixes.length === 0 ? (
        <p className="text-muted-foreground">{copy.noFix}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {fixes.map((fix) => (
            <li key={fix.reference} className="flex flex-col gap-1">
              <p>{fix.steps}</p>
              <p className="text-xs text-muted-foreground">{fix.caveat}</p>
              <a
                href={fix.reference}
                target="_blank"
                rel="noreferrer"
                className="self-start text-xs break-all underline underline-offset-4"
              >
                {copy.reference}: {fix.reference}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
