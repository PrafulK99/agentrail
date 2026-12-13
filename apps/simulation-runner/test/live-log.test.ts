import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';

import { eventEnvelopeStream } from '../src/record/event-stream.js';
import { openLiveLog } from '../src/record/live-log.js';
import { memoryLiveStore } from './support/memory-live-store.js';

/**
 * A running agent's log, kept readable while it works: one file per minute of
 * output, written again as a new file each time, named by the lines it holds.
 * A reader takes the newest file of each minute, so those files together must
 * be the record's lines exactly -- none lost, none repeated, each numbered as
 * the record numbers it.
 */
describe("a running agent's log", () => {
  function harness() {
    const store = memoryLiveStore();
    const problems: unknown[] = [];
    let clock = 0;
    const live = openLiveLog({
      store,
      prefix: 'live/run/attempt/',
      // Written only when the test says so.
      intervalMs: 3_600_000,
      minuteMs: 60_000,
      now: () => clock,
      onProblem: (error) => problems.push(error),
    });
    // The real envelope in front, as in a run: its numbering is the record's.
    const envelope = eventEnvelopeStream(() => new Date(0));
    const recorded: string[] = [];
    envelope.pipe(live.tap).pipe(
      new Writable({
        write(chunk: Buffer, _encoding, done) {
          recorded.push(chunk.toString());
          done();
        },
      }),
    );
    return {
      store,
      problems,
      live,
      recorded: () => recorded.join(''),
      at: (ms: number) => {
        clock = ms;
      },
      print: async (...events: string[]) => {
        for (const event of events) envelope.write(`{"said":"${event}"}\n`);
        await new Promise((resolve) => setImmediate(resolve));
      },
    };
  }

  /** The newest file of each minute, as a reader picks them. */
  function newestPerMinute(files: Map<string, string>): Map<string, string> {
    const newest = new Map<number, [string, number]>();
    for (const key of files.keys()) {
      const match = /(\d+)-(\d+)\.jsonl$/.exec(key);
      if (!match) throw new Error(`a live file named ${key}`);
      const [first, last] = [Number(match[1]), Number(match[2])];
      const seen = newest.get(first);
      if (seen === undefined || seen[1] < last) newest.set(first, [key, last]);
    }
    return new Map(
      [...newest.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, [key]]) => [key, files.get(key) ?? '']),
    );
  }

  it('keeps every line once, in order, one file per minute named by its lines', async () => {
    const run = harness();

    await run.print('a', 'b');
    await run.live.flush();
    run.at(30_000);
    await run.print('c');
    await run.live.flush();
    // The minute is over; its newest file already holds every line.
    run.at(61_000);
    await run.live.flush();
    await run.print('d');
    await run.live.finish();

    expect([...run.store.files.keys()]).toEqual([
      'live/run/attempt/000000001-000000002.jsonl',
      'live/run/attempt/000000001-000000003.jsonl',
      'live/run/attempt/000000004-000000004.jsonl',
    ]);
    expect(run.live.written()).toEqual([...run.store.files.keys()]);

    const newest = newestPerMinute(run.store.files);
    expect([...newest.values()].join('')).toBe(run.recorded());
    for (const [key, text] of newest) {
      const seqs = text
        .trim()
        .split('\n')
        .map((line) => (JSON.parse(line) as { seq: number }).seq);
      expect(key).toContain(
        `${String(seqs[0]).padStart(9, '0')}-${String(seqs.at(-1)).padStart(9, '0')}`,
      );
    }
    expect(run.problems).toEqual([]);
  });

  it("puts the lines of a file it could not write into a later one, even at its minute's end", async () => {
    const run = harness();

    await run.print('a');
    await run.live.flush();
    await run.print('b');
    // The minute is over, and the file that would close it is refused.
    run.at(61_000);
    run.store.failNext(1);
    await run.live.flush();
    await run.live.flush();
    await run.print('c');
    await run.live.finish();

    expect(run.problems).toHaveLength(1);
    expect([...newestPerMinute(run.store.files).values()].join('')).toBe(
      run.recorded(),
    );
  });
});
