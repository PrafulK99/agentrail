import type {
  BrandVaultSnapshot,
  ScenarioKind,
  WorkflowContent,
} from '@agentrail/contracts';

import { normaliseQuote } from '../../domain/quote.js';
import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import {
  askCheckAnswerSchema,
  askCheckJsonSchema,
  askCheckSystem,
  askCheckUser,
  type AskCheckInput,
} from '../../prompts/setup-generation/ask-check.js';
import {
  askWriterAnswerSchema,
  askWriterRequest,
  jsonSchemaOf,
  SYSTEM,
  type AskWriterInput,
} from '../../prompts/setup-generation/scenarios.js';
import type {
  SetupGenerationQuestion,
  SetupGenerationReply,
} from '../../ports/setup-generation.js';
import { readAnswer } from '../workflows/workflow-drafting.js';
import { validateScenario } from './scenario-validator.js';

/**
 * The ask writer's question and what its answer becomes, and the ask
 * check's. Every ask is checked by code (`validateScenario`); a slot left
 * without an ask, or with one that was refused, is a problem for the next
 * question about that line. The check is a second look for meaning on an
 * unnamed ask: a "yes" counts only when its words are in the ask.
 */

/** One slot of a writer's question: the prompt's id and what the stored row needs. */
export interface WriterSlot {
  /** The prompt's id, `a1`, `a2`, … */
  readonly id: string;
  /** The mix's key for the slot (`slotKeyOf`). */
  readonly slotKey: string;
  readonly kind: ScenarioKind;
  readonly competitorKey: string | null;
  /** The workflow's content in use, for a workflow ask whose version has steps. */
  readonly content: WorkflowContent | undefined;
}

export interface WrittenAsk {
  readonly slotKey: string;
  readonly text: string;
  /** The wording the ask started from: its first http(s) source, else null. */
  readonly sourceUrl: string | null;
}

export function askWriterQuestion(
  input: AskWriterInput,
  model: string,
): SetupGenerationQuestion {
  return {
    model,
    system: SYSTEM,
    user: askWriterRequest(input),
    schema: jsonSchemaOf(answerSchemaOf(input)),
  };
}

function answerSchemaOf(input: AskWriterInput) {
  const [first, ...rest] = input.slots.map(({ id }) => id);
  if (first === undefined)
    throw new InvariantViolationError(
      'An ask writer question needs at least one slot.',
    );
  return askWriterAnswerSchema(
    [first, ...rest],
    input.situations.flatMap(({ wordings }) => wordings.map(({ id }) => id)),
  );
}

export function readAskWriterReply(
  reply: SetupGenerationReply,
  input: {
    readonly question: AskWriterInput;
    readonly slots: readonly WriterSlot[];
    readonly snapshot: BrandVaultSnapshot;
    readonly productKey: string;
    /** Each wording id's first http(s) source, or null. */
    readonly wordingSources: ReadonlyMap<string, string | null>;
  },
): {
  readonly asks: readonly WrittenAsk[];
  readonly problems: readonly string[];
} {
  const parsed = readAnswer(reply);
  if (parsed.kind === 'rejected') return { asks: [], problems: parsed.reasons };
  const answer = answerSchemaOf(input.question).safeParse(parsed.json);
  if (!answer.success)
    return {
      asks: [],
      problems: answer.error.issues.map(
        (issue) => `${issue.path.join('.') || 'The answer'}: ${issue.message}`,
      ),
    };
  const slotOf = new Map(input.slots.map((slot) => [slot.id, slot]));
  const asks: WrittenAsk[] = [];
  const problems: string[] = [];
  const answered = new Set<string>();
  for (const each of answer.data.asks) {
    const slot = slotOf.get(each.slot);
    // The schema's closed set holds only the call's slots; a second ask for
    // a slot is dropped.
    if (slot === undefined || answered.has(each.slot)) continue;
    answered.add(each.slot);
    const outcome = validateScenario({
      snapshot: input.snapshot,
      productKey: input.productKey,
      kind: slot.kind,
      competitorKey: slot.competitorKey,
      askText: each.text,
      content: slot.content,
    });
    if (outcome.kind === 'rejected') {
      problems.push(
        ...outcome.reasons.map(
          (reason) => `Slot ${slot.id}, "${each.text}": ${reason}`,
        ),
      );
      continue;
    }
    const wording = each.wording ?? null;
    asks.push({
      slotKey: slot.slotKey,
      text: each.text.trim(),
      sourceUrl:
        wording === null ? null : (input.wordingSources.get(wording) ?? null),
    });
  }
  for (const slot of input.slots)
    if (!answered.has(slot.id))
      problems.push(`Slot ${slot.id} has no ask. Write exactly one for it.`);
  return { asks, problems };
}

export function askCheckQuestion(
  input: AskCheckInput,
  model: string,
): SetupGenerationQuestion {
  return {
    model,
    system: askCheckSystem(input),
    user: askCheckUser(input),
    schema: askCheckJsonSchema(),
  };
}

export type AskCheckOutcome =
  | { readonly kind: 'fine' }
  | { readonly kind: 'gives_away'; readonly words: string }
  /** A "yes" pointing at words the ask does not hold: never a refusal. */
  | { readonly kind: 'words_not_found'; readonly words: string | null }
  | { readonly kind: 'broken'; readonly reasons: readonly string[] };

export function readAskCheckReply(
  reply: SetupGenerationReply,
  ask: string,
): AskCheckOutcome {
  const parsed = readAnswer(reply);
  if (parsed.kind === 'rejected')
    return { kind: 'broken', reasons: parsed.reasons };
  const answer = askCheckAnswerSchema.safeParse(parsed.json);
  if (!answer.success)
    return {
      kind: 'broken',
      reasons: answer.error.issues.map(
        (issue) => `${issue.path.join('.') || 'The answer'}: ${issue.message}`,
      ),
    };
  if (!answer.data.gives_away) return { kind: 'fine' };
  const { words } = answer.data;
  if (words === null || normaliseQuote(words) === '')
    return { kind: 'words_not_found', words };
  return normaliseQuote(ask)
    .toLowerCase()
    .includes(normaliseQuote(words).toLowerCase())
    ? { kind: 'gives_away', words }
    : { kind: 'words_not_found', words };
}

/** The problem a confirmed give-away becomes for the writer's next question. */
export function giveAwayProblem(
  slotId: string,
  ask: string,
  words: string,
): string {
  return `Slot ${slotId}, "${ask}": this ask gives the product away: "${words}". Describe the need without it.`;
}
