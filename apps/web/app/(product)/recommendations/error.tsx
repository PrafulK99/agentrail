'use client';

import {
  RecommendationsError,
  RecommendationsPageError,
} from '../../../features/recommendations/recommendations-states';

export default function RecommendationsRouteError({
  reset,
}: {
  error: unknown;
  reset: () => void;
}) {
  return (
    <RecommendationsPageError>
      <RecommendationsError retry={reset} />
    </RecommendationsPageError>
  );
}
