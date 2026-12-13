'use client';

import { Slider as SliderPrimitive } from 'radix-ui';

import { cn } from '../lib/utils';

interface RangeSliderStop<Value extends string> {
  value: Value;
  label: string;
}

// The thumb is 16px; Radix keeps it inside the track, so its centre sits half
// a thumb in at the first stop and half a thumb back at the last. Ticks and
// labels sit on the same centres.
const THUMB = 16;

function stopCentre(index: number, last: number) {
  const percent = last === 0 ? 0 : (index / last) * 100;
  const offset = THUMB / 2 - (THUMB * percent) / 100;
  return `calc(${String(percent)}% + ${String(offset)}px)`;
}

/**
 * A stepped range: a few named stops, such as 7 days, 4 weeks and 3 months.
 * Drag or use the arrow keys on the thumb, or press a stop's label.
 */
function RangeSlider<Value extends string>({
  stops,
  value,
  onValueChange,
  label,
  disabled = false,
  className,
}: {
  stops: readonly RangeSliderStop<Value>[];
  value: Value;
  onValueChange: (value: Value) => void;
  /** The slider's accessible name, such as "Range". */
  label: string;
  disabled?: boolean;
  className?: string | undefined;
}) {
  const last = stops.length - 1;
  const selected = stops.findIndex((stop) => stop.value === value);
  const choose = (index: number) => {
    const stop = stops[index];
    if (stop && stop.value !== value) onValueChange(stop.value);
  };

  return (
    <div
      data-slot="range-slider"
      data-disabled={disabled || undefined}
      className={cn(
        'relative w-full pt-2 pb-[26px] data-disabled:opacity-50',
        className,
      )}
    >
      <SliderPrimitive.Root
        min={0}
        max={last}
        step={1}
        value={[selected]}
        onValueChange={([index]) => {
          if (index !== undefined) choose(index);
        }}
        disabled={disabled}
        className="relative flex h-4 w-full touch-none items-center select-none"
      >
        <SliderPrimitive.Track className="relative h-1 grow rounded-[2px] bg-[var(--color-bg-selected)]">
          <SliderPrimitive.Range className="absolute h-full rounded-[2px] bg-[var(--color-tab-indicator)]" />
        </SliderPrimitive.Track>
        {stops.map((stop, index) => (
          <span
            key={stop.value}
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px]',
              index <= selected
                ? 'bg-[var(--color-tab-indicator)]'
                : 'bg-[var(--color-border-strong)]',
            )}
            style={{ left: stopCentre(index, last) }}
          />
        ))}
        <SliderPrimitive.Thumb
          aria-label={label}
          aria-valuetext={stops[selected]?.label}
          className="block size-4 cursor-grab rounded-md border-2 border-[var(--color-tab-indicator)] bg-[var(--color-bg-canvas)] outline-none hover:shadow-[0_0_0_4px_color-mix(in_srgb,var(--color-focus-ring)_14%,transparent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] active:cursor-grabbing data-disabled:cursor-not-allowed"
        />
      </SliderPrimitive.Root>
      {stops.map((stop, index) => (
        <button
          key={stop.value}
          type="button"
          tabIndex={-1}
          disabled={disabled}
          aria-pressed={index === selected}
          onClick={() => choose(index)}
          className={cn(
            'absolute top-[26px] text-xs leading-4 whitespace-nowrap text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)] disabled:pointer-events-none',
            index === 0
              ? 'translate-x-[-8px]'
              : index === last
                ? 'translate-x-[calc(-100%+8px)]'
                : '-translate-x-1/2',
            index === selected &&
              'font-medium text-[var(--color-text-primary)]',
          )}
          style={{ left: stopCentre(index, last) }}
        >
          {stop.label}
        </button>
      ))}
    </div>
  );
}

export { RangeSlider, type RangeSliderStop };
