import type { Inngest } from 'inngest';
import type { WorkflowRequestPublisher } from '../../modules/workflows/index.js';
export function createWorkflowRequestPublisher(
  inngest: Pick<Inngest, 'send'>,
): WorkflowRequestPublisher {
  return {
    async publish(event) {
      await inngest.send(event);
    },
  };
}
