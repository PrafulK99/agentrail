'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { stepAt, type JourneyReport } from './journey-report';
import { stepKey } from './journey-view';
import { RIPPLE_SECONDS } from './journey-browser';
import { idleSkip, type ReplayActivity } from './player-model';
import { useReducedMotion } from './use-reduced-motion';

export const REPLAY_SPEEDS = [1, 4, 16] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

/** How long "Skipped 12s idle" stays on the stage after a jump. */
const SKIPPED_NOTICE_MS = 1500;

/**
 * The journey's replay on the run's own clock. One value, the playhead in
 * seconds
 * of the run, is the only state: the selected step is the last one started
 * at or before it, so a replay, a click and a key can never disagree.
 *
 * Playing advances the playhead by real time × speed on each animation
 * frame. With reduced motion turned on, the playhead jumps from one step's
 * start to the next instead of sliding between them. Every other move —
 * a step chosen, previous or next, an arrow key, a click on a lane — pauses.
 *
 * With Skip idle on, playing jumps over each stretch of `activity` (the
 * moments something happened) with nothing in it, and `skipped` says how
 * far for a moment. Only playing skips: a seek or a step lands anywhere,
 * and clears the notice, as playing again does.
 */
export function useReplay(
  report: JourneyReport,
  // Memoised by the caller: a new array restarts the frame loop.
  activity: ReplayActivity,
) {
  const start = report.order[0]?.step.startSeconds ?? 0;
  const [playhead, setPlayhead] = useState(start);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<ReplaySpeed>(4);
  const [skipIdle, setSkipIdle] = useState(false);
  // The last jump Skip idle made; `at` tells two jumps of one length apart.
  const [skipped, setSkipped] = useState<{
    seconds: number;
    at: number;
  } | null>(null);
  // The step chosen among several that started at the same moment, which
  // the playhead alone cannot tell apart; kept by its key, so a refreshed
  // journey that gained a step still finds the same one.
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const chosenPlace = report.order.findIndex(
    ({ step }) => stepKey(step) === chosen,
  );
  // Where the clock is, for the frame loop to go on from without restarting
  // on every frame; under reduced motion it runs ahead of the shown playhead.
  const clock = useRef(start);
  const reduced = useReducedMotion();
  const index = stepAt(
    report,
    playhead,
    chosenPlace === -1 ? undefined : chosenPlace,
  );

  const move = useCallback((seconds: number) => {
    clock.current = seconds;
    setPlayhead(seconds);
  }, []);

  useEffect(() => {
    if (!playing) return;
    let last: number | undefined;
    let frame = requestAnimationFrame(function tick(now) {
      if (last !== undefined) {
        clock.current = Math.min(
          report.seconds,
          clock.current + ((now - last) / 1000) * speed,
        );
        const to = skipIdle
          ? idleSkip(
              activity,
              clock.current,
              report.seconds,
              // Reduced motion draws no ripple, so there is none to wait out.
              reduced ? 0 : RIPPLE_SECONDS * speed,
            )
          : null;
        if (to !== null) {
          setSkipped({ seconds: to - clock.current, at: now });
          clock.current = to;
        }
      }
      last = now;
      setPlayhead(
        reduced
          ? (report.order[stepAt(report, clock.current)]?.step.startSeconds ??
              clock.current)
          : clock.current,
      );
      if (clock.current >= report.seconds) {
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, report, skipIdle, activity, reduced]);

  useEffect(() => {
    if (skipped === null) return;
    const timer = window.setTimeout(() => setSkipped(null), SKIPPED_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [skipped]);

  const select = useCallback(
    (step: number) => {
      const placed = report.order[step];
      if (placed === undefined) return;
      setPlaying(false);
      setSkipped(null);
      setChosen(stepKey(placed.step));
      move(placed.step.startSeconds);
    },
    [report, move],
  );

  const step = useCallback(
    (delta: -1 | 1) => select(index + delta),
    [select, index],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey) return;
      if (event.altKey || typing(event.target)) return;
      if (event.key === 'ArrowLeft') step(-1);
      if (event.key === 'ArrowRight') step(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step]);

  // Stable, as `select` is, so a memoised box or row can be handed it.
  const play = useCallback(() => {
    // A replay that reached the end starts again from the first step.
    if (clock.current >= report.seconds) move(start);
    setSkipped(null);
    setChosen(undefined);
    setPlaying(true);
  }, [report.seconds, move, start]);

  return {
    playhead,
    index,
    playing,
    speed,
    setSpeed,
    skipIdle,
    setSkipIdle,
    skipped,
    select,
    step,
    play,
    pause: () => setPlaying(false),
    seek: (seconds: number) => {
      setPlaying(false);
      setSkipped(null);
      setChosen(undefined);
      move(Math.min(Math.max(seconds, 0), report.seconds));
    },
  };
}

// A key typed into a field is the field's, not the replay's.
function typing(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT')
  );
}
