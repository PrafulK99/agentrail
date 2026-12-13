import { cn } from '../lib/utils';
import { Delta } from './delta';

interface FunnelStage {
  label: string;
  value: number;
  /** False when another number on the screen already shows this value. */
  showValue?: boolean;
}

const BAR_HEIGHT = 90;
const MIN_BAR = 4;

/**
 * Stages such as Found → Mentioned → Chosen: each a bar in proportion to the
 * first stage, its value and name above, and between two stages the share
 * dropped, over a connector.
 */
function FunnelStages({
  stages,
  formatValue,
  formatDrop,
  label,
  className,
}: {
  stages: readonly FunnelStage[];
  formatValue: (value: number) => string;
  /** The share lost between two stages, from 0 to 1, such as "−41%". */
  formatDrop: (share: number) => string;
  /** The funnel's accessible summary: every stage and its value. */
  label: string;
  className?: string | undefined;
}) {
  const top = stages.reduce((max, stage) => Math.max(max, stage.value), 0);
  const height = (value: number) =>
    top === 0 ? MIN_BAR : Math.max(MIN_BAR, (BAR_HEIGHT * value) / top);
  return (
    <div
      role="img"
      aria-label={label}
      data-slot="funnel-stages"
      className={cn('flex items-end', className)}
    >
      {stages.map((stage, index) => {
        const next = stages[index + 1];
        const barHeight = height(stage.value);
        const drop =
          next === undefined || stage.value === 0
            ? 0
            : 1 - next.value / stage.value;
        const nextHeight = next === undefined ? 0 : height(next.value);
        const connectorHeight = Math.max(barHeight, nextHeight);
        return (
          <div key={stage.label} className="flex items-end">
            <div className="flex w-[92px] flex-col gap-1.5">
              {stage.showValue === false ? null : (
                <span className="font-numeric text-2xl leading-[30px] font-semibold text-[var(--color-text-primary)]">
                  {formatValue(stage.value)}
                </span>
              )}
              <span className="text-xs leading-4 text-[var(--color-text-tertiary)]">
                {stage.label}
              </span>
              <span
                className="w-full rounded-t-[2px] bg-[var(--chart-1)]"
                style={{ height: barHeight }}
              />
            </div>
            {next ? (
              <div className="flex w-[46px] flex-col items-center justify-end gap-1.5">
                <Delta
                  tone={
                    drop < 0 ? 'positive' : drop === 0 ? 'neutral' : 'negative'
                  }
                  value={formatDrop(drop)}
                />
                <svg
                  aria-hidden="true"
                  width="46"
                  height={connectorHeight}
                  viewBox={`0 0 46 ${String(connectorHeight)}`}
                  className="block fill-[var(--color-bg-selected)]"
                >
                  <polygon
                    points={`0,${String(connectorHeight - barHeight)} 46,${String(connectorHeight - nextHeight)} 46,${String(connectorHeight)} 0,${String(connectorHeight)}`}
                  />
                </svg>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export { FunnelStages, type FunnelStage };
