import type { Inngest } from 'inngest';
import { z } from 'zod';

import type {
  AlternativesQuestion,
  AlternativesResearch,
  AlternativeValue,
} from '../../../ports/brand-research.js';
import { BrandResearchError } from '../../../ports/provider-failure.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import { EventContractError, invokedData } from '../../event-contract-error.js';

/**
 * Today's budget, kept: 180 looks, 10 seconds apart. Each look and
 * each sleep is a step of this child run, so the parent counts one step per
 * provider call.
 */
export const MAX_POLLS = 180;
export const POLL_INTERVAL_SECONDS = 10;
const POLL_INTERVAL = `${String(POLL_INTERVAL_SECONDS)}s`;

export const BRAND_VAULT_RESEARCH_PROVIDER = 'brand-vault-research-provider';

/**
 * Parts started a second, per provider, across every research run, spread
 * evenly. A run asks each provider in every missing kind's set at once (Exa
 * is in 7 of 8), and a create is never retried, so a provider's request rate
 * turned parts into failures: Exa allows a team 10 requests a second, its
 * polls included, and answered 429. Four
 * leaves the rest of Exa's ten for the polls of up to 50 active runs, 10
 * seconds apart.
 */
const STARTS_PER_SECOND = 4;

/**
 * What the parent invokes with: one alternatives question, built field by field by the parent's question builder.
 */
const lineSchema = z
  .object({
    key: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    category: z.string().nullable(),
    need: z.string().nullable(),
  })
  .strict();

export const researchProviderInputSchema = z
  .object({
    question: z
      .object({
        company: z.object({ name: z.string(), domain: z.string() }).strict(),
        line: lineSchema.nullable(),
        situations: z.array(z.string()),
        otherLines: z.array(z.string()),
        namedProduct: z.string().nullable(),
        lines: z.array(z.string()),
        processor: z.enum(['base', 'core', 'pro']),
      })
      .strict(),
  })
  .strict();

export type ResearchProviderInput = z.infer<typeof researchProviderInputSchema>;

/**
 * A provider's part ends with an answer or a failure, never neither. A
 * failure ends only this provider's part: the others in the set still answer
 * and the run still publishes. A child run that fails for good (its
 * retries ran out) is the parent's failed part as well.
 */
export type ResearchProviderResult =
  | { readonly kind: 'answered'; readonly values: readonly AlternativeValue[] }
  | { readonly kind: 'failed' };

const FAILED = { kind: 'failed' } as const;

/**
 * One alternatives question: start, then poll with a durable sleep between
 * looks. Called only with `step.invoke` from `brand-vault-research`.
 *
 * A create is never retried: no provider offers an idempotency key, so every
 * failure of `start` becomes a value. A poll is a plain read: a retriable
 * failure is thrown and Inngest retries the step; a terminal one becomes a
 * value. Every failure kept as a value is logged with `{ err }` and reported,
 * every time.
 */
export function createBrandVaultResearchProviderFunction(
  inngest: Inngest,
  input: {
    /** Absent when Parallel's key isn't set. */
    readonly alternatives?: AlternativesResearch;
    readonly telemetry: Telemetry;
    /** Overridden only so a test reaches the timeout without replaying 180 looks. */
    readonly maxPolls?: number;
  },
) {
  const { alternatives: provider, telemetry, maxPolls = MAX_POLLS } = input;
  const name = 'parallel';
  const note = (error: BrandResearchError) => {
    inngest.logger.error(
      { err: error },
      'Brand Vault research provider failed',
    );
    reportException(telemetry, error);
  };

  return inngest.createFunction(
    {
      id: BRAND_VAULT_RESEARCH_PROVIDER,
      retries: 4,
      throttle: {
        limit: STARTS_PER_SECOND,
        period: '1s',
        key: 'event.data.provider',
      },
    },
    async ({ event, step }): Promise<ResearchProviderResult> => {
      const parsed = researchProviderInputSchema.safeParse(
        invokedData(event.data),
      );
      if (!parsed.success)
        throw new EventContractError(
          'Brand Vault research provider contract failed',
          {
            cause: parsed.error,
          },
        );
      const question: AlternativesQuestion = parsed.data.question;
      if (provider === undefined)
        // Inside a step, so a replay notes it once.
        return step.run('not-configured', () => {
          note(
            new BrandResearchError(
              name,
              'provider_not_configured',
              `${name} has no key configured`,
            ),
          );
          return FAILED;
        });

      const started = await step.run('start', async () => {
        try {
          const run = await provider.start(question);
          return { kind: 'started' as const, taskId: run.taskId };
        } catch (error: unknown) {
          if (!(error instanceof BrandResearchError)) throw error;
          note(error);
          return FAILED;
        }
      });
      if (started.kind === 'failed') return FAILED;

      for (let look = 0; look < maxPolls; look += 1) {
        // Sequential: each look waits for the sleep before it.
        // eslint-disable-next-line no-await-in-loop
        const polled = await step.run(`poll-${String(look)}`, async () => {
          try {
            const outcome = await provider.poll(started.taskId);
            if (outcome.kind !== 'failed') return outcome;
            note(outcome.error);
            return FAILED;
          } catch (error: unknown) {
            // A retriable poll failure is thrown for Inngest to retry.
            if (!(error instanceof BrandResearchError) || error.retriable)
              throw error;
            note(error);
            return FAILED;
          }
        });
        if (polled.kind !== 'pending') return polled;
        // eslint-disable-next-line no-await-in-loop
        await step.sleep(`wait-${String(look)}`, POLL_INTERVAL);
      }
      return step.run('timed-out', () => {
        note(
          new BrandResearchError(
            name,
            'research_timed_out',
            `${name} had not finished after ${String(maxPolls)} looks`,
          ),
        );
        return FAILED;
      });
    },
  );
}
