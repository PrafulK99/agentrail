import type { FastifyPluginAsync } from 'fastify';

import { tagRoutes } from './routes.js';
import type { TagService } from './service.js';

interface TagModuleOptions {
  tagService: TagService;
}

export const tagModule: FastifyPluginAsync<TagModuleOptions> = async (
  app,
  options,
) => {
  await app.register(tagRoutes, options);
};

export { createTagService, type TagService } from './service.js';
export { WORKSPACE_TAG_VOCABULARY } from './vocabulary.js';
