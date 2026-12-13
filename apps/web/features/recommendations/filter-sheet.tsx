'use client';

import { useId, useState } from 'react';
import {
  RECOMMENDATION_STATUSES,
  type RecommendationListResponse,
  type RecommendationStatus,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { CountBadge } from '@agentrail/ui/components/count-badge';
import { Label } from '@agentrail/ui/components/label';
import {
  RadioGroup,
  RadioGroupItem,
} from '@agentrail/ui/components/radio-group';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@agentrail/ui/components/sheet';
import type { RecommendationStageFilter } from '../../api/recommendations/requests';
import { recommendationsCopy as copy } from './copy';

const STAGES: readonly RecommendationStageFilter[] = ['find', 'choose', 'use'];
const ALL_STAGES = 'all';

export type RecommendationFilters = {
  status: RecommendationStatus;
  stage: RecommendationStageFilter | undefined;
};

export const DEFAULT_FILTERS: RecommendationFilters = {
  status: 'open',
  stage: undefined,
};

/**
 * Status and Stage in the right edge drawer. The drawer edits a copy; Show
 * results applies it, Reset puts the copy back to the defaults, and closing
 * drops it. Each option's count is the server's, honouring the other filter
 * and the search as applied.
 */
export function RecommendationFilterSheet({
  open,
  filters,
  counts,
  onOpenChange,
  onApply,
}: {
  open: boolean;
  filters: RecommendationFilters;
  counts: RecommendationListResponse['counts'] | undefined;
  onOpenChange: (open: boolean) => void;
  onApply: (filters: RecommendationFilters) => void;
}) {
  const [seenOpen, setSeenOpen] = useState(open);
  const [draft, setDraft] = useState(filters);
  if (open !== seenOpen) {
    setSeenOpen(open);
    if (open) setDraft(filters);
  }
  const allStages =
    counts === undefined
      ? undefined
      : STAGES.reduce((sum, stage) => sum + counts.stage[stage], 0);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle className="text-base font-semibold">
            {copy.filtersTitle}
          </SheetTitle>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-6">
          <FilterGroup
            label={copy.statusFilter}
            value={draft.status}
            onChange={(value) => {
              const status = RECOMMENDATION_STATUSES.find(
                (one) => one === value,
              );
              if (status) setDraft((current) => ({ ...current, status }));
            }}
            options={RECOMMENDATION_STATUSES.map((status) => ({
              value: status,
              label: copy.statuses[status],
              count: counts?.status[status],
            }))}
          />
          <FilterGroup
            label={copy.stageFilter}
            value={draft.stage ?? ALL_STAGES}
            onChange={(value) =>
              setDraft((current) => ({
                ...current,
                stage: STAGES.find((one) => one === value),
              }))
            }
            options={[
              { value: ALL_STAGES, label: copy.allStages, count: allStages },
              ...STAGES.map((stage) => ({
                value: stage,
                label: copy.stageFilters[stage],
                count: counts?.stage[stage],
              })),
            ]}
          />
        </SheetBody>
        <SheetFooter>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDraft(DEFAULT_FILTERS)}
          >
            {copy.reset}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              onApply(draft);
              onOpenChange(false);
            }}
          >
            {copy.showResults}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function FilterGroup({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly {
    value: string;
    label: string;
    count: number | undefined;
  }[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-3 text-sm font-semibold">{label}</legend>
      <RadioGroup value={value} onValueChange={onChange} className="gap-1">
        {options.map((option) => (
          <Label
            key={option.value}
            htmlFor={`${id}-${option.value}`}
            className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm font-normal hover:bg-muted/50"
          >
            <RadioGroupItem id={`${id}-${option.value}`} value={option.value} />
            <span className="min-w-0 flex-1">{option.label}</span>
            {option.count === undefined ? null : (
              <CountBadge>{option.count}</CountBadge>
            )}
          </Label>
        ))}
      </RadioGroup>
    </fieldset>
  );
}
