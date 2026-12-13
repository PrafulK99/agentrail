import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REPLAY_SPEED,
  INITIAL_REPLAY,
  replayReducer,
} from './replay-state';

// A journey that took 4 minutes 16 seconds, as the replay clock reads it.
const DURATION = 256_000;

describe('replay in recorded time', () => {
  // Fails if someone brings back a fixed-length playback (the old one squeezed
  // every journey into 7 seconds) or drops the speed from the clock: a second
  // of playing must move the journey on by the chosen speed, no more.
  it('plays the journey back at the chosen speed of its own clock', () => {
    expect(DEFAULT_REPLAY_SPEED).toBe(4);
    let state = replayReducer(INITIAL_REPLAY, {
      type: 'play',
      duration: DURATION,
      now: 1_000,
    });
    expect(state).toMatchObject({ position: 0, playing: true, speed: 4 });
    state = replayReducer(state, {
      type: 'tick',
      duration: DURATION,
      now: 8_000,
    });
    expect(state.position).toBe(28_000);
    state = replayReducer(state, { type: 'speed', speed: 16, now: 8_000 });
    state = replayReducer(state, {
      type: 'tick',
      duration: DURATION,
      now: 9_000,
    });
    expect(state.position).toBe(44_000);
    state = replayReducer(state, { type: 'speed', speed: 1, now: 9_000 });
    state = replayReducer(state, {
      type: 'tick',
      duration: DURATION,
      now: 10_000,
    });
    expect(state.position).toBe(45_000);
  });

  // Fails if reaching the end leaves the playhead parked over the trace, or
  // seeking leaves the replay running.
  it('shows the whole journey at the end and pauses on a seek', () => {
    const playing = replayReducer(INITIAL_REPLAY, {
      type: 'play',
      duration: DURATION,
      now: 0,
    });
    expect(
      replayReducer(playing, { type: 'tick', duration: DURATION, now: 64_000 }),
    ).toMatchObject({ position: null, playing: false });
    expect(
      replayReducer(playing, {
        type: 'seek',
        position: 97_000,
        duration: DURATION,
      }),
    ).toMatchObject({ position: 97_000, playing: false });
    expect(
      replayReducer(playing, {
        type: 'seek',
        position: DURATION * 2,
        duration: DURATION,
      }).position,
    ).toBe(DURATION);
  });

  // Fails if Play after a seek starts again from the beginning instead of
  // where the reader left it, or Play at the end does not start over.
  it('plays on from a sought position and starts over from the end', () => {
    const sought = replayReducer(INITIAL_REPLAY, {
      type: 'seek',
      position: 30_000,
      duration: DURATION,
    });
    expect(
      replayReducer(sought, { type: 'play', duration: DURATION, now: 5 }),
    ).toMatchObject({ position: 30_000, from: 30_000, playing: true });
    const ended = replayReducer(INITIAL_REPLAY, {
      type: 'seek',
      position: DURATION,
      duration: DURATION,
    });
    expect(
      replayReducer(ended, { type: 'play', duration: DURATION, now: 5 }),
    ).toMatchObject({ position: 0, playing: true });
    expect(
      replayReducer(INITIAL_REPLAY, { type: 'play', duration: 0, now: 5 }),
    ).toMatchObject({ position: null, playing: false });
  });
});
