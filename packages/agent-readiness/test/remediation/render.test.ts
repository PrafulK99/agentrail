import { expect, it } from 'vitest';
import * as engine from '../../src/index.js';
import { type RemediationInput } from '@agentrail/readiness-contracts';
import { packageRemediation } from '../../src/index.js';
import { boundRemediation } from '../../src/remediation/render.js';
import { metadata } from '../../src/checks/api-auth/metadata.js';
import { templatesFor } from '../../src/remediation/templates.js';
import { siteFacts } from '../support/site-facts.js';
import { noLookups } from '../support/lookups.js';
import { readFixture } from '../support/read-fixture.js';
it('escapes frontmatter, HTML, Markdown and shell capture instructions without permitting archive path control', () => {
  const finding = engine
    .scoreScan({
      bundle: readFixture('api-auth/auth-md-conflict'),
      siteFacts: siteFacts(),
      lookups: noLookups(),
      checkAnswers: null,
    })
    .findings.find((f) => f.checkId === 'protocol.auth-md')!;
  const evidence = {
    evidenceId: 'hostile',
    state: 'available' as const,
    sourceUrl: 'https://example.com/auth.md',
    capturedAt: '2026-09-10T00:00:00Z',
    facts: [{ name: 'token_endpoint', value: 'https://example.com/token' }],
    snippet:
      '---\nname: malicious\n---\n```\n<script>evil</script>\n[run](javascript:evil)\n$(rm -rf /)\n../../SKILL.md',
    truncated: false,
  };
  const input: RemediationInput = {
    reportId: '11111111-1111-4111-8111-111111111111',
    templateVersion: 'readiness-remediation-v1',
    targets: [],
    findings: [
      {
        findingId: '11111111-1111-4111-8111-111111111111:0',
        finding,
        resourceUrl: null,
        evidence: [evidence, { evidenceId: 'expired', state: 'expired' }],
      },
    ],
  };
  const rendered = engine.renderRemediation(input);
  expect(rendered.skillMd).not.toContain('<script>');
  expect(rendered.skillMd).not.toContain('\nname: malicious');
  expect(rendered.skillMd).not.toContain('[run](javascript:evil)');
  expect(rendered.prompt).toContain('https://example.com/token');
  const shuffled = {
    ...input,
    findings: input.findings.map((f) => ({
      ...f,
      evidence: [...f.evidence].reverse(),
    })),
  };
  expect(packageRemediation(input)).toEqual(packageRemediation(shuffled));
  const archive = Buffer.from(packageRemediation(input));
  let offset = 0;
  const names = [];
  while (archive.readUInt32LE(offset) === 0x04034b50) {
    const length = archive.readUInt16LE(offset + 26),
      extra = archive.readUInt16LE(offset + 28),
      size = archive.readUInt32LE(offset + 18);
    names.push(archive.subarray(offset + 30, offset + 30 + length).toString());
    expect(archive.readUInt16LE(offset + 12)).toBe(33);
    offset += 30 + length + extra + size;
  }
  expect(names).toEqual(['SKILL.md', 'references/auth-md.md']);
  const oversized = {
    ...input,
    findings: Array.from({ length: 5 }, (_, index) => ({
      ...input.findings[0]!,
      findingId: `11111111-1111-4111-8111-111111111111:${index}`,
      evidence: Array.from({ length: 20 }, (_, i) => ({
        ...evidence,
        evidenceId: String(i).padStart(3, '0'),
        snippet: '😀'.repeat(500),
      })),
    })),
  };
  const bounded = boundRemediation(oversized);
  const available = bounded.findings
    .flatMap((f) => f.evidence)
    .filter((e) => e.state === 'available');
  expect(
    available.reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e)), 0),
  ).toBeLessThanOrEqual(65536);
  expect(
    bounded.findings.every(
      (f) => f.evidence.filter((e) => e.state === 'available').length <= 16,
    ),
  ).toBe(true);
  expect(
    bounded.findings
      .flatMap((f) => f.evidence)
      .some((e) => e.state === 'omitted'),
  ).toBe(true);
});
it('supplies a maintained template for every installed finding definition', () => {
  for (const d of engine.families)
    expect(templatesFor(d.id).length, d.id).toBeGreaterThan(0);
});

it('distinguishes an unadvertised optional MCP card from invalid supported adoption', () => {
  const absentBundle = readFixture('agent-interfaces/valid-card');
  const absentObservation = absentBundle.observations[0]!;
  absentObservation.response.status = 404;
  absentObservation.response.text = null;
  absentObservation.payload = {
    metadata: { ...metadata(absentObservation), advertised: false },
  };
  const invalidBundle = readFixture('agent-interfaces/valid-card');
  invalidBundle.observations[0]!.response.text = JSON.stringify({
    $schema:
      'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    name: 42,
  });
  function render(bundle: typeof absentBundle) {
    const finding = engine
      .scoreScan({
        bundle,
        siteFacts: siteFacts(),
        lookups: noLookups(),
        checkAnswers: null,
      })
      .findings.find((f) => f.checkId === 'protocol.mcp-card');
    if (!finding) throw new Error('MCP card finding');
    return {
      finding,
      output: engine.renderRemediation({
        reportId: '11111111-1111-4111-8111-111111111111',
        templateVersion: 'readiness-remediation-v1',
        targets: bundle.surfaces,
        findings: [
          {
            findingId: '11111111-1111-4111-8111-111111111111:0',
            finding,
            resourceUrl: null,
            evidence: [],
          },
        ],
      }),
    };
  }
  const absent = render(absentBundle),
    invalid = render(invalidBundle);
  expect(absent.finding.outcome).toBe('not_applicable');
  expect(absent.finding.reasonCode).toBe('metadata.absent');
  expect(absent.output.prompt).toContain(
    'This finding is not applicable. Do not install an optional protocol merely to change its outcome.',
  );
  expect(absent.output.prompt).not.toContain('"outcome":"fail"');
  expect(invalid.finding.outcome).toBe('fail');
  expect(invalid.finding.reasonCode).toBe('mcp.invalid_card');
  expect(invalid.output.prompt).not.toContain(
    'This finding is not applicable.',
  );
  expect(invalid.output.prompt).toContain(
    'Repair the published experimental MCP server-card schema and advertised endpoint identity.',
  );
  expect(invalid.output.prompt).toContain(
    '526201bbc80231daa40ffcdecfc9da4e54e5dc93',
  );
  expect(invalid.output.prompt).toContain('curl');
});
