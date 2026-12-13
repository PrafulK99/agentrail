import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';

import {
  blobIntegrity,
  blobKey,
  type BlobWriter,
} from '@agentrail/blob-storage';

/**
 * The agent's log while it works, so a run can be read before it ends.
 *
 * The record itself is written to the run's own directory and stored once,
 * when the agent stops: storage accepts a file only against its final digest
 * and size. So the log so far is kept beside it, under the live prefix the
 * control plane hands out, as one file per minute of output. Every interval,
 * the current minute so far is written again as a NEW file named by the lines
 * it holds -- `<first>-<last>.jsonl` -- and a reader takes the newest file of
 * each minute. Storage never replaces a file, so nothing changes under a
 * reader; a minute's older files are only superseded.
 *
 * The lines are the envelope stream's, byte for byte, and pass through to the
 * record unchanged. Nothing here can fail the record or the run: a file that
 * could not be written is reported and its lines go into the next one.
 */
/**
 * A file of a running agent's log could not be written. Never the run's
 * problem: the record is the run's own folder.
 */
export class LiveLogWriteError extends Error {
  override readonly name = 'LiveLogWriteError';
}

export interface LiveLog {
  /** Between the envelope stream and the record: passes every line on. */
  readonly tap: Transform;
  /** Writes the current minute as it now stands, if it has unwritten lines. */
  flush(): Promise<void>;
  /** The agent has exited: stops the timer and writes what is left. */
  finish(): Promise<void>;
  /** Every file written, to remove once the ending is accepted. */
  written(): readonly string[];
}

export interface LiveLogOptions {
  readonly store: BlobWriter;
  /** `live/<run>/<execution>/`, decided by whoever launched the run. */
  readonly prefix: string;
  /** How often the current minute is written. */
  readonly intervalMs: number;
  /** How long one file's minute lasts. */
  readonly minuteMs: number;
  readonly now: () => number;
  readonly onProblem: (error: unknown) => void;
}

/** One minute of the log: the lines from `first` to `last`, as text. */
interface Minute {
  readonly first: number;
  readonly startedAt: number;
  last: number;
  text: string;
  /** The last line already in a written file. */
  writtenUpTo: number;
}

export const LIVE_LOG_MINUTE_MS = 60_000;

export function openLiveLog(options: LiveLogOptions): LiveLog {
  const written: string[] = [];
  let minute: Minute | undefined;
  // The envelope stream numbers its lines from 1, one number per line, and
  // emits whole lines only; counting them here gives each line its `seq`.
  let seq = 0;
  let writing: Promise<void> = Promise.resolve();

  const add = (lines: string): void => {
    let start = 0;
    for (
      let end = lines.indexOf('\n');
      end !== -1;
      end = lines.indexOf('\n', start)
    ) {
      seq += 1;
      minute ??= {
        first: seq,
        startedAt: options.now(),
        last: seq,
        text: '',
        writtenUpTo: seq - 1,
      };
      minute.text += lines.slice(start, end + 1);
      minute.last = seq;
      start = end + 1;
    }
  };

  const writeCurrent = async (): Promise<void> => {
    const current = minute;
    if (current === undefined) return;
    if (current.writtenUpTo < current.last) {
      // What is written is fixed now; lines arriving meanwhile go in the next.
      const last = current.last;
      const bytes = Buffer.from(current.text);
      const key = `${options.prefix}${pad(current.first)}-${pad(last)}.jsonl`;
      try {
        await options.store.create({
          blobKey: blobKey(key),
          body: Readable.from([bytes]),
          integrity: blobIntegrity({
            sha256: createHash('sha256').update(bytes).digest('hex'),
            byteCount: BigInt(bytes.length),
          }),
          mediaType: 'application/x-ndjson',
        });
      } catch (error: unknown) {
        options.onProblem(error);
        return;
      }
      written.push(key);
      current.writtenUpTo = last;
    }
    // A minute closes only once a file holds every line it took, so no line
    // is ever left out of its minute's newest file.
    if (
      current.writtenUpTo === current.last &&
      options.now() - current.startedAt >= options.minuteMs
    ) {
      minute = undefined;
    }
  };

  // One write at a time, in order: a slow write delays the next tick rather
  // than racing it.
  const flush = (): Promise<void> => {
    writing = writing.then(writeCurrent);
    return writing;
  };

  const timer = setInterval(() => void flush(), options.intervalMs);
  // A run's log should not hold the process open.
  timer.unref();

  return {
    tap: new Transform({
      transform(chunk: Buffer | string, _encoding, done) {
        add(chunk.toString());
        done(null, chunk);
      },
    }),
    flush,
    finish: async () => {
      clearInterval(timer);
      await flush();
    },
    written: () => [...written],
  };
}

function pad(line: number): string {
  return String(line).padStart(9, '0');
}
