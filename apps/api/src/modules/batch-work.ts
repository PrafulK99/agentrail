import type { WorkerBatch } from '../ports/worker-batch.js';

export async function wakeBatchWorkers<
  Work extends { waiting: number; running: number },
>(
  service: { count(): Promise<Work> },
  batch: WorkerBatch,
  capacity: number,
): Promise<Work & { submitted: number }> {
  const work = await service.count();
  if (work.waiting === 0) return { ...work, submitted: 0 };

  const active = await batch.countActive();
  const submitted = Math.max(
    0,
    Math.min(capacity, work.waiting + work.running) - active,
  );
  for (let index = 0; index < submitted; index += 1) {
    // Submit in order: if one fails, a retry recounts before submitting more.
    // eslint-disable-next-line no-await-in-loop
    await batch.submit();
  }
  return { ...work, submitted };
}
