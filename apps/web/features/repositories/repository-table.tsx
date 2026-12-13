'use client';

import { ArrowUpDown, Check, Code } from 'lucide-react';
import type { StarterRepository } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import { FilterChip } from '@agentrail/ui/components/filter-chip';
import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { RepositoryState } from '@agentrail/ui/components/repository-state';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { logoDevUrl } from '../../lib/logo-dev';
import { repositoryName } from '../executions/format';
import { repositoryCopy as copy } from './copy';
import { stackMarks, type RepositorySort, type ShownTag } from './model';

const sorts = [
  'name',
  'state',
  'framework',
  'prepared',
] as const satisfies readonly RepositorySort[];

export type RepositoryTableRow = {
  starter: StarterRepository;
  name: string;
  stackId: string;
  stackLabel: string;
  stackText: string;
  domain: string | undefined;
  state: StarterRepository['state'];
  tags: readonly ShownTag[];
};

export function StackFilter({
  stacks,
  value,
  total,
  onChange,
}: {
  stacks: readonly {
    id: string;
    label: string;
    domain: string | undefined;
    count: number;
  }[];
  value: string | undefined;
  total: number;
  onChange: (stackId: string | undefined) => void;
}) {
  const options = [
    { id: undefined, label: copy.all, domain: undefined, count: total },
    ...stacks.map((stack) => ({
      id: stack.id,
      label: stack.label,
      domain: stack.domain,
      count: stack.count,
    })),
  ];
  return (
    <div
      role="group"
      aria-label={copy.stackFilter}
      className="flex flex-wrap gap-1.5"
    >
      {options.map((option) => {
        const selected =
          option.id === value ||
          (option.id === undefined && value === undefined);
        return (
          <FilterChip
            key={option.id ?? 'all'}
            pressed={selected}
            onPressedChange={() => onChange(option.id)}
            count={option.count}
          >
            {option.domain ? (
              <LogoMark
                src={logoDevUrl(option.domain, 32)}
                name={option.label}
                className="size-4"
              />
            ) : null}
            {option.label}
          </FilterChip>
        );
      })}
    </div>
  );
}

export function RepositorySortMenu({
  value,
  onChange,
}: {
  value: RepositorySort;
  onChange: (value: RepositorySort) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="gap-1.5 px-2.5 font-normal data-[state=open]:border-[var(--color-border-accent)]"
        >
          <ArrowUpDown data-icon="inline-start" aria-hidden="true" />
          <span className="text-[var(--color-text-tertiary)]">
            {copy.sort}:
          </span>
          {copy.sorts[value]}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>{copy.sortBy}</DropdownMenuLabel>
        <DropdownMenuGroup>
          {sorts.map((sort) => (
            <DropdownMenuItem key={sort} onSelect={() => onChange(sort)}>
              {copy.sortMenu[sort]}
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

export function RepositoryTable({
  rows,
}: {
  rows: readonly RepositoryTableRow[];
}) {
  return (
    <Table className="table-fixed text-[13px] [&_th]:h-9 [&_th]:text-xs [&_th]:px-3 [&_td]:px-3">
      <TableHeader>
        <TableRow>
          <TableHead className="w-[34%]">{copy.columns.repository}</TableHead>
          <TableHead className="w-[14%]">{copy.columns.stack}</TableHead>
          <TableHead>{copy.columns.tags}</TableHead>
          <TableHead className="w-24">{copy.columns.state}</TableHead>
        </TableRow>
      </TableHeader>
      {rows.length > 0 ? (
        <TableBody>
          {rows.map((row) => (
            <RepositoryRow key={row.starter.id} row={row} />
          ))}
        </TableBody>
      ) : null}
    </Table>
  );
}

function RepositoryRow({ row }: { row: RepositoryTableRow }) {
  const { starter } = row;
  return (
    <TableRow className="hover:bg-[var(--color-bg-highlight)]">
      <TableCell className="py-2 whitespace-normal">
        <span className="flex flex-wrap items-center gap-1.5">
          <a
            href={starter.url}
            target="_blank"
            rel="noreferrer"
            title={repositoryName(starter.url)}
            className="font-semibold break-words hover:underline"
          >
            {starter.displayName}
          </a>
          {starter.isDefault ? (
            <Badge variant="accent" size="xs">
              {copy.default}
            </Badge>
          ) : null}
        </span>
      </TableCell>
      <TableCell className="py-2 whitespace-normal">
        <StackIcons frameworks={starter.frameworks} />
      </TableCell>
      <TableCell className="py-2 whitespace-normal">
        <TagList tags={row.tags} />
      </TableCell>
      <TableCell className="py-2">
        <RepositoryState state={starter.state}>
          {copy.states[starter.state]}
        </RepositoryState>
      </TableCell>
    </TableRow>
  );
}

function StackIcons({ frameworks }: { frameworks: readonly string[] }) {
  const marks = stackMarks(frameworks);
  if (marks.length === 0) {
    return <span className="text-muted-foreground">{copy.none}</span>;
  }
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {marks.map((mark, index) => (
        <span
          key={`${mark.label}:${String(index)}`}
          className="inline-flex items-center gap-1.5"
        >
          <LogoMark
            src={mark.domain ? logoDevUrl(mark.domain, 32) : undefined}
            name={mark.label}
            className="size-4"
          />
          {mark.label}
        </span>
      ))}
    </span>
  );
}

function TagList({ tags }: { tags: readonly ShownTag[] }) {
  if (tags.length === 0) {
    return <span className="text-muted-foreground">{copy.none}</span>;
  }
  return (
    <span className="flex flex-wrap gap-1.5">
      {tags.map((tag) => (
        <Badge key={tag.key} variant="neutral" size="xs">
          <Code aria-hidden="true" />
          {tag.label}
        </Badge>
      ))}
    </span>
  );
}
