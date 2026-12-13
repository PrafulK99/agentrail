import type { TourProgressPatch } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { listProgress, replayProgress, saveProgress } from './repository.js';

export function createTourProgressService(
  database: DatabaseRuntime['db'],
  now = () => new Date(),
) {
  return {
    async list(userId: string) {
      return { tours: await listProgress(database, userId) };
    },
    save(userId: string, tourId: string, input: TourProgressPatch) {
      return database
        .transaction()
        .execute((transaction) =>
          saveProgress(transaction, userId, tourId, input, now()),
        );
    },
    replay(userId: string, tourId: string) {
      return replayProgress(database, userId, tourId, now());
    },
  };
}

export type TourProgressService = ReturnType<typeof createTourProgressService>;
