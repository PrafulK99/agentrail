'use client';

import { useContext, useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type {
  RecommendationSummary,
  WorkflowSummary,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { Input } from '@agentrail/ui/components/input';
import { Kbd } from '@agentrail/ui/components/kbd';
import { SidebarMenuButton } from '@agentrail/ui/components/sidebar';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { cn } from '@agentrail/ui/lib/utils';
import { Workflow } from 'lucide-react';
import { useRecommendationMatches } from '../../api/recommendations/queries';
import { useWorkflowMatches } from '../../api/workflows/queries';
import {
  SidebarLightbulb,
  SidebarSearch,
} from '../../components/layout/sidebar-icons';
import { errorMessage } from '../../lib/api-error-message';
import { OrganizationContext } from '../../lib/organization-context';
import { organizationCapabilities } from '../../lib/destinations';
import { routes } from '../../lib/routes';
import { useDebouncedSearch } from '../../lib/url-state';
import { contextCopy } from '../context/copy';
import { settingsCopy } from '../settings/copy';
import { RecommendationStatusPill } from '../recommendations/status';
import { useTour } from '../tour/tour-context';
import { workflowCopy } from '../workflows/copy';
import { lastAttemptTones } from '../workflows/last-attempt';
import { commandSearchCopy as copy } from './copy';
import {
  commandModifier,
  commandShortcutLabel,
  filterCommandDestinations,
  isCommandSearchShortcut,
  visibleCommandDestinations,
  type CommandDestination,
  type CommandDestinationGroup,
} from './destinations';
import { usePlatformModifier } from './use-platform-modifier';

const pageGroups: readonly CommandDestinationGroup[] = [
  'go',
  'setup',
  'organization',
  'personal',
];

const groupLabel: Record<CommandDestinationGroup, string> = {
  go: copy.go,
  setup: contextCopy.setup,
  organization: contextCopy.organization,
  personal: settingsCopy.personal,
};

// One row the arrow keys move through: a page, filtered here as you type,
// or a record the server matched. Each record kind is its own section after
// the pages.
type PaletteItem =
  | { kind: 'page'; destination: CommandDestination }
  | { kind: 'workflow'; workflow: WorkflowSummary }
  | { kind: 'recommendation'; recommendation: RecommendationSummary };

function itemHref(item: PaletteItem) {
  switch (item.kind) {
    case 'page':
      return item.destination.href;
    case 'workflow':
      return routes.workflow(item.workflow.id);
    case 'recommendation':
      return routes.recommendation(item.recommendation.id);
  }
}

type SearchState = 'idle' | 'loading' | 'error' | 'settled';

// Results for an older search stay hidden until the current one answers.
function searchState(
  needle: string,
  current: boolean,
  search: { isSuccess: boolean; isError: boolean; isFetching: boolean },
): SearchState {
  if (needle.length === 0) return 'idle';
  if (!current) return 'loading';
  if (search.isSuccess) return 'settled';
  return search.isError && !search.isFetching ? 'error' : 'loading';
}

export function CommandSearch() {
  const { active: inTour } = useTour();
  const [open, setOpen] = useState(false);
  const modifier = usePlatformModifier();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (inTour) return;
    function onKeyDown(event: KeyboardEvent) {
      if (window.innerWidth < 1024) return;
      if (
        !isCommandSearchShortcut(event, commandModifier(navigator.platform))
      ) {
        return;
      }
      event.preventDefault();
      const focused = document.activeElement;
      if (
        focused instanceof HTMLElement &&
        !dialog.current?.contains(focused)
      ) {
        previouslyFocused.current = focused;
      }
      setOpen((current) => !current);
    }
    function onResize() {
      if (window.innerWidth < 1024) setOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [inTour]);

  return (
    <>
      <SidebarMenuButton
        ref={trigger}
        aria-label={copy.label}
        type="button"
        variant="outline"
        tooltip={{
          children: copy.label,
          className: 'hidden min-[1024px]:inline-flex',
        }}
        aria-keyshortcuts={
          modifier === 'meta'
            ? 'Meta+K'
            : modifier === 'ctrl'
              ? 'Control+K'
              : undefined
        }
        onClick={(event) => {
          previouslyFocused.current = event.currentTarget;
          setOpen(true);
        }}
      >
        <SidebarSearch aria-hidden="true" />
        <span className="flex min-w-0 flex-1 items-center gap-2 group-data-[collapsible=icon]:hidden">
          {copy.label}
          {modifier ? (
            <kbd className="ml-auto font-sans text-xs">
              {commandShortcutLabel(modifier)}
            </kbd>
          ) : null}
        </span>
      </SidebarMenuButton>
      <Dialog open={open && !inTour} onOpenChange={setOpen}>
        <DialogContent
          ref={dialog}
          showCloseButton={false}
          aria-label={copy.title}
          className="top-[18%] flex max-h-[min(32rem,calc(100dvh-6rem))] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-lg"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = previouslyFocused.current;
            previouslyFocused.current = null;
            if (window.innerWidth >= 1024) {
              (target?.isConnected && target !== document.body
                ? target
                : trigger.current
              )?.focus();
            }
          }}
        >
          <DialogTitle className="sr-only">{copy.title}</DialogTitle>
          <DialogDescription className="sr-only">
            {copy.description}
          </DialogDescription>
          {/* Mounted with the dialog, so each opening starts empty. */}
          <CommandPalette onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

function CommandPalette({ onDone }: { onDone: () => void }) {
  const router = useRouter();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const organizationContext = useContext(OrganizationContext);
  // Pages filter on every keystroke; the server search waits for a pause.
  const [searched, setSearched] = useState('');
  const [query, setQuery] = useDebouncedSearch(searched, setSearched);
  const [active, setActive] = useState(0);
  const needle = query.trim();
  const workflowSearch = useWorkflowMatches(searched);
  const recommendationSearch = useRecommendationMatches(searched);
  const pages = filterCommandDestinations(
    visibleCommandDestinations(
      organizationCapabilities(organizationContext, { withAdmin: true }),
    ),
    query,
  );
  const pageItems = pageGroups.flatMap((group) =>
    pages.flatMap((destination): PaletteItem[] =>
      destination.group === group ? [{ kind: 'page', destination }] : [],
    ),
  );
  const current = needle.length > 0 && searched.trim() === needle;
  const workflowState = searchState(needle, current, workflowSearch);
  const recommendationState = searchState(
    needle,
    current,
    recommendationSearch,
  );
  const workflows =
    workflowState === 'settled' ? (workflowSearch.data ?? []) : [];
  const recommendations =
    recommendationState === 'settled' ? (recommendationSearch.data ?? []) : [];
  const items: PaletteItem[] = [
    ...pageItems,
    ...workflows.map((workflow): PaletteItem => ({
      kind: 'workflow',
      workflow,
    })),
    ...recommendations.map((recommendation): PaletteItem => ({
      kind: 'recommendation',
      recommendation,
    })),
  ];
  const selected = items.length === 0 ? -1 : Math.min(active, items.length - 1);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (selected < 0) return;
    document
      .getElementById(`${listId}-option-${selected}`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [listId, selected, query]);

  function openItem(item: PaletteItem) {
    onDone();
    router.push(itemHref(item));
  }

  function move(delta: number) {
    setActive((current) => {
      const index =
        items.length === 0 ? 0 : Math.min(current, items.length - 1);
      const last = Math.max(items.length - 1, 0);
      return Math.min(Math.max(index + delta, 0), last);
    });
  }

  const nothingMatches =
    needle.length > 0 &&
    items.length === 0 &&
    workflowState === 'settled' &&
    recommendationState === 'settled';

  return (
    <>
      <div className="flex items-center gap-3 border-b px-4">
        <SidebarSearch
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <Input
          ref={inputRef}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            selected >= 0 ? `${listId}-option-${selected}` : undefined
          }
          controlSize="compact"
          value={query}
          placeholder={copy.placeholder}
          aria-label={copy.label}
          className="h-12 border-0 bg-transparent px-0 shadow-none focus-visible:border-transparent focus-visible:bg-transparent focus-visible:ring-0"
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              move(1);
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              move(-1);
            } else if (event.key === 'Enter' && selected >= 0) {
              const item = items[selected];
              if (!item) return;
              event.preventDefault();
              openItem(item);
            }
          }}
        />
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label={copy.title}
        className="min-h-0 flex-1 overflow-y-auto p-2"
      >
        {nothingMatches ? (
          <p
            className="px-3 py-6 text-center text-sm text-muted-foreground"
            role="status"
          >
            {copy.noResults(needle)}
          </p>
        ) : (
          <>
            {pageGroups.map((group) => (
              <PaletteSection
                key={group}
                label={groupLabel[group]}
                listId={listId}
                items={items}
                selected={selected}
                include={(item) =>
                  item.kind === 'page' && item.destination.group === group
                }
                onHover={setActive}
                onOpen={openItem}
              />
            ))}
            <RecordSection
              label={copy.workflows}
              searching={copy.searchingWorkflows}
              kind="workflow"
              state={workflowState}
              listId={listId}
              items={items}
              selected={selected}
              error={workflowSearch.error}
              onRetry={() => void workflowSearch.refetch()}
              onHover={setActive}
              onOpen={openItem}
            />
            <RecordSection
              label={copy.recommendations}
              searching={copy.searchingRecommendations}
              kind="recommendation"
              state={recommendationState}
              listId={listId}
              items={items}
              selected={selected}
              error={recommendationSearch.error}
              onRetry={() => void recommendationSearch.refetch()}
              onHover={setActive}
              onOpen={openItem}
            />
          </>
        )}
      </div>
      <div className="flex gap-4 border-t px-4 py-2 text-[11px] text-muted-foreground">
        <span>
          <ShortcutKeys keys={['↑', '↓']} /> {copy.move}
        </span>
        <span>
          <ShortcutKeys keys={['↵']} /> {copy.open}
        </span>
        <span>
          <ShortcutKeys keys={['esc']} /> {copy.close}
        </span>
      </div>
    </>
  );
}

type SectionRows = {
  listId: string;
  items: PaletteItem[];
  selected: number;
  onHover: (index: number) => void;
  onOpen: (item: PaletteItem) => void;
};

// A section of records the server matched: a loading line, the failure
// with a retry, or its rows.
function RecordSection({
  label,
  searching,
  kind,
  state,
  error,
  onRetry,
  ...rows
}: SectionRows & {
  label: string;
  searching: string;
  kind: 'workflow' | 'recommendation';
  state: SearchState;
  error: unknown;
  onRetry: () => void;
}) {
  if (state === 'idle') return null;
  if (state === 'loading' || state === 'error') {
    return (
      <div className="pb-1">
        <SectionLabel>{label}</SectionLabel>
        {state === 'loading' ? (
          <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
            {searching}
          </p>
        ) : (
          <div
            role="alert"
            className="flex items-center gap-3 px-3 py-2 text-sm text-muted-foreground"
          >
            <span className="min-w-0 flex-1">{errorMessage(error)}</span>
            <Button
              type="button"
              size="compact"
              variant="outline"
              onClick={onRetry}
            >
              {copy.retry}
            </Button>
          </div>
        )}
      </div>
    );
  }
  return (
    <PaletteSection
      label={label}
      include={(item) => item.kind === kind}
      {...rows}
    />
  );
}

function PaletteSection({
  label,
  include,
  listId,
  items,
  selected,
  onHover,
  onOpen,
}: SectionRows & {
  label: string;
  include: (item: PaletteItem) => boolean;
}) {
  const rows = items.flatMap((item, index) =>
    include(item) ? [{ item, index }] : [],
  );
  if (rows.length === 0) return null;
  return (
    <div className="pb-1">
      <SectionLabel>{label}</SectionLabel>
      {rows.map(({ item, index }) => {
        const isSelected = index === selected;
        return (
          <button
            key={itemHref(item)}
            id={`${listId}-option-${index}`}
            type="button"
            role="option"
            aria-selected={isSelected}
            className={cn(
              'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm',
              isSelected && 'bg-accent text-accent-foreground',
            )}
            onMouseEnter={() => onHover(index)}
            onClick={() => onOpen(item)}
          >
            {item.kind === 'page' ? (
              <>
                <item.destination.icon
                  aria-hidden="true"
                  className="size-4 shrink-0"
                />
                <span className="min-w-0 flex-1 truncate">
                  {item.destination.label}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {label}
                </span>
              </>
            ) : item.kind === 'workflow' ? (
              <>
                <Workflow aria-hidden="true" className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  {item.workflow.title}
                </span>
                <WorkflowStatus workflow={item.workflow} />
              </>
            ) : (
              <>
                <SidebarLightbulb
                  aria-hidden="true"
                  className="size-4 shrink-0"
                />
                <span className="min-w-0 flex-1 truncate">
                  {item.recommendation.headline}
                </span>
                <RecommendationStatusPill
                  status={item.recommendation.status}
                  className="shrink-0"
                />
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

function WorkflowStatus({ workflow }: { workflow: WorkflowSummary }) {
  const last = workflow.lastAttempt;
  if (last === null) {
    return (
      <span className="shrink-0 text-xs text-muted-foreground">
        {workflowCopy.lastAttempts.none}
      </span>
    );
  }
  return (
    <StatusPill tone={lastAttemptTones[last.result]} className="shrink-0">
      {workflowCopy.lastAttempts[last.result]}
    </StatusPill>
  );
}

function SectionLabel({ children }: { children: string }) {
  return (
    <p className="px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
      {children}
    </p>
  );
}

function ShortcutKeys({ keys }: { keys: string[] }) {
  return (
    <>
      {keys.map((key) => (
        <Kbd key={key} className="mr-1">
          {key}
        </Kbd>
      ))}
    </>
  );
}
