import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blobKey, storageProfileId } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type {
  AgentReadinessAssignment,
  AgentReadinessCaptureReport,
  AgentReadinessReport,
} from '@agentrail/contracts';
import { hostedUrlPolicy, type Network } from '@agentrail/readiness-probe';

import { createLocalReadinessWorker } from '../../src/adapters/local-readiness/worker.js';
import type { ReadinessExecutionService } from '../../src/modules/agent-readiness/execution-service.js';

function syntheticNetwork(
  responses: Record<
    string,
    { status: number; body: string; contentType?: string }
  >,
): Network {
  return {
    fetch: (input) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const entry = responses[url] ?? { status: 404, body: 'not found' };
      return Promise.resolve(
        new Response(entry.body, {
          status: entry.status,
          headers: {
            'content-type': entry.contentType ?? 'text/html; charset=utf-8',
          },
        }),
      );
    },
    lookup: () => Promise.resolve(['192.0.2.1']),
    dnsServer: { address: '192.0.2.53', port: 53 },
  };
}

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempStore() {
  const rootDirectory = await mkdtemp(join(tmpdir(), 'local-readiness-test-'));
  tempDirs.push(rootDirectory);
  return createBlobStore({
    backend: 'filesystem',
    profileId: storageProfileId('readiness'),
    rootDirectory,
  });
}

describe('createLocalReadinessWorker', () => {
  it('captures Brand Vault URLs, stores read documents by SHA-256, and reports results', async () => {
    const store = await makeTempStore();
    const html = '<html><body><h1>Example</h1></body></html>';
    const expectedSha = createHash('sha256').update(html, 'utf8').digest('hex');

    const queue: AgentReadinessAssignment[] = [
      {
        kind: 'capture',
        captureRequestId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a50',
        urls: [
          { url: 'https://example.com/', kind: 'homepage' },
          { url: 'https://example.com/missing', kind: 'llms_txt' },
          { url: 'https://example.com/private', kind: 'well_known' },
          { url: 'https://example.com/forbidden', kind: 'robots' },
        ],
        budgetSeconds: 60,
        evidencePrefix: 'brand/captures/',
      },
    ];
    const captureReports: AgentReadinessCaptureReport[] = [];
    const reportFailure = vi.fn();
    let resolveReported!: () => void;
    const reported = new Promise<void>((resolve) => {
      resolveReported = resolve;
    });

    const execution: ReadinessExecutionService = {
      claim: () => Promise.resolve(queue.splice(0, 1)),
      report: () => Promise.resolve({ kind: 'recorded' }),
      reportCapture: (input) => {
        captureReports.push(input);
        resolveReported();
        return Promise.resolve({ kind: 'recorded' });
      },
      stage: () => Promise.resolve({ kind: 'not_recorded' }),
    };

    const worker = createLocalReadinessWorker({
      execution,
      store: () => Promise.resolve(store),
      reportFailure,
      urlPolicy: { ...hostedUrlPolicy, admitsAddress: () => true },
      network: syntheticNetwork({
        'https://example.com/': { status: 200, body: html },
        'https://example.com/missing': { status: 404, body: 'missing' },
        'https://example.com/private': { status: 401, body: 'unauthorized' },
        'https://example.com/forbidden': { status: 403, body: 'forbidden' },
      }),
    });

    await worker.submit();
    await reported;
    await worker.close();

    expect(reportFailure).not.toHaveBeenCalled();
    expect(captureReports).toHaveLength(1);
    const report = captureReports[0];
    expect(report?.captureRequestId).toBe(
      '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a50',
    );
    expect(report?.failure).toBeUndefined();
    expect(report?.results).toEqual([
      {
        url: 'https://example.com/',
        finalUrl: 'https://example.com/',
        status: 'read',
        sha256: expectedSha,
      },
      {
        url: 'https://example.com/missing',
        finalUrl: 'https://example.com/missing',
        status: 'not_found',
      },
      {
        url: 'https://example.com/private',
        finalUrl: 'https://example.com/private',
        status: 'login_wall',
      },
      {
        url: 'https://example.com/forbidden',
        finalUrl: 'https://example.com/forbidden',
        status: 'blocked',
      },
    ]);

    const storedChunks: Uint8Array[] = [];
    for await (const chunk of await store.read({
      storageProfileId: store.profileId,
      blobKey: blobKey(`brand/captures/${expectedSha}`),
    })) {
      storedChunks.push(chunk);
    }
    expect(Buffer.concat(storedChunks).toString('utf8')).toBe(html);
  });

  it('bounds local in-process scans by maxScanEvidenceBytes and reports budget_ran_out', async () => {
    const store = await makeTempStore();
    const bigPage = `<html><body><nav><a href="/p1">p1</a><a href="/p2">p2</a><a href="/p3">p3</a></nav>${'x'.repeat(20_000)}</body></html>`;

    const queue: AgentReadinessAssignment[] = [
      {
        kind: 'scan',
        scanId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51',
        surfaces: [
          { id: 'website', kind: 'website', url: 'https://example.com/' },
        ],
        budgetSeconds: 600,
        evidencePrefix: 'scans/test/',
      },
    ];
    const scanReports: AgentReadinessReport[] = [];
    const reportFailure = vi.fn();
    let resolveReported!: () => void;
    const reported = new Promise<void>((resolve) => {
      resolveReported = resolve;
    });

    const execution: ReadinessExecutionService = {
      claim: () => Promise.resolve(queue.splice(0, 1)),
      report: (input) => {
        scanReports.push(input);
        resolveReported();
        return Promise.resolve({ kind: 'recorded' });
      },
      reportCapture: () => Promise.resolve({ kind: 'recorded' }),
      stage: () => Promise.resolve({ kind: 'not_recorded' }),
    };

    const worker = createLocalReadinessWorker({
      execution,
      store: () => Promise.resolve(store),
      reportFailure,
      urlPolicy: { ...hostedUrlPolicy, admitsAddress: () => true },
      network: syntheticNetwork({
        'https://example.com/robots.txt': {
          status: 200,
          body: 'User-agent: *\nAllow: /\n',
          contentType: 'text/plain',
        },
        'https://example.com/': { status: 200, body: bigPage },
        'https://example.com/p1': { status: 200, body: bigPage },
        'https://example.com/p2': { status: 200, body: bigPage },
        'https://example.com/p3': { status: 200, body: bigPage },
      }),
      limits: {
        maxScanBudgetSeconds: 30,
        maxScanEvidenceBytes: 16_000,
      },
    });

    await worker.submit();
    await reported;
    await worker.close();

    expect(reportFailure).not.toHaveBeenCalled();
    expect(scanReports).toHaveLength(1);
    expect(scanReports[0]?.ending).toBe('finished');
    expect(scanReports[0]?.coverage).toBe('budget_ran_out');
  });
});
