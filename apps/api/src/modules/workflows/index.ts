import type { FastifyPluginAsync } from 'fastify';
import { workflowRoutes } from './routes.js';
import type { WorkflowManagementService } from './management-service.js';
export const workflowModule: FastifyPluginAsync<{
  workflowService: WorkflowManagementService;
}> = async (app, options) => {
  await app.register(workflowRoutes, options);
};
export {
  createWorkflowManagementService,
  type WorkflowManagementService,
  type WorkflowRequestPublisher,
} from './management-service.js';
