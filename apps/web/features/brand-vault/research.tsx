'use client';
import { useId } from 'react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@agentrail/ui/components/alert';
import { RefreshCw } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { useVaultResearch } from '../../api/brand-vault/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { vaultCopy as copy } from './copy';

type ResearchQuery = ReturnType<typeof useVaultResearch>;

// Deterministic concentric radial halftone dot grid behind the unread banner's
// right half, matching the Figma Brand Vault hero motif without hardcoded hex.
const HALFTONE_DOTS = (() => {
  const dots: { cx: number; cy: number; r: number; opacity: number }[] = [];
  const step = 10;
  const originX = 390;
  const originY = 110;
  for (let y = 8; y <= 212; y += step) {
    for (let x = 12; x <= 552; x += step) {
      const dx = x - originX;
      const dy = y - originY;
      const dist = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);
      const wave =
        0.5 + 0.5 * Math.cos(dist * 0.085 - Math.sin(angle * 2) * 0.7);
      const r = Number((0.65 + wave * 1.15).toFixed(2));
      const opacity = Number((0.28 + wave * 0.52).toFixed(2));
      dots.push({ cx: x, cy: y, r, opacity });
    }
  }
  return dots;
})();

const UNREAD_SENTENCE_PATTERN =
  /^(\d+\s+pages?)\s+(could not be read because\s+)(.+)$/i;

function parseUnreadSentence(sentence: string) {
  const match = UNREAD_SENTENCE_PATTERN.exec(sentence);
  if (!match) return null;
  const [, count, connector, reason] = match;
  if (!count || !connector || !reason) return null;
  return { count, connector, reason };
}

function UnreadHalftonePattern() {
  const maskId = useId();
  const fadeId = useId();
  return (
    <svg
      aria-hidden="true"
      data-slot="unread-halftone"
      viewBox="0 0 560 220"
      preserveAspectRatio="xMaxYMid slice"
      className="pointer-events-none absolute inset-y-0 right-0 h-full w-[60%] select-none text-[var(--color-border-strong)]"
    >
      <defs>
        <linearGradient id={fadeId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="white" stopOpacity="0" />
          <stop offset="32%" stopColor="white" stopOpacity="0.8" />
          <stop offset="100%" stopColor="white" stopOpacity="1" />
        </linearGradient>
        <mask id={maskId}>
          <rect width="560" height="220" fill={`url(#${fadeId})`} />
        </mask>
      </defs>
      <g mask={`url(#${maskId})`} fill="currentColor">
        {HALFTONE_DOTS.map((dot) => (
          <circle
            key={`${dot.cx}-${dot.cy}`}
            cx={dot.cx}
            cy={dot.cy}
            r={dot.r}
            fillOpacity={dot.opacity}
          />
        ))}
      </g>
    </svg>
  );
}

function UnreadGridMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 12 12"
      className="size-3 shrink-0 text-[var(--color-text-danger)]"
      fill="currentColor"
    >
      <rect x="1" y="1" width="4" height="4" rx="0.75" opacity="0.85" />
      <rect x="7" y="1" width="4" height="4" rx="0.75" opacity="0.45" />
      <rect x="1" y="7" width="4" height="4" rx="0.75" opacity="0.45" />
      <rect x="7" y="7" width="4" height="4" rx="0.75" opacity="0.85" />
    </svg>
  );
}

/**
 * The research run's state, only while it says something: requested and not
 * started, running, failed, or pages the newest full run could not read.
 */
type ResearchRetry = { disabled: boolean; onResearch: () => void };

export function hasUnreadResearch(query: ResearchQuery) {
  const run = query.data?.newestRun;
  return (
    !query.awaitingStart &&
    run?.status !== 'running' &&
    run?.status !== 'failed' &&
    Boolean(query.data?.couldNotRead.length)
  );
}

export function ResearchStatus({
  query,
  retry,
}: {
  query: ResearchQuery;
  retry?: ResearchRetry | undefined;
}) {
  return (
    <>
      {query.isError ? (
        <RequestError error={query.error} retry={() => void query.refetch()} />
      ) : null}
      {!hasBlockingQueryError(query) ? (
        <ResearchContent query={query} retry={retry} />
      ) : null}
    </>
  );
}

function ResearchContent({
  query,
  retry,
}: {
  query: ResearchQuery;
  retry: ResearchRetry | undefined;
}) {
  if (!query.data) return null;
  const run = query.data.newestRun;
  if (query.awaitingStart)
    return (
      <Alert>
        <RefreshCw aria-hidden="true" className="motion-safe:animate-spin" />
        <AlertTitle>{copy.awaitingResearch}</AlertTitle>
        <AlertDescription>{copy.researchQueued}</AlertDescription>
      </Alert>
    );
  if (run?.status === 'running')
    return (
      <Alert>
        <RefreshCw aria-hidden="true" className="motion-safe:animate-spin" />
        <AlertTitle>{copy.running}</AlertTitle>
        <AlertDescription>{copy.runningDetail}</AlertDescription>
      </Alert>
    );
  if (run?.status === 'failed')
    return (
      <Alert variant="error">
        <AlertTitle>{copy.failed}</AlertTitle>
        {run.failureCause ? (
          <AlertDescription>{run.failureCause}</AlertDescription>
        ) : null}
      </Alert>
    );
  const unread = query.data.couldNotRead;
  if (unread.length === 0) return null;
  return (
    <section
      aria-label={copy.unread}
      className="relative grid grid-cols-1 items-center gap-6 overflow-hidden rounded-md border bg-[var(--color-bg-subtle)] p-7 lg:grid-cols-[minmax(0,1fr)_minmax(17rem,22rem)]"
    >
      <UnreadHalftonePattern />
      <div className="relative z-10 flex flex-col items-start gap-2">
        <h2 className="text-base font-semibold">{copy.unread}</h2>
        <p className="max-w-sm text-[13px] leading-5 text-muted-foreground">
          {copy.unreadDetail}
        </p>
        {retry ? (
          <div className="mt-1 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={retry.disabled}
              onClick={retry.onResearch}
            >
              <RefreshCw data-icon="inline-start" aria-hidden="true" />
              {copy.research}
            </Button>
          </div>
        ) : null}
      </div>
      <div className="relative z-10 overflow-hidden rounded-md border bg-[var(--color-bg-canvas)] text-xs shadow-xs">
        <div className="flex items-center gap-2 px-3.5 py-2.5">
          <UnreadGridMark />
          <h3 className="font-semibold text-foreground">
            {copy.unreadDetails}
          </h3>
        </div>
        <ul className="divide-y border-t">
          {unread.map((sentence) => {
            const parsed = parseUnreadSentence(sentence);
            if (!parsed) {
              return (
                <li
                  key={sentence}
                  className="px-3.5 py-2.5 text-muted-foreground"
                >
                  {sentence}
                </li>
              );
            }
            return (
              <li
                key={sentence}
                className="flex items-baseline gap-3 px-3.5 py-2.5"
              >
                <span className="w-16 shrink-0 font-numeric font-semibold text-foreground tabular-nums">
                  {parsed.count}
                </span>
                <span className="sr-only"> {parsed.connector}</span>
                <span className="block min-w-0 flex-1 text-muted-foreground first-letter:uppercase">
                  {parsed.reason}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

export function researchRequestUnavailable(query: ResearchQuery) {
  return (
    query.data === undefined ||
    hasBlockingQueryError(query) ||
    query.awaitingStart ||
    query.data.newestRun?.status === 'running'
  );
}
