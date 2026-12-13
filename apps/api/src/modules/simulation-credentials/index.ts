import type { FastifyPluginAsync } from 'fastify';

import { testCredentialRoutes } from './routes.js';
import type { TestCredentialService } from './service.js';

interface TestCredentialModuleOptions {
  testCredentialService: TestCredentialService;
}

export const testCredentialModule: FastifyPluginAsync<
  TestCredentialModuleOptions
> = async (app, options) => {
  await app.register(testCredentialRoutes, options);
};

export { TokenDecryptError } from '../integrations/token-cipher.js';
export {
  createTestCredentialService,
  mcpCredentialKindOf,
  readManualTestCredentials,
  readTestCredential,
  readTestCredentials,
  TestCredentialKindRefusedError,
  type ClaimCredential,
  type DecryptedManualTestCredential,
  type ReadTestCredential,
  type TestCredentialService,
} from './service.js';
export {
  clearStaleBrowserState,
  findLiveCredentialKind,
  findSavedHowSupplied,
  findSavedLoginSurface,
} from './repository.js';
export {
  deleteLoginFromAttempt,
  readBrowserState,
  saveBrowserStateFromAttempt,
  saveCredentialFromAttempt,
  type AttemptCredentialSave,
} from './attempt-credentials.js';
