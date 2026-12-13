import { SIMULATION_WEB_TOOLS } from '@agentrail/contracts';

import {
  type AcpCalls,
  acpCallTimes,
  classifyAcpEvent,
  inputOf,
  mcpToolOf,
} from './acp-events.js';
import type {
  CallTimes,
  ClassifiedEvent,
  RenderedKind,
  RowContent,
} from './session-rendering.js';

/**
 * Cursor's grammar, as its stored records actually show it
 * (`agent --print --output-format stream-json`).
 *
 * Its top-level types are Claude Code's names -- `system`, `user`,
 * `assistant`, `result` -- with different contents, which is why a run is
 * read by its own agent's grammar and never by trying each in turn. Beside
 * them, `thinking` arrives as `delta` pieces closed by one `completed`, and a
 * tool call as `tool_call` `started` then `completed` under one `call_id`. The
 * call is the one key of `tool_call` ending in `ToolCall`, named for its tool
 * (`shellToolCall`, `readToolCall`, `webFetchToolCall`, …); the completed one
 * carries `result.success` or `result.failure` -- or, for a web fetch that
 * failed, `result.error`.
 *
 * Its `user` event is the prompt it was given, which the run already shows,
 * so it is bookkeeping; `user` rows are for user-role text that is not the
 * prompt.
 *
 * That is `agent --print`, how a run launched Cursor until the default
 * persona needed to answer it mid-run. Since then a run keeps Cursor live
 * through `agent acp`, whose lines are JSON-RPC with no `type`: `session/update`
 * notifications, each holding one `update` named by its `sessionUpdate`, and
 * the answers to the image's own requests. A line is read by the shape it
 * has, so a run recorded either way reads the same. See `classifyAcpEvent`.
 */

/** Tools whose whole purpose is reaching a host, which read as `web`. */
const WEB_TOOLS: ReadonlyMap<string, string> = new Map([
  ['webSearch', SIMULATION_WEB_TOOLS.search],
  ['webFetch', SIMULATION_WEB_TOOLS.fetch],
]);

/**
 * A reader of one run's lines, in order: `agent acp` names a tool call's
 * kind on its first line only, so the reader remembers it for the lines
 * after.
 */
export function cursorGrammar(): (
  event: unknown,
) => ClassifiedEvent | undefined {
  const calls: AcpCalls = new Map();
  return (event) => classifyCursorEvent(event, calls);
}

function classifyCursorEvent(
  event: unknown,
  calls: AcpCalls,
): ClassifiedEvent | undefined {
  const type = stringField(event, 'type');
  if (type === undefined) return classifyAcpEvent(event, calls);
  const subtype = stringField(event, 'subtype');

  switch (type) {
    case 'system':
      return {
        kind: 'meta',
        content: [{ type: 'event', text: systemText(event, subtype) }],
      };
    case 'user':
      return { kind: 'meta', content: [{ type: 'event', text: 'the prompt' }] };
    case 'assistant':
      return {
        kind: 'msg',
        content: [{ type: 'message', text: messageText(event) }],
      };
    case 'thinking':
      return subtype === 'delta'
        ? {
            kind: 'think',
            content: [
              { type: 'thinking', text: stringField(event, 'text') ?? '' },
            ],
          }
        : {
            kind: 'meta',
            content: [
              { type: 'event', text: `thinking ${subtype ?? ''}`.trim() },
            ],
          };
    case 'tool_call':
      return fromToolCall(event, subtype);
    case 'result':
      return {
        kind: 'usage',
        content: [{ type: 'event', text: resultText(event, subtype) }],
      };
    default:
      return undefined;
  }
}

function fromToolCall(
  event: unknown,
  subtype: string | undefined,
): ClassifiedEvent {
  const call = toolOf(objectField(event, 'tool_call'));
  const callId = stringField(event, 'call_id');
  const correlation = callId === undefined ? {} : { callId };
  const kind: RenderedKind = WEB_TOOLS.has(call.name) ? 'web' : 'tools';

  if (subtype === 'started') {
    const args = objectField(call.body, 'args');
    // An MCP tool's call (`mcpToolCall`) names its server and tool as
    // `agent acp` does, and is written in Claude Code's form the same way,
    // so the browser's calls are the browser's (measured: a AcmeBot run,
    // 2026-11-23, every Playwright call `mcp`).
    const mcp =
      call.name === 'mcp' && args !== undefined
        ? mcpToolOf(args, undefined)
        : undefined;
    return {
      kind,
      content: [
        {
          type: 'call',
          ...correlation,
          tool: mcp?.tool ?? WEB_TOOLS.get(call.name) ?? call.name,
          ...(mcp === undefined ? inputOf(args) : { input: mcp.input }),
        },
      ],
    };
  }
  return {
    kind,
    content: [
      { ...outputOf(objectField(call.body, 'result')), ...correlation },
    ],
  };
}

/**
 * When Cursor says a call ran, from one of its lines, by its `call_id`.
 * `agent --print` gives a `tool_call` its `startedAtMs` and, once done, its
 * `completedAtMs`, as digit strings, and stamps every line `timestamp_ms`,
 * which stands for a start or an end the line does not give. `agent acp`'s
 * lines carry no time of their own (`acpCallTimes`).
 */
export function cursorCallTimes(event: unknown): CallTimes | undefined {
  const type = stringField(event, 'type');
  if (type === undefined) return acpCallTimes(event);
  if (type !== 'tool_call') return undefined;
  const callId = stringField(event, 'call_id');
  if (callId === undefined) return undefined;
  const toolCall = objectField(event, 'tool_call');
  const written = numberField(event, 'timestamp_ms');
  const started = millisecondsOf(toolCall?.['startedAtMs']);
  const completed = millisecondsOf(toolCall?.['completedAtMs']);
  return stringField(event, 'subtype') === 'started'
    ? { callId, startedMs: started ?? written ?? null, completedMs: null }
    : {
        callId,
        startedMs: started ?? null,
        completedMs: completed ?? written ?? null,
      };
}

/** A time Cursor wrote as a string of digits, or as a number. */
function millisecondsOf(value: unknown): number | undefined {
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  return numberOf(value);
}

/** The one key of `tool_call` that is the call, and the tool it names. */
function toolOf(toolCall: Record<string, unknown> | undefined): {
  name: string;
  body: Record<string, unknown> | undefined;
} {
  const entry = Object.entries(toolCall ?? {}).find(([key]) =>
    key.endsWith('ToolCall'),
  );
  if (entry === undefined) return { name: 'tool', body: undefined };
  const [key, body] = entry;
  return {
    name: key.slice(0, -'ToolCall'.length),
    body:
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>)
        : undefined,
  };
}

/**
 * What came back. A failure is the tool's own report, and a command that
 * failed leads with its exit code, as Claude Code writes its own. A shell
 * output too long for the stream is kept whole in a file Cursor names in
 * `outputLocation`; the image copies each project's `agent-tools/` into the
 * session under the same `projects/<name>/` path, so the row points there.
 */
function outputOf(
  result: Record<string, unknown> | undefined,
): Omit<Extract<RowContent, { type: 'output' }>, 'callId'> {
  // A web fetch reports its failure as `error`, the other tools as `failure`.
  const failure =
    objectField(result, 'failure') ?? objectField(result, 'error');
  const success = objectField(result, 'success');
  const outcome = failure ?? success;
  const printed = printedBy(outcome);
  const code = numberOf(outcome?.['exitCode']);
  const failed = failure !== undefined;
  const stored = storedResultOf(objectField(outcome, 'outputLocation'));
  return {
    type: 'output',
    text:
      failed && code !== undefined
        ? printed === ''
          ? `Exit code ${String(code)}`
          : `Exit code ${String(code)}\n${printed}`
        : printed,
    failed,
    ...(stored === undefined ? {} : { storedResult: stored }),
  };
}

/**
 * The text a tool returned, from whichever field its tool puts it in. An
 * MCP tool's `content` is the server's list of pieces, each text one
 * `{ text: { text } }`, read as the text they hold.
 */
function printedBy(outcome: Record<string, unknown> | undefined): string {
  if (outcome === undefined) return '';
  const pieces = outcome['content'];
  if (Array.isArray(pieces)) {
    const texts = pieces.flatMap((piece: unknown) => {
      const text = stringField(objectField(piece, 'text'), 'text');
      return text === undefined ? [] : [text];
    });
    if (texts.length > 0) return texts.join('\n');
  }
  for (const key of [
    'interleavedOutput',
    'content',
    'markdown',
    'message',
    'error',
  ]) {
    const value = outcome[key];
    if (typeof value === 'string') return value;
  }
  const references = outcome['references'];
  if (Array.isArray(references)) return JSON.stringify(references, null, 2);
  return JSON.stringify(outcome);
}

const STORED_PATH = /\/\.cursor\/(projects\/[^/]+\/agent-tools\/\S+)$/;

function storedResultOf(
  location: Record<string, unknown> | undefined,
): string | undefined {
  return STORED_PATH.exec(stringOf(location?.['filePath']) ?? '')?.[1];
}

function systemText(event: unknown, subtype: string | undefined): string {
  const model = stringField(event, 'model');
  return subtype === 'init' && model !== undefined
    ? `session started with ${model}`
    : `system ${subtype ?? 'event'}`;
}

function messageText(event: unknown): string {
  const content = objectField(event, 'message')?.['content'];
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((block: unknown) => {
      const text = stringField(block, 'text');
      return text === undefined ? [] : [text];
    })
    .join('\n');
}

/**
 * How it ended, and the tokens Cursor reported for the whole run. Like
 * OpenCode, it counts the prompt read from or written to the provider's
 * cache apart from `inputTokens`, so all three are the tokens in, and the
 * cache's share is named.
 */
function resultText(event: unknown, subtype: string | undefined): string {
  const usage = objectField(event, 'usage');
  const input = numberOf(usage?.['inputTokens']);
  const output = numberOf(usage?.['outputTokens']);
  const read = numberOf(usage?.['cacheReadTokens']);
  const written = numberOf(usage?.['cacheWriteTokens']);
  const cached = [
    read ? `${read.toLocaleString('en-US')} read from cache` : undefined,
    written ? `${written.toLocaleString('en-US')} written to cache` : undefined,
  ].filter((one) => one !== undefined);
  const tokens =
    input === undefined || output === undefined
      ? undefined
      : `${(input + (read ?? 0) + (written ?? 0)).toLocaleString('en-US')} tokens in${cached.length === 0 ? '' : ` (${cached.join(', ')})`} · ${output.toLocaleString('en-US')} out`;
  return [subtype ?? 'result', tokens]
    .filter((part) => part !== undefined)
    .join(' · ');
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

function numberField(event: unknown, key: string): number | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  return numberOf((event as Record<string, unknown>)[key]);
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}
