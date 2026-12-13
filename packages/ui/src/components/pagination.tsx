'use client';

import * as React from 'react';
import {
  ChevronsLeftIcon,
  ChevronsRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  MoreHorizontalIcon,
} from 'lucide-react';

import { cn } from '../lib/utils';
import { Button, buttonVariants } from './button';
import { Kbd } from './kbd';

const pagerCopy = { previous: 'Previous', next: 'Next' } as const;

function Pagination({ className, ...props }: React.ComponentProps<'nav'>) {
  return (
    <nav
      role="navigation"
      aria-label="pagination"
      data-slot="pagination"
      className={cn('mx-auto flex w-full justify-center', className)}
      {...props}
    />
  );
}

function TablePagination({
  page,
  pageCount,
  rowsPerPage,
  range,
  totalItems,
  openEnded = false,
  onPageChange,
  onRowsPerPageChange,
  rowsPerPageOptions = [5, 10, 20, 50],
  className,
}: {
  page: number;
  pageCount: number;
  rowsPerPage: number;
  range: string;
  totalItems: number | string;
  /** More pages follow `pageCount`, so no last page is named or offered. */
  openEnded?: boolean;
  onPageChange: (page: number) => void;
  onRowsPerPageChange: (rows: number) => void;
  rowsPerPageOptions?: readonly number[];
  className?: string;
}) {
  const pages = openEnded
    ? openEndedPages(page, pageCount)
    : paginationPages(page, pageCount);
  const previousDisabled = page <= 1;
  const nextDisabled = page >= pageCount;
  return (
    <nav
      aria-label="Pagination"
      data-slot="table-pagination"
      className={cn(
        'flex min-h-12 w-full items-center justify-between px-3 py-2 text-[13px]',
        className,
      )}
    >
      <p className="flex gap-1 leading-[18px]">
        <span className="font-numeric font-semibold text-[var(--color-text-primary)]">
          {range}
        </span>
        <span className="text-[var(--color-text-tertiary)]">of</span>
        <span className="text-[var(--color-text-tertiary)]">{totalItems}</span>
      </p>
      <div className="flex items-center gap-3">
        <label className="relative flex h-[30px] cursor-pointer items-center gap-1.5 rounded-md px-2 hover:bg-[var(--color-bg-highlight)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring">
          <span
            aria-hidden="true"
            className="pointer-events-none font-numeric text-[13px] leading-[18px] font-semibold text-[var(--color-text-primary)]"
          >
            {rowsPerPage}
          </span>
          <span
            aria-hidden="true"
            className="pointer-events-none flex items-center gap-1.5 text-[var(--color-text-tertiary)]"
          >
            per page
            <ChevronDownIcon className="size-3.5" />
          </span>
          <select
            aria-label="Rows per page"
            value={rowsPerPage}
            onChange={(event) =>
              onRowsPerPageChange(Number(event.currentTarget.value))
            }
            className="absolute inset-0 cursor-pointer opacity-0"
          >
            {rowsPerPageOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <span
          aria-hidden="true"
          className="h-4 w-px bg-[var(--color-border-button)]"
        />
        <div className="flex items-center gap-0.5">
          {pageCount > 2 ? (
            <PageButton
              label="Go to first page"
              disabled={previousDisabled}
              onClick={() => onPageChange(1)}
            >
              <ChevronsLeftIcon />
            </PageButton>
          ) : null}
          <PageButton
            label="Go to previous page"
            disabled={previousDisabled}
            onClick={() => onPageChange(page - 1)}
          >
            <ChevronLeftIcon />
          </PageButton>
          {pages.map((value, index) =>
            value === null ? (
              <span
                key={`ellipsis-${String(index)}`}
                className="flex size-[30px] items-center justify-center"
              >
                <MoreHorizontalIcon aria-hidden="true" className="size-3.5" />
              </span>
            ) : (
              <PageButton
                key={value}
                label={`Go to page ${String(value)}`}
                active={value === page}
                onClick={() => onPageChange(value)}
              >
                {value}
              </PageButton>
            ),
          )}
          <PageButton
            label="Go to next page"
            disabled={nextDisabled}
            onClick={() => onPageChange(page + 1)}
          >
            <ChevronRightIcon />
          </PageButton>
          {pageCount > 2 && !openEnded ? (
            <PageButton
              label="Go to last page"
              disabled={nextDisabled}
              onClick={() => onPageChange(pageCount)}
            >
              <ChevronsRightIcon />
            </PageButton>
          ) : null}
        </div>
      </div>
    </nav>
  );
}

function PageButton({
  label,
  active = false,
  ...props
}: React.ComponentProps<'button'> & {
  label: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex size-[30px] cursor-pointer items-center justify-center rounded-md font-numeric text-[13px] leading-[18px] font-medium text-[var(--color-text-tertiary)] outline-none hover:bg-[var(--color-bg-highlight)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-3.5',
        active &&
          'bg-[var(--color-bg-soft)] font-semibold text-[var(--color-text-primary)]',
      )}
      {...props}
    />
  );
}

function paginationPages(page: number, pageCount: number) {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }
  if (page <= 4) return [1, 2, 3, 4, 5, null, pageCount];
  if (page >= pageCount - 3)
    return [
      1,
      null,
      pageCount - 4,
      pageCount - 3,
      pageCount - 2,
      pageCount - 1,
      pageCount,
    ];
  return [1, null, page - 1, page, page + 1, null, pageCount];
}

function openEndedPages(page: number, pageCount: number) {
  const last = Math.min(page + 1, pageCount);
  if (last <= 5) {
    return [...Array.from({ length: last }, (_, index) => index + 1), null];
  }
  return [1, null, ...range(page - 1, last), null];
}

function range(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

/**
 * Previous and next through a short run of records, with the position between
 * them: the current number in primary ink, the total in tertiary, Chakra Petch
 * 12. `label` reads the position, such as "Alert 2 of 4". `separator` is the
 * word or mark between the two numbers ("/" unless given, such as "of").
 * `display="count"` shows only the position. `shortcuts` binds K (previous)
 * and J (next) while focus is outside a text field, and shows them as key
 * hints.
 */
function Pager({
  index,
  count,
  onPrevious,
  onNext,
  label,
  separator = '/',
  display = 'controls',
  shortcuts = false,
  previousLabel = pagerCopy.previous,
  nextLabel = pagerCopy.next,
  className,
}: {
  index: number;
  count: number;
  onPrevious: () => void;
  onNext: () => void;
  label: string;
  separator?: string;
  display?: 'controls' | 'count';
  shortcuts?: boolean;
  previousLabel?: string;
  nextLabel?: string;
  className?: string | undefined;
}) {
  const atFirst = index <= 1;
  const atLast = index >= count;
  const step = React.useEffectEvent((key: string) => {
    if (key === 'k' && !atFirst) onPrevious();
    if (key === 'j' && !atLast) onNext();
  });
  React.useEffect(() => {
    if (!shortcuts || display === 'count') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      if (event.defaultPrevented || typing(event.target)) return;
      step(event.key.toLowerCase());
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [shortcuts, display]);

  const position = (
    <span
      role="status"
      aria-label={label}
      className="min-w-[42px] text-center font-numeric text-xs leading-4 font-medium whitespace-nowrap text-[var(--color-text-tertiary)]"
    >
      <span aria-hidden="true">
        <span className="text-[var(--color-text-primary)]">{index}</span>{' '}
        {separator} {count}
      </span>
    </span>
  );
  if (display === 'count') {
    return (
      <span data-slot="pager" className={cn('inline-flex', className)}>
        {position}
      </span>
    );
  }
  return (
    <span
      data-slot="pager"
      className={cn('inline-flex items-center gap-0.5', className)}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={previousLabel}
        aria-keyshortcuts={shortcuts ? 'K' : undefined}
        disabled={atFirst}
        onClick={onPrevious}
      >
        <ChevronLeftIcon />
      </Button>
      {position}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={nextLabel}
        aria-keyshortcuts={shortcuts ? 'J' : undefined}
        disabled={atLast}
        onClick={onNext}
      >
        <ChevronRightIcon />
      </Button>
      {shortcuts ? (
        <span aria-hidden="true" className="ml-1.5 inline-flex gap-[3px]">
          <Kbd>K</Kbd>
          <Kbd>J</Kbd>
        </span>
      ) : null}
    </span>
  );
}

function typing(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement)
  );
}

function PaginationContent({
  className,
  ...props
}: React.ComponentProps<'ul'>) {
  return (
    <ul
      data-slot="pagination-content"
      className={cn('flex flex-row items-center gap-1', className)}
      {...props}
    />
  );
}

function PaginationItem({ className, ...props }: React.ComponentProps<'li'>) {
  return (
    <li data-slot="pagination-item" className={cn('', className)} {...props} />
  );
}

type PaginationLinkProps = {
  isActive?: boolean;
} & Pick<React.ComponentProps<typeof Button>, 'size'> &
  React.ComponentProps<'a'>;

function PaginationLink({
  className,
  isActive,
  size = 'icon',
  ...props
}: PaginationLinkProps) {
  return (
    <a
      aria-current={isActive ? 'page' : undefined}
      data-slot="pagination-link"
      data-active={isActive}
      className={cn(
        buttonVariants({
          variant: isActive ? 'primary' : 'ghost',
          size,
        }),
        className,
      )}
      {...props}
    />
  );
}

function PaginationPrevious({
  className,
  ...props
}: React.ComponentProps<typeof PaginationLink>) {
  return (
    <PaginationLink
      aria-label="Go to previous page"
      size="default"
      className={cn('gap-1 pl-2.5', className)}
      {...props}
    >
      <ChevronLeftIcon />
      <span>Previous</span>
    </PaginationLink>
  );
}

function PaginationNext({
  className,
  ...props
}: React.ComponentProps<typeof PaginationLink>) {
  return (
    <PaginationLink
      aria-label="Go to next page"
      size="default"
      className={cn('gap-1 pr-2.5', className)}
      {...props}
    >
      <span>Next</span>
      <ChevronRightIcon />
    </PaginationLink>
  );
}

function PaginationEllipsis({
  className,
  ...props
}: React.ComponentProps<'span'>) {
  return (
    <span
      aria-hidden
      data-slot="pagination-ellipsis"
      className={cn('flex size-9 items-center justify-center', className)}
      {...props}
    >
      <MoreHorizontalIcon className="size-4" />
      <span className="sr-only">More pages</span>
    </span>
  );
}

export {
  Pager,
  Pagination,
  TablePagination,
  PaginationContent,
  PaginationLink,
  PaginationItem,
  PaginationPrevious,
  PaginationNext,
  PaginationEllipsis,
};
