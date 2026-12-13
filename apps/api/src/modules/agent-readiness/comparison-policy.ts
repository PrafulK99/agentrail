import {
  currentResourceId,
  type AgentReadinessComparison,
  type AgentReadinessFinding,
  type ReadinessCheckResult,
} from '@agentrail/contracts';

interface ComparedScan {
  readonly websiteUrl: string;
  readonly method: number;
  readonly score: number;
  readonly checks: readonly ReadinessCheckResult[];
  readonly findings: readonly AgentReadinessFinding[];
  readonly resourceUrls: ReadonlyMap<string, string | null>;
}

/**
 * The checks of a later scan whose status or earned points differ from the
 * earlier scan's, in the later scan's order. Both scans must have been scored
 * by the same method. A check whose logic changed (another version) is not
 * saying the same thing twice, so it is not compared, as for findings.
 */
export function checkChanges(
  from: readonly ReadinessCheckResult[],
  to: readonly ReadinessCheckResult[],
) {
  const fromChecks = new Map(from.map((c) => [c.id, c]));
  return to.flatMap((after) => {
    const was = fromChecks.get(after.id);
    return was &&
      was.version === after.version &&
      (was.status !== after.status || was.earned !== after.earned)
      ? [
          {
            checkId: after.id,
            from: { status: was.status, earned: was.earned },
            to: { status: after.status, earned: after.earned },
          },
        ]
      : [];
  });
}

/**
 * Two scored scans compared. Pure, so the rules are tested without a
 * database.
 *
 * Scored by the same method, they compare check by check (a check whose
 * status or earned points changed) and finding by finding. Scored by
 * different methods, a check is not saying the same thing twice: the
 * comparison says so, gives both scores, and compares only the findings of
 * the earlier check families, which both scans have.
 *
 * Finding by finding -- a finding is one check on one resource:
 * - appeared: in the later scan only; disappeared: in the earlier only;
 * - changed: in both, under the same check version, with another outcome;
 * - not compared: in both under different check versions, because a check
 *   whose logic changed is not saying the same thing twice.
 *
 * Scans that ran out of budget compare like any other: what they did not
 * reach simply is not there. When the website differs, the comparison still
 * runs and says the targets differ.
 *
 * Each row carries its resource's URL from the scan it was read from (the
 * later scan's, except for a finding that disappeared) and its check's name
 * in the current engine.
 *
 * A resource is named as the current engine names it (`currentResourceId`):
 * a scan stored before the readiness wire names were renamed holds its DNS
 * and browser findings under the old identities, and the same resource in a
 * later scan is still the same resource.
 */
export function compareScans(
  storedFrom: ComparedScan,
  storedTo: ComparedScan,
  checkNames: ReadonlyMap<string, string>,
  familyIds: ReadonlySet<string>,
): Omit<AgentReadinessComparison, 'from' | 'to'> {
  const from = currentScan(storedFrom);
  const to = currentScan(storedTo);
  const methodsDiffer = from.method !== to.method;
  const key = (finding: AgentReadinessFinding) =>
    `${finding.checkId}\u0000${finding.resourceId}`;
  const compared = (scan: ComparedScan) =>
    methodsDiffer
      ? scan.findings.filter((f) => familyIds.has(f.checkId))
      : scan.findings;
  const earlier = new Map(compared(from).map((f) => [key(f), f]));
  const later = new Map(compared(to).map((f) => [key(f), f]));
  const name = (checkId: string) => checkNames.get(checkId) ?? null;
  const summary = (finding: AgentReadinessFinding, scan: ComparedScan) => ({
    checkId: finding.checkId,
    checkName: name(finding.checkId),
    checkVersion: finding.checkVersion,
    resourceId: finding.resourceId,
    resourceUrl: scan.resourceUrls.get(finding.resourceId) ?? null,
    outcome: finding.outcome,
    reasonCode: finding.reasonCode,
  });

  const result: Omit<AgentReadinessComparison, 'from' | 'to'> = {
    targetsDiffer: from.websiteUrl !== to.websiteUrl,
    methodsDiffer,
    fromScore: from.score,
    toScore: to.score,
    checkChanges: methodsDiffer
      ? []
      : checkChanges(from.checks, to.checks).map((change) => ({
          ...change,
          checkName: name(change.checkId),
        })),
    appeared: [],
    disappeared: [],
    changed: [],
    notCompared: [],
  };
  for (const [id, after] of later) {
    const before = earlier.get(id);
    if (!before) result.appeared.push(summary(after, to));
    else if (before.checkVersion !== after.checkVersion)
      result.notCompared.push({
        checkId: after.checkId,
        checkName: name(after.checkId),
        resourceId: after.resourceId,
        resourceUrl: to.resourceUrls.get(after.resourceId) ?? null,
        fromVersion: before.checkVersion,
        toVersion: after.checkVersion,
      });
    else if (before.outcome !== after.outcome)
      result.changed.push({
        checkId: after.checkId,
        checkName: name(after.checkId),
        checkVersion: after.checkVersion,
        resourceId: after.resourceId,
        resourceUrl: to.resourceUrls.get(after.resourceId) ?? null,
        from: before.outcome,
        to: after.outcome,
        reasonCode: after.reasonCode,
      });
  }
  for (const [id, before] of earlier)
    if (!later.has(id)) result.disappeared.push(summary(before, from));
  return result;
}

/** A scan with every resource named as the current engine names it. */
function currentScan(scan: ComparedScan): ComparedScan {
  return {
    ...scan,
    findings: scan.findings.map((finding) => ({
      ...finding,
      resourceId: currentResourceId(finding.resourceId),
    })),
    resourceUrls: new Map(
      [...scan.resourceUrls].map(([id, url]) => [currentResourceId(id), url]),
    ),
  };
}
