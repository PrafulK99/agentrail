'use client';

import { useState } from 'react';

import { periodWindow } from '../simulation-analytics/period';
import { StepsHeatMap } from './steps-heat-map';

/**
 * The optimisation view below the recommendations list (,
 *): the heat map over the Analytics page's default window, the
 * last four weeks by week, so both pages read the same runs.
 */
export function OptimisationView() {
  const [now] = useState(() => new Date());
  const window = periodWindow('month', now);
  return (
    <StepsHeatMap
      query={{
        from: window.from.toISOString(),
        to: now.toISOString(),
        interval: window.interval,
      }}
    />
  );
}
