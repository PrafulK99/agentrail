'use client';

import { useEffect, useReducer, useSyncExternalStore } from 'react';
import {
  INITIAL_REPLAY,
  replayReducer,
  type ReplaySpeed,
} from './replay-state';

const MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const TICK_MS = 100;
function subscribeMotion(change: () => void) {
  const query = window.matchMedia(MOTION_QUERY);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}
function motionPreference() {
  return window.matchMedia(MOTION_QUERY).matches;
}
function serverMotionPreference() {
  return false;
}

// `duration` is the journey's recorded length in milliseconds. The parent
// keys this inspection session by representation and workspace, so a new
// accepted dataset tears down this timer before replay restarts.
export function useJourneyReplay(duration: number) {
  const [state, dispatch] = useReducer(replayReducer, INITIAL_REPLAY);
  const reducedMotion = useSyncExternalStore(
    subscribeMotion,
    motionPreference,
    serverMotionPreference,
  );
  useEffect(() => {
    if (!state.playing) return;
    const timer = window.setInterval(
      () => dispatch({ type: 'tick', duration, now: performance.now() }),
      TICK_MS,
    );
    function visibility() {
      if (document.hidden) dispatch({ type: 'pause' });
    }
    function motion(event: MediaQueryListEvent) {
      if (event.matches) dispatch({ type: 'pause' });
    }
    const preference = window.matchMedia(MOTION_QUERY);
    document.addEventListener('visibilitychange', visibility);
    preference.addEventListener('change', motion);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      preference.removeEventListener('change', motion);
    };
  }, [state.playing, duration]);
  return {
    duration,
    position: state.position,
    playing: state.playing,
    speed: state.speed,
    reducedMotion,
    play: () => {
      if (!reducedMotion && !document.hidden)
        dispatch({ type: 'play', duration, now: performance.now() });
    },
    pause: () => dispatch({ type: 'pause' }),
    seek: (position: number) => dispatch({ type: 'seek', position, duration }),
    setSpeed: (speed: ReplaySpeed) =>
      dispatch({ type: 'speed', speed, now: performance.now() }),
  };
}
