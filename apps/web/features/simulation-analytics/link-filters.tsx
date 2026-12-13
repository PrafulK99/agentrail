import type { SimulationAnalyticsContext } from '@agentrail/contracts';
import { ActiveFilterChip } from '@agentrail/ui/components/active-filter-chip';
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@agentrail/ui/components/alert';
import { Button } from '@agentrail/ui/components/button';
import { analyticsScreenCopy as copy } from './screen-copy';

export type Write = (changes: Record<string, string | undefined>) => void;

/** A filter that came in from a link, as a chip that removes it. */
export interface LinkChip {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly remove: () => void;
}

/**
 * The simulation tabs' link chips: the product when nothing else on the
 * page names it, then the workflow and the scenario, each by its name once
 * the context has it.
 */
export function simulationChips({
  params,
  context,
  write,
  product,
}: {
  params: URLSearchParams;
  context: SimulationAnalyticsContext | undefined;
  write: Write;
  product?: string | undefined;
}): LinkChip[] {
  const workflow = params.get('workflow');
  const scenario = params.get('scenario');
  const chips: LinkChip[] = [];
  if (product)
    chips.push({
      key: 'product',
      label: copy.productFilter,
      value: product,
      remove: () => write({ product: undefined }),
    });
  if (workflow)
    chips.push({
      key: 'workflow',
      label: copy.workflowFilter,
      value:
        context?.workflows.find((item) => item.id === workflow)?.title ??
        workflow,
      remove: () => write({ workflow: undefined, scenario: undefined }),
    });
  if (scenario)
    chips.push({
      key: 'scenario',
      label: copy.scenarioFilter,
      value:
        context?.scenarios.find((item) => item.id === scenario)?.ask ??
        scenario,
      remove: () => write({ scenario: undefined }),
    });
  return chips;
}

/** The filters that came in from a link (product, workflow, scenario, client, tool), each removable. */
export function LinkChips({ chips }: { chips: readonly LinkChip[] }) {
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {chips.map((chip) => (
        <ActiveFilterChip
          key={chip.key}
          filterKey={chip.label}
          value={chip.value}
          onRemove={chip.remove}
          className="max-w-80 [&>span:nth-child(2)]:truncate"
        />
      ))}
    </div>
  );
}

/** The link names filters Analytics cannot read: each with a button that clears it. */
export function InvalidFilters({
  invalid,
  write,
}: {
  invalid: readonly { parameter: string; label: string }[];
  write: Write;
}) {
  return (
    <Alert variant="error">
      <AlertTitle>{copy.invalidFilters}</AlertTitle>
      <AlertDescription>
        <p>{copy.correctFilters}</p>
        <div className="flex flex-wrap gap-2">
          {invalid.map(({ parameter, label }) => (
            <Button
              key={parameter}
              variant="outline"
              onClick={() => write({ [parameter]: undefined })}
            >
              {copy.clearInvalidFilter(label)}
            </Button>
          ))}
        </div>
      </AlertDescription>
    </Alert>
  );
}
