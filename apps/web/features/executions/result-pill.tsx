'use client';

import { StatusPill } from '@agentrail/ui/components/status-pill';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@agentrail/ui/components/tooltip';
import type { ResultPresentation } from './list-model';

export function ResultPill({ result }: { result: ResultPresentation }) {
  const pill = (
    <StatusPill tone={result.tone} className="max-w-full min-w-0 shrink">
      <span className="min-w-0 truncate">{result.label}</span>
    </StatusPill>
  );
  if (result.cause === undefined) return pill;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="relative z-10 inline-flex max-w-full">
          {pill}
        </span>
      </TooltipTrigger>
      <TooltipContent>{result.cause}</TooltipContent>
    </Tooltip>
  );
}
