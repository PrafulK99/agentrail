import type { ComponentProps } from 'react';
import { Slot } from 'radix-ui';
import { ChevronRight } from 'lucide-react';
import { cn } from '../lib/utils';
const breadcrumbCopy = { label: 'Breadcrumb' } as const;
export function Breadcrumb(props: ComponentProps<'nav'>) {
  return (
    <nav aria-label={breadcrumbCopy.label} data-slot="breadcrumb" {...props} />
  );
}
export function BreadcrumbList({ className, ...props }: ComponentProps<'ol'>) {
  return (
    <ol
      className={cn('flex min-w-0 items-center gap-3 text-xs', className)}
      {...props}
    />
  );
}
export function BreadcrumbItem({ className, ...props }: ComponentProps<'li'>) {
  return (
    <li
      className={cn('inline-flex min-w-0 items-center', className)}
      {...props}
    />
  );
}
export function BreadcrumbLink({
  asChild,
  className,
  ...props
}: ComponentProps<'a'> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'a';
  return (
    <Comp
      className={cn(
        'truncate rounded-sm text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
      {...props}
    />
  );
}
export function BreadcrumbPage({
  className,
  ...props
}: ComponentProps<'span'>) {
  return (
    <span
      aria-current="page"
      className={cn('text-muted-foreground', className)}
      {...props}
    />
  );
}
export function BreadcrumbSeparator() {
  return (
    <li
      role="presentation"
      aria-hidden="true"
      className="text-muted-foreground"
    >
      <ChevronRight className="size-3" />
    </li>
  );
}
