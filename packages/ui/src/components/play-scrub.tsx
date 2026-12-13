'use client';

import type { KeyboardEvent, PointerEvent } from 'react';
import { Pause, Play } from 'lucide-react';

import { cn } from '../lib/utils';
import { Button } from './button';
import { SegmentedControl, SegmentedControlItem } from './segmented-control';

const playScrubCopy = {
  play: 'Play',
  pause: 'Pause',
  position: 'Playback position',
  speed: 'Playback speed',
} as const;

const KEY_STEP_SECONDS = 5;

interface PlayScrubMarker {
  at: number;
  label: string;
}

interface PlayScrubRegion {
  from: number;
  to: number;
}

/**
 * A replay's controls: play and pause, a scrubber with error markers and
 * regions, the clock, and the speed. Times are in seconds. The scrubber is a
 * slider: drag or click the track, or use ← → (5 seconds), Home and End.
 */
function PlayScrub({
  playing,
  onPlayingChange,
  position,
  duration,
  onSeek,
  speed,
  speeds,
  onSpeedChange,
  formatTime,
  markers = [],
  regions = [],
  disabled = false,
  playLabel = playScrubCopy.play,
  pauseLabel = playScrubCopy.pause,
  positionLabel = playScrubCopy.position,
  speedLabel = playScrubCopy.speed,
  className,
}: {
  playing: boolean;
  onPlayingChange: (playing: boolean) => void;
  position: number;
  duration: number;
  onSeek: (seconds: number) => void;
  speed: number;
  /** Such as 1, 4 and 16, shown as 1×, 4× and 16×. */
  speeds: readonly number[];
  onSpeedChange: (speed: number) => void;
  formatTime: (seconds: number) => string;
  markers?: readonly PlayScrubMarker[];
  regions?: readonly PlayScrubRegion[];
  disabled?: boolean;
  playLabel?: string;
  pauseLabel?: string;
  positionLabel?: string;
  speedLabel?: string;
  className?: string | undefined;
}) {
  const percent = (seconds: number) =>
    duration > 0
      ? (Math.min(duration, Math.max(0, seconds)) / duration) * 100
      : 0;
  const seek = (seconds: number) =>
    onSeek(Math.min(duration, Math.max(0, seconds)));

  const seekFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0) return;
    seek(((event.clientX - box.left) / box.width) * duration);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, number> = {
      ArrowLeft: position - KEY_STEP_SECONDS,
      ArrowDown: position - KEY_STEP_SECONDS,
      ArrowRight: position + KEY_STEP_SECONDS,
      ArrowUp: position + KEY_STEP_SECONDS,
      Home: 0,
      End: duration,
    };
    const next = keys[event.key];
    if (next === undefined) return;
    event.preventDefault();
    seek(next);
  };

  return (
    <div
      data-slot="play-scrub"
      data-disabled={disabled || undefined}
      className={cn(
        'flex w-full items-center gap-3 data-disabled:opacity-50',
        className,
      )}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={playing ? pauseLabel : playLabel}
        aria-pressed={playing}
        disabled={disabled}
        onClick={() => onPlayingChange(!playing)}
      >
        {playing ? <Pause /> : <Play />}
      </Button>
      <div
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={positionLabel}
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={position}
        aria-valuetext={`${formatTime(position)} / ${formatTime(duration)}`}
        aria-disabled={disabled || undefined}
        className={cn(
          'group/scrub relative flex h-[18px] min-w-0 flex-1 cursor-pointer touch-none items-center rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]',
          disabled && 'pointer-events-none',
        )}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          seekFromPointer(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            seekFromPointer(event);
          }
        }}
        onKeyDown={onKeyDown}
      >
        <span className="absolute inset-x-0 h-1 rounded-[2px] bg-[var(--color-border-control)] group-hover/scrub:h-1.5" />
        {regions.map((region) => (
          <span
            key={`${String(region.from)}-${String(region.to)}`}
            className="absolute h-1 rounded-[2px] bg-[var(--tone-error-line)] group-hover/scrub:h-1.5"
            style={{
              left: `${String(percent(region.from))}%`,
              width: `${String(percent(region.to) - percent(region.from))}%`,
            }}
          />
        ))}
        <span
          className="absolute left-0 h-1 rounded-[2px] bg-[var(--color-tab-indicator)] group-hover/scrub:h-1.5"
          style={{ width: `${String(percent(position))}%` }}
        />
        {markers.map((marker) => (
          <span
            key={`${String(marker.at)}-${marker.label}`}
            title={marker.label}
            className="absolute -ml-1 size-2 rounded-[2px] bg-[var(--color-bg-danger-solid)] shadow-[0_0_0_2px_var(--color-bg-canvas)]"
            style={{ left: `${String(percent(marker.at))}%` }}
          />
        ))}
        <span
          aria-hidden="true"
          className="absolute -ml-1.5 size-3 rounded-md bg-[var(--color-tab-indicator)] shadow-[0_0_0_2px_var(--color-bg-canvas)]"
          style={{ left: `${String(percent(position))}%` }}
        />
      </div>
      <span className="shrink-0 font-numeric text-[12.5px] leading-[15px] font-medium whitespace-nowrap text-[var(--color-text-primary)]">
        {formatTime(position)}
        <span className="text-[var(--color-text-tertiary)]">
          {' / '}
          {formatTime(duration)}
        </span>
      </span>
      <SegmentedControl
        aria-label={speedLabel}
        value={String(speed)}
        onValueChange={(next) => onSpeedChange(Number(next))}
        disabled={disabled}
        className="shrink-0 flex-nowrap"
      >
        {speeds.map((option) => (
          <SegmentedControlItem key={option} value={String(option)}>
            {option}×
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}

export { PlayScrub, type PlayScrubMarker, type PlayScrubRegion };
