'use client';
import { productTourSampleIdPrefix } from '@agentrail/contracts';
import { useTour } from '../tour/tour-context';
import { PageSample } from '../tour/page-sample';
import { TourPending } from '../tour/tour-pending';
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronLeft, Plus, RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import type {
  PluginBinding,
  PluginDetail as PluginRecord,
  PluginPlatform,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowLink,
} from '@agentrail/ui/components/table';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@agentrail/ui/components/tabs';
import {
  usePlugins,
  usePlugin,
  usePluginListing,
  usePluginPerformance,
} from '../../api/plugin-performance/queries';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { RequestError } from '../../components/feedback/request-error';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import { PluginForm, BindingForm } from './plugin-forms';
import { AttemptTable, Freshness } from './attempts';
import { EnvironmentChoice, usePerformanceEnvironment } from './environment';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { performanceCopy as copy, performanceDate } from './copy';
export function PluginsScreen() {
  const real = usePlugins();
  return (
    <PageSample
      pending={real.isPending}
      empty={
        real.isSuccess &&
        real.data.pages.every((page) => page.items.length === 0)
      }
    >
      <PluginsScreenContent />
    </PageSample>
  );
}

function PluginsScreenContent() {
  const { organization, workspace } = useOrganization();
  return <PluginList key={`${organization.id}:${workspace.id}`} />;
}
function PluginList() {
  const { role } = useOrganization();
  const query = usePlugins();
  const [create, setCreate] = useState(false);
  const items = query.data?.pages.flatMap((page) => page.items);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <h2 className="sr-only">{copy.plugins}</h2>
      <div className="flex items-center justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw
            aria-hidden="true"
            className={
              query.isFetching ? 'motion-safe:animate-spin' : undefined
            }
          />
          {copy.refresh}
        </Button>
        {role === 'admin' ? (
          <Button
            size="sm"
            aria-expanded={create}
            onClick={() => setCreate((value) => !value)}
          >
            <Plus aria-hidden="true" />
            {copy.createPlugin}
          </Button>
        ) : null}
      </div>
      {create ? <PluginForm /> : null}
      {query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(query.error, copy.failed)}
          presentation={items ? 'refresh' : 'blocking'}
          retry={() => void query.refetch()}
        />
      ) : null}
      {query.isPending ? (
        <LoadingSkeleton label={copy.loading} presentation="table" />
      ) : null}
      {items?.length === 0 ? (
        <EmptyState
          className="min-h-[280px] py-10"
          illustration={<RaccoonIllustration />}
          title={copy.noPlugins}
        />
      ) : null}
      {items && items.length > 0 ? (
        <Table aria-label={copy.plugins} className="min-w-[680px] table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead>{copy.list.name}</TableHead>
              <TableHead className="w-40">
                <span className="inline-flex items-center gap-1">
                  {copy.list.directory}
                  <InfoTip label={aboutLabel(copy.list.directory)}>
                    {tooltips.glossary.directory}
                  </InfoTip>
                </span>
              </TableHead>
              <TableHead>{copy.list.server}</TableHead>
              <TableHead className="w-36">{copy.list.updated}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((plugin) => (
              <TableRow
                key={plugin.id}
                className="relative hover:bg-[var(--color-bg-highlight)]"
              >
                <TableCell className="whitespace-normal">
                  <TableRowLink>
                    <Link
                      className="font-medium text-foreground"
                      href={routes.plugin(plugin.id)}
                    >
                      {plugin.name}
                    </Link>
                  </TableRowLink>
                </TableCell>
                <TableCell>
                  <Badge variant="label">
                    {copy.platforms[plugin.platform]}
                  </Badge>
                </TableCell>
                <TableCell className="truncate font-mono text-xs text-muted-foreground">
                  {plugin.serverUrl ?? copy.noServer}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  <time dateTime={plugin.updatedAt}>
                    {performanceDate.format(new Date(plugin.updatedAt))}
                  </time>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      {query.hasNextPage ? (
        <Button
          className="self-start"
          variant="outline"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {copy.more}
        </Button>
      ) : null}
    </div>
  );
}
type PluginTab = {
  id: string;
  label: string;
  badge?: ReactNode;
  content: ReactNode;
  tour?: 'submission' | 'production';
  keepMounted?: boolean;
};

type PluginEdition = (plugin: PluginRecord) => {
  header: ReactNode;
  tabs: readonly PluginTab[];
};

export function PluginScreen({
  id,
  edition,
}: {
  id: string;
  edition?: PluginEdition;
}) {
  const router = useRouter();
  const sampleRecord = id.startsWith(productTourSampleIdPrefix);
  return (
    <PageSample
      pending={false}
      empty={sampleRecord}
      sampleRecord={sampleRecord}
      exitHref={sampleRecord ? routes.plugins : undefined}
      onExit={() => router.replace(routes.plugins)}
    >
      <PluginScreenContent id={id} edition={edition} />
    </PageSample>
  );
}

function PluginScreenContent({
  id,
  edition,
}: {
  id: string;
  edition?: PluginEdition | undefined;
}) {
  const { organization, workspace } = useOrganization();
  return (
    <PluginDetail
      key={`${organization.id}:${workspace.id}:${id}`}
      id={id}
      edition={edition}
    />
  );
}
function PluginDetail({
  id,
  edition,
}: {
  id: string;
  edition: PluginEdition | undefined;
}) {
  const query = usePlugin(id);
  const plugin = query.data;
  const search = useLocationSearch();
  const replace = useReplaceSearchParams();
  const target = useTour().target;
  const editionDetail = plugin && edition?.(plugin);
  const tabs: PluginTab[] = plugin
    ? [
        ...(editionDetail?.tabs ?? []),
        {
          id: 'deployments',
          label: copy.tabs.deployments,
          content: <Deployments id={id} bindings={plugin.bindings} />,
        },
        {
          id: 'tracking',
          label: copy.tabs.tracking,
          content: <PluginParticipation id={id} />,
          tour: 'production',
        },
      ]
    : [];
  const defaultTab = tabs[0]?.id ?? '';
  const tab =
    tabs.find((item) => item.tour && item.tour === target)?.id ??
    tabs.find((item) => item.id === search.get('tab'))?.id ??
    defaultTab;
  return (
    <div className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-5">
      <Button asChild variant="ghost" size="sm" className="-ml-2.5 w-fit">
        <Link href={routes.plugins}>
          <ChevronLeft aria-hidden="true" />
          {copy.backPlugins}
        </Link>
      </Button>
      {query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(query.error, copy.failed)}
          presentation={plugin ? 'refresh' : 'blocking'}
          retry={() => void query.refetch()}
        />
      ) : null}
      {query.isPending ? (
        <TourPending>
          <h1 className="text-2xl font-semibold">{copy.pluginTitle}</h1>
          <LoadingSkeleton label={copy.loading} presentation="summary" />
        </TourPending>
      ) : null}
      {plugin ? (
        <>
          <PluginHeader
            name={plugin.name}
            platform={plugin.platform}
            id={id}
            bindings={plugin.bindings}
            editionHeader={editionDetail?.header}
          />
          <Tabs
            value={tab}
            onValueChange={(next) =>
              replace({ tab: next === defaultTab ? undefined : next })
            }
            className="gap-5"
          >
            <TabsList
              aria-label={plugin.name}
              className="w-full justify-start border-b"
            >
              {tabs.map((item) => (
                <TabsTrigger key={item.id} value={item.id}>
                  {item.label}
                  {item.badge}
                </TabsTrigger>
              ))}
            </TabsList>
            {tabs.map((item) => (
              <TabsContent
                key={item.id}
                value={item.id}
                data-tour={item.tour}
                {...(item.keepMounted
                  ? {
                      forceMount: true,
                      className: 'data-[state=inactive]:hidden',
                    }
                  : {})}
              >
                {item.content}
              </TabsContent>
            ))}
          </Tabs>
        </>
      ) : null}
    </div>
  );
}

/**
 * The plugin's name and live version, then its facts: the directory it is
 * listed in, the server of its newest deployment, and when it last changed.
 */
function PluginHeader({
  name,
  platform,
  id,
  bindings,
  editionHeader,
}: {
  name: string;
  platform: PluginPlatform;
  id: string;
  bindings: readonly PluginBinding[];
  // The edition's own part of the header, such as the live version.
  editionHeader?: ReactNode;
}) {
  const listing = usePluginListing(id);
  // Deployments come newest first, the order the list's Server is read in.
  const server = bindings[0]?.serverUrl ?? null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{name}</h1>
        {editionHeader}
      </div>
      <dl className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <div className="flex items-center gap-2">
          <dt className="text-muted-foreground">{copy.list.directory}</dt>
          <dd>
            <Badge variant="label">{copy.platforms[platform]}</Badge>
          </dd>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <dt className="text-muted-foreground">{copy.list.server}</dt>
          <dd className="min-w-0 font-mono text-xs break-all">
            {server ?? copy.noServer}
          </dd>
        </div>
        <div className="flex items-center gap-2">
          <dt className="text-muted-foreground">{copy.list.updated}</dt>
          <dd>
            {listing.row ? (
              <time dateTime={listing.row.updatedAt}>
                {performanceDate.format(new Date(listing.row.updatedAt))}
              </time>
            ) : listing.pending ? (
              <Skeleton aria-hidden="true" className="h-4 w-24" />
            ) : (
              copy.noServer
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/** The server deployments connected to the plugin, and connecting another (Admins). */
function Deployments({
  id,
  bindings,
}: {
  id: string;
  bindings: readonly PluginBinding[];
}) {
  const { role } = useOrganization();
  const [bind, setBind] = useState(false);
  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <p className="max-w-3xl text-sm text-muted-foreground">
          {copy.releaseHint}
        </p>
        {role === 'admin' ? (
          <Button
            variant="outline"
            aria-expanded={bind}
            onClick={() => setBind((value) => !value)}
          >
            {copy.bind}
          </Button>
        ) : null}
      </div>
      {bind ? <BindingForm pluginId={id} /> : null}
      {bindings.length === 0 ? (
        <EmptyState
          className="min-h-[240px] py-10"
          illustration={<RaccoonIllustration />}
          title={copy.noBindings}
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{copy.deployment.name}</TableHead>
              <TableHead>{copy.deployment.environment}</TableHead>
              <TableHead>{copy.deployment.server}</TableHead>
              <TableHead>{copy.deployment.release}</TableHead>
              <TableHead>{copy.bindingId}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {bindings.map((binding) => (
              <TableRow key={binding.id}>
                <TableCell className="font-medium">
                  {binding.deploymentRef}
                </TableCell>
                <TableCell>
                  <Badge
                    variant={
                      binding.environment === 'production'
                        ? 'success'
                        : 'neutral'
                    }
                  >
                    {copy.environments[binding.environment]}
                  </Badge>
                </TableCell>
                <TableCell className="break-all font-mono text-xs">
                  {binding.serverUrl}
                </TableCell>
                <TableCell>
                  {binding.release?.label ?? (
                    <span className="text-muted-foreground">
                      {copy.unknownPackage}
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  <code className="text-xs">{binding.id}</code>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

function PluginParticipation({ id }: { id: string }) {
  const { environment, change } = usePerformanceEnvironment();
  const query = usePluginPerformance(id, environment);
  const view = query.data?.pages[0];
  return (
    <section className="flex flex-col gap-4">
      <h2 className="sr-only">{copy.participation}</h2>
      <p className="text-sm text-muted-foreground">{copy.participationHint}</p>
      <div className="flex items-end gap-4">
        <EnvironmentChoice value={environment} onChange={change} />
        <Button
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          {copy.refresh}
        </Button>
      </div>
      {query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(query.error, copy.failed)}
          presentation={view ? 'refresh' : 'blocking'}
          retry={() => void query.refetch()}
        />
      ) : null}
      {query.isPending ? (
        <LoadingSkeleton label={copy.loading} presentation="table" />
      ) : null}
      {view ? (
        <>
          <p className="text-sm text-muted-foreground">
            {copy.range(
              performanceDate.format(new Date(view.window.from)),
              performanceDate.format(new Date(view.window.to)),
            )}
          </p>
          <Freshness value={view.freshness} />
          <p className="text-sm">
            {copy.unassigned(view.unassignedInvocations)}
          </p>
          <AttemptTable
            items={
              query.data?.pages.flatMap((page) => page.attempts.items) ?? []
            }
          />
          {query.hasNextPage ? (
            <Button
              className="self-start"
              variant="outline"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {copy.more}
            </Button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
