import type { FastifyPluginAsync } from 'fastify';
import { scenarioRoutes } from './routes.js';
import type { ScenarioManagementService } from './management-service.js';
export const scenarioModule: FastifyPluginAsync<{
  scenarioService: ScenarioManagementService;
}> = async (app, options) => {
  await app.register(scenarioRoutes, options);
};
export {
  createScenarioManagementService,
  type AskTurnedOn,
  type AskTurnedOnPublisher,
  type ScenarioManagementService,
} from './management-service.js';
