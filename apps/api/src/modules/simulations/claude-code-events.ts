import { formatUsd, SIMULATION_WEB_TOOLS } from '@agentrail/contracts';

import type {
  ClassifiedEvent,
  RenderedKind,
  RowContent,
} from './session-rendering.js';

/**
 * Claude Code's grammar, as its stored records actually show it.
 *
 * Its shape is `type` plus, for `system` and `result`, a `subtype`, and for
 * `assistant` and `user`, a `message.content` array of blocks. Every one of
 * the 160 message events across the stored runs held exactly one block, but
 * the provider's API permits several, so several are handled rather than
 * assumed away -- the row shows all of them and takes its kind from the most
 * significant, because one stored line must stay one row.
 *
 * `system/thinking_tokens` is by far the most common event in a real run: 89
 * of the stored events, and 30 of the 71 in the richest single run. It is a
 * token counter ticking, so it is `meta` and a reader never sees it unless
 * they ask.
 */

interface ContentBlock {
  readonly type?: unknown;
  readonly id?: unknown;
  readonly name?: unknown;
  readonly input?: unknown;
  readonly text?: unknown;
  readonly thinking?: unknown;
  readonly tool_use_id?: unknown;
  readonly content?: unknown;
  readonly is_error?: unknown;
}

/**
 * Tools whose whole purpose is reaching a host, which read as `web`, under
 * the names the product this read path matches gives them.
 */
const WEB_TOOLS: ReadonlyMap<string, string> = new Map([
  ['WebSearch', SIMULATION_WEB_TOOLS.search],
  ['WebFetch', SIMULATION_WEB_TOOLS.fetch],
]);

export function classifyClaudeCodeEvent(
  event: unknown,
): ClassifiedEvent | undefined {
  const type = stringField(event, 'type');
  if (type === undefined) return undefined;

  switch (type) {
    case 'assistant':
    case 'user':
      return fromMessage(event, type);
    case 'system':
      return fromSystem(event);
    case 'result':
      return fromResult(event);
    case 'tool_progress':
      return { kind: 'meta', content: [{ type: 'event', text: type }] };
    default:
      return undefined;
  }
}

function fromMessage(
  event: unknown,
  type: 'assistant' | 'user',
): ClassifiedEvent | undefined {
  const blocks = contentBlocks(event);
  if (blocks === undefined) return undefined;

  // The most significant block decides the row's kind, because the row cannot
  // split: a tool call is what a reader is looking for, then its result, then
  // reasoning, then text.
  const chosen =
    blocks.find((block) => stringOf(block.type) === 'tool_use') ??
    blocks.find((block) => stringOf(block.type) === 'tool_result') ??
    blocks.find((block) => stringOf(block.type) === 'thinking') ??
    blocks[0];
  if (!chosen) {
    return {
      kind: 'meta',
      content: [{ type: 'event', text: `empty ${type} message` }],
    };
  }
  return {
    kind: kindOf(chosen, type),
    content: blocks.map((block) => contentOf(block, type)),
  };
}

function kindOf(block: ContentBlock, type: 'assistant' | 'user'): RenderedKind {
  switch (stringOf(block.type)) {
    case 'tool_use':
      return WEB_TOOLS.has(stringOf(block.name) ?? '') ? 'web' : 'tools';
    // Filed with the call it answers once every row is read.
    case 'tool_result':
      return 'tools';
    case 'thinking':
      return 'think';
    case 'text':
      return type === 'user' ? 'user' : 'msg';
    case undefined:
    default:
      return 'meta';
  }
}

function contentOf(
  block: ContentBlock,
  type: 'assistant' | 'user',
): RowContent {
  const blockType = stringOf(block.type);
  switch (blockType) {
    case 'tool_use':
      return callOf(block);
    case 'tool_result':
      return outputOf(block);
    // Every stored `thinking` block is an EMPTY string with a signature: the
    // provider withholds the text, and there is nothing to show.
    case 'thinking':
      return { type: 'thinking', text: stringOf(block.thinking) ?? '' };
    case 'text':
      return {
        type: type === 'user' ? 'user' : 'message',
        text: stringOf(block.text) ?? '',
      };
    case undefined:
    default:
      return { type: 'event', text: `${blockType ?? 'untyped'} block` };
  }
}

function callOf(block: ContentBlock): RowContent {
  const name = stringOf(block.name) ?? 'tool';
  const id = stringOf(block.id);
  return {
    type: 'call',
    ...(id === undefined ? {} : { callId: id }),
    tool: WEB_TOOLS.get(name) ?? name,
    ...inputOf(block.input),
  };
}

function outputOf(block: ContentBlock): RowContent {
  const id = stringOf(block.tool_use_id);
  const text = outputText(block.content);
  const stored = storedResultOf(text);
  return {
    type: 'output',
    ...(id === undefined ? {} : { callId: id }),
    // A result kept out of the stream shows the preview left in its place.
    text: stored === undefined ? text : previewOf(text),
    failed: block.is_error === true,
    ...(stored === undefined ? {} : { storedResult: stored }),
  };
}

/**
 * What a tool was given: on one line, the command, query, URL, path or
 * pattern when it has one, with all of the input beside it when there is more
 * -- an edit's old and new text, a search's path and glob; and otherwise the
 * input as the agent wrote it.
 */
function inputOf(input: unknown): { input: string; fullInput?: string } {
  if (typeof input !== 'object' || input === null) return { input: '' };
  const record = input as Record<string, unknown>;
  for (const key of ['command', 'query', 'url', 'file_path', 'pattern']) {
    const value = record[key];
    if (typeof value !== 'string' || value.length === 0) continue;
    return Object.keys(record).length > 1
      ? { input: value, fullInput: JSON.stringify(record, null, 2) }
      : { input: value };
  }
  return { input: JSON.stringify(record) };
}

/** A result is a string, or a list of parts of which the text ones are read. */
function outputText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((part: unknown) => {
      const text = stringField(part, 'text');
      return text === undefined ? [] : [text];
    })
    .join('\n');
}

/**
 * Claude Code keeps a result over roughly 2 KB out of its stream: it writes
 * the whole result to a file under its home directory and leaves a preview
 * with the path in the result --
 *
 *   <persisted-output>
 *   Output too large (109.4KB). Full output saved to:
 *   /home/agent/.claude/projects/-workspace/<session>/tool-results/<id>.txt
 *
 *   Preview (first 2KB):
 *   <the first lines of the result>
 *   </persisted-output>
 *
 * The image copies `~/.claude/projects` into the attempt's session files as
 * `projects/`, so the path after `.claude/` is where the full result is
 * stored, and the row shows the preview. A result without the marker is
 * complete as it stands.
 */
const PERSISTED_PATH = /Full output saved to:\s*\S*\/\.claude\/(projects\/\S+)/;

const PREVIEW = /\nPreview[^\n]*:\n([\s\S]*?)\n?<\/persisted-output>/;

function storedResultOf(text: string): string | undefined {
  if (!text.includes('<persisted-output>')) return undefined;
  return PERSISTED_PATH.exec(text)?.[1];
}

function previewOf(text: string): string {
  return PREVIEW.exec(text)?.[1] ?? text;
}

function fromSystem(event: unknown): ClassifiedEvent {
  const subtype = stringField(event, 'subtype');
  const model = stringField(event, 'model');
  const text =
    subtype === 'init' && model !== undefined
      ? `session started with ${model}`
      : `system ${subtype ?? 'event'}`;
  return { kind: 'meta', content: [{ type: 'event', text }] };
}

function fromResult(event: unknown): ClassifiedEvent {
  const subtype = stringField(event, 'subtype');
  const turns = numberField(event, 'num_turns');
  const cost = numberField(event, 'total_cost_usd');
  const parts = [
    subtype,
    turns === undefined ? undefined : `${String(turns)} turns`,
    cost === undefined ? undefined : formatUsd(cost),
  ].filter((part) => part !== undefined);
  return {
    kind: 'usage',
    content: [{ type: 'event', text: parts.join(' · ') || 'result' }],
  };
}

function contentBlocks(event: unknown): ContentBlock[] | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const message = (event as { message?: unknown }).message;
  if (typeof message !== 'object' || message === null) return undefined;
  const content = (message as { content?: unknown }).content;
  return Array.isArray(content) ? (content as ContentBlock[]) : undefined;
}

function stringField(event: unknown, key: string): string | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  return stringOf((event as Record<string, unknown>)[key]);
}

function numberField(event: unknown, key: string): number | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const value = (event as Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
