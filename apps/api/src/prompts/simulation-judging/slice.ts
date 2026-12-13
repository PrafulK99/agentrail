import type { z } from 'zod';

/**
 * The part of a run's record one question reads: a list of lines, each with
 * the step it came from. A sentence of the agent's answer, or a sentence
 * naming a product.
 */
export interface SliceLine {
  readonly seq: number;
  readonly text: string;
}

/** Sentences, as the lab split an answer for numbering and for naming products. */
export function sentencesOf(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
}

/** The slice as the model reads it: `L1: …`, `L2: …`, counted from 1. */
export function numberedLines(lines: readonly SliceLine[]): string {
  return lines
    .map((line, index) => `L${String(index + 1)}: ${line.text}`)
    .join('\n');
}

/** The agent's last message, whole and sentence by sentence. */
export interface FinalMessage {
  readonly seq: number;
  readonly text: string;
  readonly lines: readonly SliceLine[];
}

/**
 * One judging question as every provider is asked it: the
 * instructions, the message with the run's text as numbered lines, and the
 * answer -- an option and a line -- as the provider's structured output.
 * `answerSchema` is what is sent; `answer` reads the reply back.
 */
export interface JudgingForm<Answer> {
  readonly system: string;
  readonly user: string;
  readonly answerSchema: {
    readonly name: string;
    readonly schema: Readonly<Record<string, unknown>>;
  };
  readonly answer: z.ZodType<Answer>;
}

/** A nullable field, as both providers' structured output takes one. */
export const NULLABLE_STRING = {
  anyOf: [{ type: 'string' }, { type: 'null' }],
} as const;

export const NULLABLE_INTEGER = {
  anyOf: [{ type: 'integer' }, { type: 'null' }],
} as const;
