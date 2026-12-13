import {
  adminBenchmarkItemListSchema,
  adminBenchmarkItemParamsSchema,
  adminBenchmarkItemSchema,
  adminBenchmarkKindQuerySchema,
  adminBenchmarkLabelRequestSchema,
  adminBenchmarkLabelSchema,
} from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';

import type { JudgingBenchmarkLabelling } from './benchmark-labelling.js';

export interface JudgingBenchmarkRoutesOptions {
  readonly labelling: JudgingBenchmarkLabelling;
  /** The operator a stamped request acts for, from the admin plugin's hook. */
  readonly operatorOf: (request: FastifyRequest) => string;
}

/**
 * The admin panel's labelling page for the judge benchmark. Registered by
 * the admin plugin, inside it, so the admin stamp's one hook covers every
 * route here. The labeller is the operator the stamp names.
 */
export const judgingBenchmarkRoutes: FastifyPluginAsync<
  JudgingBenchmarkRoutesOptions
> = (app, { labelling, operatorOf }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/admin/judging-benchmark/items',
    {
      schema: {
        querystring: adminBenchmarkKindQuerySchema,
        response: { 200: adminBenchmarkItemListSchema },
      },
    },
    (request) => labelling.unlabelled(request.query.kind, operatorOf(request)),
  );

  typed.get(
    '/admin/judging-benchmark/items/:kind/:runId/:item',
    {
      schema: {
        params: adminBenchmarkItemParamsSchema,
        response: { 200: adminBenchmarkItemSchema },
      },
    },
    (request) =>
      labelling.item(
        request.params.kind,
        request.params.runId,
        request.params.item,
      ),
  );

  typed.put(
    '/admin/judging-benchmark/items/:kind/:runId/:item/label',
    {
      schema: {
        params: adminBenchmarkItemParamsSchema,
        body: adminBenchmarkLabelRequestSchema,
        response: { 200: adminBenchmarkLabelSchema },
      },
    },
    (request) =>
      labelling.label(
        request.params.kind,
        request.params.runId,
        request.params.item,
        operatorOf(request),
        request.body.answer,
      ),
  );

  return Promise.resolve();
};
