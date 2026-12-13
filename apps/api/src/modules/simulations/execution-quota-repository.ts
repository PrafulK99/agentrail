import { sql, type DatabaseExecutor } from '@agentrail/db';

export async function lockOrganizationExecutionQuota(
  executor: DatabaseExecutor,
  orgId: string,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`org-execution-quota:${orgId}`}, 0))`.execute(
    executor,
  );
}
