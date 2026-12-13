import { Skeleton } from '@agentrail/ui/components/skeleton';
import { runAccessCopy as copy } from './copy';

export function AccessLoading() {
  return (
    <div role="status" className="flex flex-col gap-4">
      <span className="sr-only">{copy.loading}</span>
      <div
        aria-hidden="true"
        className="divide-y rounded-md border [&_[data-slot=skeleton]]:motion-reduce:animate-none"
      >
        <Skeleton className="h-9 w-full rounded-none" />
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            className="grid grid-cols-[minmax(0,2fr)_1fr_1fr_2fr_7rem] items-center gap-6 p-3"
          >
            <div className="flex items-center gap-3">
              <Skeleton className="size-4" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-3 w-3/4" />
              </div>
            </div>
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-5 w-16" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
