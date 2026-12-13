'use client';
import type { BrandVaultResponse } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@agentrail/ui/components/card';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@agentrail/ui/components/collapsible';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import {
  SelectableList,
  SelectableListItem,
} from '@agentrail/ui/components/selectable-list';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@agentrail/ui/components/sheet';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@agentrail/ui/components/tabs';
import {
  Box,
  Building2,
  ChevronRight,
  CreditCard,
  KeyRound,
  Plus,
  ScanSearch,
  Users,
} from 'lucide-react';
import { Suspense, useRef, useState, type ReactNode } from 'react';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { CompanyMark } from '../../components/named-logo';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import { AccessPaths } from './access';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { vaultCopy as copy } from './copy';
import { InspectButton, type Inspect } from './inspect-button';
import {
  EntityBlock,
  EntityMenu,
  FactRows,
  type FactActions,
} from './entity-block';
import {
  SURFACE_KINDS,
  allBlocks,
  capabilityLabel,
  capabilityOperations,
  companySurfaces,
  entityDescription,
  entityName,
  lineSentence,
  lineSurfaces,
  operationJobs,
  placeEntities,
  productCapabilities,
  type PlacedEntity,
  type VaultPage,
} from './model';
import { VaultSources } from './sources';
import { VaultLoading } from './states';
import { CompanySurfaceList, SurfaceList } from './surfaces';

const SECTIONS = [
  { key: 'company', icon: Building2 },
  { key: 'products', icon: Box },
  { key: 'plans', icon: CreditCard },
  { key: 'access', icon: KeyRound },
  { key: 'competitors', icon: Users },
] as const;

interface ExplorerProps {
  data: BrandVaultResponse;
  actions: FactActions;
  /** The introduction with the page's actions. */
  lead: ReactNode;
  toolbar: ReactNode;
  /** What an empty vault offers instead: an Admin's first research run. */
  emptyAction?: ReactNode;
  /**
   * The thing to inspect once the vault reads it again: a competitor whose
   * website changed comes back as a new entity.
   */
  followedEntityId?: string | undefined;
  clearFollowedEntity: () => void;
}

export function VaultExplorer(props: ExplorerProps) {
  return (
    <Suspense fallback={<VaultLoading>{props.lead}</VaultLoading>}>
      <Explorer {...props} />
    </Suspense>
  );
}

function Explorer({
  data,
  actions,
  lead,
  toolbar,
  emptyAction,
  followedEntityId,
  clearFollowedEntity,
}: ExplorerProps) {
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  const requestedSection = params.get('section');
  const page = placeEntities(data.entities);
  const canAddCompetitor =
    actions.admin && (page.company.length > 0 || page.products.length > 0);
  const sections = SECTIONS.filter(
    ({ key }) =>
      page[key].length > 0 ||
      (key === 'competitors' && (requestedSection === key || canAddCompetitor)),
  );
  const section =
    sections.find(({ key }) => key === requestedSection)?.key ??
    sections[0]?.key;
  const [productId, setProductId] = useState<string>();
  const product =
    page.products.find(({ entity }) => entity.id === productId) ??
    page.products[0];
  const [inspectedId, setInspectedId] = useState<string>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const blocks = allBlocks(page);
  const followed = followedEntityId
    ? blocks.find(({ entity }) => entity.id === followedEntityId)
    : undefined;
  const inspected =
    followed ?? blocks.find(({ entity }) => entity.id === inspectedId);
  if (inspected && inspected.entity.id !== inspectedId)
    setInspectedId(inspected.entity.id);
  const jobs = operationJobs(
    blocks.filter(({ entity }) => entity.kind === 'capability'),
  );
  function inspect(block: PlacedEntity, trigger: HTMLButtonElement) {
    opener.current = trigger;
    setInspectedId(block.entity.id);
    clearFollowedEntity();
  }
  if (!section)
    return (
      <div className="flex flex-col gap-6">
        {lead}
        <EmptyState
          className="min-h-[280px] py-10"
          illustration={<RaccoonIllustration />}
          title={copy.noFacts}
          action={emptyAction}
        />
      </div>
    );
  const surfaces = { page, jobs, actions, onInspect: inspect };
  return (
    <>
      {lead}
      <Tabs
        ref={tabs}
        value={section}
        onValueChange={(value) => replace({ section: value })}
        orientation="vertical"
        className="items-start gap-6 xl:gap-12"
      >
        <div className="w-48 shrink-0">
          <TabsList
            data-tour="categories"
            aria-label={copy.title}
            className="gap-0.5 group-data-[orientation=vertical]/tabs:bg-transparent"
          >
            {sections.map(({ key, icon: Icon }) => (
              <TabsTrigger
                key={key}
                value={key}
                className="text-left group-data-[orientation=vertical]/tabs:px-3 group-data-[orientation=vertical]/tabs:py-2.5 group-data-[orientation=vertical]/tabs:data-[state=active]:bg-[var(--color-bg-subtle)]"
              >
                <Icon aria-hidden="true" className="size-3.5" />
                {copy.sections[key]}
                {key === 'company' ? null : (
                  <span className="ml-auto font-numeric text-xs text-muted-foreground tabular-nums">
                    <span className="sr-only">, </span>
                    {page[key].length}
                  </span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div className="min-w-0 flex-1">
          <div className="mb-5 flex flex-wrap justify-end gap-2">
            {toolbar}
            <VaultSources entities={data.entities} />
          </div>
          {sections.map(({ key }) => (
            <TabsContent
              data-tour="facts"
              key={key}
              value={key}
              className="min-w-0 space-y-6"
            >
              {key === 'products' && product ? (
                <ProductLines
                  lines={page.products}
                  selected={product}
                  onSelect={setProductId}
                  {...surfaces}
                />
              ) : key === 'company' ? (
                <CompanyFacts blocks={page.company} {...surfaces} />
              ) : key === 'plans' ? (
                <PlanTable blocks={page.plans} onInspect={inspect} />
              ) : key === 'access' ? (
                <AccessPaths
                  blocks={page.access}
                  lines={page.products}
                  actions={actions}
                  onInspect={inspect}
                />
              ) : (
                <Competitors
                  blocks={page.competitors}
                  actions={actions}
                  onInspect={inspect}
                />
              )}
            </TabsContent>
          ))}
        </div>
      </Tabs>
      <Sheet
        open={Boolean(inspected)}
        onOpenChange={(open) => {
          if (!open) {
            setInspectedId(undefined);
            clearFollowedEntity();
          }
        }}
      >
        <SheetContent
          className="overflow-y-auto sm:max-w-2xl"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (opener.current?.isConnected) opener.current.focus();
            else
              tabs.current
                ?.querySelector<HTMLElement>(
                  '[role="tab"][aria-selected="true"]',
                )
                ?.focus();
          }}
        >
          {inspected ? (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">
                  <CompanyMark
                    name={entityName(inspected.entity)}
                    domain={inspected.entity.domain}
                    className="size-5"
                  />
                  {entityName(inspected.entity)}
                </SheetTitle>
                <SheetDescription>{copy.inspectorDescription}</SheetDescription>
              </SheetHeader>
              <div className="px-4 pb-4">
                <EntityBlock block={inspected} actions={actions} />
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}

interface SurfaceProps {
  page: VaultPage;
  jobs: ReadonlyMap<string, string>;
  actions: FactActions;
  onInspect: Inspect;
}

/**
 * The product lines down the left, one chosen; the chosen line's page on the
 * right. A brand with one line shows its page alone.
 */
function ProductLines({
  lines,
  selected,
  onSelect,
  ...surfaces
}: SurfaceProps & {
  lines: readonly PlacedEntity[];
  selected: PlacedEntity;
  onSelect: (id: string) => void;
}) {
  const page = <ProductLine block={selected} lines={lines} {...surfaces} />;
  if (lines.length < 2) return page;
  return (
    <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[200px_minmax(0,1fr)] 2xl:grid-cols-[240px_minmax(0,1fr)]">
      <SelectableList
        aria-label={copy.productLines}
        value={selected.entity.id}
        onValueChange={onSelect}
        className="max-h-60 rounded-md border xl:sticky xl:top-4 xl:max-h-[calc(100dvh-12rem-var(--app-banner-height,0px))]"
      >
        {lines.map(({ entity }) => {
          const category = entity.facts.find(
            (fact) => fact.attribute === 'category',
          )?.value.category;
          return (
            <SelectableListItem key={entity.id} value={entity.id}>
              <span className="flex min-w-0 flex-col">
                <span className="font-medium break-words">
                  {entityName(entity)}
                </span>
                {typeof category === 'string' ? (
                  <span className="text-xs text-muted-foreground">
                    {copy.capitalize(category)}
                  </span>
                ) : null}
              </span>
            </SelectableListItem>
          );
        })}
      </SelectableList>
      {page}
    </div>
  );
}

const SURFACE_OR_JOB = new Set<string>([...SURFACE_KINDS, 'capability']);

function ProductLine({
  block,
  lines,
  page,
  jobs,
  actions,
  onInspect,
}: SurfaceProps & { block: PlacedEntity; lines: readonly PlacedEntity[] }) {
  const capabilities = productCapabilities(block);
  const related = block.children.filter(
    ({ entity }) => !SURFACE_OR_JOB.has(entity.kind),
  );
  const sentence = lineSentence(block.entity);
  return (
    <article className="flex min-w-0 flex-col gap-6">
      <header className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-base font-semibold break-words">
            {entityName(block.entity)}
          </h2>
          {sentence ? <p className="max-w-3xl text-sm">{sentence}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <EntityMenu entity={block.entity} actions={actions} />
          <Button
            variant="outline"
            size="sm"
            onClick={(event) => onInspect(block, event.currentTarget)}
          >
            <ScanSearch data-icon="inline-start" />
            {copy.inspectProduct}
          </Button>
        </div>
      </header>
      <section className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-4">
          <h3 className="flex items-center gap-1 text-sm font-medium">
            {copy.whereAgentsUseIt}
            <InfoTip label={aboutLabel(copy.whereAgentsUseIt)}>
              {tooltips.glossary.surface}
            </InfoTip>
          </h3>
          <span className="text-xs text-muted-foreground">
            {copy.sameKinds}
          </span>
        </div>
        <SurfaceList
          blocks={lineSurfaces(page, block)}
          lines={lines}
          jobs={jobs}
          actions={actions}
          onInspect={onInspect}
        />
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">
          {copy.whatAgentsCanDo}{' '}
          <span className="font-numeric text-xs text-muted-foreground tabular-nums">
            {capabilities.length}
          </span>
        </h3>
        {capabilities.length > 0 ? (
          <JobTable blocks={capabilities} onInspect={onInspect} />
        ) : (
          <p className="text-sm text-muted-foreground">{copy.noCapabilities}</p>
        )}
      </section>
      <Collapsible className="group/facts">
        <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1.5 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 transition-transform duration-[var(--motion-disclosure)] ease-out group-data-[state=open]/facts:rotate-90 motion-reduce:transition-none"
          />
          {copy.productFacts}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="mt-3 rounded-md border">
            <FactRows entity={block.entity} actions={actions} />
          </div>
        </CollapsibleContent>
      </Collapsible>
      {related.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-medium">{copy.relatedItems}</h3>
          <EntityTable blocks={related} onInspect={onInspect} />
        </section>
      ) : null}
    </article>
  );
}

function JobTable({
  blocks,
  onInspect,
}: {
  blocks: readonly PlacedEntity[];
  onInspect: Inspect;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-2/5">{copy.job}</TableHead>
          <TableHead>{copy.doneThrough}</TableHead>
          <TableHead className="w-28">{copy.stepsWritten}</TableHead>
          <TableHead className="w-28">
            <span className="sr-only">{copy.inspect}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {blocks.map((block) => {
          const { entity } = block;
          const operations = capabilityOperations(entity);
          const steps = entity.facts.filter(
            (fact) => fact.attribute === 'documented_step',
          ).length;
          return (
            <TableRow key={entity.id}>
              <TableCell className="whitespace-pre-wrap">
                {copy.sentence(entityDescription(entity) || entityName(entity))}
              </TableCell>
              <TableCell className="font-mono text-[13px] break-words whitespace-pre-wrap">
                {operations.length > 0 ? (
                  operations.join(' · ')
                ) : (
                  <span className="font-sans text-muted-foreground">
                    {copy.notStated}
                  </span>
                )}
              </TableCell>
              <TableCell className="font-numeric tabular-nums">
                {steps}
              </TableCell>
              <TableCell>
                <InspectButton
                  block={block}
                  label={capabilityLabel(entity)}
                  onInspect={onInspect}
                />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/**
 * One company per workspace, so its facts are the page, not a row to
 * inspect. The surfaces it shares are listed the way a product line lists
 * its own, not as blocks of facts.
 */
function CompanyFacts({
  blocks,
  page,
  jobs,
  actions,
  onInspect,
}: SurfaceProps & { blocks: readonly PlacedEntity[] }) {
  const surfaces = companySurfaces(page);
  const surfaceIds = new Set(surfaces.map(({ entity }) => entity.id));
  const claims = blocks.flatMap((block) =>
    [block, ...block.children].flatMap((item) =>
      item.entity.kind === 'claim'
        ? item.entity.facts.flatMap((fact) => {
            const { text, url } = fact.value;
            return fact.attribute === 'claim_text' &&
              typeof text === 'string' &&
              typeof url === 'string'
              ? [{ item, fact, text, url }]
              : [];
          })
        : [],
    ),
  );
  const claimIds = new Set(claims.map(({ item }) => item.entity.id));
  const shownInList = (block: PlacedEntity) =>
    surfaceIds.has(block.entity.id) || claimIds.has(block.entity.id);
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col">
        {blocks
          .filter((block) => !shownInList(block))
          .map((block) => (
            <EntityBlock
              key={block.entity.id}
              block={{
                ...block,
                children: block.children.filter((child) => !shownInList(child)),
              }}
              actions={actions}
              compact
            />
          ))}
        {page.products.length > 0 ? (
          <dl className="flex items-start gap-4 border-t py-3">
            <dt className="w-36 shrink-0 pt-0.5 text-xs text-muted-foreground">
              {copy.sections.products}
            </dt>
            <dd className="min-w-0 break-words">
              {page.products.map(({ entity }) => entityName(entity)).join(', ')}
            </dd>
          </dl>
        ) : null}
      </div>
      {claims.length > 0 ? (
        <section>
          <div className="flex items-baseline justify-between gap-4 pb-2">
            <h3 className="text-sm font-semibold">{copy.claimsOnWebsite}</h3>
            <span className="text-xs text-muted-foreground">
              {copy.claimsHint}
            </span>
          </div>
          <ul className="divide-y border-t">
            {claims.map(({ item, fact, text, url }) => (
              <li
                key={fact.id}
                className="flex items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0 space-y-1">
                  <p className="break-words">{text}</p>
                  <p className="text-xs break-all text-muted-foreground">
                    {url}
                  </p>
                </div>
                <InspectButton
                  block={item}
                  label={text}
                  onInspect={onInspect}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <div className="flex items-baseline justify-between gap-4 pb-2">
          <h3 className="text-sm font-semibold">{copy.sharedSurfaces}</h3>
          <span className="text-xs text-muted-foreground">
            {copy.sharedSurfacesHint}
          </span>
        </div>
        <CompanySurfaceList
          blocks={surfaces}
          signUps={page.access.filter(
            ({ entity, owner }) =>
              entity.kind === 'sign_up' && (!owner || owner.kind === 'company'),
          )}
          lines={page.products}
          jobs={jobs}
          actions={actions}
          onInspect={onInspect}
        />
      </section>
    </div>
  );
}

function PlanTable({
  blocks,
  onInspect,
}: {
  blocks: readonly PlacedEntity[];
  onInspect: Inspect;
}) {
  const terms = (block: PlacedEntity) =>
    block.entity.facts.find((fact) => fact.attribute === 'plan_terms')?.value
      .free;
  const free = blocks.filter((block) => terms(block) === true).length;
  return (
    <section className="flex flex-col gap-3">
      <p className="text-sm">{copy.planCount(blocks.length, free)}</p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-1/4">{copy.label('plan')}</TableHead>
            <TableHead className="w-28">{copy.price}</TableHead>
            <TableHead>{copy.limits}</TableHead>
            <TableHead className="w-28">
              <span className="sr-only">{copy.inspect}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {blocks.map((block) => {
            const name = entityName(block.entity);
            const limits = block.entity.facts.flatMap((fact) =>
              fact.attribute === 'plan_limit' &&
              typeof fact.value.text === 'string'
                ? [fact.value.text]
                : [],
            );
            const isFree = terms(block);
            return (
              <TableRow key={block.entity.id}>
                <TableCell className="font-medium break-words">
                  {name}
                </TableCell>
                <TableCell>
                  {isFree === true ? (
                    <Badge variant="success">{copy.free}</Badge>
                  ) : isFree === false ? (
                    <Badge>{copy.paid}</Badge>
                  ) : (
                    <span className="text-muted-foreground">
                      {copy.notStated}
                    </span>
                  )}
                </TableCell>
                <TableCell className="whitespace-pre-wrap">
                  {limits.length > 0 ? (
                    limits.join(' · ')
                  ) : (
                    <span className="text-muted-foreground">
                      {copy.noLimits}
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  <InspectButton
                    block={block}
                    label={name}
                    onInspect={onInspect}
                  />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

export function EntityTable({
  blocks,
  onInspect,
}: {
  blocks: readonly PlacedEntity[];
  onInspect: Inspect;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-1/3">{copy.label('name')}</TableHead>
          <TableHead>{copy.entityType}</TableHead>
          <TableHead className="w-28">
            <span className="sr-only">{copy.inspect}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {blocks.map((block) => {
          const label = entityName(block.entity);
          return (
            <TableRow key={block.entity.id}>
              <TableCell className="break-words whitespace-pre-wrap">
                {label}
              </TableCell>
              <TableCell>{copy.label(block.entity.kind)}</TableCell>
              <TableCell>
                <InspectButton
                  block={block}
                  label={label}
                  onInspect={onInspect}
                />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/**
 * The competitors as cards, each with its logo and its website; the tab
 * already names the list. None recorded reads as such.
 */
function Competitors({
  blocks,
  actions,
  onInspect,
}: {
  blocks: readonly PlacedEntity[];
  actions: FactActions;
  onInspect: Inspect;
}) {
  const addButton =
    actions.admin && actions.onAddCompetitor ? (
      <Button
        size="sm"
        disabled={actions.pending}
        onClick={(event) => actions.onAddCompetitor?.(event.currentTarget)}
      >
        <Plus aria-hidden="true" />
        {copy.addCompetitor}
      </Button>
    ) : null;
  if (blocks.length === 0)
    return (
      <EmptyState
        className="min-h-[280px] py-10"
        illustration={<RaccoonIllustration />}
        title={copy.noCompetitors}
        action={addButton}
      />
    );
  return (
    <div className="flex flex-col gap-4">
      {addButton ? <div className="flex justify-end">{addButton}</div> : null}
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {blocks.map((block) => {
          const name = entityName(block.entity);
          const { domain } = block.entity;
          return (
            <li key={block.entity.id} className="min-w-0">
              <Card size="sm" className="h-full">
                <CardHeader className="h-full">
                  <div className="flex min-w-0 items-center gap-3">
                    <CompanyMark
                      name={name}
                      domain={domain}
                      className="size-8 rounded-md"
                    />
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <CardTitle className="break-words">{name}</CardTitle>
                      {domain ? (
                        <CardDescription>
                          <a
                            href={`https://${domain}`}
                            target="_blank"
                            rel="noreferrer"
                            className="underline underline-offset-4 hover:text-foreground"
                          >
                            {domain}
                          </a>
                        </CardDescription>
                      ) : null}
                    </div>
                  </div>
                  <CardAction>
                    <InspectButton
                      block={block}
                      label={name}
                      onInspect={onInspect}
                    />
                  </CardAction>
                </CardHeader>
              </Card>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
