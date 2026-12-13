'use client';

import { useState, type ReactNode } from 'react';
import { ListFilter } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { CountBadge } from '@agentrail/ui/components/count-badge';
import { FilterChip } from '@agentrail/ui/components/filter-chip';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@agentrail/ui/components/sheet';

/** Each group's chosen values, keyed by the group. */
export type FilterSelection = Readonly<Record<string, readonly string[]>>;

export interface FilterOption {
  readonly value: string;
  readonly label: ReactNode;
  /** The API's count for this choice; absent while unread or uncounted. */
  readonly count?: number | undefined;
}

export interface FilterGroup {
  readonly key: string;
  readonly label: ReactNode;
  readonly options: readonly FilterOption[];
  /** One choice at most: choosing another replaces it. */
  readonly single?: boolean;
  /** Shown instead of the options while they are read, or beside them. */
  readonly note?: ReactNode;
}

/**
 * The page's Filter button, showing how many filters are set, and the right
 * filter sheet it opens. Choices are a draft until Show results; Reset clears
 * the draft. Every count comes from the API, never from rows on screen.
 */
export function FilterSheet({
  groups,
  selection,
  onApply,
  onOpenChange,
  copy,
}: {
  groups: readonly FilterGroup[];
  selection: FilterSelection;
  onApply: (next: FilterSelection) => void;
  /** Told when the sheet opens or closes, so its counts can be read only then. */
  onOpenChange?: (open: boolean) => void;
  copy: {
    readonly filter: string;
    readonly title: string;
    readonly reset: string;
    readonly show: string;
    readonly buttonLabel: (count: number) => string;
  };
}) {
  const [open, setShown] = useState(false);
  const [draft, setDraft] = useState<FilterSelection>(selection);
  const setOpen = (next: boolean) => {
    if (next) setDraft(selection);
    setShown(next);
    onOpenChange?.(next);
  };
  const active = groups.filter(
    ({ key }) => (selection[key]?.length ?? 0) > 0,
  ).length;
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={copy.buttonLabel(active)}
        >
          <ListFilter aria-hidden="true" />
          {copy.filter}
          {active > 0 ? <CountBadge>{active}</CountBadge> : null}
        </Button>
      </SheetTrigger>
      <SheetContent aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle>{copy.title}</SheetTitle>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-6">
          {groups.map((group) => (
            <fieldset key={group.key} className="flex flex-col gap-2.5">
              <legend className="mb-2.5 text-xs font-medium text-muted-foreground">
                {group.label}
              </legend>
              {group.options.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {group.options.map((option) => {
                    const chosen = draft[group.key] ?? [];
                    return (
                      <FilterChip
                        key={option.value}
                        pressed={chosen.includes(option.value)}
                        count={option.count}
                        onPressedChange={(pressed) =>
                          setDraft({
                            ...draft,
                            [group.key]: toggled(
                              chosen,
                              option.value,
                              pressed,
                              group.single === true,
                            ),
                          })
                        }
                      >
                        {option.label}
                      </FilterChip>
                    );
                  })}
                </div>
              ) : null}
              {group.note ?? null}
            </fieldset>
          ))}
        </SheetBody>
        <SheetFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              setDraft(Object.fromEntries(groups.map(({ key }) => [key, []])))
            }
          >
            {copy.reset}
          </Button>
          <Button
            type="button"
            onClick={() => {
              onApply(draft);
              setOpen(false);
            }}
          >
            {copy.show}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function toggled(
  chosen: readonly string[],
  value: string,
  pressed: boolean,
  single: boolean,
): readonly string[] {
  if (!pressed) return chosen.filter((each) => each !== value);
  if (single) return [value];
  return chosen.includes(value) ? chosen : [...chosen, value];
}
