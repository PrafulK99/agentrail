import type { BrandResearchConfidence } from '@agentrail/contracts';

import type { BrandResearchError } from './provider-failure.js';

/**
 * Outside research asks two questions only:
 * per line, what a buyer weighs against it; per situation, how people word
 * it outside the company's site. Code builds every question from the
 * record; each adapter maps its own API into these shapes, and nothing here
 * names a provider's fields.
 */

/**
 * The services a research value or a read page can come from, as stored
 * evidence rows and failures name them. Firecrawl answered the retired
 * generic question; rows it wrote still carry its name.
 */
export const RESEARCH_PROVIDER_NAMES = [
  'parallel',
  'exa',
  'context_dev',
  'firecrawl',
] as const;
export type ResearchProviderName = (typeof RESEARCH_PROVIDER_NAMES)[number];

/** A processor of the alternatives question, cheapest first. */
export type AlternativesProcessor = 'base' | 'core' | 'pro';

/** One alternatives question: one line, or one name for run feedback. */
export interface AlternativesQuestion {
  readonly company: { readonly name: string; readonly domain: string };
  /** The line asked about; null for run feedback, which lists `lines`. */
  readonly line: {
    readonly key: string;
    readonly name: string;
    readonly description: string | null;
    readonly category: string | null;
    readonly need: string | null;
  } | null;
  /** The line's situations, as sentences. */
  readonly situations: readonly string[];
  /** The company's other lines' names, so they are not returned. */
  readonly otherLines: readonly string[];
  /** Run feedback only: the name a run used. */
  readonly namedProduct: string | null;
  /** Run feedback only: every line's name, one of which an answer names. */
  readonly lines: readonly string[];
  readonly processor: AlternativesProcessor;
}

export interface AlternativeValue {
  readonly name: string;
  readonly domain: string;
  /**
   * When the product has no website of its own, the page on its maker's
   * site that describes it (GitHub-hosted runners on docs.github.com);
   * null when it has its own site.
   */
  readonly page: string | null;
  readonly why: string;
  /** Run feedback only: the line's name the answer weighs it against. */
  readonly line: string | null;
  /** From the provider's per-value basis: each page with the text it read there. */
  readonly sources: readonly {
    readonly url: string;
    readonly excerpts: readonly string[];
  }[];
  /** Stored, and decides nothing: the checker is the gate. */
  readonly confidence: BrandResearchConfidence | null;
}

export type AlternativesPollOutcome =
  | { readonly kind: 'pending' }
  | { readonly kind: 'answered'; readonly values: readonly AlternativeValue[] }
  | { readonly kind: 'failed'; readonly error: BrandResearchError };

export interface AlternativesResearch {
  /**
   * Starts one research task. Throws `BrandResearchError` when it cannot be
   * started; a create is never retried (no idempotency key), so a second
   * create could start and pay for a second run.
   */
  start(question: AlternativesQuestion): Promise<{ readonly taskId: string }>;
  /**
   * An in-progress task is `pending`, never a throw; a task the provider
   * reports failed is `failed`. A failure of the poll itself throws.
   */
  poll(taskId: string): Promise<AlternativesPollOutcome>;
}

/** One wording question: one situation, never naming the company. */
export interface WordingQuestion {
  /** The query, built by code from the situation, its wants and category. */
  readonly query: string;
  /** The situation's sentence, which the passages are taken for. */
  readonly situation: string;
  /** The company's own domain, whose pages are not asked for. */
  readonly excludeDomain: string;
}

export interface WordingSearch {
  /** Throws `BrandResearchError`; a read, so asking again is safe. */
  search(question: WordingQuestion): Promise<{
    readonly results: readonly {
      readonly url: string;
      readonly title: string | null;
      readonly passages: readonly string[];
    }[];
    /** What the call cost, as the provider reports it; logged. */
    readonly costDollars: number | null;
  }>;
}

/** The search provider's own copy of pages our collector was refused. */
export interface PageCopyReader {
  /** Throws `BrandResearchError` when the request itself fails. */
  read(
    urls: readonly string[],
  ): Promise<
    readonly (
      | { readonly url: string; readonly text: string }
      | { readonly url: string; readonly failure: string }
    )[]
  >;
}

/**
 * The outside research services whose keys are set, each absent without
 * one: a question with no service is put and not answered, so it retires
 * nothing.
 */
export interface ResearchProviders {
  readonly alternatives?: AlternativesResearch;
  readonly wordings?: WordingSearch;
  readonly pageCopies?: PageCopyReader;
}
