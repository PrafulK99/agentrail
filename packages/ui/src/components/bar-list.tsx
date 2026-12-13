import type { ComponentProps } from 'react';

import { cn } from '../lib/utils';

export interface BarListItem {
  key: string;
  label: string;
  value: number;
  /** The value as a reader sees it: "29s", "6.3MB", "13%". */
  display: string;
  /** The bar's colour, a CSS colour; the foreground colour when absent. */
  colour?: string;
  /** Makes the row a button. */
  onSelect?: () => void;
}

/**
 * Rows of a label, its value, and a bar as long as the value against `max`
 * (the largest value when absent). With no rows it says `emptyText`.
 */
export function BarList({
  items,
  max,
  emptyText,
  className,
  ...props
}: Omit<ComponentProps<'ul'>, 'children'> & {
  items: readonly BarListItem[];
  max?: number;
  emptyText: string;
}) {
  if (items.length === 0)
    return <p className="text-xs text-muted-foreground">{emptyText}</p>;
  const top = max ?? Math.max(...items.map((item) => item.value));
  return (
    <ul
      data-slot="bar-list"
      className={cn('flex flex-col gap-2', className)}
      {...props}
    >
      {items.map((item) => {
        const row = (
          <>
            <span className="flex items-baseline justify-between gap-3 font-mono text-xs">
              <span className="truncate">{item.label}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {item.display}
              </span>
            </span>
            <span className="block h-1 w-full bg-muted">
              <span
                className="block h-full bg-foreground"
                style={{
                  width: `${String(top === 0 ? 0 : (item.value / top) * 100)}%`,
                  background: item.colour,
                }}
              />
            </span>
          </>
        );
        return (
          <li key={item.key}>
            {item.onSelect ? (
              <button
                type="button"
                onClick={item.onSelect}
                className="flex w-full cursor-pointer flex-col gap-1 text-left hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                {row}
              </button>
            ) : (
              <span className="flex flex-col gap-1">{row}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
