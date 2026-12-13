'use client';

import * as React from 'react';
import { Tabs as TabsPrimitive } from 'radix-ui';

import { cn } from '../lib/utils';
import { Badge } from './badge';
import { CountBadge } from './count-badge';

function Tabs({
  className,
  orientation = 'horizontal',
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      orientation={orientation}
      data-slot="tabs"
      data-orientation={orientation}
      className={cn(
        'group/tabs flex gap-2 data-[orientation=horizontal]:flex-col',
        className,
      )}
      {...props}
    />
  );
}

// Underline tabs: 40px, or 44px for sections that carry an icon. One 2px
// indicator slides under the active tab; until it is measured (and on the
// server) each tab draws its own. `layout="fill"` spreads the tabs in equal
// columns across the row.
function TabsList({
  className,
  size = 'default',
  layout = 'default',
  children,
  ref,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & {
  size?: 'default' | 'lg';
  layout?: 'default' | 'fill';
}) {
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const indicatorRef = React.useRef<HTMLSpanElement | null>(null);

  React.useLayoutEffect(() => {
    const list = listRef.current;
    const indicator = indicatorRef.current;
    if (!list || !indicator) return;
    // Without ResizeObserver each tab keeps its own CSS underline.
    if (typeof ResizeObserver !== 'function') return;
    let frame = 0;
    const observed = new Set<Element>();
    const resize = new ResizeObserver(() => place());
    function place() {
      if (!list || !indicator) return;
      const triggers = [
        ...list.querySelectorAll<HTMLElement>('[data-slot=tabs-trigger]'),
      ].filter((trigger) => trigger.closest('[data-slot=tabs-list]') === list);
      // Each tab is watched once; a new one joins as it appears.
      for (const trigger of triggers) {
        if (observed.has(trigger)) continue;
        observed.add(trigger);
        resize.observe(trigger);
      }
      const active = triggers.find(
        (trigger) => trigger.dataset.state === 'active',
      );
      if (!active) {
        delete list.dataset.indicator;
        return;
      }
      const listBox = list.getBoundingClientRect();
      const activeBox = active.getBoundingClientRect();
      // Not laid out yet (a hidden container): keep the tab's own underline
      // until the observer sees it take a size.
      if (activeBox.width <= 0) {
        delete list.dataset.indicator;
        return;
      }
      const left = activeBox.left - listBox.left + list.scrollLeft + 12;
      indicator.style.width = `${String(Math.max(0, activeBox.width - 24))}px`;
      indicator.style.transform = `translateX(${String(left)}px)`;
      if (list.dataset.indicator) return;
      // Placed without a slide first; it slides from the next change on.
      list.dataset.indicator = 'placed';
      frame = requestAnimationFrame(() => {
        list.dataset.indicator = 'ready';
      });
    }
    place();
    resize.observe(list);
    const mutation = new MutationObserver(place);
    mutation.observe(list, {
      attributes: true,
      attributeFilter: ['data-state'],
      childList: true,
      subtree: true,
    });
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
    };
  }, []);

  return (
    <TabsPrimitive.List
      ref={(element) => {
        listRef.current = element;
        if (typeof ref === 'function') return ref(element);
        if (ref) ref.current = element;
      }}
      data-slot="tabs-list"
      data-size={size}
      data-layout={layout}
      className={cn(
        'group/tabs-list relative inline-flex w-fit items-center',
        'group-data-[orientation=vertical]/tabs:h-auto group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:flex-col group-data-[orientation=vertical]/tabs:items-stretch group-data-[orientation=vertical]/tabs:justify-start group-data-[orientation=vertical]/tabs:bg-muted/30',
        size === 'lg' ? 'h-11' : 'h-10',
        layout === 'fill' && 'w-full *:data-[slot=tabs-trigger]:flex-1',
        className,
      )}
      {...props}
    >
      {children}
      <span
        ref={indicatorRef}
        aria-hidden="true"
        data-slot="tabs-indicator"
        className="pointer-events-none absolute bottom-0 left-0 h-0.5 bg-[var(--color-tab-indicator)] opacity-0 group-data-indicator/tabs-list:opacity-100 group-data-[indicator=ready]/tabs-list:transition-[transform,width] group-data-[indicator=ready]/tabs-list:duration-[var(--motion-panel-in)] group-data-[indicator=ready]/tabs-list:ease-[cubic-bezier(0.2,0,0,1)] group-data-[orientation=vertical]/tabs:hidden motion-reduce:transition-none!"
      />
    </TabsPrimitive.List>
  );
}

// A tab may carry a count (a CountBadge, in its active colour on the selected
// tab) and a trailing xs badge such as "New".
function TabsTrigger({
  className,
  children,
  count,
  badge,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger> & {
  count?: number | string;
  badge?: string;
}) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "group/tabs-trigger relative inline-flex h-full cursor-pointer items-center justify-center gap-2 px-3 text-sm whitespace-nowrap text-[var(--color-text-muted-strong)] transition-colors hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 data-[state=active]:font-medium data-[state=active]:text-[var(--color-text-primary)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        'group-data-[orientation=vertical]/tabs:h-auto group-data-[orientation=vertical]/tabs:justify-start group-data-[orientation=vertical]/tabs:rounded-md group-data-[orientation=vertical]/tabs:px-2 group-data-[orientation=vertical]/tabs:py-3 group-data-[orientation=vertical]/tabs:whitespace-normal group-data-[orientation=vertical]/tabs:data-[state=active]:bg-accent group-data-[orientation=vertical]/tabs:after:hidden',
        'after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:bg-[var(--color-tab-indicator)] after:opacity-0 after:transition-opacity data-[state=active]:after:opacity-100 group-data-indicator/tabs-list:after:hidden motion-reduce:after:transition-none',
        className,
      )}
      {...props}
    >
      {children}
      {count === undefined ? null : (
        <CountBadge className="group-data-[state=active]/tabs-trigger:bg-[var(--color-bg-count-active)]">
          {typeof count === 'number' ? count.toLocaleString('en-US') : count}
        </CountBadge>
      )}
      {badge ? (
        <Badge variant="accent" size="xs">
          {badge}
        </Badge>
      ) : null}
    </TabsPrimitive.Trigger>
  );
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn('flex-1 text-sm outline-none', className)}
      {...props}
    />
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent };
