import type {
  AccessReadResponse,
  starterRepositoryPageSchema,
  testCredentialListResponseSchema,
} from '@agentrail/contracts';
import type { z } from 'zod';
import { domain, pageOf, sampleId } from './company.js';

export function starterRepositories(
  page: number,
  pageSize: number,
): z.infer<typeof starterRepositoryPageSchema> {
  return pageOf(
    [
      {
        id: sampleId(185),
        displayName: 'Kestrel starter',
        url: `https://git.${domain}/kestrel/starter`,
        ref: 'main',
        frameworks: ['Node.js'],
        tags: ['Installation'],
        isDefault: true,
        state: 'ready',
      },
    ],
    page,
    pageSize,
  );
}

export function testCredentials(): z.infer<
  typeof testCredentialListResponseSchema
> {
  return {
    items: [
      {
        surfaceEntityId: sampleId(186),
        kind: 'login',
        login: 'agent@example.com',
        signInUrl: `https://${domain}/login`,
        agentrailAccount: true,
      },
    ],
    nextCursor: null,
  };
}

export function access(): AccessReadResponse {
  return {
    state: 'signed_in',
    reason: null,
    stoppedBy: null,
    surface: {
      id: sampleId(186),
      kind: 'web_app',
      name: 'Kestrel web app',
      host: domain,
    },
    waysIn: [],
    inviteAddress: null,
    showAsk: false,
  };
}
