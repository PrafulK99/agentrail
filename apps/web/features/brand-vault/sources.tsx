'use client';
import { Link2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@agentrail/ui/components/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@agentrail/ui/components/sheet';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { entityName, shownFacts, type VaultEntity } from './model';
import { rowLabel, rowValue } from './entity-block';
import { Badge } from '@agentrail/ui/components/badge';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@agentrail/ui/components/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { useFactSources } from '../../api/brand-vault/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { vaultCopy as copy } from './copy';
import { SourcesLoading, VaultEmpty } from './states';
export function FactSources({
  open = true,
  factId,
  onClose,
  restoreFocus,
}: {
  open?: boolean;
  factId: string;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
        className="max-h-[85vh] overflow-y-auto sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>{copy.sourcesTitle}</DialogTitle>
          <DialogDescription>{copy.sourcesDescription}</DialogDescription>
        </DialogHeader>
        <SourceResults factId={factId} />
      </DialogContent>
    </Dialog>
  );
}
export function VaultSources({
  entities,
}: {
  entities: readonly VaultEntity[];
}) {
  const [factId, setFactId] = useState('');
  const groups = entities
    .map((entity) => ({ entity, facts: shownFacts(entity) }))
    .filter(({ facts }) => facts.length > 0);
  if (groups.length === 0) return null;
  const selected = groups.some(({ facts }) =>
    facts.some((fact) => fact.id === factId),
  )
    ? factId
    : '';

  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) setFactId('');
      }}
    >
      <SheetTrigger asChild>
        <Button size="sm" variant="outline">
          <Link2 data-icon="inline-start" aria-hidden="true" />
          {copy.sources}
        </Button>
      </SheetTrigger>
      <SheetContent className="overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{copy.sources}</SheetTitle>
          <SheetDescription>{copy.pickSourceFact}</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 pb-4">
          <Select value={selected} onValueChange={setFactId}>
            <SelectTrigger aria-label={copy.attribute} className="w-full">
              <SelectValue placeholder={copy.attribute} />
            </SelectTrigger>
            <SelectContent>
              {groups.map(({ entity, facts }) => (
                <SelectGroup key={entity.id}>
                  <SelectLabel>{entityName(entity)}</SelectLabel>
                  {facts.map((fact) => (
                    <SelectItem key={fact.id} value={fact.id}>
                      {rowLabel(fact)} · {rowValue(fact)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
          {selected ? <SourceResults factId={selected} /> : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function SourceResults({ factId }: { factId: string }) {
  const query = useFactSources(factId);
  const blocked = hasBlockingQueryError(query);
  return (
    <>
      {query.isError ? (
        <RequestError error={query.error} retry={() => void query.refetch()} />
      ) : null}
      {query.data === undefined && !blocked ? <SourcesLoading /> : null}
      {!blocked && query.data ? (
        <div className="flex flex-col gap-4">
          {query.data.items.length === 0 ? (
            <VaultEmpty title={copy.noSources} description="" />
          ) : (
            query.data.items.map((source, index) => (
              <Card key={`${String(index)}:${source.url}`} size="sm">
                <CardHeader>
                  <CardTitle>
                    <Badge>{copy.label(source.origin)}</Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  {source.url ? (
                    <SourceUrl url={source.url} />
                  ) : (
                    <p>{source.origin === 'person' ? copy.person : copy.run}</p>
                  )}
                  {source.readAt ? (
                    <p className="text-sm text-muted-foreground">
                      {copy.sourceRead}:{' '}
                      {new Date(source.readAt).toLocaleString()}
                    </p>
                  ) : null}
                  {source.excerpt ? (
                    <blockquote className="border-l-2 pl-4 text-sm whitespace-pre-wrap">
                      {source.excerpt}
                    </blockquote>
                  ) : null}
                  {source.simulationRunId ? (
                    <p className="text-sm text-muted-foreground">
                      {copy.run}: {source.simulationRunId}
                    </p>
                  ) : null}
                </CardContent>
              </Card>
            ))
          )}
        </div>
      ) : null}
    </>
  );
}

function SourceUrl({ url }: { url: string }) {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  return parsed &&
    (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? (
    <a
      className="break-all text-sm underline underline-offset-4"
      href={url}
      target="_blank"
      rel="noreferrer"
    >
      {url}
    </a>
  ) : (
    <p className="break-all text-sm">{url}</p>
  );
}
