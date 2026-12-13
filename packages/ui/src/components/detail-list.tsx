import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../lib/utils';

// Labelled values in rows, on the same grid as the Brand Vault's sections:
// the label and its hint on the left, the value on the right.
export function DetailList({ className, ...props }: ComponentProps<'dl'>) {
  return (
    <dl
      className={cn('flex flex-col divide-y border-y', className)}
      {...props}
    />
  );
}

export function DetailItem({
  label,
  labelTip,
  description,
  children,
}: {
  label: string;
  /** An explanation beside the label, such as an `InfoTip`. */
  labelTip?: ReactNode;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[168px_minmax(0,1fr)] gap-6 py-4 xl:grid-cols-[192px_minmax(0,1fr)] xl:gap-8">
      <dt className="flex min-w-0 flex-col gap-1">
        <span className="flex items-center gap-1 text-sm font-semibold">
          {label}
          {labelTip}
        </span>
        {description ? (
          <span className="text-xs leading-relaxed text-muted-foreground">
            {description}
          </span>
        ) : null}
      </dt>
      <dd className="min-w-0 text-[13px]">{children}</dd>
    </div>
  );
}
