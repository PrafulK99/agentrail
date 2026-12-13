import { z } from 'zod';

export {
  agentJourneyListSchema,
  agentJourneyParamsSchema,
  agentJourneySchema,
  agentJourneyStartRequestSchema,
  agentJourneyStartSchema,
  leaderboardCompanyParamsSchema,
} from '@agentrail/contracts';
export { journeyRecordSchema } from './journey-record.js';

/** A report taken: the recorder reads only the status. */
export const journeyReportResponseSchema = z
  .object({ stored: z.literal(true) })
  .strict();
