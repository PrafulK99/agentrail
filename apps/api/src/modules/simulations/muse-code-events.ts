import { SIMULATION_WEB_TOOLS } from '@agentrail/contracts';

import type { ClassifiedEvent, RowContent } from './session-rendering.js';

/**
 * Muse Code's grammar, as its stored records actually show it (`muse serve`,
 * kept live so the default persona can answer it mid-run).
 *
 * Its lines are JSON-RPC: notifications named by `method` and the answers to
 * the image's own requests, which carry an `id`. The work is in items --
 * `item/started`, `item/updated`, `item/completed` -- typed by `item.kind`:
 * `agentMessage`, `toolCall`, `userMessage` and `reminderChild` (a helper
 * session Muse runs beside the turn). A message and a command's output also
 * stream in as `item/delta` notifications, which are bookkeeping, because
 * the completed item holds all of it.
 *
 * A tool call is the call when it starts and its result when it completes,
 * paired by `callId`, as Codex's commands are. `args` is the tool's input as
 * a JSON string. `status: "failed"` is a tool that failed, with what the
 * model was shown in `visibleOutput`. A command's `visibleOutput` is itself
 * JSON, holding what it printed and its `exit_code`.
 *
 * `session/tokenUsage` reports each model call's tokens; a turn that failed
 * (a model the account cannot use) ends with `turn/completed` whose
 * `terminal` is `failed`, with the reason in `error.message`.
 */
export function classifyMuseCodeEvent(
  event: unknown,
): ClassifiedEvent | undefined {
  const method = stringField(event, 'method');
  if (method === undefined) return answerOf(event);
  const params = objectField(event, 'params');

  switch (method) {
    case 'item/started':
    case 'item/updated':
    case 'item/completed':
      return fromItem(objectField(params, 'item'), method);
    case 'item/delta':
      return {
        kind: 'meta',
        content: [
          {
            type: 'event',
            text: `${stringField(params, 'field') ?? 'item'} so far`,
          },
        ],
      };
    case 'session/tokenUsage':
      return {
        kind: 'usage',
        content: [{ type: 'event', text: usageOf(params) }],
      };
    case 'turn/completed':
      return stringField(params, 'terminal') === 'failed'
        ? {
            kind: 'msg',
            content: [
              {
                type: 'error',
                text:
                  stringField(objectField(params, 'error'), 'message') ??
                  stringField(params, 'reason') ??
                  'turn failed',
              },
            ],
          }
        : { kind: 'meta', content: [{ type: 'event', text: method }] };
    default:
      return { kind: 'meta', content: [{ type: 'event', text: method }] };
  }
}

/**
 * Muse's answer to one of the image's requests. A refusal is shown in the
 * focused view: the run cannot go on after one.
 */
function answerOf(event: unknown): ClassifiedEvent | undefined {
  const id =
    typeof event === 'object' && event !== null
      ? (event as Record<string, unknown>)['id']
      : undefined;
  if (typeof id !== 'number' && typeof id !== 'string') return undefined;
  const error = objectField(event, 'error');
  return error === undefined
    ? {
        kind: 'meta',
        content: [{ type: 'event', text: `answer to request ${String(id)}` }],
      }
    : {
        kind: 'msg',
        content: [
          {
            type: 'error',
            text:
              stringOf(error['message']) ?? `request ${String(id)} was refused`,
          },
        ],
      };
}

/**
 * Muse's own tool names, kept, but for its web tools, which read as `web`
 * under the names the product this read path matches gives them, and its
 * `search`, a search of the workspace's files, which must not read as the
 * web search the rows call `search` and is named `find`, as Cursor's is.
 * Taken from the tools a recorded Muse session listed as active; no recorded
 * run has called the web tools yet.
 */
const MUSE_TOOLS: ReadonlyMap<string, string> = new Map([
  ['web_search', SIMULATION_WEB_TOOLS.search],
  ['web_fetch', SIMULATION_WEB_TOOLS.fetch],
  ['search', 'find'],
]);

const WEB = new Set<string>([
  SIMULATION_WEB_TOOLS.search,
  SIMULATION_WEB_TOOLS.fetch,
]);

function fromItem(
  item: Record<string, unknown> | undefined,
  method: 'item/started' | 'item/updated' | 'item/completed',
): ClassifiedEvent | undefined {
  if (item === undefined) return undefined;
  const kind = stringOf(item['kind']);
  const done = method === 'item/completed';

  if (kind === 'toolCall' && method !== 'item/updated') {
    const name = stringOf(item['tool']) ?? 'tool';
    const tool = MUSE_TOOLS.get(name) ?? name;
    return {
      kind: WEB.has(tool) ? 'web' : 'tools',
      content: [done ? toolOutputOf(item) : toolCallOf(item, tool)],
    };
  }
  if (kind === 'agentMessage' && done) {
    return {
      kind: 'msg',
      content: [{ type: 'message', text: stringOf(item['text']) ?? '' }],
    };
  }
  return {
    kind: 'meta',
    content: [{ type: 'event', text: bookkeepingOf(item, kind, method) }],
  };
}

function bookkeepingOf(
  item: Record<string, unknown>,
  kind: string | undefined,
  method: 'item/started' | 'item/updated' | 'item/completed',
): string {
  const what =
    kind === 'userMessage'
      ? 'message to the agent'
      : kind === 'reminderChild'
        ? `${stringOf(item['reminderAgentId']) ?? 'reminder'} session`
        : kind === 'toolCall'
          ? (stringOf(item['tool']) ?? 'tool')
          : (kind ?? 'untyped item');
  const status = stringOf(item['status']);
  return method === 'item/updated'
    ? `${what} running`
    : method === 'item/started'
      ? `${what} started`
      : `${what} ${status ?? 'completed'}`;
}

function toolCallOf(item: Record<string, unknown>, tool: string): RowContent {
  const callId = stringOf(item['callId']);
  return {
    type: 'call',
    ...(callId === undefined ? {} : { callId }),
    tool,
    ...inputOf(stringOf(item['args'])),
  };
}

/**
 * What came back: a command's own output, led by its exit code when it
 * exited non-zero, as Claude Code writes its own failed results; otherwise
 * what the model was shown, as Muse wrote it.
 */
function toolOutputOf(item: Record<string, unknown>): RowContent {
  const callId = stringOf(item['callId']);
  const visible = stringOf(item['visibleOutput']) ?? '';
  const command = commandOutputOf(visible);
  const exited = command?.exit !== undefined && command.exit !== 0;
  const printed = command?.output ?? visible;
  return {
    type: 'output',
    ...(callId === undefined ? {} : { callId }),
    text:
      exited && command.exit !== undefined
        ? printed === ''
          ? `Exit code ${String(command.exit)}`
          : `Exit code ${String(command.exit)}\n${printed}`
        : printed,
    failed: stringOf(item['status']) === 'failed' || exited,
  };
}

/** A command's `visibleOutput`: JSON holding its `output` and `exit_code`. */
function commandOutputOf(
  visible: string,
): { output: string; exit: number | undefined } | undefined {
  const parsed = parsedJson(visible);
  const output = stringField(parsed, 'output');
  if (output === undefined) return undefined;
  return {
    output,
    exit: numberOf((parsed as Record<string, unknown>)['exit_code']),
  };
}

/**
 * What a tool was given: on one line, the command, path, URL, query or
 * pattern when it has one, with all of the input beside it when there is more
 * -- a file's new content, a command's description; and otherwise the input
 * as the agent wrote it.
 */
function inputOf(args: string | undefined): {
  input: string;
  fullInput?: string;
} {
  if (args === undefined) return { input: '' };
  const parsed = parsedJson(args);
  if (typeof parsed !== 'object' || parsed === null) return { input: args };
  const record = parsed as Record<string, unknown>;
  for (const key of ['command', 'path', 'url', 'query', 'pattern']) {
    const value = record[key];
    if (typeof value !== 'string' || value.length === 0) continue;
    return Object.keys(record).length > 1
      ? { input: value, fullInput: JSON.stringify(record, null, 2) }
      : { input: value };
  }
  return { input: JSON.stringify(record) };
}

/** A string Muse wrote as JSON, or undefined when it is not JSON. */
function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/**
 * Why the model call ended and its tokens. Muse counts the prompt read from
 * the provider's cache inside `inputTokens`, so the cache's share is named
 * within the tokens in.
 */
function usageOf(params: Record<string, unknown> | undefined): string {
  const reason = stringField(params, 'finishReason');
  const usage = objectField(params, 'usage');
  const input = numberOf(usage?.['inputTokens']);
  const output = numberOf(usage?.['outputTokens']);
  const read = numberOf(usage?.['cacheReadTokens']);
  const tokens =
    input === undefined || output === undefined
      ? undefined
      : [
          `${input.toLocaleString('en-US')} tokens in`,
          read ? ` (${read.toLocaleString('en-US')} read from cache)` : '',
          ` · ${output.toLocaleString('en-US')} out`,
        ].join('');
  return [
    reason === undefined
      ? 'model call finished'
      : `model call finished: ${reason}`,
    tokens,
  ]
    .filter((one) => one !== undefined)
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

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}
