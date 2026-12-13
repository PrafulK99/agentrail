import { MAX_RESULT_TOKENS } from './constants.js';

/**
 * What the chat reads in place of a result too large to read here: it narrows the read or links the page that shows the data.
 */
export const RESULT_TOO_LARGE =
  "This result is too large to read here. Narrow it with the operation's filters, or link the page that shows it.";

/**
 * The text a result goes to the model as: itself, or the refusal when it is
 * estimated above `MAX_RESULT_TOKENS`. Characters ÷ 4 is the estimate: close
 * enough for a bound, with no tokenizer to load.
 */
export function readableResult(text: string): {
  readonly text: string;
  readonly refused: boolean;
} {
  return Math.ceil(text.length / 4) > MAX_RESULT_TOKENS
    ? { text: RESULT_TOO_LARGE, refused: true }
    : { text, refused: false };
}
