import { formatUsd, SIMULATION_WEB_TOOLS } from '@agentrail/contracts';

import type { ClassifiedEvent, RowContent } from './session-rendering.js';

/**
 * OpenCode's grammar, as its stored records actually show it
 * (`opencode run --format json --thinking`).
 *
 * Each event is `type` plus a `part`. A model turn is bracketed by
 * `step_start` and `step_finish`, the second carrying that step's tokens and
 * the cost OpenCode computed for it; between them come `text`, `reasoning`
 * and `tool_use`.
 *
 * A tool call arrives done, as one `tool_use` holding the call and its whole
 * result -- like Codex's completed items, unlike Claude Code's two events --
 * so its row shows both, paired by OpenCode's `callID`. `state.status` is
 * `error` when the tool itself failed (a file that does not exist), with the
 * reason in `state.error`; a shell command that ran and exited non-zero is
 * `completed` with its code in `state.metadata.exit`.
 *
 * That is `opencode run --format json`, how a run launched OpenCode until the
 * default persona needed to answer it mid-run. Since then a run keeps
 * OpenCode live through `opencode serve`, and every event of the server's
 * event stream is one line: named by a dotted `type` (`message.part.updated`,
 * `session.idle`, `question.asked`, …) with the part, the same object
 * `opencode run` printed, under `properties.part`. A line is read by its
 * `type`, and the two sets of names do not overlap, so a run recorded either
 * way reads the same. See `fromPartUpdate`.
 */

/**
 * Tools whose whole purpose is reaching a host, which read as `web`, under
 * the names the product this read path matches gives them.
 */
const WEB_TOOLS: ReadonlyMap<string, string> = new Map([
  ['websearch', SIMULATION_WEB_TOOLS.search],
  ['webfetch', SIMULATION_WEB_TOOLS.fetch],
]);

export function classifyOpenCodeEvent(
  event: unknown,
): ClassifiedEvent | undefined {
  const type = stringField(event, 'type');
  if (type === undefined) return undefined;
  const part = objectField(event, 'part');

  switch (type) {
    case 'text':
      return {
        kind: 'msg',
        content: [{ type: 'message', text: stringOf(part?.['text']) ?? '' }],
      };
    // Empty where the provider withholds its reasoning, as OpenAI's does.
    case 'reasoning':
      return {
        kind: 'think',
        content: [{ type: 'thinking', text: stringOf(part?.['text']) ?? '' }],
      };
    case 'tool_use':
      return part === undefined ? undefined : fromTool(part);
    case 'step_start':
      return {
        kind: 'meta',
        content: [{ type: 'event', text: 'step started' }],
      };
    case 'step_finish':
      return {
        kind: 'usage',
        content: [{ type: 'event', text: stepOf(part) }],
      };
    case 'message.part.updated':
      return fromPartUpdate(
        objectField(objectField(event, 'properties'), 'part'),
      );
    default:
      return undefined;
  }
}

/**
 * One update of a part, from `opencode serve`. The server sends a part again
 * each time it changes -- a text or reasoning part as it grows, a tool as it
 * goes from `pending` to `running` and on, a running command each time it
 * prints -- so one part is many lines. Each shows once, from the update that
 * holds its final state, which is the one `opencode run` printed: a text or
 * reasoning part once its `time.end` is set, a tool once it is `completed` or
 * `error`. Every earlier update is bookkeeping, as is a text part with no
 * `time` at all: that is a message to the agent, the prompt or a persona
 * reply, which the run and the persona's own line already show.
 */
function fromPartUpdate(
  part: Record<string, unknown> | undefined,
): ClassifiedEvent | undefined {
  const type = stringOf(part?.['type']);
  if (part === undefined || type === undefined) return undefined;
  const printed = ONE_SHOT_TYPES.get(type);
  const final = finalState(part, type);
  return printed !== undefined && final === undefined
    ? classifyOpenCodeEvent({ type: printed, part })
    : { kind: 'meta', content: [{ type: 'event', text: final ?? type }] };
}

/** The event `opencode run` printed for each type of part. */
const ONE_SHOT_TYPES: ReadonlyMap<string, string> = new Map([
  ['text', 'text'],
  ['reasoning', 'reasoning'],
  ['tool', 'tool_use'],
  ['step-start', 'step_start'],
  ['step-finish', 'step_finish'],
]);

/**
 * Undefined when this update holds the part's final state, and otherwise
 * what the update is, as bookkeeping.
 */
function finalState(
  part: Record<string, unknown>,
  type: string,
): string | undefined {
  const ended = numberOf(objectField(part, 'time')?.['end']) !== undefined;
  switch (type) {
    case 'text':
      if (part['time'] === undefined) return 'message to the agent';
      return ended ? undefined : 'text so far';
    case 'reasoning':
      return ended ? undefined : 'reasoning so far';
    case 'tool': {
      const status = stringOf(objectField(part, 'state')?.['status']);
      return status === 'completed' || status === 'error'
        ? undefined
        : `${stringOf(part['tool']) ?? 'tool'} ${status ?? 'updated'}`;
    }
    default:
      return undefined;
  }
}

function fromTool(part: Record<string, unknown>): ClassifiedEvent {
  const name = stringOf(part['tool']) ?? 'tool';
  const callId = stringOf(part['callID']);
  const correlation = callId === undefined ? {} : { callId };
  const state = objectField(part, 'state');
  const call: RowContent = {
    type: 'call',
    ...correlation,
    tool: WEB_TOOLS.get(name) ?? name,
    ...inputOf(state?.['input']),
  };
  const output = outputOf(state);
  return {
    kind: WEB_TOOLS.has(name) ? 'web' : 'tools',
    content:
      output === undefined ? [call] : [call, { ...output, ...correlation }],
  };
}

/**
 * What came back. A failed tool shows its own reason; a command that exited
 * non-zero leads with its exit code, as Claude Code writes its own failed
 * results. A call still running when the stream ended has no output yet.
 */
function outputOf(
  state: Record<string, unknown> | undefined,
): Omit<Extract<RowContent, { type: 'output' }>, 'callId'> | undefined {
  const status = stringOf(state?.['status']);
  if (status === 'error') {
    return {
      type: 'output',
      text: stringOf(state?.['error']) ?? '',
      failed: true,
    };
  }
  if (status !== 'completed') return undefined;

  const metadata = objectField(state, 'metadata');
  const printed = stringOf(state?.['output']) ?? '';
  const stored = storedResultOf(metadata);
  const text = stored === undefined ? printed : previewOf(printed);
  const exit = numberOf(metadata?.['exit']);
  const failed = exit !== undefined && exit !== 0;
  return {
    type: 'output',
    text: failed ? leadWithExit(exit, text) : text,
    failed,
    ...(stored === undefined ? {} : { storedResult: stored }),
  };
}

function leadWithExit(exit: number, text: string): string {
  const code = `Exit code ${String(exit)}`;
  return text === '' ? code : `${code}\n${text}`;
}

/**
 * OpenCode cuts an output over its limit short in the stream and keeps it
 * whole in a file under its data directory, which it names in
 * `metadata.outputPath` and in a notice heading the output. The image copies
 * that directory into the attempt's session files as `tool-output/`, so the
 * path after the data directory is where the whole output is stored, and the
 * row shows what the stream kept without the notice.
 */
const STORED_PATH = /\/\.local\/share\/opencode\/(tool-output\/\S+)$/;

const NOTICE = /^\.\.\.output truncated\.\.\.\n\nFull output saved to: \S+\n\n/;

function storedResultOf(
  metadata: Record<string, unknown> | undefined,
): string | undefined {
  if (metadata?.['truncated'] !== true) return undefined;
  return STORED_PATH.exec(stringOf(metadata['outputPath']) ?? '')?.[1];
}

function previewOf(printed: string): string {
  return printed.replace(NOTICE, '');
}

/**
 * What a tool was given: on one line, the command, query, URL, path or
 * pattern when it has one, with all of the input beside it when there is more
 * -- a patch, a file's new content; and otherwise the input as the agent
 * wrote it.
 */
function inputOf(input: unknown): { input: string; fullInput?: string } {
  if (typeof input !== 'object' || input === null) return { input: '' };
  const record = input as Record<string, unknown>;
  const patch = record['patchText'];
  if (typeof patch === 'string')
    return { input: changesOf(patch), fullInput: patch };
  for (const key of [
    'command',
    'query',
    'url',
    'filePath',
    'pattern',
    'path',
  ]) {
    const value = record[key];
    if (typeof value !== 'string' || value.length === 0) continue;
    return Object.keys(record).length > 1
      ? { input: value, fullInput: JSON.stringify(record, null, 2) }
      : { input: value };
  }
  return { input: JSON.stringify(record) };
}

/**
 * Which files a patch changes and how, one per line, read from the headers
 * of OpenCode's patch format (`*** Add File: <path>`), as Codex's patches
 * are shown.
 */
function changesOf(patch: string): string {
  return [...patch.matchAll(/^\*\*\* (Add|Update|Delete) File: (.+)$/gm)]
    .map(([, action = '', path = '']) => `${action.toLowerCase()} ${path}`)
    .join('\n');
}

/** Why the step ended, its tokens, and the cost OpenCode put on it. */
function stepOf(part: Record<string, unknown> | undefined): string {
  const reason = stringOf(part?.['reason']);
  const cost = numberOf(part?.['cost']);
  const parts = [
    reason === undefined ? 'step finished' : `step finished: ${reason}`,
    tokensOf(objectField(part, 'tokens')),
    cost === undefined ? undefined : formatUsd(cost),
  ].filter((one) => one !== undefined);
  return parts.join(' · ');
}

/**
 * Tokens in and out. OpenCode counts the prompt it read from the provider's
 * cache, and the prompt it wrote to it, apart from `input` -- a step that
 * cached a whole system prompt reports `input: 3` -- so all three are the
 * tokens in, and the cache's share is named.
 */
function tokensOf(
  tokens: Record<string, unknown> | undefined,
): string | undefined {
  const input = numberOf(tokens?.['input']);
  const output = numberOf(tokens?.['output']);
  if (input === undefined || output === undefined) return undefined;
  const cache = objectField(tokens, 'cache');
  const read = numberOf(cache?.['read']);
  const written = numberOf(cache?.['write']);
  const cached = [
    read ? `${read.toLocaleString('en-US')} read from cache` : undefined,
    written ? `${written.toLocaleString('en-US')} written to cache` : undefined,
  ].filter((one) => one !== undefined);
  const total = input + (read ?? 0) + (written ?? 0);
  return [
    `${total.toLocaleString('en-US')} tokens in`,
    cached.length === 0 ? '' : ` (${cached.join(', ')})`,
    ` · ${output.toLocaleString('en-US')} out`,
  ].join('');
}

function objectField(
  event: unknown,
  key: string,
): Record<string, unknown> | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const value = (event as Record<string, unknown>)[key];
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringField(event: unknown, key: string): string | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  return stringOf((event as Record<string, unknown>)[key]);
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}
