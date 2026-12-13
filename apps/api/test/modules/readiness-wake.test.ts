import { expect, it, vi } from 'vitest';

import { wakeReadinessWorkers } from '../../src/modules/agent-readiness/readiness-work-service.js';

it('does not submit a worker to a queue with only running work', async () => {
  const count = () =>
    Promise.resolve({ waiting: 0, running: 2, oldestAgeSeconds: 0 });
  const submit = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const countActive = () => Promise.resolve(1);

  const result = await wakeReadinessWorkers(
    { count },
    { countActive, submit },
    40,
  );

  expect(result.submitted).toBe(0);
  expect(submit).not.toHaveBeenCalled();
});
