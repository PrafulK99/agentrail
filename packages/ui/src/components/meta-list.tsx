import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../lib/utils';

// Labelled facts in a row that wraps, each label set small in capitals above
// its value.
export function MetaList({ className, ...props }: ComponentProps<'dl'>) {
  return (
    <dl
      className={cn('flex flex-wrap gap-x-8 gap-y-3', className)}
      {...props}
    />
  );
}

export function MetaItem({
  label,
  labelTip,
  children,
}: {
  label: string;
  /** An explanation beside the label, such as an `InfoTip`. */
  labelTip?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="flex items-center gap-1 font-mono text-[11px] tracking-wider text-muted-foreground uppercase">
        {label}
        {labelTip}
      </dt>
      <dd className="text-[13px] font-medium">{children}</dd>
    </div>
  );
}
