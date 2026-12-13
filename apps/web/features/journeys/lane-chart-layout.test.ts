import { describe, expect, it } from 'vitest';
import {
  BADGE_CLEAR,
  LABEL_CLEAR,
  burstsOf,
  readableSpan,
  type BurstPoint,
} from '@agentrail/ui/lib/lane-chart-layout';

function point(
  id: string,
  laneId: string,
  badge: string,
  x: number,
): BurstPoint {
  return {
    id,
    laneId,
    badge,
    x,
    start: x,
    end: x,
    flagged: false,
    returning: false,
  };
}

describe('lane chart runs', () => {
  // Fails if a run of visits whose badges land on top of each other is drawn
  // as one badge each.
  it('collapses visits closer than a badge into one run', () => {
    const [burst] = burstsOf([
      point('a', 'app', '9', 100),
      point('b', 'api', '10', 108),
      point('c', 'app', '11', 116),
      point('d', 'edge', '12', 200),
    ]);
    expect(burst).toMatchObject({
      segmentIds: ['a', 'b', 'c'],
      hops: 3,
      from: '9',
      to: '11',
      lanes: [
        { laneId: 'app', label: '9\u201311' },
        { laneId: 'api', label: '10' },
      ],
    });
    expect(burstsOf([point('d', 'edge', '12', 200)])).toEqual([]);
  });

  // Fails if two runs whose labels would cover each other stay two brackets,
  // or if a visit between them keeps its own badge under the bracket.
  it('joins runs whose labels would cover each other', () => {
    const second = 108 + LABEL_CLEAR - 10;
    const [burst] = burstsOf([
      point('a', 'app', '1', 100),
      point('b', 'api', '2', 108),
      point('mid', 'edge', '3', 108 + BADGE_CLEAR + 8),
      point('c', 'app', '4', second),
      point('d', 'api', '5', second + 8),
    ]);
    expect(burst).toMatchObject({
      segmentIds: ['a', 'b', 'mid', 'c', 'd'],
      hops: 5,
      from: '1',
      to: '5',
    });
  });

  // Fails if a gap wide enough for both labels is collapsed into one run.
  it('keeps runs that have room for both labels', () => {
    const second = 108 + LABEL_CLEAR + 16;
    const bursts = burstsOf([
      point('a', 'app', '1', 100),
      point('b', 'api', '2', 108),
      point('c', 'app', '3', second),
      point('d', 'api', '4', second + 8),
    ]);
    expect(bursts.map((burst) => burst.segmentIds)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  // Fails if joining two runs drops a visit that landed earlier on the axis
  // than the visit recorded before it.
  it('keeps a visit that landed earlier than the one before it', () => {
    const [burst] = burstsOf([
      point('a', 'app', '6', 200),
      point('b', 'web', '7', 190),
      point('c', 'api', '8', 210),
      point('d', 'api', '9', 218),
    ]);
    expect(burst?.segmentIds).toEqual(['a', 'b', 'c', 'd']);
  });

  // Fails if a visit that has room for its badge is swallowed by the run
  // beside it.
  it('leaves a visit that clears the badge beside it', () => {
    expect(
      burstsOf([
        point('a', 'app', '1', 0),
        point('b', 'api', '2', BADGE_CLEAR + 4),
      ]),
    ).toEqual([]);
  });

  // Fails if opening a dense run frames the whole run, so the badges land on
  // each other again.
  it('opens a dense run only as wide as its badges can stand', () => {
    const starts = Array.from({ length: 40 }, (_, index) => index * 10);
    const track = 180;
    const window = readableSpan(starts, track, { start: 0, end: 10_000 });
    const run = (starts.at(-1) ?? 0) - (starts[0] ?? 0);
    expect(window.end - window.start).toBeLessThan(run);
    const scale = track / (window.end - window.start);
    expect(10 * scale).toBeGreaterThanOrEqual(BADGE_CLEAR);
  });

  // Fails if one pair recorded at the same instant shrinks the opened stretch
  // to that instant, hiding the rest of the run.
  it('opens a run around its usual spacing when one pair is simultaneous', () => {
    const starts = [
      0,
      1,
      ...Array.from({ length: 30 }, (_, index) => (index + 1) * 1000),
    ];
    const window = readableSpan(starts, 260, { start: 0, end: 100_000 });
    expect(window.end - window.start).toBeGreaterThan(5_000);
    expect(window.start).toBe(0);
  });

  // Fails if opening a run that already has room zooms in past it.
  it('opens a run that already fits as the whole run', () => {
    expect(readableSpan([0, 100, 200], 180, { start: 0, end: 10_000 })).toEqual(
      { start: 0, end: 200 },
    );
  });
});
