import type { FastifyPluginAsync } from 'fastify';

import { onboardingRoutes, type AccessReader } from './routes.js';
import type { OnboardingService } from './service.js';

interface OnboardingModuleOptions {
  onboardingService: OnboardingService;
  gettingIn?: AccessReader;
}

export const onboardingModule: FastifyPluginAsync<
  OnboardingModuleOptions
> = async (app, options) => {
  await app.register(onboardingRoutes, options);
};

export {
  createSetupEmailService,
  type SetupEmailRecipients,
  type SetupEmailService,
} from './setup-email-service.js';
export {
  createOnboardingService,
  endGenerating,
  endResearching,
  type OnboardingService,
} from './service.js';
export { setupFinishedEvent } from './stage-events.js';
