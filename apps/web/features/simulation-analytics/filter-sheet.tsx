'use client';

import { useState } from 'react';
import { ListFilter } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { Checkbox } from '@agentrail/ui/components/checkbox';
import { CountBadge } from '@agentrail/ui/components/count-badge';
import { Field, FieldGroup, FieldLabel } from '@agentrail/ui/components/field';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { RangeSlider } from '@agentrail/ui/components/range-slider';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@agentrail/ui/components/sheet';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { useAnalyticsContext } from '../../api/simulation-analytics/queries';
import { useAllTags } from '../../api/tags/queries';
import { useAllTopics } from '../../api/topics/queries';
import { RequestError } from '../../components/feedback/request-error';
import { ShellTopBarActions } from '../../components/layout/top-bar-actions';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { AgentLogo } from '../simulations/agent-logo';
import { TagName } from '../tags/tag-chip';
import {
  COHORTS,
  RANGES,
  SHEET_FIELDS,
  activeFilterCount,
  agentChecked,
  agentGroups,
  agentPairs,
  draftChanges,
  modelChecked,
  rangeWindow,
  readDraft,
  resetDraft,
  toggleAgent,
  toggleModel,
  type AnalyticsRange,
  type AnalyticsView,
  type FilterDraft,
} from './filters';
import { periodLabel } from './period';
import { analyticsScreenCopy } from './screen-copy';

const copy = analyticsScreenCopy.filters;
const ALL = 'all';

type Write = (changes: Record<string, string | undefined>) => void;

/** The range as the button shows it: "Nov 9 – Dec 6". */
export function rangeLabel(range: AnalyticsRange, now: Date) {
  const { from, to } = rangeWindow(range, now);
  return analyticsScreenCopy.periodRange(periodLabel(from), periodLabel(to));
}

/**
 * The top bar's range button and the right filter sheet it opens, with the
 * filters the open tab takes. Nothing is written until Show results.
 */
export function AnalyticsFilters({
  view,
  params,
  range,
  now,
  write,
}: {
  view: AnalyticsView;
  params: URLSearchParams;
  range: AnalyticsRange;
  now: Date;
  write: Write;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FilterDraft>(() => readDraft(params));
  const active = activeFilterCount(params, view);
  return (
    <>
      <ShellTopBarActions>
        <Button
          variant="outline"
          size="sm"
          aria-label={copy.open(rangeLabel(range, now), active)}
          onClick={() => {
            setDraft(readDraft(params));
            setOpen(true);
          }}
        >
          <span className="tabular-nums">{rangeLabel(range, now)}</span>
          <ListFilter data-icon="inline-end" aria-hidden="true" />
          {active > 0 ? <CountBadge>{active}</CountBadge> : null}
        </Button>
      </ShellTopBarActions>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>{copy.title}</SheetTitle>
          </SheetHeader>
          <SheetBody>
            <FilterGroups
              view={view}
              draft={draft}
              setDraft={setDraft}
              now={now}
            />
          </SheetBody>
          <SheetFooter>
            <Button
              variant="outline"
              onClick={() => setDraft(resetDraft(draft, view))}
            >
              {copy.reset}
            </Button>
            <Button
              onClick={() => {
                write(draftChanges(draft, view));
                setOpen(false);
              }}
            >
              {copy.show}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}

function FilterGroups({
  view,
  draft,
  setDraft,
  now,
}: {
  view: AnalyticsView;
  draft: FilterDraft;
  setDraft: (draft: FilterDraft) => void;
  now: Date;
}) {
  const fields: readonly string[] = SHEET_FIELDS[view];
  const has = (field: keyof FilterDraft) => fields.includes(field);
  const set = (changes: Partial<FilterDraft>) =>
    setDraft({ ...draft, ...changes });
  return (
    <FieldGroup className="gap-6">
      <Field aria-labelledby="analytics-filter-range">
        <FieldLabel id="analytics-filter-range">{copy.range}</FieldLabel>
        <RangeSlider
          label={copy.range}
          stops={RANGES.map((value) => ({
            value,
            label: copy.ranges[value],
          }))}
          value={draft.period}
          onValueChange={(period) => set({ period })}
        />
      </Field>
      {has('pair') ? (
        <Agents
          range={draft.period}
          now={now}
          selected={draft.pair}
          onChange={(pair) => set({ pair })}
        />
      ) : null}
      {has('cohort') ? (
        <Field>
          <FieldLabel>{copy.cohort}</FieldLabel>
          <Select
            value={draft.cohort ?? ALL}
            onValueChange={(value) =>
              set({ cohort: COHORTS.find((one) => one === value) })
            }
          >
            <SelectTrigger aria-label={copy.cohort} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={ALL}>{copy.cohorts.all}</SelectItem>
                {COHORTS.map((one) => (
                  <SelectItem key={one} value={one}>
                    {copy.cohorts[one]}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      ) : null}
      {has('product') ? (
        <Products
          range={draft.period}
          now={now}
          value={draft.product}
          onChange={(product) => set({ product })}
        />
      ) : null}
      {has('topic') ? (
        <Topics value={draft.topic} onChange={(topic) => set({ topic })} />
      ) : null}
      {has('tag') ? (
        <Tags value={draft.tag} onChange={(tag) => set({ tag })} />
      ) : null}
      {has('mcp') ? (
        <Field>
          <FieldLabel className="flex items-center gap-1">
            {copy.mcp}
            <InfoTip label={aboutLabel(copy.mcp)}>
              {tooltips.analytics.mcpSetting}
            </InfoTip>
          </FieldLabel>
          <Select
            value={draft.mcp}
            onValueChange={(value) =>
              set({ mcp: value === 'preinstalled' ? 'preinstalled' : 'found' })
            }
          >
            <SelectTrigger aria-label={copy.mcp} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="found">{copy.mcpSettings.found}</SelectItem>
                <SelectItem value="preinstalled">
                  {copy.mcpSettings.preinstalled}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      ) : null}
      {has('interrupted') ? (
        <Field className="flex-row items-center">
          <Checkbox
            id="analytics-interrupted"
            checked={draft.interrupted}
            onCheckedChange={(checked) =>
              set({ interrupted: checked === true })
            }
          />
          <FieldLabel
            htmlFor="analytics-interrupted"
            className="flex items-center gap-1 font-normal"
          >
            {copy.interrupted}
            <InfoTip label={aboutLabel(copy.interrupted)}>
              {tooltips.analytics.includeInterrupted}
            </InfoTip>
          </FieldLabel>
        </Field>
      ) : null}
    </FieldGroup>
  );
}

/** The range's context: every agent and model with its runs, and the workspace's products. */
function useSheetContext(range: AnalyticsRange, now: Date) {
  return useAnalyticsContext({
    ...rangeWindow(range, now),
    mcpSetting: 'found',
  });
}

function Pending({ rows }: { rows: number }) {
  return (
    <div role="status" className="flex flex-col gap-2">
      <span className="sr-only">{copy.loading}</span>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-6 w-full" />
      ))}
    </div>
  );
}

const runs = (count: number) => count.toLocaleString('en-US');

/** "All agents and models", then each agent with its models nested under it and their runs. */
function Agents({
  range,
  now,
  selected,
  onChange,
}: {
  range: AnalyticsRange;
  now: Date;
  selected: readonly string[];
  onChange: (selected: string[]) => void;
}) {
  const context = useSheetContext(range, now);
  const pairs = context.data?.pairs ?? [];
  const groups = agentGroups(pairs);
  const all = agentPairs(pairs).map((pair) => pair.id);
  return (
    <Field aria-labelledby="analytics-filter-agents">
      <FieldLabel id="analytics-filter-agents">{copy.agents}</FieldLabel>
      {context.isError ? (
        <RequestError
          error={context.error}
          retry={() => void context.refetch()}
        />
      ) : context.data === undefined ? (
        <Pending rows={3} />
      ) : (
        <ul className="flex flex-col gap-2.5">
          <li>
            <Field className="flex-row items-center">
              <Checkbox
                id="analytics-agents-all"
                checked={selected.length === 0}
                onCheckedChange={() => onChange([])}
              />
              <FieldLabel
                htmlFor="analytics-agents-all"
                className="font-normal"
              >
                {copy.allAgents}
              </FieldLabel>
            </Field>
          </li>
          {groups.map((group) => {
            const id = `analytics-agent-${group.agent}`;
            return (
              <li key={group.agent} className="flex flex-col gap-2.5">
                <Field className="flex-row items-center">
                  <Checkbox
                    id={id}
                    checked={agentChecked(selected, group)}
                    onCheckedChange={() =>
                      onChange(toggleAgent(selected, group, all))
                    }
                  />
                  <AgentLogo
                    agent={group.agent}
                    provider=""
                    className="size-3.5"
                  />
                  <FieldLabel htmlFor={id}>{group.name}</FieldLabel>
                </Field>
                <ul className="flex flex-col gap-2.5 pl-6">
                  {group.models.map((model) => {
                    const modelId = `analytics-model-${model.id}`;
                    return (
                      <li key={model.id}>
                        <Field className="flex-row items-center">
                          <Checkbox
                            id={modelId}
                            checked={modelChecked(selected, model.id)}
                            onCheckedChange={() =>
                              onChange(toggleModel(selected, model.id, all))
                            }
                          />
                          <FieldLabel
                            htmlFor={modelId}
                            className="flex flex-1 justify-between font-normal"
                          >
                            <span>{model.modelDisplayName}</span>
                            <span className="text-muted-foreground tabular-nums">
                              {runs(model.runs)}
                            </span>
                          </FieldLabel>
                        </Field>
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </Field>
  );
}

function Products({
  range,
  now,
  value,
  onChange,
}: {
  range: AnalyticsRange;
  now: Date;
  value: string | undefined;
  onChange: (product: string | undefined) => void;
}) {
  const context = useSheetContext(range, now);
  if (context.isError)
    return (
      <RequestError
        error={context.error}
        retry={() => void context.refetch()}
      />
    );
  if (context.data === undefined) return <Pending rows={1} />;
  const products = context.data.products.filter(
    (product) => product.kind === 'workspace_product',
  );
  return (
    <Field>
      <FieldLabel>{copy.product}</FieldLabel>
      <Select
        value={value ?? ALL}
        onValueChange={(next) => onChange(next === ALL ? undefined : next)}
      >
        <SelectTrigger aria-label={copy.product} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value={ALL}>
              {analyticsScreenCopy.allProducts(products.length)}
            </SelectItem>
            {products.map((product) => (
              <SelectItem key={product.key} value={product.key}>
                {product.name ?? product.key}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}

function Topics({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (topic: string | undefined) => void;
}) {
  const topics = useAllTopics();
  if (topics.isError)
    return (
      <RequestError error={topics.error} retry={() => void topics.refetch()} />
    );
  if (topics.data === undefined) return <Pending rows={1} />;
  return (
    <Field>
      <FieldLabel>{copy.topic}</FieldLabel>
      <Select
        value={value ?? ALL}
        onValueChange={(next) => onChange(next === ALL ? undefined : next)}
      >
        <SelectTrigger aria-label={copy.topic} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value={ALL}>{copy.allTopics}</SelectItem>
            {topics.data.map((topic) => (
              <SelectItem key={topic.id} value={topic.id}>
                {topic.name}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}

function Tags({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (tag: string | undefined) => void;
}) {
  const tags = useAllTags();
  if (tags.isError)
    return (
      <RequestError error={tags.error} retry={() => void tags.refetch()} />
    );
  if (tags.data === undefined) return <Pending rows={1} />;
  return (
    <Field>
      <FieldLabel>{copy.tag}</FieldLabel>
      <Select
        value={value ?? ALL}
        onValueChange={(next) => onChange(next === ALL ? undefined : next)}
      >
        <SelectTrigger aria-label={copy.tag} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value={ALL}>{copy.allTags}</SelectItem>
            {tags.data.map((tag) => (
              <SelectItem key={tag.id} value={tag.id} className="h-auto py-1">
                <TagName name={tag.name} slug={tag.slug} />
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}
