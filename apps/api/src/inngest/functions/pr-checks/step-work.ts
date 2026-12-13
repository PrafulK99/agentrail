import { NonRetriableError } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  PrCheckBaseUnrunnableError,
  PrCheckMissingError,
  PrCheckRerunUnknownError,
} from '../../../modules/pr-checks/index.js';
import { PrCheckWebError } from '../../../ports/pr-check-web.js';

/** A read of the public web that asking again cannot help (a 404, say). */
export class PrCheckWebRefusedError extends NonRetriableError {
  override readonly name = 'PrCheckWebRefusedError';
}

/** A check or a re-run that no retry can bring back. */
export class PrCheckGoneError extends NonRetriableError {
  override readonly name = 'PrCheckGoneError';
}

/**
 * A step's work, with database errors translated, and what no retry can
 * help (a web read refused for good, a check gone, a re-run of a check run
 * no check has) failing the run at once rather than after every retry.
 */
export async function stepWork<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await withDatabaseErrorTranslation(work);
  } catch (error: unknown) {
    if (
      error instanceof PrCheckMissingError ||
      error instanceof PrCheckRerunUnknownError ||
      error instanceof PrCheckBaseUnrunnableError
    )
      throw new PrCheckGoneError(error.message, { cause: error });
    if (error instanceof PrCheckWebError && !error.retriable)
      throw new PrCheckWebRefusedError(
        `Running the PR check failed: ${error.message}`,
        { cause: error },
      );
    throw error;
  }
}
