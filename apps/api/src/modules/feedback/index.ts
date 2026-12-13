import type { FastifyPluginAsync } from 'fastify';

import { feedbackRoutes, type FeedbackRoutesOptions } from './routes.js';

export const feedbackModule: FastifyPluginAsync<FeedbackRoutesOptions> = async (
  app,
  options,
) => {
  await app.register(feedbackRoutes, options);
};

export {
  createFeedbackProjectService,
  type FeedbackProjectService,
} from './service.js';
export {
  createAgentrailReportService,
  type AgentrailReportService,
} from './agentrail-report-service.js';
export {
  createFeedbackSubmissionService,
  type FeedbackSubmissionService,
} from './submission-service.js';
