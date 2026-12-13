import { SIMULATION_WEB_TOOLS } from '@agentrail/contracts';

import type {
  CallTimes,
  ClassifiedEvent,
  RowContent,
} from './session-rendering.js';

type Call = Extract<RowContent, { type: 'call' }>;

/**
 * Codex's grammar, as its stored records actually show it.
 *
 * It shares nothing with Claude Code's shape. Events are `thread.started`,
 * `turn.started`, `item.started`, `item.completed`, `turn.completed` and
 * `turn.failed`, and the work is in `item`, keyed by `item.id` and typed by
 * `item.type`.
 *
 * The pairing differs too, and that difference is why a renderer exists rather
 * than a normalised record. Claude Code pairs a call in one event with its
 * result in another, by an id the call minted. Codex pairs `item.started` with
 * `item.completed` under the same `item.id`, and the completed item carries
 * the whole result -- so the two agents are asked the same question and give
 * structurally incompatible answers. A web search and a file change arrive
 * done, as one item: a file change shows the call and whether it worked, a
 * search only the call, as its stream carries nothing more.
 *
 * `error` is the one place this diverges from the product being matched.
 * Codex emits `{"type":"error","message":…}` for provider trouble it is
 * retrying through, and the eleven-type vocabulary has no `error`. Execution
 * errors belong in the focused view and `meta` is not focused, so these are
 * `msg` rows that show the error.
 *
 * That is `codex exec --json`, how a run launched Codex until the default
 * persona needed to answer it mid-run. Since then a run keeps Codex live
 * through `codex app-server` instead, whose lines are JSON-RPC: notifications
 * named by `method` -- `item/started` and `item/completed` with the same items
 * in camelCase (`agentMessage`, `commandExecution`, `fileChange`,
 * `webSearch`), `turn/completed`, `thread/tokenUsage/updated` -- and the
 * answers to the image's own requests, which carry an `id` and no `type`. A
 * line is read by the shape it has, so a run recorded either way reads the
 * same. See `classifyCodexServerEvent`.
 */

export function classifyCodexEvent(
  event: unknown,
): ClassifiedEvent | undefined {
  const type = stringField(event, 'type');
  if (type === undefined) return classifyCodexServerEvent(event);

  switch (type) {
    case 'item.started':
    case 'item.completed':
      return fromItem(event, type);
    case 'thread.started':
    case 'turn.started':
      return { kind: 'meta', content: [{ type: 'event', text: type }] };
    case 'turn.completed':
      return {
        kind: 'usage',
        content: [{ type: 'event', text: usageOf(event) ?? type }],
      };
    case 'turn.failed':
      return {
        kind: 'msg',
        content: [
          {
            type: 'error',
            text: stringField(objectField(event, 'error'), 'message') ?? type,
          },
        ],
      };
    case 'error':
      return {
        kind: 'msg',
        content: [
          { type: 'error', text: stringField(event, 'message') ?? type },
        ],
      };
    default:
      return undefined;
  }
}

function fromItem(
  event: unknown,
  type: 'item.started' | 'item.completed',
): ClassifiedEvent | undefined {
  const item = objectField(event, 'item');
  if (item === undefined) return undefined;

  const itemType = stringOf(item['type']);
  switch (itemType) {
    case 'agent_message':
      return {
        kind: 'msg',
        content: [{ type: 'message', text: stringOf(item['text']) ?? '' }],
      };
    case 'reasoning':
      return {
        kind: 'think',
        content: [{ type: 'thinking', text: stringOf(item['text']) ?? '' }],
      };
    case 'error':
      return {
        kind: 'msg',
        content: [{ type: 'error', text: stringOf(item['message']) ?? '' }],
      };
    case 'command_execution':
      return { kind: 'tools', content: [commandOf(item, type)] };
    case 'file_change':
    case 'web_search':
      // Codex reports both once they are done. A start, where a version sends
      // one, is bookkeeping, so the call shows once.
      return type === 'item.started'
        ? {
            kind: 'meta',
            content: [{ type: 'event', text: `${itemType} started` }],
          }
        : itemType === 'web_search'
          ? { kind: 'web', content: [webCallOf(item)] }
          : { kind: 'tools', content: patchOf(item) };
    case undefined:
    default:
      return {
        kind: 'meta',
        content: [{ type: 'event', text: itemType ?? 'untyped item' }],
      };
  }
}

/**
 * A line of `codex app-server`: a notification named by its `method`, or the
 * answer to one of the image's requests (starting the thread, a turn).
 *
 * A message, a reasoning summary and a command's output stream in as
 * `…/delta` notifications before the item completes, and the completed item
 * holds all of it, so each item shows once, whole, from its completion; the
 * pieces are bookkeeping. The prompt and each persona reply the image gave
 * Codex come back as a `userMessage` item, which is bookkeeping too: the run
 * already shows the prompt, and the persona's own line shows the reply.
 */
function classifyCodexServerEvent(event: unknown): ClassifiedEvent | undefined {
  const method = stringField(event, 'method');
  if (method === undefined) return answerOf(event);
  const params = objectField(event, 'params');

  switch (method) {
    case 'item/started':
    case 'item/completed':
      return fromServerItem(params, method);
    case 'thread/tokenUsage/updated':
      return {
        kind: 'usage',
        content: [{ type: 'event', text: lastUsageOf(params) ?? method }],
      };
    case 'turn/completed': {
      const turn = objectField(params, 'turn');
      return stringOf(turn?.['status']) === 'failed'
        ? {
            kind: 'msg',
            content: [
              {
                type: 'error',
                text:
                  stringField(objectField(turn, 'error'), 'message') ?? method,
              },
            ],
          }
        : { kind: 'meta', content: [{ type: 'event', text: method }] };
    }
    case 'error':
      return {
        kind: 'msg',
        content: [
          {
            type: 'error',
            text:
              stringField(objectField(params, 'error'), 'message') ?? method,
          },
        ],
      };
    default:
      return { kind: 'meta', content: [{ type: 'event', text: method }] };
  }
}

/**
 * Codex's answer to one of the image's requests. A refusal is shown in the
 * focused view, as Codex's other errors are: the run cannot go on after one.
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

function fromServerItem(
  params: Record<string, unknown> | undefined,
  method: 'item/started' | 'item/completed',
): ClassifiedEvent | undefined {
  const item = objectField(params, 'item');
  if (item === undefined) return undefined;
  const itemType = stringOf(item['type']);
  const done = method === 'item/completed';

  // A command is the call when it starts, as `codex exec` prints it.
  if (itemType === 'commandExecution') {
    return {
      kind: 'tools',
      content: [
        serverCommandOf(item, done ? 'item.completed' : 'item.started'),
      ],
    };
  }
  // An MCP call is the call when it starts and its output when it completes.
  if (itemType === 'mcpToolCall')
    return { kind: 'tools', content: [mcpCallOf(item, done)] };
  const completed = done ? completedItem(item, itemType) : undefined;
  if (completed !== undefined) return completed;
  const what =
    itemType === 'userMessage'
      ? 'message to the agent'
      : (itemType ?? 'untyped item');
  return {
    kind: 'meta',
    content: [
      { type: 'event', text: `${what} ${done ? 'completed' : 'started'}` },
    ],
  };
}

/** A completed item with something to show; undefined for bookkeeping. */
function completedItem(
  item: Record<string, unknown>,
  itemType: string | undefined,
): ClassifiedEvent | undefined {
  switch (itemType) {
    case 'agentMessage':
      return {
        kind: 'msg',
        content: [{ type: 'message', text: stringOf(item['text']) ?? '' }],
      };
    case 'reasoning':
      return {
        kind: 'think',
        content: [{ type: 'thinking', text: reasoningOf(item) }],
      };
    case 'fileChange':
      return { kind: 'tools', content: patchOf(item) };
    case 'webSearch': {
      const call = webCallOf(item);
      return {
        kind: 'web',
        content: [
          call.tool === SIMULATION_WEB_TOOLS.search
            ? { ...call, ...queriesOf(objectField(item, 'action')) }
            : call,
        ],
      };
    }
    case undefined:
    default:
      return undefined;
  }
}

/**
 * What Codex showed of its reasoning: its summary, then the reasoning itself,
 * either of which is empty where the provider withholds it.
 */
function reasoningOf(item: Record<string, unknown>): string {
  return [item['summary'], item['content']]
    .flatMap((list) => (Array.isArray(list) ? (list as unknown[]) : []))
    .filter((one): one is string => typeof one === 'string')
    .join('\n');
}

/**
 * A command, as `codex app-server` names its fields: the same call and output
 * as `codex exec` prints, from `aggregatedOutput` and `exitCode`.
 */
function serverCommandOf(
  item: Record<string, unknown>,
  type: 'item.started' | 'item.completed',
): RowContent {
  return commandOf(
    {
      ...item,
      aggregated_output: item['aggregatedOutput'],
      exit_code: item['exitCode'],
    },
    type,
  );
}

/**
 * An MCP tool call, as `codex app-server` names it (`mcpToolCall`, with its
 * `server`, `tool`, `arguments` and `result`), written as Claude Code names
 * one, `mcp__<server>__<tool>` with its arguments as JSON, so every reader of
 * a record reads one form. What came back is the result's own text, from the
 * server; failed when the item's status says so, it carries an error, or the
 * result says `isError`.
 * Measured on a scheduled run (Codex, JobBoard website, 2026-11-21).
 */
function mcpCallOf(item: Record<string, unknown>, done: boolean): RowContent {
  const callId = stringOf(item['id']);
  const correlation = callId === undefined ? {} : { callId };
  if (!done)
    return {
      type: 'call',
      ...correlation,
      tool: `mcp__${stringOf(item['server']) ?? ''}__${stringOf(item['tool']) ?? ''}`,
      input: JSON.stringify(item['arguments'] ?? {}),
    };
  const error = objectField(item, 'error');
  const result = objectField(item, 'result');
  const content = result?.['content'];
  const texts = Array.isArray(content)
    ? (content as unknown[]).flatMap((block) => {
        const text = stringField(block, 'text');
        return text === undefined ? [] : [text];
      })
    : [];
  return {
    type: 'output',
    ...correlation,
    text:
      error === undefined
        ? texts.join('\n')
        : (stringOf(error['message']) ?? JSON.stringify(error)),
    // `isError` is the MCP result's own flag for a tool that failed.
    failed:
      stringOf(item['status']) === 'failed' ||
      error !== undefined ||
      result?.['isError'] === true,
  };
}

/** The tokens of the model call just made, as `codex app-server` counts them. */
function lastUsageOf(
  params: Record<string, unknown> | undefined,
): string | undefined {
  const last = objectField(objectField(params, 'tokenUsage'), 'last');
  const input = numberOf(last?.['inputTokens']);
  const output = numberOf(last?.['outputTokens']);
  if (input === undefined || output === undefined) return undefined;
  return `${input.toLocaleString('en-US')} tokens in · ${output.toLocaleString('en-US')} out`;
}

/**
 * A command is the call when it starts and its output when it completes. A
 * started item's output is empty by construction, so the completed one is the
 * row that carries what came back; `failed` is the item's own status, never
 * guessed from its exit code.
 */
function commandOf(
  item: Record<string, unknown>,
  type: 'item.started' | 'item.completed',
): RowContent {
  const callId = stringOf(item['id']);
  const correlation = callId === undefined ? {} : { callId };
  return type === 'item.started'
    ? {
        type: 'call',
        ...correlation,
        tool: 'shell',
        input: stringOf(item['command']) ?? '',
      }
    : {
        type: 'output',
        ...correlation,
        text: printedBy(item),
        failed: stringOf(item['status']) === 'failed',
      };
}

/**
 * What a command printed. A failed one leads with its exit code, as Claude
 * Code writes its own failed results, so one that printed nothing still says
 * how it ended.
 */
function printedBy(item: Record<string, unknown>): string {
  const printed = stringOf(item['aggregated_output']) ?? '';
  const code = numberOf(item['exit_code']);
  if (stringOf(item['status']) !== 'failed' || code === undefined) {
    return printed;
  }
  const exit = `Exit code ${String(code)}`;
  return printed === '' ? exit : `${exit}\n${printed}`;
}

/**
 * A search, or a page Codex opened, done: the call alone. The stream carries
 * no result and no status for either; what came back is in Codex's own
 * session file, which the record keeps. An opened page is a fetch of its URL,
 * which Codex also puts in `query`.
 */
function webCallOf(item: Record<string, unknown>): Call {
  const callId = stringOf(item['id']);
  const action = objectField(item, 'action');
  const url = stringOf(action?.['url']);
  return {
    type: 'call',
    ...(callId === undefined ? {} : { callId }),
    ...(isOpenedPage(stringOf(action?.['type'])) && url !== undefined
      ? { tool: SIMULATION_WEB_TOOLS.fetch, input: url }
      : {
          tool: SIMULATION_WEB_TOOLS.search,
          input: stringOf(item['query']) ?? '',
        }),
  };
}

/**
 * When Codex says an item ran, from one of its lines, by the item's id.
 * `codex app-server` puts `startedAtMs` and `completedAtMs` inside the item
 * in newer versions and beside it in older ones, and stamps every
 * notification `emittedAtMs`, which stands for a start or an end the line
 * does not give. `codex exec` prints no times: its lines name the item only.
 */
export function codexCallTimes(event: unknown): CallTimes | undefined {
  const type = stringField(event, 'type');
  if (type === undefined) return serverCallTimes(event);
  if (type !== 'item.started' && type !== 'item.completed') return undefined;
  const callId = stringOf(objectField(event, 'item')?.['id']);
  return callId === undefined
    ? undefined
    : { callId, startedMs: null, completedMs: null };
}

/** `codex app-server`'s times for an item, from one notification. */
function serverCallTimes(event: unknown): CallTimes | undefined {
  const method = stringField(event, 'method');
  if (method !== 'item/started' && method !== 'item/completed')
    return undefined;
  const params = objectField(event, 'params');
  const item = objectField(params, 'item');
  const callId = stringOf(item?.['id']);
  if (callId === undefined) return undefined;
  // Inside the item in newer versions, beside it in older ones.
  const timeOf = (key: string) =>
    numberField(item, key) ?? numberField(params, key) ?? null;
  const emitted = numberField(event, 'emittedAtMs') ?? null;
  const started = timeOf('startedAtMs');
  return method === 'item/started'
    ? { callId, startedMs: started ?? emitted, completedMs: null }
    : {
        callId,
        startedMs: started,
        completedMs: timeOf('completedAtMs') ?? emitted,
      };
}

/** A page Codex opened: `codex exec` names it `open_page`, the app-server `openPage`. */
function isOpenedPage(type: string | undefined): boolean {
  return type === 'open_page' || type === 'openPage';
}

/**
 * The app-server runs several searches as one item, and its `query` is then
 * Codex's own shortening of them, cut with `...`; each search in full is in
 * the action's `queries`.
 */
function queriesOf(action: Record<string, unknown> | undefined): {
  fullInput?: string;
} {
  const queries = Array.isArray(action?.['queries'])
    ? action['queries'].filter((one) => typeof one === 'string')
    : [];
  return queries.length > 1 ? { fullInput: queries.join('\n') } : {};
}

/**
 * A patch, done: the call, and an output that says only whether it worked.
 * Its changes are in the attempt's own diff.
 */
function patchOf(item: Record<string, unknown>): RowContent[] {
  const callId = stringOf(item['id']);
  const correlation = callId === undefined ? {} : { callId };
  return [
    {
      type: 'call',
      ...correlation,
      tool: 'apply_patch',
      input: changesOf(item),
    },
    {
      type: 'output',
      ...correlation,
      text: '',
      failed: stringOf(item['status']) === 'failed',
    },
  ];
}

/** Which files a patch changed and how, one per line. */
function changesOf(item: Record<string, unknown>): string {
  const changes = Array.isArray(item['changes']) ? item['changes'] : [];
  return changes
    .map((change: unknown) =>
      [
        // `codex exec` writes the kind as a word, the app-server as `{type}`.
        stringField(change, 'kind') ??
          stringField(objectField(change, 'kind'), 'type'),
        stringField(change, 'path'),
      ]
        .filter((part) => part !== undefined)
        .join(' '),
    )
    .join('\n');
}

/** Tokens in and out, as the turn reported them. */
function usageOf(event: unknown): string | undefined {
  const usage = objectField(event, 'usage');
  const input = numberOf(usage?.['input_tokens']);
  const output = numberOf(usage?.['output_tokens']);
  if (input === undefined || output === undefined) return undefined;
  return `${input.toLocaleString('en-US')} tokens in · ${output.toLocaleString('en-US')} out`;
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
