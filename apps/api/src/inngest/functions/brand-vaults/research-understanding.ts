import type { GetStepTools, Inngest } from 'inngest';

import type {
  Candidate,
  CompanyContext,
  EntityRef,
} from '../../../modules/brand-vaults/research/candidate.js';
import { hostPathKey } from '../../../modules/brand-vaults/research/candidate.js';
import {
  isJobSurface,
  jobListerCandidates,
  lowerCaseIds,
  numberedSources,
  quoteNumberedSources,
  type DroppedRows,
  type FoundJob,
  type KeyedSurface,
  type LineUnderstanding,
  type ListSource,
  type ProfileProduct,
} from '../../../modules/brand-vaults/research/lists.js';
import {
  applyResolution,
  bothPasses,
  linePrefixes,
  readResolveAnswer,
  type ResolvePass,
} from '../../../modules/brand-vaults/research/resolve.js';
import type { ResearchService } from '../../../modules/brand-vaults/research/research-service.js';
import type { InsideDocument } from '../../../modules/brand-vaults/attempts/index.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import type {
  BrandVaultModel,
  BrandVaultModels,
} from '../../../ports/brand-vault-model.js';
import { ModelProviderError } from '../../../ports/model-client.js';
import {
  jobListerAnswerSchema,
  jobListerMessages,
  jobListerOutputSchema,
} from '../../../prompts/brand-vaults/job-lister.js';
import { LIST_LAYOUTS } from '../../../prompts/brand-vaults/list-prompts.js';
import {
  RESOLVE_ANSWER_SCHEMA,
  RESOLVE_MODEL,
  RESOLVE_OUTPUT_SCHEMA,
  resolveMessages,
} from '../../../prompts/brand-vaults/resolve.js';
import {
  VALIDATOR_RETRIES,
  askWithRetries,
} from '../../../modules/workflows/workflow-drafting.js';
import {
  BrandVaultModelAnswerError,
  BrandVaultRowsDroppedError,
  droppedQuestionNote,
  extractionFailure,
  extractionStep,
  failedPageNote,
  readAnswer,
  schemaProblems,
} from './research-questions.js';

/**
 * The understanding's questions that research and discovery both ask:
 * the job lister of
 * one line over the documents it is given, and the two resolve passes. One
 * copy, so a job found inside the product is listed and keyed exactly as a
 * job found on the public site.
 */

type Step = GetStepTools<Inngest.Any>;

/** A signed-in view's document kind; a line with one gets the screen-operations rule. */
export const SIGNED_IN_VIEW: InsideDocument['kind'] = 'signed_in_view';

/**
 * How one function asks its model questions, built once per run: each
 * reply's tokens logged, a dropped answer logged and reported in a step of
 * its own, a provider's failure ending only its question.
 */
export function understandingAsks(input: {
  readonly inngest: Inngest;
  readonly step: Step;
  readonly telemetry: Telemetry;
}) {
  const { inngest, step, telemetry } = input;
  const dropped = droppedQuestionNote(inngest, telemetry);
  const failedPage = failedPageNote(inngest, telemetry);

  /**
   * One model question, inside its `step.ai.wrap` step: the reply, or a
   * provider's failure as its class, so Inngest retries the step and, once
   * its retries run out, only this question's part ends (`extractionStep`).
   * Each reply's tokens are logged, so a run's spend can be measured.
   */
  const askReply = async (
    model: BrandVaultModel,
    id: string,
    question: Parameters<BrandVaultModel['ask']>[0],
  ) => {
    const reply = await model.ask(question).catch((error: unknown) => {
      if (!(error instanceof ModelProviderError)) throw error;
      throw extractionFailure(error, id);
    });
    if (reply.usage !== null)
      inngest.logger.info(
        { question: id, model: question.model, ...reply.usage },
        'Brand Vault research model usage',
      );
    return reply;
  };

  /** `askReply`'s JSON, or undefined when the answer is dropped (logged and reported). */
  const askModel = async (
    model: BrandVaultModel,
    id: string,
    question: Parameters<BrandVaultModel['ask']>[0],
  ): Promise<unknown> => {
    const reply = await askReply(model, id, question);
    const answer = readAnswer(reply, id);
    if (answer.kind === 'dropped') {
      dropped(answer.error);
      return undefined;
    }
    return answer.json;
  };

  /**
   * An understanding question asked again with what was wrong, up to the
   * validator's retries; rows naming the company are left out and reported.
   * A dropped question is logged and reported in a step of its own, so a
   * replay notes nothing, and the run goes on. A provider's failure ends
   * only this question once Inngest's retries run out (`extractionStep`).
   */
  const askUnderstanding = <
    Tried extends {
      readonly kind: 'answered' | 'rejected';
      readonly reasons?: readonly string[];
    },
  >(
    id: string,
    attempt: (id: string, problems: readonly string[]) => Promise<Tried>,
  ) =>
    extractionStep(async () => {
      const { outcome, reasons } = await askWithRetries(
        (n, problems) => attempt(`${id}:${String(n)}`, problems),
        (tried: Tried) => tried.reasons ?? [],
      );
      if (outcome.kind === 'answered') {
        if (reasons.length > 0)
          await step.run(`${id}:dropped`, () => {
            const error = new BrandVaultRowsDroppedError(
              `The ${id} answer still had ${String(reasons.length)} rows naming the company after ${String(VALIDATOR_RETRIES + 1)} tries; they were left out`,
            );
            inngest.logger.error(
              { err: error, question: id, names_company: reasons.length },
              'Brand Vault answer rows dropped',
            );
            reportException(telemetry, error);
          });
        return outcome;
      }
      await step.run(`${id}:dropped`, () => {
        dropped(
          new BrandVaultModelAnswerError(
            `The ${id} answer was dropped after ${String(VALIDATOR_RETRIES + 1)} tries: ${reasons.join(' ')}`,
          ),
        );
      });
      return { kind: 'dropped' as const };
    }, failedPage);

  /** Rows an answer's code check threw away: one report per answer, counts only. */
  const rowsDropped = (id: string, counts: DroppedRows) => {
    if (counts.quote_not_found + counts.page_not_listed === 0) return;
    const error = new BrandVaultRowsDroppedError(
      `The ${id} answer had rows thrown away: ${String(counts.quote_not_found)} quote not found, ${String(counts.page_not_listed)} page not listed`,
    );
    inngest.logger.error(
      { err: error, question: id, ...counts },
      'Brand Vault answer rows dropped',
    );
    reportException(telemetry, error);
  };

  return {
    step,
    dropped,
    failedPage,
    askReply,
    askModel,
    askUnderstanding,
    rowsDropped,
  };
}

export type UnderstandingAsks = ReturnType<typeof understandingAsks>;

/**
 * One line's job lister over the documents `sources` reads, inside its
 * `step.ai.wrap` steps so their text never enters run state. A source
 * labelled `signed_in_view` gives the line the screen-operations rule (PR
 * #814). Null when the question was dropped or failed, or had no document.
 */
export async function listLineJobs(
  asks: UnderstandingAsks,
  input: {
    readonly id: string;
    readonly models: Pick<BrandVaultModels, 'jobLister'>;
    readonly company: CompanyContext;
    readonly product: ProfileProduct;
    readonly otherLines: readonly string[];
    readonly understanding: LineUnderstanding;
    /**
     * Surfaces by the key research stores them under, listed after the
     * line's own as they are: the company's (`companySurfacesRead`,
     * `companyJobSurfaces`), or a stored line's.
     */
    readonly keyedSurfaces: readonly KeyedSurface[];
    readonly sources: () => Promise<readonly ListSource[]>;
  },
): Promise<{ candidates: Candidate[]; jobs: FoundJob[] } | null> {
  const { models, product, understanding } = input;
  const situations = understanding.situations.map((situation, index) => ({
    ...situation,
    id: `s${String(index + 1)}`,
  }));
  const seen = new Set<string>();
  const surfaces = [
    ...product.surfaces.flatMap(({ kind, url }) => {
      const key = hostPathKey(url);
      return key === null ? [] : [{ kind, key }];
    }),
    ...input.keyedSurfaces,
  ].filter(({ kind, key }) => {
    const id = `${kind} ${key}`;
    // No job is done on documentation or a sign-up page, the line's own
    // included (`isJobSurface`).
    if (!isJobSurface(kind) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const listed = surfaces.map((surface, index) => ({
    id: `u${String(index + 1)}`,
    kind: surface.kind,
    address: surface.key,
    entity: { kind: surface.kind, key: surface.key },
  }));
  const outcome = await asks.askUnderstanding(input.id, (id, problems) =>
    asks.step.ai.wrap(id, async () => {
      const sources = numberedSources([...(await input.sources())]);
      const idsOf = {
        documents: sources.map((source) => source.id),
        surfaces: listed.map((surface) => surface.id),
        situations: situations.map((situation) => situation.id),
      };
      if (idsOf.documents.length === 0)
        return { kind: 'answered' as const, read: null };
      const reply = await asks.askReply(models.jobLister.model, id, {
        model: models.jobLister.modelId,
        ...jobListerMessages({
          company: input.company,
          line: { name: product.name, line: product.line },
          otherLines: [...input.otherLines],
          category: understanding.category,
          audiences: understanding.audiences,
          situations,
          surfaces: listed,
          documents: quoteNumberedSources(sources),
          layout: LIST_LAYOUTS[models.jobLister.layout],
          problems,
          signedIn: sources.some(({ label }) => label === SIGNED_IN_VIEW),
        }),
        schema: jobListerOutputSchema(idsOf),
      });
      const answer = readAnswer(reply, id);
      if (answer.kind === 'dropped')
        return {
          kind: 'rejected' as const,
          reasons: [answer.error.message],
        };
      const parsed = jobListerAnswerSchema(idsOf).safeParse(
        lowerCaseIds(answer.json),
      );
      if (!parsed.success)
        return {
          kind: 'rejected' as const,
          reasons: schemaProblems(parsed.error),
        };
      const read = jobListerCandidates({
        answer: parsed.data,
        sources,
        product,
        surfaces: listed,
        situations,
      });
      asks.rowsDropped(id, read.dropped);
      return {
        kind: 'answered' as const,
        read: { candidates: read.candidates, jobs: read.jobs },
      };
    }),
  );
  if (outcome.kind !== 'answered' || outcome.read === null) return null;
  return outcome.read;
}

/**
 * The run's new names against the stored vault, in two passes: lines and competitors, then every job and situation under its line's
 * stored key, compared only inside its line. Each pass is code first, then
 * one resolve question per kind (and line) code left names of. A dropped or
 * failed question keeps its names apart, as "new".
 */
export async function resolveNames(
  asks: UnderstandingAsks,
  input: {
    readonly models: Pick<BrandVaultModels, 'resolve'>;
    readonly research: Pick<ResearchService, 'resolveQuestions'>;
    readonly db: <T>(work: () => Promise<T>) => Promise<T>;
    readonly scope: { readonly orgId: string; readonly workspaceId: string };
    readonly company: CompanyContext;
    readonly candidates: readonly Candidate[];
  },
): Promise<[string, EntityRef][]> {
  const { step } = asks;
  const { scope, company } = input;
  const resolvePass = async (
    pass: ResolvePass,
    candidates: readonly Candidate[],
  ): Promise<[string, EntityRef][]> => {
    const found = await step.run(
      pass === 'lines' ? 'resolve' : `resolve:${pass}`,
      () =>
        input.db(() =>
          input.research.resolveQuestions(scope, { candidates, company, pass }),
        ),
    );
    const answers = await Promise.all(
      found.questions.map(async (question) => {
        const id =
          question.line === null
            ? `resolve:${question.kind}`
            : `resolve:${question.kind}:${question.line}`;
        const outcome = await extractionStep(
          () =>
            step.ai.wrap(id, async () => {
              const json = await asks.askModel(input.models.resolve, id, {
                model: RESOLVE_MODEL.id,
                ...resolveMessages({
                  company: `${company.name} (${company.domain})`,
                  stored: question.stored.map(
                    ({ id: itemId, kind, name, source }) => ({
                      id: itemId,
                      kind,
                      line: question.line,
                      name,
                      source,
                    }),
                  ),
                  fresh: question.fresh.map(({ id: itemId, name, source }) => ({
                    id: itemId,
                    line: question.line,
                    name,
                    source,
                  })),
                }),
                schema: RESOLVE_OUTPUT_SCHEMA,
              });
              if (json === undefined) return { kind: 'dropped' as const };
              return {
                kind: 'answered' as const,
                sameAs: readResolveAnswer(
                  question,
                  RESOLVE_ANSWER_SCHEMA.parse(json),
                ),
              };
            }),
          asks.failedPage,
        );
        return outcome.kind === 'answered' ? outcome.sameAs : [];
      }),
    );
    return [...found.sameAs, ...answers.flat()];
  };
  const lines = await resolvePass('lines', input.candidates);
  const first = [...lines, ...linePrefixes(input.candidates, new Map(lines))];
  const jobs = await resolvePass(
    'jobs',
    applyResolution(input.candidates, new Map(first)),
  );
  return bothPasses(first, jobs);
}
