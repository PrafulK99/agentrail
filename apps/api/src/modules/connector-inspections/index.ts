import type { FastifyPluginAsync } from 'fastify';

import { clientMetadataRoutes } from './client-metadata-routes.js';
import { connectorInspectionRoutes } from './routes.js';
import type { ConnectorInspectionService } from './service.js';

/**
 * A plugin's submission checks: the customer routes, and our hosted client metadata
 * document where the API has a public address. The runner's routes are the
 * simulation module's internal ones, under its runner stamp.
 */
export const connectorInspectionModule: FastifyPluginAsync<{
  readonly inspections: ConnectorInspectionService;
  /** The client metadata document's URL; absent, none is served. */
  readonly clientMetadataUrl: string | null;
}> = async (app, options) => {
  await app.register(connectorInspectionRoutes, {
    inspections: options.inspections,
  });
  if (options.clientMetadataUrl !== null)
    await app.register(clientMetadataRoutes, {
      clientId: options.clientMetadataUrl,
    });
};

export {
  createConnectorInspectionService,
  queueDailyInspection,
  type ConnectorInspectionService,
} from './service.js';
export {
  CLIENT_METADATA_PATH,
  clientMetadataUrlOf,
  createConnectorInspectionRunnerService,
  SilentInspectionError,
  UnclaimedInspectionError,
  type ConnectorInspectionRunnerService,
} from './runner-service.js';
export {
  countRunnerInspections,
  findLatestToolSnapshot,
} from './repository.js';
export { publicPagesOf } from './public-pages.js';
export type { ConnectorPages } from './scoring/inspection.js';
