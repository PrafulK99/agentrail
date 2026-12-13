'use client';

import Link from 'next/link';
import type { ExecutionQuota } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';

import { destinations } from '@edition/destinations';
import { executionQuotaCopy as copy } from './copy';

/**
 * The edition's Usage page, where a plan's runs are read and a card is added;
 * none in Core, whose runs have no cap.
 */
export function executionUsageHref(): string | undefined {
  return destinations.find((entry) => entry.id === 'execution-usage')?.route;
}

/** What a person can do about used-up runs. */
export type QuotaOffer =
  | { kind: 'add_card'; href: string }
  | { kind: 'ask_admin' }
  | { kind: 'book_call'; url: string };

/**
 * Free offers a card where the edition has a Usage page: an Admin adds it
 * there, a Member is told to ask one. Every other plan keeps the
 * organization's booking link, when it has one.
 */
export function quotaOfferOf(
  quota: Pick<ExecutionQuota, 'tier' | 'bookingUrl'>,
  isAdmin: boolean,
): QuotaOffer | null {
  if (quota.tier === 'free') {
    const usage = executionUsageHref();
    if (usage === undefined) return null;
    return isAdmin ? { kind: 'add_card', href: usage } : { kind: 'ask_admin' };
  }
  return quota.bookingUrl === null
    ? null
    : { kind: 'book_call', url: quota.bookingUrl };
}

/** The offer as a small button, or a sentence when there is nothing to press. */
export function QuotaOfferAction({
  offer,
  variant,
  bookLabel = copy.bookCall,
  className,
}: {
  offer: QuotaOffer;
  variant: 'primary' | 'secondary' | 'outline';
  bookLabel?: string;
  className?: string;
}) {
  if (offer.kind === 'ask_admin')
    return <p className="text-xs text-muted-foreground">{copy.askAdmin}</p>;
  if (offer.kind === 'add_card')
    return (
      <Button asChild size="sm" variant={variant} className={className}>
        <Link href={offer.href}>{copy.addCard}</Link>
      </Button>
    );
  return (
    <Button asChild size="sm" variant={variant} className={className}>
      <a href={offer.url} target="_blank" rel="noopener noreferrer">
        {bookLabel}
      </a>
    </Button>
  );
}
