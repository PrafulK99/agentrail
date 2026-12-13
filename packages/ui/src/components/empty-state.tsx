import type { ComponentProps, ReactNode, Ref } from 'react';
import { cn } from '../lib/utils';
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from './empty';

export function EmptyState({
  illustration,
  title,
  description,
  action,
  titleRef,
  className,
  ...props
}: ComponentProps<'div'> & {
  illustration?: ReactNode | undefined;
  title: string;
  description?: string | undefined;
  action?: ReactNode | undefined;
  titleRef?: Ref<HTMLDivElement> | undefined;
}) {
  return (
    <Empty
      className={cn(
        'rounded-md border border-dashed',
        illustration && 'gap-2',
        className,
      )}
      {...props}
    >
      {illustration}
      {illustration ? <div className="h-2" /> : null}
      <EmptyHeader className={illustration ? 'max-w-[420px] gap-2' : undefined}>
        <EmptyTitle
          ref={titleRef}
          tabIndex={titleRef ? -1 : undefined}
          className={
            illustration
              ? 'text-base leading-6 font-semibold outline-none'
              : undefined
          }
        >
          {title}
        </EmptyTitle>
        {description ? (
          <EmptyDescription>{description}</EmptyDescription>
        ) : null}
      </EmptyHeader>
      {illustration ? <div className="h-2" /> : null}
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}
