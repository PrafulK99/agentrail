import type { ReactNode } from 'react';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { contextCopy } from '../../features/context/copy';
export function PageLoading({
  label = contextCopy.loading,
  presentation = 'default',
  children,
}: {
  label?: string;
  presentation?: 'default' | 'table' | 'form' | 'summary';
  children?: ReactNode;
}) {
  if (presentation !== 'default') {
    return (
      <LoadingSkeleton label={label} presentation={presentation}>
        {children}
      </LoadingSkeleton>
    );
  }
  return (
    <div role="status" className="flex flex-col gap-6 p-10">
      <span className="sr-only">{label}</span>
      {children}
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-5 w-96" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}
