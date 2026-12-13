'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowRight, Loader2 } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { Input } from '@agentrail/ui/components/input';
import { authCopy } from './copy';

const controlClassName = 'h-11 rounded-[4px] px-3.5 text-[14.5px] leading-5';

export function AuthHeading({
  title,
  description,
  hero = false,
}: {
  title: string;
  description?: string;
  hero?: boolean;
}) {
  return (
    <div
      className={hero ? 'flex flex-col gap-3 pb-[30px]' : 'flex flex-col gap-4'}
    >
      <h1
        className={
          hero
            ? 'max-w-full font-[family-name:var(--font-chakra-petch)] text-[46px] leading-[48px] font-semibold tracking-[-0.46px]'
            : 'font-[family-name:var(--font-chakra-petch)] text-[36px] leading-none font-normal tracking-[-0.36px]'
        }
      >
        {title}
      </h1>
      {description ? (
        <p
          className={
            hero
              ? 'text-[15px] leading-[22px] text-[var(--color-text-tertiary)]'
              : 'text-[15px] leading-[1.5] font-light text-[var(--color-text-secondary)]'
          }
        >
          {description}
        </p>
      ) : null}
    </div>
  );
}

export function AuthLabel({
  htmlFor,
  children,
}: {
  htmlFor?: string;
  children: ReactNode;
}) {
  const className =
    'text-[13px] leading-4 font-medium text-[var(--color-text-label)]';
  if (!htmlFor) return <p className={className}>{children}</p>;
  return (
    <label htmlFor={htmlFor} className={className}>
      {children}
    </label>
  );
}

/** The id of a field's error, which the field names as its description. */
export function errorIdOf(fieldId: string) {
  return `${fieldId}-error`;
}

/**
 * A field that, while `error` is set, is marked invalid and described by
 * the `AuthAlert` with `errorIdOf(id)`, so a screen reader reads the error
 * with the field.
 */
export function AuthInput({
  error,
  className,
  ...props
}: React.ComponentProps<typeof Input> & { id: string; error: boolean }) {
  return (
    <Input
      controlSize="large"
      aria-invalid={error}
      {...(error ? { 'aria-describedby': errorIdOf(props.id) } : {})}
      className={`${controlClassName} ${className ?? ''}`}
      {...props}
    />
  );
}

export function AuthAlert({
  id,
  children,
}: {
  id?: string;
  children: ReactNode;
}) {
  return (
    <p
      id={id}
      role="alert"
      className="text-[12.5px] leading-[18px] text-[var(--color-bg-danger-solid)]"
    >
      {children}
    </p>
  );
}

export function AuthDivider() {
  return (
    <div className="flex items-center gap-3 py-[22px]">
      <span className="h-px flex-1 bg-[var(--color-border-button)]" />
      <span className="text-[12.5px] leading-4 text-[var(--color-text-tertiary)]">
        {authCopy.or}
      </span>
      <span className="h-px flex-1 bg-[var(--color-border-button)]" />
    </div>
  );
}

export function AuthSubmit({
  children,
  pending = false,
  pendingLabel,
}: {
  children: ReactNode;
  pending?: boolean;
  pendingLabel?: string;
}) {
  return (
    <Button
      type="submit"
      disabled={pending}
      className="h-11 w-full rounded-[4px] text-[14.5px] font-medium"
    >
      {pending ? (
        <Loader2
          aria-hidden="true"
          className="size-4 motion-safe:animate-spin"
        />
      ) : null}
      {pending ? (pendingLabel ?? children) : children}
      {pending ? null : <ArrowRight aria-hidden="true" className="size-4" />}
    </Button>
  );
}

export function AuthBack({ onBack }: { onBack: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className="inline-flex items-center gap-1.5 text-[13px] leading-4 text-[var(--color-text-tertiary)]"
    >
      <ArrowLeft aria-hidden="true" className="size-3.5" />
      {authCopy.login.back}
    </button>
  );
}

export function AuthSwitch({
  prompt,
  href,
  label,
}: {
  prompt: string;
  href: string;
  label: string;
}) {
  return (
    <p className="pt-5 text-center text-[13.5px] leading-5 text-[var(--color-text-secondary)]">
      {prompt}{' '}
      <Link
        href={href}
        className="font-medium text-[var(--color-text-primary)] underline"
      >
        {label}
      </Link>
    </p>
  );
}
