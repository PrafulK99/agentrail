'use client';
import { type BrandVaultFact } from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import { cn } from '@agentrail/ui/lib/utils';
import { Button } from '@agentrail/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@agentrail/ui/components/collapsible';
import {
  ChevronRight,
  FileText,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { useRef } from 'react';
import { CompanyMark } from '../../components/named-logo';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { vaultCopy as copy } from './copy';
import {
  entityName,
  factValue,
  nameFact,
  shownFacts,
  type PlacedEntity,
  type VaultEntity,
} from './model';

export interface FactActions {
  admin: boolean;
  pending: boolean;
  onEdit: (fact: BrandVaultFact, returnTo?: HTMLElement | null) => void;
  onDelete: (fact: BrandVaultFact, returnTo?: HTMLElement | null) => void;
  onSources: (fact: BrandVaultFact, returnTo?: HTMLElement | null) => void;
  onAdd: (entityId: string) => void;
  onEditDomain: (entity: VaultEntity, returnTo?: HTMLElement | null) => void;
  onAddCompetitor?: (returnTo?: HTMLElement | null) => void;
}

/** Aliases first, then what it does, then every other fact as research gave it. */
const ORDER: Partial<Record<BrandVaultFact['attribute'], number>> = {
  name: 0,
  alias: 0,
  common_use: 1,
};
function rows(entity: VaultEntity) {
  const name = nameFact(entity);
  return shownFacts(entity)
    .filter((fact) => fact !== name)
    .sort((a, b) => (ORDER[a.attribute] ?? 2) - (ORDER[b.attribute] ?? 2));
}

export function rowLabel(fact: BrandVaultFact) {
  if (fact.attribute === 'name' || fact.attribute === 'alias')
    return copy.alias;
  if (fact.attribute === 'common_use') return copy.whatItDoes;
  return copy.label(fact.attribute);
}

/** What a fact reads as on one line; structured parts stay out of it. */
export function rowValue(fact: BrandVaultFact) {
  const { method, path } = fact.value;
  if (
    fact.attribute === 'api_operation' &&
    typeof method === 'string' &&
    typeof path === 'string'
  )
    return `${method} ${path}`;
  const { text } = factValue(fact.value);
  if (fact.attribute === 'alias' || text.length === 1)
    return text[0]?.content ?? '';
  return text
    .map(({ key, content }) => `${copy.label(key)}: ${content}`)
    .join(' · ');
}

/** A fact's structured parts (a response schema), each behind a disclosure. */
export function StructuredValue({ fact }: { fact: BrandVaultFact }) {
  const { structured } = factValue(fact.value);
  if (structured.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      {structured.map(({ key, content }) => (
        <Collapsible key={key} className="group/detail">
          <CollapsibleTrigger className="flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            <ChevronRight
              aria-hidden="true"
              className="size-3.5 shrink-0 transition-transform duration-[var(--motion-disclosure)] ease-out group-data-[state=open]/detail:rotate-90 motion-reduce:transition-none"
            />
            {copy.details(key)}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <pre className="mt-2 max-h-64 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-5">
              {content}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      ))}
    </div>
  );
}

/**
 * One thing on the page: its name, its facts as rows, and the things that
 * belong to it inside. Every fact edits or deletes in place.
 */
export function EntityBlock({
  block,
  actions,
  compact = false,
}: {
  block: PlacedEntity;
  actions: FactActions;
  compact?: boolean;
}) {
  const { entity } = block;
  const { domain } = entity;
  const name = entityName(entity);
  return (
    <article
      className={
        compact
          ? undefined
          : 'overflow-hidden rounded-xl ring-1 ring-foreground/10'
      }
    >
      <header
        className={cn(
          'flex items-start justify-between gap-4 py-4',
          !compact && 'px-5',
        )}
      >
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="flex items-center gap-2 text-base font-semibold break-words">
            {domain ? (
              // A competitor with no site of its own is keyed by its maker's
              // page (docs.github.com/en/actions/…): its logo is its maker's,
              // the domain the company registered. Private suffixes off: a
              // product on acme.vercel.app shows Vercel's mark, as before.
              <CompanyMark
                name={name}
                domain={registrableDomain(domain, { privateSuffixes: false })}
              />
            ) : null}
            {name}
          </h3>
          {domain ? (
            <p className="text-sm text-muted-foreground">
              <a
                href={`https://${domain}`}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4 hover:text-foreground"
              >
                {domain}
              </a>
            </p>
          ) : null}
          <Placements block={block} actions={actions} />
        </div>
        <EntityMenu entity={entity} actions={actions} />
      </header>
      <FactRows entity={entity} actions={actions} compact={compact} />
      {block.children.length > 0 ? (
        <Children blocks={block.children} actions={actions} />
      ) : null}
    </article>
  );
}

export function FactRows({
  entity,
  actions,
  omit = [],
  compact = false,
}: {
  entity: VaultEntity;
  actions: FactActions;
  /** Attributes another part of the page lists instead. */
  omit?: readonly string[];
  compact?: boolean;
}) {
  return (
    <dl>
      {rows(entity)
        .filter((fact) => !omit.includes(fact.attribute))
        .map((fact) => (
          <div
            key={fact.id}
            className={cn(
              'flex items-start gap-4 border-t border-border py-3',
              compact ? 'first:border-t-0' : 'px-5',
            )}
          >
            <dt
              className={cn(
                'shrink-0 pt-0.5 text-xs text-muted-foreground',
                compact ? 'w-36' : 'w-40',
              )}
            >
              {rowLabel(fact)}
            </dt>
            <dd className="flex min-w-0 flex-1 flex-col gap-1 text-sm break-words whitespace-pre-wrap">
              {rowValue(fact)}
              <StructuredValue fact={fact} />
            </dd>
            <dd className="shrink-0">
              <FactLinks
                fact={fact}
                label={`${rowLabel(fact)} ${rowValue(fact)}`}
                actions={actions}
              />
            </dd>
          </div>
        ))}
    </dl>
  );
}

/** Things inside a thing, grouped by kind, one level indented. */
function Children({
  blocks,
  actions,
}: {
  blocks: readonly PlacedEntity[];
  actions: FactActions;
}) {
  const kinds = [...new Set(blocks.map((block) => block.entity.kind))];
  return (
    <div className="flex flex-col gap-4 border-t border-border bg-muted/30 px-5 py-4">
      {kinds.map((kind) => (
        <section key={kind} className="flex flex-col gap-2">
          <h4 className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
            {copy.kindHeading(kind)}
            {tooltips.vaultKind[kind] === undefined ? null : (
              <InfoTip label={aboutLabel(copy.kindHeading(kind))}>
                {tooltips.vaultKind[kind]}
              </InfoTip>
            )}
          </h4>
          {blocks
            .filter((block) => block.entity.kind === kind)
            .map((block) => (
              <div
                key={block.entity.id}
                className="overflow-hidden rounded-lg bg-background ring-1 ring-foreground/10"
              >
                <div className="flex items-start justify-between gap-4 px-5 py-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <p className="text-sm font-medium break-words">
                      {entityName(block.entity)}
                    </p>
                    <Placements block={block} actions={actions} />
                  </div>
                  <EntityMenu entity={block.entity} actions={actions} />
                </div>
                <FactRows entity={block.entity} actions={actions} />
                {block.children.length > 0 ? (
                  <Children blocks={block.children} actions={actions} />
                ) : null}
              </div>
            ))}
        </section>
      ))}
    </div>
  );
}

/**
 * Where a thing sits: each `belongs_to` link as a line, not a fact row, with
 * Move (pick another owner) and Remove for an Admin.
 */
function Placements({
  block,
  actions,
}: {
  block: PlacedEntity;
  actions: FactActions;
}) {
  if (block.placements.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1">
      {block.placements.map(({ fact, owner }) => (
        <li
          key={fact.id}
          className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground"
        >
          <span>{copy.belongsTo(entityName(owner))}</span>
          <FactLinks
            fact={fact}
            label={`${entityName(block.entity)} ${copy.belongsTo(entityName(owner))}`}
            actions={actions}
            editLabel={copy.move}
            deleteLabel={copy.removePlacement}
          />
        </li>
      ))}
    </ul>
  );
}

/** Adding a fact, then the name's own actions. */
export function EntityMenu({
  entity,
  actions,
}: {
  entity: VaultEntity;
  actions: FactActions;
}) {
  const name = nameFact(entity);
  return (
    <div className="flex shrink-0 items-center gap-2">
      {actions.admin ? (
        <Button
          size="sm"
          disabled={actions.pending}
          aria-label={copy.addTo(entityName(entity))}
          onClick={() => actions.onAdd(entity.id)}
        >
          <Plus data-icon="inline-start" />
          {copy.add}
        </Button>
      ) : null}
      {name ? (
        <FactLinks
          fact={name}
          label={entityName(entity)}
          actions={actions}
          editLabel={copy.editName}
          deleteLabel={copy.deleteName}
          onEditDomain={
            actions.admin && entity.kind === 'competitor' && entity.domain
              ? (returnTo) => actions.onEditDomain(entity, returnTo)
              : undefined
          }
        />
      ) : null}
    </div>
  );
}

/** Sources for anyone; Edit and Delete for an Admin. */
export function FactLinks({
  fact,
  label,
  actions,
  editLabel = copy.edit,
  deleteLabel = copy.delete,
  onEditDomain,
}: {
  fact: BrandVaultFact;
  label: string;
  actions: FactActions;
  editLabel?: string;
  deleteLabel?: string;
  onEditDomain?: ((returnTo: HTMLElement | null) => void) | undefined;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const selectedAction = useRef(false);
  function select(action: FactActions['onSources']) {
    selectedAction.current = true;
    action(fact, trigger.current);
  }
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) selectedAction.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          variant="ghost"
          size="icon-sm"
          aria-label={copy.factActions(label)}
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        width="actions"
        onCloseAutoFocus={(event) => {
          if (selectedAction.current) event.preventDefault();
        }}
      >
        <DropdownMenuGroup>
          <DropdownMenuItem
            aria-label={copy.sourcesFor(label)}
            onSelect={() => select(actions.onSources)}
          >
            <FileText />
            {copy.sources}
          </DropdownMenuItem>
          {actions.admin ? (
            <>
              <DropdownMenuItem
                disabled={actions.pending}
                aria-label={`${editLabel}: ${label}`}
                onSelect={() => select(actions.onEdit)}
              >
                <Pencil />
                {editLabel}
              </DropdownMenuItem>
              {onEditDomain ? (
                <DropdownMenuItem
                  disabled={actions.pending}
                  aria-label={`${copy.editDomain}: ${label}`}
                  onSelect={() => {
                    selectedAction.current = true;
                    onEditDomain(trigger.current);
                  }}
                >
                  <Pencil />
                  {copy.editDomain}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                variant="destructive"
                disabled={actions.pending}
                aria-label={copy.deleteFor(label)}
                onSelect={() => select(actions.onDelete)}
              >
                <Trash2 />
                {deleteLabel}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
