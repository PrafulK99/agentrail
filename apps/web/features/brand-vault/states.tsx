import type { ReactNode } from 'react';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { vaultCopy as copy } from './copy';
export function VaultLoading({ children }: { children?: ReactNode }) {
  return (
    <div role="status" className="flex flex-col gap-5">
      <span className="sr-only">{copy.loading}</span>
      {children ? <div className="flex flex-col gap-3">{children}</div> : null}
      <div className="sticky -top-8 z-20 flex h-10 items-center gap-5 border-b border-[var(--color-border-subtle)] bg-background">
        <div aria-hidden="true" className="flex items-center gap-5">
          {[0, 1, 2, 3, 4].map((tab) => (
            <Skeleton key={tab} className="h-4 w-24" />
          ))}
        </div>
      </div>
      <div
        aria-hidden="true"
        className="flex flex-col gap-3 rounded-lg border p-4"
      >
        <Skeleton className="h-4 w-32" />
        {[0, 1].map((row) => (
          <div key={row} className="grid grid-cols-[1fr_2fr_5rem] gap-6 py-2">
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-8" />
          </div>
        ))}
      </div>
      <div
        aria-hidden="true"
        className="flex flex-col gap-5 rounded-lg border p-5"
      >
        <div className="flex justify-between gap-6">
          <Skeleton className="h-10 w-48" />
          <Skeleton className="h-8 w-32" />
        </div>
        <Skeleton className="h-4 w-28" />
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="grid grid-cols-[1fr_2fr_5rem] gap-6 py-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-6 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}
export function SourcesLoading() {
  return <LoadingSkeleton label={copy.sourcesLoading} presentation="summary" />;
}
export function VaultEmpty({
  title = copy.empty,
  description = copy.emptyDetail,
}: {
  title?: string;
  description?: string;
}) {
  return (
    <EmptyState
      className="min-h-[280px] py-10"
      illustration={<RaccoonIllustration />}
      title={title}
      {...(description ? { description } : {})}
    />
  );
}
