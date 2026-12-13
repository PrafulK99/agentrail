'use client';

import { useRef, useState, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, KeyRound, Plus, XIcon } from 'lucide-react';
import {
  JOURNEY_SOURCE_KINDS,
  recordingGap,
  type JourneySource,
  type JourneySourceKind,
} from '@agentrail/contracts';
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@agentrail/ui/components/alert';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogKeyHint,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Input } from '@agentrail/ui/components/input';
import {
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@agentrail/ui/components/sheet';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { toast } from '@agentrail/ui/components/sonner';
import { Switch } from '@agentrail/ui/components/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableState,
} from '@agentrail/ui/components/table';
import {
  useReplaceJourneyHashKeyMutation,
  useRevokeJourneySourceMutation,
  useSetJourneySourcePayloadCaptureMutation,
} from '../../api/journeys/mutations';
import { useJourneySourcePages } from '../../api/journeys/queries';
import type { JourneySourceFilters } from '../../api/journeys/requests';
import { hasBlockingQueryError } from '../../api/query-state';
import { useSettingsOverview } from '../../api/settings-overview/queries';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { LoadMore } from '../../components/feedback/load-more';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import {
  useDebouncedSearch,
  useLocationSearch,
  useReplaceSearchParams,
} from '../../lib/url-state';
import { journeysCopy } from '../journeys/copy';
import { ReplacedHashKeyDialog } from '../journeys/created-source';
import { dateTime, timeAgo } from '../journeys/format';
import { SetupChooser } from '../journeys/setup-chooser';
import { journeySetupCopy } from '../journeys/setup-copy';
import { useSourceFlow } from '../journeys/source-flow';
import { AskCoonForPullRequest } from '../sdk-install/coon-pull-request';
import {
  InstallSteps,
  installable,
  type InstallableKind,
} from '../sdk-install/sdk-install';
import {
  ActiveFilters,
  FilterButton,
  SettingsFilterSheet,
  type ActiveFilter,
} from '../settings/filter-sheet';
import { PageSample } from '../tour/page-sample';
import { settingsCopy } from '../settings/copy';
import { sourcesCopy as copy } from './copy';

const COLUMNS = 4;
const ANY = '';
const SOURCE_STATES = ['awaiting_first_event', 'receiving'] as const;

type SourceState = (typeof SOURCE_STATES)[number];

type SourceFilters = {
  q: string;
  state: SourceState | typeof ANY;
  kind: JourneySourceKind | typeof ANY;
};

function readFilters(params: URLSearchParams): SourceFilters {
  return {
    q: (params.get('q') ?? '').trim(),
    state: SOURCE_STATES.find((one) => one === params.get('state')) ?? ANY,
    kind: JOURNEY_SOURCE_KINDS.find((one) => one === params.get('kind')) ?? ANY,
  };
}

// The filters the API is sent: none of the empty ones.
function sentFilters(filters: SourceFilters): JourneySourceFilters {
  return {
    ...(filters.q ? { q: filters.q } : {}),
    ...(filters.state ? { state: filters.state } : {}),
    ...(filters.kind ? { kind: filters.kind } : {}),
  };
}

// Whether every source is on screen: none filtered out, none unread.
function wholeList(
  narrowed: boolean,
  pages: ReturnType<typeof useJourneySourcePages>,
) {
  return (
    !narrowed &&
    !hasBlockingQueryError(pages) &&
    pages.data !== undefined &&
    !pages.hasNextPage
  );
}

function activeFilters(
  filters: SourceFilters,
  replace: (changes: Record<string, string | undefined>) => void,
): ActiveFilter[] {
  const active: ActiveFilter[] = [];
  if (filters.state)
    active.push({
      key: 'state',
      label: copy.stateFilter,
      value: copy.states[filters.state],
      onRemove: () => replace({ state: undefined }),
    });
  if (filters.kind)
    active.push({
      key: 'kind',
      label: copy.kindFilter,
      value: journeysCopy.sourceKind(filters.kind),
      onRemove: () => replace({ kind: undefined }),
    });
  return active;
}

// The journey sources that send events, and adding a new one. Admin only.
export function SourcesScreen() {
  const { role } = useOrganization();
  const real = useJourneySourcePages(role === 'admin');
  return (
    <PageSample
      pending={role === 'admin' && real.isPending}
      empty={
        real.isSuccess &&
        real.data.pages.every((page) => page.items.length === 0)
      }
    >
      <SourcesContent />
    </PageSample>
  );
}

function SourcesContent() {
  const { organization, workspace, role } = useOrganization();
  if (role !== 'admin')
    return (
      <Alert>
        <AlertDescription>{journeysCopy.adminOnly}</AlertDescription>
      </Alert>
    );
  return <AdminSources key={`${organization.id}:${workspace.id}`} />;
}

function AdminSources() {
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  const filters = readFilters(params);
  const sent = sentFilters(filters);
  const narrowed = Object.keys(sent).length > 0;
  const chosen = params.get('source') ?? '';
  const [search, setSearch] = useDebouncedSearch(filters.q, (value) =>
    replace({ q: value.trim() || undefined }),
  );
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [finishing, setFinishing] = useState<JourneySource>();
  const keptFinishing = useKept(finishing);
  const pages = useJourneySourcePages(true, sent);
  const overview = useSettingsOverview(true);
  const blocked = hasBlockingQueryError(pages);
  const sources = blocked
    ? []
    : (pages.data?.pages.flatMap((page) => page.items) ?? []);
  // Where focus goes when the control that opened a dialog is gone.
  const heading = useRef<HTMLHeadingElement>(null);
  const finishButton = useRef<HTMLButtonElement | null>(null);
  // Said only of the whole, unfiltered list: a page not read yet, or a
  // source filtered out, may hold an edge.
  const gap = wholeList(narrowed, pages) ? recordingGap(sources) : null;
  const total = overview.isError ? undefined : overview.data?.sources.total;

  function clearFilters() {
    setSearch('');
    replace({ q: undefined, state: undefined, kind: undefined });
  }

  const active = activeFilters(filters, replace);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <SourcesToolbar
        heading={heading}
        total={total}
        search={search}
        onSearch={setSearch}
        activeFilters={active.length}
        filtersOpen={filtersOpen}
        onOpenFilters={() => setFiltersOpen(true)}
        gap={gap}
      />
      <ActiveFilters filters={active} onClear={clearFilters} />
      <SourcesReadError pages={pages} />
      {blocked ? null : (
        <SourceTable
          sources={sources}
          loading={pages.isPending}
          empty={pages.isSuccess && sources.length === 0}
          narrowed={narrowed}
          onClear={clearFilters}
          readAt={pages.dataUpdatedAt}
          chosen={chosen}
          onOpen={(source) => replace({ source: source.id })}
          onFinish={(source, button) => {
            finishButton.current = button;
            setFinishing(source);
          }}
        />
      )}
      <LoadMore
        hasNextPage={pages.hasNextPage && !blocked}
        isFetchingNextPage={pages.isFetchingNextPage}
        fetchNextPage={pages.fetchNextPage}
        label={journeysCopy.moreSources}
        loadingLabel={journeysCopy.loadingMore}
      />
      <SettingsFilterSheet
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        groups={[
          {
            key: 'state',
            label: copy.stateFilter,
            options: [
              { value: ANY, label: copy.anyState },
              ...SOURCE_STATES.map((state) => ({
                value: state,
                label: copy.states[state],
              })),
            ],
          },
          {
            key: 'kind',
            label: copy.kindFilter,
            options: [
              { value: ANY, label: copy.anyKind },
              ...JOURNEY_SOURCE_KINDS.map((kind) => ({
                value: kind,
                label: journeysCopy.sourceKind(kind),
              })),
            ],
          },
        ]}
        values={{ state: filters.state, kind: filters.kind }}
        defaults={{ state: ANY, kind: ANY }}
        onApply={(values) =>
          replace({
            state: values.state || undefined,
            kind: values.kind || undefined,
          })
        }
      />
      <SourceSheet
        sources={sources}
        chosen={chosen}
        readAt={pages.dataUpdatedAt}
        onNavigate={(id) => replace({ source: id })}
        onClose={() => replace({ source: undefined })}
        restoreFocus={() => heading.current?.focus()}
      />
      <HoldOpen open={finishing !== undefined}>
        {keptFinishing && installable(keptFinishing.kind) ? (
          <FinishSetupDialog
            open={finishing !== undefined}
            source={keptFinishing}
            kind={keptFinishing.kind}
            onClose={() => setFinishing(undefined)}
            restoreFocus={() =>
              (finishButton.current?.isConnected
                ? finishButton.current
                : heading.current
              )?.focus()
            }
          />
        ) : null}
      </HoldOpen>
    </div>
  );
}

// A failed read: in place of the table when nothing was loaded, above it
// when a refresh failed.
function SourcesReadError({
  pages,
}: {
  pages: ReturnType<typeof useJourneySourcePages>;
}) {
  if (!pages.isError) return null;
  const blocked = hasBlockingQueryError(pages);
  return (
    <RequestError
      error={pages.error}
      message={readFailure(
        pages.error,
        blocked
          ? journeysCopy.sourcesUnavailable
          : journeysCopy.sourcesRefreshFailed,
      )}
      presentation={blocked ? 'blocking' : 'refresh'}
      retry={() => void pages.refetch()}
    />
  );
}

function SourcesToolbar({
  heading,
  total,
  search,
  onSearch,
  activeFilters,
  filtersOpen,
  onOpenFilters,
  gap,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  total: number | undefined;
  search: string;
  onSearch: (value: string) => void;
  activeFilters: number;
  filtersOpen: boolean;
  onOpenFilters: () => void;
  gap: ReturnType<typeof recordingGap>;
}) {
  const [choosing, setChoosing] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = () => addButton.current?.focus();
  // The notice's own button, while the notice is still on the page.
  const edgeButton = useRef<HTMLButtonElement>(null);
  const flow = useSourceFlow({
    onBack: () => setChoosing(true),
    onRecover: restoreFocus,
  });
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h2
          ref={heading}
          tabIndex={-1}
          className="text-sm font-semibold outline-none"
        >
          <span className="sr-only">{copy.title}: </span>
          {total === undefined ? (
            <Skeleton aria-hidden="true" className="h-4 w-20" />
          ) : (
            copy.count(total)
          )}
        </h2>
        <div className="ml-auto flex items-center gap-2">
          <Input
            type="search"
            controlSize="compact"
            name="source-search"
            autoComplete="off"
            value={search}
            aria-label={copy.search}
            placeholder={copy.search}
            onChange={(event) => onSearch(event.target.value)}
            className="w-64 max-w-full"
          />
          <FilterButton
            active={activeFilters}
            open={filtersOpen}
            onOpen={onOpenFilters}
          />
          <Button
            ref={addButton}
            size="sm"
            disabled={flow.unconfirmed}
            onClick={() => setChoosing(true)}
          >
            <Plus aria-hidden="true" />
            {copy.add}
          </Button>
        </div>
      </div>
      {flow.notice}
      {gap === null ? null : (
        <Alert role="status" variant="warning">
          <AlertTitle>{journeysCopy.browserOnlyTitle}</AlertTitle>
          <AlertDescription>
            <p>
              {journeysCopy.browserOnlyMisses}{' '}
              {gap === 'add'
                ? journeysCopy.browserOnlyAdd
                : journeysCopy.browserOnlyFinish}
            </p>
            {gap === 'add' ? (
              <Button
                ref={edgeButton}
                size="sm"
                variant="outline"
                className="self-start"
                disabled={flow.unconfirmed}
                onClick={() =>
                  flow.start(
                    'edge',
                    () => (edgeButton.current ?? addButton.current)?.focus(),
                    'direct',
                  )
                }
              >
                {journeysCopy.addEdge}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      )}
      <SetupChooser
        open={choosing}
        onOpenChange={setChoosing}
        onChoose={(kind) => {
          setChoosing(false);
          flow.start(kind, restoreFocus);
        }}
        restoreFocus={restoreFocus}
      />
      {flow.dialogs}
    </>
  );
}

function SourceTable({
  sources,
  loading,
  empty,
  narrowed,
  onClear,
  readAt,
  chosen,
  onOpen,
  onFinish,
}: {
  sources: readonly JourneySource[];
  loading: boolean;
  empty: boolean;
  narrowed: boolean;
  onClear: () => void;
  readAt: number;
  chosen: string;
  onOpen: (source: JourneySource) => void;
  onFinish: (source: JourneySource, button: HTMLButtonElement) => void;
}) {
  return (
    <Table aria-label={copy.title} className="table-fixed" data-tour="inputs">
      <TableHeader>
        <TableRow>
          <TableHead>{copy.columns.name}</TableHead>
          <TableHead className="w-44">{copy.columns.kind}</TableHead>
          <TableHead className="w-36">{copy.columns.key}</TableHead>
          <TableHead className="w-[320px]">{copy.columns.state}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sources.map((source) => (
          <TableRow
            key={source.id}
            data-state={source.id === chosen ? 'selected' : undefined}
            className="cursor-pointer hover:bg-[var(--color-bg-highlight)]"
            onClick={() => onOpen(source)}
          >
            <TableCell className="whitespace-normal">
              <button
                type="button"
                className="text-left font-medium break-words underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
                aria-label={copy.openSource(source.label)}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpen(source);
                }}
              >
                {source.label}
              </button>
            </TableCell>
            <TableCell>
              <Badge variant="label">
                {journeysCopy.sourceKind(source.kind)}
              </Badge>
            </TableCell>
            <TableCell className="font-mono text-xs text-muted-foreground">
              {copy.maskedKey(source.hint)}
            </TableCell>
            <TableCell className="whitespace-normal">
              <SourceStateCell
                source={source}
                readAt={readAt}
                onFinish={onFinish}
              />
            </TableCell>
          </TableRow>
        ))}
        {loading ? <SourceLoadingRows /> : null}
        {empty ? (
          narrowed ? (
            <TableState
              columns={COLUMNS}
              state="empty"
              title={copy.filteredEmpty}
              action={
                <Button type="button" variant="secondary" onClick={onClear}>
                  {settingsCopy.clearFilters}
                </Button>
              }
            />
          ) : (
            <TableState
              columns={COLUMNS}
              state="empty"
              title={journeysCopy.noSources}
              illustration={<RaccoonIllustration />}
            />
          )
        ) : null}
      </TableBody>
    </Table>
  );
}

function SourceStateCell({
  source,
  readAt,
  onFinish,
}: {
  source: JourneySource;
  readAt: number;
  onFinish: (source: JourneySource, button: HTMLButtonElement) => void;
}) {
  if (source.lastSeenAt !== null)
    return <SourceState source={source} now={readAt} />;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-muted-foreground">{journeysCopy.waiting}</span>
      {installable(source.kind) ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={copy.finishSetupLabel(source.label)}
          onClick={(event) => {
            event.stopPropagation();
            onFinish(source, event.currentTarget);
          }}
        >
          {copy.finishSetup}
        </Button>
      ) : null}
    </span>
  );
}

// This describes recorded activity, not the source's current health.
function SourceState({ source, now }: { source: JourneySource; now: number }) {
  if (source.lastSeenAt === null)
    return (
      <span className="text-muted-foreground">{journeysCopy.waiting}</span>
    );
  return (
    <time
      dateTime={source.lastSeenAt}
      title={dateTime.format(new Date(source.lastSeenAt))}
    >
      {copy.received(timeAgo(source.lastSeenAt, now))}
    </time>
  );
}

function SourceLoadingRows() {
  return [0, 1, 2].map((row) => (
    <TableRow
      key={row}
      className="[&_[data-slot=skeleton]]:motion-reduce:animate-none"
    >
      <TableCell>
        {row === 0 ? (
          <span role="status" className="sr-only">
            {journeysCopy.sourcesLoading}
          </span>
        ) : null}
        <Skeleton aria-hidden="true" className="h-4 w-3/4" />
      </TableCell>
      <TableCell>
        <Skeleton aria-hidden="true" className="h-5 w-24" />
      </TableCell>
      <TableCell>
        <Skeleton aria-hidden="true" className="h-4 w-20" />
      </TableCell>
      <TableCell>
        <Skeleton aria-hidden="true" className="h-4 w-44" />
      </TableCell>
    </TableRow>
  ));
}

/**
 * How to finish installing a source that has not sent its first event: the
 * kit for its kind, numbered, in light bordered blocks. Done closes it; the
 * list reads again when the page regains focus.
 */
function FinishSetupDialog({
  open,
  source,
  kind,
  onClose,
  restoreFocus,
}: {
  open: boolean;
  source: JourneySource;
  kind: InstallableKind;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        presentation="focused"
        className="sm:max-w-2xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{copy.finishSetupTitle(source.label)}</DialogTitle>
          <DialogDescription>{copy.finishSetupConfirm}</DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[60vh] min-w-0 flex-col gap-4 overflow-y-auto">
          <InstallSteps kind={kind} publicKey={source.publicKey} />
        </div>
        <DialogFooter className="sm:items-center sm:justify-between">
          <AskCoonForPullRequest />
          <Button type="button" size="sm" onClick={onClose}>
            {copy.done}
            <DialogKeyHint action="submit" />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * One source in the right edge drawer, addressable by `?source=`: its kind,
 * key, state, payload capture, the workspace hash key and Revoke. Previous
 * and next step through the rows on screen.
 */
function SourceSheet({
  sources,
  chosen,
  readAt,
  onNavigate,
  onClose,
  restoreFocus,
}: {
  sources: readonly JourneySource[];
  chosen: string;
  readAt: number;
  onNavigate: (id: string) => void;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const index = sources.findIndex((source) => source.id === chosen);
  const source = index < 0 ? undefined : sources[index];
  const kept = useKept(source);
  const previousId = index > 0 ? sources[index - 1]?.id : undefined;
  const nextId = index < 0 ? undefined : sources[index + 1]?.id;
  const [revoking, setRevoking] = useState<JourneySource>();
  const keptRevoking = useKept(revoking);
  const revokeButton = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <Sheet
        open={source !== undefined}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <SheetContent
          showCloseButton={false}
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocus();
          }}
        >
          <SheetHeader className="gap-2 pr-3 pl-3">
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={copy.sheet.previous}
                disabled={previousId === undefined}
                onClick={() => {
                  if (previousId !== undefined) onNavigate(previousId);
                }}
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={copy.sheet.next}
                disabled={nextId === undefined}
                onClick={() => {
                  if (nextId !== undefined) onNavigate(nextId);
                }}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
              <SheetClose asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto"
                  aria-label={copy.sheet.close}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </SheetClose>
            </div>
            <SheetTitle className="px-2 text-base leading-6 font-semibold break-words">
              {kept?.label ?? copy.title}
            </SheetTitle>
          </SheetHeader>
          {kept ? (
            <SheetBody className="flex flex-col gap-6">
              <SourceFacts source={kept} readAt={readAt} />
              {kept.kind === 'clickhouse' ||
              kept.payloadCapture === undefined ? null : (
                <PayloadCapture
                  source={kept}
                  payloadCapture={kept.payloadCapture}
                />
              )}
              <HashKey />
              <Button
                variant="danger"
                className="self-start"
                aria-label={journeysCopy.revokeLabel(kept.label)}
                onClick={(event) => {
                  revokeButton.current = event.currentTarget;
                  setRevoking(kept);
                }}
              >
                {journeysCopy.revoke}
              </Button>
            </SheetBody>
          ) : null}
        </SheetContent>
      </Sheet>
      <HoldOpen open={revoking !== undefined}>
        {keptRevoking ? (
          <RevokeSourceDialog
            open={revoking !== undefined}
            source={keptRevoking}
            onClose={() => setRevoking(undefined)}
            onRevoked={onClose}
            restoreFocus={() => {
              if (revokeButton.current?.isConnected)
                revokeButton.current.focus();
              else restoreFocus();
            }}
          />
        ) : null}
      </HoldOpen>
    </>
  );
}

function SourceFacts({
  source,
  readAt,
}: {
  source: JourneySource;
  readAt: number;
}) {
  return (
    <dl className="grid grid-cols-[96px_1fr] gap-x-4 gap-y-3 text-sm">
      <dt className="text-muted-foreground">{copy.sheet.kind}</dt>
      <dd className="flex items-center gap-1">
        {journeysCopy.sourceKind(source.kind)}
        {source.kind === 'browser' ||
        source.kind === 'edge' ||
        source.kind === 'node' ? (
          <InfoTip label={aboutLabel(journeysCopy.sourceKind(source.kind))}>
            {tooltips.sourceKind[source.kind]}
          </InfoTip>
        ) : null}
      </dd>
      <dt className="text-muted-foreground">{copy.sheet.key}</dt>
      <dd className="font-mono">{copy.maskedKey(source.hint)}</dd>
      <dt className="text-muted-foreground">{copy.sheet.state}</dt>
      <dd>
        <SourceState source={source} now={readAt} />
      </dd>
    </dl>
  );
}

// Whether the collector keeps the MCP and WebMCP payloads this source's SDK
// sends. ClickHouse sources send no payloads, so they have no switch, and
// neither does a source an API from before the switch answered with.
function PayloadCapture({
  source,
  payloadCapture,
}: {
  source: JourneySource;
  payloadCapture: boolean;
}) {
  const update = useSetJourneySourcePayloadCaptureMutation();
  const id = `payload-capture-${source.id}`;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-1">
          <label htmlFor={id} className="text-sm font-medium">
            {journeySetupCopy.capturePayloads}
          </label>
          <InfoTip label={aboutLabel(journeySetupCopy.capturePayloads)}>
            {journeySetupCopy.capturePayloadsHint}
          </InfoTip>
        </div>
        <Switch
          id={id}
          checked={payloadCapture}
          disabled={update.isPending}
          onCheckedChange={(next) =>
            update.mutate({ sourceId: source.id, payloadCapture: next })
          }
        />
      </div>
      {update.error ? (
        <RequestError
          error={update.error}
          message={writeErrorMessage(update.error)}
        />
      ) : null}
    </div>
  );
}

// The key every edge and server component hashes with. A new one replaces
// it on request, shown in a dialog as a new source's secret is.
function HashKey() {
  const replace = useReplaceJourneyHashKeyMutation();
  const keptReplacement = useKept(replace.data);
  const [confirming, setConfirming] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const restoreFocus = () => button.current?.focus();
  const close = () => {
    setConfirming(false);
    replace.reset();
  };
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 items-center gap-1">
        <span className="text-sm font-medium">{journeysCopy.hashKeyTitle}</span>
        <InfoTip label={aboutLabel(journeysCopy.hashKeyTitle)}>
          {journeysCopy.hashKeyDescription}
        </InfoTip>
      </div>
      <Button
        ref={button}
        size="sm"
        variant="outline"
        onClick={() => setConfirming(true)}
      >
        <KeyRound aria-hidden="true" />
        {journeysCopy.replaceHashKey}
      </Button>
      <HoldOpen open={confirming && !replace.data}>
        <ConfirmDialog
          open={confirming && !replace.data}
          onOpenChange={(open) => {
            if (!open) close();
          }}
          title={journeysCopy.replaceHashKeyTitle}
          description={journeysCopy.replaceHashKeyDescription}
          confirmLabel={journeysCopy.confirmReplaceHashKey}
          pendingLabel={journeysCopy.replacingHashKey}
          cancelLabel={journeysCopy.cancel}
          pending={replace.isPending}
          error={replace.error}
          restoreFocus={restoreFocus}
          onConfirm={() => replace.mutate()}
        />
      </HoldOpen>
      <HoldOpen open={replace.data !== undefined}>
        {keptReplacement ? (
          <ReplacedHashKeyDialog
            open={replace.data !== undefined}
            hashKey={keptReplacement.hashKey}
            onClose={close}
            restoreFocus={restoreFocus}
          />
        ) : null}
      </HoldOpen>
    </div>
  );
}

function RevokeSourceDialog({
  open,
  source,
  onClose,
  onRevoked,
  restoreFocus,
}: {
  open: boolean;
  source: JourneySource;
  onClose: () => void;
  onRevoked: () => void;
  restoreFocus: () => void;
}) {
  const revoke = useRevokeJourneySourceMutation();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={journeysCopy.revokeTitle}
      description={journeysCopy.revokeDescription}
      confirmLabel={journeysCopy.confirmRevoke}
      pendingLabel={journeysCopy.revoking}
      cancelLabel={journeysCopy.cancel}
      pending={revoke.isPending}
      error={revoke.error}
      restoreFocus={restoreFocus}
      onConfirm={() =>
        revoke.mutate(source.id, {
          onSuccess: () => {
            toast.success(journeysCopy.revokedToast);
            onClose();
            onRevoked();
          },
        })
      }
    />
  );
}
