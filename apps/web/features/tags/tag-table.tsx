'use client';

import {
  ChevronDown,
  ListFilter,
  Check,
  MoreVertical,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { Tag, TagListItem } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Badge } from '@agentrail/ui/components/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import { cn } from '@agentrail/ui/lib/utils';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { tagCopy as copy } from './copy';
import type { TagSort } from './model';

export type TagRow = {
  tag: TagListItem;
  group: string | undefined;
  label: string;
  asks: number | null;
  runs: number | null;
  lastUsed: string | null;
  lastUsedMinutes: number | null;
};

const sorts = [
  'used',
  'asks',
  'runs',
  'name',
] as const satisfies readonly TagSort[];

export function TagGroupFilter({
  groups,
  counts,
  value,
  total,
  onChange,
}: {
  groups: readonly string[];
  counts: ReadonlyMap<string, number>;
  value: string | undefined;
  total: number | undefined;
  onChange: (group: string | undefined) => void;
}) {
  const all = '';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <ListFilter data-icon="inline-start" aria-hidden="true" />
          {copy.filterGroup}
          {value ? ` · ${value}` : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{copy.groupFilter}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={value?.toLowerCase() ?? all}
          onValueChange={(next) =>
            onChange(groups.find((group) => group.toLowerCase() === next))
          }
        >
          <DropdownMenuRadioItem value={all}>
            {copy.all}{' '}
            {total !== undefined ? (
              <span className="ml-auto tabular-nums text-muted-foreground">
                {total}
              </span>
            ) : null}
          </DropdownMenuRadioItem>
          {groups.map((group) => (
            <DropdownMenuRadioItem key={group} value={group.toLowerCase()}>
              {group}{' '}
              <span className="ml-auto tabular-nums text-muted-foreground">
                {counts.get(group.toLowerCase()) ?? 0}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TagSortMenu({
  value,
  onChange,
}: {
  value: TagSort;
  onChange: (value: TagSort) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="gap-1.5 px-2.5 font-normal data-[state=open]:border-[var(--color-border-accent)]"
        >
          <span className="text-[var(--color-text-tertiary)]">
            {copy.sort}:
          </span>
          {copy.sorts[value]}
          <ChevronDown data-icon="inline-end" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>{copy.sortBy}</DropdownMenuLabel>
        <DropdownMenuGroup>
          {sorts.map((sort) => (
            <DropdownMenuItem key={sort} onSelect={() => onChange(sort)}>
              {copy.sorts[sort]}
              {sort === value ? (
                <Check aria-hidden="true" className="ml-auto" />
              ) : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TagTable({
  rows,
  admin,
  onEdit,
  onRemove,
}: {
  rows: readonly TagRow[];
  admin: boolean;
  onEdit: (tag: Tag) => void;
  onRemove: (tag: TagListItem) => void;
}) {
  return (
    <Table className="table-fixed text-[13px] [&_td]:px-3 [&_th]:px-3">
      <TagColumns admin={admin} />
      {rows.length > 0 ? (
        <TableBody data-tour="applied">
          {rows.map((row) => (
            <TagTableRow
              key={row.tag.id}
              row={row}
              admin={admin}
              onEdit={onEdit}
              onRemove={onRemove}
            />
          ))}
        </TableBody>
      ) : null}
    </Table>
  );
}

export function TagColumns({ admin }: { admin: boolean }) {
  return (
    <TableHeader>
      <TableRow>
        <TableHead className="h-9 text-xs font-normal">
          {copy.columns.tag}
        </TableHead>
        <TableHead className="h-9 w-[25%] text-xs font-normal">
          {copy.columns.group}
        </TableHead>
        <TableHead className="h-9 w-[13%] text-right text-xs font-normal">
          {copy.columns.asks}
        </TableHead>
        <TableHead className="h-9 w-[12%] text-right text-xs font-normal">
          {copy.columns.runs}
        </TableHead>
        <TableHead className="h-9 w-[20%] text-xs font-normal">
          {copy.columns.lastUsed}
        </TableHead>
        {admin ? (
          <TableHead className="h-9 w-12 text-xs font-normal">
            <span className="sr-only">{copy.actions('a tag')}</span>
          </TableHead>
        ) : null}
      </TableRow>
    </TableHeader>
  );
}

function TagTableRow({
  row,
  admin,
  onEdit,
  onRemove,
}: {
  row: TagRow;
  admin: boolean;
  onEdit: (tag: Tag) => void;
  onRemove: (tag: TagListItem) => void;
}) {
  return (
    <TableRow className="hover:bg-[var(--color-bg-highlight)]">
      <TableCell className="py-2">
        <span className="font-semibold break-words whitespace-normal">
          {row.label}
        </span>
      </TableCell>
      <TableCell className="py-2">
        {row.group ? (
          <Badge variant="neutral" size="xs" className="max-w-full truncate">
            {row.group}
          </Badge>
        ) : (
          copy.noFigure
        )}
      </TableCell>
      <TableCell className="py-2 text-right">
        <Count count={row.asks} />
      </TableCell>
      <TableCell className="py-2 text-right">
        <Count count={row.runs} />
      </TableCell>
      <TableCell className="py-2 text-[13px] text-[var(--color-text-tertiary)]">
        {row.lastUsed ?? copy.noFigure}
      </TableCell>
      {admin ? (
        <TableCell className="py-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                id={`tag-actions-${row.tag.id}`}
                size="kebab"
                variant="ghost"
                aria-label={copy.actions(row.label)}
              >
                <MoreVertical aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" width="actions">
              <DropdownMenuItem onSelect={() => onEdit(row.tag)}>
                <Pencil aria-hidden="true" />
                {copy.edit}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => onRemove(row.tag)}
              >
                <Trash2 aria-hidden="true" />
                {copy.remove}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      ) : null}
    </TableRow>
  );
}

// The pages these counts opened are removed until their replacements are
// built, so a count is plain text.
function Count({ count }: { count: number | null }) {
  return (
    <span
      className={cn(
        'font-numeric tabular-nums',
        count === null
          ? 'font-normal text-[var(--color-text-tertiary)]'
          : 'text-[var(--color-text-primary)]',
      )}
    >
      {count === null ? copy.noFigure : String(count)}
    </span>
  );
}
