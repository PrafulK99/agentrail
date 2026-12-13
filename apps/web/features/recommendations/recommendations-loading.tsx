'use client';

import { useEffect, useState } from 'react';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { TableCell, TableRow } from '@agentrail/ui/components/table';
import { recommendationsCopy as copy } from './copy';

// After this long the loading sentence shows on screen, not only to readers.
const SLOW_LOADING_MS = 1_000;

/** The route's loading frame: the header row and the table's skeleton. */
export function RecommendationsLoading() {
  return (
    <div
      role="status"
      className="mx-auto flex w-full max-w-[1280px] flex-col gap-4"
    >
      <span className="sr-only">{copy.loading}</span>
      <div aria-hidden="true" className="flex items-center gap-3">
        <Skeleton className="h-6 w-40" />
        <div className="ml-auto flex items-center gap-2">
          <Skeleton className="h-8 w-72" />
          <Skeleton className="h-8 w-20" />
        </div>
      </div>
      <div aria-hidden="true" className="flex flex-col rounded-lg border">
        {[0, 1, 2, 3, 4].map((key) => (
          <div key={key} className="flex items-center gap-6 border-b px-3 py-3">
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
            <Skeleton className="h-6 w-16" />
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-4 w-14" />
            <Skeleton className="size-7" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Skeleton rows in the table's own columns, under its kept header. */
export function RecommendationsTableLoading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_LOADING_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <>
      {[0, 1, 2, 3, 4].map((row) => (
        <TableRow key={row} aria-hidden={row === 0 ? undefined : true}>
          <TableCell>
            {row === 0 ? (
              <span
                role="status"
                className={
                  slow ? 'mb-2 block text-sm text-muted-foreground' : 'sr-only'
                }
              >
                {slow ? copy.loadingSlow : copy.loading}
              </span>
            ) : null}
            <div aria-hidden="true" className="flex flex-col gap-2">
              <Skeleton className="h-4 w-2/3 motion-reduce:animate-none" />
              <Skeleton className="h-3 w-1/2 motion-reduce:animate-none" />
            </div>
          </TableCell>
          <TableCell aria-hidden="true">
            <Skeleton className="h-6 w-16 motion-reduce:animate-none" />
          </TableCell>
          <TableCell aria-hidden="true">
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-4 w-10 motion-reduce:animate-none" />
              <Skeleton className="h-3 w-24 motion-reduce:animate-none" />
            </div>
          </TableCell>
          <TableCell aria-hidden="true">
            <Skeleton className="h-4 w-14 motion-reduce:animate-none" />
          </TableCell>
          <TableCell aria-hidden="true">
            <Skeleton className="size-7 motion-reduce:animate-none" />
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}

/** The detail's two columns in skeleton, under its kept header. */
export function RecommendationDetailLoading() {
  return (
    <div role="status">
      <span className="sr-only">{copy.loadingDetail}</span>
      <div
        aria-hidden="true"
        className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_320px]"
      >
        <div className="flex flex-col gap-7">
          <div className="grid grid-cols-2 gap-4 rounded-lg border px-5 py-4 sm:grid-cols-4">
            {[0, 1, 2, 3].map((key) => (
              <div key={key} className="flex flex-col gap-2">
                <Skeleton className="h-3 w-20 motion-reduce:animate-none" />
                <Skeleton className="h-6 w-14 motion-reduce:animate-none" />
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-3">
            <Skeleton className="h-3 w-12 motion-reduce:animate-none" />
            <Skeleton className="h-12 w-full motion-reduce:animate-none" />
          </div>
          <div className="flex flex-col gap-3">
            <Skeleton className="h-3 w-16 motion-reduce:animate-none" />
            {[0, 1, 2].map((key) => (
              <Skeleton
                key={key}
                className="h-10 w-full motion-reduce:animate-none"
              />
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-3 lg:border-l lg:pl-8">
          <Skeleton className="h-3 w-16 motion-reduce:animate-none" />
          <Skeleton className="h-32 w-full motion-reduce:animate-none" />
          <Skeleton className="h-8 w-32 motion-reduce:animate-none" />
        </div>
      </div>
    </div>
  );
}
