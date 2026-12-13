import type { ReadinessCheckQuestion } from '@agentrail/contracts';

import type { ClefQuestion } from '../../ports/clef.js';

/**
 * The closed questions some readiness checks are judged by, worded as they
 * were measured on the captured sites with a published verdict (2026-10-11):
 * Clef matched 4 of 4 for linked docs and 3 of 4 for a developer portal,
 * as many as Claude Haiku 5.5 did, at a lower cost. A change of wording is a
 * new version: the id and version are stored with every answer.
 */
export const CHECK_QUESTIONS_SYSTEM =
  'You judge one closed question about a website for an AI-agent readiness scan. You read the evidence an AI agent fetched from the site and answer only from it.';

export interface CheckQuestion {
  readonly id: ReadinessCheckQuestion;
  readonly version: number;
  readonly question: ClefQuestion;
  /** The answers the question may give; anything else is unusable. */
  readonly answers: readonly ['yes', 'no'];
}

export const CHECK_QUESTIONS = {
  'public-api-docs': {
    id: 'public-api-docs',
    version: 1,
    question: {
      type: 'noul',
      instructions:
        'Does the homepage link straight to API or developer documentation that this company owns (for example /docs, /api, /developers, or a docs site on its own domain)? Documentation hosted by another company does not count.',
    },
    answers: ['yes', 'no'],
  },
  'developer-portal': {
    id: 'developer-portal',
    version: 1,
    question: {
      type: 'noul',
      instructions:
        'Does the homepage link to a developer portal: a self-serve place where a developer can sign up, get API keys, read the documentation and manage an integration without emailing anyone?',
    },
    answers: ['yes', 'no'],
  },
  // Not measured before it was added (his call, 2026-10-12): the method
  // fails onboarding when it finds none of these described.
  'onboarding-signals': {
    id: 'onboarding-signals',
    version: 1,
    question: {
      type: 'noul',
      instructions:
        'Does the homepage say a developer can get started on their own, without talking to sales: a free tier or free plan, API keys they create themselves, or a sandbox or test environment?',
    },
    answers: ['yes', 'no'],
  },
} as const satisfies Record<ReadinessCheckQuestion, CheckQuestion>;

/**
 * What Clef reads: the system line, then the homepage evidence (the site
 * facts' format) as one document, as measured.
 */
export function checkQuestionState(site: string, input: string): string {
  return `${CHECK_QUESTIONS_SYSTEM}\n\n<document>\n<source>homepage of ${site}</source>\n<document_content>\n${input}\n</document_content>\n</document>`;
}
