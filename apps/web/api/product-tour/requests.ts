import {
  currentContextResponseSchema,
  tourProgressListSchema,
  tourProgressSchema,
  type TourProgressPatch,
} from '@agentrail/contracts';

import type { Api } from '../client';

export function getProductTourContext(api: Api, signal: AbortSignal) {
  return api('/v1/product-tour/context', currentContextResponseSchema, {
    signal,
  });
}

const progressPath = '/v1/me/tour-progress';

export function getTourProgress(api: Api, signal: AbortSignal) {
  return api(progressPath, tourProgressListSchema, { signal });
}

export function saveTourProgress(
  api: Api,
  tourId: string,
  body: TourProgressPatch,
) {
  return api(
    `${progressPath}/${encodeURIComponent(tourId)}`,
    tourProgressSchema,
    {
      method: 'PATCH',
      body,
    },
  );
}

export function replayTourProgress(api: Api, tourId: string) {
  return api(
    `${progressPath}/${encodeURIComponent(tourId)}/replay`,
    tourProgressSchema,
    {
      method: 'POST',
    },
  );
}
