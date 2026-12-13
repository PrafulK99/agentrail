'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { cn } from '@agentrail/ui/lib/utils';
import { useBrowserFile } from '../../api/simulations/queries';
import { browserCopy as copy } from './copy';
import { useBlobSource } from './use-blob-source';

/**
 * A screenshot the run's browser took, read as a blob only once it is
 * needed: when this mounts (a preview or card that opened, the selected
 * step), or, `inView`, once it scrolls into view, as a timeline row's
 * thumbnail. The query cache keeps it, so it is never read twice.
 */
export function PageShot({
  runId,
  attempt,
  screenshot,
  alt,
  inView = false,
  className,
  style,
}: {
  runId: string;
  attempt: number;
  screenshot: number;
  alt: string;
  inView?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(!inView);
  useEffect(() => {
    const element = anchor.current;
    if (element === null || seen) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);
  const file = useBrowserFile(
    runId,
    attempt,
    `screenshots/${String(screenshot)}.png`,
    { enabled: seen },
  );
  const image = useRef<HTMLImageElement>(null);
  useBlobSource(image, file.data);
  const frame = cn(
    'block aspect-[1280/800] overflow-hidden rounded',
    className,
  );
  if (file.isError)
    return (
      <span
        className={cn('p-2 text-xs text-muted-foreground', frame)}
        style={style}
      >
        {copy.frameUnavailable}
      </span>
    );
  return (
    <span ref={anchor} className={cn('relative bg-muted', frame)} style={style}>
      {file.data === undefined ? (
        seen ? (
          <Skeleton aria-hidden="true" className="size-full rounded-none" />
        ) : null
      ) : (
        <img
          ref={image}
          alt={alt}
          className="absolute inset-0 size-full object-cover object-top"
        />
      )}
    </span>
  );
}
