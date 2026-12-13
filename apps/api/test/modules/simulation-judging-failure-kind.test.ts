import { readBrandVaultSnapshot } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { isNonProductNoiseRequest } from '../../src/modules/simulation-judging/fault-classification.js';
import {
  experienceFactsOf,
  failureKindOf,
  firstErrorLine,
  recordFactsOf,
} from '../../src/modules/simulation-judging/run-facts.js';
import type { RecordStep } from '../../src/modules/simulation-judging/workflow-evaluation.js';

/**
 * The failure kind is a code table on the step the product refused, first
 * row that matches (judging LLD, section 5.5; HLD, section 5.6). Labelled
 * examples on Mailer; the error lines are as each tool words them.
 */
const request = (status: number, path = '/emails'): RecordStep => ({
  kind: 'request',
  seq: 19,
  method: 'POST',
  host: 'api.mailer.test',
  path,
  status,
  output: null,
  url: `https://api.mailer.test${path}`,
  receivedBytes: 0,
  browser: null,
});

describe('the failure-kind table', () => {
  // Fails if someone calls a docs page's 404 a product API error, calls a 403
  // missing credentials (a product turning agents away must reach
  // Recommendations as a product refusal), calls a 401 anything but missing
  // credentials, produces a version conflict with no pattern match, or calls
  // a failed registry install a product API error.
  it.each([
    [
      'a docs page answering 404',
      request(404, '/docs/send-with-nextjs'),
      'docs',
      null,
      'product_docs_problem',
    ],
    [
      'a docs page answering 401',
      request(401, '/docs/api-keys'),
      'docs',
      null,
      'product_docs_problem',
    ],
    [
      'POST /emails answering 401',
      request(401),
      'api',
      null,
      'missing_credentials',
    ],
    [
      'app.buildrunner.test answering a bot challenge with 403',
      request(403, '/'),
      'web_app',
      '<title>Just a moment...</title>',
      'product_api_error',
    ],
    [
      'POST /emails answering 422',
      request(422),
      'api_via_sdk',
      '{"statusCode":422,"name":"validation_error","message":"The `from` field is invalid."}',
      'product_api_error',
    ],
    [
      'a product CLI command whose error line matches the version-conflict pattern',
      {
        kind: 'command',
        seq: 11,
        binary: 'mailer',
        args: ['emails', 'send'],
        output: null,
        succeeded: false,
      } satisfies RecordStep,
      'cli',
      'npm error code ERESOLVE',
      'version_conflict',
    ],
    [
      'a CLI error line that names no conflict',
      {
        kind: 'command',
        seq: 11,
        binary: 'mailer',
        args: ['emails', 'send'],
        output: null,
        succeeded: false,
      } satisfies RecordStep,
      'cli',
      'Error: missing required option --to',
      'product_api_error',
    ],
    [
      'a failed install of the SDK from npm',
      {
        kind: 'package_install',
        seq: 11,
        registry: 'npm',
        package: 'mailer',
        succeeded: false,
      } satisfies RecordStep,
      'sdk',
      null,
      'package_install_failure',
    ],
  ] as const)('%s is %s', (_case, step, surface, line, kind) => {
    expect(failureKindOf(step, surface, line)).toBe(kind);
  });
});

// Fails if docs-platform telemetry (e.g. Mintlify /_mintlify/api/v1/e) or GET
// browser subresources are recorded as product_error entries.
describe('background telemetry and subresource noise filtering', () => {
  it('excludes Mintlify telemetry beacons and GET subresources from recordFactsOf errors', () => {
    const snapshot = readBrandVaultSnapshot({
      schemaVersion: 2,
      workspaceId: '01945c00-0000-7000-8000-000000000001',
      versionId: '01945c00-0000-7000-8000-000000000002',
      company: {
        key: 'lumora.test',
        facts: {
          name: [
            {
              id: '01945c00-0000-7000-8000-000000000003',
              status: 'accepted',
              value: { text: 'Lumora' },
            },
          ],
          host: [
            {
              id: '01945c00-0000-7000-8000-000000000004',
              status: 'accepted',
              value: { host: 'lumora.test' },
            },
          ],
        },
        surfaces: [
          {
            key: 'lumora-docs',
            kind: 'docs',
            facts: {
              host: [
                {
                  id: '01945c00-0000-7000-8000-000000000005',
                  status: 'accepted',
                  value: { host: 'lumora.test', path: '/docs' },
                },
              ],
            },
          },
          {
            key: 'lumora-api',
            kind: 'api',
            facts: {
              host: [
                {
                  id: '01945c00-0000-7000-8000-000000000006',
                  status: 'accepted',
                  value: { host: 'lumora.test', path: '/v1' },
                },
              ],
            },
          },
        ],
        capabilities: [],
        plans: [],
        access_paths: [],
        markers: [],
        claims: [],
        situations: [],
      },
      products: [],
      competitors: [],
    });
    const unknownDocsBeacon: Extract<RecordStep, { kind: 'request' }> = {
      kind: 'request',
      seq: 8,
      method: 'POST',
      host: 'lumora.test',
      path: '/docs/any-analytics-endpoint',
      status: 404,
      contentType: 'text/html; charset=utf-8',
      output: '<!DOCTYPE html><title>Not Found</title>',
      url: 'https://lumora.test/docs/any-analytics-endpoint',
      receivedBytes: 512,
      browser: 'subresource',
    };
    const subresourceAsset: Extract<RecordStep, { kind: 'request' }> = {
      kind: 'request',
      seq: 9,
      method: 'GET',
      host: 'lumora.test',
      path: '/assets/missing.woff2',
      status: 404,
      output: null,
      url: 'https://lumora.test/assets/missing.woff2',
      receivedBytes: 0,
      browser: 'subresource',
    };
    const realApiError: Extract<RecordStep, { kind: 'request' }> = {
      kind: 'request',
      seq: 10,
      method: 'POST',
      host: 'lumora.test',
      path: '/v1/tools/search',
      status: 500,
      contentType: 'application/json',
      output: '{"error":"internal_error"}',
      url: 'https://lumora.test/v1/tools/search',
      receivedBytes: 26,
      browser: null,
    };

    expect(isNonProductNoiseRequest(unknownDocsBeacon, 'docs')).toBe(true);
    expect(isNonProductNoiseRequest(subresourceAsset, 'website')).toBe(true);
    expect(isNonProductNoiseRequest(realApiError, 'api')).toBe(false);

    const facts = recordFactsOf({
      record: {
        steps: [unknownDocsBeacon, subresourceAsset, realApiError],
        personActions: [],
        networkRead: true,
        networkComplete: true,
        undecryptedHosts: new Set<string>(),
        stateRead: null,
        files: null,
        filesBefore: null,
        runStartedAt: new Date('2026-11-27T00:00:00Z'),
        neededPerson: false,
        pagesShown: [],
        webFetches: [],
      },
      snapshot,
      content: null,
      rows: [],
      finalAnswerSeq: null,
      evaluation: null,
    });
    expect(facts.errors).toHaveLength(1);
    expect(facts.errors[0]?.requestSummary).toContain('/v1/tools/search');

    // Fails if someone removes isNonProductNoiseRequest from classifiedFailure:
    // docs/website subresource beacons and GET subresources would emit
    // failedSteps, firstErrors, and stuck in experienceFactsOf.
    const experience = experienceFactsOf(
      {
        steps: [unknownDocsBeacon, subresourceAsset, realApiError],
        personActions: [],
        networkRead: true,
        networkComplete: true,
        undecryptedHosts: new Set<string>(),
        stateRead: null,
        files: null,
        filesBefore: null,
        runStartedAt: new Date('2026-11-27T00:00:00Z'),
        neededPerson: false,
        pagesShown: [],
        webFetches: [],
      },
      { steps: [], signals: [], outcome: 'not_reached' },
      snapshot,
      [],
    );
    expect(experience.failedSteps.map((s) => s.place)).toEqual([
      'POST lumora.test/v1/tools/search',
    ]);
    expect(experience.firstErrors.map((e) => e.seq)).toEqual([10]);
    expect(experience.stuck.map((s) => s.seq)).toEqual([10]);
  });

  // Fails if someone returns HTML responses from firstErrorLine instead of
  // dropping them via Content-Type or HTML document detection.
  it('returns null from firstErrorLine for text/html responses', () => {
    expect(firstErrorLine('Not Found', 'text/html; charset=utf-8')).toBeNull();
    expect(
      firstErrorLine(
        '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Lumora</title></head></html>',
      ),
    ).toBeNull();
    expect(
      firstErrorLine('{"error":"missing scope"}', 'application/json'),
    ).toBe('{"error":"missing scope"}');
  });
});
