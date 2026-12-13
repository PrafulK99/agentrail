import { NonRetriableError, StepError, type Inngest } from 'inngest';
import type { z } from 'zod';

import type {
  Candidate,
  CompanyContext,
} from '../../../modules/brand-vaults/research/candidate.js';
import {
  extractionQuestion,
  type ExtractionPoint,
} from '../../../modules/brand-vaults/research/extraction.js';
import type {
  ExtractionJob,
  ResearchService,
  RoundDocument,
} from '../../../modules/brand-vaults/research/research-service.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import type {
  BrandVaultModel,
  BrandVaultReply,
} from '../../../ports/brand-vault-model.js';
import { ModelProviderError } from '../../../ports/model-client.js';
import {
  EXTRACTION_EXAMPLES,
  EXTRACTION_SYSTEM,
  extractionMessage,
} from '../../../prompts/brand-vaults/extraction-system.js';

/**
 * A model's answer that is not its question's JSON. Structured output
 * constrains the answer to the schema, so this is a truncated or refused
 * answer. It fails nothing: that question's candidates are dropped, the run
 * goes on, and the error is logged and reported.
 */
export class BrandVaultModelAnswerError extends Error {
  override readonly name = 'BrandVaultModelAnswerError';
}

/**
 * Rows of an understanding answer thrown away by code: a quote not found in
 * the document it names, or a docs page no document links. Never asked
 * again; reported once per answer, with the counts by reason and no content.
 */
export class BrandVaultRowsDroppedError extends Error {
  override readonly name = 'BrandVaultRowsDroppedError';
}

/**
 * An answer outside its schema, as the reasons it is asked again with. Zod's issues name the field and
 * the rule, never the value.
 */
export function schemaProblems(error: z.ZodError): string[] {
  return error.issues.map(
    (issue) => `${issue.path.join('.') || 'The answer'}: ${issue.message}`,
  );
}

/** A model's finished answer as JSON, or the error that drops its question. */
export type ModelAnswer =
  | { readonly kind: 'answered'; readonly json: unknown }
  | { readonly kind: 'dropped'; readonly error: BrandVaultModelAnswerError };

/** The JSON of a model's finished answer, from its text block. */
export function readAnswer(
  reply: BrandVaultReply,
  question: string,
): ModelAnswer {
  if (!reply.finished || reply.text === null)
    return {
      kind: 'dropped',
      error: new BrandVaultModelAnswerError(
        `Reading the ${question} answer failed: the model stopped with ${String(reply.stopReason)}`,
      ),
    };
  try {
    return { kind: 'answered', json: JSON.parse(reply.text) as unknown };
  } catch (error: unknown) {
    // Text that is not JSON is the one case this names.
    if (!(error instanceof SyntaxError)) throw error;
    return {
      kind: 'dropped',
      error: new BrandVaultModelAnswerError(
        `Reading the ${question} answer failed: it is not JSON`,
        { cause: error },
      ),
    };
  }
}

/**
 * Logs and reports a dropped question, every time one is dropped.
 * Called inside the question's
 * own `step.ai.wrap`, so a replay reads the stored step and notes nothing.
 */
export function droppedQuestionNote(
  inngest: Inngest,
  telemetry: Telemetry,
): (error: BrandVaultModelAnswerError) => void {
  return (error) => {
    inngest.logger.error({ err: error }, 'Brand Vault model question dropped');
    reportException(telemetry, error);
  };
}

/** One extraction question's outcome, as its step stores it. */
export type ExtractionOutcome =
  | { readonly kind: 'answered'; readonly candidates: Candidate[] }
  | { readonly kind: 'dropped' };

/**
 * Why a page's extraction question failed once its retries ran out (decided
 * 2026-11-04, card 20): the provider kept rate-limiting, stayed overloaded,
 * never answered in time, or refused the request. Each is its own class, so
 * the step's `StepError`, which keeps only the original's name and message,
 * still says which one it was.
 */
export type ExtractionFailure =
  'rate_limited' | 'overloaded' | 'timed_out' | 'refused';

/** The provider answered 429 on every attempt. */
export class BrandVaultExtractionRateLimitedError extends Error {
  override readonly name = 'BrandVaultExtractionRateLimitedError';
}

/** The provider answered 529 (overloaded) or 503 on every attempt. */
export class BrandVaultExtractionOverloadedError extends Error {
  override readonly name = 'BrandVaultExtractionOverloadedError';
}

/** The request never completed: a timeout or a dropped connection, every attempt. */
export class BrandVaultExtractionTimedOutError extends Error {
  override readonly name = 'BrandVaultExtractionTimedOutError';
}

/**
 * The provider refused the request itself (a 4xx other than 429): asking
 * again fails the same way, so the step is not retried.
 */
export class BrandVaultExtractionRefusedError extends NonRetriableError {
  override readonly name = 'BrandVaultExtractionRefusedError';
}

/**
 * The provider refused our account itself: no credit or no quota
 * (`ModelProviderError.accountRefusal`). Every question of the run would be
 * refused the same way, so this is not one failed question: it is in no
 * `FAILURE_OF` entry, the run fails through its failure handler with the
 * "problem on our side" sentence, and nothing is decided or published. A run
 * that went on would retire every stored fact its refused stages no longer
 * read (prod, 2026-11-23: 30 API facts read from one openapi.json).
 */
export class BrandVaultModelAccountRefusedError extends NonRetriableError {
  override readonly name = 'BrandVaultModelAccountRefusedError';
}

const FAILURE_OF: Readonly<Record<string, ExtractionFailure>> = {
  BrandVaultExtractionRateLimitedError: 'rate_limited',
  BrandVaultExtractionOverloadedError: 'overloaded',
  BrandVaultExtractionTimedOutError: 'timed_out',
  BrandVaultExtractionRefusedError: 'refused',
};

/**
 * The provider's failure as the class that names it, keeping the provider's
 * error as its cause; a refusal of the account first, whatever its status
 * (Anthropic's spend limit is a 429). Any other status (a 500, a 502) is not
 * one of these and is thrown as the provider error it is.
 */
export function extractionFailure(
  error: ModelProviderError,
  question: string,
): Error {
  const message = `Asking the ${question} question failed: ${error.message}`;
  if (error.accountRefusal !== null)
    return new BrandVaultModelAccountRefusedError(message, { cause: error });
  if (error.status === 429)
    return new BrandVaultExtractionRateLimitedError(message, { cause: error });
  if (error.status === 529 || error.status === 503)
    return new BrandVaultExtractionOverloadedError(message, { cause: error });
  if (error.status === null && error.retriable)
    return new BrandVaultExtractionTimedOutError(message, { cause: error });
  if (!error.retriable)
    return new BrandVaultExtractionRefusedError(message, { cause: error });
  return error;
}

/** A question's step outcome, or the failure that ended it after its retries. */
export type ExtractionStepOutcome =
  | ExtractionOutcome
  | { readonly kind: 'failed'; readonly failure: ExtractionFailure };

/**
 * Runs one question's step. When its retries ran out on one of the four
 * failures, only that question of that page ends: the failure is logged and
 * reported with its class, and the run goes on with the other pages. Any
 * other error throws.
 */
export async function extractionStep<Outcome = ExtractionOutcome>(
  run: () => Promise<Outcome>,
  report: (error: StepError, failure: ExtractionFailure) => void,
): Promise<
  Outcome | { readonly kind: 'failed'; readonly failure: ExtractionFailure }
> {
  try {
    return await run();
  } catch (error: unknown) {
    if (!(error instanceof StepError)) throw error;
    const failure = FAILURE_OF[error.name];
    if (failure === undefined) throw error;
    report(error, failure);
    return { kind: 'failed', failure };
  }
}

/** Logs and reports a page's failed question, by its class. */
export function failedPageNote(
  inngest: Inngest,
  telemetry: Telemetry,
): (error: StepError, failure: ExtractionFailure) => void {
  return (error, failure) => {
    inngest.logger.error(
      { err: error, failure, stepId: error.stepId },
      'Brand Vault page extraction failed',
    );
    reportException(telemetry, error);
  };
}

/** What `step.ai.wrap` records as an extraction step's input: no page text. */
export interface ExtractionAsked {
  readonly point: ExtractionPoint;
  readonly url: string;
  readonly sha256: string;
}

/**
 * One extraction question about one set of bytes, with every document that
 * served them: `/pricing` and its `/pricing.md` copy are one page to ask
 * about, and each stays a source of what the answer finds.
 */
export interface ExtractionAsk {
  readonly point: ExtractionPoint;
  readonly sha256: string;
  readonly documents: readonly [RoundDocument, ...RoundDocument[]];
}

/** The jobs as one ask per question and bytes, in the jobs' order. */
export function extractionAsks(
  jobs: readonly ExtractionJob[],
): ExtractionAsk[] {
  const asks = new Map<string, ExtractionAsk>();
  for (const job of jobs) {
    const key = `${job.point}:${job.sha256}`;
    const ask = asks.get(key);
    asks.set(
      key,
      ask === undefined
        ? { point: job.point, sha256: job.sha256, documents: [job.document] }
        : { ...ask, documents: [...ask.documents, job.document] },
    );
  }
  return [...asks.values()];
}

/**
 * One extraction question about one set of bytes, as the step id, the
 * function `step.ai.wrap` runs and the input it records. The
 * page is read from storage by its hash inside the step, so its text never
 * enters run state: the step stores the candidates the answer gave, once per
 * document that served the bytes.
 */
export function extractionCall(
  deps: {
    readonly research: ResearchService;
    readonly model: BrandVaultModel;
    readonly dropped: (error: BrandVaultModelAnswerError) => void;
  },
  input: {
    readonly ask: ExtractionAsk;
    readonly company: CompanyContext;
    readonly workspaceId: string;
  },
):
  | {
      readonly id: string;
      readonly run: (asked: ExtractionAsked) => Promise<ExtractionOutcome>;
      readonly asked: ExtractionAsked;
    }
  | undefined {
  const { ask, company, workspaceId } = input;
  const question = extractionQuestion(ask.point);
  if (question === undefined) return undefined;
  const id = `extract:${ask.point}:${ask.sha256}`;
  const [page] = ask.documents;
  return {
    id,
    asked: { point: ask.point, url: page.url, sha256: ask.sha256 },
    run: async () => {
      const pageText = await deps.research.pageText(page, workspaceId);
      const reply = await deps.model
        .ask({
          model: question.model,
          system: EXTRACTION_SYSTEM,
          user: extractionMessage({
            company: company.name,
            domain: company.domain,
            question: question.question.replaceAll('{main}', company.name),
            page: { url: page.finalUrl, text: pageText },
            examples: EXTRACTION_EXAMPLES[question.id],
          }),
          schema: question.outputSchema,
        })
        .catch((error: unknown) => {
          if (!(error instanceof ModelProviderError)) throw error;
          throw extractionFailure(error, id);
        });
      const answer = readAnswer(reply, id);
      if (answer.kind === 'dropped') {
        deps.dropped(answer.error);
        return { kind: 'dropped' };
      }
      return {
        kind: 'answered',
        candidates: ask.documents.flatMap((document) =>
          deps.research.extractionCandidates({
            job: { point: ask.point, sha256: ask.sha256, document },
            answer: answer.json,
            pageText,
            company,
          }),
        ),
      };
    },
  };
}
