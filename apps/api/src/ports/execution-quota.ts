import type { ExecutionQuota } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';

/**
 * How many scenario runs an organization may still start this month. Core
 * runs with no cap (`unlimitedExecutionQuota`); the hosted product hands in
 * its plans' limits through its API extension.
 *
 * Both reads run inside the caller's transaction, after it has taken the
 * organization's quota lock, so two launches never both read the last run.
 */
export interface ExecutionQuotaPort {
  /** One organization's quota at `at`. */
  read(
    executor: DatabaseExecutor,
    orgId: string,
    at: Date,
  ): Promise<ExecutionQuota>;
  /**
   * Several organizations' quotas at `at`, keyed by organization: one entry
   * for each requested organization.
   */
  readMany(
    executor: DatabaseExecutor,
    orgIds: readonly string[],
    at: Date,
  ): Promise<Map<string, ExecutionQuota>>;
}
