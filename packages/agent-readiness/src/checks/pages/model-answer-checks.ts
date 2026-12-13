import type { ReadinessCheckQuestion } from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check, EngineInput } from '../../domain/outcome.js';
import type { ReasonCode } from '../../remediation/details.js';
import {
  COULDNT_CHECK,
  FAILED,
  PASSED,
  entryPage,
  judged,
} from '../outcomes.js';

/**
 * The checks judged by a closed question about the homepage, answered before
 * scoring (`check-answers.json`): Clef matched the reference
 * verdicts on the captured sites (2026-10-11: 4 of 4 for linked docs, 3 of 4
 * for a developer portal).
 */
function answeredCheck(
  id: CatalogId & ReadinessCheckQuestion,
  reasons: { readonly yes: ReasonCode; readonly no: ReasonCode },
): Check {
  return ({ bundle, checkAnswers }: EngineInput) => {
    const homepage = entryPage(bundle);
    const read = homepage ? [homepage] : [];
    // A scan scored without the file was never asked.
    if (!checkAnswers)
      return judged(id, COULDNT_CHECK, 'check_answer.not_asked', read);
    const answer = checkAnswers.answers[id];
    if (answer.status === 'unanswered')
      return judged(id, COULDNT_CHECK, 'check_answer.unanswered', read, {
        details: { cause: answer.cause },
      });
    return answer.answer === 'yes'
      ? judged(id, PASSED, reasons.yes, read)
      : judged(id, FAILED, reasons.no, read);
  };
}

export const modelAnswerChecks: Partial<Record<CatalogId, Check>> = {
  'public-api-docs': answeredCheck('public-api-docs', {
    yes: 'public_docs.linked',
    no: 'public_docs.none',
  }),
  'developer-portal': answeredCheck('developer-portal', {
    yes: 'developer_portal.linked',
    no: 'developer_portal.none',
  }),
};
