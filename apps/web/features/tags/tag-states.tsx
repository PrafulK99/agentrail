'use client';

import { RotateCcw } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { apiCopy } from '../../copy/api';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { tagCopy as copy } from './copy';

const rowPlaceholders = ['w-24', 'w-20', 'w-28', 'w-32', 'w-16'] as const;

export function TagsLoading() {
  return (
    <div
      role="status"
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-6 pt-6"
    >
      <span className="sr-only">{copy.loading}</span>
      <div className="flex items-center justify-between gap-8">
        <Skeleton className="h-5 w-[32rem] max-w-full" />
        <Skeleton className="h-9 w-24 shrink-0" />
      </div>
      <div className="flex items-center justify-between gap-3">
        <div className="flex gap-1.5">
          <Skeleton className="h-8 w-14" />
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-8 w-16" />
        </div>
        <Skeleton className="h-8 w-36" />
      </div>
      <div className="flex flex-col">
        <div className="flex h-9 items-center gap-3 border-b border-[var(--color-border-subtle)]">
          <Skeleton className="ml-3 h-3 w-10" />
          <Skeleton className="h-3 w-12" />
          <Skeleton className="ml-auto h-3 w-14" />
          <Skeleton className="h-3 w-16" />
          <Skeleton className="mr-12 h-3 w-14" />
        </div>
        {rowPlaceholders.map((width) => (
          <div
            key={width}
            className="flex h-[61px] items-center gap-3 border-b border-[var(--color-border-subtle)]"
          >
            <Skeleton className={`ml-3 h-7 max-w-full ${width}`} />
            <Skeleton className="h-3.5 w-12" />
            <Skeleton className="ml-auto h-4 w-6" />
            <Skeleton className="h-4 w-6" />
            <Skeleton className="mr-12 h-3.5 w-14" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function TagsError({ retry }: { retry: () => void }) {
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

export function TagsEmpty({
  admin,
  onAdd,
}: {
  admin: boolean;
  onAdd: (button: HTMLButtonElement) => void;
}) {
  return (
    <EmptyState
      className="min-h-[362px] py-10"
      illustration={<RaccoonIllustration />}
      title={copy.empty}
      description={admin ? copy.emptyDetail : copy.emptyMember}
      action={
        admin ? (
          <Button
            type="button"
            size="sm"
            onClick={(event) => onAdd(event.currentTarget)}
          >
            {copy.add}
          </Button>
        ) : undefined
      }
    />
  );
}
