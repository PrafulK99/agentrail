import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { TourProgressPatch } from '@agentrail/contracts';
import { useApi } from '../../lib/auth/use-api';
import { tourProgressKey } from './keys';
import { replayTourProgress, saveTourProgress } from './requests';

type Change =
  | { tourId: string; patch: TourProgressPatch }
  | { tourId: string; replay: true };
type ProgressList = Awaited<
  ReturnType<typeof import('./requests').getTourProgress>
>;

export function useChangeTourProgress(userId: string | undefined) {
  const api = useApi();
  const cache = useQueryClient();
  return useMutation({
    scope: { id: `tour-progress:${userId}` },
    mutationFn: (change: Change) =>
      'replay' in change
        ? replayTourProgress(api, change.tourId)
        : saveTourProgress(api, change.tourId, change.patch),
    onMutate: (change) => {
      const key = tourProgressKey(userId);
      const previous = cache
        .getQueryData<ProgressList>(key)
        ?.tours.find((tour) => tour.tourId === change.tourId);
      const optimistic =
        'replay' in change
          ? {
              tourId: change.tourId,
              status: 'in_progress' as const,
              lastStepId: null,
            }
          : {
              tourId: change.tourId,
              status: change.patch.status,
              lastStepId: change.patch.lastStepId ?? null,
            };
      replaceProgress(change.tourId, optimistic);
      return { previous };
    },
    onError: (_error, change, context) =>
      replaceProgress(change.tourId, context?.previous),
    onSuccess: (progress) => replaceProgress(progress.tourId, progress),
  });

  function replaceProgress(
    tourId: string,
    progress: ProgressList['tours'][number] | undefined,
  ) {
    cache.setQueryData<ProgressList>(tourProgressKey(userId), (previous) => {
      const tours = (previous?.tours ?? []).filter(
        (tour) => tour.tourId !== tourId,
      );
      return { tours: progress ? [...tours, progress] : tours };
    });
  }
}
