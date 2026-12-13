import Link from 'next/link';
import type { ReactNode } from 'react';
import { foundationCopy } from '../../copy/foundation';
import { routes } from '../../lib/routes';
import { MeadowScene } from './golden-hour-meadow/meadow-scene';

export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div
      data-auth-frame=""
      className="flex min-h-dvh flex-col bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] min-[1024px]:flex-row"
    >
      <section className="relative flex min-h-dvh w-full min-w-0 flex-col px-7 pt-6 pb-8 min-[1024px]:w-1/2 min-[1024px]:pt-[22px] min-[1024px]:pr-7 min-[1024px]:pb-8 min-[1024px]:pl-7">
        <Link
          href={routes.home}
          className="mb-8 flex w-fit items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring)] focus-visible:ring-offset-4 min-[1024px]:absolute min-[1024px]:top-[22px] min-[1024px]:left-7 min-[1024px]:mb-0"
        >
          {(['dark', 'light'] as const).map((tone) => (
            <span
              key={tone}
              className={`theme-to-${tone} inline-flex items-center gap-[5px]`}
            >
              <img
                src={`/logo/icon-only-${tone}.svg`}
                alt=""
                width={34}
                height={25}
                className="h-[25px] w-auto"
              />
              <img
                src={`/logo/text-logo-${tone}.svg`}
                alt={foundationCopy.app.name}
                width={120}
                height={13}
                className="h-[13px] w-auto"
              />
            </span>
          ))}
        </Link>
        <div className="flex flex-1 items-center justify-center">
          <div className="w-full max-w-[360px]">{children}</div>
        </div>
      </section>
      <div className="relative hidden w-1/2 min-[1024px]:block">
        <MeadowScene />
      </div>
    </div>
  );
}
