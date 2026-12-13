'use client';

import { RotateCcw } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { apiCopy } from '../../copy/api';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { repositoryCopy as copy } from './copy';

const rowPlaceholders = ['w-40', 'w-32', 'w-36', 'w-28', 'w-44'] as const;

export function RepositoriesLoading() {
  return (
    <div
      role="status"
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-6 pt-6"
    >
      <span className="sr-only">{copy.loading}</span>
      <Skeleton className="h-10 w-[32rem] max-w-full" />
      <div className="flex items-center justify-between gap-3">
        <div className="flex gap-1.5">
          <Skeleton className="h-8 w-14" />
          <Skeleton className="h-8 w-24" />
          <Skeleton className="h-8 w-20" />
        </div>
        <Skeleton className="h-8 w-28" />
      </div>
      <div className="flex flex-col">
        <div className="flex h-9 items-center gap-3 border-b border-[var(--color-border-subtle)]">
          <Skeleton className="ml-3 h-3 w-16" />
          <Skeleton className="h-3 w-10" />
          <Skeleton className="ml-auto h-3 w-8" />
          <Skeleton className="mr-12 h-3 w-10" />
        </div>
        {rowPlaceholders.map((width) => (
          <div
            key={width}
            className="flex h-[57px] items-center gap-3 border-b border-[var(--color-border-subtle)]"
          >
            <Skeleton className="ml-3 size-8 shrink-0" />
            <Skeleton className={`h-4 max-w-full ${width}`} />
            <Skeleton className="ml-auto h-3.5 w-28" />
            <Skeleton className="h-6 w-20" />
            <Skeleton className="mr-12 h-3.5 w-14" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function RepositoriesError({ retry }: { retry: () => void }) {
  return (
    <EmptyState
      role="alert"
      className="mx-auto min-h-[362px] max-w-[600px] py-16"
      illustration={<RaccoonIllustration />}
      title={copy.unavailableTitle}
      description={copy.unavailableDetail}
      action={
        <Button type="button" variant="secondary" onClick={retry}>
          <RotateCcw aria-hidden="true" />
          {apiCopy.retry}
        </Button>
      }
    />
  );
}

export function RepositoriesEmpty() {
  return (
    <EmptyState
      className="min-h-[362px] py-10"
      illustration={<RaccoonIllustration />}
      title={copy.empty}
      description={copy.emptyDetail}
      action={
        <Button asChild>
          <a
            href={copy.supportContact}
            target="_blank"
            rel="noopener noreferrer"
          >
            {copy.contactSupport}
          </a>
        </Button>
      }
    />
  );
}
