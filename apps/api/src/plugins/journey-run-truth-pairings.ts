import { z } from 'zod';

/**
 * Which runs are joined, against which capture: a run's workspace and product,
 * the workspace whose capture records that product, and the product's hosts.
 * Configuration, because nothing but the join reads it, and only the workspaces
 * named here are ever read.
 */
export interface JourneyRunTruthPairing {
  readonly runOrgId: string;
  readonly runWorkspaceId: string;
  readonly productKey: string;
  readonly captureOrgId: string;
  readonly captureWorkspaceId: string;
  readonly hosts: ReadonlySet<string>;
  /** Executions started before this have records from the previous proxy. */
  readonly since: Date;
}

const pairingSchema = z.strictObject({
  runOrgId: z.uuid(),
  runWorkspaceId: z.uuid(),
  productKey: z.string().min(1),
  captureOrgId: z.uuid(),
  captureWorkspaceId: z.uuid(),
  hosts: z
    .array(
      z
        .string()
        .min(1)
        .refine((host) => host === host.toLowerCase(), 'a host is lowercase'),
    )
    .min(1),
  since: z.iso.datetime({ offset: true }),
});

const SETTING = 'JOURNEY_RUN_TRUTH_PAIRINGS';

function jsonOf(text: string): { readonly value: unknown } | null {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** The setting: a JSON array of pairings. A malformed one stops the API. */
export const journeyRunTruthPairingsSetting = z
  .string()
  .trim()
  .min(1)
  .transform((text, context): readonly JourneyRunTruthPairing[] => {
    const parsed = jsonOf(text);
    const pairings = z.array(pairingSchema).min(1).safeParse(parsed?.value);
    if (!pairings.success) {
      context.addIssue({
        code: 'custom',
        message: `${SETTING} must be a JSON array of pairings: ${pairings.error.issues[0]?.message ?? 'it did not parse'}`,
      });
      return z.NEVER;
    }
    const seen = new Set<string>();
    for (const { runWorkspaceId, productKey } of pairings.data) {
      const key = `${runWorkspaceId} ${productKey}`;
      if (seen.has(key)) {
        context.addIssue({
          code: 'custom',
          message: `${SETTING} names the product ${productKey} of the workspace ${runWorkspaceId} twice`,
        });
        return z.NEVER;
      }
      seen.add(key);
    }
    return pairings.data.map((pairing) => ({
      ...pairing,
      hosts: new Set(pairing.hosts),
      since: new Date(pairing.since),
    }));
  });

/** A workspace a pairing names, from the earliest of its pairings' `since`. */
export interface NamedWorkspace {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly since: Date;
}

export interface Pairings {
  readonly workspaces: readonly NamedWorkspace[];
  names(orgId: string, workspaceId: string): boolean;
  /** Undefined for a product no pairing names, and for a run with none. */
  find(
    workspaceId: string,
    productKey: string | null,
  ): JourneyRunTruthPairing | undefined;
}

export function createPairings(
  list: readonly JourneyRunTruthPairing[],
): Pairings {
  const workspaces = new Map<string, NamedWorkspace>();
  const byProduct = new Map<string, JourneyRunTruthPairing>();
  for (const pairing of list) {
    byProduct.set(`${pairing.runWorkspaceId} ${pairing.productKey}`, pairing);
    const key = `${pairing.runOrgId} ${pairing.runWorkspaceId}`;
    const held = workspaces.get(key);
    if (held === undefined || pairing.since < held.since)
      workspaces.set(key, {
        orgId: pairing.runOrgId,
        workspaceId: pairing.runWorkspaceId,
        since: pairing.since,
      });
  }
  return {
    workspaces: [...workspaces.values()],
    names: (orgId, workspaceId) => workspaces.has(`${orgId} ${workspaceId}`),
    find: (workspaceId, productKey) =>
      productKey === null
        ? undefined
        : byProduct.get(`${workspaceId} ${productKey}`),
  };
}
