import {
  modelInput,
  type QuestionAnswer,
  type SiteEvidence,
} from '@agentrail/agent-readiness';
import type { BlobStore } from '@agentrail/blob-storage';
import {
  READINESS_CHECK_QUESTIONS,
  type ReadinessCheckAnswer,
  type ReadinessCheckAnswers,
  type ReadinessCheckQuestion,
  type ReadinessSiteFacts,
} from '@agentrail/contracts';

import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import type { ClefDecider } from '../../ports/clef.js';
import {
  CHECK_QUESTIONS,
  checkQuestionState,
} from '../../prompts/readiness-check-questions/questions.js';
import { askClosedQuestion, type AskOutcome } from './clef-question.js';
import { storeOnce } from './evidence-store.js';
import { CHECK_ANSWERS_FILE } from './scan-policy.js';
import type { ReadableSiteEvidence } from './site-facts-service.js';

/**
 * The closed questions some checks are judged by (is the company's own API
 * documentation linked from the homepage; is there a developer portal),
 * asked after the site facts, the same way: Clef answers each from the
 * homepage evidence, and the answers are written beside the evidence
 * (`check-answers.json`), so scoring the scan again reads the same ones.
 */

/** The questions to ask, and the evidence they read. */
export interface CheckAnswersPlan {
  readonly evidence: ReadableSiteEvidence;
  readonly questions: readonly ReadinessCheckQuestion[];
}

export type CheckAnswerInputs = Partial<
  Record<ReadinessCheckQuestion, QuestionAnswer>
>;

export interface ReadinessCheckAnswersService {
  /**
   * The questions to ask: both checks need a product meant for developers,
   * so they are asked only when the site facts say it is, and only of a
   * homepage agents could read. Null when nothing is asked.
   */
  plan(
    evidence: SiteEvidence,
    facts: ReadinessSiteFacts,
  ): CheckAnswersPlan | null;
  /** One question; provider failures as `askClosedQuestion` handles them. */
  ask(
    key: ReadinessCheckQuestion,
    evidence: ReadableSiteEvidence,
    lastAttempt: boolean,
  ): Promise<AskOutcome>;
  /** Every question's answer, or why it has none, stored. */
  write(
    prefix: string,
    evidence: SiteEvidence,
    facts: ReadinessSiteFacts,
    answers: CheckAnswerInputs,
  ): Promise<ReadinessCheckAnswers>;
}

/** Why nothing was asked, in words the check's sentence shows. */
function notAsked(
  evidence: SiteEvidence,
  facts: ReadinessSiteFacts,
): string | null {
  if (!evidence.homepage.readable) return evidence.homepage.cause;
  const developer = facts.facts['developer-audience'];
  if (developer.status === 'undecided')
    return 'whether the product is meant for developers could not be decided, so the question was not asked';
  return developer.answer
    ? null
    : 'the product is not meant for developers, so the question was not asked';
}

export function createReadinessCheckAnswersService(deps: {
  /** Opened once, on first use. */
  readonly store: Promise<BlobStore>;
  readonly models: Readonly<Record<ReadinessCheckQuestion, string>>;
  /** Absent when Workers AI's keys are not set. */
  readonly decider: ClefDecider | undefined;
}): ReadinessCheckAnswersService {
  return {
    plan(evidence, facts) {
      if (!evidence.homepage.readable || notAsked(evidence, facts) !== null)
        return null;
      return {
        evidence: { ...evidence, homepage: evidence.homepage },
        questions: READINESS_CHECK_QUESTIONS,
      };
    },

    ask(key, evidence, lastAttempt) {
      const question = CHECK_QUESTIONS[key];
      return askClosedQuestion(deps.decider, {
        model: deps.models[key],
        asked: `${question.id}@${String(question.version)}`,
        question: question.question,
        offered: question.answers,
        state: checkQuestionState(evidence.site, modelInput(evidence)),
        lastAttempt,
      });
    },

    async write(prefix, evidence, facts, answers) {
      const skipped = notAsked(evidence, facts);
      const stored: ReadinessCheckAnswers = {
        version: 1,
        answers: Object.fromEntries(
          READINESS_CHECK_QUESTIONS.map(
            (key): [ReadinessCheckQuestion, ReadinessCheckAnswer] => {
              const answer = answers[key];
              if (answer)
                return [
                  key,
                  answer.answered
                    ? {
                        status: 'answered',
                        // An answer is stored only once it was one offered.
                        answer: answer.answer === 'yes' ? 'yes' : 'no',
                        model: answer.model,
                        question: answer.question,
                      }
                    : { status: 'unanswered', cause: answer.cause },
                ];
              if (skipped === null)
                throw new InvariantViolationError(
                  `the check question ${key} was to be asked and has no answer`,
                );
              return [key, { status: 'unanswered', cause: skipped }];
            },
          ),
        ) as ReadinessCheckAnswers['answers'],
      };
      await storeOnce(
        await deps.store,
        prefix + CHECK_ANSWERS_FILE,
        Buffer.from(JSON.stringify(stored), 'utf8'),
      );
      return stored;
    },
  };
}
