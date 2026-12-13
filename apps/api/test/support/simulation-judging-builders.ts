import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import {
  blobIntegrity,
  blobKey,
  blobSha256,
  type BlobStore,
} from '@agentrail/blob-storage';
import type { DatabaseExecutor, SimulationRunEnding } from '@agentrail/db';

import type { OrganizationAccessContext } from '../../src/access/access-context-service.js';

import {
  insertQueuedRun,
  simulationRunBuilder,
  storedRecordParts,
  endedRunFingerprints,
} from './simulation-builders.js';

/**
 * Builders over the judging lab's captured records: an ended run, its one
 * attempt, and that attempt's stored files, taken from a captured record.
 * Every row written is named and returned.
 */

/** One file of a captured judging lab record. */
function capturedRecordPath(record: string, file: string): string {
  return fileURLToPath(
    new URL(
      `../fixtures/simulations/judging/${record}/${file}`,
      import.meta.url,
    ),
  );
}

export function capturedRecordFile(record: string, file: string): Buffer {
  return readFileSync(capturedRecordPath(record, file));
}

async function storeObject(store: BlobStore, key: string, body: Buffer) {
  await store.create({
    blobKey: blobKey(key),
    body: Readable.from([new Uint8Array(body)]),
    integrity: blobIntegrity({
      sha256: blobSha256(createHash('sha256').update(body).digest('hex')),
      byteCount: BigInt(body.byteLength),
    }),
    mediaType: 'application/x-ndjson',
  });
}

export interface EndedPromptRunInput {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly createdBy: string;
  /** The captured record the attempt stored, e.g. `p1-cursor`; its agent is its suffix. */
  readonly record: string;
  readonly store: BlobStore;
  readonly ending?: SimulationRunEnding;
  readonly endedAt?: Date;
  readonly agentModelId?: string;
}

/** An ended run, whose one attempt stored a captured record. */
export async function insertEndedPromptRun(
  executor: DatabaseExecutor,
  input: EndedPromptRunInput,
) {
  const agentName = input.record.replace(/^[a-z0-9]+-/, '');
  // One agent per name in the catalogue: a second run of the same agent reuses it.
  const existing = await executor
    .selectFrom('simulation_agents')
    .innerJoin(
      'simulation_agent_models',
      'simulation_agent_models.agent_id',
      'simulation_agents.id',
    )
    .select([
      'simulation_agents.id as agent_id',
      'simulation_agents.name',
      'simulation_agents.image_digest',
      'simulation_agent_models.id as model_id',
      'simulation_agent_models.provider',
      'simulation_agent_models.model',
    ])
    .where('simulation_agents.name', '=', agentName)
    .executeTakeFirst();
  const seeded =
    existing === undefined
      ? await insertQueuedRun(executor, { ...input, agentName })
      : {
          run: await simulationRunBuilder({
            ...input,
            agentId: existing.agent_id,
            agentName: existing.name,
            agentImageDigest: existing.image_digest,
            agentModelId: existing.model_id,
            provider: existing.provider,
            model: existing.model,
          }).insert(executor),
        };
  const run = seeded.run;
  const endedAt = input.endedAt ?? new Date('2026-10-07T10:00:00.000Z');
  const ending = input.ending ?? 'finished';

  const execution = await executor
    .insertInto('simulation_executions')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      run_id: run.id,
      attempt: 1,
      runner_id: 'runner-a/boot-1',
      lease_expires_at: endedAt,
      ending,
      ending_cause: 'agent exited 0',
      record_prefix: `records/${run.id}/exec/`,
      record_parts: storedRecordParts,
      closed_by: 'runner',
      started_at: endedAt,
      ended_at: endedAt,
      created_at: endedAt,
      updated_at: endedAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  await executor
    .updateTable('simulation_runs')
    .set({
      ...(input.agentModelId === undefined
        ? {}
        : { agent_model_id: input.agentModelId }),
      state: 'ended',
      ...endedRunFingerprints,
      ending,
      ending_cause: 'agent exited 0',
      ended_at: endedAt,
      current_execution_id: execution.id,
      created_at: endedAt,
    })
    .where('id', '=', run.id)
    .execute();

  // A run that answered without changing code stored no diff.
  const files = (['stream.jsonl', 'changes.diff'] as const)
    .filter((file) => existsSync(capturedRecordPath(input.record, file)))
    .map((file) => ({ file, body: capturedRecordFile(input.record, file) }));
  for (const { file, body } of files) {
    const key = `records/${run.id}/${execution.id}/${file}`;

    await storeObject(input.store, key, body);

    await executor
      .insertInto('simulation_artifacts')
      .values({
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        run_id: run.id,
        execution_id: execution.id,
        kind: file === 'stream.jsonl' ? 'stream' : 'diff',
        storage_key: key,
        byte_count: BigInt(body.byteLength),
        sha256: createHash('sha256').update(body).digest('hex'),
      })
      .execute();
  }

  return { ...seeded, executionId: execution.id };
}

/** What a signed-in member of the graph's organization reads with. */
export function memberContextFor(graph: {
  user: { id: string };
  organization: { id: string; external_auth_id: string | null };
  membership: { id: string };
}): OrganizationAccessContext {
  return {
    principal: {
      mode: 'direct_user',
      caller: { type: 'user', externalAuthUserId: 'external-user' },
      authority: { externalAuthUserId: 'external-user' },
      externalAuthOrgId: graph.organization.external_auth_id ?? '',
      externalAuthSessionId: 'session-judging',
      tokenId: 'token-judging',
      issuedAt: new Date('2026-10-07T09:00:00.000Z'),
      expiresAt: new Date('2026-10-07T11:00:00.000Z'),
    },
    userId: graph.user.id,
    attribution: {
      caller: { type: 'user', userId: graph.user.id },
      authorityUserId: graph.user.id,
      authenticationMode: 'direct_user',
    },
    orgId: graph.organization.id,
    externalAuthOrgId: graph.organization.external_auth_id ?? '',
    membershipId: graph.membership.id,
    role: 'member',
  };
}
