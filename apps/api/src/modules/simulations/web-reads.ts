import { SIMULATION_WEB_TOOLS } from '@agentrail/contracts';

import type { SessionWebCall } from './codex-session-search.js';
import {
  callTimesReader,
  renderSession,
  type RenderedRow,
  type StoredLine,
} from './session-rendering.js';

/**
 * The pages an agent's web tool read, from its stream. Codex and Cursor read
 * a page on their vendors' servers, so the run's proxy never sees the request
 * and the stream is all that says it happened. Judging reads which pages
 * (`webFetches`, simulation-judging/record-steps.ts), run truth reads which
 * pages and when (journey-run-truth): one reading of the rows for both.
 *
 * A search names no page and is never one.
 */

/** A row's web-fetch calls: what each was given, and the agent's id for it. */
export function fetchCallsOf(row: RenderedRow): {
  readonly text: string;
  readonly callId: string | undefined;
}[] {
  return row.content.flatMap((content) =>
    content.type === 'call' && content.tool === SIMULATION_WEB_TOOLS.fetch
      ? [{ text: content.input.trim(), callId: content.callId }]
      : [],
  );
}

/** A fetch call's address: a bare `docs.x/page` is read as https; null when it is no URL. */
export function fetchedUrl(text: string): string | null {
  const url = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  return URL.canParse(url) ? url : null;
}

/** One page the agent's web tool read, and when. */
export interface WebPageRead {
  /** The row that shows the call. */
  readonly seq: number;
  readonly url: URL;
  /**
   * When the call ran: from the agent's own start, or else the runner's
   * reading of the call's first line, to the agent's own end, or else the
   * reading of its last line. A call with no id of its own has only its row.
   */
  readonly fromMs: number;
  readonly toMs: number;
}

interface CallSpan {
  firstAt: number;
  lastAt: number;
  startedMs: number | null;
  completedMs: number | null;
}

/**
 * Every page the run's web-fetch calls read, in order, with when each call
 * ran. `session` is what Codex's session file says each of its web calls
 * opened (`readCodexSessionSearch`), empty for every other agent: one open
 * can read several pages while its stream names one (p4-codex: three), and
 * each is a read, timed as the open is.
 */
export function webPageReadsOf(
  lines: readonly StoredLine[],
  agent: string,
  session: ReadonlyMap<string, SessionWebCall>,
): WebPageRead[] {
  const rows = renderSession(lines, agent);
  const spans = new Map<string, CallSpan>();
  const note = (
    callId: string,
    at: number,
    startedMs: number | null,
    completedMs: number | null,
  ) => {
    const held = spans.get(callId);
    if (held === undefined) {
      spans.set(callId, { firstAt: at, lastAt: at, startedMs, completedMs });
      return;
    }
    held.firstAt = Math.min(held.firstAt, at);
    held.lastAt = Math.max(held.lastAt, at);
    if (startedMs !== null)
      held.startedMs =
        held.startedMs === null
          ? startedMs
          : Math.min(held.startedMs, startedMs);
    if (completedMs !== null)
      held.completedMs =
        held.completedMs === null
          ? completedMs
          : Math.max(held.completedMs, completedMs);
  };
  // The rows showing a call and its output, then every line the agent's
  // reader says is the call's: a Codex search's start shows no call.
  for (const row of rows)
    for (const content of row.content)
      if (
        (content.type === 'call' || content.type === 'output') &&
        content.callId !== undefined
      )
        note(content.callId, Date.parse(row.at), null, null);
  const timesOf = callTimesReader(agent);
  if (timesOf !== undefined)
    for (const line of lines) {
      const times = timesOf(line.event);
      if (times !== undefined)
        note(
          times.callId,
          Date.parse(line.at),
          times.startedMs,
          times.completedMs,
        );
    }

  return rows.flatMap((row) =>
    fetchCallsOf(row).flatMap(({ text, callId }) => {
      const opened =
        callId === undefined ? [] : (session.get(callId)?.opened ?? []);
      const addresses = new Set(
        [text, ...opened].flatMap((one) => fetchedUrl(one) ?? []),
      );
      const span = callId === undefined ? undefined : spans.get(callId);
      const at = Date.parse(row.at);
      return [...addresses].map((address) => ({
        seq: row.seq,
        url: new URL(address),
        fromMs: span?.startedMs ?? span?.firstAt ?? at,
        toMs: span?.completedMs ?? span?.lastAt ?? at,
      }));
    }),
  );
}
