import { simulationSurfaceSchema } from '@agentrail/contracts';
import { z } from 'zod';

/**
 * Brand discovery's two events. Strict, `schemaVersion: 1`, both scope ids,
 * built field by field by one function each, read with `safeParse`.
 */

/**
 * Asks the discovery function to run what is due: everything due after a
 * first publish or a stored login, or one job on one surface after a
 * workflow is added, regenerated, or its held-out ask is turned on.
 */
export const ATTEMPTS_REQUESTED = 'brand-vault/attempts.requested';

/**
 * Sent by the discovery function's last step, every time, with the scoped
 * publish's version or null when it published nothing. Generation starts on
 * it.
 */
export const ATTEMPTS_SETTLED = 'brand-vault/attempts.settled';

const scope = {
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
};

export const ATTEMPTS_REQUESTED_REASONS = [
  // The workspace's first research: the one discovery that may make the
  // account. A weekly or Admin research run sends `refresh`.
  'first_publish',
  'refresh',
  'login_stored',
  'ask_turned_on',
  'workflow_added',
  'regenerate',
] as const;

export const attemptsScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('everything_due') }).strict(),
  z
    .object({
      kind: z.literal('job'),
      productKey: z.string().min(1),
      capabilityKey: z.string().min(1),
      surface: simulationSurfaceSchema,
    })
    .strict(),
]);
export type AttemptsScope = z.infer<typeof attemptsScopeSchema>;

export const attemptsRequestedSchema = z
  .object({
    ...scope,
    reason: z.enum(ATTEMPTS_REQUESTED_REASONS),
    scope: attemptsScopeSchema,
  })
  .strict();
export type AttemptsRequested = z.infer<typeof attemptsRequestedSchema>;

export interface AttemptsRequestedEvent {
  /** Inngest's event id: a second send with it within 24 hours is dropped. */
  readonly id?: string;
  readonly name: typeof ATTEMPTS_REQUESTED;
  readonly data: AttemptsRequested;
}

export function attemptsRequestedEvent(input: {
  readonly id?: string;
  readonly orgId: string;
  readonly workspaceId: string;
  readonly reason: AttemptsRequested['reason'];
  readonly scope: AttemptsScope;
}): AttemptsRequestedEvent {
  return {
    ...(input.id === undefined ? {} : { id: input.id }),
    name: ATTEMPTS_REQUESTED,
    data: {
      schemaVersion: 1,
      orgId: input.orgId,
      workspaceId: input.workspaceId,
      reason: input.reason,
      scope:
        input.scope.kind === 'everything_due'
          ? { kind: 'everything_due' }
          : {
              kind: 'job',
              productKey: input.scope.productKey,
              capabilityKey: input.scope.capabilityKey,
              surface: input.scope.surface,
            },
    },
  };
}

/** Sends `attempts.requested` after the sender's transaction commits. */
export interface AttemptsRequestedPublisher {
  publish(event: AttemptsRequestedEvent): Promise<void>;
}

export const attemptsSettledSchema = z
  .object({ ...scope, versionId: z.uuid().nullable() })
  .strict();
export type AttemptsSettled = z.infer<typeof attemptsSettledSchema>;

export interface AttemptsSettledEvent {
  readonly name: typeof ATTEMPTS_SETTLED;
  readonly data: AttemptsSettled;
}

export function attemptsSettledEvent(input: {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly versionId: string | null;
}): AttemptsSettledEvent {
  return {
    name: ATTEMPTS_SETTLED,
    data: {
      schemaVersion: 1,
      orgId: input.orgId,
      workspaceId: input.workspaceId,
      versionId: input.versionId,
    },
  };
}
