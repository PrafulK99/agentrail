import { cn } from '../lib/utils';

// A placeholder block with a moving shine; reduced motion keeps it still.
function Skeleton({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="skeleton"
      className={cn(
        'rounded-md bg-[linear-gradient(90deg,var(--color-skeleton)_0%,var(--color-skeleton-shine)_40%,var(--color-skeleton)_80%)] bg-[length:200%_100%] motion-safe:animate-[skeleton-shimmer_1.2s_ease-in-out_infinite]',
        className,
      )}
      {...props}
    />
  );
}

export { Skeleton };
