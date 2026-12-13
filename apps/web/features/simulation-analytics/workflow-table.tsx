import { useState } from 'react';
import type {
  SimulationAnalyticsReport,
  WorkflowSummary,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { ChevronRight } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { cn } from '@agentrail/ui/lib/utils';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { recommendationsCopy } from '../recommendations/copy';
import { analyticsScreenCopy as copy } from './screen-copy';
import { Label, Section } from './section';
import { atcrByWorkflow, choseOwnShare, spread } from './measures';
import { ShareCell, shareOf } from './share-value';

/** One workflow of the page: an active one, or an archived one whose runs are in the period. */
export interface WorkflowRow {
  readonly id: string;
  readonly title: string;
  readonly productKey: string | null;
  readonly surface: WorkflowSummary['surface'];
  readonly paused: boolean;
  readonly archived: boolean;
}

/** A workspace product the table can be narrowed to. */
export interface ProductChoice {
  readonly key: string;
  readonly name: string;
}

const ALL = 'all';

// A product's tag tint, by its position in the workspace's product list, so
// the same product keeps its tint on every visit. Tone tokens carry their own
// dark-theme pairs; error is left out because red reads as a failure.
const productTints = ['info', 'mention', 'success', 'warning'] as const;

function productTint(position: number) {
  return productTints[position % productTints.length] ?? 'neutral';
}

/** What a workflow runs on: how many agents did it, then its surface; null with neither. */
export function surfaceLine(agents: number, surface: string | null) {
  const parts = [
    agents > 1 ? copy.workflows.agents(agents) : null,
    surface,
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(' · ');
}

/**
 * Every workflow from the page's one report, weakest job completion first:
 * its completion, the median steps of a finished job across agents, the
 * surface it runs on and organic choice.
 */
export function WorkflowTable({
  rows,
  report,
  products,
  product,
  nameOf,
  setProduct,
}: {
  rows: readonly WorkflowRow[];
  report: SimulationAnalyticsReport;
  /** The workspace's products; the filter shows only with more than one. */
  products: readonly ProductChoice[];
  product: string | undefined;
  nameOf: (key: string) => string;
  setProduct: (key: string | undefined) => void;
}) {
  const [showUnmeasured, setShowUnmeasured] = useState(false);
  const labels = copy.workflows;
  const completion = atcrByWorkflow(report.metrics);
  const several = products.length > 1;
  const tintOf = (key: string) => {
    const position = products.findIndex((one) => one.key === key);
    return position === -1 ? 'neutral' : productTint(position);
  };
  const ranked = rows
    .map((row, index) => {
      const atcr = completion.get(row.id);
      const share = atcr ? shareOf(atcr.measure) : null;
      const organic = choseOwnShare(
        report.metrics,
        'not_named',
        'workflow',
        row.id,
      );
      const steps = spread(
        report.effort.flatMap((effort) =>
          effort.dimension === 'workflow' &&
          effort.group === row.id &&
          effort.steps
            ? [effort.steps.medianSteps]
            : [],
        ),
      );
      const agents = report.effort.filter(
        (effort) =>
          effort.dimension === 'workflow' &&
          effort.group === row.id &&
          effort.steps,
      ).length;
      const hasActivity = share !== null || organic !== null || steps !== null;
      return { row, index, share, organic, steps, agents, hasActivity };
    })
    .sort((a, b) =>
      a.share === null || b.share === null
        ? (a.share === null ? 1 : 0) - (b.share === null ? 1 : 0) ||
          (a.hasActivity === b.hasActivity ? 0 : a.hasActivity ? -1 : 1) ||
          a.index - b.index
        : a.share.rate - b.share.rate,
    );
  const activeCount = ranked.filter((item) => item.hasActivity).length;
  const unmeasuredCount = ranked.length - activeCount;
  const canCollapse = activeCount > 0 && unmeasuredCount > 2;
  const visible =
    canCollapse && !showUnmeasured
      ? ranked.filter((item) => item.hasActivity)
      : ranked;
  return (
    <Section
      title={labels.title}
      hint={labels.hint}
      action={
        several ? (
          <Select
            value={product ?? ALL}
            onValueChange={(value) =>
              setProduct(value === ALL ? undefined : value)
            }
          >
            <SelectTrigger
              aria-label={copy.productFilter}
              size="sm"
              className="w-auto"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={ALL}>
                  {copy.allProducts(products.length)}
                </SelectItem>
                {products.map((one) => (
                  <SelectItem key={one.key} value={one.key}>
                    {one.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        ) : null
      }
    >
      <Table>
        <TableHeader>
          <TableRow className="whitespace-nowrap">
            <TableHead>{labels.workflow}</TableHead>
            <TableHead>{labels.completion}</TableHead>
            <TableHead>
              <Label text={labels.steps} hint={labels.stepsHint} />
            </TableHead>
            <TableHead>{labels.surface}</TableHead>
            <TableHead>{labels.organic}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visible.map(({ row, share, organic, steps, agents }) => (
            <TableRow key={row.id}>
              <TableCell className="max-w-96 whitespace-normal">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">{row.title}</span>
                  {row.archived ? (
                    <Badge>{labels.archived}</Badge>
                  ) : row.paused ? (
                    <Badge>{labels.paused}</Badge>
                  ) : null}
                </div>
                {row.productKey ? (
                  <Badge
                    variant={tintOf(row.productKey)}
                    size="xs"
                    data-product-tag={row.productKey}
                  >
                    {nameOf(row.productKey)}
                  </Badge>
                ) : null}
              </TableCell>
              <TableCell>
                <ShareCell share={share} align="start" />
              </TableCell>
              <TableCell className="tabular-nums">
                {steps === null ? (
                  <span className="text-muted-foreground">{copy.none}</span>
                ) : (
                  labels.stepsRange(steps.low, steps.high)
                )}
              </TableCell>
              <TableCell className="text-muted-foreground">
                {surfaceLine(
                  agents,
                  row.surface
                    ? recommendationsCopy.surfaces[row.surface]
                    : null,
                ) ?? copy.none}
              </TableCell>
              <TableCell>
                <ShareCell share={organic} align="start" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {canCollapse ? (
        <div className="-mx-(--card-spacing) -mb-(--card-spacing) border-t border-[var(--color-border-subtle)] px-2 py-1.5">
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={showUnmeasured}
            onClick={() => setShowUnmeasured((current) => !current)}
          >
            <ChevronRight
              aria-hidden="true"
              className={cn(
                'transition-transform motion-reduce:transition-none',
                showUnmeasured && 'rotate-90',
              )}
            />
            {showUnmeasured
              ? labels.hideUnmeasured(unmeasuredCount)
              : labels.showUnmeasured(unmeasuredCount)}
          </Button>
        </div>
      ) : null}
    </Section>
  );
}
