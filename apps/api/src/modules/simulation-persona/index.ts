import type { FastifyPluginAsync } from 'fastify';

import { simulationPersonaRoutes } from './routes.js';
import {
  createSimulationPersonaService,
  type SimulationPersonaDependencies,
} from './service.js';

export interface SimulationPersonaModuleOptions {
  /** Shared with the credential gateway, which stamps what it forwards. */
  readonly runTokenSecret: string;
  /** What the persona answers with: its models and the record store. */
  readonly persona: Omit<SimulationPersonaDependencies, 'database'>;
  /** How long the route waits: the model call's own timeout, not an ordinary route's. */
  readonly deadlineMs: number;
}

/** Registers the persona's route over its service. No handlers, no logic. */
export const simulationPersonaModule: FastifyPluginAsync<
  SimulationPersonaModuleOptions
> = async (app, options) => {
  await app.register(simulationPersonaRoutes, {
    runTokenSecret: options.runTokenSecret,
    deadlineMs: options.deadlineMs,
    persona: createSimulationPersonaService({
      database: app.db,
      ...options.persona,
    }),
  });
};

export {
  createSimulationPersonaService,
  NO_ONE_TO_ASK,
  type PersonaOutcome,
  type SimulationPersonaService,
} from './service.js';
