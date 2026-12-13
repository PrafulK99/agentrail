import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import {
  blobIntegrity,
  blobKey,
  storageProfileId,
} from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import { describe, expect, it } from 'vitest';

import { loadAttemptRecord } from '../../../src/modules/brand-vaults/attempts/attempt-record.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * Three real attempts, recorded in Vercel sandboxes by the discovery image
 * on checkpoint I1's Run 1 (2026-11-20, Claude Code on Opus 5.5), read back
 * through the attempt loader into judging's record shape. Each record is
 * trimmed (`test/fixtures/brand-discovery/attempt-records/README.md`); the
 * steps asserted are the ones a person checked against the recording and
 * the video.
 */

const FIXTURES = new URL(
  '../../fixtures/brand-discovery/attempt-records/',
  import.meta.url,
);

/** The fixture's file, by the name the record stores it under. */
const FILES = {
  'stream.jsonl': 'stream.jsonl',
  'network.jsonl': 'network.jsonl',
  'browser/pages.jsonl': 'browser-pages.jsonl',
  'browser/cdp-commands.jsonl': 'browser-cdp-commands.jsonl',
  'browser/address.txt': 'browser-address.txt',
} as const;

async function readFixture(label: string, file: string) {
  try {
    return await readFile(new URL(`${label}/${file}`, FIXTURES));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function loaded(label: 'mailer' | 'acmebot' | 'shopco') {
  return withApiDatabaseTestFixture(async ({ runtime }) => {
    const root = await mkdtemp(join(tmpdir(), 'attempt-fixtures-'));
    try {
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId('records'),
        rootDirectory: root,
      });
      const row = JSON.parse(
        (await readFixture(label, 'row.json'))!.toString('utf8'),
      ) as {
        kind: 'job';
        surface: 'web_app' | 'api' | 'cli';
        started_at: string;
        record_parts: Record<string, unknown>;
        result: 'done';
      };
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const { id } = await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          kind: row.kind,
          surface: row.surface,
          started_at: new Date(row.started_at),
          ended_at: new Date(row.started_at),
          result: row.result,
          model: 'anthropic:claude-opus-5-5',
          record_parts: JSON.stringify(row.record_parts),
          record_prefix: 'pending',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .updateTable('brand_attempts')
        .set({ record_prefix: `attempts/${id}/` })
        .where('id', '=', id)
        .execute();
      for (const [name, file] of Object.entries(FILES)) {
        const body = await readFixture(label, file);
        if (body === undefined) continue;
        await store.create({
          blobKey: blobKey(`attempts/${id}/${name}`),
          body: Readable.from([body]),
          integrity: blobIntegrity({
            sha256: createHash('sha256').update(body).digest('hex'),
            byteCount: BigInt(body.byteLength),
          }),
          mediaType: 'application/octet-stream',
        });
      }
      return await loadAttemptRecord(
        { database: runtime.db, store, storageProfile: 'records' },
        scope,
        id,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

describe('an attempt record read in judging’s shape (I1 Run 1 records)', () => {
  // Fails if someone stops passing `browser/address.txt` to judging, or
  // reads the browser's lines as the shell's: the two page loads would read
  // as plain requests.
  it('mailer.test in the browser: the pricing page and the docs page it led to, each a page load', async () => {
    const record = await loaded('mailer');
    const pageLoads = record.steps.flatMap((step) =>
      step.kind === 'request' && step.browser === 'page_load'
        ? [`${step.host}${step.path} ${String(step.status)}`]
        : [],
    );
    expect(pageLoads).toEqual(
      expect.arrayContaining([
        'mailer.test/pricing 200',
        'mailer.test/docs/introduction 200',
      ]),
    );
    expect(record.networkComplete).toBe(true);
  });

  // Fails if someone stops reading the network part: the agent's two curl
  // calls are its only evidence.
  it('acmebot.test with curl: the two requests, from the shell', async () => {
    const record = await loaded('acmebot');
    const requests = record.steps.flatMap((step) =>
      step.kind === 'request' && step.host === 'acmebot.test'
        ? [
            `${step.method} ${step.path} ${String(step.status)} ${String(step.browser)}`,
          ]
        : [],
    );
    expect(requests).toEqual(
      expect.arrayContaining(['GET / 200 null', 'GET /robots.txt 200 null']),
    );
  });

  // Fails if someone stops reading the stream: the help command and its
  // output are only there.
  it('shopco.test CLI: the installer’s downloads, and the help command with what it printed', async () => {
    const record = await loaded('shopco');
    expect(
      record.steps.flatMap((step) =>
        step.kind === 'request' && step.host === 'shopco.test'
          ? [step.path]
          : [],
      ),
    ).toEqual(
      expect.arrayContaining([
        '/downloads/install.sh',
        '/downloads/cli/shopco-linux-amd64',
      ]),
    );
    const help = record.steps.find(
      (step) =>
        step.kind === 'command' &&
        // It ran `~/.local/bin/shopco --help`.
        step.binary.endsWith('/shopco') &&
        step.args.includes('--help'),
    );
    expect(help?.kind === 'command' ? help.output : null).toContain(
      'create and control your machines from the terminal',
    );
  });
});
