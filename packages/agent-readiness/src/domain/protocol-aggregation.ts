import type {
  Assertion,
  Finding,
  Outcome,
} from '@agentrail/readiness-contracts';
import { finding } from '../checks/foundations/http.js';
import { EngineInvariantError } from './engine-error.js';
const rank: Record<Outcome, number> = {
  fail: 0,
  unverified: 1,
  pass: 2,
  not_applicable: 3,
};
const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const union = (values: readonly string[]) => [...new Set(values)].sort(ordinal);
/** Unscored repeated captures retain every association; conflicting evidence cannot earn a pass. */
export function mergeProtocolFindings(input: readonly Finding[]): Finding[] {
  const groups = new Map<string, Finding[]>();
  for (const item of input) {
    const key = JSON.stringify([
      item.checkId,
      item.checkVersion,
      item.resourceId,
    ]);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => ordinal(a, b))
    .map(([, group]) => {
      const first = group[0];
      if (!first)
        throw new EngineInvariantError(
          'Merging protocol findings failed: a group holds no finding',
        );
      const byAssertion = new Map<string, Assertion[]>();
      for (const item of group)
        for (const assertion of item.assertions) {
          const values = byAssertion.get(assertion.id) ?? [];
          values.push(assertion);
          byAssertion.set(assertion.id, values);
        }
      const assertions = [...byAssertion.entries()]
        .sort(([a], [b]) => ordinal(a, b))
        .map(([, values]) => {
          values.sort(
            (a, b) =>
              rank[a.outcome] - rank[b.outcome] ||
              ordinal(a.reasonCode, b.reasonCode),
          );
          const selected = values[0];
          if (!selected)
            throw new EngineInvariantError(
              'Merging protocol findings failed: an assertion group holds no assertion',
            );
          return {
            ...selected,
            evidenceIds: union(values.flatMap((a) => a.evidenceIds)),
          };
        });
      const result = finding(
        first.checkId,
        first.resourceId,
        union(group.flatMap((f) => f.surfaceIds)),
        assertions,
      );
      const selected = assertions.toSorted(
        (a, b) =>
          rank[a.outcome] - rank[b.outcome] ||
          ordinal(a.reasonCode, b.reasonCode),
      )[0];
      return {
        ...result,
        ...(selected
          ? { outcome: selected.outcome, reasonCode: selected.reasonCode }
          : {}),
        checkVersion: first.checkVersion,
        evidenceIds: union([
          ...group.flatMap((f) => f.evidenceIds),
          ...assertions.flatMap((a) => a.evidenceIds),
        ]),
      };
    });
}
