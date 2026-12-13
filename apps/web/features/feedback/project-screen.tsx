'use client';

import { useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ChevronLeft,
  Ellipsis,
  ExternalLink,
  Pause,
  Pencil,
  Play,
  Trash2,
} from 'lucide-react';
import type { FeedbackProject } from '@agentrail/contracts';
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@agentrail/ui/components/alert';
import { Brief } from '@agentrail/ui/components/brief';
import { HoldOpen } from '@agentrail/ui/components/held-open';
import { Button } from '@agentrail/ui/components/button';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { toast } from '@agentrail/ui/components/sonner';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@agentrail/ui/components/tabs';
import { ApiError } from '../../api/errors';
import {
  useDeleteFeedbackProjectMutation,
  useFeedbackProjectStatusMutation,
} from '../../api/feedback/mutations';
import {
  useFeedbackPlacements,
  useFeedbackProject,
  useFeedbackReportPages,
} from '../../api/feedback/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { feedbackCopy as copy } from './copy';
import { date, dateTime } from './format';
import { feedbackKits, testReportPrompt } from './kits';
import { InvitationSection } from './invitation-section';
import { KitsSection } from './kits-section';
import { PlacementsPanel } from './placements-panel';
import { ProjectDialog } from './project-dialog';
import { ReportsSection } from './reports-section';
import { SigningSection } from './signing-section';

type ProjectTab = 'setup' | 'reports' | 'settings';

export function FeedbackProjectScreen({ projectId }: { projectId: string }) {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto w-full max-w-[1280px] min-w-0"
    >
      <StoredProject projectId={projectId} />
    </div>
  );
}

function StoredProject({ projectId }: { projectId: string }) {
  const project = useFeedbackProject(projectId);
  if (project.isPending) return <ProjectLoading />;
  if (hasBlockingQueryError(project) || !project.data) {
    // The API refuses an id that is not an id at all (400) and finds nothing
    // for one that names no project here (404): either way there is nothing
    // to retry, and the API's own words say which.
    const missing =
      project.error instanceof ApiError &&
      (project.error.status === 400 || project.error.status === 404);
    return (
      <div className="flex flex-col items-start gap-3">
        <RequestError
          error={project.error}
          message={readFailure(project.error, copy.pageUnavailable)}
          presentation="blocking"
          {...(missing ? {} : { retry: () => void project.refetch() })}
        />
        <Button asChild size="sm" variant="secondary">
          <Link href={routes.feedback}>{copy.backToList}</Link>
        </Button>
      </div>
    );
  }
  return (
    <ProjectPage
      project={project.data}
      refreshError={project.isError ? project.error : undefined}
      retry={() => void project.refetch()}
    />
  );
}

type Dialog = 'edit' | 'delete';

function ProjectPage({
  project,
  refreshError,
  retry,
}: {
  project: FeedbackProject;
  refreshError: unknown;
  retry: () => void;
}) {
  const { role } = useOrganization();
  const admin = role === 'admin';
  const status = useFeedbackProjectStatusMutation(project.id);
  const reports = useFeedbackReportPages(project.id);
  const [tab, setTab] = useState<ProjectTab>('setup');
  const [dialog, setDialog] = useState<Dialog>();
  const menuButton = useRef<HTMLButtonElement>(null);
  const paused = project.status === 'paused';
  // A test report is left out of every count.
  const reportCount = reports.data?.pages.reduce(
    (sum, page) => sum + page.items.filter((report) => !report.test).length,
    0,
  );

  function switchStatus() {
    status.mutate(paused ? 'accepting' : 'paused', {
      onSuccess: (changed) =>
        toast.success(
          changed.status === 'paused'
            ? copy.pausedToast
            : changed.suspended
              ? copy.resumedSuspendedToast
              : copy.resumedToast,
        ),
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2.5 w-fit">
        <Link href={routes.feedback}>
          <ChevronLeft aria-hidden="true" />
          {copy.backToList}
        </Link>
      </Button>
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-md border bg-card">
            <LogoMark name={project.name} src={undefined} className="size-6" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[28px] leading-9 font-semibold tracking-tight">
                {project.name}
              </h1>
              <ProjectStatus project={project} />
            </div>
            <p className="text-sm text-muted-foreground">
              {copy.columns.created} {date.format(new Date(project.createdAt))}
            </p>
          </div>
        </div>
        {admin ? (
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={status.isPending}
              onClick={switchStatus}
            >
              {paused ? (
                <Play aria-hidden="true" />
              ) : (
                <Pause aria-hidden="true" />
              )}
              {status.isPending
                ? paused
                  ? copy.resuming
                  : copy.pausing
                : paused
                  ? copy.resume
                  : copy.pause}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={menuButton}
                  variant="ghost"
                  size="icon-sm"
                  aria-label={copy.moreActions(project.name)}
                >
                  <Ellipsis aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" width="actions">
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => setDialog('edit')}>
                    <Pencil aria-hidden="true" />
                    {copy.edit}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => setDialog('delete')}
                  >
                    <Trash2 aria-hidden="true" />
                    {copy.deleteProject}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : null}
      </div>
      {project.suspended ? (
        <Alert variant="error">
          <AlertTitle>{copy.suspendedTitle}</AlertTitle>
          <AlertDescription>{copy.suspendedBody}</AlertDescription>
        </Alert>
      ) : null}
      {project.refusals.last7Days > 0 && project.refusals.latestHour ? (
        <Alert>
          <AlertTitle>{copy.limitTitle}</AlertTitle>
          <AlertDescription>
            {copy.limitBody(
              project.refusals.last7Days,
              dateTime.format(new Date(project.refusals.latestHour)),
              project.limits,
            )}
          </AlertDescription>
        </Alert>
      ) : null}
      {refreshError ? (
        <RequestError
          error={refreshError}
          message={readFailure(refreshError, copy.pageRefreshFailed)}
          presentation="refresh"
          retry={retry}
        />
      ) : null}
      {status.error ? (
        <RequestError
          error={status.error}
          message={writeErrorMessage(status.error)}
        />
      ) : null}
      <SetupBrief project={project} />
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as ProjectTab)}
        className="gap-0"
      >
        <div className="border-b">
          <TabsList>
            <TabsTrigger value="setup">{copy.setup}</TabsTrigger>
            <TabsTrigger value="reports">
              {copy.reports}
              {reports.isSuccess ? (
                <span className="font-normal text-[var(--color-text-tertiary)] tabular-nums">
                  {reportCount}
                </span>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="settings">{copy.settings}</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="setup" className="flex flex-col gap-10 pt-8">
          <Step number="1" title={copy.yourAddresses}>
            <AddressesSection project={project} />
          </Step>
          <Step
            number="2"
            title={copy.invitation}
            tip={copy.invitationStepHint}
          >
            <InvitationSection project={project} admin={admin} />
          </Step>
          <Step number="3" title={copy.kits}>
            <KitsSection project={project} />
          </Step>
          <Step
            number="4"
            title={copy.placements}
            tip={tooltips.glossary.placement}
          >
            <PlacementsPanel projectId={project.id} admin={admin} />
          </Step>
        </TabsContent>
        <TabsContent value="reports" className="pt-8">
          <ReportsSection project={project} onSetUp={() => setTab('setup')} />
        </TabsContent>
        <TabsContent value="settings" className="flex flex-col gap-4 pt-8">
          {admin ? (
            <SigningSection project={project} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {copy.settingsMember}
            </p>
          )}
        </TabsContent>
      </Tabs>
      <HoldOpen open={dialog === 'edit'}>
        <ProjectDialog
          open={dialog === 'edit'}
          project={project}
          onClose={() => setDialog(undefined)}
          restoreFocus={() => menuButton.current?.focus()}
        />
      </HoldOpen>
      <HoldOpen open={dialog === 'delete'}>
        <DeleteProjectDialog
          open={dialog === 'delete'}
          project={project}
          onClose={() => setDialog(undefined)}
          restoreFocus={() => menuButton.current?.focus()}
        />
      </HoldOpen>
    </div>
  );
}

function ProjectStatus({ project }: { project: FeedbackProject }) {
  if (project.suspended) {
    return <StatusPill tone="error">{copy.suspended}</StatusPill>;
  }
  if (project.status === 'paused') {
    return <StatusPill tone="warning">{copy.paused}</StatusPill>;
  }
  return <StatusPill tone="success">{copy.accepting}</StatusPill>;
}

// The next step is only true while the project is accepting, has no report,
// and no placement has been named: the invitations really are not out yet.
function SetupBrief({ project }: { project: FeedbackProject }) {
  const placements = useFeedbackPlacements(project.id);
  const prompt = feedbackKits(project, {}).find(
    (kit) => kit.surface === 'website',
  )?.prompt;
  if (
    project.slugFixed ||
    project.suspended ||
    project.status !== 'accepting' ||
    !placements.isSuccess ||
    placements.data.items.length > 0 ||
    !prompt
  ) {
    return null;
  }
  return (
    <Brief
      eyebrow={copy.nextStepEyebrow}
      meta={copy.projectBriefMeta(project.name)}
      action={
        <CopyButton
          value={prompt}
          labels={copy.copyLabels('prompt')}
          labeled={{
            text: copy.copyThePrompt,
            variant: 'outline',
            size: 'default',
            trailing: 'arrow',
          }}
        />
      }
    >
      {copy.projectNextStep}
    </Brief>
  );
}

function Step({
  number,
  title,
  tip,
  children,
}: {
  number: string;
  title: string;
  tip?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex items-start gap-4">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-[var(--color-bg-canvas)] text-sm font-medium">
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <h2 className="flex items-center gap-1 text-base leading-6 font-semibold">
          {title}
          {tip === undefined ? null : (
            <InfoTip label={aboutLabel(title)}>{tip}</InfoTip>
          )}
        </h2>
        {children}
      </div>
    </section>
  );
}

function AddressesSection({ project }: { project: FeedbackProject }) {
  const addresses = [
    { label: copy.pageUrl, hint: copy.pageUrlHint, url: project.pageUrl },
    { label: copy.cardUrl, hint: copy.cardUrlHint, url: project.cardUrl },
    {
      label: copy.collectionUrl,
      hint: copy.collectionUrlHint,
      url: project.collectionUrl,
    },
  ];
  return (
    <div className="overflow-hidden rounded-md border">
      {addresses.map((address) => (
        <div
          key={address.label}
          className="flex items-center gap-4 border-b px-4 py-3.5 last:border-b-0"
        >
          <div className="w-56 shrink-0">
            <p className="text-sm font-medium">{address.label}</p>
            <p className="text-xs leading-4 text-muted-foreground">
              {address.hint}
            </p>
          </div>
          <code className="min-w-0 flex-1 truncate font-mono text-xs">
            {address.url}
          </code>
          <CopyButton
            value={address.url}
            labels={copy.copyLabels(address.label.toLowerCase())}
            labeled={{ text: copy.copyWord }}
          />
        </div>
      ))}
      <div className="flex items-center gap-4 px-4 py-3.5">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1 text-sm font-medium">
            {copy.testReport}
            <InfoTip label={aboutLabel(copy.testReport)}>
              {copy.testReportHint}
            </InfoTip>
          </p>
        </div>
        {/* The page has a form only while it takes reports: a signed-only
            project's never does, so its test goes through the
            customer's own kit, by the prompt. */}
        {project.status === 'accepting' &&
        !project.suspended &&
        !project.signedOnly ? (
          <Button asChild size="sm" variant="outline">
            <a
              href={`${project.pageUrl}?test=1`}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink aria-hidden="true" />
              {copy.sendTestReport}
              <span className="sr-only">{copy.opensInNewTab}</span>
            </a>
          </Button>
        ) : null}
        <CopyButton
          value={testReportPrompt(project)}
          labels={copy.testPromptLabels}
          labeled={{ text: copy.copyTestPrompt }}
        />
      </div>
    </div>
  );
}

function ProjectLoading() {
  return (
    <div role="status" className="flex flex-col gap-6">
      <span className="sr-only">{copy.loadingPage}</span>
      <Skeleton className="h-8 w-28" />
      <div className="flex items-center gap-3.5">
        <Skeleton className="size-11" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-4 w-36" />
        </div>
      </div>
      <Skeleton className="h-[86px] w-full" />
      <div className="flex gap-2 border-b pb-2">
        <Skeleton className="h-8 w-16" />
        <Skeleton className="h-8 w-24" />
        <Skeleton className="h-8 w-20" />
      </div>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function DeleteProjectDialog({
  open = true,
  project,
  onClose,
  restoreFocus,
}: {
  open?: boolean;
  project: FeedbackProject;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const router = useRouter();
  const remove = useDeleteFeedbackProjectMutation(project.id);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={copy.deleteTitle}
      description={copy.deleteDescription}
      confirmLabel={copy.confirmDelete}
      pendingLabel={copy.deleting}
      cancelLabel={copy.cancel}
      pending={remove.isPending}
      error={remove.error}
      restoreFocus={restoreFocus}
      onConfirm={() =>
        remove.mutate(undefined, {
          onSuccess: () => {
            toast.success(copy.deletedToast);
            router.push(routes.feedback);
          },
        })
      }
    />
  );
}
