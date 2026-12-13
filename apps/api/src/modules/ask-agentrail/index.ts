import type { FastifyPluginAsync } from 'fastify';

import { askAgentrailRoutes } from './routes.js';
import type { AskAgentrailService } from './service.js';

interface AskAgentrailModuleOptions {
  readonly service: AskAgentrailService;
}

/** Ask Agentrail's routes: a person's own conversations. */
export const askAgentrailModule: FastifyPluginAsync<
  AskAgentrailModuleOptions
> = async (app, options) => {
  await app.register(askAgentrailRoutes, options);
};

export {
  CARD_DECIDED,
  QUESTION_SENT,
  answerRequestSchema,
  workspaceAccessSchema,
  type AnswerRequests,
  type CardDecided,
  type ConversationLive,
  type QuestionSent,
  type RealtimeTokens,
} from './answer-events.js';
export {
  AnswerReplyFailedError,
  createAnswerService,
  type AnswerService,
} from './answer-service.js';
export type { PricedModel } from './answer-cost.js';
export { createCatalogAccess } from './catalog-access.js';
export {
  createAskAgentrailService,
  type AskAgentrailService,
} from './service.js';
export {
  createToolHandlerSlot,
  type ToolHandlerSlot,
} from './tool-handler-slot.js';
