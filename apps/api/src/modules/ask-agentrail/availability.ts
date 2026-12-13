import { ApplicationError } from '../../errors/index.js';

export const QUESTIONS_UNAVAILABLE =
  'New chat questions are unavailable right now. You can still read your saved conversations.';

/** No answer runtime is configured; refuse before saving or dispatching work. */
export class AskAgentrailUnavailableError extends ApplicationError {
  readonly code = 'ASK_AGENTRAIL_UNAVAILABLE';
  readonly statusCode = 503;

  constructor() {
    super(QUESTIONS_UNAVAILABLE);
  }
}
