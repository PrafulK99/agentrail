import type { ReactNode } from 'react';
import { cn } from '@agentrail/ui/lib/utils';

// The two setup screens share one frame: the form on a dotted field, and a
// crop of the product beside it.
export function OnboardingStage({
  step,
  title,
  description,
  preview,
  arrive,
  children,
}: {
  step: string;
  title: string;
  description: string;
  preview: ReactNode;
  arrive?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1">
      <section className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 [background-image:radial-gradient(circle,var(--color-border-subtle)_1.25px,transparent_1.25px)] [background-size:28px_26px] [mask-image:radial-gradient(ellipse_at_85%_0%,black_8%,transparent_72%)]"
        />
        <div className="relative flex min-h-0 flex-1 flex-col justify-center overflow-y-auto px-8 py-8 xl:px-16">
          <div className="mx-auto flex w-full max-w-[492px] flex-col">
            <p
              className={cn(
                'text-[13px] leading-[18px] text-[var(--color-text-tertiary)]',
                arrive && 'motion-safe:animate-onboarding-rise',
              )}
            >
              {step}
            </p>
            <h1
              className={cn(
                'mt-2.5 text-[26px] leading-8 font-semibold tracking-[-0.26px]',
                arrive && 'motion-safe:animate-onboarding-rise',
              )}
              style={arrive ? { animationDelay: '0.09s' } : undefined}
            >
              {title}
            </h1>
            <p
              className={cn(
                'mt-1 text-sm leading-[21px] text-muted-foreground',
                arrive && 'motion-safe:animate-onboarding-rise',
              )}
              style={arrive ? { animationDelay: '0.17s' } : undefined}
            >
              {description}
            </p>
            <div
              className={cn(
                'mt-7 flex flex-col gap-4',
                arrive && 'motion-safe:animate-onboarding-rise',
              )}
              style={arrive ? { animationDelay: '0.27s' } : undefined}
            >
              {children}
            </div>
          </div>
        </div>
      </section>
      {preview}
    </div>
  );
}
