'use client';

import * as React from 'react';
import { Avatar as AvatarPrimitive } from 'radix-ui';

import { cn } from '../lib/utils';

/**
 * A company's mark, shown beside its name. It is decorative -- the name is
 * always there too -- so assistive technology skips it. Until the image
 * loads, or when there is none, the name's initial stands in.
 */
function LogoMark({
  src,
  name,
  className,
}: {
  src: string | undefined;
  name: string;
  className?: string | undefined;
}) {
  return (
    <AvatarPrimitive.Root
      data-slot="logo-mark"
      aria-hidden="true"
      className={cn('inline-flex size-4 shrink-0 overflow-hidden', className)}
    >
      {src ? (
        <AvatarPrimitive.Image
          src={src}
          alt=""
          className="size-full object-contain"
        />
      ) : null}
      <AvatarPrimitive.Fallback className="flex size-full items-center justify-center bg-[var(--color-bg-surface-2)] text-[10px] leading-none font-medium text-[var(--color-text-secondary)] uppercase">
        {name.charAt(0)}
      </AvatarPrimitive.Fallback>
    </AvatarPrimitive.Root>
  );
}

export { LogoMark };
