'use client';

import { useCallback, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import {
  feedbackProjectSurfaceSchema,
  type FeedbackProject,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import { HoldOpen } from '@agentrail/ui/components/held-open';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Input } from '@agentrail/ui/components/input';
import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { TablePagination } from '@agentrail/ui/components/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
  TableRowLink,
  TableState,
} from '@agentrail/ui/components/table';
import { useFeedbackProjectPage } from '../../api/feedback/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useTableWindow } from '../../lib/page-window';
import { routes } from '../../lib/routes';
import { useOrganization } from '../../lib/organization-context';
import {
  useDebouncedSearch,
  useReplaceSearchParams,
} from '../../lib/url-state';
import {
  ActiveFilters,
  FilterButton,
  SettingsFilterSheet,
  type ActiveFilter,
} from '../settings/filter-sheet';
import { settingsCopy } from '../settings/copy';
import { feedbackCopy as copy } from './copy';
import { date } from './format';
import { PROJECT_SURFACES, ProjectDialog } from './project-dialog';
import {
  hostedPageLabel,
  PROJECT_STATUS_FILTERS,
  type ProjectStatusFilter,
} from './project-list';
import {
  ProjectsEmpty,
  ProjectsError,
  ProjectsLoading,
} from './project-states';
import { ProjectState } from './project-state';
import { useProjectFilters } from './use-project-filters';

const COLUMNS = 4;
const ANY = '';

const STATUS_LABEL: Record<ProjectStatusFilter, string> = {
  all: copy.statusAll,
  accepting: copy.accepting,
  paused: copy.paused,
  suspended: copy.suspended,
};

// The page, search and filters the URL asks the API for; `all` is no status.
function projectQuery(
  filters: ReturnType<typeof useProjectFilters>,
  search: string,
) {
  return {
    page: filters.page,
    pageSize: filters.pageSize,
    ...(search.length === 0 ? {} : { q: search }),
    ...(filters.status === 'all' ? {} : { status: filters.status }),
    ...(filters.surface === undefined ? {} : { surface: filters.surface }),
  };
}

export function ProjectsPanel() {
  const { role } = useOrganization();
  const admin = role === 'admin';
  const router = useRouter();
  const filters = useProjectFilters();
  const search = filters.query.trim();
  const list = useFeedbackProjectPage(projectQuery(filters, search));
  const [creating, setCreating] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const blocked = hasBlockingQueryError(list);
  const { paginate } = filters;
  const clamp = useCallback((page: number) => paginate({ page }), [paginate]);
  const window = useTableWindow({
    page: filters.page,
    pageSize: filters.pageSize,
    query: list,
    onClamp: clamp,
  });
  const replace = useReplaceSearchParams();
  const [draft, setDraft] = useDebouncedSearch(search, (value) =>
    filters.changeQuery(value.trim()),
  );

  function openCreate(button: HTMLElement) {
    opener.current = button;
    setCreating(true);
  }

  function closeCreate() {
    const node = opener.current;
    opener.current = null;
    setCreating(false);
    node?.focus();
  }

  function clearFilters() {
    setDraft('');
    replace({
      q: undefined,
      status: undefined,
      surface: undefined,
      page: undefined,
    });
  }

  const narrowed =
    search.length > 0 ||
    filters.status !== 'all' ||
    filters.surface !== undefined;

  if (list.data === undefined || window === undefined || blocked) {
    return blocked ? (
      <ProjectsError error={list.error} retry={() => void list.refetch()} />
    ) : (
      <ProjectsLoading />
    );
  }

  const { items, total } = list.data;
  const active: ActiveFilter[] = [
    ...(filters.status === 'all'
      ? []
      : [
          {
            key: 'status',
            label: copy.statusFilter,
            value: STATUS_LABEL[filters.status],
            onRemove: () =>
              filters.changeFilters({
                status: 'all',
                surface: filters.surface,
              }),
          },
        ]),
    ...(filters.surface === undefined
      ? []
      : [
          {
            key: 'surface',
            label: copy.surfaceFilter,
            value: copy.projectSurface(filters.surface),
            onRemove: () =>
              filters.changeFilters({
                status: filters.status,
                surface: undefined,
              }),
          },
        ]),
  ];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <h2 className="sr-only">{copy.title}</h2>
      {list.isError ? (
        <RequestError
          error={list.error}
          message={readFailure(list.error, copy.refreshFailed)}
          presentation="refresh"
          retry={() => void list.refetch()}
        />
      ) : null}
      {total === 0 && !narrowed ? (
        <ProjectsEmpty admin={admin} onAdd={openCreate} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm font-semibold">{copy.projectCount(total)}</p>
            <div className="ml-auto flex items-center gap-2">
              <Input
                type="search"
                controlSize="compact"
                name="project-search"
                autoComplete="off"
                aria-label={copy.searchProjects}
                placeholder={copy.searchProjects}
                value={draft}
                maxLength={200}
                onChange={(event) => setDraft(event.target.value)}
                className="w-64 max-w-full"
              />
              <FilterButton
                active={active.length}
                open={filtersOpen}
                onOpen={() => setFiltersOpen(true)}
              />
              {admin ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={(event) => openCreate(event.currentTarget)}
                >
                  <Plus aria-hidden="true" />
                  {copy.add}
                </Button>
              ) : null}
            </div>
          </div>
          <ActiveFilters filters={active} onClear={clearFilters} />
          <TableFrame>
            <ProjectTable projects={items} onClear={clearFilters} />
            {total > 0 ? (
              <TablePagination
                page={window.page}
                pageCount={window.pageCount}
                rowsPerPage={filters.pageSize}
                rowsPerPageOptions={[...filters.pageSizes]}
                range={window.range}
                totalItems={total}
                onPageChange={(nextPage) =>
                  filters.paginate({ page: nextPage })
                }
                onRowsPerPageChange={(nextPageSize) =>
                  filters.paginate({ pageSize: nextPageSize })
                }
              />
            ) : null}
          </TableFrame>
        </>
      )}
      <SettingsFilterSheet
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        groups={[
          {
            key: 'status',
            label: copy.statusFilter,
            options: PROJECT_STATUS_FILTERS.map((status) => ({
              value: status,
              label: STATUS_LABEL[status],
            })),
          },
          {
            key: 'surface',
            label: copy.surfaceFilter,
            options: [
              { value: ANY, label: copy.anySurface },
              ...PROJECT_SURFACES.map((surface) => ({
                value: surface,
                label: copy.projectSurface(surface),
              })),
            ],
          },
        ]}
        values={{ status: filters.status, surface: filters.surface ?? ANY }}
        defaults={{ status: 'all', surface: ANY }}
        onApply={(values) =>
          filters.changeFilters({
            status:
              PROJECT_STATUS_FILTERS.find((one) => one === values.status) ??
              'all',
            surface: feedbackProjectSurfaceSchema.safeParse(values.surface)
              .data,
          })
        }
      />
      <HoldOpen open={creating}>
        <ProjectDialog
          open={creating}
          project={undefined}
          onClose={closeCreate}
          restoreFocus={() => opener.current?.focus()}
          onCreated={(project) =>
            router.push(routes.feedbackProject(project.id))
          }
        />
      </HoldOpen>
    </div>
  );
}

function ProjectTable({
  projects,
  onClear,
}: {
  projects: readonly FeedbackProject[];
  onClear: () => void;
}) {
  return (
    <Table aria-label={copy.title} className="table-fixed text-[13px]">
      <TableHeader data-tour="projects">
        <TableRow>
          <TableHead className="w-[30%]">{copy.columns.project}</TableHead>
          <TableHead data-tour="reports">
            <span className="inline-flex items-center gap-1">
              {copy.columns.hostedPage}
              <InfoTip label={copy.hostedPageHelpLabel}>
                {copy.hostedPageHelp}
              </InfoTip>
            </span>
          </TableHead>
          <TableHead className="w-[200px]">{copy.columns.status}</TableHead>
          <TableHead className="w-[140px]">{copy.columns.created}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {projects.length === 0 ? (
          <TableState
            columns={COLUMNS}
            state="empty"
            title={copy.noMatches}
            action={
              <Button type="button" variant="secondary" onClick={onClear}>
                {settingsCopy.clearFilters}
              </Button>
            }
          />
        ) : (
          projects.map((project) => (
            <ProjectRow key={project.id} project={project} />
          ))
        )}
      </TableBody>
    </Table>
  );
}

function ProjectRow({ project }: { project: FeedbackProject }) {
  return (
    <TableRow className="relative hover:bg-[var(--color-bg-highlight)]">
      <TableCell className="py-3 align-middle whitespace-normal">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border bg-[var(--color-bg-surface)]">
            <LogoMark
              name={project.name}
              src={undefined}
              className="size-[18px]"
            />
          </span>
          <TableRowLink>
            <Link
              href={routes.feedbackProject(project.id)}
              className="truncate text-sm font-medium text-foreground"
            >
              {project.name}
            </Link>
          </TableRowLink>
        </div>
      </TableCell>
      <TableCell className="py-3 align-middle">
        {/* Above the row's link, so copying does not open the project. */}
        <div className="relative z-10 flex min-w-0 items-center gap-2">
          <span className="truncate font-numeric text-[var(--color-text-secondary)]">
            {hostedPageLabel(project.pageUrl)}
          </span>
          <CopyButton
            value={project.pageUrl}
            labels={copy.copyLabels('hosted page address')}
          />
        </div>
      </TableCell>
      <TableCell className="py-3 align-middle">
        <ProjectState project={project} />
      </TableCell>
      <TableCell className="py-3 align-middle whitespace-nowrap text-muted-foreground">
        {date.format(new Date(project.createdAt))}
      </TableCell>
    </TableRow>
  );
}
