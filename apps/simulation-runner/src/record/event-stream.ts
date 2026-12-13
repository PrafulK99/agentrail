import { Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

/**
 * Turns the container's stdout into the run's event stream: one line in, one
 * line out, with a sequence number and a time added and nothing else changed.
 *
 * `seq` is permanent. A judgment written today cites a line by its `seq`, and
 * that citation must resolve to the same line in five years, so nothing here
 * ever renumbers, reorders, filters or merges.
 *
 * `t` is when the runner *read* the line, not when the agent emitted it. That
 * distinction is deliberate: agents do not all carry their own timestamps --
 * Claude Code carries one on seven of nine events and Codex on none at all --
 * so without this envelope a Codex run would have no time information
 * whatsoever. Whatever time the agent did record stays inside `event`, where
 * it can be told apart from ours.
 *
 * The caller supplies the destination.
 *
 * The proxy's lines also carry a `phase` (runtime LLD 5.3), given `phases`:
 * see `phaseOf`.
 */
export function eventEnvelopeStream(
  now: () => Date,
  phases?: PhaseTimes,
): Transform {
  // The container's output is bytes, and a pipe splits them wherever the
  // kernel happened to stop -- routinely in the middle of a multi-byte
  // character. Decoding each chunk on its own turns those halves into
  // replacement characters, and because the line still parses it is stored
  // as an ordinary event with nothing recorded as missing. The decoder holds
  // the partial sequence until the rest of it arrives.
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let seq = 0;

  const envelope = (line: string): string => {
    seq += 1;
    const t = now();
    const parsed = parse(line);
    const phase =
      phases === undefined
        ? ''
        : `"phase":"${phaseOf(phases, beganAt(parsed) ?? t)}",`;
    const head = `{"seq":${String(seq)},"t":${JSON.stringify(t.toISOString())},${phase}`;
    // The agent's event is spliced in as the text it arrived as, so what we
    // store is byte-for-byte what it emitted. A line that is not JSON cannot
    // be spliced without producing an invalid line in a file whose whole value
    // is that every line parses, so it is kept as text under its own key --
    // named differently precisely so a reader can never mistake our fallback
    // for something the agent chose to emit.
    return parsed.json
      ? `${head}"event":${line}}\n`
      : `${head}"raw":${JSON.stringify(line)}}\n`;
  };

  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      pending += decoder.write(chunk);
      let breakAt = pending.indexOf('\n');
      let out = '';
      while (breakAt !== -1) {
        const line = pending.slice(0, breakAt);
        pending = pending.slice(breakAt + 1);
        // A zero-length line carries nothing; an envelope around it would be
        // noise every reader has to skip. Anything with content, including
        // whitespace, is kept.
        if (line.length > 0) out += envelope(line);
        breakAt = pending.indexOf('\n');
      }
      done(null, out);
    },

    flush(done) {
      // Whatever the decoder is still holding is an incomplete sequence at
      // the very end of the stream. It is the agent's bytes either way.
      pending += decoder.end();
      // A container killed mid-write leaves a line with no newline on the end
      // of it. Dropping it would lose the last thing that happened, and
      // splicing it would break every reader after it, so it is kept the same
      // way any other unparseable line is.
      const trailing = pending;
      pending = '';
      done(null, trailing.length > 0 ? envelope(trailing) : '');
    },
  });
}

/**
 * The two times on the host's clock that bound the agent's requests: when
 * the runner started the agent's container, and when it started the state
 * reads. Set by the sequence as it reaches each, and read as each line is
 * wrapped; both are set before any request they bound can begin, so a line
 * is always stamped against the times that apply to it.
 */
export interface PhaseTimes {
  agentStartedAt: Date | undefined;
  stateReadsStartedAt: Date | undefined;
}

export type NetworkPhase = 'setup' | 'agent' | 'after';

/**
 * By when a request began, never when its line arrived: a line is printed
 * when its response completes, so an agent request still waiting when the
 * state reads start arrives late and is still the agent's. Nothing on the
 * run network can say it is setup -- the agent can send any header -- but
 * the runner decides when the agent's container exists.
 */
export function phaseOf(times: PhaseTimes, began: Date): NetworkPhase {
  if (times.agentStartedAt === undefined || began < times.agentStartedAt) {
    return 'setup';
  }
  if (
    times.stateReadsStartedAt !== undefined &&
    began >= times.stateReadsStartedAt
  ) {
    return 'after';
  }
  return 'agent';
}

/** The addon's `startedAt`: when mitmproxy received the request. */
function beganAt(parsed: Parsed): Date | undefined {
  if (!parsed.json) return undefined;
  const { value } = parsed;
  if (typeof value !== 'object' || value === null) return undefined;
  if (!('startedAt' in value) || typeof value.startedAt !== 'string') {
    return undefined;
  }
  const began = new Date(value.startedAt);
  return Number.isNaN(began.getTime()) ? undefined : began;
}

type Parsed =
  { readonly json: true; readonly value: unknown } | { readonly json: false };

function parse(line: string): Parsed {
  try {
    return { json: true, value: JSON.parse(line) as unknown };
  } catch (error: unknown) {
    // A line that is not JSON. Anything else fails the stream, and the run
    // records it.
    if (error instanceof SyntaxError) return { json: false };
    throw error;
  }
}
