import type { Inngest } from 'inngest';

import {
  CARD_DECIDED,
  QUESTION_SENT,
  type AnswerRequests,
} from '../../modules/ask-agentrail/index.js';

/**
 * Starts an answer, sent after the transaction that saved the question or
 * the decision commits. The id is the saved event's, so a repeated send is
 * dropped; a send that fails reaches the caller, which records the answer
 * failed.
 */
export function createAskAgentrailPublisher(
  inngest: Pick<Inngest, 'send'>,
): AnswerRequests {
  return {
    async questionSent(data) {
      await inngest.send({
        id: `question-${data.questionId}`,
        name: QUESTION_SENT,
        data,
      });
    },
    async cardDecided(data) {
      await inngest.send({
        id: `decision-${data.decisionId}`,
        name: CARD_DECIDED,
        data,
      });
    },
  };
}
