import type { WorkflowVersionStatus } from '@agentrail/contracts';

/**
 * The version in use: a workflow's ready version, or,
 * when it has none, its newest version that isn't superseded. A generated
 * version newer than a person's version that isn't superseded is left out:
 * a person's version is never taken out of use by an attempt; generation
 * writes beside it (decided 2026-11-21). Undefined when every version is
 * superseded. `versionInUseOf` in `repository.ts` is the same rule in SQL;
 * the two are proven to agree on the same rows.
 */
export function versionInUse<
  Version extends {
    readonly version: number;
    readonly status: WorkflowVersionStatus;
    /** Who wrote the version; null for generation. */
    readonly createdBy: string | null;
  },
>(versions: readonly Version[]): Version | undefined {
  const live = versions.filter(({ status }) => status !== 'superseded');
  const oldestPerson = live
    .filter(({ createdBy }) => createdBy !== null)
    .reduce<number | undefined>(
      (oldest, { version }) =>
        oldest === undefined || version < oldest ? version : oldest,
      undefined,
    );
  const eligible = live.filter(
    ({ createdBy, version }) =>
      createdBy !== null ||
      oldestPerson === undefined ||
      version < oldestPerson,
  );
  const ready = eligible.find(({ status }) => status === 'ready');
  if (ready !== undefined) return ready;
  return eligible.reduce<Version | undefined>(
    (newest, each) =>
      newest === undefined || each.version > newest.version ? each : newest,
    undefined,
  );
}
