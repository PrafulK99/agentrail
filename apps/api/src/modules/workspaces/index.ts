import type { FastifyPluginAsync } from 'fastify';

import { workspaceRoutes } from './routes.js';
import type { WorkspaceService } from './service.js';

interface WorkspaceModuleOptions {
  workspaceService: WorkspaceService;
}

export const workspaceModule: FastifyPluginAsync<
  WorkspaceModuleOptions
> = async (app, options) => {
  await app.register(workspaceRoutes, options);
};

export { createWorkspaceService, type WorkspaceService } from './service.js';
