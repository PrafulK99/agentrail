import type { ReactNode } from 'react';
import { Skeleton } from './skeleton';

const placeholderRows = [0, 1, 2, 3] as const;

export function LoadingSkeleton({
  label,
  presentation,
  children,
}: {
  label: string;
  presentation: 'table' | 'form' | 'summary' | 'cards' | 'rows-64';
  children?: ReactNode;
}) {
  return (
    <div role="status" className="flex min-w-0 flex-col gap-6">
      <span className="sr-only">{label}</span>
      {children}
      <div
        aria-hidden="true"
        className="flex flex-col gap-4 [&_[data-slot=skeleton]]:motion-reduce:animate-none"
      >
        {presentation === 'table' ? (
          <>
            <Skeleton className="h-9 w-64 max-w-full" />
            <div className="flex flex-col divide-y border-y">
              <Skeleton className="h-9 w-full rounded-none" />
              {placeholderRows.map((row) => (
                <div
                  key={row}
                  className="grid min-h-11 grid-cols-[minmax(0,1fr)_6rem_6rem] items-center gap-6 px-4 py-2"
                >
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-full" />
                </div>
              ))}
            </div>
          </>
        ) : presentation === 'cards' ? (
          <div className="grid grid-cols-3 gap-4">
            {placeholderRows.slice(0, 3).map((card) => (
              <div
                key={card}
                className="flex flex-col gap-3 rounded-md border p-4"
              >
                <div className="flex items-center gap-2.5">
                  <Skeleton className="size-7" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-2/3" />
              </div>
            ))}
          </div>
        ) : presentation === 'rows-64' ? (
          <div className="flex flex-col divide-y border-y">
            {placeholderRows.map((row) => (
              <div key={row} className="flex h-16 items-center gap-3 px-4">
                <Skeleton className="size-8 shrink-0" />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Skeleton className="h-4 w-1/3" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
                <Skeleton className="h-1.5 w-40" />
              </div>
            ))}
          </div>
        ) : presentation === 'form' ? (
          <div className="flex flex-col divide-y">
            {placeholderRows.slice(0, 3).map((row) => (
              <div
                key={row}
                className="grid grid-cols-[168px_minmax(0,1fr)] gap-6 py-6 xl:grid-cols-[192px_minmax(0,1fr)] xl:gap-8"
              >
                <div className="flex flex-col gap-2">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-3 w-36" />
                </div>
                <Skeleton className="h-9 w-full max-w-md" />
              </div>
            ))}
          </div>
        ) : (
          <>
            <Skeleton className="h-5 w-48 max-w-full" />
            <Skeleton className="h-4 w-64 max-w-full" />
            <div className="grid grid-cols-2 gap-6 border-y py-6">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
