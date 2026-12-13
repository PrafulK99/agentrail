import { z } from 'zod';

/**
 * Brand discovery's attempt events and invokes. Each is a strict
 * schema with `schemaVersion: 1` and both scope ids, built field by field by
 * one function, and read by its function with `safeParse`. Nothing an agent
 * found travels in any of them: the rows are the truth.
 */

const scope = {
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
};

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * Starts one attempt's sandbox; sent only through `step.invoke` of
 * `brand-vault-attempt`, by the run that opened the row.
 */
export const ATTEMPT_REQUESTED = 'brand-vault/attempt.requested';

/**
 * Sent by the report route's service after the row is written, and by the
 * attempt function's failure handler, so a caller waiting on this attempt
 * (one answered `held`) wakes and asks again.
 */
export const ATTEMPT_REPORTED = 'brand-vault/attempt.reported';

/**
 * Asks getting in to run: at website entry, from discovery (as an invoke),
 * after a login is stored, after an invitation is sent, and from a run that
 * found its saved sign-in stale.
 */
export const GETTING_IN_REQUESTED = 'brand-vault/getting-in.requested';

export const GETTING_IN_REASONS = [
  'website_saved',
  'discovery',
  'credential_stored',
  'invite_sent',
  'state_stale',
] as const;
export type GettingInReason = (typeof GETTING_IN_REASONS)[number];

/**
 * `gettingIn` is why getting in asked for this attempt and whether it may
 * make an account; only getting in sends it, and only its task reads it (an
 * invitation the person says they sent is read from the mail, never looked
 * for on the website). The row keeps neither, so they travel with the invoke.
 */
export const attemptRequestedSchema = z
  .object({
    ...scope,
    attemptId: z.uuid(),
    parentRunId: z.string().min(1),
    gettingIn: z
      .object({
        reason: z.enum(GETTING_IN_REASONS),
        canSignUp: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type AttemptRequested = z.infer<typeof attemptRequestedSchema>;

export function attemptRequested(
  input: Scope & {
    readonly attemptId: string;
    readonly parentRunId: string;
    readonly gettingIn?: {
      readonly reason: GettingInReason;
      readonly canSignUp: boolean;
    };
  },
): AttemptRequested {
  return {
    schemaVersion: 1,
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    attemptId: input.attemptId,
    parentRunId: input.parentRunId,
    ...(input.gettingIn === undefined
      ? {}
      : {
          gettingIn: {
            reason: input.gettingIn.reason,
            canSignUp: input.gettingIn.canSignUp,
          },
        }),
  };
}

export const attemptReportedSchema = z
  .object({ ...scope, attemptId: z.uuid() })
  .strict();
export type AttemptReported = z.infer<typeof attemptReportedSchema>;

export interface AttemptReportedEvent {
  readonly name: typeof ATTEMPT_REPORTED;
  readonly data: AttemptReported;
}

export function attemptReportedEvent(
  input: Scope & { readonly attemptId: string },
): AttemptReportedEvent {
  return {
    name: ATTEMPT_REPORTED,
    data: {
      schemaVersion: 1,
      orgId: input.orgId,
      workspaceId: input.workspaceId,
      attemptId: input.attemptId,
    },
  };
}

/** How an attempt's function ended, returned to its invoker. */
export const attemptEndedSchema = z
  .object({
    attemptId: z.uuid(),
    ended: z.enum(['reported', 'overdue', 'not_started']),
  })
  .strict();
export type AttemptEnded = z.infer<typeof attemptEndedSchema>;

/**
 * `surfaceEntityId` names the login's surface for `credential_stored` and
 * `state_stale`. `canSignUp` says whether this getting in may make an
 * account where no login is held: only at workspace creation, the first
 * research's discovery, and a person's "I've sent the invite" or "Try
 * again". Everywhere else it only signs in with the login we hold, so a
 * refresh, a renewal or a later discovery never makes a second account.
 */
export const gettingInRequestedSchema = z
  .object({
    ...scope,
    reason: z.enum(GETTING_IN_REASONS),
    canSignUp: z.boolean(),
    surfaceEntityId: z.uuid().optional(),
    /**
     * The discovery run that invoked it: cancelling that run cancels this
     * one (`cancelOn`), whose own cancel then reaches its attempts.
     */
    parentRunId: z.string().min(1).optional(),
  })
  .strict();
export type GettingInRequested = z.infer<typeof gettingInRequestedSchema>;

export interface GettingInRequestedEvent {
  readonly name: typeof GETTING_IN_REQUESTED;
  readonly data: GettingInRequested;
  /**
   * Set where repeats must start one getting in: Inngest drops a second
   * event with the same id for 24 hours (a run's stale sign-in token).
   */
  readonly id?: string;
}

export function gettingInRequested(
  input: Scope & {
    readonly reason: GettingInRequested['reason'];
    readonly canSignUp: boolean;
    readonly surfaceEntityId?: string;
    readonly parentRunId?: string;
  },
): GettingInRequested {
  return {
    schemaVersion: 1,
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    reason: input.reason,
    canSignUp: input.canSignUp,
    ...(input.surfaceEntityId === undefined
      ? {}
      : { surfaceEntityId: input.surfaceEntityId }),
    ...(input.parentRunId === undefined
      ? {}
      : { parentRunId: input.parentRunId }),
  };
}

export function gettingInRequestedEvent(
  input: Parameters<typeof gettingInRequested>[0],
): GettingInRequestedEvent {
  return { name: GETTING_IN_REQUESTED, data: gettingInRequested(input) };
}

/** Sends `getting-in.requested` after the sender's transaction commits. */
export interface GettingInRequestedPublisher {
  publish(event: GettingInRequestedEvent): Promise<void>;
}

/**
 * What getting in returns to an invoker. `waiting` is the product's own
 * "try again later"; the invoker goes on without that surface.
 */
const gettingInStateSchema = z.enum([
  'signed_in',
  'refused',
  'still_trying',
  'could_not_check',
  'not_needed',
  'waiting',
]);
export const gettingInEndedSchema = z
  .object({
    state: gettingInStateSchema,
    attemptIds: z.array(z.uuid()),
    surfaces: z.array(
      z
        .object({ surfaceEntityId: z.uuid(), state: gettingInStateSchema })
        .strict(),
    ),
  })
  .strict();
export type GettingInEnded = z.infer<typeof gettingInEndedSchema>;

/** Invoke data of `brand-vault-keys`; only discovery invokes it. */
export const keysRequestedSchema = z
  .object({ ...scope, parentRunId: z.string().min(1) })
  .strict();
export type KeysRequested = z.infer<typeof keysRequestedSchema>;

export function keysRequested(
  input: Scope & { readonly parentRunId: string },
): KeysRequested {
  return {
    schemaVersion: 1,
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    parentRunId: input.parentRunId,
  };
}

/** What the keys function returns, per surface that takes a key. */
export const keysEndedSchema = z
  .object({
    attemptIds: z.array(z.uuid()),
    surfaces: z.array(
      z
        .object({
          surfaceEntityId: z.uuid(),
          state: z.enum(['has_key', 'no_key', 'still_trying']),
        })
        .strict(),
    ),
  })
  .strict();
export type KeysEnded = z.infer<typeof keysEndedSchema>;
