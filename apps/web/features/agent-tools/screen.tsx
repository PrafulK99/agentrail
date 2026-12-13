'use client';
import Link from 'next/link';
import {
  AGENT_TOOL_SURFACES,
  agentToolsQuerySchema,
  type AgentToolsQuery,
  type AgentToolSummary,
  type AgentToolSurface,
} from '@agentrail/contracts';
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@agentrail/ui/components/alert';
import { ArrowRight } from 'lucide-react';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { Card } from '@agentrail/ui/components/card';
import { Delta } from '@agentrail/ui/components/delta';
import { Progress } from '@agentrail/ui/components/progress';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Label as FormLabel } from '@agentrail/ui/components/label';
import { Separator } from '@agentrail/ui/components/separator';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { StackedColumnChart } from '@agentrail/ui/components/stacked-column-chart';
import { Switch } from '@agentrail/ui/components/switch';
import {
  useAgentTools,
  useAgentToolSummary,
  useAgentToolUsage,
} from '../../api/agent-tools/queries';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import {
  BigPicture,
  HeadlineNumber,
  KpiCell,
  KpiStrip,
  Takeaway,
  TakeawayText,
} from '../simulation-analytics/big-picture';
import { Section, SectionEmpty } from '../simulation-analytics/section';
import {
  agentToolPeriod,
  type AnalyticsRange,
} from '../simulation-analytics/filters';
import { LinkChips, type Write } from '../simulation-analytics/link-filters';
import { agentToolsCopy as copy } from './copy';
import {
  compactCount,
  count,
  failureShare,
  failureStory,
  headline,
  journeyTakeaway,
  percentage,
  sharePercent,
  usageChart,
} from './format';
import { Pending } from './pending';
import { ToolsTable } from './tables';

export function AgentToolsScreen({
  range,
  params,
  write,
}: {
  range: AnalyticsRange;
  params: URLSearchParams;
  write: Write;
}) {
  const { organization, workspace } = useOrganization();
  const query = readAgentToolsQuery(params, range);
  if (query === null)
    return (
      <Alert variant="error">
        <AlertTitle>{copy.invalidFilters}</AlertTitle>
        <AlertDescription>
          <Button asChild variant="secondary" size="sm">
            <Link href={routes.agentToolAnalytics()}>{copy.resetFilters}</Link>
          </Button>
        </AlertDescription>
      </Alert>
    );
  return (
    <AgentToolsView
      key={`${organization.id}:${workspace.id}`}
      query={query}
      write={write}
    />
  );
}

/** Real traffic's filters from the link over the shared range; null when one is invalid. */
export function readAgentToolsQuery(
  params: URLSearchParams,
  range: AnalyticsRange,
): AgentToolsQuery | null {
  const parsed = agentToolsQuerySchema.safeParse({
    surface: params.get('surface') ?? 'mcp',
    period: agentToolPeriod(range),
    client: params.get('client') ?? undefined,
    tool: params.get('tool') ?? undefined,
    includeScanners: params.get('scanners') === 'yes' ? 'true' : 'false',
  });
  return parsed.success ? parsed.data : null;
}

/** Whether nothing reached the server at all: no call, and nothing it turned away. */
function quiet(summary: AgentToolSummary) {
  return (
    summary.current.calls === 0 &&
    summary.unsupportedTransport === 0 &&
    summary.authChallenges === 0
  );
}

function AgentToolsView({
  query,
  write,
}: {
  query: AgentToolsQuery;
  write: Write;
}) {
  const summary = useAgentToolSummary(query);
  const filtered = query.client !== undefined || query.tool !== undefined;
  const nothing =
    summary.data !== undefined && quiet(summary.data) && !filtered;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <LinkChips
        chips={[
          ...(query.client
            ? [
                {
                  key: 'client',
                  label: copy.clientFilter,
                  value: query.client,
                  remove: () => write({ client: undefined }),
                },
              ]
            : []),
          ...(query.tool
            ? [
                {
                  key: 'tool',
                  label: copy.toolFilter[query.surface],
                  value: query.tool,
                  remove: () => write({ tool: undefined }),
                },
              ]
            : []),
        ]}
      />
      <NoticeLine query={query} summary={summary.data} write={write} />
      {/* A failed refresh is shown above what was already read. */}
      {summary.isError ? (
        <RequestError
          error={summary.error}
          retry={() => void summary.refetch()}
        />
      ) : null}
      {summary.data === undefined ? (
        summary.isError ? null : (
          <TrafficSkeleton />
        )
      ) : nothing ? (
        <>
          <JourneyStages journeys={null} />
          <NoCalls surface={query.surface} />
        </>
      ) : (
        <>
          <FailureHero query={query} summary={summary.data} />
          <JourneyStages journeys={summary.data.journeys} />
          <JourneyTakeaway journeys={summary.data.journeys} />
          <Headline summary={summary.data} />
          <UsageChart query={query} />
          <ToolsTable
            id={TOOLS_ID}
            query={query}
            onFilter={(tool) => write({ tool })}
          />
        </>
      )}
    </div>
  );
}

/** Where the failure hero's link goes: the tools table. */
const TOOLS_ID = 'agent-tools-tools';

/** What the server turned away, the scanners switch and the transport control. */
function NoticeLine({
  query,
  summary,
  write,
}: {
  query: AgentToolsQuery;
  summary: AgentToolSummary | undefined;
  write: Write;
}) {
  const unsupported = summary?.unsupportedTransport ?? 0;
  const challenged = summary?.authChallenges ?? 0;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs text-muted-foreground">
        {unsupported > 0 || challenged > 0 ? (
          <span>
            {unsupported > 0 ? (
              <>
                <span className="font-semibold text-foreground tabular-nums">
                  {count(unsupported)}
                </span>{' '}
                {copy.unsupportedWords(unsupported)}
              </>
            ) : null}
            {unsupported > 0 && challenged > 0 ? ' · ' : null}
            {challenged > 0 ? (
              <>
                <span className="font-semibold text-foreground tabular-nums">
                  {count(challenged)}
                </span>{' '}
                {copy.signInWords(challenged)}
              </>
            ) : null}
          </span>
        ) : null}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex items-center gap-2">
          <Switch
            id="agent-tools-scanners"
            checked={query.includeScanners}
            onCheckedChange={(checked) =>
              write({ scanners: checked ? 'yes' : undefined })
            }
          />
          <FormLabel
            htmlFor="agent-tools-scanners"
            className="text-sm font-normal text-muted-foreground"
          >
            {copy.showScanners}
          </FormLabel>
        </span>
        <Separator
          orientation="vertical"
          data-slot="notice-divider"
          className="h-4"
        />
        <Select
          value={query.surface}
          onValueChange={(value) => {
            const surface = AGENT_TOOL_SURFACES.find((one) => one === value);
            if (surface)
              write({
                surface: surface === 'mcp' ? undefined : surface,
                tool: undefined,
                client: undefined,
              });
          }}
        >
          <SelectTrigger aria-label={copy.surface} size="sm" className="w-auto">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {AGENT_TOOL_SURFACES.map((surface) => (
                <SelectItem key={surface} value={surface}>
                  {copy.surfaces[surface]}
                  {summary ? (
                    <span className="font-numeric tabular-nums opacity-75">
                      {' · '}
                      {compactCount(summary.surfaceCounts[surface])}
                    </span>
                  ) : null}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

type Journeys = AgentToolSummary['journeys'];
type JourneyBand = NonNullable<Journeys['discoverBand']>;

const JOURNEY_BAND_LOOK = {
  losing_here: 'error',
  half_drop: 'warning',
  steady: 'success',
} as const satisfies Record<JourneyBand, 'error' | 'warning' | 'success'>;

/** Each band's bar tone. */
const JOURNEY_BAR = {
  losing_here: 'low',
  half_drop: 'warning',
  steady: 'success',
} as const satisfies Record<JourneyBand, 'low' | 'warning' | 'success'>;

/** Connect → Discover → Call over distinct journeys in one strip; dashes and No data when there is none. */
function JourneyStages({ journeys }: { journeys: Journeys | null }) {
  const stages = copy.stages;
  const total = journeys?.total ?? 0;
  const empty = journeys === null || total === 0;
  const cards = [
    {
      key: 'connect',
      title: stages.connect,
      value: empty ? null : total,
      line: stages.connectLine,
      share: 1,
      band: null,
    },
    {
      key: 'discover',
      title: stages.discover,
      value: empty ? null : journeys.listedTools,
      line: empty
        ? stages.discoverLine
        : copy.ofJourneys(sharePercent(journeys.listedTools / total)),
      share: empty ? 0 : journeys.listedTools / total,
      band: empty ? null : journeys.discoverBand,
    },
    {
      key: 'call',
      title: stages.call,
      value: empty ? null : journeys.calledTool,
      line: empty
        ? stages.callLine
        : copy.ofJourneys(sharePercent(journeys.calledTool / total)),
      share: empty ? 0 : journeys.calledTool / total,
      band: empty ? null : journeys.callBand,
    },
  ] as const;
  return (
    <section aria-labelledby="journey-stages">
      <h2 id="journey-stages" className="sr-only">
        {copy.stagesTitle}
      </h2>
      <Card className="py-0">
        <ul className="grid grid-cols-3 gap-px bg-foreground/10">
          {cards.map((card) => (
            <li key={card.key} className="bg-card">
              <KpiCell
                label={card.title}
                value={card.value === null ? '—' : count(card.value)}
                muted={card.value === null}
                badge={
                  card.band ? (
                    <Badge variant={JOURNEY_BAND_LOOK[card.band]}>
                      {copy.bands[card.band]}
                    </Badge>
                  ) : null
                }
                line={card.value === null ? stages.noData : card.line}
                bar={
                  card.value === null
                    ? null
                    : {
                        value: card.share,
                        tone: card.band ? JOURNEY_BAR[card.band] : 'success',
                        label: card.title,
                      }
                }
              />
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

/** The line under the stages, when a stage is losing journeys. */
function JourneyTakeaway({ journeys }: { journeys: Journeys }) {
  const takeaway = journeyTakeaway(journeys);
  if (takeaway === null) return null;
  return (
    <Takeaway
      action={
        <Button asChild variant="link" size="sm" className="h-auto px-0">
          <Link href={routes.journeys}>{copy.takeaway.seeJourneys}</Link>
        </Button>
      }
    >
      <TakeawayText {...takeaway} />
    </Takeaway>
  );
}

/**
 * The big picture when requests failed: how many, the methods behind most
 * of them, and what the error rate would be without them. Reads the tools
 * the table below already reads.
 */
function FailureHero({
  query,
  summary,
}: {
  query: AgentToolsQuery;
  summary: AgentToolSummary;
}) {
  const tools = useAgentTools(query);
  const rows = tools.data?.pages.flatMap((page) => page.items) ?? [];
  const story = failureStory(summary, rows);
  if (story === null) return null;
  const words = copy.failure;
  const share = failureShare(story.rate);
  const calls = headline(summary).find((measure) => measure.key === 'calls');
  return (
    <BigPicture
      eyebrow={copy.bigPicture}
      title={
        <>
          <HeadlineNumber bad>{share.value}</HeadlineNumber>{' '}
          {words.afterShare[share.kind]}
          {words.headline[query.surface]}
        </>
      }
      body={
        story.top.length === 0 ? undefined : (
          <>
            {words.story[story.kind](story.top)}{' '}
            {words.share(story.fromTop, story.calls)}
            {story.afterFix === null ? null : (
              <>
                {' '}
                {words.afterFix(story.top.length, sharePercent(story.afterFix))}
              </>
            )}
          </>
        )
      }
      actions={
        <Button asChild variant="link" size="sm" className="h-auto px-0">
          <a href={`#${TOOLS_ID}`}>
            {words.seeFixes}
            <ArrowRight aria-hidden="true" />
          </a>
        </Button>
      }
      aside={
        <dl
          aria-label={words.numbers}
          className="grid grid-cols-3 gap-4 rounded-lg border border-[var(--color-border-subtle)] px-5 py-4"
        >
          <HeroNumber
            label={words.requests}
            value={count(story.calls)}
            share={1}
            tone="you"
            line={
              calls?.change
                ? `${calls.change.text} ${copy.vsPrevious}`
                : undefined
            }
          />
          <HeroNumber
            label={words.failed}
            value={count(story.failed)}
            share={story.rate}
            tone="low"
            bad
            line={words.failedLine(percentage(story.rate))}
          />
          {story.top.length === 0 ? null : (
            <HeroNumber
              label={words.fromTop(story.top.length)}
              value={count(story.fromTop)}
              share={story.fromTop / story.calls}
              tone="low"
              bad
              line={words.methods(story.top)}
            />
          )}
        </dl>
      }
    />
  );
}

function HeroNumber({
  label,
  value,
  share,
  tone,
  bad = false,
  line,
}: {
  label: string;
  value: string;
  share: number;
  tone: 'you' | 'low';
  bad?: boolean;
  line?: string | undefined;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="flex flex-col gap-2">
        <span
          className={`font-numeric text-[32px] leading-10 font-semibold tabular-nums ${bad ? 'text-[var(--color-text-danger)]' : ''}`}
        >
          {value}
        </span>
        <Progress
          size="sm"
          value={Math.min(share * 100, 100)}
          tone={tone}
          aria-hidden="true"
        />
        {line ? (
          <span className="text-xs break-words text-muted-foreground tabular-nums">
            {line}
          </span>
        ) : null}
      </dd>
    </div>
  );
}

function TrafficSkeleton() {
  return (
    <div className="flex flex-col gap-4" role="status">
      <span className="sr-only">{copy.loading}</span>
      {[3, 4].map((columns) => (
        <div
          key={columns}
          className={
            columns === 3 ? 'grid grid-cols-3 gap-4' : 'grid grid-cols-4 gap-4'
          }
          aria-hidden="true"
        >
          {Array.from({ length: columns }, (_, index) => (
            <Card key={index} size="sm" className="gap-2 px-4">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-8 w-20" />
              <Skeleton className="h-3 w-24" />
            </Card>
          ))}
        </div>
      ))}
      <Card size="sm" className="px-4" aria-hidden="true">
        <Skeleton className="h-56 w-full" />
      </Card>
    </div>
  );
}

const HEADLINE_KEYS = ['calls', 'errorRate', 'p95', 'activeClients'] as const;

/** Requests, request errors, p95 latency and active clients in one strip, each with its change against the previous period. */
function Headline({ summary }: { summary: AgentToolSummary }) {
  const measures = new Map(
    headline(summary).map((measure) => [measure.key, measure]),
  );
  const lineOf = (key: (typeof HEADLINE_KEYS)[number]) => {
    if (key === 'errorRate')
      return copy.toolErrorsLine(percentage(summary.current.toolErrorRate));
    if (
      key === 'activeClients' &&
      summary.current.estimatedOutputTokens !== null
    )
      return copy.tokensLine(measures.get('tokens')?.value ?? '');
    return measures.get(key)?.change ? copy.vsPrevious : copy.noPrevious;
  };
  return (
    <KpiStrip columns={4} label={copy.headlineLabel}>
      {HEADLINE_KEYS.map((key) => {
        const measure = measures.get(key);
        if (measure === undefined) return null;
        return (
          <KpiCell
            key={key}
            label={
              <span className="font-normal text-muted-foreground">
                {measure.label}
              </span>
            }
            value={
              <span className="flex items-center gap-2">
                {measure.value}
                {measure.change ? (
                  <Delta
                    value={measure.change.text}
                    tone={measure.change.tone}
                  />
                ) : null}
              </span>
            }
            line={lineOf(key)}
          />
        );
      })}
    </KpiStrip>
  );
}

function UsageChart({ query }: { query: AgentToolsQuery }) {
  const usage = useAgentToolUsage(query);
  return (
    <Section title={copy.usage} hint={copy.usageHint}>
      {usage.isError ? (
        <RequestError error={usage.error} retry={() => void usage.refetch()} />
      ) : null}
      {usage.data === undefined ? (
        usage.isError ? null : (
          <Pending label={copy.loading} className="h-56" />
        )
      ) : usage.data.points.length === 0 ? (
        <SectionEmpty title={copy.usageEmpty} />
      ) : (
        <StackedColumnChart
          label={copy.usage}
          {...usageChart(usage.data)}
          formatValue={(value) => count(value)}
        />
      )}
    </Section>
  );
}

/**
 * Nothing reached the server: on MCP, add a source (an Admin's job; a
 * member is told who can); on WebMCP or CLI, that transport's own setup.
 */
function NoCalls({ surface }: { surface: AgentToolSurface }) {
  const { role } = useOrganization();
  const admin = role === 'admin';
  if (surface === 'mcp')
    return (
      <EmptyState
        className="min-h-[280px] py-10"
        illustration={<RaccoonIllustration />}
        title={copy.noTraffic}
        {...(admin ? {} : { description: copy.memberLine })}
        action={
          admin ? (
            <Button asChild>
              <Link href={routes.sources}>{copy.addSource}</Link>
            </Button>
          ) : undefined
        }
      />
    );
  const empty = copy.empty[surface];
  return (
    <EmptyState
      className="min-h-[280px] py-10"
      illustration={<RaccoonIllustration />}
      title={empty.title}
      description={
        admin ? empty.description : `${empty.description} ${copy.askAnAdmin}`
      }
      action={
        admin ? (
          <Button asChild>
            <Link href={routes.journeysSetup}>{empty.action}</Link>
          </Button>
        ) : undefined
      }
    />
  );
}
