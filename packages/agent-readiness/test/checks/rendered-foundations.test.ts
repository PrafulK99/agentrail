import { expect, it } from 'vitest';
import { evaluateFamily } from '../support/families.js';
import { readFixture } from '../support/read-fixture.js';
import { agentReadinessBrowserPayloadSchema } from '@agentrail/readiness-contracts';
function captured() {
  const bundle = readFixture('foundations/js-only');
  const source = bundle.observations.find(
    (o) => o.requestedUrl === bundle.surfaces[0]!.url,
  )!;
  source.response.text = '<html><body></body></html>';
  const browser = {
    ...source,
    id: 'browser',
    kind: 'browser' as const,
    resourceId: 'rendered-capture',
    payload: agentReadinessBrowserPayloadSchema.parse({
      schemaVersion: 2,
      profile: 'agentrail-cft-153.0.8010.36-linux64-v1',
      browserVersion: '153.0.8010.36',
      representationProfile: 'agentrail-browser-direct-v1',
      restrictions: ['frames', 'non-get'],
      webmcp: {
        state: 'unsupported',
        api: null,
        revision: null,
        reasonCode: 'browser.webmcp_unsupported',
      },
      tools: [],
      variants: ['no-javascript', 'rendered'].map((mode) => ({
        mode,
        documentUrl: source.finalUrl,
        baseUrl: source.finalUrl,
        status: 200,
        bodySha256: 'a'.repeat(64),
        policySha256: 'b'.repeat(64),
        structure: {
          text: mode === 'rendered' ? 'Rendered text' : '',
          headings: mode === 'rendered' ? ['Title'] : [],
          landmarks: mode === 'rendered' ? 1 : 0,
          controls: [],
          complete: true,
        },
        declarations: [],
        reasonCodes: [],
      })),
      requests: [],
      reasonCodes: [],
    }),
  };
  bundle.observations = [...bundle.observations, browser];
  return { bundle, source, browser };
}
it('uses complete rendered alternatives for a JS shell without WebMCP credit', () => {
  const { bundle } = captured();
  expect(evaluateFamily('markdown', bundle)).toContainEqual(
    expect.objectContaining({
      checkId: 'foundation.readability',
      outcome: 'pass',
    }),
  );
  expect(
    evaluateFamily('markdown', bundle).find(
      (f) => f.checkId === 'foundation.readability',
    )?.evidenceIds,
  ).toContain('browser');
});
it('a complete pass survives an unavailable alternate; otherwise uncertainty is preserved', () => {
  const { bundle, browser } = captured();
  browser.payload.variants[0]!.structure.complete = false;
  expect(evaluateFamily('markdown', bundle)).toContainEqual(
    expect.objectContaining({
      checkId: 'foundation.readability',
      outcome: 'pass',
    }),
  );
  browser.payload.variants[1]!.structure.complete = false;
  expect(evaluateFamily('markdown', bundle)).toContainEqual(
    expect.objectContaining({
      checkId: 'foundation.readability',
      outcome: 'unverified',
    }),
  );
});
it('raw no-controls exclusion cannot hide unnamed rendered controls', () => {
  const { bundle, browser } = captured();
  browser.payload.variants[1]!.structure.controls = [''];
  const structure = evaluateFamily('document-structure', bundle)[0]!;
  expect(structure.assertions).toContainEqual(
    expect.objectContaining({ id: 'control-names', outcome: 'fail' }),
  );
  browser.payload.variants[1]!.structure.complete = false;
  expect(
    evaluateFamily('document-structure', bundle)[0]!.assertions,
  ).toContainEqual(
    expect.objectContaining({ id: 'control-names', outcome: 'unverified' }),
  );
});
it.each([
  'http.browser_media_unsupported',
  'http.browser_credential_state_omitted',
  'http.browser_response_semantics_omitted',
  'browser.requests_pending',
  'browser.preflight_unsupported',
])('retains observed presence when runtime coverage reports %s', (reason) => {
  const { bundle, browser } = captured();
  browser.state = 'truncated';
  browser.reasonCode = 'browser.coverage_incomplete';
  browser.payload.reasonCodes = ['browser.coverage_incomplete'];
  const rendered = browser.payload.variants[1]!;
  rendered.reasonCodes = [reason];
  rendered.structure.controls = ['Find'];
  expect(evaluateFamily('markdown', bundle)).toContainEqual(
    expect.objectContaining({
      checkId: 'foundation.readability',
      outcome: 'pass',
    }),
  );
  expect(
    evaluateFamily('document-structure', bundle)[0]!.assertions.map((a) => [
      a.id,
      a.outcome,
    ]),
  ).toEqual(
    expect.arrayContaining([
      ['headings', 'pass'],
      ['landmarks', 'pass'],
      ['control-names', 'unverified'],
    ]),
  );
  rendered.structure.text = '';
  rendered.structure.headings = [];
  rendered.structure.landmarks = 0;
  rendered.structure.controls = [];
  expect(evaluateFamily('markdown', bundle)).toContainEqual(
    expect.objectContaining({
      checkId: 'foundation.readability',
      outcome: 'unverified',
    }),
  );
  expect(
    evaluateFamily('document-structure', bundle)[0]!.assertions.every(
      (a) => a.outcome === 'unverified',
    ),
  ).toBe(true);
});
it('retains an independently complete variant when a later capture is incomplete', () => {
  const { bundle, browser } = captured();
  browser.state = 'truncated';
  browser.reasonCode = 'collection.deadline_exhausted';
  browser.payload.reasonCodes = ['collection.deadline_exhausted'];
  browser.payload.variants = [browser.payload.variants[0]!];
  browser.payload.variants[0]!.structure.text = 'Static text';
  browser.payload.variants[0]!.structure.controls = ['Find'];
  expect(evaluateFamily('markdown', bundle)).toContainEqual(
    expect.objectContaining({
      checkId: 'foundation.readability',
      outcome: 'pass',
    }),
  );
  expect(
    evaluateFamily('document-structure', bundle)[0]!.assertions,
  ).toContainEqual(
    expect.objectContaining({ id: 'control-names', outcome: 'pass' }),
  );
});
it.each(['document', 'status', 'version', 'blocked', 'missing', 'unsupported'])(
  'does not reward unsupported or mismatched browser %s facts',
  (scenario) => {
    const { bundle, browser } = captured();
    if (scenario === 'document')
      browser.payload.variants[1]!.documentUrl = 'https://other.example/';
    if (scenario === 'status') browser.payload.variants[1]!.status = 403;
    if (
      scenario === 'blocked' ||
      scenario === 'missing' ||
      scenario === 'unsupported'
    )
      browser.state = scenario;
    if (scenario === 'version')
      browser.payload = {
        ...browser.payload,
        schemaVersion: 99,
      } as unknown as typeof browser.payload;
    expect(evaluateFamily('markdown', bundle)).toContainEqual(
      expect.objectContaining({
        checkId: 'foundation.readability',
        outcome: 'unverified',
      }),
    );
  },
);

it.each(['https://example.com', 'https://EXAMPLE.com:443'])(
  'matches rendered evidence to the frozen URL %s',
  (url) => {
    const { bundle } = captured();
    bundle.surfaces = [{ ...bundle.surfaces[0]!, url }];
    expect(evaluateFamily('markdown', bundle)).toContainEqual(
      expect.objectContaining({
        checkId: 'foundation.readability',
        resourceId: url,
        outcome: 'pass',
      }),
    );
    expect(
      evaluateFamily('markdown', bundle).find(
        (finding) => finding.checkId === 'foundation.readability',
      )?.evidenceIds,
    ).toContain('browser');
    expect(bundle.surfaces[0]?.url).toBe(url);
  },
);
