import {
  catalogById,
  detailSentence,
  families,
  gradeOf,
  pagesFound,
  templatesFor,
} from '@agentrail/agent-readiness';
import type {
  AgentReadinessScanDetail,
  ReadinessResult,
} from '@agentrail/contracts';

type Result = NonNullable<AgentReadinessScanDetail['result']>;

/** Each check's and family's name in the current engine, by id. */
export const checkNames: ReadonlyMap<string, string> = new Map([
  ...[...catalogById.values()].map((entry) => [entry.id, entry.name] as const),
  ...families.map((family) => [family.id, family.name] as const),
]);

/** The earlier families' check ids: the findings both methods have. */
export const familyIds: ReadonlySet<string> = new Set(
  families.map((family) => family.id),
);

const fixSteps = (id: string) =>
  templatesFor(id).map(({ steps, reference, caveat }) => ({
    steps,
    reference,
    caveat,
  }));

/** A layer's result on its weight, a whole number; null when it had no possible points (N/A). */
function layerScore(layer: ReadinessResult['layers'][number]): number | null {
  return layer.possible
    ? Math.round((layer.weight * layer.earned) / layer.possible)
    : null;
}

/**
 * The stored checks the catalogue still has, each with its entry. A check the
 * catalogue has since dropped is left out of what a scan shows; the score
 * stored with the scan is kept as it was scored.
 */
function currentChecks<C extends { readonly id: string }>(
  checks: readonly C[],
) {
  return checks.flatMap((check) => {
    const entry = catalogById.get(check.id);
    return entry ? [{ check, entry }] : [];
  });
}

/**
 * What anyone may see of a public scan's result: each layer's score
 * on its weight, and each check's name and how it went. What a check looked
 * at, its findings and how to fix it are what a workspace sees of its own
 * scan, and are left out.
 */
export function publicScanResult(
  result: Pick<ReadinessResult, 'layers' | 'checks'>,
) {
  return {
    layers: result.layers.map((layer) => ({
      id: layer.id,
      weight: layer.weight,
      score: layerScore(layer),
    })),
    checks: currentChecks(result.checks).map(({ check, entry }) => {
      return {
        id: check.id,
        name: entry.name,
        layer: entry.layer,
        tier: entry.tier,
        label: entry.label,
        bonus: entry.bonus,
        status: check.status,
        earned: check.earned,
        points: check.points,
      };
    }),
  };
}

/**
 * A scored scan as the readiness page reads it. Names, labels, sentences,
 * fix steps and the grade are worked out here, from the stored result and the
 * current engine; none is stored. Each check's sentence is the one for the
 * method the scan was scored by, since an earlier method's result lacks
 * details later sentences name. The summary is the one written when the
 * scan was scored, never written again on read. Findings are addressed `<scanId>:<index>`,
 * their position in the result, so a fix prompt names them.
 */
export function scanDetailResult(
  scanId: string,
  result: ReadinessResult & { score: number },
  summary: string | null,
  resourceUrls: ReadonlyMap<string, string | null>,
): Result {
  const findingId = (position: number) => `${scanId}:${String(position)}`;
  return {
    method: result.method,
    scanKind: result.scanKind,
    score: result.score,
    grade: gradeOf(result.score),
    summary,
    layers: result.layers.map((layer) => ({
      ...layer,
      score: layerScore(layer),
    })),
    checks: currentChecks(result.checks).map(({ check, entry }) => {
      return {
        id: check.id,
        name: entry.name,
        layer: entry.layer,
        tier: entry.tier,
        label: entry.label,
        bonus: entry.bonus,
        whatWeChecked: entry.whatWeChecked,
        status: check.status,
        earned: check.earned,
        points: check.points,
        fixGain: check.fixGain,
        detail: detailSentence(check.reasonCode, check.details, result.method),
        fix: fixSteps(check.id),
        findingIds: check.findings.map(findingId),
      };
    }),
    otherChecks: families.map((family) => ({
      id: family.id,
      name: family.name,
      fix: fixSteps(family.id),
    })),
    // A dropped check's findings go with it; each keeps its stored position
    // as its id, so a fix prompt still names it.
    findings: result.findings.flatMap((finding, index) =>
      catalogById.has(finding.checkId) || familyIds.has(finding.checkId)
        ? [
            {
              ...finding,
              findingId: findingId(index),
              resourceUrl: resourceUrls.get(finding.resourceId) ?? null,
            },
          ]
        : [],
    ),
    pageCoverage: {
      captured: result.resources.pageCoverage.captured,
      found: pagesFound(result.resources),
      complete: result.resources.pageCoverage.complete,
      incomplete: result.resources.pageCoverage.incomplete,
      rendered: result.resources.pageCoverage.rendered,
    },
  };
}

/**
 * Each resource's URL. A finding about a surface's entry page is addressed by
 * that surface's URL, which the resources list as unobserved, with no URL;
 * the surface gives it.
 */
export function resourceUrls(
  result: ReadinessResult,
): ReadonlyMap<string, string | null> {
  const urls = new Map<string, string | null>(
    result.resources.resources.map((resource) => [resource.id, resource.url]),
  );
  for (const target of result.resources.targets)
    urls.set(target.url, target.url);
  return urls;
}
