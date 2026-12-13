import { SIMULATION_WEB_TOOLS } from '@agentrail/contracts';

import type {
  CallTimes,
  ClassifiedEvent,
  RowContent,
} from './session-rendering.js';

/**
 * The grammar of an agent kept live through the Agent Client Protocol:
 * JSON-RPC lines with no `type`, `session/update` notifications each holding
 * one `update` named by its `sessionUpdate`, and the answers to the image's
 * own requests. The protocol is shared, so Antigravity, Grok Build and
 * OpenClaw read through it as Cursor's `agent acp` does; a request outside
 * the protocol (Grok Build's `_x.ai/ask_user_question`) is a `meta` row named
 * by its method, and the persona's own line says what was asked.
 */
export function acpGrammar(): (event: unknown) => ClassifiedEvent | undefined {
  const calls: AcpCalls = new Map();
  return (event) => classifyAcpEvent(event, calls);
}

/**
 * A line of an agent kept live through the Agent Client Protocol (Cursor's
 * `agent acp`, Antigravity's `agy acp`, Grok Build's `grok agent stdio`,
 * OpenClaw's `openclaw acp`).
 *
 * Cursor streams what it says and its reasoning a few words a line
 * (`agent_message_chunk`, `agent_thought_chunk`) and never prints either
 * whole, so each line is a `piece`, and the pieces next to each other are
 * joined into one message when the session renders.
 *
 * A tool call is `tool_call` and then `tool_call_update`s under one
 * `toolCallId`. What the tool was given is `rawInput`, which the first line
 * sometimes holds and sometimes leaves empty for an update to fill in (an
 * edit: "Edit File", then the path), so the call shows on the line that first
 * holds it. What came back is on the update whose `status` is `completed` or
 * `failed`. Updates that hold neither are bookkeeping.
 *
 * The answer to the image's prompt says only why the turn stopped: unlike
 * `agent --print`'s `result`, it reports no tokens.
 */
export function classifyAcpEvent(
  event: unknown,
  calls: AcpCalls,
): ClassifiedEvent | undefined {
  const method = stringField(event, 'method');
  if (method === undefined) return answerOf(event);
  if (method !== 'session/update') {
    return { kind: 'meta', content: [{ type: 'event', text: method }] };
  }
  const update = objectField(objectField(event, 'params'), 'update');
  const name = stringField(update, 'sessionUpdate') ?? 'session/update';

  switch (name) {
    case 'agent_message_chunk':
      return {
        kind: 'msg',
        content: [{ type: 'message', text: chunkText(update) }],
        piece: 'message',
      };
    case 'agent_thought_chunk':
      return {
        kind: 'think',
        content: [{ type: 'thinking', text: chunkText(update) }],
        piece: 'thinking',
      };
    case 'user_message_chunk':
      return {
        kind: 'meta',
        content: [{ type: 'event', text: 'message to the agent' }],
      };
    case 'tool_call':
    case 'tool_call_update':
      return fromAcpToolCall(update, name, calls);
    default:
      return { kind: 'meta', content: [{ type: 'event', text: name }] };
  }
}

/**
 * Cursor's answer to one of the image's requests: why a turn stopped, or a
 * refusal, which ends the run and so is shown in the focused view.
 */
function answerOf(event: unknown): ClassifiedEvent | undefined {
  const id =
    typeof event === 'object' && event !== null
      ? (event as Record<string, unknown>)['id']
      : undefined;
  if (typeof id !== 'number' && typeof id !== 'string') return undefined;
  const error = objectField(event, 'error');
  if (error !== undefined) {
    return {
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
  const stopped = stringField(objectField(event, 'result'), 'stopReason');
  return {
    kind: 'meta',
    content: [
      {
        type: 'event',
        text:
          stopped === undefined
            ? `answer to request ${String(id)}`
            : `turn stopped: ${stopped}`,
      },
    ],
  };
}

function chunkText(update: Record<string, unknown> | undefined): string {
  return stringField(objectField(update, 'content'), 'text') ?? '';
}

/**
 * The tool kinds `agent acp` reports, under the names the rows give them
 * whichever way Cursor was recorded: a command is a `shell` call, as
 * `agent --print` named it. `search` is a search of the workspace's files
 * ("Find"), which must not read as the web search the rows call `search`, so
 * it is named for its title. `fetch` is the protocol's kind for retrieving
 * from outside the workspace, and reads as `web`. A kind not listed keeps its
 * own name.
 */
const ACP_TOOLS: ReadonlyMap<string, string> = new Map([
  ['execute', 'shell'],
  ['search', 'find'],
  ['fetch', SIMULATION_WEB_TOOLS.fetch],
]);

/** What a tool call's first line said, by its `toolCallId`. */
interface AcpCall {
  /** Its kind's name, until its input shows it is an MCP call. */
  tool: string;
  /** Grok Build's own name for the tool (`_meta['x.ai/tool'].name`), from the call's first line. */
  readonly grokTool: string | undefined;
  /** Whether a row has shown the call yet. */
  shown: boolean;
}

/**
 * A run's tool calls so far: the kind is on a call's first line only, and
 * the line that holds its input may be a later one.
 */
export type AcpCalls = Map<string, AcpCall>;

function fromAcpToolCall(
  update: Record<string, unknown> | undefined,
  name: 'tool_call' | 'tool_call_update',
  calls: AcpCalls,
): ClassifiedEvent {
  const callId = stringOf(update?.['toolCallId']);
  const correlation = callId === undefined ? {} : { callId };
  const call = acpCallOf(update, callId, calls);
  const status = stringOf(update?.['status']);
  const content: RowContent[] = [];
  const rawInput = objectField(update, 'rawInput');
  if (
    !call.shown &&
    rawInput !== undefined &&
    Object.keys(rawInput).length > 0
  ) {
    call.shown = true;
    const mcp = mcpToolOf(
      rawInput,
      stringField(
        objectField(objectField(update, '_meta'), 'x.ai/tool'),
        'name',
      ) ?? call.grokTool,
    );
    if (mcp !== undefined) call.tool = mcp.tool;
    content.push({
      type: 'call',
      ...correlation,
      tool: call.tool,
      ...(mcp === undefined ? inputOf(rawInput) : { input: mcp.input }),
    });
  }
  if (status === 'completed' || status === 'failed') {
    content.push({ ...acpOutputOf(update, status), ...correlation });
  }
  if (content.length > 0) {
    return {
      kind: call.tool === SIMULATION_WEB_TOOLS.fetch ? 'web' : 'tools',
      content,
    };
  }
  return {
    kind: 'meta',
    content: [
      {
        type: 'event',
        text: [name, stringOf(update?.['title']), status]
          .filter((part) => part !== undefined)
          .join(' '),
      },
    ],
  };
}

/**
 * Which call a line belongs to, by its `toolCallId`. The protocol's lines
 * carry no time of their own, so a call ran from the runner's reading of its
 * first line, which may show nothing, to the one that completed it.
 */
export function acpCallTimes(event: unknown): CallTimes | undefined {
  if (stringField(event, 'method') !== 'session/update') return undefined;
  const update = objectField(objectField(event, 'params'), 'update');
  const name = stringField(update, 'sessionUpdate');
  if (name !== 'tool_call' && name !== 'tool_call_update') return undefined;
  const callId = stringOf(update?.['toolCallId']);
  return callId === undefined
    ? undefined
    : { callId, startedMs: null, completedMs: null };
}

/** The call a line belongs to, remembered from its first line. */
function acpCallOf(
  update: Record<string, unknown> | undefined,
  callId: string | undefined,
  calls: AcpCalls,
): AcpCall {
  const known = callId === undefined ? undefined : calls.get(callId);
  if (known !== undefined) return known;
  // Grok Build leaves the protocol's `kind` off a call's first line and puts
  // its own there, under `_meta`, in the same words (`execute`, `edit`, …).
  const kind =
    stringOf(update?.['kind']) ??
    stringField(objectField(objectField(update, '_meta'), 'x.ai/tool'), 'kind');
  const call: AcpCall = {
    tool:
      (kind === undefined ? undefined : ACP_TOOLS.get(kind)) ?? kind ?? 'tool',
    grokTool: stringField(
      objectField(objectField(update, '_meta'), 'x.ai/tool'),
      'name',
    ),
    shown: false,
  };
  if (callId !== undefined) calls.set(callId, call);
  return call;
}

/**
 * An MCP tool call, written as Claude Code names one (`mcp__<server>__<tool>`,
 * its arguments as JSON) so every reader of a record reads one form. Each
 * client names it in its own input, measured on scheduled runs (JobBoard
 * website, 2026-11-21):
 *
 * - Cursor (`agent acp`, and `agent --print`'s `mcpToolCall`): `{
 *   providerIdentifier: "playwright", toolName: "browser_navigate", args }`;
 * - Grok Build (its `use_tool`): `{ tool_name: "playwright__browser_navigate",
 *   tool_input }`, the server and tool joined by "__".
 *
 * Undefined for any other call.
 */
export function mcpToolOf(
  rawInput: Record<string, unknown>,
  grokTool: string | undefined,
): { readonly tool: string; readonly input: string } | undefined {
  const provider = stringOf(rawInput['providerIdentifier']);
  const toolName = stringOf(rawInput['toolName']);
  if (provider !== undefined && toolName !== undefined)
    return {
      tool: `mcp__${provider}__${toolName}`,
      input: JSON.stringify(rawInput['args'] ?? {}),
    };
  // Only Grok's own `use_tool` names an MCP tool so; another tool's input
  // with a `tool_name` is the model's words, never a server's call.
  if (grokTool !== 'use_tool') return undefined;
  const joined = /^(.+?)__(.+)$/u.exec(stringOf(rawInput['tool_name']) ?? '');
  if (joined?.[1] !== undefined && joined[2] !== undefined)
    return {
      tool: `mcp__${joined[1]}__${joined[2]}`,
      input: JSON.stringify(rawInput['tool_input'] ?? {}),
    };
  return undefined;
}

/**
 * What came back: a command's own output, with its exit code leading when it
 * exited non-zero, as `agent --print` reported a failed command; the text an
 * update holds; or what the tool reported, as it reported it. An edit's
 * changes are in the attempt's own diff.
 */
function acpOutputOf(
  update: Record<string, unknown> | undefined,
  status: 'completed' | 'failed',
): Omit<Extract<RowContent, { type: 'output' }>, 'callId'> {
  const raw = objectField(update, 'rawOutput');
  const code = numberOf(raw?.['exitCode']);
  const failed = status === 'failed' || (code !== undefined && code !== 0);
  // Grok Build's MCP result: what the server returned, as it returned it.
  const served =
    stringOf(raw?.['type']) === 'MCP'
      ? stringField(objectField(raw, 'output'), 'OkayOutput')
      : undefined;
  const printed =
    served !== undefined
      ? served
      : raw !== undefined && ('stdout' in raw || 'stderr' in raw)
        ? [stringOf(raw['stdout']), stringOf(raw['stderr'])]
            .filter((one) => one !== undefined && one !== '')
            .join('\n')
        : (textOf(update?.['content']) ??
          (raw === undefined ? '' : JSON.stringify(raw)));
  return {
    type: 'output',
    text:
      failed && code !== undefined
        ? printed === ''
          ? `Exit code ${String(code)}`
          : `Exit code ${String(code)}\n${printed}`
        : printed,
    failed,
  };
}

/** The text blocks of an update's `content`, when it holds any. */
function textOf(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const texts = content.flatMap((block: unknown) => {
    const text = stringField(objectField(block, 'content'), 'text');
    return text === undefined ? [] : [text];
  });
  return texts.length === 0 ? undefined : texts.join('\n');
}

/**
 * What a tool was given: on one line, the command, pattern, search term,
 * URL or path when it has one (Grok Build names a file `file_path` and a
 * folder `target_directory`), with all of the input beside it when there is
 * more; and otherwise the input as the agent wrote it.
 */
export function inputOf(args: Record<string, unknown> | undefined): {
  input: string;
  fullInput?: string;
} {
  if (args === undefined) return { input: '' };
  for (const key of [
    'command',
    'pattern',
    'searchTerm',
    'url',
    'path',
    'file_path',
    'target_directory',
  ]) {
    const value = args[key];
    if (typeof value !== 'string' || value.length === 0) continue;
    return Object.keys(args).length > 1
      ? { input: value, fullInput: JSON.stringify(args, null, 2) }
      : { input: value };
  }
  return { input: JSON.stringify(args) };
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
