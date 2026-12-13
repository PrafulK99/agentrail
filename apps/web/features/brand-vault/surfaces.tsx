'use client';
import { McpIcon } from '../../components/protocol-icons';
import type { BrandVaultFact } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@agentrail/ui/components/collapsible';
import {
  AppWindow,
  Box,
  ChevronRight,
  Code,
  FileText,
  Globe,
  Terminal,
} from 'lucide-react';
import { useState } from 'react';
import { vaultCopy as copy } from './copy';
import { InspectButton, type Inspect } from './inspect-button';
import {
  FactLinks,
  FactRows,
  StructuredValue,
  rowValue,
  type FactActions,
} from './entity-block';
import {
  SURFACE_KINDS,
  entityName,
  surfaceReach,
  type PlacedEntity,
  type SurfaceKind,
  type VaultEntity,
} from './model';

/** Facts a surface holds many of, listed under a count instead of as rows. */
const LISTED = [
  'api_operation',
  'tool_name',
  'cli_command',
  'key_page',
] as const;

function isSignIn(method: unknown): method is keyof typeof copy.signIn {
  return typeof method === 'string' && method in copy.signIn;
}
const SHOWN_AT_FIRST = 12;

function values(entity: VaultEntity, attribute: string, key: string) {
  return entity.facts.flatMap((fact) => {
    const value = fact.value[key];
    return fact.attribute === attribute && typeof value === 'string'
      ? [value]
      : [];
  });
}
function countOf(entity: VaultEntity, attribute: string) {
  return entity.facts.filter((fact) => fact.attribute === attribute).length;
}

function summary(entity: VaultEntity, kind: SurfaceKind): string {
  const unique = (list: string[]) => [...new Set(list)];
  switch (kind) {
    case 'api':
      return copy.surfaceSummary.api(
        countOf(entity, 'api_operation'),
        unique(values(entity, 'auth_scheme', 'scheme')),
      );
    case 'mcp_server':
      return copy.surfaceSummary.mcp_server(
        countOf(entity, 'tool_name'),
        unique(
          values(entity, 'sign_in', 'method').map((method) =>
            isSignIn(method) ? copy.signIn[method] : method,
          ),
        ),
      );
    case 'cli':
      return copy.surfaceSummary.cli(
        unique(values(entity, 'cli_command', 'command')).length,
        values(entity, 'binary', 'name')[0],
      );
    case 'sdk':
      return copy.surfaceSummary.sdk(
        values(entity, 'language', 'language')[0],
        values(entity, 'package_version', 'version')[0],
      );
    case 'docs':
      return copy.surfaceSummary.docs(countOf(entity, 'key_page'));
    case 'website':
      return copy.surfaceSummary.website();
    case 'web_app':
      return copy.surfaceSummary.web_app();
  }
}

/**
 * Where agents use a product line: every surface kind, in the same order for
 * every brand, a kind research found nothing for reading "None found". Each
 * surface is one line; its facts and its operations, tools, commands or key
 * pages open under it.
 */
export function SurfaceList({
  blocks,
  lines,
  jobs,
  actions,
  onInspect,
}: {
  blocks: readonly PlacedEntity[];
  lines: readonly PlacedEntity[];
  jobs: ReadonlyMap<string, string>;
  actions: FactActions;
  onInspect: Inspect;
}) {
  return (
    <ul className="flex flex-col divide-y rounded-md border">
      {SURFACE_KINDS.map((kind) => {
        const ofKind = blocks.filter((block) => block.entity.kind === kind);
        if (ofKind.length === 0)
          return (
            <li key={kind} className="flex items-center gap-3 px-4 py-3">
              <span className="w-28 shrink-0 text-sm text-muted-foreground">
                {copy.label(kind)}
              </span>
              <span className="text-sm text-muted-foreground">
                {copy.noneFound}
              </span>
            </li>
          );
        return ofKind.map((block) => (
          <li key={block.entity.id}>
            <SurfaceRow
              block={block}
              kind={kind}
              reach={surfaceReach(block, lines)}
              jobs={jobs}
              actions={actions}
              onInspect={onInspect}
            />
          </li>
        ));
      })}
    </ul>
  );
}

const COMPANY_SURFACES = [
  { kind: 'mcp_server', icon: McpIcon },
  { kind: 'sdk', icon: Box },
  { kind: 'docs', icon: FileText },
  { kind: 'website', icon: Globe },
  { kind: 'web_app', icon: AppWindow },
  { kind: 'sign_up', icon: Globe },
  { kind: 'api', icon: Code },
  { kind: 'cli', icon: Terminal },
] as const;

export function CompanySurfaceList({
  blocks,
  signUps,
  lines,
  jobs,
  actions,
  onInspect,
}: {
  blocks: readonly PlacedEntity[];
  signUps: readonly PlacedEntity[];
  lines: readonly PlacedEntity[];
  jobs: ReadonlyMap<string, string>;
  actions: FactActions;
  onInspect: Inspect;
}) {
  return (
    <ul className="divide-y border-t">
      {COMPANY_SURFACES.map(({ kind, icon: Icon }) => {
        const items =
          kind === 'sign_up'
            ? signUps
            : blocks.filter(({ entity }) => entity.kind === kind);
        const [first] = items;
        const names = items.slice(0, 2).map(({ entity }) => {
          if (kind !== 'sign_up') return address(entity);
          const url = entity.facts.find(
            ({ attribute }) => attribute === 'sign_up_url',
          )?.value.url;
          return typeof url === 'string' ? url : entityName(entity);
        });
        const label = copy.companySurfaces[kind];
        const detail = first
          ? [
              names.join(', '),
              items.length > 2
                ? copy.moreSurfaces(items.length - 2)
                : items.length === 1 && kind !== 'sign_up'
                  ? summary(first.entity, kind)
                  : '',
            ]
              .filter(Boolean)
              .join(' · ')
          : copy.noneFound;
        const fields = (
          <>
            <Icon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="w-24 shrink-0 font-semibold">{label}</span>
            <span className="min-w-0 flex-1 break-words text-muted-foreground">
              {detail}
            </span>
          </>
        );
        return (
          <li key={kind}>
            {first ? (
              <Collapsible className="group/company-surface">
                <CollapsibleTrigger className="flex min-h-12 w-full cursor-pointer items-center gap-3 px-1 text-left hover:bg-[var(--color-bg-highlight)] focus-visible:outline-2 focus-visible:outline-ring">
                  {fields}
                  <ChevronRight
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground group-data-[state=open]/company-surface:rotate-90"
                  />
                </CollapsibleTrigger>
                <CollapsibleContent className="divide-y border-t bg-muted/30">
                  {items.map((block) =>
                    kind === 'sign_up' ? (
                      <div
                        key={block.entity.id}
                        className="flex items-center justify-between gap-3 px-4 py-2"
                      >
                        <span className="min-w-0 break-words">
                          {entityName(block.entity)}
                        </span>
                        <InspectButton
                          block={block}
                          label={entityName(block.entity)}
                          onInspect={onInspect}
                        />
                      </div>
                    ) : (
                      <SurfaceRow
                        key={block.entity.id}
                        block={block}
                        kind={kind}
                        reach={surfaceReach(block, lines)}
                        jobs={jobs}
                        actions={actions}
                        onInspect={onInspect}
                      />
                    ),
                  )}
                </CollapsibleContent>
              </Collapsible>
            ) : (
              <div className="flex min-h-12 items-center gap-3 px-1">
                {fields}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function address(entity: VaultEntity) {
  const name = entityName(entity);
  const kind = copy.label(entity.kind);
  return name.startsWith(`${kind} `) ? name.slice(kind.length + 1) : name;
}

function SurfaceRow({
  block,
  kind,
  reach,
  jobs,
  actions,
  onInspect,
}: {
  block: PlacedEntity;
  kind: SurfaceKind;
  reach: string | null;
  jobs: ReadonlyMap<string, string>;
  actions: FactActions;
  onInspect: Inspect;
}) {
  const { entity } = block;
  const where = address(entity);
  const line = summary(entity, kind);
  return (
    <Collapsible className="group/surface">
      <div className="flex items-start gap-3 px-4 py-3">
        <CollapsibleTrigger className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 text-left focus-visible:outline-2 focus-visible:outline-ring">
          <span className="flex w-28 shrink-0 items-center gap-1 text-sm text-muted-foreground">
            <ChevronRight
              aria-hidden="true"
              className="size-4 shrink-0 transition-transform duration-[var(--motion-disclosure)] ease-out group-data-[state=open]/surface:rotate-90 motion-reduce:transition-none"
            />
            {copy.label(entity.kind)}
          </span>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm break-words">
              <span className="font-medium">{where}</span>
              {line ? (
                <span className="text-muted-foreground"> · {line}</span>
              ) : null}
            </span>
            {reach ? (
              <span className="text-xs text-muted-foreground">{reach}</span>
            ) : null}
          </span>
        </CollapsibleTrigger>
        <InspectButton
          block={block}
          label={entityName(entity)}
          onInspect={onInspect}
        />
      </div>
      <CollapsibleContent>
        <div className="border-t bg-muted/30">
          <FactRows entity={entity} actions={actions} omit={LISTED} />
          {LISTED.map((attribute) => (
            <FactList
              key={attribute}
              facts={entity.facts.filter(
                (fact) => fact.attribute === attribute,
              )}
              heading={copy.listHeadings[attribute]}
              jobs={jobs}
              actions={actions}
            />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The job a listed operation or tool does, when a capability names it. */
function jobOf(fact: BrandVaultFact, jobs: ReadonlyMap<string, string>) {
  if (fact.attribute === 'api_operation') return jobs.get(rowValue(fact));
  if (fact.attribute === 'tool_name' && typeof fact.value.name === 'string')
    return jobs.get(fact.value.name);
  return undefined;
}

/** A key page reads as its purpose; its address sits under it. */
function listLine(fact: BrandVaultFact) {
  const { purpose, url } = fact.value;
  if (fact.attribute === 'key_page' && typeof url === 'string')
    return {
      main: typeof purpose === 'string' && purpose !== url ? purpose : url,
      under: typeof purpose === 'string' && purpose !== url ? url : undefined,
    };
  return { main: rowValue(fact), under: undefined };
}

function FactList({
  facts,
  heading,
  jobs,
  actions,
}: {
  facts: readonly BrandVaultFact[];
  heading: string;
  jobs: ReadonlyMap<string, string>;
  actions: FactActions;
}) {
  const [all, setAll] = useState(false);
  if (facts.length === 0) return null;
  const shown = all ? facts : facts.slice(0, SHOWN_AT_FIRST);
  return (
    <section className="border-t px-5 py-3">
      <h4 className="pb-1 text-xs text-muted-foreground">
        {copy.sentence(heading)} ·{' '}
        <span className="font-numeric tabular-nums">{facts.length}</span>
      </h4>
      <ul className="flex flex-col divide-y">
        {shown.map((fact) => {
          const job = jobOf(fact, jobs);
          const { main, under } = listLine(fact);
          const code = fact.attribute !== 'key_page';
          return (
            <li key={fact.id} className="flex items-start gap-4 py-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                <span className="break-words">
                  <span className={code ? 'font-mono text-[13px]' : undefined}>
                    {main}
                  </span>
                  {job ? (
                    <span className="text-muted-foreground">
                      {' '}
                      · {copy.capitalize(job)}
                    </span>
                  ) : null}
                </span>
                {under ? (
                  <span className="text-xs break-all text-muted-foreground">
                    {under}
                  </span>
                ) : null}
                <StructuredValue fact={fact} />
              </div>
              <FactLinks fact={fact} label={main} actions={actions} />
            </li>
          );
        })}
      </ul>
      {facts.length > SHOWN_AT_FIRST ? (
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0"
          onClick={() => setAll((open) => !open)}
        >
          {all ? copy.showFewer : copy.showAll(facts.length, heading)}
        </Button>
      ) : null}
    </section>
  );
}
