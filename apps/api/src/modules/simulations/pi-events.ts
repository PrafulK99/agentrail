import { formatUsd } from '@agentrail/contracts';

import type { ClassifiedEvent, RowContent } from './session-rendering.js';

/**
 * Pi's grammar, as its stored records actually show it (`pi --mode rpc`,
 * kept live so the default persona can answer it mid-run).
 *
 * Every line is named by its `type`. The image's prompt is answered by a
 * `response`; a turn is `agent_start`, then per model call `turn_start`,
 * `message_start`, many `message_update`s streaming the message a few words
 * a line, `message_end` holding the whole message, the tools it called, and
 * `turn_end`, until `agent_end` and `agent_settled`.
 *
 * A message shows once, whole, from its `message_end`: like Claude Code's
 * messages, it holds blocks -- `thinking`, `text` and `toolCall` -- and one
 * stored line stays one row, so the row shows every block. The streamed
 * pieces are bookkeeping. A tool's result is its `tool_execution_end`, paired
 * with its call by `toolCallId`; Pi then hands the same result to the model
 * as a `toolResult` message, which is bookkeeping. `turn_end` carries the
 * call's tokens and the cost Pi put on it, and is the `usage` row.
 *
 * A model call that failed (a provider refusing the request) ends with
 * `stopReason: "error"` and the provider's words in `errorMessage`.
 */
export function classifyPiEvent(event: unknown): ClassifiedEvent | undefined {
  const type = stringField(event, 'type');
  if (type === undefined) return undefined;

  switch (type) {
    case 'response':
      return responseOf(event);
    case 'message_update':
      return {
        kind: 'meta',
        content: [
          {
            type: 'event',
            text:
              stringField(
                objectField(event, 'assistantMessageEvent'),
                'type',
              ) ?? type,
          },
        ],
      };
    case 'message_end':
      return messageOf(objectField(event, 'message'));
    case 'tool_execution_start':
      // A call `codemode` made from the agent's script, named as Claude Code
      // names it (`mcp__playwright__browser_snapshot`), is a call of its own:
      // it is in no message, and its own result is its `tool_execution_end`
      // (measured on a scheduled run, JobBoard website, 2026-11-21). A call
      // from a message is that message's `toolCall` block already.
      if (stringField(event, 'parentToolCallId') !== undefined)
        return { kind: 'tools', content: [nestedCallOf(event)] };
      return startedOf(event, type);
    case 'tool_execution_update':
      return startedOf(event, type);
    case 'tool_execution_end':
      return { kind: 'tools', content: [resultOf(event)] };
    case 'turn_end':
      return {
        kind: 'usage',
        content: [
          { type: 'event', text: turnOf(objectField(event, 'message')) },
        ],
      };
    default:
      return undefined;
  }
}

/** A tool starting or running: bookkeeping, as its call and result show it. */
function startedOf(
  event: unknown,
  type: 'tool_execution_start' | 'tool_execution_update',
): ClassifiedEvent {
  return {
    kind: 'meta',
    content: [
      {
        type: 'event',
        text: `${stringField(event, 'toolName') ?? 'tool'} ${
          type === 'tool_execution_start' ? 'started' : 'running'
        }`,
      },
    ],
  };
}

/** A nested call: its tool's name as Pi gives it, its arguments as JSON. */
function nestedCallOf(event: unknown): RowContent {
  const callId = stringField(event, 'toolCallId');
  const args =
    typeof event === 'object' && event !== null
      ? (event as Record<string, unknown>)['args']
      : undefined;
  return {
    type: 'call',
    ...(callId === undefined ? {} : { callId }),
    tool: stringField(event, 'toolName') ?? 'tool',
    input: JSON.stringify(args ?? {}),
  };
}

/** Pi's answer to one of the image's commands; a refusal ends the run. */
function responseOf(event: unknown): ClassifiedEvent {
  const command = stringField(event, 'command') ?? 'command';
  if (
    typeof event === 'object' &&
    event !== null &&
    (event as Record<string, unknown>)['success'] === false
  ) {
    return {
      kind: 'msg',
      content: [
        {
          type: 'error',
          text: stringField(event, 'error') ?? `${command} was refused`,
        },
      ],
    };
  }
  return {
    kind: 'meta',
    content: [{ type: 'event', text: `${command} accepted` }],
  };
}

/**
 * A whole message. The agent's own shows its blocks; one Pi gives the agent
 * -- the prompt, a persona reply, the system prompt, a tool's result -- is
 * bookkeeping, as the run, the persona's line and the result's own row show
 * it already.
 */
function messageOf(
  message: Record<string, unknown> | undefined,
): ClassifiedEvent {
  const role = stringOf(message?.['role']);
  if (role !== 'assistant') {
    return {
      kind: 'meta',
      content: [{ type: 'event', text: bookkeepingOf(role) }],
    };
  }
  const blocks = Array.isArray(message?.['content'])
    ? (message['content'] as unknown[])
    : [];
  const content = blocks.flatMap(blockOf);
  const error = stringOf(message?.['errorMessage']);
  if (error !== undefined) content.push({ type: 'error', text: error });

  // The row cannot split, so its most significant block decides its kind: a
  // call, then what the agent said or the error it met, then its reasoning.
  const has = (type: RowContent['type']) =>
    content.some((one) => one.type === type);
  if (has('call')) return { kind: 'tools', content };
  if (has('message') || has('error')) return { kind: 'msg', content };
  if (has('thinking')) return { kind: 'think', content };
  return {
    kind: 'meta',
    content: [{ type: 'event', text: 'empty assistant message' }],
  };
}

function bookkeepingOf(role: string | undefined): string {
  switch (role) {
    case 'user':
      return 'message to the agent';
    case 'system':
      return 'system prompt';
    case 'toolResult':
      return 'tool result to the model';
    case undefined:
    default:
      return `${role ?? 'untyped'} message`;
  }
}

/**
 * One block of the agent's message. A text or reasoning block with nothing
 * in it shows nothing: Gemini sends an empty text block beside its calls,
 * and DeepSeek an empty reasoning block, signed, before every message.
 */
function blockOf(block: unknown): RowContent[] {
  switch (stringField(block, 'type')) {
    case 'text': {
      const text = stringField(block, 'text') ?? '';
      return text === '' ? [] : [{ type: 'message', text }];
    }
    case 'thinking': {
      const text = stringField(block, 'thinking') ?? '';
      return text === '' ? [] : [{ type: 'thinking', text }];
    }
    case 'toolCall': {
      const callId = stringField(block, 'id');
      return [
        {
          type: 'call',
          ...(callId === undefined ? {} : { callId }),
          tool: stringField(block, 'name') ?? 'tool',
          ...inputOf(objectField(block, 'arguments')),
        },
      ];
    }
    case undefined:
    default:
      return [
        {
          type: 'event',
          text: `${stringField(block, 'type') ?? 'untyped'} block`,
        },
      ];
  }
}

/**
 * What a tool returned: its text, marked failed when Pi says the tool
 * failed, and led by the exit code of a command that exited non-zero, as
 * Claude Code writes its own failed results.
 */
function resultOf(event: unknown): RowContent {
  const callId = stringField(event, 'toolCallId');
  const result = objectField(event, 'result');
  const blocks = Array.isArray(result?.['content'])
    ? (result['content'] as unknown[])
    : [];
  const text = blocks
    .flatMap((block) => {
      const one = stringField(block, 'text');
      return one === undefined ? [] : [one];
    })
    .join('\n');
  const exit = numberOf(
    objectField(result, 'structuredContent')?.['exit_code'],
  );
  const exited = exit !== undefined && exit !== 0;
  return {
    type: 'output',
    ...(callId === undefined ? {} : { callId }),
    text: exited
      ? text === ''
        ? `Exit code ${String(exit)}`
        : `Exit code ${String(exit)}\n${text}`
      : text,
    failed:
      (event as Record<string, unknown> | undefined)?.['isError'] === true ||
      exited,
  };
}

/**
 * What a tool was given: on one line, the command, path, URL, query or
 * pattern when it has one, with all of the input beside it when there is more
 * -- a file's new content, a read's range; and otherwise the input as the
 * agent wrote it.
 */
function inputOf(args: Record<string, unknown> | undefined): {
  input: string;
  fullInput?: string;
} {
  if (args === undefined) return { input: '' };
  for (const key of ['command', 'path', 'url', 'query', 'pattern']) {
    const value = args[key];
    if (typeof value !== 'string' || value.length === 0) continue;
    return Object.keys(args).length > 1
      ? { input: value, fullInput: JSON.stringify(args, null, 2) }
      : { input: value };
  }
  return { input: JSON.stringify(args) };
}

/** Why the model call ended, its tokens, and the cost Pi put on it. */
function turnOf(message: Record<string, unknown> | undefined): string {
  const reason = stringOf(message?.['stopReason']);
  const usage = objectField(message, 'usage');
  const cost = numberOf(objectField(usage, 'cost')?.['total']);
  return [
    reason === undefined ? 'turn finished' : `turn finished: ${reason}`,
    tokensOf(usage),
    // Pi prices only the models it knows, and puts 0 on the rest.
    cost === undefined || cost === 0 ? undefined : formatUsd(cost),
  ]
    .filter((one) => one !== undefined)
    .join(' · ');
}

/**
 * Tokens in and out. Pi counts the prompt read from the provider's cache,
 * and the prompt written to it, apart from `input`, so all three are the
 * tokens in, and the cache's share is named.
 */
function tokensOf(
  usage: Record<string, unknown> | undefined,
): string | undefined {
  const input = numberOf(usage?.['input']);
  const output = numberOf(usage?.['output']);
  if (input === undefined || output === undefined) return undefined;
  const read = numberOf(usage?.['cacheRead']);
  const written = numberOf(usage?.['cacheWrite']);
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
