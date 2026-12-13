import {
  writtenWorkflowContent,
  type SnapshotProduct,
  type WorkflowContent,
} from '@agentrail/contracts';
import { z } from 'zod';

import {
  goalWriterAnswerSchema,
  goalWriterMessages,
  type GoalWriterInput,
} from '../../prompts/setup-generation/goal-writer.js';
import type {
  SetupGenerationQuestion,
  SetupGenerationReply,
} from '../../ports/setup-generation.js';
import { readAnswer } from './workflow-drafting.js';

/**
 * The goal writer's question and what its answer becomes:
 * a version with no steps, whose one result is the done
 * judgement on the outcome sentence. Code checks what the schema cannot:
 * a title and an outcome that are not empty, and an outcome of one
 * sentence.
 */

export function goalWriterQuestion(
  input: GoalWriterInput,
  model: string,
): SetupGenerationQuestion {
  const { system, user } = goalWriterMessages(input);
  return {
    model,
    system,
    user,
    schema: z.toJSONSchema(schemaOf(input)),
  };
}

function schemaOf(input: GoalWriterInput) {
  return goalWriterAnswerSchema({
    lineIds: (input.lines ?? []).map(({ id }) => id),
    starters: input.starters.map(({ name }) => name),
  });
}

export interface Goal {
  readonly title: string;
  readonly outcome: string;
  /** The starter's name, or null for none. */
  readonly starter: string | null;
  /** The line the goal writer chose, for a person's sentence with lines to choose. */
  readonly line: string | null;
}

export type GoalOutcome =
  | { readonly kind: 'goal'; readonly goal: Goal }
  | { readonly kind: 'problems'; readonly problems: readonly string[] };

/**
 * A second sentence: an end mark, a space and a capital. A dot inside a
 * name ("gigs.example.org") or a number is not one.
 */
const SECOND_SENTENCE = /[.!?]["”’)]?\s+\p{Lu}/u;

export function readGoalReply(
  reply: SetupGenerationReply,
  input: GoalWriterInput,
): GoalOutcome {
  const parsed = readAnswer(reply);
  if (parsed.kind === 'rejected')
    return { kind: 'problems', problems: parsed.reasons };
  const answer = schemaOf(input).safeParse(parsed.json);
  if (!answer.success)
    return {
      kind: 'problems',
      problems: answer.error.issues.map(
        (issue) => `${issue.path.join('.') || 'The answer'}: ${issue.message}`,
      ),
    };
  const title = answer.data.title.trim();
  const outcome = answer.data.outcome.trim();
  const problems: string[] = [];
  if (title.length === 0)
    problems.push('"title" is empty: give the job as a short verb phrase.');
  if (outcome.length === 0)
    problems.push(
      '"outcome" is empty: give one sentence about the product\'s state.',
    );
  else if (SECOND_SENTENCE.test(outcome))
    problems.push(`"outcome" must be one sentence: "${outcome}".`);
  if (problems.length > 0) return { kind: 'problems', problems };
  return {
    kind: 'goal',
    goal: {
      title,
      outcome,
      starter: answer.data.starter === 'none' ? null : answer.data.starter,
      line: 'line' in answer.data ? (answer.data.line as string) : null,
    },
  };
}

/** A version with no steps: the job, its outcome, and the done judgement. */
export function goalContent(job: {
  readonly text: string;
  readonly outcome: string;
}): WorkflowContent {
  return writtenWorkflowContent({
    schemaVersion: 2,
    job,
    writtenFrom: { kind: 'job' },
    steps: [],
    results: [
      {
        key: 'r1',
        title: job.outcome,
        confirms: null,
        signals: [
          {
            kind: 'judge',
            key: 'r1a',
            templateId: 'job_done',
            slot: 'outcome',
          },
        ],
      },
    ],
    claimKeys: [],
    seed: [],
  });
}

/**
 * A line as the goal writer reads it, `<name>: <need> (<category>)`, from
 * its Brand Vault facts: generation and adding a job give the same words.
 */
export function goalLine(product: SnapshotProduct): string {
  const name = product.facts.name?.[0]?.value.text ?? product.key;
  const category = product.facts.category?.[0]?.value;
  return `${name}: ${category?.need ?? ''} (${category?.category ?? ''})`;
}
