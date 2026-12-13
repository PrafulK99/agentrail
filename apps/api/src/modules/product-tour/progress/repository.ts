import type { TourProgress, TourProgressPatch } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';

const progressColumns = [
  'tour_id as tourId',
  'status',
  'last_step_id as lastStepId',
] as const;

export function listProgress(
  db: DatabaseExecutor,
  userId: string,
): Promise<TourProgress[]> {
  return db
    .selectFrom('user_tour_progress')
    .select(progressColumns)
    .where('user_id', '=', userId)
    .orderBy('tour_id')
    .execute();
}

export async function saveProgress(
  db: DatabaseExecutor,
  userId: string,
  tourId: string,
  patch: TourProgressPatch,
  now: Date,
): Promise<TourProgress> {
  const values = {
    status: patch.status,
    last_step_id:
      patch.status === 'completed' ? null : (patch.lastStepId ?? null),
    completed_at: patch.status === 'completed' ? now : null,
    updated_at: now,
  };

  const saved = await db
    .insertInto('user_tour_progress')
    .values({ user_id: userId, tour_id: tourId, started_at: now, ...values })
    .onConflict((conflict) =>
      conflict
        .columns(['user_id', 'tour_id'])
        .doUpdateSet(values)
        .where('user_tour_progress.status', '=', 'in_progress'),
    )
    .returning(progressColumns)
    .executeTakeFirst();

  return (
    saved ??
    db
      .selectFrom('user_tour_progress')
      .select(progressColumns)
      .where('user_id', '=', userId)
      .where('tour_id', '=', tourId)
      .executeTakeFirstOrThrow()
  );
}

export function replayProgress(
  db: DatabaseExecutor,
  userId: string,
  tourId: string,
  now: Date,
): Promise<TourProgress | undefined> {
  return db
    .updateTable('user_tour_progress')
    .set((expression) => ({
      status: 'in_progress',
      last_step_id: null,
      started_at: now,
      completed_at: null,
      updated_at: now,
      replay_count: expression('replay_count', '+', 1),
    }))
    .where('user_id', '=', userId)
    .where('tour_id', '=', tourId)
    .returning(progressColumns)
    .executeTakeFirst();
}
