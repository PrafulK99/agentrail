'use client';
import { useId, useState } from 'react';
import type { ScenarioOptions } from '@agentrail/contracts';
import { X } from 'lucide-react';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { Checkbox } from '@agentrail/ui/components/checkbox';
import { Input } from '@agentrail/ui/components/input';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@agentrail/ui/components/tabs';
import { AgentLogo } from '../simulations/agent-logo';
import { agentLabel } from '../executions/format';
import { scenarioCopy as copy } from './copy';

type Pair = ScenarioOptions['agentModels'][number];

/** Browse compatible catalog pairs without changing selections in other harnesses. */
export function ScenarioModelPicker({
  options,
  value,
  onChange,
  disabled,
}: {
  options: readonly Pair[];
  value: readonly string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  const id = useId();
  const [browsing, setBrowsing] = useState<string>();
  const [search, setSearch] = useState('');
  const [selectedOnly, setSelectedOnly] = useState(false);
  const harnesses = [...new Set(options.map((pair) => pair.agent))];
  const active =
    harnesses.find((agent) => agent === browsing) ??
    options.find((pair) => value.includes(pair.id))?.agent ??
    harnesses[0];
  const byId = new Map(options.map((pair) => [pair.id, pair]));
  const toggle = (pairId: string, checked: boolean) =>
    onChange(
      checked
        ? [...value, pairId]
        : value.filter((selected) => selected !== pairId),
    );
  return (
    <fieldset
      disabled={disabled}
      className="flex min-w-0 flex-col gap-3"
      {...(value.length === 0 ? { 'aria-describedby': `${id}-hint` } : {})}
    >
      <legend className="mb-2 flex w-full items-center justify-between gap-4 text-sm font-medium">
        {copy.models}
        <span
          className="shrink-0 text-xs font-normal text-muted-foreground"
          aria-live="polite"
        >
          {copy.selectedModels(value.length)}
        </span>
      </legend>
      {value.some((pairId) => !byId.has(pairId)) ? (
        <div className="flex flex-wrap gap-2">
          {value
            .filter((pairId) => !byId.has(pairId))
            .map((pairId) => (
              <Button
                key={pairId}
                type="button"
                variant="secondary"
                size="compact"
                className="h-auto max-w-full py-1.5 whitespace-normal"
                disabled={disabled}
                aria-label={copy.removePair(pairId)}
                onClick={() => toggle(pairId, false)}
              >
                <span className="min-w-0 break-words">
                  {pairId}
                  <span className="ml-2 text-muted-foreground">
                    {copy.unavailablePair}
                  </span>
                </span>
                <X aria-hidden="true" />
              </Button>
            ))}
        </div>
      ) : null}
      <div id={`${id}-browser`} className="overflow-hidden rounded-md border">
        {active ? (
          <Tabs
            orientation="vertical"
            value={active}
            onValueChange={(agent) => {
              setBrowsing(agent);
              setSearch('');
            }}
            className="grid grid-cols-[180px_minmax(0,1fr)] gap-0"
          >
            <TabsList aria-label={copy.harness} className="border-r p-2">
              {harnesses.map((agent) => {
                const pairs = options.filter((pair) => pair.agent === agent);
                const count = pairs.filter((pair) =>
                  value.includes(pair.id),
                ).length;
                return (
                  <TabsTrigger
                    key={agent}
                    value={agent}
                    disabled={disabled}
                    aria-label={agentLabel(agent)}
                  >
                    <AgentLogo agent={agent} provider="" className="size-5" />
                    <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
                      <span>{agentLabel(agent)}</span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {copy.modelCount(pairs.length)}
                      </span>
                    </span>
                    {count > 0 ? (
                      <Badge variant="neutral">{count}</Badge>
                    ) : null}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            {harnesses.map((agent) => {
              const pairs = options.filter((pair) => pair.agent === agent);
              const shown = pairs
                .filter(
                  (pair) =>
                    (!selectedOnly || value.includes(pair.id)) &&
                    pair.model
                      .toLowerCase()
                      .includes(search.trim().toLowerCase()),
                )
                .toSorted(
                  (a, b) =>
                    Number(value.includes(b.id)) - Number(value.includes(a.id)),
                );
              return (
                <TabsContent
                  key={agent}
                  value={agent}
                  className="relative min-h-0 min-w-0"
                >
                  <div className="absolute inset-0 flex flex-col p-3">
                    <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-medium">
                          {agentLabel(agent)}
                        </h3>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {copy.modelsInHarness(
                            pairs.filter((pair) => value.includes(pair.id))
                              .length,
                            pairs.length,
                          )}
                        </p>
                      </div>
                      <label className="flex items-center gap-2 text-xs">
                        <Checkbox
                          disabled={disabled}
                          checked={selectedOnly}
                          onCheckedChange={(checked) =>
                            setSelectedOnly(checked === true)
                          }
                        />
                        {copy.selectedOnly}
                      </label>
                    </div>
                    <Input
                      type="search"
                      aria-label={copy.searchModels}
                      placeholder={copy.searchModels}
                      disabled={disabled}
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                    <div className="mt-2 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
                      {shown.map((pair) => (
                        <label
                          key={pair.id}
                          className="flex cursor-pointer items-center gap-3 rounded-md p-3 hover:bg-accent has-[[data-state=checked]]:bg-accent"
                        >
                          <Checkbox
                            disabled={disabled}
                            aria-label={`${agentLabel(pair.agent)} · ${pair.model}`}
                            checked={value.includes(pair.id)}
                            onCheckedChange={(checked) =>
                              toggle(pair.id, checked === true)
                            }
                          />
                          <span className="min-w-0 flex-1 break-words font-mono text-xs">
                            {pair.model}
                          </span>
                          {value.includes(pair.id) ? (
                            <span className="text-xs text-muted-foreground">
                              {copy.modelSelected}
                            </span>
                          ) : null}
                        </label>
                      ))}
                      {shown.length === 0 ? (
                        <div className="flex flex-col items-start gap-2 p-3">
                          <p className="text-sm text-muted-foreground">
                            {search.trim()
                              ? copy.noModelMatches
                              : copy.noSelectedInHarness}
                          </p>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={disabled}
                            onClick={() => {
                              setSearch('');
                              setSelectedOnly(false);
                            }}
                          >
                            {search.trim()
                              ? copy.clearModelSearch
                              : copy.showAllModels}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </TabsContent>
              );
            })}
          </Tabs>
        ) : (
          <p className="p-4 text-sm text-muted-foreground">{copy.noModels}</p>
        )}
      </div>
      {value.length === 0 ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {copy.noSelectedModels}
        </p>
      ) : null}
    </fieldset>
  );
}
