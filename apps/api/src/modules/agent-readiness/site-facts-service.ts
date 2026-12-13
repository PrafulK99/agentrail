import {
  decideSiteFacts,
  modelInput,
  questionsToAsk,
  siteEvidence,
  styleQuestionNeeded,
  type ModelAnswers,
  type SiteEvidence,
} from '@agentrail/agent-readiness';
import type { BlobStore } from '@agentrail/blob-storage';
import type { ReadinessSiteFacts } from '@agentrail/contracts';

import type { SiteFactQuestionKey } from '../../plugins/config.js';
import type { ClefDecider } from '../../ports/clef.js';
import {
  SITE_FACT_QUESTIONS,
  siteFactsState,
} from '../../prompts/readiness-site-facts/questions.js';
import { askClosedQuestion, type AskOutcome } from './clef-question.js';
import { readSiteFactsEvidence, storeOnce } from './evidence-store.js';
import { SITE_FACTS_FILE } from './scan-policy.js';

/**
 * Deciding what a site is, before it is scored: code reads the evidence, and
 * Clef answers one closed question per fact that is left. The answers are
 * written beside the evidence, so scoring the scan again reads the same ones.
 */

/** Evidence whose homepage agents could read: the questions read its text. */
export type ReadableSiteEvidence = SiteEvidence & {
  homepage: { readable: true };
};

/** The questions to ask first, and the evidence they read. */
export interface SiteFactsPlan {
  readonly evidence: ReadableSiteEvidence;
  readonly questions: readonly SiteFactQuestionKey[];
}

export interface ReadinessSiteFactsService {
  /** The evidence the questions read, from the scan's stored files. */
  read(prefix: string): Promise<SiteEvidence>;
  /**
   * The questions code left for the model; null when the homepage could not
   * be read, so nothing is asked and those facts stay undecided.
   */
  plan(evidence: SiteEvidence): SiteFactsPlan | null;
  /** Whether the API style question follows, from the API question's answer. */
  styleNeeded(plan: SiteFactsPlan, answers: ModelAnswers): boolean;
  /**
   * One question. A provider failure no retry can fix -- or a retriable one
   * on the job's last attempt -- comes back as an unanswered question with
   * the provider's words; a retriable one before that is thrown, for the job
   * to ask again. Anything else is thrown.
   */
  ask(
    key: SiteFactQuestionKey,
    evidence: ReadableSiteEvidence,
    lastAttempt: boolean,
  ): Promise<AskOutcome>;
  /** Decides every fact from the evidence and the answers, and stores them. */
  write(
    prefix: string,
    evidence: SiteEvidence,
    answers: ModelAnswers,
  ): Promise<ReadinessSiteFacts>;
}

export function createReadinessSiteFactsService(deps: {
  /** Opened once, on first use. */
  readonly store: Promise<BlobStore>;
  readonly models: Readonly<Record<SiteFactQuestionKey, string>>;
  /** Absent when Workers AI's keys are not set. */
  readonly decider: ClefDecider | undefined;
}): ReadinessSiteFactsService {
  return {
    async read(prefix) {
      return siteEvidence(
        await readSiteFactsEvidence(await deps.store, prefix),
      );
    },

    plan(evidence) {
      if (!evidence.homepage.readable) return null;
      const readable = { ...evidence, homepage: evidence.homepage };
      return { evidence: readable, questions: questionsToAsk(readable) };
    },

    styleNeeded(plan, answers) {
      return styleQuestionNeeded(plan.evidence, answers.api);
    },

    ask(key, evidence, lastAttempt) {
      const question = SITE_FACT_QUESTIONS[key];
      return askClosedQuestion(deps.decider, {
        model: deps.models[key],
        asked: `${question.id}@${String(question.version)}`,
        question: question.question,
        offered: question.answers,
        state: siteFactsState(modelInput(evidence)),
        lastAttempt,
      });
    },

    async write(prefix, evidence, answers) {
      const facts = decideSiteFacts(evidence, answers);
      await storeOnce(
        await deps.store,
        prefix + SITE_FACTS_FILE,
        Buffer.from(JSON.stringify(facts), 'utf8'),
      );
      return facts;
    },
  };
}
