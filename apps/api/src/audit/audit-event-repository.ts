import type {
  AuditActorType,
  AuthenticationMode,
  DatabaseExecutor,
} from '@agentrail/db';

export interface AuditEventInsert {
  org_id: string | null;
  actor_type: AuditActorType;
  actor_user_id: string | null;
  actor_ref: string | null;
  authority_user_id: string | null;
  authentication_mode: AuthenticationMode;
  action: string;
  resource_type: string;
  resource_id: string | null;
  resource_ref: string | null;
  metadata: Record<string, string | number | boolean | null>;
  correlation_id: string | null;
  dedupe_key: string | null;
}

export async function insertAuditEvent(
  executor: DatabaseExecutor,
  values: AuditEventInsert,
): Promise<void> {
  await executor
    .insertInto('audit_events')
    .values(values)
    .onConflict((conflict) => conflict.doNothing())
    .executeTakeFirst();
}

/**
 * Every fact in one statement, for a change that touches many records at once.
 * An empty list writes nothing.
 */
export async function insertAuditEvents(
  executor: DatabaseExecutor,
  values: readonly AuditEventInsert[],
): Promise<void> {
  if (values.length === 0) return;
  await executor
    .insertInto('audit_events')
    .values(values)
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}
