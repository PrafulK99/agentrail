import {
  clipUtf8,
  document,
  metadata,
  object,
  parseAuthMd,
  publicLinkUrl,
} from '@agentrail/agent-readiness';
import {
  remediationInputSchema,
  type AgentReadinessFinding,
  type AgentReadinessSurface,
  type Observation,
  type RemediationEvidence,
  type RemediationInput,
} from '@agentrail/contracts';

/**
 * The fix prompt's input, built from findings already scored and the evidence
 * they rest on: producing it never fetches the site or runs a check. Every captured value is quoted as data by the renderer.
 *
 * The sizes are the renderer's and the contract's: a snippet of 2 KB, at most
 * 16 pieces of evidence per finding, 64 KB of evidence in all.
 */

/** Evidence read per finding; the rest is listed as omitted. */
const EVIDENCE_PER_FINDING = 16;
const SNIPPET_BYTES = 2_048;

export interface SelectedFinding {
  readonly findingId: string;
  readonly finding: AgentReadinessFinding;
  readonly resourceUrl: string | null;
}

/** Every evidence id a finding rests on, in a stable order. */
export function evidenceIdsOf(finding: AgentReadinessFinding): string[] {
  return [
    ...new Set([
      ...finding.evidenceIds,
      ...finding.assertions.flatMap((assertion) => assertion.evidenceIds),
    ]),
  ].sort();
}

/** The ids whose observations are read: the first 16 of each finding. */
export function evidenceToRead(
  findings: readonly SelectedFinding[],
): Set<string> {
  return new Set(
    findings.flatMap((selected) =>
      evidenceIdsOf(selected.finding).slice(0, EVIDENCE_PER_FINDING),
    ),
  );
}

export function remediationInput(input: {
  readonly scanId: string;
  readonly targets: readonly AgentReadinessSurface[];
  readonly findings: readonly SelectedFinding[];
  readonly observations: ReadonlyMap<string, Observation>;
}): RemediationInput {
  return remediationInputSchema.parse({
    reportId: input.scanId,
    templateVersion: 'readiness-remediation-v1',
    targets: input.targets,
    findings: input.findings.map((selected) => ({
      ...selected,
      evidence: evidenceIdsOf(selected.finding).map(
        (evidenceId, index): RemediationEvidence => {
          if (index >= EVIDENCE_PER_FINDING)
            return { evidenceId, state: 'omitted' };
          const observation = input.observations.get(evidenceId);
          if (!observation) return { evidenceId, state: 'missing' };
          const sourceUrl = publicLinkUrl(observation.finalUrl);
          if (!sourceUrl) return { evidenceId, state: 'redacted' };
          const text = observation.response.text;
          return {
            evidenceId,
            state: 'available',
            sourceUrl,
            capturedAt: observation.capturedAt,
            facts: facts(observation),
            snippet: text === null ? null : clipUtf8(text, SNIPPET_BYTES),
            truncated: text !== null && Buffer.byteLength(text) > SNIPPET_BYTES,
          };
        },
      ),
    })),
  });
}

/**
 * The fields of a metadata document a fix most often needs: the endpoints of
 * a sign-in server or a protected resource, or the name and version of an API
 * description; the examples of an auth.md.
 */
function facts(
  observation: Observation,
): Array<{ name: string; value: string }> {
  const operation = metadata(observation)?.operation;
  if (operation === 'auth.instructions')
    return parseAuthMd(observation.response.text ?? '').examples.map(
      (example) => ({
        name: example.field,
        value: clipUtf8(example.value, SNIPPET_BYTES),
      }),
    );
  const parsed = document(observation, true);
  if (parsed.reason !== null || !object(parsed.value)) return [];
  const value = parsed.value;
  const fields =
    operation === 'oauth.authorization-server' ||
    operation === 'oauth.protected-resource'
      ? [
          'issuer',
          'resource',
          'token_endpoint',
          'authorization_endpoint',
          'registration_endpoint',
          'revocation_endpoint',
          'authorization_servers',
          'grant_types_supported',
        ]
      : ['openapi', 'swagger', 'name', 'version', 'protocolVersion'];
  return fields.flatMap((name) => {
    const field = value[name];
    if (typeof field === 'string')
      return [{ name, value: clipUtf8(field, SNIPPET_BYTES) }];
    if (Array.isArray(field))
      return field
        .filter((item): item is string => typeof item === 'string')
        .map((item) => ({ name, value: clipUtf8(item, SNIPPET_BYTES) }));
    return [];
  });
}
