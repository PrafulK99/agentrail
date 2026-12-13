import {
  simulationScenarioRunResponseSchema,
  type ConversationViewItem,
} from '@agentrail/contracts';

import { InvariantViolationError } from '../../errors/index.js';
import type { AgentTool } from '../agent-tools/definition.js';
import type { ConversationEvent, EventOf } from './repository.js';
import { SCENARIO_KIND_WORDS, SURFACE_WORDS } from './words.js';

/**
 * Events become what the browser shows; nothing else leaves the
 * API. Tool calls and results, thinking, costs, stops and compaction stay
 * inside it, except a chart the check accepted, which its result carries and
 * which therefore follows its reply's text.
 */
export function viewOf(
  events: readonly ConversationEvent[],
  /** The text of each question a failed answer may be retried with. */
  questions: ReadonlyMap<string, string>,
  /** The run-now cards the results among `events` answer, read on their own. */
  runCards: readonly EventOf<'approval_card'>[],
  /** The application's catalog: Core's tools and its extensions'. */
  tools: readonly AgentTool[],
): ConversationViewItem[] {
  const runCardOf = new Map(
    runCards.map((card) => [card.payload.toolUseId, card.id] as const),
  );
  return events.flatMap((event): ConversationViewItem[] => {
    switch (event.kind) {
      case 'question':
        return [{ kind: 'question', id: event.id, text: event.payload.text }];
      case 'model_reply': {
        const text = event.payload.content
          .flatMap((block) =>
            block.type === 'text' && typeof block.text === 'string'
              ? [block.text]
              : [],
          )
          .join('\n\n');
        return text === '' ? [] : [{ kind: 'answer_text', id: event.id, text }];
      }
      case 'approval_card':
        return [cardOf(event, tools)];
      case 'decision':
        return [
          {
            kind: 'decision',
            cardId: event.payload.cardId,
            approved: event.payload.approved,
          },
        ];
      case 'answer_ended': {
        if (event.payload.outcome !== 'failed')
          return [
            { kind: 'ended', id: event.id, outcome: event.payload.outcome },
          ];
        const retryText = questions.get(event.payload.questionId);
        if (retryText === undefined)
          throw new InvariantViolationError(
            'A failed answer was read without its question',
          );
        return [{ kind: 'ended', id: event.id, outcome: 'failed', retryText }];
      }
      case 'rating':
        return [
          {
            kind: 'rating',
            answerId: event.payload.answerId,
            value: event.payload.value,
          },
        ];
      case 'tool_result':
        return [
          ...changeOf(event, tools),
          ...chartOf(event),
          ...cardRunOf(event, runCardOf.get(event.payload.toolUseId)),
        ];
      case 'stop':
      case 'cost':
      case 'deleted':
      case 'compaction':
        return [];
    }
  });
}

/**
 * A change made with no card while auto-approve was on: shown as
 * done, with what it changed, the way its card would have shown it.
 */
function changeOf(
  event: Extract<ConversationEvent, { kind: 'tool_result' }>,
  tools: readonly AgentTool[],
): ConversationViewItem[] {
  const change = event.payload.change;
  if (change === undefined) return [];
  return [
    {
      kind: 'change',
      id: event.id,
      title: titleOf(tools, change.tool),
      ...namedFields(change),
    },
  ];
}

/** A chart the check accepted: only its result carries one. */
function chartOf(
  event: Extract<ConversationEvent, { kind: 'tool_result' }>,
): ConversationViewItem[] {
  return event.payload.chart === undefined
    ? []
    : [{ kind: 'chart', id: event.id, chart: event.payload.chart }];
}

/** The question ids whose text the view needs: failed answers'. */
export function retriedQuestionIds(
  events: readonly ConversationEvent[],
): string[] {
  return events.flatMap((event) =>
    event.kind === 'answer_ended' && event.payload.outcome === 'failed'
      ? [event.payload.questionId]
      : [],
  );
}

function cardOf(
  event: Extract<ConversationEvent, { kind: 'approval_card' }>,
  tools: readonly AgentTool[],
): ConversationViewItem {
  return {
    kind: 'card',
    id: event.id,
    title: titleOf(tools, event.payload.tool),
    ...(event.payload.names === undefined
      ? namedFields(event.payload)
      : {
          // A run-now card names what runs; the ids stay in its input. A run
          // that preinstalls the product's MCP servers says so, because it
          // does not run as a scheduled run does.
          fields: [
            { label: 'Scenario', value: event.payload.names.scenario },
            { label: 'Agent model', value: event.payload.names.agentModel },
            ...(event.payload.input.mcpSetting === 'preinstalled'
              ? [{ label: 'MCP server', value: 'Preinstalled' }]
              : []),
          ],
        }),
    ...(event.payload.spend === undefined
      ? {}
      : { spend: event.payload.spend }),
  };
}

/** The ids of the calls the results among `events` answer. */
export function answeredCallIds(
  events: readonly ConversationEvent[],
): string[] {
  return events.flatMap((event) =>
    event.kind === 'tool_result' ? [event.payload.toolUseId] : [],
  );
}

/**
 * What an approved run-now card's saved result says: the run it
 * started, or why nothing ran. A started run's result is the handler's
 * summary, a blank line, then the launch's JSON, which names its one run.
 */
function cardRunOf(
  event: Extract<ConversationEvent, { kind: 'tool_result' }>,
  cardId: string | undefined,
): ConversationViewItem[] {
  if (cardId === undefined) return [];
  const { ok, content } = event.payload;
  if (!ok)
    return [
      { kind: 'card_run', cardId, run: { kind: 'not_run', reason: content } },
    ];
  const launched = simulationScenarioRunResponseSchema.parse(
    JSON.parse(content.slice(content.indexOf('\n\n') + 2)),
  );
  const [run] = launched.runs;
  if (run === undefined)
    throw new InvariantViolationError('A run now started no run');
  return [{ kind: 'card_run', cardId, run: { kind: 'started', id: run.id } }];
}

/** Fields no card shows: the workspace is the person's own. */
const HIDDEN_FIELDS: ReadonlySet<string> = new Set(['workspaceId']);

/**
 * The tools whose cards carry labels for their ids and keys (card-facts.ts),
 * and the name each such field shows under: what it points at, by its name.
 * Another tool's card keeps "Topic id" over an id, so no label promises a
 * name it does not show.
 */
const LABELLED_TOOLS: ReadonlySet<string> = new Set([
  'simulations_create_scenario',
  'simulations_update_scenario',
  'evaluations_create_workflow',
  'brand_add_competitor',
]);
const NAMED_FIELDS: Readonly<Record<string, string>> = {
  topicId: 'topic',
  workflowId: 'workflow',
  agentModelIds: 'agentModels',
  productKey: 'product',
  competitorKey: 'competitor',
  competesWithEntityId: 'competesWith',
};

/** Closed values said as the app's pages say them, by tool and field. */
const WORDS: Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, string>>>>>
> = {
  simulations_create_scenario: { kind: SCENARIO_KIND_WORDS },
  simulations_update_scenario: { kind: SCENARIO_KIND_WORDS },
  evaluations_create_workflow: { surfaces: SURFACE_WORDS },
};

/**
 * Held out hides a scenario from every list in the app (2026-11-21), which
 * a bare "Yes" never said: on prod two scenarios the chat made held out
 * could not be found (2026-11-26).
 */
const HELD_OUT = 'Yes — hidden in the app and left out of scheduled runs';
const SCENARIO_WRITES: ReadonlySet<string> = new Set([
  'simulations_create_scenario',
  'simulations_update_scenario',
]);

/**
 * A card's fields in the person's words: its record named first ("Scenario":
 * the ask it edits), ids and keys by the names of what they point at, closed
 * values as the pages say them, and no workspace id, so nobody approves a
 * change shown as bare ids ("Tag ids None → 01a19fcb-…"). What changed is
 * decided on the values themselves, never their names: two workflows of one
 * job share a title, and a move between them must still show.
 */
function namedFields(payload: {
  readonly tool: string;
  readonly input: Record<string, unknown>;
  readonly before?: Record<string, unknown> | undefined;
  readonly subject?: string | undefined;
  readonly tagNames?: Record<string, string> | undefined;
  readonly labels?: Record<string, Record<string, string>> | undefined;
}): CardView {
  const labels: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    ...payload.labels,
    tagIds: { ...payload.tagNames, ...payload.labels?.tagIds },
  };
  const renamed = (name: string) =>
    name === 'tagIds'
      ? 'tags'
      : LABELLED_TOOLS.has(payload.tool)
        ? (NAMED_FIELDS[name] ?? name)
        : name;
  const shown = (fields: Record<string, unknown>, words: boolean) =>
    Object.fromEntries(
      Object.entries(fields).flatMap(([name, value]) =>
        HIDDEN_FIELDS.has(name)
          ? []
          : [
              [
                renamed(name),
                words
                  ? worded(payload.tool, name, value, labels[name] ?? {})
                  : value,
              ],
            ],
      ),
    );
  const { before } = payload;
  const view = cardFields(
    { input: shown(payload.input, true), raw: shown(payload.input, false) },
    before === undefined
      ? undefined
      : { input: shown(before, true), raw: shown(before, false) },
  );
  return payload.subject === undefined
    ? view
    : {
        ...view,
        fields: [{ label: 'Scenario', value: payload.subject }, ...view.fields],
      };
}

/** One field's value with its ids named and its closed values in words. */
function worded(
  tool: string,
  name: string,
  value: unknown,
  names: Readonly<Record<string, string>>,
): unknown {
  if (name === 'heldOut' && value === true && SCENARIO_WRITES.has(tool))
    return HELD_OUT;
  const words = WORDS[tool]?.[name] ?? names;
  const word = (item: unknown) =>
    typeof item === 'string' ? (words[item] ?? item) : item;
  return Array.isArray(value) ? value.map(word) : word(value);
}

type CardView = Pick<
  Extract<ConversationViewItem, { kind: 'card' }>,
  'fields' | 'unchanged'
>;

/** A card's values as shown (named, in words) and as they are. */
interface CardValues {
  readonly input: Record<string, unknown>;
  readonly raw: Record<string, unknown>;
}

/**
 * A card's fields. A new record lists every field it saves with a value;
 * one it leaves empty (a null, an empty list) is not shown. An
 * edit read with its before lists only what changes: each value is broken
 * into its smallest parts, a nested object by its fields and a list of
 * objects by position ("Content › Steps › 3 › Success signal"), and a part
 * whose value differs from before is shown with both; the rest are counted.
 * Whether a part differs is read from the values as they are.
 */
function cardFields(
  after: CardValues,
  before: CardValues | undefined,
): CardView {
  if (before === undefined)
    return {
      fields: Object.entries(after.input).flatMap(([name, value]) =>
        isEmpty(value)
          ? []
          : [{ label: labelOf(name), value: lines(value).join('\n') }],
      ),
    };
  const partsOf = (
    values: Record<string, unknown>,
    names: readonly string[],
  ): Map<string, unknown> =>
    new Map(names.flatMap((name) => parts([labelOf(name)], values[name])));
  const names = Object.keys(before.raw);
  const shownAfter = partsOf(after.input, names);
  const shownBefore = partsOf(before.input, names);
  const rawAfter = partsOf(after.raw, names);
  const rawBefore = partsOf(before.raw, names);
  const fields: CardView['fields'] = [];
  let unchanged = 0;
  for (const label of new Set([...rawBefore.keys(), ...rawAfter.keys()])) {
    if (
      JSON.stringify(rawBefore.get(label)) ===
      JSON.stringify(rawAfter.get(label))
    ) {
      unchanged += 1;
      continue;
    }
    fields.push({
      label,
      value: lines(shownAfter.get(label)).join('\n'),
      before: lines(shownBefore.get(label)).join('\n'),
    });
  }
  return { fields, unchanged };
}

/** A value's smallest parts, each with its path as a label. */
function parts(path: string[], value: unknown): [string, unknown][] {
  if (Array.isArray(value) && value.some((item) => isObject(item)))
    return value.flatMap((item: unknown, index) =>
      parts([...path, String(index + 1)], item),
    );
  if (isObject(value) && Object.keys(value).length > 0)
    return Object.entries(value).flatMap(([name, field]) =>
      parts([...path, labelOf(name)], field),
    );
  return [[path.join(' › '), value]];
}

/** A value a new record leaves empty: nothing, or an empty list. */
function isEmpty(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (Array.isArray(value) && value.length === 0)
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function titleOf(tools: readonly AgentTool[], toolName: string): string {
  const tool = tools.find((candidate) => candidate.name === toolName);
  if (!tool)
    throw new InvariantViolationError(
      `A card names ${toolName}, which is not in the catalog`,
    );
  return tool.title;
}

/**
 * A field's value as lines a person reads: a list one item per line, a nested object as its own
 * labelled fields indented under it, never JSON.
 */
function lines(value: unknown): string[] {
  if (value === null || value === undefined) return ['None'];
  if (typeof value === 'boolean') return [value ? 'Yes' : 'No'];
  if (typeof value === 'string') return [value];
  if (typeof value === 'number') return [String(value)];
  if (typeof value !== 'object')
    throw new InvariantViolationError('A card field is not a JSON value');
  if (Array.isArray(value)) {
    if (value.length === 0) return ['None'];
    return value.flatMap((item: unknown, index) => {
      const [first = '', ...rest] = lines(item);
      return typeof item === 'object' && item !== null
        ? [`${String(index + 1)}. ${first}`, ...indented(rest)]
        : [first, ...rest];
    });
  }
  const fields = Object.entries(value);
  if (fields.length === 0) return ['None'];
  return fields.flatMap(([name, field]) => {
    const [first = '', ...rest] = lines(field);
    return rest.length === 0
      ? [`${labelOf(name)}: ${first}`]
      : [`${labelOf(name)}:`, ...indented([first, ...rest])];
  });
}

function indented(text: readonly string[]): string[] {
  return text.map((line) => `  ${line}`);
}

/** An input field's name in words: `promptType` → "Prompt type". */
export function labelOf(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
