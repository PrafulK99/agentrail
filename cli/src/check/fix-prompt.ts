import { createHash } from 'node:crypto';

import { renderRemediation } from '@agentrail/agent-readiness';
import type {
  ReadinessResult,
  RemediationEvidence,
  RemediationInput,
  Surface,
} from '@agentrail/readiness-contracts';

/** A UUID-shaped id that is the same for the same scan of the same URL. */
function stableUuid(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

/**
 * The engine's deterministic fix-steps prompt (`renderRemediation`, from
 * templates, no model) for every finding of a counted check that fell short.
 * Evidence is quoted as data: its URL, when it was read, and how the read
 * ended. Null when nothing fell short.
 */
export function fixPrompt(input: {
  readonly result: ReadinessResult;
  readonly targets: readonly Surface[];
  readonly shortChecks: ReadonlySet<string>;
}): string | null {
  const { result } = input;
  const reportId = stableUuid(
    `${input.targets.map((target) => target.url).join(' ')}#${String(result.method)}`,
  );
  const observations = new Map(
    result.resources.observations.map((each) => [each.evidenceId, each]),
  );
  const resources = new Map(
    result.resources.resources.map((each) => [each.id, each.url]),
  );
  const findings: RemediationInput['findings'][number][] = [];
  for (const check of result.checks) {
    if (!input.shortChecks.has(check.id)) continue;
    for (const position of check.findings) {
      const finding = result.findings[position];
      if (finding === undefined || finding.outcome === 'pass') continue;
      const evidence: RemediationEvidence[] = finding.evidenceIds.map(
        (evidenceId) => {
          const seen = observations.get(evidenceId);
          return seen?.sourceUrl === undefined || seen.sourceUrl === null
            ? { evidenceId, state: 'missing' }
            : {
                evidenceId,
                state: 'available',
                sourceUrl: seen.sourceUrl,
                capturedAt: seen.capturedAt,
                facts: [
                  { name: 'state', value: seen.state },
                  ...(seen.reasonCode === null
                    ? []
                    : [{ name: 'reason', value: seen.reasonCode }]),
                ],
                snippet: null,
                truncated: false,
              };
        },
      );
      findings.push({
        findingId: `${reportId}:${String(position)}`,
        finding,
        resourceUrl: resources.get(finding.resourceId) ?? null,
        evidence,
      });
    }
  }
  if (findings.length === 0) return null;
  return renderRemediation({
    reportId,
    templateVersion: 'readiness-remediation-v1',
    findings,
    targets: input.targets,
  }).prompt;
}
