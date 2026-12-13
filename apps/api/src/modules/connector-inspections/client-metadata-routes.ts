import { INSPECTION_REDIRECT_URI } from '@agentrail/contracts';
import type { FastifyPluginAsync } from 'fastify';

import { CLIENT_METADATA_PATH } from './runner-service.js';

/**
 * Our OAuth client metadata document (Client ID Metadata Documents): an
 * authorization server that reads one takes this URL as the client id and
 * reads the client from it, so a submission check needs no registration
 * there. Public and static: it names only our client and the loopback
 * address the runner reads the code from.
 */
export const clientMetadataRoutes: FastifyPluginAsync<{
  /** This document's own URL, which is the client id. */
  readonly clientId: string;
}> = (app, { clientId }) => {
  const document = {
    client_id: clientId,
    client_name: 'Agentrail submission check',
    redirect_uris: [INSPECTION_REDIRECT_URI],
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  } as const;
  app.get(
    CLIENT_METADATA_PATH,
    { schema: { hide: true } },
    async (_request, reply) =>
      reply.header('cache-control', 'public, max-age=3600').send(document),
  );
  return Promise.resolve();
};
