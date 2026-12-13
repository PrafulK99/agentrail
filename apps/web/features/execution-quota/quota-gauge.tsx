'use client';

import Link from 'next/link';
import { Pause } from 'lucide-react';
import type { ExecutionQuota } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@agentrail/ui/components/popover';
import {
  QuotaBar,
  QuotaTicks,
  quotaToneOf,
} from '@agentrail/ui/components/quota-meter';

import { useExecutionQuota } from '../../api/execution-quota/queries';
import { useOrganization } from '../../lib/organization-context';
import { executionQuotaCopy as copy } from './copy';
import { resetDate } from './format';
import {
  executionUsageHref,
  QuotaOfferAction,
  quotaOfferOf,
} from './quota-offer';

// The top bar's quota: shown once read, so nothing moves while it loads. A
// failed read leaves the bar without it. Clicking it opens the quota popover.
// Core's runs have no cap and it has no Usage page, so it shows none.
export function QuotaGauge() {
  const { role, workspace } = useOrganization();
  const quota = useExecutionQuota();
  const usage = executionUsageHref();
  if (!quota.data || (usage === undefined && quota.data.limit === null))
    return null;
  return (
    <QuotaGaugeView
      quota={quota.data}
      workspaceName={workspace.name}
      usageHref={role === 'admin' ? usage : undefined}
    />
  );
}

export function QuotaGaugeView({
  quota,
  workspaceName,
  usageHref,
}: {
  quota: ExecutionQuota;
  workspaceName: string;
  // Usage is an Admin page, so only an Admin gets its link.
  usageHref?: string | undefined;
}) {
  const tier = copy.tiers[quota.tier];
  const tone = quotaToneOf(quota.used, quota.limit);
  const capped = quota.isCapped || tone === 'exceeded';
  const showUpgrade = tone !== 'normal' || capped;
  // At 80% or more, more runs are offered: a card on Free (Admins add it on
  // Usage, Members ask one), otherwise the booking link when there is one.
  const offer = showUpgrade
    ? quotaOfferOf(quota, usageHref !== undefined)
    : null;
  const resetOn = resetDate(quota.resetsAt);

  return (
    <Popover>
      <QuotaTrigger quota={quota} capped={capped} />
      <PopoverContent
        align="end"
        width={300}
        className="flex flex-col gap-3"
        aria-label={workspaceName}
      >
        <div className="flex flex-col gap-0.5">
          <span className="truncate text-sm font-semibold">
            {workspaceName}
          </span>
          <span className="text-[13px] text-muted-foreground">
            {quota.limit === null
              ? copy.plan(tier)
              : copy.planResets(tier, resetOn)}
          </span>
        </div>
        {quota.limit === null ? null : (
          <div className="flex flex-col gap-1.5">
            <QuotaBar
              used={quota.used}
              limit={quota.limit}
              aria-label={copy.meterLabel}
              className={
                capped
                  ? 'bg-[var(--color-bg-danger-solid)] [&>div]:bg-[var(--color-bg-danger-solid)]'
                  : undefined
              }
            />
            <p className="text-xs text-muted-foreground">
              {copy.runsUsed(quota.used, quota.limit)}
              {capped ? ` · ${copy.pausedUntil(resetOn)}` : null}
            </p>
          </div>
        )}
        {usageHref !== undefined || offer !== null ? (
          <div className="flex items-center gap-2">
            {usageHref !== undefined ? (
              <Button asChild size="sm" variant="ghost" className="pr-2.5 pl-0">
                <Link href={usageHref}>{copy.usageDetails}</Link>
              </Button>
            ) : null}
            {offer === null ? null : (
              <QuotaOfferAction
                offer={offer}
                variant={capped ? 'primary' : 'outline'}
                bookLabel={copy.increase}
                className="ml-auto"
              />
            )}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function QuotaTrigger({
  quota,
  capped,
}: {
  quota: ExecutionQuota;
  capped: boolean;
}) {
  const { limit, used } = quota;
  if (limit === null) {
    const tier = copy.tiers[quota.tier];
    return (
      <Badge asChild variant="outline">
        <PopoverTrigger aria-label={copy.gaugeLabelUnlimited(tier, used)}>
          {copy.unlimited(tier)}
        </PopoverTrigger>
      </Badge>
    );
  }

  if (capped) {
    return (
      <Button
        asChild
        size="sm"
        variant="ghost"
        className="h-auto flex-col items-stretch gap-1 py-1"
      >
        <PopoverTrigger aria-label={copy.gaugeLabel(used, limit, true)}>
          <span className="flex items-center gap-4">
            <span className="text-muted-foreground">
              <span className="font-numeric font-semibold text-foreground tabular-nums">
                {copy.spacedUsed(used, limit)}
              </span>{' '}
              {copy.runs}
            </span>
            <span className="flex items-center gap-1 text-[var(--color-text-danger-strong)]">
              <Pause aria-hidden="true" className="size-3" />
              {copy.paused}
            </span>
          </span>
          <span
            aria-hidden="true"
            className="h-[3px] rounded-full bg-[var(--color-bg-danger-solid)]"
          />
        </PopoverTrigger>
      </Button>
    );
  }

  return (
    <Button asChild size="sm" variant="ghost">
      <PopoverTrigger aria-label={copy.gaugeLabel(used, limit)}>
        <QuotaTicks used={used} limit={limit} aria-label={copy.meterLabel} />
        <span className="font-numeric text-foreground tabular-nums">
          {copy.used(used, limit)}
        </span>
        <span className="text-muted-foreground">{copy.runs}</span>
      </PopoverTrigger>
    </Button>
  );
}
