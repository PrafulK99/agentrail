// The replay plays the journey back in its own recorded time: `position` is
// milliseconds since the journey's first step, null while the whole journey
// shows. A chosen speed runs that clock faster.
export const REPLAY_SPEEDS = [1, 4, 16] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];
export const DEFAULT_REPLAY_SPEED: ReplaySpeed = 4;

export type ReplayState = {
  position: number | null;
  playing: boolean;
  speed: ReplaySpeed;
  /** Where the current play started, and when, by `performance.now()`. */
  from: number;
  startedAt: number;
};

export const INITIAL_REPLAY: ReplayState = {
  position: null,
  playing: false,
  speed: DEFAULT_REPLAY_SPEED,
  from: 0,
  startedAt: 0,
};

type ReplayAction =
  | { type: 'play'; duration: number; now: number }
  | { type: 'pause' }
  | { type: 'seek'; position: number; duration: number }
  | { type: 'speed'; speed: ReplaySpeed; now: number }
  | { type: 'tick'; duration: number; now: number };

export function replayReducer(
  state: ReplayState,
  action: ReplayAction,
): ReplayState {
  switch (action.type) {
    case 'pause':
      return { ...state, playing: false };
    case 'seek':
      return {
        ...state,
        position: Math.max(0, Math.min(action.duration, action.position)),
        playing: false,
      };
    // A new speed carries on from where the replay is now.
    case 'speed':
      return {
        ...state,
        speed: action.speed,
        from: state.position ?? 0,
        startedAt: action.now,
      };
    case 'play': {
      if (action.duration <= 0) return { ...state, position: null };
      const from =
        state.position === null || state.position >= action.duration
          ? 0
          : state.position;
      return {
        ...state,
        position: from,
        from,
        startedAt: action.now,
        playing: true,
      };
    }
    case 'tick': {
      if (!state.playing) return state;
      const position =
        state.from + Math.max(0, action.now - state.startedAt) * state.speed;
      // At the end the whole journey shows again.
      if (position >= action.duration)
        return { ...state, position: null, playing: false };
      return { ...state, position };
    }
  }
}
