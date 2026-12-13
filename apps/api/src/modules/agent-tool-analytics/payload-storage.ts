import { storageProfileId } from '@agentrail/blob-storage';
import type { BlobStoreConfiguration } from '@agentrail/blob-storage/construction';

import { ConfigurationError } from '../../errors/configuration-error.js';
import type { AgentToolPayloadsConfig } from '../../plugins/config.js';

/** Where a test that builds its own configuration keeps payloads. */
const TEST_ROOT = '/tmp/argus/agent-tool-payloads';

/**
 * Where captured payloads are kept: the deployed bucket when one is
 * configured, a local folder otherwise.
 */
export function payloadStoreConfiguration(
  config: AgentToolPayloadsConfig | undefined,
): BlobStoreConfiguration {
  const profileId = storageProfileId('agent-tool-payloads');
  if (config?.bucket === undefined)
    return {
      backend: 'filesystem',
      profileId,
      rootDirectory: config?.root ?? TEST_ROOT,
    };
  if (config.region === undefined)
    throw new ConfigurationError(
      'AGENT_TOOL_PAYLOADS_BUCKET is set, so AGENT_TOOL_PAYLOADS_REGION has to be too',
    );
  // No credential here: the AWS SDK uses this task's own role.
  return {
    backend: 's3-compatible',
    profileId,
    bucket: config.bucket,
    region: config.region,
  };
}
