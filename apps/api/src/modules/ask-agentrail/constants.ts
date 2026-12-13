/**
 * Ask Agentrail's numbers: code,
 * never configuration. The model is configuration (`ASK_AGENTRAIL_MODEL`); the
 * model call's timeout and automatic retries are its adapter's, and the docs'
 * fetch timeout and cache the docs adapter's.
 */

/** Questions a person may send in any 60 seconds. */
export const QUESTIONS_PER_MINUTE = 5;

/** Questions a person may send per UTC calendar day. */
export const QUESTIONS_PER_DAY = 30;

/** Tool calls one answer may make; the most measured was 12. */
export const MAX_TOOL_CALLS_PER_ANSWER = 20;

/**
 * A request's whole input above this is compacted before the next answer: it
 * keeps every request under the model's higher price from 100,000 tokens.
 */
export const COMPACT_AFTER_INPUT_TOKENS = 80_000;

/** A tool result estimated above this many tokens is refused. */
export const MAX_RESULT_TOKENS = 20_000;

/** One model call's reply. */
export const MAX_OUTPUT_TOKENS = 16_000;

/**
 * How much the model thinks before it answers, set rather than left to the
 * model's default so speed and cost are a choice: medium, measured on the
 * chat's test questions.
 */
export const EFFORT = 'medium';

/**
 * Events one read of a conversation returns, the most any list route pages:
 * a long conversation is read in pages, not in one response.
 */
export const EVENTS_PER_READ = 100;

/** How often a streaming model call looks for the person's Stop. */
export const STOP_CHECK_MS = 1_000;
