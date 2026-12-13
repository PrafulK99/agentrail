import { z } from 'zod';

import type { JourneyStep } from './journey-stages.js';

/**
 * What Codex's web calls returned, read from its own session file
 * (`rollout-*.jsonl`): its stream says a search or a page happened and holds
 * none of what came back, so the journey would otherwise credit every page
 * Codex opened to its memory.
 *
 * Codex runs its web tool from inside a script: a `custom_tool_call` named
 * `exec` whose input calls `tools.web__run({search_query: […]})` or
 * `tools.web__run({open: [{ref_id: "<url>"}, …]})`, answered by the
 * `custom_tool_call_output` with its `call_id`. Between them Codex logs an
 * `item_completed` whose `web.search` item carries the id its stream gives
 * the same call, which is how a stream step finds its results. One `open`
 * can open several pages and the stream says it opened one: measured on a
 * captured run, three pages for one `open_page` event.
 *
 * The file holds much more -- the session's settings, every message, its
 * reasoning, token counts -- and those lines are passed over by type. A line
 * of a type read here that does not have the shape read throws: reading it
 * as anything else would credit pages to the wrong place.
 */

export interface SessionWebCall {
  /** What the call's script printed: the results; undefined when no output was logged. */
  readonly results: string | undefined;
  /** Every page address an `open` asked for. */
  readonly opened: readonly string[];
}

export class CodexSessionLineError extends Error {
  override readonly name = 'CodexSessionLineError';

  constructor(line: number, options?: ErrorOptions) {
    super(
      `line ${String(line)} of a Codex session file is not one Codex writes`,
      options,
    );
  }
}

const lineSchema = z.object({ type: z.string(), payload: z.unknown() });
const typedSchema = z.object({ type: z.string() });

const toolCallSchema = z.object({
  type: z.literal('custom_tool_call'),
  call_id: z.string(),
  name: z.string(),
  input: z.string(),
});

const toolOutputSchema = z.object({
  type: z.literal('custom_tool_call_output'),
  call_id: z.string(),
  output: z.union([
    z.string(),
    z.array(z.object({ type: z.string(), text: z.string().optional() })),
  ]),
});

const completedSchema = z.object({
  type: z.literal('item_completed'),
  item: z.object({ kind: z.string().optional() }),
});

const webItemSchema = z.object({ item: z.object({ id: z.string() }) });

interface Reading {
  readonly calls: Map<
    string,
    { results: string | undefined; opened: string[]; ids: string[] }
  >;
  /** The web scripts that have not logged their output yet, oldest first. */
  readonly waiting: string[];
}

type Read = <T>(schema: z.ZodType<T>, value: unknown) => T;

/** Per stream web call id, what the session file says the call returned and opened. */
export function readCodexSessionSearch(
  text: string | readonly string[],
): ReadonlyMap<string, SessionWebCall> {
  const reading: Reading = { calls: new Map(), waiting: [] };
  const stored = typeof text === 'string' ? text.split('\n') : text;
  for (const [index, raw] of stored.entries()) {
    if (raw.length === 0) continue;
    // A Codex stopped mid-write can leave its last line unfinished, as a
    // killed container leaves the stream's; the only line with no newline
    // after it is the one that can be. Every other line must read.
    if (index === stored.length - 1 && !isJson(raw)) continue;
    const line = parsed(raw, index + 1);
    const read: Read = (schema, value) => {
      const result = schema.safeParse(value);
      if (!result.success) {
        throw new CodexSessionLineError(index + 1, { cause: result.error });
      }
      return result.data;
    };
    if (line.type === 'response_item') {
      readResponseItem(reading, line.payload, read);
    } else if (line.type === 'event_msg') {
      readEvent(reading, line.payload, read);
    }
  }
  return new Map(
    [...reading.calls.values()].flatMap((call) =>
      call.ids.map((id) => [
        id,
        { results: call.results, opened: call.opened },
      ]),
    ),
  );
}

/** A web script starting, or its output. */
function readResponseItem(reading: Reading, payload: unknown, read: Read) {
  const { type } = read(typedSchema, payload);
  if (type === 'custom_tool_call') {
    const call = read(toolCallSchema, payload);
    if (call.name !== 'exec' || !call.input.includes('tools.web__run(')) return;
    reading.calls.set(call.call_id, {
      results: undefined,
      opened: openedIn(call.input),
      ids: [],
    });
    reading.waiting.push(call.call_id);
  } else if (type === 'custom_tool_call_output') {
    const output = read(toolOutputSchema, payload);
    const call = reading.calls.get(output.call_id);
    if (call === undefined) return;
    call.results =
      typeof output.output === 'string'
        ? output.output
        : output.output.flatMap((part) => part.text ?? []).join('\n');
    const at = reading.waiting.indexOf(output.call_id);
    if (at >= 0) reading.waiting.splice(at, 1);
  }
}

/** A web search completing: the id the stream gives the same call. */
function readEvent(reading: Reading, payload: unknown, read: Read) {
  if (read(typedSchema, payload).type !== 'item_completed') return;
  if (read(completedSchema, payload).item.kind !== 'web.search') return;
  const { id } = read(webItemSchema, payload).item;
  // The search ran inside the latest script still waiting for its output.
  // A search outside any script has no results in this file to read.
  const callId = reading.waiting.at(-1);
  if (callId !== undefined) reading.calls.get(callId)?.ids.push(id);
}

function isJson(raw: string): boolean {
  try {
    JSON.parse(raw);
    return true;
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

function parsed(raw: string, line: number): z.infer<typeof lineSchema> {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new CodexSessionLineError(line, { cause: error });
    }
    throw error;
  }
  const result = lineSchema.safeParse(value);
  if (!result.success) {
    throw new CodexSessionLineError(line, { cause: result.error });
  }
  return result.data;
}

/**
 * The pages an `open` asked for, by address. A reference to an earlier
 * result rather than an address names no page this file shows.
 */
function openedIn(input: string): string[] {
  return [...input.matchAll(/ref_id\s*:\s*"((?:[^"\\]|\\.)*)"/g)].flatMap(
    (match) =>
      match[1] !== undefined && /^https?:\/\//i.test(match[1])
        ? [match[1]]
        : [],
  );
}

/**
 * Codex's web steps with what its session file adds: each search's results,
 * and for an `open`, one page step per page it opened, at the call's step,
 * the first carrying what the call returned.
 */
export function withSessionSearch(
  steps: readonly JourneyStep[],
  session: ReadonlyMap<string, SessionWebCall>,
): JourneyStep[] {
  return steps.flatMap((step): JourneyStep[] => {
    const call =
      step.callId === undefined ? undefined : session.get(step.callId);
    if (
      call === undefined ||
      (step.action !== 'web_search' && step.action !== 'web_fetch')
    ) {
      return [step];
    }
    const output =
      call.results === undefined
        ? step.output
        : { seq: step.seq, at: step.at, text: call.results, failed: false };
    if (step.action === 'web_search' || call.opened.length === 0) {
      return [{ ...step, output }];
    }
    return call.opened.map((url, index) => ({
      ...step,
      input: url,
      output: index === 0 ? output : undefined,
    }));
  });
}
