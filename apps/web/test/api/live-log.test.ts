import type {
  SimulationLiveLogResponse,
  SimulationRenderedRow,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';
import { liveRowsOf, readLiveLog } from '../../api/simulations/live-log';

function row(seq: number): SimulationRenderedRow {
  return {
    seq,
    at: '2026-10-07T08:00:00.000Z',
    kind: 'msg',
    content: [{ type: 'message', text: `line ${String(seq)}` }],
  };
}

// The live route as the API answers it: the attempt's rows from `fromSeq` on,
// a page at a time.
function liveRoute(attempt: number, total: number, limit = 2) {
  const asked: number[] = [];
  const read = (fromSeq: number): Promise<SimulationLiveLogResponse> => {
    asked.push(fromSeq);
    const rows = Array.from({ length: total }, (_, seq) => row(seq)).filter(
      (one) => one.seq >= fromSeq,
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return Promise.resolve({
      status: 'running',
      attempt,
      rows: page,
      nextSeq: rows.length > limit && last ? last.seq + 1 : null,
    });
  };
  return { read, asked };
}

describe('reading a running run’s log', () => {
  it('pages through every row there is so far', async () => {
    const route = liveRoute(1, 5);
    const log = await readLiveLog(undefined, route.read);
    expect(log.rows.map((one) => one.seq)).toEqual([0, 1, 2, 3, 4]);
    expect(route.asked).toEqual([0, 2, 4]);
  });

  it('asks again only from the last row shown, so no row is repeated', async () => {
    const first = await readLiveLog(undefined, liveRoute(1, 3, 10).read);
    const route = liveRoute(1, 6, 10);
    const log = await readLiveLog(first, route.read);
    expect(route.asked).toEqual([3]);
    expect(log.rows.map((one) => one.seq)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('starts a retry’s log from its first row, without the earlier attempt’s', async () => {
    const first = await readLiveLog(undefined, liveRoute(1, 4, 10).read);
    const route = liveRoute(2, 2, 10);
    const log = await readLiveLog(first, route.read);
    expect(route.asked).toEqual([4, 0]);
    expect(log).toMatchObject({ attempt: 2 });
    expect(log.rows.map((one) => one.seq)).toEqual([0, 1]);
  });
});

describe('the live rows shown under an attempt', () => {
  it('are none of the attempt before, until the log is read again', async () => {
    const log = await readLiveLog(undefined, liveRoute(1, 3, 10).read);
    expect(liveRowsOf(log, 2)).toEqual([]);
    expect(liveRowsOf(log, 1).map((one) => one.seq)).toEqual([0, 1, 2]);
  });
});
