'use client';

import * as React from 'react';
import { Slot } from 'radix-ui';

import { cn } from '../lib/utils';
import { Checkbox } from './checkbox';
import { EmptyState } from './empty-state';
import { Skeleton } from './skeleton';

const TableFrameContext = React.createContext(false);

// The bordered box around a table and, when there is one, its pager. The
// header fill and row rules stay on the table; this only owns the outer edge
// so the pager sits on the same border.
function TableFrame({
  className,
  children,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <TableFrameContext value={true}>
      <div
        data-slot="table-frame"
        className={cn(
          'overflow-hidden rounded-lg border bg-background',
          '[&_[data-slot=table-pagination]]:border-t',
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </TableFrameContext>
  );
}

function Table({
  className,
  presentation = 'default',
  wrapperClassName,
  ...props
}: React.ComponentProps<'table'> & {
  presentation?: 'default' | 'people';
  wrapperClassName?: string;
}) {
  const framed = React.use(TableFrameContext);
  return (
    <div
      data-slot="table-container"
      className={cn(
        'relative w-full overflow-x-auto',
        framed ? 'rounded-none border-0' : 'rounded-lg border',
        !framed && presentation === 'people' && 'rounded-md',
        wrapperClassName,
        framed && 'rounded-none border-0',
      )}
    >
      <table
        data-slot="table"
        data-presentation={presentation}
        className={cn(
          'w-full caption-bottom border-collapse text-sm',
          presentation === 'people' &&
            'text-[13px] [&_thead]:sticky [&_thead]:top-0 [&_thead]:bg-background [&_th]:h-9 [&_th]:py-2 [&_th]:text-xs [&_td]:h-11 [&_td]:py-2',
          className,
        )}
        {...props}
      />
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return (
    <thead
      data-slot="table-header"
      className={cn('bg-background [&_tr]:border-b', className)}
      {...props}
    />
  );
}

function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return (
    <tbody
      data-slot="table-body"
      className={cn('[&_tr:last-child]:border-0', className)}
      {...props}
    />
  );
}

function TableFooter({ className, ...props }: React.ComponentProps<'tfoot'>) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        'border-t bg-muted/50 font-medium [&>tr]:last:border-b-0',
        className,
      )}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        'border-b transition-colors data-[state=selected]:bg-muted',
        'has-[[data-slot=table-row-link]]:relative has-[[data-slot=table-row-link]]:cursor-pointer has-[[data-slot=table-row-link]]:hover:bg-muted/50',
        className,
      )}
      {...props}
    />
  );
}

/**
 * The link a whole row opens: it covers the row, so the row opens it wherever
 * it is clicked. Anything else to click in that row sits above it.
 */
function TableRowLink({
  className,
  ...props
}: React.ComponentProps<typeof Slot.Root>) {
  return (
    <Slot.Root
      data-slot="table-row-link"
      className={cn(
        "outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring",
        className,
      )}
      {...props}
    />
  );
}

// A 36px header cell in 12px tertiary ink.
function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        'h-9 px-3 py-2 text-left align-middle text-xs font-medium text-[var(--color-text-tertiary)] [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
        className,
      )}
      {...props}
    />
  );
}

function TableCell({ className, ...props }: React.ComponentProps<'td'>) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        'px-3 py-2 align-middle text-[13px] [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
        className,
      )}
      {...props}
    />
  );
}

/**
 * The 40px select-all column header: its checkbox is indeterminate while some
 * rows, not all, are ticked.
 */
function TableSelectHead({
  checked,
  onCheckedChange,
  label,
  disabled,
  className,
  ...props
}: Omit<React.ComponentProps<'th'>, 'children'> & {
  checked: boolean | 'indeterminate';
  onCheckedChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <TableHead
      data-slot="table-select-head"
      className={cn('w-10 px-0', className)}
      {...props}
    >
      <span className="flex items-center justify-center">
        <Checkbox
          checked={checked}
          disabled={disabled}
          aria-label={label}
          onCheckedChange={(next) => onCheckedChange(next === true)}
        />
      </span>
    </TableHead>
  );
}

// A row's tick in the 40px select column.
function TableSelectCell({
  checked,
  onCheckedChange,
  label,
  disabled,
  className,
  ...props
}: Omit<React.ComponentProps<'td'>, 'children'> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <TableCell
      data-slot="table-select-cell"
      className={cn('relative z-10 w-10 px-0', className)}
      {...props}
    >
      <span className="flex items-center justify-center">
        <Checkbox
          checked={checked}
          disabled={disabled}
          aria-label={label}
          onCheckedChange={(next) => onCheckedChange(next === true)}
        />
      </span>
    </TableCell>
  );
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<'caption'>) {
  return (
    <caption
      data-slot="table-caption"
      className={cn('mt-4 text-sm text-muted-foreground', className)}
      {...props}
    />
  );
}

function TableState({
  columns,
  state,
  title,
  description,
  action,
  illustration,
}: {
  columns: number;
  state: 'loading' | 'empty' | 'error';
  title: string;
  description?: string;
  action?: React.ReactNode;
  illustration?: React.ReactNode;
}) {
  if (state === 'loading')
    return (
      <>
        {[0, 1, 2, 3].map((row) => (
          <TableRow key={row} aria-hidden={row === 0 ? undefined : true}>
            {Array.from({ length: columns }, (_, column) => (
              <TableCell key={column}>
                {row === 0 && column === 0 ? (
                  <span role="status" className="sr-only">
                    {title}
                  </span>
                ) : null}
                <Skeleton
                  aria-hidden="true"
                  className="h-4 w-3/4 motion-reduce:animate-none"
                />
              </TableCell>
            ))}
          </TableRow>
        ))}
      </>
    );
  return (
    <TableRow>
      <TableCell colSpan={columns}>
        <EmptyState
          role={state === 'error' ? 'alert' : 'status'}
          className={cn('px-3 py-8', illustration && 'py-10')}
          {...(illustration ? { illustration } : {})}
          title={title}
          {...(description ? { description } : {})}
          {...(action ? { action } : {})}
        />
      </TableCell>
    </TableRow>
  );
}

export {
  Table,
  TableFrame,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableRowLink,
  TableCell,
  TableCaption,
  TableSelectCell,
  TableSelectHead,
  TableState,
};
