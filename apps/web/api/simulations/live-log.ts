import type {
  SimulationLiveLogResponse,
  SimulationRenderedRow,
  SimulationRunStatus,
} from '@agentrail/contracts';

/** A running run's log so far, as the page holds it between reads. */
export interface LiveLog {
  status: SimulationRunStatus;
  attempt: number | null;
  rows: SimulationRenderedRow[];
}

export function isGoing(status: SimulationRunStatus) {
  return status === 'waiting' || status === 'running';
}

/**
 * One read of the live log, on top of what an earlier read held. A row never
 * changes once shown, so a read asks only from the last row's `seq` plus one,
 * and pages on until the answer has nothing more. A retry is another attempt,
 * whose log starts again from its first row; an ended run answers no rows and
 * leaves the log as it was, because its whole log is read from `/logs`.
 */
export async function readLiveLog(
  previous: LiveLog | undefined,
  read: (fromSeq: number) => Promise<SimulationLiveLogResponse>,
): Promise<LiveLog> {
  let held = previous;
  let fromSeq = nextSeqOf(previous);
  for (;;) {
    const page = await read(fromSeq);
    if (!isGoing(page.status))
      return {
        status: page.status,
        attempt: held?.attempt ?? page.attempt,
        rows: held?.rows ?? [],
      };
    if (held && held.attempt !== page.attempt && fromSeq > 0) {
      held = undefined;
      fromSeq = 0;
      continue;
    }
    held = {
      status: page.status,
      attempt: page.attempt,
      rows: [...(held?.rows ?? []), ...page.rows],
    };
    if (page.nextSeq === null) return held;
    fromSeq = page.nextSeq;
  }
}

/**
 * The rows to show under the attempt the header names. Until the live log is
 * read again after a retry starts, it still holds the attempt before, whose
 * rows are not this attempt's.
 */
export function liveRowsOf(log: LiveLog | undefined, attempt: number | null) {
  return log && log.attempt === attempt ? log.rows : [];
}

function nextSeqOf(log: LiveLog | undefined) {
  const last = log?.rows.at(-1);
  return last ? last.seq + 1 : 0;
}
