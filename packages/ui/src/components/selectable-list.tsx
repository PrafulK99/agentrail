'use client';

import {
  createContext,
  use,
  useEffect,
  useId,
  useRef,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import { cn } from '../lib/utils';

type SelectableListState = {
  value: string | undefined;
  select: (value: string) => void;
  optionId: (value: string) => string;
};

const SelectableListContext = createContext<SelectableListState | null>(null);

/** A list option rendered outside the `SelectableList` it belongs to. */
class SelectableListContextError extends Error {
  override readonly name = 'SelectableListContextError';
}

function useSelectableList() {
  const state = use(SelectableListContext);
  if (state === null) {
    throw new SelectableListContextError(
      'Rendering a list option failed: a SelectableListItem must be inside a SelectableList',
    );
  }
  return state;
}

// The option a key moves to, by its position among `count` options; none for
// a key the list does not handle.
function targetIndex(key: string, current: number, count: number) {
  switch (key) {
    case 'ArrowDown':
      return current === -1 ? 0 : Math.min(current + 1, count - 1);
    case 'ArrowUp':
      return current === -1 ? count - 1 : Math.max(current - 1, 0);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return undefined;
  }
}

// Scrolls the list, and nothing around it, so the option shows below its
// section's sticky heading.
function keepInView(list: HTMLElement, option: HTMLElement) {
  const heading = option.closest('[role="group"]')?.firstElementChild;
  const covered = heading instanceof HTMLElement ? heading.offsetHeight : 0;
  const top = option.offsetTop - covered;
  const bottom = option.offsetTop + option.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (bottom > list.scrollTop + list.clientHeight)
    list.scrollTop = bottom - list.clientHeight;
}

function optionsOf(list: HTMLElement) {
  return [...list.querySelectorAll<HTMLElement>('[role="option"]')];
}

/**
 * A list of options, one chosen, for a list beside the detail of the chosen
 * one. The list takes focus as one stop; the arrow keys, Home and End choose
 * another option, and a click chooses the one clicked. The list scrolls on
 * its own and keeps the chosen option in view, however it was chosen.
 * Options may sit under section headings with a count.
 *
 * `value` is the chosen option's value while that option is in the list:
 * pass `undefined` when it is not, so the list never points at an option it
 * does not show.
 */
function SelectableList({
  value,
  onValueChange,
  className,
  children,
  ...props
}: Omit<
  ComponentProps<'div'>,
  'role' | 'tabIndex' | 'onKeyDown' | 'aria-activedescendant' | 'ref'
> & {
  value: string | undefined;
  onValueChange: (value: string) => void;
}) {
  const prefix = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const optionId = (option: string) =>
    `${prefix}-${option.replaceAll(/\s/g, '_')}`;
  useEffect(() => {
    const list = listRef.current;
    if (list === null || value === undefined) return;
    const option = optionsOf(list).find((one) => one.dataset.value === value);
    if (option !== undefined) keepInView(list, option);
  }, [value]);
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const options = optionsOf(event.currentTarget);
    const current = options.findIndex(
      (option) => option.dataset.value === value,
    );
    const target = targetIndex(event.key, current, options.length);
    if (target === undefined) return;
    event.preventDefault();
    const next = options[target]?.dataset.value;
    if (next !== undefined && next !== value) onValueChange(next);
  }
  return (
    <SelectableListContext value={{ value, select: onValueChange, optionId }}>
      <div
        ref={listRef}
        role="listbox"
        tabIndex={0}
        aria-activedescendant={
          value === undefined ? undefined : optionId(value)
        }
        data-slot="selectable-list"
        onKeyDown={move}
        className={cn(
          'relative flex min-w-0 flex-col overflow-y-auto outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]',
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </SelectableListContext>
  );
}

/** Options under one heading, with how many there are. */
function SelectableListSection({
  title,
  count,
  className,
  children,
}: {
  title: ReactNode;
  count: number;
  className?: string | undefined;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <div
      role="group"
      aria-labelledby={headingId}
      data-slot="selectable-list-section"
      className={className}
    >
      <div
        id={headingId}
        role="presentation"
        className="sticky top-0 z-[1] flex items-center justify-between gap-3 border-b border-[var(--color-border-default)] bg-[var(--color-bg-subtle)] px-3.5 py-2 text-[11px] leading-4 font-medium tracking-[0.06em] text-[var(--color-text-tertiary)] uppercase"
      >
        <span className="min-w-0 truncate">{title}</span>
        <span className="font-numeric tracking-normal tabular-nums">
          {count}
        </span>
      </div>
      {children}
    </div>
  );
}

/**
 * One option. The chosen one is filled and marked at its left edge; the
 * caller lays out what it shows.
 */
function SelectableListItem({
  value,
  className,
  children,
  ...props
}: Omit<ComponentProps<'div'>, 'role' | 'id' | 'onClick' | 'aria-selected'> & {
  value: string;
}) {
  const list = useSelectableList();
  return (
    <div
      role="option"
      id={list.optionId(value)}
      aria-selected={list.value === value}
      data-value={value}
      data-slot="selectable-list-item"
      onClick={() => list.select(value)}
      className={cn(
        'relative flex w-full min-w-0 cursor-pointer items-center gap-2.5 border-b border-[var(--color-border-subtle)] px-3.5 py-2.5 text-left text-[13px] transition-colors hover:bg-[var(--color-bg-highlight)] aria-selected:bg-[var(--color-bg-selected)] aria-selected:before:absolute aria-selected:before:inset-y-0 aria-selected:before:left-0 aria-selected:before:w-0.5 aria-selected:before:bg-[var(--color-tab-indicator)]',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export { SelectableList, SelectableListItem, SelectableListSection };
