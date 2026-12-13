import { z } from 'zod';

const count = z.number().int().nonnegative();

export const settingsOverviewResponseSchema = z.object({
  members: z.object({ active: count, pending: count }),
  agents: z.object({ connected: count }),
  sources: z.object({
    total: count,
    receiving: count,
    awaitingFirstEvent: count,
  }),
  plugins: z.object({ total: count }),
  feedback: z.object({ projects: count }),
});

export type SettingsOverviewResponse = z.infer<
  typeof settingsOverviewResponseSchema
>;
