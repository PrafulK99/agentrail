'use client';

import type { ReactNode } from 'react';

import { cn } from '../lib/utils';

/** A row or a column heading: its key, its words, and a quieter second line. */
export interface HeatMapAxis {
  readonly key: string;
  readonly label: ReactNode;
  readonly detail?: ReactNode;
}

/** One cell: how dark it is (0 lightest to 4 darkest), what it reads, and its words for a screen reader. */
export interface HeatMapCell {
  readonly level: 0 | 1 | 2 | 3 | 4;
  readonly value: ReactNode;
  readonly detail?: ReactNode;
  readonly label: string;
}

export interface HeatMapTableProps {
  readonly rows: readonly HeatMapAxis[];
  readonly columns: readonly HeatMapAxis[];
  /** The row axis's heading. */
  readonly rowHeading: ReactNode;
  /** The cell at a row and a column; null leaves it blank, as for nothing measured. */
  readonly cell: (rowKey: string, columnKey: string) => HeatMapCell | null;
  readonly selected?: { readonly row: string; readonly column: string };
  readonly onSelect?: (row: string, column: string) => void;
  /** What the table shows, for a screen reader. */
  readonly label: string;
  /** Words for each level, lightest first, drawn as a key under the table. */
  readonly scale?: readonly [
    ReactNode,
    ReactNode,
    ReactNode,
    ReactNode,
    ReactNode,
  ];
  readonly className?: string;
}

const LEVELS = [
  'bg-muted/40 text-foreground',
  'bg-chart-1/15 text-foreground',
  'bg-chart-1/35 text-foreground',
  'bg-chart-1 text-white dark:text-[var(--palette-ink-1000)]',
  'bg-primary text-primary-foreground',
] as const;

/**
 * A grid of rows by columns, each cell shaded by how much of something it
 * holds, so the darkest cells are where the eye goes first. A cell can be
 * picked to open what is behind it.
 */
export function HeatMapTable({
  rows,
  columns,
  rowHeading,
  cell,
  selected,
  onSelect,
  label,
  scale,
  className,
}: HeatMapTableProps) {
  return (
    <div className={cn('overflow-x-auto', className)}>
      <table
        aria-label={label}
        className="w-full border-separate border-spacing-[3px]"
      >
        <thead>
          <tr>
            <th className="text-muted-foreground px-1 py-1 text-left text-xs font-medium">
              {rowHeading}
            </th>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className="text-muted-foreground px-1 py-1 text-center align-bottom text-xs font-medium"
              >
                {column.label}
                {column.detail === undefined ? null : (
                  <span className="block font-normal">{column.detail}</span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th
                scope="row"
                className="max-w-72 py-1.5 pr-2 text-left text-sm font-normal"
              >
                {row.label}
                {row.detail === undefined ? null : (
                  <span className="text-muted-foreground block text-xs">
                    {row.detail}
                  </span>
                )}
              </th>
              {columns.map((column) => {
                const one = cell(row.key, column.key);
                if (one === null)
                  return <td key={column.key} className="bg-muted/20" />;
                const isSelected =
                  selected?.row === row.key && selected.column === column.key;
                const content = (
                  <>
                    <span className="font-numeric block text-base leading-tight font-semibold">
                      {one.value}
                    </span>
                    {one.detail === undefined ? null : (
                      <span className="font-numeric text-[11px]">
                        {one.detail}
                      </span>
                    )}
                  </>
                );
                return (
                  <td
                    key={column.key}
                    className={cn(
                      'h-13 min-w-14 p-0 text-center',
                      LEVELS[one.level],
                    )}
                  >
                    {onSelect === undefined ? (
                      <span aria-label={one.label} className="block p-0.5">
                        {content}
                      </span>
                    ) : (
                      <button
                        type="button"
                        aria-label={one.label}
                        aria-pressed={isSelected}
                        onClick={() => onSelect(row.key, column.key)}
                        className={cn(
                          'focus-visible:ring-ring block size-full cursor-pointer p-0.5 outline-none hover:ring-2 hover:ring-muted-foreground/60 hover:ring-inset focus-visible:ring-2 focus-visible:ring-inset',
                          isSelected && 'ring-foreground ring-2 ring-inset',
                        )}
                      >
                        {content}
                      </button>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {scale === undefined ? null : (
        <ol className="text-muted-foreground mt-2 flex flex-wrap gap-3 text-xs">
          {scale.map((words, level) => (
            <li key={level} className="flex items-center gap-1">
              <span
                aria-hidden
                className={cn('inline-block h-3 w-4 border', LEVELS[level])}
              />
              {words}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
