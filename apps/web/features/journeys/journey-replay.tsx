import { PlayScrub } from '@agentrail/ui/components/play-scrub';
import { offsetClock } from './format';
import { REPLAY_SPEEDS } from './replay-state';
import type { useJourneyReplay } from './use-journey-replay';

// The Trace's replay bar: play and pause, the speed, a scrubber and the
// journey's own clock. Failed steps mark the scrubber.
export function JourneyReplay({
  replay,
  failures,
}: {
  replay: ReturnType<typeof useJourneyReplay>;
  failures: readonly { at: number; label: string }[];
}) {
  return (
    <PlayScrub
      playing={replay.playing}
      onPlayingChange={(playing) => {
        if (playing) replay.play();
        else replay.pause();
      }}
      position={(replay.position ?? replay.duration) / 1000}
      duration={replay.duration / 1000}
      onSeek={(seconds) => replay.seek(seconds * 1000)}
      speed={replay.speed}
      speeds={REPLAY_SPEEDS}
      onSpeedChange={(speed) => {
        const chosen = REPLAY_SPEEDS.find((option) => option === speed);
        if (chosen !== undefined) replay.setSpeed(chosen);
      }}
      formatTime={(seconds) => offsetClock(seconds * 1000)}
      markers={failures.map((failure) => ({
        at: failure.at / 1000,
        label: failure.label,
      }))}
      disabled={replay.reducedMotion || replay.duration <= 0}
    />
  );
}
