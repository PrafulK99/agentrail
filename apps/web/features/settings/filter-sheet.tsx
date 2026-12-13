'use client';

import { useId, useState } from 'react';
import { ListFilter } from 'lucide-react';
import { ActiveFilterChip } from '@agentrail/ui/components/active-filter-chip';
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
import { settingsCopy as copy } from './copy';

type FilterOption = {
  value: string;
  label: string;
  // The server's count for the option; absent when the API sends none.
  count?: number | undefined;
};

export type FilterGroup = {
  key: string;
  label: string;
  options: readonly FilterOption[];
};

export type FilterValues = Record<string, string>;

/**
 * A Settings table's filters in the right edge drawer. The drawer edits a
 * copy: Show results applies it, Reset puts the copy back to the defaults, and
 * closing drops it.
 */
export function SettingsFilterSheet({
  open,
  groups,
  values,
  defaults,
  onOpenChange,
  onApply,
}: {
  open: boolean;
  groups: readonly FilterGroup[];
  values: FilterValues;
  defaults: FilterValues;
  onOpenChange: (open: boolean) => void;
  onApply: (values: FilterValues) => void;
}) {
  const [seenOpen, setSeenOpen] = useState(open);
  const [draft, setDraft] = useState(values);
  if (open !== seenOpen) {
    setSeenOpen(open);
    if (open) setDraft(values);
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle className="text-base font-semibold">
            {copy.filtersTitle}
          </SheetTitle>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-6">
          {groups.map((group) => (
            <FilterRadioGroup
              key={group.key}
              group={group}
              value={draft[group.key] ?? ''}
              onChange={(value) =>
                setDraft((current) => ({ ...current, [group.key]: value }))
              }
            />
          ))}
        </SheetBody>
        <SheetFooter>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDraft(defaults)}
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

function FilterRadioGroup({
  group,
  value,
  onChange,
}: {
  group: FilterGroup;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-3 text-sm font-semibold">{group.label}</legend>
      <RadioGroup value={value} onValueChange={onChange} className="gap-1">
        {group.options.map((option) => (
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

/** The toolbar button that opens the filter drawer, with how many apply. */
export function FilterButton({
  active,
  open,
  onOpen,
}: {
  active: number;
  open: boolean;
  onOpen: () => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-expanded={open}
      aria-label={
        active > 0
          ? `${copy.filter}, ${copy.filterActive(active)}`
          : copy.filter
      }
      onClick={onOpen}
    >
      <ListFilter aria-hidden="true" />
      {copy.filter}
      {active > 0 ? (
        <CountBadge variant="active" aria-hidden="true">
          {active}
        </CountBadge>
      ) : null}
    </Button>
  );
}

export type ActiveFilter = {
  key: string;
  label: string;
  value: string;
  onRemove: () => void;
};

/** The filters that narrow the table, each removable, and Clear filters. */
export function ActiveFilters({
  filters,
  onClear,
}: {
  filters: readonly ActiveFilter[];
  onClear: () => void;
}) {
  if (filters.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {filters.map((filter) => (
        <ActiveFilterChip
          key={filter.key}
          filterKey={filter.label}
          value={filter.value}
          onRemove={filter.onRemove}
        />
      ))}
      <Button type="button" size="sm" variant="ghost" onClick={onClear}>
        {copy.clearFilters}
      </Button>
    </div>
  );
}
