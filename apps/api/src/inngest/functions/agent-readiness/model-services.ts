import type { BlobStore } from '@agentrail/blob-storage';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  createCompanyCategoryWriter,
  createProductTermWriter,
  createSummaryWriter,
} from '../../../adapters/models/readiness-writers.js';
import { createModelRouter } from '../../../adapters/models/router.js';
import {
  createReadinessCompanyCategoryService,
  createReadinessLookupsService,
  createReadinessSummaryService,
  type LookupSourceSettings,
  type ReadinessCompanyCategoryService,
  type ReadinessLookupsService,
  type ReadinessSummaryService,
  type ScanRef,
} from '../../../modules/agent-readiness/index.js';
import type { ReadinessConfig } from '../../../plugins/config.js';
import type { ModelClient } from '../../../ports/model-client.js';

/**
 * The readiness services that ask a model, through the model router: each
 * question's writer on the client its route names, or the setting that
 * route's provider needs that is not set. A workspace's scans and public ones
 * get their own lookups and summary, differing only in their routes; the
 * company category is asked of public scans alone.
 */
export function createReadinessModelServices(input: {
  readonly database: DatabaseRuntime['db'];
  readonly store: Promise<BlobStore>;
  readonly sources: LookupSourceSettings;
  readonly models: ReadinessConfig['models'];
}): {
  readonly lookups: Readonly<Record<ScanRef['owner'], ReadinessLookupsService>>;
  readonly summary: Readonly<Record<ScanRef['owner'], ReadinessSummaryService>>;
  readonly companyCategory: ReadinessCompanyCategoryService;
} {
  const { routes } = input.models;
  const router = createModelRouter(input.models.providers);
  const routed = <W>(route: string, writer: (client: ModelClient) => W) => {
    const client = router.clientFor(route, null);
    return 'notSet' in client ? client : writer(client);
  };
  const lookups = (route: string) =>
    createReadinessLookupsService({
      store: input.store,
      productTerm: {
        model: route,
        writer: routed(route, createProductTermWriter),
      },
      sources: input.sources,
    });
  const summary = (route: string) =>
    createReadinessSummaryService({
      model: route,
      writer: routed(route, createSummaryWriter),
    });
  return {
    lookups: {
      workspace: lookups(routes.productTerm.workspace),
      public: lookups(routes.productTerm.public),
    },
    summary: {
      workspace: summary(routes.summary.workspace),
      public: summary(routes.summary.public),
    },
    companyCategory: createReadinessCompanyCategoryService({
      database: input.database,
      model: routes.companyCategory,
      writer: routed(routes.companyCategory, createCompanyCategoryWriter),
    }),
  };
}
