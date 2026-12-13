import { Skeleton } from '@agentrail/ui/components/skeleton';
import { cn } from '@agentrail/ui/lib/utils';

/** A section's pending read: a skeleton in its shape, and the sentence for a screen reader. */
export function Pending({
  label,
  className,
}: {
  label: string;
  className?: string;
}) {
  return (
    <div role="status">
      <span className="sr-only">{label}</span>
      <Skeleton className={cn('w-full', className)} />
    </div>
  );
}
