import { createHash } from 'node:crypto';
import { z } from 'zod';
import { invalidCursor } from '../../domain/keyset-cursor.js';

function decoded(encoded: string): unknown {
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) return invalidCursor();
    throw error;
  }
}

// A position past a Postgres integer was not issued here.
const stepSchema = z
  .object({
    scope: z.string(),
    after: z.number().int().min(1).max(2_147_483_647),
  })
  .strict();

/**
 * A step page's cursor holds to the run that ordered the journey as well as
 * to the journey: a later run reorders it, so the position would mean
 * something else.
 */
export function journeyStepCursorScope(
  orgId: string,
  workspaceId: string,
  journeyId: string,
  runId: string,
) {
  return createHash('sha256')
    .update(JSON.stringify([orgId, workspaceId, journeyId, runId]))
    .digest('hex');
}

export function readJourneyStepCursor(
  scope: string,
  encoded: string | undefined,
): number {
  if (encoded === undefined) return 0;
  const parsed = stepSchema.safeParse(decoded(encoded));
  if (!parsed.success || parsed.data.scope !== scope) return invalidCursor();
  return parsed.data.after;
}

export function writeJourneyStepCursor(scope: string, after: number): string {
  return Buffer.from(JSON.stringify({ scope, after })).toString('base64url');
}
