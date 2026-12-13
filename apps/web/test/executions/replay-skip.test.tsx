// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { journeyReport } from '../../features/executions/journey-report';
import type { ReplayActivity } from '../../features/executions/player-model';
import { useReplay } from '../../features/executions/use-replay';
import { journey } from './journey-fixture';
import { prepareDom, render } from '../support/render';

// The replay's frame loop with Skip idle on, driven one animation frame at a
// time: steps at 0, 2 and 20 seconds, so 2 to 20 is idle.
const [first] = journey.stages[0]?.entries[0]?.steps ?? [];
if (first === undefined) throw new Error('the fixture has no first step');
const report = journeyReport({
  ...journey,
  seconds: 20,
  stages: [
    {
      stage: 'understand',
      state: 'reached',
      seconds: 20,
      entries: [
        {
          after: null,
          startSeconds: 0,
          seconds: 20,
          steps: [0, 2, 20].map((startSeconds, index) => ({
            ...first,
            seq: index + 1,
            lastSeq: index + 1,
            startSeconds,
          })),
        },
      ],
    },
  ],
});

type Replay = ReturnType<typeof useReplay>;
let replay: Replay;
function Probe({
  activity,
  onRender,
}: {
  activity: ReplayActivity;
  onRender: (replay: Replay) => void;
}) {
  onRender(useReplay(report, activity));
  return null;
}

let frames: FrameRequestCallback[] = [];
async function frame(now: number) {
  const due = frames;
  frames = [];
  await act(async () => {
    for (const callback of due) callback(now);
    await Promise.resolve();
  });
}
async function drive(change: (replay: Replay) => void) {
  await act(async () => {
    change(replay);
    await Promise.resolve();
  });
}

let unmount: () => void = () => undefined;
beforeEach(() => {
  prepareDom();
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});
afterEach(() => unmount());

// Plays from 0 with Skip idle on.
async function playWithSkipIdle(activity: ReplayActivity) {
  ({ unmount } = await render(
    <Probe
      activity={activity}
      onRender={(now) => {
        replay = now;
      }}
    />,
  ));
  await drive((now) => now.setSkipIdle(true));
  await drive((now) => now.play());
  await frame(0);
}

// One second of real time at 4× is 4 s of the run, inside the idle stretch.
async function playIntoTheGap(activity: ReplayActivity) {
  await playWithSkipIdle(activity);
  await frame(1000);
}

// Fails if someone stops the frame loop skipping, or moves the playhead
// without saying how far it jumped.
it('jumps over the idle stretch while playing and says how far', async () => {
  await playIntoTheGap({ moments: [0, 2, 20], clicks: [] });
  expect(replay.playhead).toBe(19.5);
  expect(replay.skipped?.seconds).toBe(15.5);
});

// Fails if someone lets a skip land past the recording's end.
it('never moves the playhead past the end', async () => {
  // A moment logged after the end leaves a gap that runs past it.
  await playIntoTheGap({ moments: [0, 2, 40], clicks: [] });
  expect(replay.playhead).toBe(20);
  expect(replay.playing).toBe(false);
});

// Fails if someone leaves the notice up after the person moves the replay.
it('clears the notice on a seek, which lands inside the gap', async () => {
  await playIntoTheGap({ moments: [0, 2, 20], clicks: [] });
  expect(replay.skipped).not.toBeNull();
  await drive((now) => now.seek(10));
  expect(replay.skipped).toBeNull();
  expect(replay.playhead).toBe(10);
});

// Fails if someone lets Skip idle jump while a click's ripple is running.
it('plays a click’s ripple out before skipping the idle after it', async () => {
  // A click at 5 (the cursor sets off at 4), then nothing until 20.
  await playWithSkipIdle({ moments: [0, 2, 4, 5, 20], clicks: [5] });
  await frame(1254);
  // Just past the click: its ripple runs for a second, 4 s of the run at 4×.
  expect(replay.playhead).toBeCloseTo(5.016);
  await frame(2000);
  expect(replay.playhead).toBe(8);
  expect(replay.skipped).toBeNull();
  // The ripple is over: on to just before 20.
  await frame(2300);
  expect(replay.playhead).toBe(19.5);
});

// Fails if someone makes Skip idle wait for a ripple reduced motion never draws.
it('does not wait for a ripple under reduced motion', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: true,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  }));
  await playWithSkipIdle({ moments: [0, 2, 4, 5, 20], clicks: [5] });
  await frame(1254);
  // Just past the click, straight on to just before 20.
  expect(replay.skipped?.seconds).toBeCloseTo(14.484);
});
