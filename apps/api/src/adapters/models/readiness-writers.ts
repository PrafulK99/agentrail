import {
  ModelProviderError,
  type ModelClient,
  type ModelProvider,
} from '../../ports/model-client.js';
import {
  CompanyCategoryProviderError,
  type CompanyCategoryWriter,
} from '../../ports/readiness-company-category.js';
import {
  ProductTermError,
  type ProductTermWriter,
} from '../../ports/readiness-lookups.js';
import {
  SummaryProviderError,
  type SummaryWriter,
} from '../../ports/readiness-summary.js';
import {
  COMPANY_CATEGORY_SYSTEM,
  NONE,
  companyCategoryAnswerSchema,
  companyCategoryMessage,
  companyCategoryOutputSchema,
} from '../../prompts/readiness-company-category/prompt.js';
import {
  PRODUCT_TERM_OUTPUT_SCHEMA,
  PRODUCT_TERM_SYSTEM,
  productTermAnswerSchema,
  productTermMessage,
} from '../../prompts/readiness-product-term/prompt.js';
import { SUMMARY_SYSTEM } from '../../prompts/readiness-summary/instructions.js';

/**
 * The readiness questions the model router sends, each written once against
 * `ModelClient`: its prompt, its answer's shape, and how the answer is read
 * back. Which provider and model answer is the route's (`router.ts`). A
 * provider's failure comes back as the question's own error, naming the
 * provider, so the scoring job handles every provider's failures the same way.
 */

/** A question's own error, as each port declares it. */
type QuestionError = new (
  provider: ModelProvider,
  retriable: boolean,
  failure: string,
  providerRef: string | null,
  options?: ErrorOptions & { readonly status?: number },
) => Error;

/** The router's error, in the question's own; anything else is rethrown untouched. */
function rethrownAs(Kind: QuestionError) {
  return (error: unknown): never => {
    if (!(error instanceof ModelProviderError)) throw error;
    throw new Kind(
      error.provider,
      error.retriable,
      error.failure,
      error.providerRef,
      {
        cause: error,
        ...(error.status === null ? {} : { status: error.status }),
      },
    );
  };
}

/** The text as JSON; text that is not JSON is undefined, which no answer matches. */
function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

const WRONG_SHAPE = 'the answer did not have the expected shape';

/** The one-line summary: the facts as JSON, one sentence back. */
export function createSummaryWriter(client: ModelClient): SummaryWriter {
  return {
    async write(model, facts) {
      const reply = await client
        .ask({ model, system: SUMMARY_SYSTEM, user: JSON.stringify(facts) })
        .catch(rethrownAs(SummaryProviderError));
      const sentence = reply.text.trim();
      if (sentence === '')
        throw new SummaryProviderError(
          client.provider,
          false,
          WRONG_SHAPE,
          reply.requestId,
        );
      return sentence;
    },
  };
}

/** The brand search's product term: `{"term": string | null}`. */
export function createProductTermWriter(
  client: ModelClient,
): ProductTermWriter {
  return {
    async write(model, input) {
      const reply = await client
        .ask({
          model,
          system: PRODUCT_TERM_SYSTEM,
          user: productTermMessage(input),
          answerSchema: {
            name: 'product_term',
            schema: PRODUCT_TERM_OUTPUT_SCHEMA,
          },
        })
        .catch(rethrownAs(ProductTermError));
      const answer = productTermAnswerSchema.safeParse(parsedJson(reply.text));
      if (!answer.success)
        throw new ProductTermError(
          client.provider,
          false,
          WRONG_SHAPE,
          reply.requestId,
          { cause: answer.error },
        );
      return { model, term: answer.data.term };
    },
  };
}

/**
 * A community company's category and name: the category one of the list's
 * names or `none` (an enum, so an answer off the list cannot arrive), the
 * name a string or `none`, read back through the same shape.
 */
export function createCompanyCategoryWriter(
  client: ModelClient,
): CompanyCategoryWriter {
  return {
    async write(model, input) {
      const names = input.categories.map((category) => category.name);
      const reply = await client
        .ask({
          model,
          system: COMPANY_CATEGORY_SYSTEM,
          user: companyCategoryMessage(input),
          answerSchema: {
            name: 'company_category',
            schema: companyCategoryOutputSchema(names),
          },
        })
        .catch(rethrownAs(CompanyCategoryProviderError));
      const answer = companyCategoryAnswerSchema(names).safeParse(
        parsedJson(reply.text),
      );
      if (!answer.success)
        throw new CompanyCategoryProviderError(
          client.provider,
          false,
          WRONG_SHAPE,
          reply.requestId,
          { cause: answer.error },
        );
      const { category, name } = answer.data;
      const written = name.trim();
      return {
        category: category === NONE ? null : category,
        name: written === '' || written === NONE ? null : written,
      };
    },
  };
}
