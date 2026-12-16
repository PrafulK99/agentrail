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

/** The engine's closing sentence, which asks Agentrail Cloud for a new scan. */
const CLOUD_CLOSING =
  'After publication, inspect the public response and request a new readiness scan.';

/** A fix-steps prompt this CLI cannot finish: the engine's wording changed. */
export class FixPromptError extends Error {
  override readonly name = 'FixPromptError';
}

/**
 * The `agentrail check` command that scans the same targets the same way,
 * each URL in single quotes for a shell. Single quotes inside a URL path are
 * escaped as `'\''`; a backtick is written %60 so it cannot close a code span.
 */
export function rerunCommand(
  targets: readonly Surface[],
  emulateAgents: boolean,
): string {
  const quoted = (url: string) =>
    `'${url.replace(/`/g, '%60').replace(/'/g, "'\\''")}'`;
  const parts = ['npx agentrail-cli check'];
  for (const target of targets)
    switch (target.kind) {
      case 'website':
        parts.splice(1, 0, quoted(target.url));
        break;
      case 'docs':
        parts.push('--docs', quoted(target.url));
        break;
      case 'app':
        parts.push('--api', quoted(target.url));
        break;
    }
  if (emulateAgents) parts.push('--emulate-agents');
  return parts.join(' ');
}

/** The characters the engine's `quote` writes as `&#NN;`, by code. */
const QUOTE_ENTITY = /&#(33|35|38|42|60|62|91|92|93|95|96|124);/g;

/**
 * The engine's prompt as plain text, for every output this CLI writes: a
 * terminal, a fenced block in Markdown (where no entity is decoded), a pipe
 * and a JSON string. The engine writes each quoted datum (a `> ` line of
 * JSON) with `[`, `]`, `<`, `&` and other Markdown characters as HTML
 * entities, for pages that render Markdown; here they would show as
 * `&#91;`. Decoding in one pass restores exactly the JSON the engine quoted:
 * a literal `&#91;` in site data was written `&#38;#91;` and comes back as
 * `&#91;`. The line stays one JSON line, so data still cannot start a line
 * of its own; DEL and C1 controls (which JSON leaves as they are, and some
 * terminals obey) are written as JSON escapes.
 */
export function plainPrompt(prompt: string): string {
  return prompt
    .split('\n')
    .map((line) =>
      line.startsWith('> ')
        ? line
            .replace(QUOTE_ENTITY, (_, code: string) =>
              String.fromCharCode(Number(code)),
            )
            .replace(
              /[\u007f-\u009f]/g,
              (char) =>
                `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
            )
        : line,
    )
    .join('\n');
}

/**
 * The engine's deterministic fix-steps prompt (`renderRemediation`, from
 * templates, no model) for every finding of a counted check that fell short.
 * Evidence is quoted as data: its URL, when it was read, and how the read
 * ended. Plain text (`plainPrompt`), and it closes by asking the coding agent
 * to re-run this check rather than a Cloud scan. Null when nothing fell short.
 */
export function fixPrompt(input: {
  readonly result: ReadinessResult;
  readonly targets: readonly Surface[];
  readonly emulateAgents: boolean;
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
  const { prompt } = renderRemediation({
    reportId,
    templateVersion: 'readiness-remediation-v1',
    findings,
    targets: input.targets,
  });
  const trimmed = prompt.trimEnd();
  const lastLineStart = trimmed.lastIndexOf('\n') + 1;
  const lastLine = trimmed.slice(lastLineStart);
  if (!lastLine.startsWith(CLOUD_CLOSING))
    throw new FixPromptError(
      'The fix-steps prompt no longer ends with the sentence agentrail check replaces',
    );
  const replacement = `After publication, inspect the public response and re-run \`${rerunCommand(input.targets, input.emulateAgents)}\` to verify the fixes.`;
  return plainPrompt(
    `${prompt.slice(0, lastLineStart)}${replacement}${prompt.slice(lastLineStart + CLOUD_CLOSING.length)}`,
  );
}
