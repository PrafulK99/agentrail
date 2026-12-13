import type { OrganizationPlanTier } from '@agentrail/contracts';

const numberFormat = new Intl.NumberFormat('en-US');
const count = (value: number) => numberFormat.format(value);

// The organization's monthly execution quota, wherever it is shown: the top
// bar, Usage, Executions, Run settings and Run now.
export const executionQuotaCopy = {
  tiers: {
    free: 'Free',
    pay_as_you_go: 'Pay as you go',
    custom: 'Custom',
  } as const satisfies Record<OrganizationPlanTier, string>,
  runs: 'runs',
  unlimited: (tier: string) => `${tier} · Unlimited`,
  used: (used: number, limit: number) => `${count(used)}/${count(limit)}`,
  paused: 'Paused',
  pausedUntil: (date: string) => `Runs paused until ${date}`,
  spacedUsed: (used: number, limit: number) =>
    `${count(used)} / ${count(limit)}`,
  runsUsed: (used: number, limit: number) =>
    `${count(used)} / ${count(limit)} runs used`,
  meterLabel: 'Runs used this month',
  // The gauge's name: it opens the quota popover.
  gaugeLabel: (used: number, limit: number, paused = false) =>
    `${count(used)} of ${count(limit)} runs used this month${paused ? ' · Paused' : ''}`,
  gaugeLabelUnlimited: (tier: string, used: number) =>
    `${tier} plan, unlimited runs. ${count(used)} used this month`,
  plan: (tier: string) => `${tier} plan`,
  planResets: (tier: string, resetsOn: string) =>
    `${tier} plan · Resets ${resetsOn}`,
  usageDetails: 'Usage details',
  increase: 'Upgrade plan',
  bookCall: 'Upgrade plan',
  // On Free, more runs come from a card only an organization Admin can add.
  addCard: 'Add card',
  askAdmin: 'Ask an organization Admin to add a payment method for more runs.',
} as const;
