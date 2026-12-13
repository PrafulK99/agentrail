import type { ComponentProps } from 'react';
import { cn } from '../lib/utils';
import { Label } from './label';

// Focused vertical field composition from the shadcn Radix field pattern.
export function FieldGroup({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="field-group"
      className={cn('flex w-full flex-col gap-5', className)}
      {...props}
    />
  );
}
export function Field({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      role="group"
      data-slot="field"
      className={cn(
        'group/field flex w-full flex-col gap-2 data-[invalid=true]:text-destructive',
        className,
      )}
      {...props}
    />
  );
}
export function FieldLabel({
  className,
  ...props
}: ComponentProps<typeof Label>) {
  return (
    <Label
      data-slot="field-label"
      className={cn(
        'text-xs leading-[17px] text-[var(--color-text-label)]',
        className,
      )}
      {...props}
    />
  );
}
export function FieldDescription({ className, ...props }: ComponentProps<'p'>) {
  return (
    <p
      data-slot="field-description"
      className={cn(
        'text-xs leading-[17px] text-[var(--color-text-tertiary)]',
        className,
      )}
      {...props}
    />
  );
}
export function FieldError({ className, ...props }: ComponentProps<'p'>) {
  return (
    <p
      role="alert"
      data-slot="field-error"
      className={cn(
        'text-xs leading-[17px] text-[var(--color-text-danger-strong)]',
        className,
      )}
      {...props}
    />
  );
}
