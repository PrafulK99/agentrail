import { z } from 'zod';

// What an operator's action records, shared by every audited operator
// command: the admin panel's (Cloud) and the leaderboard's (Core).

/**
 * A support reference: the shape the support commands record on an audit
 * fact. No spaces, so it reads the same in a log line and a query.
 */
export const supportReferenceSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9:._-]+$/);

/** Why an operator acted. Recorded on the audit fact the action writes. */
export const ADMIN_REASON_CODES = [
  'customer_request',
  'abuse',
  'security',
  'billing',
  'test_account',
  'other',
] as const;
export const adminReasonCodeSchema = z.enum(ADMIN_REASON_CODES);
