import type { FastifyPluginAsync } from 'fastify';

import { topicRoutes } from './routes.js';
import type { TopicService } from './service.js';

interface TopicModuleOptions {
  topicService: TopicService;
}

export const topicModule: FastifyPluginAsync<TopicModuleOptions> = async (
  app,
  options,
) => {
  await app.register(topicRoutes, options);
};

export {
  createTopicService,
  ensureProductTopics,
  type TopicService,
} from './service.js';
