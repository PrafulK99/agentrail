import type {
  brandVaultResearchResponseSchema,
  brandVaultResponseSchema,
} from '@agentrail/contracts';
import type { z } from 'zod';
import { domain, ids, product, sampleId } from './company.js';

export function brandVault(): z.infer<typeof brandVaultResponseSchema> {
  return {
    versionId: ids.vault,
    entities: [
      {
        id: ids.product,
        kind: 'product',
        domain,
        facts: [
          {
            id: sampleId(171),
            entityId: ids.product,
            attribute: 'name',
            value: { text: product.name },
            linkedEntityId: null,
          },
          {
            id: sampleId(172),
            entityId: ids.product,
            attribute: 'category',
            value: {
              category: 'Repository automation',
              need: 'Connect and sync GitHub repositories',
            },
            linkedEntityId: null,
          },
        ],
      },
      { id: sampleId(173), kind: 'docs', domain: `docs.${domain}`, facts: [] },
      { id: sampleId(186), kind: 'web_app', domain, facts: [] },
      { id: sampleId(174), kind: 'api', domain: `api.${domain}`, facts: [] },
      {
        id: sampleId(175),
        kind: 'mcp_server',
        domain: `mcp.${domain}`,
        facts: [],
      },
    ],
  };
}

export function vaultResearch(): z.infer<
  typeof brandVaultResearchResponseSchema
> {
  return {
    newestRun: { id: sampleId(176), status: 'finished', failureCause: null },
    couldNotRead: [],
  };
}
