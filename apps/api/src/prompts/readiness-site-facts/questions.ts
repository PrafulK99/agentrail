import type { ClefQuestion } from '../../ports/clef.js';

/**
 * The closed questions readiness asks about a site before scoring, worded as
 * the site-facts lab measured them on 24 sites (2026-10-11; Clef 95–96% on
 * the items with a clear answer). The developer question is the reworded one
 * (checked on 6 sites). A change of wording is a new version: the id and
 * version are stored with every answer.
 */
export const SITE_FACTS_SYSTEM =
  "You answer one closed question about the company that runs a website. You are given what an AI agent saw when it fetched the site's homepage. Answer about the company, using the evidence given; when the evidence is thin, give your best judgement.";

export interface SiteFactQuestion {
  readonly id: string;
  readonly version: number;
  readonly question: ClefQuestion;
  /** The answers the question may give; anything else is unusable. */
  readonly answers: readonly string[];
}

export const SITE_FACT_QUESTIONS = {
  api: {
    id: 'api',
    version: 1,
    question: {
      type: 'noul',
      instructions:
        "Does this company offer an API: a programmable surface that developers or agents can call over the network, such as a REST API, a GraphQL API, or a web API used through the company's SDKs? A code library or framework that runs inside the developer's own program is not an API offering.",
    },
    answers: ['yes', 'no'],
  },
  style: {
    id: 'api-style',
    version: 1,
    question: {
      type: 'choice',
      instructions:
        'This company offers an API. Which style is it: REST, GraphQL, both (it offers a REST API and a GraphQL API), or other?',
      criteria: {
        REST: 'a REST (HTTP/JSON resource) API',
        GraphQL: 'a GraphQL API',
        both: 'both a REST API and a GraphQL API',
        other:
          'another style (for example RPC, SOAP, gRPC or a streaming protocol)',
      },
    },
    answers: ['REST', 'GraphQL', 'both', 'other'],
  },
  developer: {
    id: 'developer-audience',
    version: 2,
    question: {
      type: 'noul',
      instructions:
        "Is this company's product meant for developers? Answer yes when developers are its main users, and also when the company runs a public developer platform for its product (public API documentation, SDKs, a CLI or API keys that developers use to build on it). Answer no when nothing about the product is offered to developers.",
    },
    answers: ['yes', 'no'],
  },
  paid: {
    id: 'paid-product',
    version: 1,
    question: {
      type: 'noul',
      instructions:
        'Does this company sell something online (paid plans, pricing, checkout, or fees)?',
    },
    answers: ['yes', 'no'],
  },
} as const satisfies Record<
  'api' | 'style' | 'developer' | 'paid',
  SiteFactQuestion
>;

export type SiteFactQuestionKey = keyof typeof SITE_FACT_QUESTIONS;

/** What Clef reads: the system line, then the evidence. */
export function siteFactsState(input: string): string {
  return `${SITE_FACTS_SYSTEM}\n\n${input}`;
}
