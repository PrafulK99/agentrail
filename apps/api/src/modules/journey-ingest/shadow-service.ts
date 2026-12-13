import type { DatabaseExecutor } from '@agentrail/db';

import { ConfigurationError } from '../../errors/index.js';
import { findLiveSourceBySecretSha256 } from './repository.js';
import { secretSha256 } from './service.js';

/** Read-only startup preflight using the collector's bounded credential lookup. */
export async function verifyJourneyShadowSources(
  database: DatabaseExecutor,
  canonical: { secret: string; hashKey: string },
  shadow: { secret: string; hashKey: string },
): Promise<void> {
  const [primary, candidate] = await Promise.all([
    findLiveSourceBySecretSha256(database, secretSha256(canonical.secret)),
    findLiveSourceBySecretSha256(database, secretSha256(shadow.secret)),
  ]);
  if (primary === undefined || primary.kind !== 'node')
    throw new ConfigurationError(
      'JOURNEY_RECORDER_SECRET must resolve to a live node source',
    );
  if (candidate === undefined || candidate.kind !== 'node')
    throw new ConfigurationError(
      'JOURNEY_SHADOW_SECRET must resolve to a live node source',
    );
  if (primary.workspaceId === candidate.workspaceId)
    throw new ConfigurationError(
      'JOURNEY_SHADOW_SECRET must resolve to a separate workspace',
    );
  if (primary.hashKey !== canonical.hashKey)
    throw new ConfigurationError(
      'JOURNEY_RECORDER_HASH_KEY does not match its workspace',
    );
  if (candidate.hashKey !== shadow.hashKey)
    throw new ConfigurationError(
      'JOURNEY_SHADOW_HASH_KEY does not match its workspace',
    );
}
