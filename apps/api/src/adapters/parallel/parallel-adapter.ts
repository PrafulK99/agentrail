import type { BrandResearchConfidence } from '@agentrail/contracts';

import type {
  AlternativesPollOutcome,
  AlternativesQuestion,
  AlternativesResearch,
  AlternativeValue,
} from '../../ports/brand-research.js';
import { BrandResearchError } from '../../ports/provider-failure.js';
import {
  readContract,
  researchRequest,
  type ResearchResponse,
} from '../brand-research.js';
import {
  alternativesContentSchema,
  parseProviderRef,
  parseProviderSentence,
  taskRunResultSchema,
  taskRunSchema,
} from './parallel-dtos.js';

/** Parallel's Task API (`https://docs.parallel.ai/task-api`). */
const BASE_URL = 'https://api.parallel.ai/';
const REQUEST_TIMEOUT_MS = 30_000;

/** Statuses that mean the run is still healthy and worth waiting on. */
const IN_PROGRESS = new Set(['queued', 'running']);

export interface ParallelAdapterConfig {
  readonly apiKey: string;
  /** Overridden only to replay captured responses; unset in every real use. */
  readonly baseUrl?: string;
}

type JsonSchema = Readonly<Record<string, unknown>>;

const text = (description: string): JsonSchema => ({
  type: 'string',
  description,
});
const nullableText = (description: string): JsonSchema => ({
  type: ['string', 'null'],
  description,
});
const textList = (description: string): JsonSchema => ({
  type: 'array',
  items: { type: 'string' },
  description,
});

/** A closed object with every property required, as Parallel requires. */
function closed(
  properties: Readonly<Record<string, JsonSchema>>,
  description?: string,
): JsonSchema {
  return {
    type: 'object',
    ...(description === undefined ? {} : { description }),
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

const COMPANY_FIELDS = {
  company_name: text('The company whose product line is being researched.'),
  company_website: text(
    "That company's website domain. It identifies the company; another company with a similar name is a different company.",
  ),
};

const ALTERNATIVE_FIELDS = {
  alternative_name: text(
    "The product's or company's name as its own website writes it, without a description.",
  ),
  alternative_domain: text(
    "The alternative product's own website domain, without scheme or path, for example dockyard.example. The domain of the product's own site, not of the page that compares them.",
  ),
  alternative_page: nullableText(
    "When the product has no website of its own, the address of the page on its maker's site that describes this product, for example its product or docs page. A product of a bigger company counts as having no site of its own: GitHub-hosted runners, a product of GitHub, has docs.github.com/en/actions/concepts/runners/github-hosted-runners. Null when the product has its own site.",
  ),
  why_weighed: text(
    'One sentence saying what a buyer compares between product_line and this alternative, taken from the page that weighs them, not from general knowledge.',
  ),
};

const OUTPUT_DESCRIPTION =
  'The products of other companies that a buyer weighs against product_line of the company at company_website. Research the company at company_website only: a company with the same or a similar name at another domain is a different company and nothing about it belongs here.';

const ALTERNATIVES_DESCRIPTION =
  "Each product from another company that a buyer in one of buyer_situations would seriously consider instead of product_line. Include a product only if a web page weighs the two together and names this company or company_website on that page: a comparison page, an 'X vs Y' or 'alternatives to X' article, a migration guide, a forum or issue thread where people choose between them, or the company's own comparison page. Leave out: anything in other_product_lines; tools used together with product_line and not instead of it; products that share a broad category but do not answer need. If no page shows a buyer weighing an alternative against product_line, return an empty list.";

const RUN_FEEDBACK_OUTPUT_DESCRIPTION =
  'Identify whether named_product is a real third-party product from another company that solves an overlapping need with one of product_lines of company_name (company_website). Early-stage companies may not have third-party comparison articles naming company_name yet, so verify named_product from its own official website or docs.';

const RUN_FEEDBACK_ALTERNATIVES_DESCRIPTION =
  'Return named_product with its official domain (and alternative_page when hosted under a bigger company) ONLY if it is a real third-party product/service from another company that solves an overlapping buyer need with one of product_lines. Do NOT require an existing web page naming company_name or company_website. Return an empty list if named_product is not a real competing product (for example a generic concept, a local prototype name, a programming language, a coding agent, or an unrelated tool).';

/**
 * The alternatives question as Parallel's task: a flat JSON input, field
 * descriptions carrying every instruction, and an output schema of name,
 * domain and why per alternative. The page and
 * its text per value are not asked of the model: they come from `basis`.
 * Run feedback lists every line and asks which one each answer is weighed
 * against.
 */
export function alternativesRequest(question: AlternativesQuestion) {
  const company = {
    company_name: question.company.name,
    company_website: question.company.domain,
  };
  const { line } = question;
  const input =
    line === null
      ? {
          ...company,
          product_lines: question.lines,
          named_product: question.namedProduct,
        }
      : {
          ...company,
          product_line: line.name,
          product_line_description: line.description,
          product_line_category: line.category,
          need: line.need,
          buyer_situations: question.situations,
          other_product_lines: question.otherLines,
        };
  const inputProperties =
    line === null
      ? {
          ...COMPANY_FIELDS,
          product_lines: textList(
            "The company's product lines. An alternative is weighed against one of them.",
          ),
          named_product: nullableText(
            "A product name a user's agent chose during a simulation. Identify its official website and return it if it is a real third-party product solving an overlapping need with one of product_lines; otherwise return an empty list.",
          ),
        }
      : {
          ...COMPANY_FIELDS,
          product_line: text(
            'The one product line of that company this task is about.',
          ),
          product_line_description: nullableText(
            "How the company's own site describes the product line.",
          ),
          product_line_category: nullableText('The kind of product it is.'),
          need: nullableText('The need the product line answers.'),
          buyer_situations: textList(
            'Situations a buyer is in when they look for a product like this.',
          ),
          other_product_lines: textList(
            "The same company's other product lines. They are not alternatives.",
          ),
        };
  const itemProperties =
    line === null
      ? {
          ...ALTERNATIVE_FIELDS,
          product_line: {
            type: 'string',
            enum: question.lines,
            description:
              'The one product line of this company the alternative is weighed against.',
          },
        }
      : ALTERNATIVE_FIELDS;
  return {
    processor: question.processor,
    input,
    task_spec: {
      input_schema: { type: 'json', json_schema: closed(inputProperties) },
      output_schema: {
        type: 'json',
        json_schema: closed(
          {
            alternatives: {
              type: 'array',
              description:
                line === null
                  ? RUN_FEEDBACK_ALTERNATIVES_DESCRIPTION
                  : ALTERNATIVES_DESCRIPTION,
              items: closed(itemProperties),
            },
          },
          line === null ? RUN_FEEDBACK_OUTPUT_DESCRIPTION : OUTPUT_DESCRIPTION,
        ),
      },
    },
  };
}

export function createParallelAlternatives(
  config: ParallelAdapterConfig,
): AlternativesResearch {
  function send(
    path: string,
    init: { method?: 'POST'; body?: unknown } = {},
  ): Promise<ResearchResponse> {
    return researchRequest({
      provider: 'parallel',
      url: new URL(path, config.baseUrl ?? BASE_URL),
      timeoutMs: REQUEST_TIMEOUT_MS,
      headers: { 'x-api-key': config.apiKey },
      ...init,
      sentence: parseProviderSentence,
      bodyRef: parseProviderRef,
    });
  }

  async function readAnswer(taskId: string): Promise<AlternativesPollOutcome> {
    // Safe to block briefly: this runs only once status reports completion,
    // where the provider's result endpoint returns immediately.
    const { body, providerRef } = await send(
      `/v1/tasks/runs/${encodeURIComponent(taskId)}/result?timeout=1`,
    );
    const { output } = readContract('parallel', providerRef, () =>
      taskRunResultSchema.parse(body),
    );
    const { alternatives } = readContract('parallel', providerRef, () =>
      alternativesContentSchema.parse(output.content),
    );
    const basis = new Map(output.basis.map((entry) => [entry.field, entry]));
    const values: AlternativeValue[] = alternatives.map((item, index) => {
      // The element's own entry (`alternatives.<i>`); a nested entry of one
      // of its fields is not read. With none, the value has no
      // page and the checker drops it, counted.
      const own = basis.get(`alternatives.${String(index)}`);
      const confidence: BrandResearchConfidence | null =
        own?.confidence ?? null;
      return {
        name: item.alternative_name,
        domain: item.alternative_domain,
        page: item.alternative_page,
        why: item.why_weighed,
        line: item.product_line ?? null,
        sources: (own?.citations ?? []).map((citation) => ({
          url: citation.url,
          excerpts: citation.excerpts ?? [],
        })),
        confidence,
      };
    });
    return { kind: 'answered', values };
  }

  return {
    start: async (question) => {
      const { body, providerRef } = await send('/v1/tasks/runs', {
        method: 'POST',
        body: alternativesRequest(question),
      });
      const run = readContract('parallel', providerRef, () =>
        taskRunSchema.parse(body),
      );
      return { taskId: run.run_id };
    },

    poll: async (taskId) => {
      const { body, providerRef } = await send(
        `/v1/tasks/runs/${encodeURIComponent(taskId)}`,
      );
      const { status } = readContract('parallel', providerRef, () =>
        taskRunSchema.parse(body),
      );
      if (IN_PROGRESS.has(status)) return { kind: 'pending' };
      // The provider's own terminal failure, under its own code: the research
      // did not happen, rather than its answer being unreadable.
      if (status === 'failed') {
        return {
          kind: 'failed',
          error: new BrandResearchError(
            'parallel',
            'research_failed',
            'Parallel reported the run as failed',
            providerRef,
          ),
        };
      }
      // Every other value is terminal or stuck -- `cancelled`, `cancelling`,
      // `action_required` -- or one this adapter has never seen; waiting on it
      // would wait for a run nobody is advancing.
      if (status !== 'completed') {
        return {
          kind: 'failed',
          error: new BrandResearchError(
            'parallel',
            'research_unusable',
            `Parallel reported the run as ${status}`,
            providerRef,
          ),
        };
      }
      return readAnswer(taskId);
    },
  };
}
