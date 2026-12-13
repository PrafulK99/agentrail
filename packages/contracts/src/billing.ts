import { z } from 'zod';

import { organizationPlanTierSchema } from './auth-tenancy/closed-values.js';
import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
} from './auth-tenancy/common.js';

// Organization Billing. The closed sets mirror the
// PostgreSQL enums of the same names; their parity is proven by
// apps/api/test/contracts-database-enum-parity.test.ts.
export const BILLING_METER_KEYS = [
  'simulation_runs',
  'journey_events',
] as const;
export const BILLING_SUBSCRIPTION_STATUSES = [
  'none',
  'incomplete',
  'active',
  'past_due',
  'closing',
  'canceled',
  'unpaid',
] as const;
export const BILLING_LEDGER_REASONS = [
  'run_launched',
  'run_excluded',
  'run_reopened',
  'events_exported',
  'buffered_unlock',
  'manual_adjustment',
] as const;
export const BILLING_QUOTE_STATUSES = [
  'pending',
  'accepted',
  'expired',
  'canceled',
] as const;
export const BILLING_OUTBOX_KINDS = [
  'meter_event',
  'meter_cancel',
  'buffered_invoice_item',
  'cancel_subscription',
] as const;
export const BILLING_OUTBOX_STATUSES = [
  'pending',
  'sent',
  'failed',
  'canceled',
] as const;
/** The Stripe invoice states that block paid overage until the invoice is paid. */
export const BILLING_BLOCKING_INVOICE_STATUSES = [
  'open',
  'past_due',
  'payment_action_required',
] as const;

export const billingMeterKeySchema = z.enum(BILLING_METER_KEYS);
export const billingSubscriptionStatusSchema = z.enum(
  BILLING_SUBSCRIPTION_STATUSES,
);
export const billingLedgerReasonSchema = z.enum(BILLING_LEDGER_REASONS);
export const billingQuoteStatusSchema = z.enum(BILLING_QUOTE_STATUSES);
export const billingOutboxKindSchema = z.enum(BILLING_OUTBOX_KINDS);
export const billingOutboxStatusSchema = z.enum(BILLING_OUTBOX_STATUSES);
export const billingBlockingInvoiceStatusSchema = z.enum(
  BILLING_BLOCKING_INVOICE_STATUSES,
);

export type BillingMeterKey = z.infer<typeof billingMeterKeySchema>;
export type BillingSubscriptionStatus = z.infer<
  typeof billingSubscriptionStatusSchema
>;
export type BillingLedgerReason = z.infer<typeof billingLedgerReasonSchema>;
export type BillingQuoteStatus = z.infer<typeof billingQuoteStatusSchema>;
export type BillingOutboxKind = z.infer<typeof billingOutboxKindSchema>;
export type BillingOutboxStatus = z.infer<typeof billingOutboxStatusSchema>;
export type BillingBlockingInvoiceStatus = z.infer<
  typeof billingBlockingInvoiceStatusSchema
>;

const count = z.number().int().nonnegative();
/** An amount in the currency's minor unit, as Stripe's decimal string ("0.05"). */
const minorUnitDecimal = z.string().regex(/^\d+(\.\d+)?$/);

/** One meter's usage in the current UTC month. */
export const billingMeterSummarySchema = z
  .object({
    meterKey: billingMeterKeySchema,
    /** Net usage this month: runs that still count, or accepted events. */
    used: count,
    freeAllowance: count,
    /** An operator-set cap (`custom`); null when uncapped. */
    hardCap: count.nullable(),
    /** Usage above the free allowance this month. */
    overage: count,
    /** When the Free allowance ran out this month; journeys after it are hidden. */
    freeLimitReachedAt: canonicalDateTimeSchema.nullable(),
    /** When adding a card unlocked this month's hidden journeys. */
    unlockedAt: canonicalDateTimeSchema.nullable(),
  })
  .strict()
  .meta({ id: 'BillingMeterSummary' });

export type BillingMeterSummary = z.infer<typeof billingMeterSummarySchema>;

/** An unpaid or action-required invoice that keeps paid overage blocked. */
export const billingBlockingInvoiceSchema = z
  .object({
    invoiceId: z.string().min(1),
    status: billingBlockingInvoiceStatusSchema,
    hostedInvoiceUrl: z.url().nullable(),
    createdAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'BillingBlockingInvoice' });

export type BillingBlockingInvoice = z.infer<
  typeof billingBlockingInvoiceSchema
>;

/** Journey events already processed above the allowance, billed if a card is added now. */
const bufferedOverageSchema = z
  .object({
    events: count,
    currency: z.string().length(3),
    unitAmountDecimal: minorUnitDecimal,
    estimatedAmountDecimal: minorUnitDecimal,
  })
  .strict();

export const billingSummarySchema = z
  .object({
    plan: organizationPlanTierSchema,
    subscriptionStatus: billingSubscriptionStatusSchema,
    hasDefaultPaymentMethod: z.boolean(),
    pastDueSince: canonicalDateTimeSchema.nullable(),
    periodStart: canonicalDateTimeSchema,
    periodEnd: canonicalDateTimeSchema,
    meters: z.array(billingMeterSummarySchema),
    blockingInvoices: z.array(billingBlockingInvoiceSchema),
    /** Null when nothing is buffered or the organization already pays as it goes. */
    bufferedOverage: bufferedOverageSchema.nullable(),
  })
  .strict()
  .meta({ id: 'BillingSummary' });

export type BillingSummary = z.infer<typeof billingSummarySchema>;

export const billingCheckoutResponseSchema = z
  .object({
    quoteId: canonicalUuidSchema,
    checkoutUrl: z.url(),
    expiresAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'BillingCheckoutResponse' });

export type BillingCheckoutResponse = z.infer<
  typeof billingCheckoutResponseSchema
>;

export const billingPortalResponseSchema = z
  .object({
    portalUrl: z.url(),
  })
  .strict()
  .meta({ id: 'BillingPortalResponse' });

export type BillingPortalResponse = z.infer<typeof billingPortalResponseSchema>;

export const billingDowngradeResponseSchema = z
  .object({
    plan: organizationPlanTierSchema,
    subscriptionStatus: billingSubscriptionStatusSchema,
  })
  .strict()
  .meta({ id: 'BillingDowngradeResponse' });

export type BillingDowngradeResponse = z.infer<
  typeof billingDowngradeResponseSchema
>;
