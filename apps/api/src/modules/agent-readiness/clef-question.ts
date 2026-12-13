import type { QuestionAnswer } from '@agentrail/agent-readiness';

import {
  ClefProviderError,
  type ClefDecider,
  type ClefQuestion,
} from '../../ports/clef.js';
import { ReadinessSettingNotSetError } from './setting-not-set-error.js';

/** Why a question has no answer, as the check's sentence shows it. */
export const QUESTION_UNANSWERED_CAUSE =
  'this question could not be answered right now';

/** Clef answered with an answer the question does not offer. */
export class ClefAnswerNotOfferedError extends Error {
  override readonly name = 'ClefAnswerNotOfferedError';
}

/**
 * A question's outcome, and the failure behind an unanswered one, for the
 * job to log and report.
 */
export interface AskOutcome {
  readonly answer: QuestionAnswer;
  readonly error:
    | ClefProviderError
    | ClefAnswerNotOfferedError
    | ReadinessSettingNotSetError
    | null;
}

/**
 * One closed question to Clef, as readiness asks every one before scoring.
 * A provider failure no retry can fix -- or a retriable one on the job's last
 * attempt -- comes back as an unanswered question in our own words, with the
 * failure beside it; a retriable one before that is thrown, for the job to
 * ask again. Anything else is thrown.
 */
export async function askClosedQuestion(
  decider: ClefDecider | undefined,
  ask: {
    /** As configured: `cloudflare:<model>`. */
    readonly model: string;
    /** `<id>@<version>`, stored with the answer. */
    readonly asked: string;
    readonly question: ClefQuestion;
    readonly offered: readonly string[];
    readonly state: string;
    readonly lastAttempt: boolean;
  },
): Promise<AskOutcome> {
  if (!decider)
    return {
      answer: { answered: false, cause: QUESTION_UNANSWERED_CAUSE },
      error: new ReadinessSettingNotSetError(
        'Asking Clef a question',
        'CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN',
      ),
    };
  try {
    const decision = await decider.decide(
      ask.model.replace(/^cloudflare:/, ''),
      { state: ask.state, question: ask.question },
    );
    if (!ask.offered.includes(decision.answer))
      return {
        answer: { answered: false, cause: QUESTION_UNANSWERED_CAUSE },
        error: new ClefAnswerNotOfferedError(
          `Asking Clef a question failed: the answer "${decision.answer}" was not one offered`,
        ),
      };
    return {
      answer: {
        answered: true,
        answer: decision.answer,
        model: ask.model,
        question: ask.asked,
      },
      error: null,
    };
  } catch (error: unknown) {
    if (!(error instanceof ClefProviderError)) throw error;
    if (error.retriable && !ask.lastAttempt) throw error;
    return {
      answer: { answered: false, cause: QUESTION_UNANSWERED_CAUSE },
      error,
    };
  }
}
