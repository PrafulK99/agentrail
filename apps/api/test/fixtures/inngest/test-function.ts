import { z } from 'zod';
import { eventType, type Inngest } from 'inngest';

export const testEventName = 'argus.test.inngest';
export const testEventSchema = z.object({ runId: z.string().uuid() }).strict();
export const testEvent = eventType(testEventName, {
  schema: testEventSchema,
  version: '1',
});

export function createTestFunction(
  client: Inngest,
  invoked: (runId: string) => Promise<void> | void,
) {
  return client.createFunction(
    {
      id: 'argus-test-inngest-function',
      triggers: [testEvent],
    },
    async ({ event }) => {
      await invoked(event.data.runId);
      return { runId: event.data.runId };
    },
  );
}
