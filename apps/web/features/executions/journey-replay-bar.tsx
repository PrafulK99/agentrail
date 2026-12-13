import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import { journeyCopy as copy } from './copy';
import type { JourneyReport } from './journey-report';
import { clock } from './journey-view';
import { REPLAY_SPEEDS, type useReplay } from './use-replay';

const { replayBar: words } = copy;

/** Replay or pause, a step back or on, the speed, and where the playhead is. */
export function JourneyReplayBar({
  report,
  replay,
}: {
  report: JourneyReport;
  replay: ReturnType<typeof useReplay>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        disabled={report.order.length === 0}
        onClick={replay.playing ? replay.pause : replay.play}
      >
        {replay.playing ? (
          <Pause aria-hidden="true" />
        ) : (
          <Play aria-hidden="true" />
        )}
        {replay.playing ? copy.pause : copy.replay}
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="outline"
        aria-label={words.previous}
        disabled={replay.index === 0}
        onClick={() => replay.step(-1)}
      >
        <ChevronLeft aria-hidden="true" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="outline"
        aria-label={words.next}
        disabled={replay.index >= report.order.length - 1}
        onClick={() => replay.step(1)}
      >
        <ChevronRight aria-hidden="true" />
      </Button>
      <SegmentedControl
        aria-label={words.speed}
        value={String(replay.speed)}
        onValueChange={(value) => {
          const speed = REPLAY_SPEEDS.find((one) => String(one) === value);
          if (speed !== undefined) replay.setSpeed(speed);
        }}
      >
        {REPLAY_SPEEDS.map((speed) => (
          <SegmentedControlItem key={speed} value={String(speed)}>
            {words.speedOf(speed)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <span className="font-mono text-xs text-muted-foreground tabular-nums">
        {words.position(
          Math.min(replay.index + 1, report.order.length),
          report.order.length,
          clock(replay.playhead),
          clock(report.seconds),
        )}
      </span>
    </div>
  );
}
