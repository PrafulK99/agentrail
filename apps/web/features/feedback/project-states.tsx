'use client';

import { useEffect, useRef } from 'react';
import { Plus, RotateCcw } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { ApiError } from '../../api/errors';
import { apiCopy } from '../../copy/api';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { feedbackCopy as copy } from './copy';

const rowPlaceholders = ['w-40', 'w-32', 'w-48', 'w-36', 'w-28'] as const;

export function ProjectsLoading() {
  return (
    <div
      role="status"
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-6"
    >
      <span className="sr-only">{copy.loading}</span>
      <div className="flex items-start justify-between gap-6">
        <div className="flex max-w-2xl flex-col gap-2">
          <Skeleton className="h-4 w-[36rem] max-w-full" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <Skeleton className="h-9 w-32 shrink-0" />
      </div>
      <Skeleton className="h-[86px] w-full" />
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-[280px]" />
          <Skeleton className="h-8 w-32" />
        </div>
        <div className="flex flex-col">
          {rowPlaceholders.map((width) => (
            <div
              key={width}
              className="flex h-16 items-center gap-3 border-b border-[var(--color-border-subtle)]"
            >
              <Skeleton className="ml-3 size-8 shrink-0" />
              <Skeleton className={`h-4 max-w-full ${width}`} />
              <Skeleton className="ml-auto h-4 w-48" />
              <Skeleton className="h-6 w-20" />
              <Skeleton className="mr-8 h-4 w-20" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ProjectsError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const title = useRef<HTMLDivElement>(null);
  const refused =
    error instanceof ApiError && error.status >= 400 && error.status < 500;
  useEffect(() => {
    title.current?.focus();
  }, []);
  return (
    <EmptyState
      role="alert"
      titleRef={title}
      className="mx-auto min-h-[362px] max-w-[600px] py-16"
      illustration={<RaccoonIllustration />}
      title={refused ? error.message : copy.unavailableTitle}
      description={refused ? undefined : copy.unavailableDetail}
      action={
        <Button type="button" variant="secondary" onClick={retry}>
          <RotateCcw aria-hidden="true" />
          {apiCopy.retry}
        </Button>
      }
    />
  );
}

export function ProjectsEmpty({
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
      description={admin ? copy.emptyAdmin : copy.emptyMember}
      action={
        admin ? (
          <Button type="button" onClick={(event) => onAdd(event.currentTarget)}>
            <Plus aria-hidden="true" />
            {copy.add}
          </Button>
        ) : undefined
      }
    />
  );
}
