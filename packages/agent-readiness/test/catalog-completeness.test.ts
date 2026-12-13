import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { families as familyChecks } from '../src/index.js';
import { evaluateFamily } from './support/families.js';
import { readFixture } from './support/read-fixture.js';
const families = [
  'robots',
  'sitemap',
  'links',
  'dns-aid',
  'markdown',
  'ai-bot-rules',
  'content-signals',
  'web-bot-auth',
  'api-catalog',
  'oauth-server',
  'oauth-resource',
  'auth-md',
  'mcp-card',
  'a2a',
  'agent-skills',
  'webmcp',
  'ard',
  'x402',
  'mpp',
  'ucp',
  'acp',
  'openapi',
  'graphql',
  'llms',
  'structured-data',
  'http',
  'document-structure',
  'mcp-runtime',
];
interface Scenario {
  fixture: string;
  checkId: string;
  outcome: string;
  state?: 'blocked' | 'unsupported' | 'missing';
  text?: string;
  headers?: { name: string; value: string }[];
  payload?: unknown;
  assertion?: { id: string; outcome: string };
  rationale?: string;
}
const manifest = JSON.parse(
  readFileSync(new URL('./fixtures/manifest.json', import.meta.url), 'utf8'),
) as Record<string, { cases: string[]; scenarios: Record<string, Scenario> }>;
it.each(families)(
  'release catalog contains an executable versioned %s evaluator with enforced evidence cases',
  (family) => {
    const definitions = familyChecks.filter((d) => d.family === family);
    expect(definitions.length).toBeGreaterThan(0);
    expect(
      definitions.every((d) => !!d.version && d.supportedVersions.length > 0),
    ).toBe(true);
    expect(manifest[family]?.cases).toEqual(
      expect.arrayContaining([
        'valid',
        'invalid',
        'missing',
        'blocked',
        'unsupported',
      ]),
    );
    for (const name of manifest[family]!.cases) {
      const scenario = manifest[family]!.scenarios[name]!;
      expect(scenario, family + ':' + name).toBeDefined();
      const bundle = readFixture(scenario.fixture);
      bundle.observations = bundle.observations.map((o) => ({
        ...o,
        ...(scenario.state
          ? {
              state: scenario.state,
              // The collector names every refusal and every gap.
              reasonCode:
                scenario.state === 'unsupported'
                  ? 'collection.unsupported_profile'
                  : scenario.state === 'blocked'
                    ? 'destination.blocked'
                    : null,
            }
          : {}),
        ...(scenario.payload !== undefined
          ? { payload: scenario.payload }
          : {}),
        response: {
          ...o.response,
          ...(scenario.state === 'missing' ? { status: 404 } : {}),
          ...(scenario.text !== undefined ? { text: scenario.text } : {}),
          ...(scenario.headers ? { headers: scenario.headers } : {}),
        },
      })) as typeof bundle.observations;
      const findings = evaluateFamily(family, bundle);
      expect(findings, family + ':' + name).toContainEqual(
        expect.objectContaining({
          checkId: scenario.checkId,
          outcome: scenario.outcome,
        }),
      );
      if (scenario.assertion)
        expect(
          findings.find((f) => f.checkId === scenario.checkId)?.assertions,
        ).toContainEqual(expect.objectContaining(scenario.assertion));
    }
  },
);
